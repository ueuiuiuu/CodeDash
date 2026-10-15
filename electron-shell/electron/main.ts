/**
 * Electron 主进程入口
 *
 * 负责:
 *  1. 创建 BrowserWindow
 *  2. 启动 agent-core 子进程 (JSON-RPC over stdio)
 *  3. 桥接渲染进程 ↔ agent-core 通信
 *  4. 打开文件夹对话框 + 目录扫描
 *  5. 终端 PTY 后端
 *  6. 文件 I/O 代理 (agent-core 通过 JSON-RPC 反向调用)
 */

import { app, BrowserWindow, BrowserView, ipcMain, dialog, session, Notification } from "electron";
import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import { AgentBridge } from "./agent-bridge";
import { gitService } from "./git-service";
import { mouse, keyboard } from "@nut-tree/nut-js";
import * as learnRepo from "./learn-db";
import type { LearnDb } from "./learn-db";
import * as langfuseRepo from "./langfuse-db";
import type { LangfuseDb } from "./langfuse-db";
import * as langfuseEval from "./langfuse-eval";
import * as langfuseBackfill from "./langfuse-backfill";
import { chatCompletion, type LlmConnection } from "./langfuse-llm";
import * as recordRepo from "./record-store";
import * as reportRepo from "./record-report";

let mainWindow: BrowserWindow | null = null;
let agentBridge: AgentBridge | null = null;
let browserView: BrowserView | null = null;

// --- 终端 PTY 管理 ---
const terminals = new Map<string, any>();

async function spawnPtyForWindow(winId: string, cwd: string) {
  if (terminals.has(winId)) {
    const existing = terminals.get(winId);
    existing.kill?.();
    terminals.delete(winId);
  }
  try {
    const pty = await import("node-pty");
    const shell = process.platform === "win32" ? "powershell.exe" : (process.env.SHELL || "bash");
    const ptyProcess = pty.spawn(shell, [], {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd: cwd || process.cwd(),
      env: process.env as any,
    });
    ptyProcess.onData((data: string) => {
      mainWindow?.webContents.send("terminal:data", { winId, data });
    });
    ptyProcess.onExit(() => {
      terminals.delete(winId);
      mainWindow?.webContents.send("terminal:exit", { winId });
    });
    terminals.set(winId, ptyProcess);
    return true;
  } catch (e) {
    console.error("[main] Failed to spawn PTY:", e);
    return false;
  }
}

// --- 目录扫描 ---
async function scanDir(dirPath: string): Promise<any[]> {
  try {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    const result: any[] = [];
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      result.push({
        name: e.name,
        path: path.join(dirPath, e.name).replace(/\\/g, "/"),
        isDir: e.isDirectory(),
        children: e.isDirectory() ? await scanDir(path.join(dirPath, e.name)) : undefined,
      });
    }
    return result;
  } catch {
    return [];
  }
}

// --- 文件 I/O 代理 (agent-core 的反向请求处理器) ---

function registerHostHandlers(bridge: AgentBridge) {
  // file/read — 读取文件
  bridge.onHostRequest("file/read", async (params: any) => {
    try {
      const content = await fsp.readFile(params.path, "utf-8");
      return { content };
    } catch (err: any) {
      throw new Error(`Cannot read ${params.path}: ${err.message}`);
    }
  });

  // file/write — 写入文件
  bridge.onHostRequest("file/write", async (params: any) => {
    try {
      const dir = path.dirname(params.path);
      try { await fsp.access(dir); } catch { await fsp.mkdir(dir, { recursive: true }); }
      await fsp.writeFile(params.path, params.content, "utf-8");
      process.stderr.write(`[main] Wrote ${params.content.length} bytes to ${params.path}\n`);
      return { success: true, path: params.path, bytes: params.content.length };
    } catch (err: any) {
      const code = err.code as string | undefined;
      const isPerm = code === "EACCES" || code === "EPERM";
      let message = err.message;
      if (isPerm) {
        const tmp = await import("node:os");
        message = `${message}\nThe directory may be read-only (e.g. Docker read-only mount). Writable temp: ${tmp.tmpdir()}`;
      }
      process.stderr.write(`[main] Write FAILED ${params.path}: ${message}\n`);
      return { success: false, error: message, code };
    }
  });

  // file/exists — 检查文件存在
  bridge.onHostRequest("file/exists", async (params: any) => {
    try {
      const stat = await fsp.stat(params.path);
      return { exists: true, isDirectory: stat.isDirectory() };
    } catch {
      return { exists: false };
    }
  });

  // grep/search — 搜索文件内容 (优先 rg，回退 Node.js)
  bridge.onHostRequest("grep/search", async (params: any) => {
    const { pattern, searchPath, include, multiline } = params;
    // 尝试 rg
    try {
      const output = await runRg(pattern, searchPath, { include, multiline });
      return { output: output.slice(0, 10000) || "(no matches)" };
    } catch {
      // Node.js 回退
      const results = await searchFiles(searchPath, new RegExp(pattern, "g" + (multiline ? "s" : "")), include);
      return { output: results.slice(0, 10000) || "(no matches)" };
    }
  });

  // glob/search — 按模式查找文件
  bridge.onHostRequest("glob/search", async (params: any) => {
    const { pattern, dir } = params;
    const normalized = pattern.startsWith("**/") ? pattern : `**/${pattern}`;
    const regex = globToRegex(normalized);
    const results: string[] = [];
    await walkFiles(dir, dir, regex, results);
    return { files: results.sort() };
  });

  // bash/exec — 执行 Shell 命令
  bridge.onHostRequest("bash/exec", async (params: any) => {
    const { command, cwd, timeout } = params;
    return new Promise((resolve) => {
      const proc = spawn(command, [], {
        shell: true,
        cwd: cwd || process.cwd(),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
      proc.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
      const timer = setTimeout(() => {
        proc.kill();
        resolve({ stdout: stdout.slice(0, 10000), stderr: `Timed out after ${timeout}ms`, exitCode: -1 });
      }, timeout || 30000);
      proc.on("close", (code) => {
        clearTimeout(timer);
        resolve({
          stdout: stdout.slice(0, 10000),
          stderr: stderr.slice(0, 10000),
          exitCode: code ?? -1,
        });
      });
      proc.on("error", (err) => {
        clearTimeout(timer);
        resolve({ stdout: "", stderr: err.message, exitCode: -1 });
      });
    });
  });

  // ============ BrowserView 控制 (Agent 浏览器交互) ============

  // browser/navigate — 导航到指定 URL
  bridge.onHostRequest("browser/navigate", async (params: any) => {
    const { url } = params;
    if (!url) throw new Error("url is required");

    // 协议检查
    let target = url.trim();
    if (!target.startsWith("http://") && !target.startsWith("https://")) {
      target = "https://" + target;
    }

    const bv = getOrCreateBrowserView();

    // 等待页面加载完成
    await bv.webContents.loadURL(target);

    // 额外等待 500ms 让动态内容渲染
    await sleep(500);

    const title = bv.webContents.getTitle();
    const currentUrl = bv.webContents.getURL();

    // 显示 BrowserView 在窗口右侧
    showBrowserView();

    // 通知前端 BrowserView 状态
    mainWindow?.webContents.send("browser:state", { navigating: false, url: currentUrl, title, visible: true });

    return { success: true, title, url: currentUrl };
  });

  // browser/snapshot — 获取当前页面内容（默认结构化）
  bridge.onHostRequest("browser/snapshot", async (params: any) => {
    const bv = getOrCreateBrowserView();
    const format = (params as any)?.format || "structured";

    try {
      await bv.webContents.executeJavaScript(`
        new Promise(resolve => {
          if (document.readyState === 'complete') resolve();
          else window.addEventListener('load', () => resolve(), { once: true });
        })
      `);
    } catch { /* ignore */ }

    if (format === "text") {
      const text = await bv.webContents.executeJavaScript(`
        (() => {
          const body = document.body;
          if (!body) return '(empty)';
          const clone = body.cloneNode(true);
          clone.querySelectorAll('script, style, svg, nav, footer, iframe, noscript, [aria-hidden="true"]').forEach(el => el.remove());
          let raw = clone.innerText || clone.textContent || '';
          raw = raw.replace(/\\n{3,}/g, '\\n\\n').trim();
          return raw.slice(0, 50000);
        })()
      `);
      const title = bv.webContents.getTitle();
      const currentUrl = bv.webContents.getURL();
      return { success: true, title, url: currentUrl, text: text || "(empty)", format: "text" };
    }

    // 结构化模式（含 ref 坐标）
    const raw = await bv.webContents.executeJavaScript(`
      (() => {
        const lines = [];
        const refs = [];
        let refId = 1;
        const MAX = 50000;
        function push(s) { if (lines.join('\\n').length < MAX) lines.push(s); }

        function describe(el, indent) {
          const tag = (el.tagName || '').toLowerCase();
          const role = el.getAttribute('role') || '';
          const type = (el.getAttribute('type') || '').toLowerCase();
          const name = el.getAttribute('name') || '';
          const ph = el.getAttribute('placeholder') || '';
          const al = el.getAttribute('aria-label') || '';
          const dis = el.disabled || el.getAttribute('aria-disabled') === 'true';
          const chk = el.checked || false;
          const txt = (el.textContent || '').trim().slice(0, 80);
          const val = el.value || '';
          const pre = '  '.repeat(indent);
          let d = '';

          if (tag === 'button' || role === 'button')
            d = pre + 'BUTTON' + (dis ? ' [disabled]' : '') + ' "' + (txt || al) + '"';
          else if (tag === 'a')
            d = pre + 'LINK "' + (txt || al) + '"' + ((el.getAttribute('href') || '') ? ' -> ' + (el.getAttribute('href') || '').slice(0,60) : '');
          else if (tag === 'input') {
            if (type === 'submit' || type === 'button')
              d = pre + 'BUTTON' + (dis ? ' [disabled]' : '') + ' "' + (val || al || txt) + '"';
            else if (type === 'checkbox')
              d = pre + 'CHECKBOX' + (chk ? ' [checked]' : '') + (name ? ' name="' + name + '"' : '') + (dis ? ' [disabled]' : '');
            else if (type === 'radio')
              d = pre + 'RADIO' + (chk ? ' [checked]' : '') + (name ? ' name="' + name + '"' : '') + (dis ? ' [disabled]' : '');
            else if (type === 'file')
              d = pre + 'FILE-INPUT' + (name ? ' name="' + name + '"' : '') + (dis ? ' [disabled]' : '');
            else if (type === 'hidden') return null;
            else
              d = pre + 'TEXTBOX' + (name ? ' name="' + name + '"' : '') + ' value="' + val.slice(0,60) + '"' + (ph ? ' placeholder="' + ph + '"' : '') + (dis ? ' [disabled]' : '');
          }
          else if (tag === 'textarea')
            d = pre + 'TEXTBOX' + (name ? ' name="' + name + '"' : '') + ' value="' + val.slice(0,100) + '"' + (ph ? ' placeholder="' + ph + '"' : '') + (dis ? ' [disabled]' : '');
          else if (tag === 'select') {
            const opts = Array.from(el.options).slice(0,10).map(o => o.text).join(', ');
            d = pre + 'SELECT' + (name ? ' name="' + name + '"' : '') + ' [' + opts + ']' + ' value="' + val + '"' + (dis ? ' [disabled]' : '');
          }
          else if (['h1','h2','h3'].includes(tag))
            d = pre + tag.toUpperCase() + ' ' + txt;
          else if (tag === 'img')
            d = pre + 'IMAGE' + ((el.getAttribute('alt') || '') ? ' "' + el.getAttribute('alt') + '"' : '');
          else if (tag === 'nav' || role === 'navigation')
            d = pre + 'NAV' + (al ? ' "' + al + '"' : '');
          else if (tag === 'form')
            d = pre + 'FORM' + (al ? ' "' + al + '"' : '');
          else if (role)
            d = pre + role.toUpperCase() + (al ? ' "' + al + '"' : '') + (txt ? ' "' + txt + '"' : '');
          else if (tag === 'li' && txt)
            d = pre + '- ' + txt;
          else if (tag === 'td' || tag === 'th')
            d = pre + (tag === 'th' ? '[TH] ' : '') + txt;

          // 为可交互元素附加 ref 坐标
          if (d && !dis) {
            const rect = el.getBoundingClientRect();
            const cx = Math.round(rect.x + rect.width / 2);
            const cy = Math.round(rect.y + rect.height / 2);
            d += ' [e' + refId + '] (' + cx + ',' + cy + ')';
            refs.push({id: refId, x: cx, y: cy, w: Math.round(rect.width), h: Math.round(rect.height)});
            refId++;
          }
          return d || null;
        }

        function walk(el, indent) {
          if (!el || el.nodeType !== 1) return;
          const tag = (el.tagName || '').toLowerCase();
          if (['script','style','noscript','svg','path','br','hr','meta','link'].includes(tag)) return;
          if (el.getAttribute('aria-hidden') === 'true') return;
          const d = describe(el, indent);
          if (d) push(d);
          const ct = ['nav','ul','ol','form','table','section','article','header','footer','main','aside','div','li','tr','tbody','thead','tfoot','fieldset','details','summary','menu'];
          if (ct.includes(tag) || el.children.length > 1 || el.getAttribute('role'))
            for (const c of el.children) walk(c, indent + 1);
        }

        const root = document.querySelector('main, [role="main"], article') || document.body;
        walk(root, 0);
        return JSON.stringify({ text: lines.join('\\n').slice(0, MAX), refs: refs.slice(0, 200) });
      })()
    `);

    // 解析 ref 缓存
    try {
      const parsed = JSON.parse(raw);
      _browserRefCache.clear();
      for (const ref of (parsed.refs || [])) {
        _browserRefCache.set(ref.id, { x: ref.x, y: ref.y, w: ref.w, h: ref.h });
      }
      const output = parsed.text || "";
      const title = bv.webContents.getTitle();
      const currentUrl = bv.webContents.getURL();
      return { success: true, title, url: currentUrl, text: output || "(empty)", format: "structured" };
    } catch {
      // JSON 解析失败，回退为原始文本
      const title = bv.webContents.getTitle();
      const currentUrl = bv.webContents.getURL();
      return { success: true, title, url: currentUrl, text: raw || "(empty)", format: "structured" };
    }
  });

  // browser/click — 点击元素（支持 coords/ref/text/selector）
  bridge.onHostRequest("browser/click", async (params: any) => {
    const { selector, text, ref, coords } = params;
    const bv = getOrCreateBrowserView();

    // 优先级: coords > ref > text > selector
    if (coords && typeof coords.x === "number" && typeof coords.y === "number") {
      const r = await clickAtCoords(bv, coords.x, coords.y);
      return r;
    }
    if (ref !== undefined && ref !== null) {
      const cached = _browserRefCache.get(Number(ref));
      if (!cached) {
        return { success: false, error: "Ref not found: " + String(ref) + ". Run BrowserSnapshot first." };
      }
      const r = await clickAtCoords(bv, cached.x, cached.y);
      return { success: true, clicked: (r as any).clicked + " [e" + ref + "]" };
    }
    if (text) {
          const escapedText = String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
          const result = await bv.webContents.executeJavaScript(
            "(function() {" +
            "const search = \"" + escapedText + "\";" +
            "const xpath = '//*[normalize-space(text())=\"' + search + '\"] | //*[contains(text(), \"' + search + '\")]';" +
            "const results = document.evaluate(xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);" +
            "var best = null, bestDepth = -1;" +
            "for (var i = 0; i < results.snapshotLength; i++) {" +
            "var el = results.snapshotItem(i);" +
            "if (!el || el.offsetParent === null) continue;" +
            "var depth = el.querySelectorAll('*').length;" +
            "if (depth > bestDepth) { best = el; bestDepth = depth; }" +
            "}" +
            "if (!best) return { success: false, error: 'No visible element with text: ' + search };" +
            "best.scrollIntoView({ behavior: 'instant', block: 'center' });" +
            "best.click();" +
            "return { success: true, clicked: best.tagName.toLowerCase() + ': \"' + (best.textContent || '').trim().slice(0, 80) + '\"' };" +
            "})()"
          );
          return result;
        }
        if (!selector) throw new Error("One of coords, ref, text, or selector is required");

        const escapedSelector = selector.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const result = await bv.webContents.executeJavaScript(
          "(function() {" +
          "const el = document.querySelector(\"" + escapedSelector + "\");" +
          "if (!el) return { success: false, error: 'Element not found: " + escapedSelector + "' };" +
          "const tag = el.tagName.toLowerCase();" +
          "const txt = (el.textContent || '').trim().slice(0, 100);" +
          "el.scrollIntoView({ behavior: 'instant', block: 'center' });" +
          "el.click();" +
          "return { success: true, clicked: tag + (txt ? ': \"' + txt + '\"' : '') };" +
          "})()"
        );
        return result;
  });


// browser/type — 向 input/textarea/contenteditable 输入文本（支持 coords/ref/text/selector）
  bridge.onHostRequest("browser/type", async (params: any) => {
    const { selector, text, ref, coords } = params;
    if (text === undefined) throw new Error("text is required");

    const bv = getOrCreateBrowserView();

    const escapedText = JSON.stringify(text);

    // 优先级: coords > ref > text > selector
    // 构建元素查找表达式（全部在页内执行，避免注入风险）
    const resolved = await bv.webContents.executeJavaScript(
      "(function() {" +
      "var sel = " + JSON.stringify(selector || null) + ";" +
      "var txt = " + JSON.stringify(text || null) + ";" +
      "var refId = " + JSON.stringify(ref !== undefined && ref !== null ? Number(ref) : null) + ";" +
      "var cx = " + JSON.stringify(coords && typeof coords.x === 'number' ? Math.round(coords.x) : null) + ";" +
      "var cy = " + JSON.stringify(coords && typeof coords.y === 'number' ? Math.round(coords.y) : null) + ";" +
      "" +
      "if (cx !== null && cy !== null) {" +
      "  var el = document.elementFromPoint(cx, cy);" +
      "  if (!el) return { error: 'No element at (' + cx + ',' + cy + ')' };" +
      "  return { elTag: el.tagName.toLowerCase(), elText: (el.textContent||'').trim().slice(0,80) };" +
      "}" +
      "if (refId !== null) {" +
      "  return { needRef: true, refId: refId };" +
      "}" +
      "if (txt !== null) {" +
      "  var all = document.querySelectorAll('input, textarea, [contenteditable=\"true\"]');" +
      "  for (var j = 0; j < all.length; j++) {" +
      "    var e = all[j];" +
      "    var label = e.getAttribute('aria-label') || e.getAttribute('placeholder') || '';" +
      "    var nid = e.id || '';" +
      "    var nm = e.name || '';" +
      "    var near = ((e.closest('label') || (e.parentElement && e.parentElement.querySelector('label'))) || {}).textContent || '';" +
      "    near = near.trim();" +
      "    if (label.indexOf(txt) !== -1 || nid.indexOf(txt) !== -1 || nm.indexOf(txt) !== -1 || near.indexOf(txt) !== -1) {" +
      "      return { elTag: e.tagName.toLowerCase(), elText: (e.textContent||'').trim().slice(0,80) };" +
      "    }" +
      "  }" +
      "  return { error: 'No input matching text: ' + txt };" +
      "}" +
      "if (sel !== null) {" +
      "  var el = document.querySelector(sel);" +
      "  if (!el) return { error: 'Element not found: ' + sel };" +
      "  return { elTag: el.tagName.toLowerCase(), elText: (el.textContent||'').trim().slice(0,80) };" +
      "}" +
      "return { error: 'One of coords, ref, text, or selector is required' };" +
      "})()"
    );

    if (resolved.needRef) {
      const cached = _browserRefCache.get(Number(ref));
      if (!cached) return { success: false, error: "Ref not found: " + String(ref) + ". Run BrowserSnapshot first." };
      return await resolveAndTypeAtCoords(bv, Math.round(cached.x), Math.round(cached.y), text);
    }

    if (resolved.error) return { success: false, error: resolved.error };

    // 页面内查找成功，执行 type
    const typeResult = await bv.webContents.executeJavaScript(
      "(function() {" +
      "var sel = " + JSON.stringify(selector || null) + ";" +
      "var coords = " + JSON.stringify(coords) + ";" +
      "" +
      "var el;" +
      "if (coords && coords.x !== undefined) {" +
      "  el = document.elementFromPoint(Math.round(coords.x), Math.round(coords.y));" +
      "} else if (sel) {" +
      "  el = document.querySelector(sel);" +
      "  if (!el) return { success: false, error: 'Element vanished: ' + sel };" +
      "} else {" +
      "  return { success: false, error: 'No element to type into' };" +
      "}" +
      "" +
      "var tag = el.tagName.toLowerCase();" +
      "var isInput = tag === 'input' || tag === 'textarea';" +
      "var isEditable = el.isContentEditable || el.getAttribute('contenteditable') === 'true';" +
      "if (!isInput && !isEditable) return { success: false, error: 'Element is not an input: ' + tag };" +
      "" +
      "el.scrollIntoView({ behavior: 'instant', block: 'center' });" +
      "el.focus();" +
      "" +
      "var txt = " + escapedText + ";" +
      "if (isInput) {" +
      "  el.value = txt;" +
      "  el.dispatchEvent(new Event('input', { bubbles: true }));" +
      "  el.dispatchEvent(new Event('change', { bubbles: true }));" +
      "} else {" +
      "  el.textContent = txt;" +
      "  el.dispatchEvent(new InputEvent('input', { bubbles: true }));" +
      "}" +
      "return { success: true, typed: tag };" +
      "})()"
    );

    return typeResult;
  });

  // browser/scroll — 滚动页面
  bridge.onHostRequest("browser/scroll", async (params: any) => {
    const bv = getOrCreateBrowserView();
    const { direction, amount } = params;

    const result = await bv.webContents.executeJavaScript(`
      (() => {
        const dir = "${direction || "down"}";
        const amt = ${amount || 500};
        const y = dir === "up" ? -amt : amt;
        window.scrollBy({ top: y, behavior: 'smooth' });
        return { success: true, scrolled: dir, pixels: Math.abs(y) };
      })()
    `);

    return result;
  });

// browser/hover — 模拟鼠标悬停（支持 coords/ref/text/selector）
  bridge.onHostRequest("browser/hover", async (params: any) => {
    const { selector, text, ref, coords } = params;
    const bv = getOrCreateBrowserView();

    // 优先级: coords > ref > text > selector
    if (coords && typeof coords.x === "number" && typeof coords.y === "number") {
      const rx = Math.round(coords.x);
      const ry = Math.round(coords.y);
      return await bv.webContents.executeJavaScript(
        "(function() {" +
        "const el = document.elementFromPoint(" + rx + "," + ry + ");" +
        "if (!el) return { success: false, error: 'No element at (" + rx + "," + ry + ")' };" +
        "el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));" +
        "el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));" +
        "const tag = el.tagName.toLowerCase();" +
        "const txt = (el.textContent || '').trim().slice(0, 80);" +
        "return { success: true, hovered: tag + (txt ? ': \"' + txt + '\"' : '') + ' at (" + rx + "," + ry + ")' };" +
        "})()"
      );
    }
    if (ref !== undefined && ref !== null) {
      const cached = _browserRefCache.get(Number(ref));
      if (!cached) return { success: false, error: "Ref not found: " + String(ref) + ". Run BrowserSnapshot first." };
      const rx = Math.round(cached.x);
      const ry = Math.round(cached.y);
      return await bv.webContents.executeJavaScript(
        "(function() {" +
        "const el = document.elementFromPoint(" + rx + "," + ry + ");" +
        "if (!el) return { success: false, error: 'Element at ref " + ref + " not found' };" +
        "el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));" +
        "el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));" +
        "const tag = el.tagName.toLowerCase();" +
        "const txt = (el.textContent || '').trim().slice(0, 80);" +
        "return { success: true, hovered: tag + (txt ? ': \"' + txt + '\"' : '') + ' [e" + ref + "]' };" +
        "})()"
      );
    }
    if (text) {
      const escapedText = String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      return await bv.webContents.executeJavaScript(
        "(function() {" +
        "const search = \"" + escapedText + "\";" +
        "const xpath = '//*[normalize-space(text())=\"' + search + '\"] | //*[contains(text(), \"' + search + '\")]';" +
        "const results = document.evaluate(xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);" +
        "var best = null;" +
        "for (var i = 0; i < results.snapshotLength; i++) {" +
        "var el = results.snapshotItem(i);" +
        "if (!el || el.offsetParent === null) continue;" +
        "if (!best || el.querySelectorAll('*').length > best.querySelectorAll('*').length) best = el;" +
        "}" +
        "if (!best) return { success: false, error: 'No visible element with text: ' + search };" +
        "best.scrollIntoView({ behavior: 'instant', block: 'center' });" +
        "best.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));" +
        "best.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));" +
        "return { success: true, hovered: best.tagName.toLowerCase() + ': \"' + (best.textContent || '').trim().slice(0, 80) + '\"' };" +
        "})()"
      );
    }
    if (!selector) throw new Error("One of coords, ref, text, or selector is required");

    const escapedSelector = selector.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return await bv.webContents.executeJavaScript(
      "(function() {" +
      "const el = document.querySelector(\"" + escapedSelector + "\");" +
      "if (!el) return { success: false, error: 'Element not found: " + escapedSelector + "' };" +
      "el.scrollIntoView({ behavior: 'instant', block: 'center' });" +
      "el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));" +
      "el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));" +
      "const tag = el.tagName.toLowerCase();" +
      "const txt = (el.textContent || '').trim().slice(0, 80);" +
      "return { success: true, hovered: tag + (txt ? ': \"' + txt + '\"' : '') };" +
      "})()"
    );
  });

  // browser/upload — 上传文件到 file input
  bridge.onHostRequest("browser/upload", async (params: any) => {
    const { selector, filePath } = params;
    if (!selector) throw new Error("selector is required");
    if (!filePath) throw new Error("filePath is required");

    const bv = getOrCreateBrowserView();

    // 在主进程读取文件，通过 base64 传入页面
    const absPath = path.isAbsolute(filePath) ? filePath : path.join(process.cwd(), filePath);
    let fileBuffer: Buffer;
    try {
      fileBuffer = fs.readFileSync(absPath);
    } catch (err: any) {
      return { success: false, error: `Cannot read file: ${err.message}` };
    }

    const fileName = path.basename(absPath);
    const mimeType = getMimeType(fileName);
    const base64 = fileBuffer.toString("base64");
    const escapedSelector = selector.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const escapedName = fileName.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

    const result = await bv.webContents.executeJavaScript(`
      (async () => {
        const input = document.querySelector("${escapedSelector}");
        if (!input) return { success: false, error: "Element not found" };
        if (input.type !== 'file') return { success: false, error: "Not a file input" };

        // base64 -> Uint8Array -> File
        const b64 = "${base64}";
        const raw = atob(b64);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);

        const file = new File([bytes], "${escapedName}", { type: "${mimeType}" });
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('input', { bubbles: true }));

        return { success: true, file: "${escapedName}", size: bytes.length, type: "${mimeType}" };
      })()
    `);

    return result;
  });

  // browser/screenshot — 截取当前页面
  bridge.onHostRequest("browser/screenshot", async (_params: any) => {
    const bv = getOrCreateBrowserView();
    try {
      const image = await bv.webContents.capturePage();
      const buf = image.toPNG();
      const base64 = buf.toString("base64");
      const size = Math.round(base64.length * 0.75);
      return { success: true, image: base64, format: "png", size };
    } catch (err: any) {
      return { success: false, error: "Screenshot failed: " + (err.message || String(err)) };
    }
  });

  // browser/hide — 隐藏 BrowserView（保留页面状态）
  bridge.onHostRequest("browser/hide", async (_params: any) => {
    hideBrowserView();
    mainWindow?.webContents.send("browser:state", { visible: false });
    return { success: true };
  });

  // browser/wait — 等待指定 CSS selector 的元素出现
  bridge.onHostRequest("browser/wait", async (params: any) => {
    const { selector, timeout } = params;
    if (!selector) throw new Error("selector is required");
    const maxMs = Math.min(timeout || 10000, 30000); // 最长 30s

    const bv = getOrCreateBrowserView();
    const escapedSelector = selector.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

    const result = await bv.webContents.executeJavaScript(`
      new Promise(resolve => {
        const max = ${maxMs};
        const start = Date.now();
        const sel = "${escapedSelector}";
        function check() {
          const el = document.querySelector(sel);
          if (el) {
            const tag = el.tagName.toLowerCase();
            const text = (el.textContent || '').trim().slice(0, 100);
            resolve({ success: true, found: tag + (text ? ': "' + text + '"' : ''), waitedMs: Date.now() - start });
            return;
          }
          if (Date.now() - start >= max) {
            resolve({ success: false, error: "Timed out waiting for: " + sel, waitedMs: max });
            return;
          }
          setTimeout(check, 200);
        }
        check();
      })
    `);

    return result;
  });

  // browser/press-key — 按下键盘按键
  bridge.onHostRequest("browser/press-key", async (params: any) => {
    const { key } = params;
    if (!key) throw new Error("key is required");

    const bv = getOrCreateBrowserView();

    // 先尝试聚焦到当前活跃元素（如果有），否则发送到 body
    await bv.webContents.executeJavaScript(`
      (() => {
        const k = "${key}";
        const active = document.activeElement || document.body;
        const opts = { key: k, code: k, bubbles: true, cancelable: true };
        active.dispatchEvent(new KeyboardEvent('keydown', opts));
        active.dispatchEvent(new KeyboardEvent('keypress', opts));
        active.dispatchEvent(new KeyboardEvent('keyup', opts));
        // 特殊处理 Enter: 触发表单提交
        if (k === 'Enter' && active.tagName === 'INPUT') {
          const form = active.closest('form');
          if (form) {
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          }
        }
        // 特殊处理 Escape
        if (k === 'Escape') {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
        }
      })()
    `);

    return { success: true, key };
  });

  // browser/click-text — 按可见文本点击元素 (XPath 匹配)
  bridge.onHostRequest("browser/click-text", async (params: any) => {
    const { text } = params;
    if (!text) throw new Error("text is required");

    const bv = getOrCreateBrowserView();
    const escapedText = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

    const result = await bv.webContents.executeJavaScript(`
      (() => {
        const search = "${escapedText}";
        // 用 XPath 查找包含指定文本的元素，优先精确匹配，再模糊匹配
        const xpath = \`//*[normalize-space(text())="\${search}"] | //*[contains(text(), "\${search}")]\`;
        const results = document.evaluate(
          xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null
        );
        // 从结果中选最具体的元素（最深嵌套、最小文本范围）
        let best = null;
        let bestDepth = -1;
        for (let i = 0; i < results.snapshotLength; i++) {
          const el = results.snapshotItem(i);
          if (!el || el.offsetParent === null) continue; // 跳过不可见元素
          const depth = el.querySelectorAll('*').length;
          if (depth > bestDepth || (depth === bestDepth && el.textContent && el.textContent.length < (best?.textContent?.length || Infinity))) {
            best = el;
            bestDepth = depth;
          }
        }
        if (!best) return { success: false, error: "No visible element found with text: " + search };
        const tag = best.tagName.toLowerCase();
        const displayText = (best.textContent || '').trim().slice(0, 100);
        best.scrollIntoView({ behavior: 'instant', block: 'center' });
        best.click();
        return { success: true, clicked: tag + ': "' + displayText + '"' };
      })()
    `);

    return result;
  });

// --- Computer Use 工具（桌面自动化） ---

  // comp/screenshot — 全屏截图
  bridge.onHostRequest("comp/screenshot", async (_params: any) => {
    try {
      const { screen } = await import("electron");
      const { default: screenshot } = await import("screenshot-desktop");
      const displays = screen.getAllDisplays();
      const primary = displays[0] || { size: { width: 1920, height: 1080 } } as any;
      const imgBuf = await screenshot({ format: "png" }) as Buffer;
      const base64 = imgBuf.toString("base64");
      const size = Math.round(base64.length * 0.75);
      return { success: true, image: base64, format: "png", size, screen: { width: primary.size.width, height: primary.size.height } };
    } catch (err: any) {
      return { success: false, error: "Screenshot failed: " + (err.message || String(err)) };
    }
  });

  // comp/mouseMove — 移动鼠标到绝对坐标
  bridge.onHostRequest("comp/mouseMove", async (params: any) => {
    const { x, y } = params;
    process.stderr.write(`[comp] mouseMove called: (${x}, ${y})\n`);
    if (typeof x !== "number" || typeof y !== "number") {
      process.stderr.write(`[comp] mouseMove FAILED: invalid params\n`);
      return { success: false, error: "x and y (numbers) are required" };
    }
    try {
      await mouse.setPosition({ x: Math.round(x), y: Math.round(y) });
      process.stderr.write(`[comp] mouseMove OK: (${Math.round(x)}, ${Math.round(y)})\n`);
      return { success: true, position: { x: Math.round(x), y: Math.round(y) } };
    } catch (err: any) {
      process.stderr.write(`[comp] mouseMove ERROR: ${err.message || String(err)}\n`);
      return { success: false, error: "Mouse move failed: " + (err.message || String(err)) };
    }
  });

  // comp/mouseClick — 鼠标点击（可选坐标，默认点击当前位置）
  bridge.onHostRequest("comp/mouseClick", async (params: any) => {
    const { x, y, button } = params;
    try {
      if (typeof x === "number" && typeof y === "number") {
        await mouse.setPosition({ x: Math.round(x), y: Math.round(y) });
        await new Promise(r => setTimeout(r, 50));
      }
      const btn = button || "left";
      if (btn === "right") await mouse.rightClick();
      else if (btn === "middle") await mouse.click(1);
      else await mouse.leftClick();
      return { success: true, clicked: btn };
    } catch (err: any) {
      return { success: false, error: "Mouse click failed: " + (err.message || String(err)) };
    }
  });

  // comp/mouseDoubleClick — 鼠标双击
  bridge.onHostRequest("comp/mouseDoubleClick", async (params: any) => {
    const { x, y } = params;
    try {
      if (typeof x === "number" && typeof y === "number") {
        await mouse.setPosition({ x: Math.round(x), y: Math.round(y) });
        await new Promise(r => setTimeout(r, 50));
      }
      await mouse.doubleClick(0); // left double click
      return { success: true, doubleClicked: "left" };
    } catch (err: any) {
      return { success: false, error: "Double click failed: " + (err.message || String(err)) };
    }
  });

  // comp/mouseDrag — 拖拽鼠标（path 为两个点的数组）
  bridge.onHostRequest("comp/mouseDrag", async (params: any) => {
    const { from, to } = params;
    if (!from || !to || typeof from.x !== "number" || typeof from.y !== "number" || typeof to.x !== "number" || typeof to.y !== "number") {
      return { success: false, error: "from and to with {x,y} are required" };
    }
    try {
      const { Point } = await import("@nut-tree/nut-js");
      await mouse.drag([
        new Point(Math.round(from.x), Math.round(from.y)),
        new Point(Math.round(to.x), Math.round(to.y)),
      ]);
      return { success: true, dragged: { from, to } };
    } catch (err: any) {
      return { success: false, error: "Drag failed: " + (err.message || String(err)) };
    }
  });

  // comp/mouseScroll — 滚轮滚动
  bridge.onHostRequest("comp/mouseScroll", async (params: any) => {
    const { direction, amount } = params;
    const amt = amount || 3;
    try {
      if (direction === "up") {
        await mouse.scrollUp(amt);
      } else {
        await mouse.scrollDown(amt);
      }
      return { success: true, scrolled: direction || "down", amount: amt };
    } catch (err: any) {
      return { success: false, error: "Scroll failed: " + (err.message || String(err)) };
    }
  });

  // comp/keyboardType — 逐字输入文本
  bridge.onHostRequest("comp/keyboardType", async (params: any) => {
    const { text } = params;
    if (typeof text !== "string") {
      return { success: false, error: "text (string) is required" };
    }
    try {
      await keyboard.type(text);
      return { success: true, typed: text.slice(0, 200) };
    } catch (err: any) {
      return { success: false, error: "Keyboard type failed: " + (err.message || String(err)) };
    }
  });

  // comp/keyboardPress — 按下组合键（如 Ctrl+C）
  bridge.onHostRequest("comp/keyboardPress", async (params: any) => {
    const { keys } = params;
    if (!keys || !Array.isArray(keys) || keys.length === 0) {
      return { success: false, error: "keys (string array) is required, e.g. ['ctrl','c']" };
    }
    try {
      const { Key } = await import("@nut-tree/nut-js");
      const keyMap: Record<string, any> = {
        "ctrl": Key.LeftControl, "control": Key.LeftControl,
        "alt": Key.LeftAlt, "shift": Key.LeftShift,
        "meta": Key.LeftSuper, "cmd": Key.LeftSuper, "win": Key.LeftSuper,
        "enter": Key.Enter, "return": Key.Enter,
        "tab": Key.Tab, "escape": Key.Escape, "esc": Key.Escape,
        "backspace": Key.Backspace, "delete": Key.Delete,
        "space": Key.Space,
        "up": Key.Up, "down": Key.Down, "left": Key.Left, "right": Key.Right,
        "home": Key.Home, "end": Key.End,
        "pageup": Key.PageUp, "pagedown": Key.PageDown,
      };
      for (const k of keys) {
        const key = keyMap[k.toLowerCase()] || k;
        await keyboard.pressKey(key as any);
      }
      await new Promise(r => setTimeout(r, 30));
      for (const k of [...keys].reverse()) {
        const key = keyMap[k.toLowerCase()] || k;
        await keyboard.releaseKey(key as any);
      }
      return { success: true, pressed: keys.join("+") };
    } catch (err: any) {
      return { success: false, error: "Keyboard press failed: " + (err.message || String(err)) };
    }
  });

  // comp/wait — 等待毫秒
  bridge.onHostRequest("comp/wait", async (params: any) => {
    const { ms } = params;
    const delay = Math.min(Math.max(ms || 1000, 100), 30000);
    await new Promise(r => setTimeout(r, delay));
    return { success: true, waited: delay };
  });

  // comp/getScreenSize — 获取屏幕尺寸
  bridge.onHostRequest("comp/getScreenSize", async (_params: any) => {
    try {
      const { screen: electronScreen } = await import("electron");
      const primary = electronScreen.getPrimaryDisplay();
      return {
        success: true,
        width: primary.size.width,
        height: primary.size.height,
        scaleFactor: primary.scaleFactor,
      };
    } catch (err: any) {
      return { success: false, error: "Get screen size failed: " + (err.message || String(err)) };
    }
  });
}

// --- ripgrep 辅助 ---
function runRg(pattern: string, searchPath: string, opts: { include?: string; multiline?: boolean }): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = ["--line-number", "--no-heading", "--color=never"];
    if (opts.include) args.push("--glob", opts.include);
    if (opts.multiline) args.push("--multiline", "--multiline-dotall");
    args.push(pattern, searchPath);
    // 不用 shell:true — 需要 spawn ENOENT 错误来触发 searchFiles 回退
    const proc = spawn("rg", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    proc.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    proc.on("close", (code) => {
      if (code === 0 || code === 1) resolve(stdout);
      else reject(new Error(`rg exited with ${code}`));
    });
    proc.on("error", reject);
  });
}

// --- Node.js 文件搜索回退 ---
async function searchFiles(dir: string, regex: RegExp, include?: string): Promise<string> {
  const results: string[] = [];

  // 处理文件路径：直接搜索单个文件
  try {
    const stat = await fsp.stat(dir);
    if (stat.isFile()) {
      // 单文件搜索
      if (include && !matchGlob(path.basename(dir), include)) return "";
      try {
        const content = await fsp.readFile(dir, "utf-8");
        let match: RegExpExecArray | null;
        regex.lastIndex = 0;
        while ((match = regex.exec(content)) !== null) {
          const lines = content.slice(0, match.index).split("\n");
          results.push(`${dir}:${lines.length}: ${match[0].slice(0, 200)}`);
        }
      } catch { /* skip */ }
      return results.join("\n");
    }
  } catch { return ""; }

  // 目录搜索
  let entries: fs.Dirent[];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return ""; }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = await searchFiles(fullPath, regex, include);
      if (sub) results.push(sub);
    } else if (entry.isFile()) {
      if (include && !matchGlob(entry.name, include)) continue;
      try {
        const content = await fsp.readFile(fullPath, "utf-8");
        let match: RegExpExecArray | null;
        regex.lastIndex = 0;
        while ((match = regex.exec(content)) !== null) {
          const lines = content.slice(0, match.index).split("\n");
          results.push(`${fullPath}:${lines.length}: ${match[0].slice(0, 200)}`);
        }
      } catch { /* skip */ }
    }
  }
  return results.join("\n");
}

// --- Glob 辅助 ---
function globToRegex(pattern: string): RegExp {
  let regex = "^";
  let i = 0;
  while (i < pattern.length) {
    if (pattern.slice(i, i + 3) === "**/") { regex += "(.*/)?"; i += 3; }
    else if (pattern[i] === "*") { regex += "[^/]*"; i++; }
    else if (pattern[i] === "?") { regex += "[^/]"; i++; }
    else if (pattern[i] === ".") { regex += "\\."; i++; }
    else if (pattern[i] === "/") { regex += "\\/"; i++; }
    else { regex += pattern[i]; i++; }
  }
  regex += "$";
  return new RegExp(regex);
}

async function walkFiles(base: string, current: string, regex: RegExp, results: string[]): Promise<void> {
  let entries: fs.Dirent[];
  try { entries = await fsp.readdir(current, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const fullPath = path.join(current, entry.name);
    const relative = path.relative(base, fullPath).replace(/\\/g, "/");
    if (entry.isDirectory()) {
      await walkFiles(base, fullPath, regex, results);
    } else if (entry.isFile()) {
      if (regex.test(relative)) results.push(relative);
    }
  }
}

function matchGlob(filename: string, pattern: string): boolean {
  const regex = new RegExp("^" + pattern.replace(/\./g, "\\.").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
  return regex.test(filename);
}

function getMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, string> = {
    ".txt": "text/plain", ".html": "text/html", ".css": "text/css", ".js": "application/javascript",
    ".json": "application/json", ".xml": "application/xml", ".csv": "text/csv",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
    ".svg": "image/svg+xml", ".webp": "image/webp", ".ico": "image/x-icon",
    ".pdf": "application/pdf", ".zip": "application/zip",
    ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".mp3": "audio/mpeg", ".mp4": "video/mp4", ".wav": "audio/wav",
  };
  return map[ext] || "application/octet-stream";
}

// --- BrowserView 管理 ---

let _browserResizeHandler: (() => void) | null = null;
let _browserPollTimer: ReturnType<typeof setInterval> | null = null;
let _browserRefCache = new Map<number, { x: number; y: number; w: number; h: number }>();

async function clickAtCoords(bv: BrowserView, x: number, y: number): Promise<any> {
  const rx = Math.round(x);
  const ry = Math.round(y);
  return bv.webContents.executeJavaScript(
    "(function() {" +
    "const el = document.elementFromPoint(" + rx + "," + ry + ");" +
    "if (!el) return { success: false, error: 'No element at (" + rx + "," + ry + ")' };" +
    "el.dispatchEvent(new MouseEvent('click', { clientX: " + rx + ", clientY: " + ry + ", bubbles: true, cancelable: true, view: window }));" +
    "const tag = el.tagName.toLowerCase();" +
    "const text = (el.textContent || '').trim().slice(0, 80);" +
    "return { success: true, clicked: tag + (text ? ': \"' + text + '\"' : '') + ' at (" + rx + "," + ry + ")' };" +
    "})()"
  );
}
async function resolveAndTypeAtCoords(bv: BrowserView, x: number, y: number, text: string): Promise<any> {
  const rx = Math.round(x);
  const ry = Math.round(y);
  const escapedText = JSON.stringify(text);
  return bv.webContents.executeJavaScript(
    "(function() {" +
    "const el = document.elementFromPoint(" + rx + "," + ry + ");" +
    "if (!el) return { success: false, error: 'No element at (" + rx + "," + ry + ")' };" +
    "const tag = el.tagName.toLowerCase();" +
    "const isInput = tag === 'input' || tag === 'textarea';" +
    "const isEditable = el.isContentEditable || el.getAttribute('contenteditable') === 'true';" +
    "if (!isInput && !isEditable) return { success: false, error: 'Element is not an input: ' + tag };" +
    "el.scrollIntoView({ behavior: 'instant', block: 'center' });" +
    "el.focus();" +
    "const txt = " + escapedText + ";" +
    "if (isInput) { el.value = txt; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }" +
    "else { el.textContent = txt; el.dispatchEvent(new InputEvent('input', { bubbles: true })); }" +
    "return { success: true, typed: tag };" +
    "})()"
  );
}
function getOrCreateBrowserView(): BrowserView {
  if (!browserView) {
    browserView = new BrowserView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    mainWindow?.setBrowserView(browserView);
    // 初始隐藏
    browserView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  }
  return browserView;
}

function showBrowserView(): void {
  if (!browserView || !mainWindow) return;
  // 从渲染进程查询中间面板的实际像素位置
  mainWindow.webContents.executeJavaScript(`
    (() => {
      const el = document.querySelector('.center-col');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    })()
  `).then((bounds: any) => {
    if (bounds && browserView) {
      browserView.setBounds({ x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h });
    }
  });
  // 窗口缩放 → 重新定位
  if (!_browserResizeHandler) {
    _browserResizeHandler = () => updateBrowserViewBounds();
    mainWindow.on("resize", _browserResizeHandler);
  }
  // 面板拖拽缩放 → 定时轮询重新定位（每 300ms）
  if (!_browserPollTimer) {
    _browserPollTimer = setInterval(() => updateBrowserViewBounds(), 300);
  }
}

function updateBrowserViewBounds(): void {
  if (!browserView || !mainWindow) return;
  mainWindow.webContents.executeJavaScript(`
    (() => {
      const el = document.querySelector('.center-col');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    })()
  `).then((bounds: any) => {
    if (bounds && browserView) {
      browserView.setBounds({ x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h });
    }
  });
}

function hideBrowserView(): void {
  if (_browserPollTimer) {
    clearInterval(_browserPollTimer);
    _browserPollTimer = null;
  }
  if (browserView) {
    browserView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  }
}

function destroyBrowserView(): void {
  if (_browserPollTimer) {
    clearInterval(_browserPollTimer);
    _browserPollTimer = null;
  }
  if (_browserResizeHandler && mainWindow) {
    mainWindow.off("resize", _browserResizeHandler);
    _browserResizeHandler = null;
  }
  if (browserView) {
    mainWindow?.removeBrowserView(browserView);
    try {
      (browserView.webContents as any).destroy?.();
    } catch {
      // ignore
    }
    browserView = null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Git IPC 处理器 ──────────────────────────────────────

function registerGitHandlers(): void {
  // git:open — 打开 Git 仓库
  ipcMain.handle("git:open", async (_event, repoPath: string) => {
    return gitService.open(repoPath, mainWindow!);
  });

  // git:close — 关闭 Git 仓库
  ipcMain.handle("git:close", async () => {
    gitService.close();
  });

  // git:refresh — 刷新状态
  ipcMain.handle("git:refresh", async () => {
    return gitService.refresh();
  });

  // git:diff — 获取文件 diff
  ipcMain.handle("git:diff", async (_event, filePath: string, staged: boolean) => {
    return gitService.getDiff(filePath, staged);
  });

  // git:diff-vs-head — 获取文件 vs HEAD diff
  ipcMain.handle("git:diff-vs-head", async (_event, filePath: string) => {
    return gitService.getFileDiffVsHead(filePath);
  });

  // git:stage-file — 暂存文件
  ipcMain.handle("git:stage-file", async (_event, filePath: string) => {
    await gitService.stageFile(filePath);
    await gitService.refresh();
  });

  // git:stage-all — 暂存全部
  ipcMain.handle("git:stage-all", async () => {
    await gitService.stageAll();
    await gitService.refresh();
  });

  // git:unstage-file — 取消暂存
  ipcMain.handle("git:unstage-file", async (_event, filePath: string) => {
    await gitService.unstageFile(filePath);
    await gitService.refresh();
  });

  // git:unstage-all — 取消全部暂存
  ipcMain.handle("git:unstage-all", async () => {
    await gitService.unstageAll();
    await gitService.refresh();
  });

  // git:discard-file — 丢弃工作区变更
  ipcMain.handle("git:discard-file", async (_event, filePath: string) => {
    await gitService.discardFile(filePath);
    await gitService.refresh();
  });

  // git:commit — 提交
  ipcMain.handle("git:commit", async (_event, message: string) => {
    const hash = await gitService.commit(message);
    await gitService.refresh();
    return { commit: hash };
  });

  // git:branches — 获取分支列表
  ipcMain.handle("git:branches", async () => {
    return gitService.getBranches();
  });

  // git:switch-branch — 切换分支
  ipcMain.handle("git:switch-branch", async (_event, name: string) => {
    await gitService.switchBranch(name);
    await gitService.refresh();
  });

  // git:create-branch — 创建分支
  ipcMain.handle("git:create-branch", async (_event, name: string) => {
    await gitService.createBranch(name);
    await gitService.refresh();
  });

  // git:log — 获取提交日志
  ipcMain.handle("git:log", async (_event, maxCount: number) => {
    return gitService.getLog(maxCount);
  });

  // git:commit-diff — 获取某个 commit 的 diff
  ipcMain.handle("git:commit-diff", async (_event, commitHash: string) => {
    return gitService.getCommitDiff(commitHash);
  });

  // git:push — Push
  ipcMain.handle("git:push", async () => {
    await gitService.push();
    await gitService.refresh();
  });

  // git:pull — Pull
  ipcMain.handle("git:pull", async () => {
    await gitService.pull();
    await gitService.refresh();
  });

  // git:fetch — Fetch
  ipcMain.handle("git:fetch", async () => {
    await gitService.fetch();
    await gitService.refresh();
  });

  // git:graph — 获取提交图数据
  ipcMain.handle("git:graph", async (_event, maxCount: number) => {
    return gitService.getGraph(maxCount);
  });

  // git:merge — 合并分支
  ipcMain.handle("git:merge", async (_event, branchName: string) => {
    const summary = await gitService.merge(branchName);
    await gitService.refresh();
    return { summary };
  });

  // git:raw — 执行原始 git 命令
  ipcMain.handle("git:raw", async (_event, args: string[]) => {
    return gitService.raw(args);
  });

  // git:commit-detail — 获取 commit 详情
  ipcMain.handle("git:commit-detail", async (_event, commitHash: string) => {
    return gitService.getCommitDetail(commitHash);
  });
}

// ============================================================
// learn 模式（全局单例：题库 / 收藏 / 文件夹）
// ============================================================

let learnDbInstance: LearnDb | null = null;

/** learn 项目的唯一根目录：<userData>/learn */
function getLearnRoot(): string {
  return path.join(app.getPath("userData"), "learn");
}

/**
 * 幂等初始化 learn 目录与数据库。
 * 创建 {root}/files（左栏「文件夹」段指向的目录）、{root}/.udash/project.json
 * （让 agent-core 能识别项目类型）、以及 {root}/bank.db。
 */
function ensureLearnReady(): { root: string; db: LearnDb; filesDir: string } {
  const root = getLearnRoot();
  const filesDir = path.join(root, "files");
  for (const dir of [root, filesDir, path.join(root, ".udash")]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  const configPath = path.join(root, ".udash", "project.json");
  let needWrite = true;
  try {
    if (fs.existsSync(configPath)) {
      const cfg = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      if (cfg && cfg.type === "learn") needWrite = false;
    }
  } catch {
    // 配置损坏则重写
  }
  if (needWrite) {
    fs.writeFileSync(
      configPath,
      JSON.stringify({ type: "learn", metadata: { singleton: true } }, null, 2),
      "utf-8",
    );
  }

  if (!learnDbInstance) {
    learnDbInstance = learnRepo.openLearnDb(path.join(root, "bank.db"));
  }
  return { root, db: learnDbInstance, filesDir };
}

/** 注册 learn 相关的 IPC handler（渲染进程调用） */
function registerLearnIpc(): void {
  const handle = (channel: string, fn: (db: LearnDb, ...args: any[]) => unknown) => {
    ipcMain.handle(channel, async (_event, ...args: any[]) => {
      const { db } = ensureLearnReady();
      return fn(db, ...args);
    });
  };

  // --- 初始化 / 路径 ---
  ipcMain.handle("learn:init", async () => {
    const { root, filesDir } = ensureLearnReady();
    return { root, filesDir };
  });
  ipcMain.handle("learn:root", async () => {
    const { root, filesDir } = ensureLearnReady();
    return { root, filesDir };
  });

  // --- 文件夹 ---
  handle("learn:bank:children", (db, parentId: number | null) => learnRepo.listFolders(db, parentId));
  handle("learn:bank:tree", (db) => learnRepo.getFolderTree(db));
  handle("learn:bank:folder", (db, id: number) => learnRepo.getFolder(db, id));
  handle("learn:bank:folderPath", (db, id: number) => learnRepo.getFolderPath(db, id));
  handle("learn:bank:addFolder", (db, name: string, parentId: number | null) =>
    learnRepo.createFolder(db, name, parentId),
  );
  handle("learn:bank:updateFolder", (db, id: number, name: string) => {
    learnRepo.updateFolder(db, id, name);
    return true;
  });
  handle("learn:bank:deleteFolder", (db, id: number) => {
    learnRepo.deleteFolder(db, id);
    return true;
  });

  // --- 题目 ---
  handle("learn:bank:questions", (db, folderId: number) => learnRepo.listQuestions(db, folderId));
  handle("learn:bank:question", (db, id: number) => learnRepo.getQuestion(db, id));
  handle("learn:bank:addQuestion", (db, data: learnRepo.QuestionInput) => learnRepo.createQuestion(db, data));
  handle("learn:bank:updateQuestion", (db, id: number, patch: learnRepo.QuestionUpdate) => {
    learnRepo.updateQuestion(db, id, patch);
    return learnRepo.getQuestion(db, id);
  });
  handle("learn:bank:deleteQuestion", (db, id: number) => {
    learnRepo.deleteQuestion(db, id);
    return true;
  });
  handle("learn:bank:shuffle", (db, folderId: number) => learnRepo.shuffleFolder(db, folderId));
  handle("learn:bank:batchImport", (db, folderId: number, items: learnRepo.QuestionInput[]) =>
    learnRepo.batchImport(db, folderId, items),
  );
  handle("learn:bank:search", (db, query: string, topK?: number) =>
    learnRepo.searchQuestions(db, query, topK ?? 20),
  );

  // --- 收藏 ---
  handle("learn:bank:byCollection", (db, level: number) => learnRepo.listByCollectionLevel(db, level));
  handle("learn:bank:collectionCounts", (db) => learnRepo.collectionCounts(db));

  // --- 练习 ---
  handle("learn:practice:record", (db, questionId: number, result: "correct" | "wrong", date?: string) => {
    learnRepo.recordPractice(db, questionId, result, date);
    return true;
  });
  handle("learn:practice:mark", (db, questionId: number, knows: boolean) =>
    learnRepo.markQuestion(db, questionId, knows),
  );
  handle("learn:practice:collect", (db, id: number) => learnRepo.collectQuestion(db, id));
  handle("learn:practice:uncollect", (db, id: number) => learnRepo.uncollectQuestion(db, id));
  handle("learn:practice:favorite", (db, id: number) => learnRepo.favoriteQuestion(db, id));
  handle("learn:practice:unfavorite", (db, id: number) => learnRepo.unfavoriteQuestion(db, id));
  handle("learn:practice:setMastered", (db, id: number, mastered: boolean) =>
    learnRepo.setMastered(db, id, mastered),
  );
  handle("learn:practice:resetFolder", (db, folderId: number) => learnRepo.resetFolderMastered(db, folderId));

  // --- 统计 ---
  handle("learn:stats:summary", (db) => learnRepo.statsSummary(db));
  handle("learn:stats:heatmap", (db, days?: number, year?: number) => learnRepo.heatmapData(db, days ?? 365, year));
  handle("learn:stats:daily", (db, days?: number) => learnRepo.dailyStats(db, days ?? 365));

  // --- 提取产物 ---
  handle("learn:artifact:get", (db, id: number) => learnRepo.getArtifact(db, id));
  handle("learn:artifact:list", (db, limit?: number) => learnRepo.listArtifacts(db, limit ?? 50));
  handle("learn:artifact:delete", (db, id: number) => {
    learnRepo.deleteArtifact(db, id);
    return true;
  });

  // --- 打开中间区域窗口（由渲染进程或主进程内部触发） ---
  ipcMain.handle("learn:openDoc", async (_event, key: string, title: string) => {
    mainWindow?.webContents.send("learn:open-doc", { key, title });
    return true;
  });
}

/**
 * ask_user 工具的作答通道。
 *
 * agent-core 的 ui/ask 请求会**一直挂着**直到用户作答，所以这里必须：
 *   1. 把卡片推给渲染进程（agent:ask），并用 requestId 记住 resolver
 *   2. 等渲染进程通过 agent:ask-answer 交回答案
 *   3. 兜底：10 分钟无响应、或窗口被销毁 → 按「未作答」返回，避免 agent 永久卡死
 */
const pendingAsks = new Map<string, (result: AskResult) => void>();
let askSeq = 0;

type AskResult = {
  answered: boolean;
  answers: Array<{ id: string; selected?: string[]; text?: string }>;
  reason?: "timeout" | "no_window" | "skipped";
};

function registerAskHandlers(bridge: AgentBridge): void {
  bridge.onHostRequest("ui/ask", async (params: any) => {
    const questions = Array.isArray(params?.questions) ? params.questions : [];
    if (questions.length === 0) throw new Error("ui/ask: questions is required");

    const requestId = `ask_${Date.now()}_${askSeq++}`;
    const payload = {
      requestId,
      title: String(params?.title ?? "需要你确认"),
      questions,
    };

    return new Promise<AskResult>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const webContents = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;

      const finish = (result: AskResult) => {
        if (!pendingAsks.has(requestId)) return;
        pendingAsks.delete(requestId);
        if (timer) clearTimeout(timer);
        try { webContents?.removeListener("destroyed", onDestroyed); } catch { /* 已销毁 */ }
        try { mainWindow?.webContents.send("agent:ask-resolved", { requestId, ...result }); } catch { /* 渲染进程已退出 */ }
        resolve(result);
      };

      const onDestroyed = () => finish({ answered: false, answers: [], reason: "no_window" });

      if (!webContents) {
        resolve({ answered: false, answers: [], reason: "no_window" });
        return;
      }

      pendingAsks.set(requestId, finish);
      timer = setTimeout(() => finish({ answered: false, answers: [], reason: "timeout" }), 10 * 60 * 1000);
      try { webContents.once("destroyed", onDestroyed); } catch { /* 忽略 */ }
      webContents.send("agent:ask", payload);
    });
  });

  ipcMain.handle("agent:ask-answer", async (_event, requestId: string, answers: unknown) => {
    const finish = pendingAsks.get(requestId);
    if (!finish) return false;
    const list = Array.isArray(answers)
      ? (answers as Array<Record<string, unknown>>).map((a) => ({
          id: String(a?.id ?? ""),
          selected: Array.isArray(a?.selected) ? (a!.selected as unknown[]).map((s) => String(s)) : undefined,
          text: typeof a?.text === "string" ? (a!.text as string) : undefined,
        }))
      : [];
    finish({ answered: list.length > 0, answers: list, reason: list.length > 0 ? undefined : "skipped" });
    return true;
  });
}

/** 注册 learn 相关的 host RPC handler（agent-core 的 study 工具调用） */
function registerLearnHostHandlers(bridge: AgentBridge): void {
  /**
   * 包装「会修改题库」的 host RPC：成功后广播 learn:bank-changed。
   *
   * 为什么需要：agent（study 模式）的题库工具直接经 host RPC 改 SQLite，
   * 渲染进程完全感知不到，已打开的题库 / 收藏 / 统计视图会停在旧数据上。
   * 渲染进程自己的写入由 learnStore.notifyBankChanged() 处理，那条路径不经过这里。
   */
  const mutating = (method: string, fn: (params: any) => any): void => {
    bridge.onHostRequest(method, async (params: any) => {
      const result = await fn(params);
      mainWindow?.webContents.send("learn:bank-changed");
      return result;
    });
  };

  bridge.onHostRequest("learn/bank/folders", async () => {
    const { db } = ensureLearnReady();
    return { folders: learnRepo.getFolderTree(db) };
  });

  bridge.onHostRequest("learn/bank/search", async (params: any) => {
    const { db } = ensureLearnReady();
    const results = learnRepo.searchQuestions(db, String(params?.query ?? ""), params?.topK ?? 20);
    return { count: results.length, questions: results };
  });

  bridge.onHostRequest("learn/bank/get", async (params: any) => {
    const { db } = ensureLearnReady();
    const q = learnRepo.getQuestion(db, Number(params?.id));
    if (!q) throw new Error(`题目 ${params?.id} 不存在`);
    return { question: q };
  });

  mutating("learn/bank/add", async (params: any) => {
    const { db } = ensureLearnReady();
    // 未指定 folder_id 时，落到同名文件夹，找不到则自动创建
    let folderId = params?.folder_id != null ? Number(params.folder_id) : null;
    if (folderId == null) {
      const name = String(params?.folder_name ?? "默认题库");
      const found = (learnRepo.getFolderTree(db) as Array<{ id: number; name: string }>).find(
        (f) => f.name === name,
      );
      folderId = found ? found.id : learnRepo.createFolder(db, name, null);
    }
    const id = learnRepo.createQuestion(db, {
      folder_id: folderId,
      question_type: params?.question_type ?? "text",
      question_text: String(params?.question_text ?? ""),
      options: params?.options ?? null,
      answer: params?.answer ?? null,
      explanation: params?.explanation ?? null,
    });
    return { id, folder_id: folderId };
  });

  mutating("learn/bank/update", async (params: any) => {
    const { db } = ensureLearnReady();
    const id = Number(params?.id);
    learnRepo.updateQuestion(db, id, {
      question_text: params?.question_text,
      question_type: params?.question_type,
      options: params?.options,
      answer: params?.answer,
      explanation: params?.explanation,
    });
    return { question: learnRepo.getQuestion(db, id) };
  });

  mutating("learn/bank/delete", async (params: any) => {
    const { db } = ensureLearnReady();
    const id = Number(params?.id);
    const before = learnRepo.getQuestion(db, id);
    if (!before) throw new Error(`题目 ${id} 不存在`);
    learnRepo.deleteQuestion(db, id);
    return { deleted: id };
  });

  mutating("learn/bank/folder/add", async (params: any) => {
    const { db } = ensureLearnReady();
    const id = learnRepo.createFolder(
      db,
      String(params?.name ?? "新文件夹"),
      params?.parent_id != null ? Number(params.parent_id) : null,
    );
    return { id };
  });

  // 写回题目解析（对应推荐问答里的「写回覆盖解析 / 写回到解析末尾」）
  mutating("learn/bank/saveExplanation", async (params: any) => {
    const { db } = ensureLearnReady();
    const id = Number(params?.id);
    const q = learnRepo.getQuestion(db, id);
    if (!q) throw new Error(`题目 ${id} 不存在`);
    const content = String(params?.content ?? "");
    const mode = params?.mode === "append" ? "append" : "overwrite";
    const next =
      mode === "append" && q.explanation ? `${q.explanation}\n\n${content}` : content;
    learnRepo.updateQuestion(db, id, { explanation: next });
    return { id, mode, explanation: next };
  });

  // 显示提取产物：写入库并在中间区域打开窗口
  bridge.onHostRequest("learn/artifact/show", async (params: any) => {
    const { db } = ensureLearnReady();
    const id = learnRepo.createArtifact(
      db,
      String(params?.title ?? "提取产物"),
      params?.format === "questions" ? "questions" : "markdown",
      String(params?.content ?? ""),
    );
    const key = `learn://artifact/${id}`;
    mainWindow?.webContents.send("learn:open-doc", { key, title: String(params?.title ?? "提取产物") });
    return { id, key };
  });

  // 批量保存提取产物到题库
  mutating("learn/artifact/saveToBank", async (params: any) => {
    const { db } = ensureLearnReady();
    const items = (params?.questions ?? []) as learnRepo.QuestionInput[];
    const folderId = Number(params?.folder_id);
    const ids = learnRepo.batchImport(db, folderId, items);
    return { saved: ids.length, ids };
  });
}

// ============================================================
// Langfuse 单例项目（评测集 / 评测器 / 评测规则 / 会话评测 / 追踪）
// ============================================================
//
// 与 learn 同样是全局单例：固定根目录 <userData>/langfuse。
// 数据全部落在 <userData>/langfuse/langfuse.db 单个 SQLite 文件里，
// 不引入 Docker、不引入任何额外常驻服务。
//
// 与 learn 的关键差异：这里的数据库同时被"渲染层 UI"和"agent-core 的追踪采集"
// 写入，两条路径都要经过 ensureLangfuseReady()。

let langfuseDbInstance: LangfuseDb | null = null;

/** Langfuse 项目的唯一根目录：<userData>/langfuse */
function getLangfuseRoot(): string {
  return path.join(app.getPath("userData"), "langfuse");
}

/** 会话导出目录（任务面板的"导出对话"产物落在这里） */
function getLangfuseExportDir(): string {
  return path.join(getLangfuseRoot(), "exports");
}

/**
 * 幂等初始化 Langfuse 目录与数据库。
 * 创建 {root}/.udash/project.json（让 agent-core 能识别项目类型）、
 * {root}/exports（会话导出）、以及 {root}/langfuse.db。
 */
function ensureLangfuseReady(): { root: string; db: LangfuseDb; exportDir: string } {
  const root = getLangfuseRoot();
  const exportDir = getLangfuseExportDir();
  for (const dir of [root, exportDir, path.join(root, ".udash")]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  const configPath = path.join(root, ".udash", "project.json");
  let needWrite = true;
  try {
    if (fs.existsSync(configPath)) {
      const cfg = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      if (cfg && cfg.type === "langfuse") needWrite = false;
    }
  } catch {
    // 配置损坏则重写
  }
  if (needWrite) {
    fs.writeFileSync(
      configPath,
      JSON.stringify({ type: "langfuse", metadata: { singleton: true } }, null, 2),
      "utf-8",
    );
  }

  if (!langfuseDbInstance) {
    langfuseDbInstance = langfuseRepo.openLangfuseDb(path.join(root, "langfuse.db"));
  }
  return { root, db: langfuseDbInstance, exportDir };
}

/** 注册 Langfuse 相关的 IPC handler（渲染进程调用） */
function registerLangfuseIpc(): void {
  const handle = (channel: string, fn: (db: LangfuseDb, ...args: any[]) => unknown) => {
    ipcMain.handle(channel, async (_event, ...args: any[]) => {
      const { db } = ensureLangfuseReady();
      return fn(db, ...args);
    });
  };

  // --- 初始化 / 路径 ---
  ipcMain.handle("langfuse:init", async () => {
    const { root, exportDir } = ensureLangfuseReady();
    return { root, exportDir };
  });
  ipcMain.handle("langfuse:root", async () => {
    const { root, exportDir } = ensureLangfuseReady();
    return { root, exportDir };
  });

  // --- 导入文件选择 ---
  //
  // 直接返回文件内容：数据集 CSV 都很小（几百行），一次读回来比"给个路径、
  // 渲染层再调 fileRead"少一次往返，也少一处路径拼接出错的机会。
  // 不复用 pickOpenFile 是因为它的 filters 被硬编码成只接受 .txt。
  ipcMain.handle("langfuse:pickImportFile", async (_event, title?: string) => {
    const options: Electron.OpenDialogOptions = {
      title: String(title ?? "选择要导入的文件"),
      properties: ["openFile"],
      filters: [
        { name: "表格 / 数据文件", extensions: ["csv", "tsv", "txt", "json"] },
        { name: "全部文件", extensions: ["*"] },
      ],
    };
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0];
    const content = await fsp.readFile(filePath, "utf-8");
    return { path: filePath, name: path.basename(filePath), content };
  });

  // --- 数据集 ---
  handle("langfuse:datasets:list", (db) => langfuseRepo.listDatasets(db));
  handle("langfuse:datasets:get", (db, id: string) => langfuseRepo.getDataset(db, id));
  handle("langfuse:datasets:create", (db, input: Parameters<typeof langfuseRepo.createDataset>[1]) =>
    langfuseRepo.createDataset(db, input),
  );
  handle(
    "langfuse:datasets:update",
    (db, id: string, patch: Parameters<typeof langfuseRepo.updateDataset>[2]) =>
      langfuseRepo.updateDataset(db, id, patch),
  );
  handle("langfuse:datasets:delete", (db, id: string) => langfuseRepo.deleteDataset(db, id));

  // --- 数据集条目 ---
  handle("langfuse:datasetItems:list", (db, opts: object) => langfuseRepo.listDatasetItems(db, opts));
  handle("langfuse:datasetItems:get", (db, id: string) => langfuseRepo.getDatasetItem(db, id));
  handle(
    "langfuse:datasetItems:create",
    (db, input: Parameters<typeof langfuseRepo.createDatasetItem>[1]) =>
      langfuseRepo.createDatasetItem(db, input),
  );
  handle("langfuse:datasetItems:createMany", (db, datasetId: string, items: any[]) =>
    langfuseRepo.createManyDatasetItems(db, datasetId, items),
  );
  handle(
    "langfuse:datasetItems:update",
    (db, id: string, patch: Parameters<typeof langfuseRepo.updateDatasetItem>[2]) =>
      langfuseRepo.updateDatasetItem(db, id, patch),
  );
  handle("langfuse:datasetItems:delete", (db, id: string) => langfuseRepo.deleteDatasetItem(db, id));

  // --- 评测器 ---
  handle("langfuse:evaluators:list", (db) => langfuseRepo.listEvaluatorsWithLatest(db));
  handle("langfuse:evaluators:get", (db, id: string) => langfuseRepo.getEvaluator(db, id));
  handle(
    "langfuse:evaluators:create",
    (db, input: Parameters<typeof langfuseRepo.createEvaluator>[1]) =>
      langfuseRepo.createEvaluator(db, input),
  );
  handle(
    "langfuse:evaluators:update",
    (db, id: string, patch: Parameters<typeof langfuseRepo.updateEvaluator>[2]) =>
      langfuseRepo.updateEvaluator(db, id, patch),
  );
  handle("langfuse:evaluators:delete", (db, id: string) => langfuseRepo.deleteEvaluator(db, id));
  handle(
    "langfuse:evaluators:createVersion",
    (db, input: Parameters<typeof langfuseRepo.createEvaluatorVersion>[1]) =>
      langfuseRepo.createEvaluatorVersion(db, input),
  );
  handle("langfuse:evaluators:versions", (db, evaluatorId: string) =>
    langfuseRepo.listEvaluatorVersions(db, evaluatorId),
  );
  handle("langfuse:evaluators:latest", (db, evaluatorId: string) =>
    langfuseRepo.getLatestEvaluatorVersion(db, evaluatorId),
  );

  // --- 评测规则 ---
  handle("langfuse:rules:list", (db) => langfuseRepo.listRulesWithEvaluators(db));
  handle("langfuse:rules:create", (db, input: Parameters<typeof langfuseRepo.createEvaluationRule>[1]) =>
    langfuseRepo.createEvaluationRule(db, input),
  );
  handle(
    "langfuse:rules:update",
    (db, id: string, patch: Parameters<typeof langfuseRepo.updateEvaluationRule>[2]) =>
      langfuseRepo.updateEvaluationRule(db, id, patch),
  );
  handle("langfuse:rules:delete", (db, id: string) => langfuseRepo.deleteEvaluationRule(db, id));
  handle("langfuse:rules:assign", (db, ruleId: string, evaluatorId: string, mapping: any) =>
    langfuseRepo.assignEvaluatorToRule(db, ruleId, evaluatorId, mapping ?? null),
  );
  handle("langfuse:rules:unassign", (db, ruleId: string, evaluatorId: string) =>
    langfuseRepo.unassignEvaluatorFromRule(db, ruleId, evaluatorId),
  );

  // --- 任务 ---
  handle("langfuse:runs:list", (db, opts: object) => langfuseRepo.listRuns(db, opts));
  handle("langfuse:runs:get", (db, id: string) => langfuseRepo.getRun(db, id));
  handle("langfuse:runs:create", (db, input: Parameters<typeof langfuseRepo.createRun>[1]) =>
    langfuseRepo.createRun(db, input),
  );
  handle("langfuse:runs:update", (db, id: string, patch: Parameters<typeof langfuseRepo.updateRun>[2]) =>
    langfuseRepo.updateRun(db, id, patch),
  );
  handle("langfuse:runs:delete", (db, id: string) => langfuseRepo.deleteRun(db, id));
  handle("langfuse:runs:rerun", (db, id: string) => langfuseRepo.rerunRun(db, id));

  // --- 评分 ---
  handle("langfuse:scores:list", (db, opts: object) => langfuseRepo.listScores(db, opts));
  handle("langfuse:scores:aggregate", (db, opts: object) => langfuseRepo.aggregateScores(db, opts));
  handle("langfuse:scores:categories", (db, opts: object) =>
    langfuseRepo.aggregateCategoricalScores(db, opts),
  );

  // --- 追踪 ---
  handle("langfuse:traces:sessions", (db, opts: object) => langfuseRepo.listTraceSessions(db, opts));
  handle("langfuse:traces:list", (db, opts: object) => langfuseRepo.listTraces(db, opts));
  handle("langfuse:traces:get", (db, id: string) => langfuseRepo.getTrace(db, id));
  handle("langfuse:traces:observations", (db, traceId: string) =>
    langfuseRepo.listObservations(db, traceId),
  );
  handle("langfuse:traces:deleteSession", (db, sessionId: string) =>
    langfuseRepo.deleteTracesBySession(db, sessionId),
  );

  // --- 采集开关 ---
  handle("langfuse:traceSettings:list", (db) => langfuseRepo.listTraceSettings(db));
  handle("langfuse:traceSettings:set", (db, workspaceRoot: string, enabled: boolean) =>
    langfuseRepo.setTraceEnabled(db, workspaceRoot, enabled),
  );
  handle("langfuse:traceSettings:isEnabled", (db, workspaceRoot: string | null) =>
    langfuseRepo.isTraceEnabled(db, workspaceRoot),
  );

  // --- 评测模型配置 ---
  handle("langfuse:evalModel:get", (db) => langfuseRepo.getEvalModelConfig(db));
  handle("langfuse:evalModel:set", (db, input: Parameters<typeof langfuseRepo.setEvalModelConfig>[1]) =>
    langfuseRepo.setEvalModelConfig(db, input),
  );

  // --- 评测执行 ---
  //
  // 这几个通道都直接跑评测引擎（electron/langfuse-eval.ts），不做额外抽象：
  // 引擎本来就是"读库 → 调用/判定 → 写库"，加到中间层只会让错误信息更难追。

  /**
   * 读取 UDASH **当前**的对话模型配置。
   *
   * 来源是 agent-core 的实时 config（`config/get`），不是渲染层 localStorage 的副本：
   * 这样用户在 UDASH 设置里换了模型或 Key，评测自动跟着换，不需要回来重新填一遍。
   * agent-core 未启动时返回 null，由调用方给出可读的错误提示。
   */
  const readUdashLlmConfig = async (): Promise<{
    baseUrl: string;
    apiKey: string;
    model: string;
  } | null> => {
    const bridge = agentBridge;
    if (!bridge) return null;
    try {
      const cfg = (await bridge.request("config/get")) as {
        llm?: { baseUrl?: string; apiKey?: string; model?: string };
      } | null;
      const llm = cfg?.llm;
      if (!llm) return null;
      return {
        baseUrl: (llm.baseUrl ?? "").trim(),
        apiKey: (llm.apiKey ?? "").trim(),
        model: (llm.model ?? "").trim(),
      };
    } catch {
      return null;
    }
  };

  type ResolvedConnection = { connection: LlmConnection; source: "override" | "custom" | "inherit" };

  /**
   * 解析评测用的 LLM 连接。
   *
   * 优先级（与面板上展示的"实际会用哪个"一致）：
   *   1. 请求里的显式覆盖（试跑时临时指定）
   *   2. mode=custom → 库里存的自定义配置
   *   3. mode=inherit（默认）→ 实时读 UDASH 的对话模型
   *
   * custom 模式下即使配置不完整也**不**静默回退到 inherit：那会让用户以为
   * "我指定了独立评测模型"，实际却用了对话模型，分数口径就悄悄变了。
   */
  const resolveEvalConnection = async (
    db: LangfuseDb,
    override?: { baseUrl?: string; apiKey?: string; model?: string } | null,
  ): Promise<ResolvedConnection> => {
    const cfg = langfuseRepo.getEvalModelConfig(db);

    if (override?.baseUrl && override?.model) {
      return {
        connection: {
          baseUrl: override.baseUrl,
          apiKey: override.apiKey ?? "",
          model: override.model,
          params: langfuseRepo.json.parse<Record<string, unknown> | undefined>(
            cfg?.model_params ?? null,
            undefined,
          ),
        },
        source: "override",
      };
    }

    const mode = cfg?.mode ?? "inherit";
    const params = langfuseRepo.json.parse<Record<string, unknown> | undefined>(
      cfg?.model_params ?? null,
      undefined,
    );

    if (mode === "custom") {
      const baseUrl = (cfg?.base_url ?? "").trim();
      const model = (cfg?.model ?? "").trim();
      if (!baseUrl) throw new Error("评测模型设为「自定义」但没填接口地址：请到「设置」里补全，或改回「跟随 UDASH 的对话模型」");
      if (!model) throw new Error("评测模型设为「自定义」但没填模型名称：请到「设置」里补全，或改回「跟随 UDASH 的对话模型」");
      return {
        connection: { baseUrl, apiKey: (cfg?.api_key ?? "").trim(), model, params },
        source: "custom",
      };
    }

    const udash = await readUdashLlmConfig();
    if (!udash?.baseUrl || !udash.model) {
      throw new Error(
        "评测要用的模型还没着落：当前是「跟随 UDASH 的对话模型」，但读不到 UDASH 的模型配置。" +
          "请先在 UDASH 的设置里配好对话模型，或到「设置」里为评测单独指定一个模型。",
      );
    }
    return {
      connection: { baseUrl: udash.baseUrl, apiKey: udash.apiKey, model: udash.model, params },
      source: "inherit",
    };
  };

  /**
   * 面板用它展示"评测实际会用哪个模型"。
   * 不返回完整 apiKey，只给掩码后的形态 —— 设置页面上没有理由显示明文 Key。
   */
  ipcMain.handle("langfuse:eval:resolvedConnection", async () => {
    const { db } = ensureLangfuseReady();
    const cfg = langfuseRepo.getEvalModelConfig(db);
    const mask = (key: string) =>
      !key ? "" : key.length <= 8 ? "••••" : key.slice(0, 4) + "…" + key.slice(-4);
    try {
      const { connection, source } = await resolveEvalConnection(db, null);
      return {
        ok: true as const,
        mode: cfg?.mode ?? "inherit",
        source,
        baseUrl: connection.baseUrl,
        model: connection.model,
        apiKeyMasked: mask(connection.apiKey),
      };
    } catch (e) {
      return {
        ok: false as const,
        mode: cfg?.mode ?? "inherit",
        error: e instanceof Error ? e.message : String(e),
      };
    }
  });


  /** 试跑：不写库，只把判定结果返回给面板预览 */
  ipcMain.handle(
    "langfuse:eval:preview",
    async (
      _event,
      payload: {
        evaluatorId: string;
        target: {
          input?: unknown;
          output?: unknown;
          metadata?: unknown;
          toolCalls?: string[] | null;
          name?: string | null;
          expectedOutput?: unknown;
        };
        connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
      },
    ) => {
      const { db } = ensureLangfuseReady();
      const resolved = langfuseEval.resolveEvaluator(db, payload.evaluatorId);
      const invalid = langfuseEval.validateResolvedEvaluator(resolved);
      if (invalid) throw new Error(invalid);

      const target: langfuseEval.EvalTarget = {
        input: payload.target.input ?? null,
        output: payload.target.output ?? null,
        metadata: payload.target.metadata ?? null,
        toolCalls: payload.target.toolCalls ?? null,
        name: payload.target.name ?? null,
        expectedOutput: payload.target.expectedOutput,
      };

      if (resolved.type === "RULE") {
        // 规则型不需要连接，直接把分数草稿返回
        return {
          kind: "RULE" as const,
          drafts: langfuseEval.evaluateRule(resolved.ruleConfig!, target),
          variables: null as Record<string, string> | null,
        };
      }

      const { connection } = await resolveEvalConnection(db, payload.connectionOverride);
      const variables = langfuseEval.extractVariables(resolved.variableMapping, target);
      const drafts = await langfuseEval.evaluateLlm(
        resolved.outputDefinition!,
        resolved.promptMessages!,
        resolved.variableMapping,
        resolved.evaluatorName,
        target,
        { ...connection, ...(resolved.model ? { model: resolved.model } : {}) },
      );
      return { kind: "LLM_AS_JUDGE" as const, drafts, variables };
    },
  );

  /**
   * 对一批被评测对象跑一批评测器，写库并记一次执行。
   * 会话评测与单条 trace 评测都走这里，只是传进来的 targets 不同。
   */
  const runEvaluation = async (
    db: LangfuseDb,
    payload: {
      targets: langfuseEval.EvalTarget[];
      evaluatorIds: string[];
      sessionId?: string | null;
      datasetId?: string | null;
      ruleId?: string | null;
      workspaceRoot?: string | null;
      /** 幂等键：重跑同一任务时传入原 runId 可覆盖旧分而不是产生新的一批 */
      reuseRunId?: string | null;
      label?: string;
      connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
      temperature?: number;
      maxTokens?: number;
    },
  ) => {
    if (!payload.evaluatorIds || payload.evaluatorIds.length === 0) {
      throw new Error("没有选择任何评测器");
    }
    if (payload.targets.length === 0) {
      throw new Error("这次没有可评测的内容（该会话可能还没有追踪数据，或全部为空的模型调用）");
    }

    const evaluators = payload.evaluatorIds.map((id) => langfuseEval.resolveEvaluator(db, id));
    for (const ev of evaluators) {
      const invalid = langfuseEval.validateResolvedEvaluator(ev);
      if (invalid) throw new Error(`评测器「${ev.evaluatorName}」不可用：${invalid}`);
    }

    // 只有 LLM 型才需要连接；纯规则型不配模型也应该能跑
    const needsLlm = evaluators.some((e) => e.type === "LLM_AS_JUDGE");
    const connection = needsLlm
      ? (await resolveEvalConnection(db, payload.connectionOverride)).connection
      : null;

    const run =
      payload.reuseRunId && langfuseRepo.getRun(db, payload.reuseRunId)
        ? langfuseRepo.getRun(db, payload.reuseRunId)!
        : langfuseRepo.createRun(db, {
            kind: payload.datasetId ? "DATASET" : "EVAL",
            workspaceRoot: payload.workspaceRoot ?? null,
            sessionId: payload.sessionId ?? null,
            datasetId: payload.datasetId ?? null,
            ruleId: payload.ruleId ?? null,
            config: { evaluatorIds: payload.evaluatorIds, label: payload.label ?? null },
            status: "RUNNING",
          });

    langfuseRepo.updateRun(db, run.id, { status: "RUNNING", startedAt: Date.now() });
    // 重跑时先清掉旧分：同一个 runId 下残留在库里的是上一次的结果，
    // 不清会和本次的分混在一起（ID 相同的会被覆盖，但上次多出来的分数名不会消失）
    langfuseRepo.deleteScoresByRun(db, run.id);

    const startedAt = Date.now();
    try {
      const { scoreCount, failures } = await langfuseEval.evaluateTargets({
        db,
        runId: run.id,
        sessionId: payload.sessionId ?? null,
        evaluators,
        targets: payload.targets,
        connection: connection ?? { baseUrl: "unused://rule-only", apiKey: "", model: "unused" },
        temperature: payload.temperature,
        maxTokens: payload.maxTokens,
      });

      const status = failures.length === payload.targets.length * evaluators.length ? "FAILED" : "COMPLETED";
      langfuseRepo.updateRun(db, run.id, {
        status,
        endedAt: Date.now(),
        error: failures.length > 0 ? `${failures.length} 条评测失败，首条：${failures[0].error}` : null,
      });

      return {
        runId: run.id,
        targetCount: payload.targets.length,
        evaluatorCount: evaluators.length,
        scoreCount,
        failureCount: failures.length,
        // 只回传前若干条，避免大批失败时把日志刷爆
        failures: failures.slice(0, 20),
        elapsedMs: Date.now() - startedAt,
        status,
      };
    } catch (e) {
      langfuseRepo.updateRun(db, run.id, {
        status: "FAILED",
        endedAt: Date.now(),
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  };

  /**
   * 会话评测的目标构造。
   *
   * 优先用追踪数据（结构完整：有 span、有每步的输入输出）；追踪表里没有
   * 这个会话时**回退到 agent-core 的会话历史** —— 否则 UDASH 里那些在
   * 追踪采集上线之前就存在的对话将完全无法评测，用户会以为功能坏了。
   */
  const buildTargetsForSession = async (
    db: LangfuseDb,
    sessionId: string,
    scope: "turn" | "generation" | "both",
  ): Promise<{ targets: langfuseEval.EvalTarget[]; source: "trace" | "history" | "none" }> => {
    const fromTraces = langfuseEval.buildTargetsFromSession(db, sessionId, scope);
    if (fromTraces.length > 0) return { targets: fromTraces, source: "trace" };

    const bridge = agentBridge;
    if (!bridge) return { targets: [], source: "none" };
    try {
      const res = (await bridge.request("session/history", { sessionId })) as { history?: unknown };
      const fromHistory = langfuseEval.buildTargetsFromHistory(res?.history ?? [], scope);
      return { targets: fromHistory, source: fromHistory.length > 0 ? "history" : "none" };
    } catch {
      return { targets: [], source: "none" };
    }
  };

  /** 对已保存会话执行评测（需求 4） */
  ipcMain.handle(
    "langfuse:eval:runOnSession",
    async (
      _event,
      payload: {
        sessionId: string;
        evaluatorIds: string[];
        scope?: "turn" | "generation" | "both";
        ruleId?: string | null;
        reuseRunId?: string | null;
        connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
        temperature?: number;
        maxTokens?: number;
      },
    ) => {
      const { db, root } = ensureLangfuseReady();
      const { targets, source } = await buildTargetsForSession(
        db,
        payload.sessionId,
        payload.scope ?? "turn",
      );
      if (targets.length === 0) {
        throw new Error(
          "这个会话里没有可评测的内容：既没有追踪数据，会话历史里也没有可用的输入输出。",
        );
      }
      const result = await runEvaluation(db, {
        targets,
        evaluatorIds: payload.evaluatorIds,
        sessionId: payload.sessionId,
        ruleId: payload.ruleId ?? null,
        workspaceRoot: root,
        reuseRunId: payload.reuseRunId ?? null,
        label: `会话评测 ${payload.sessionId.slice(0, 8)}`,
        connectionOverride: payload.connectionOverride ?? null,
        temperature: payload.temperature,
        maxTokens: payload.maxTokens,
      });
      return { ...result, targetSource: source };
    },
  );

  /** 对单条 trace 执行评测（追踪页里"就这一轮打个分"） */
  ipcMain.handle(
    "langfuse:eval:runOnTrace",
    async (
      _event,
      payload: {
        traceId: string;
        evaluatorIds: string[];
        connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
      },
    ) => {
      const { db, root } = ensureLangfuseReady();
      const trace = langfuseRepo.getTrace(db, payload.traceId);
      if (!trace) throw new Error(`找不到 trace：${payload.traceId}`);
      const targets: langfuseEval.EvalTarget[] = [
        {
          input: langfuseRepo.json.parse<unknown>(trace.input, null),
          output: langfuseRepo.json.parse<unknown>(trace.output, null),
          metadata: langfuseRepo.json.parse<unknown>(trace.metadata, null),
          toolCalls: null,
          name: trace.name,
          traceId: trace.id,
        },
      ];
      return runEvaluation(db, {
        targets,
        evaluatorIds: payload.evaluatorIds,
        sessionId: trace.session_id,
        workspaceRoot: trace.workspace_root ?? root,
        label: `单轮评测 ${trace.id.slice(0, 8)}`,
        connectionOverride: payload.connectionOverride ?? null,
      });
    },
  );

  // ---- 任务执行：后台循环 + 自动推进 ----

  /** 正在执行的任务，防止重复触发（面板按钮可能被连点） */
  const runningRunIds = new Set<string>();
  /** 队列执行器是否在跑（同一时间只允许一个） */
  let queueLoopRunning = false;

  const notifyRunChanged = (runId: string) => {
    try {
      mainWindow?.webContents.send("langfuse:run-changed", { runId });
    } catch {
      /* 渲染进程可能已销毁，忽略 */
    }
  };

  /** 每轮把进度追加进 runs.config_json 里的 progress 数组，供面板显示 */
  const appendRunProgress = (
    db: LangfuseDb,
    runId: string,
    entry: Record<string, unknown>,
  ): void => {
    const run = langfuseRepo.getRun(db, runId);
    if (!run) return;
    const cfg = langfuseRepo.json.parse<Record<string, unknown>>(run.config_json, {});
    const progress = Array.isArray(cfg.progress) ? (cfg.progress as unknown[]) : [];
    progress.push({ ...entry, at: Date.now() });
    langfuseRepo.updateRun(db, runId, { config: { ...cfg, progress } });
  };

  /**
   * 自动推进裁判。
   *
   * 职责有两件（用户描述的"另一个自动推进模型"就是它）：
   *   1. 判断原始目标是否已经达成
   *   2. 没达成时，写出发给 Agent 的**下一条消息**（而不是机械地发"继续"）
   *
   * 用单独一次结构化输出调用实现，temperature=0 保证同一状态下判定稳定 ——
   * 裁判摇摆会让自动推进变成随机游走。
   */
  const judgeTaskProgress = async (
    connection: LlmConnection,
    params: {
      goal: string;
      criteria: string | null;
      iterations: Array<{ message: string; output: string }>;
      turnsUsed: number;
      maxTurns: number;
    },
  ): Promise<{ done: boolean; reason: string; nextMessage: string }> => {
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["done", "reason", "nextMessage"],
      properties: {
        done: {
          type: "boolean",
          description: "原始目标是否已经真正完成（必须有可验证的产出，不是看起来在做）",
        },
        reason: { type: "string", description: "判定理由，一到两句" },
        nextMessage: {
          type: "string",
          description: "若未完成，发给 Agent 的下一条指令；若已完成填空字符串",
        },
      },
    };

    const historyText = params.iterations
      .map(
        (it, i) =>
          `--- 第 ${i + 1} 轮 ---\n发出的指令：${it.message.slice(0, 600)}\nAgent 的产出：${it.output.slice(0, 2000)}`,
      )
      .join("\n\n");

    const messages = [
      {
        role: "system" as const,
        content:
          "你是一个任务推进裁判。另一个 Agent 正在为完成一个目标而工作。你要判断目标是否已经达成；" +
          "如果还没有，给出一条最有价值的下一步指令（会被当作新的用户消息发给它）。\n" +
          "判定要严格：只在有可验证的产出时才算完成；仅仅开始动手了、或只是说了要做什么，都不算完成。\n" +
          "下一步指令要具体、可执行，不要重复已经做过的事。若剩余轮数不多，优先让 Agent 收尾并汇报。",
      },
      {
        role: "user" as const,
        content:
          `原始目标：\n${params.goal}\n\n` +
          (params.criteria ? `额外的完成标准：\n${params.criteria}\n\n` : "") +
          `已用轮数：${params.turnsUsed} / ${params.maxTurns}\n\n` +
          `到目前为止的过程：\n${historyText || "（还没有任何轮次）"}`,
      },
    ];

    const result = await chatCompletion(connection, messages, {
      jsonSchema: { name: "task_progress", schema, description: "任务推进判定" },
      temperature: 0,
    });
    const parsed = result.json as { done?: unknown; reason?: unknown; nextMessage?: unknown } | undefined;
    return {
      done: parsed?.done === true,
      reason: typeof parsed?.reason === "string" ? parsed.reason : "",
      nextMessage: typeof parsed?.nextMessage === "string" ? parsed.nextMessage : "",
    };
  };

  type AutoContinueOptions = {
    enabled: boolean;
    /** 最多额外推进几轮（不含第一轮）。默认 4 */
    maxIterations?: number;
    /** 整个任务的总超时。默认 20 分钟 */
    timeoutMs?: number;
    /** 单独的裁判模型名；留空沿用解析出的评测模型 */
    judgeModel?: string | null;
    /** 额外的完成标准 */
    criteria?: string | null;
  };

  /**
   * 后台执行一个任务。调用方不 await（长任务不该阻塞界面），
   * 进度通过 langfuse:run-changed 通知与数据库状态暴露。
   */
  const executeRunInBackground = async (
    db: LangfuseDb,
    runId: string,
    options: { autoContinue?: AutoContinueOptions | null; evaluateAfter?: { evaluatorIds: string[]; scope?: "turn" | "generation" | "both" } | null },
  ): Promise<void> => {
    if (runningRunIds.has(runId)) return;
    const run = langfuseRepo.getRun(db, runId);
    if (!run) return;
    if (!run.prompt) {
      langfuseRepo.updateRun(db, runId, { status: "FAILED", endedAt: Date.now(), error: "没有提示词" });
      notifyRunChanged(runId);
      return;
    }

    const bridge = agentBridge;
    if (!bridge) {
      langfuseRepo.updateRun(db, runId, { status: "FAILED", endedAt: Date.now(), error: "agent-core 未启动" });
      notifyRunChanged(runId);
      return;
    }

    runningRunIds.add(runId);
    const workspaceRoot = run.workspace_root || getLangfuseRoot();
    const auto = options.autoContinue;
    const maxTurns = auto?.enabled ? Math.max(1, auto.maxIterations ?? 4) + 1 : 1;
    const deadline = Date.now() + (auto?.timeoutMs ?? 20 * 60_000);

    langfuseRepo.updateRun(db, runId, {
      status: "RUNNING",
      startedAt: Date.now(),
      error: null,
      // 记下这次的执行参数，便于事后解释"为什么跑了这么多轮"
      config: {
        ...langfuseRepo.json.parse<Record<string, unknown>>(run.config_json, {}),
        progress: [],
        autoContinue: auto?.enabled ? { maxIterations: maxTurns - 1, timeoutMs: auto.timeoutMs ?? 20 * 60_000, judgeModel: auto.judgeModel ?? null, criteria: auto.criteria ?? null } : null,
      },
    });
    notifyRunChanged(runId);

    let sessionId: string | null = null;
    const iterations: Array<{ message: string; output: string }> = [];

    try {
      const created = (await bridge.request("session/create", { workspaceRoot })) as { sessionId?: string };
      sessionId = created?.sessionId ?? null;
      if (sessionId) langfuseRepo.updateRun(db, runId, { sessionId });
      notifyRunChanged(runId);

      let currentMessage = run.prompt;
      let stoppedReason = "单轮执行完成";

      for (let turn = 1; turn <= maxTurns; turn++) {
        if (Date.now() > deadline) {
          stoppedReason = "超过总超时时间";
          break;
        }

        const turnStartedAt = Date.now();
        await bridge.request("agent/chat", {
          message: currentMessage,
          sessionId: sessionId ?? undefined,
          workspaceRoot,
        });

        // 取这一轮的产出：优先用追踪数据（结构完整），没有则回退到会话历史
        let turnOutput = "";
        try {
          const { targets, source } = await buildTargetsForSession(db, sessionId ?? "", "turn");
          void source;
          turnOutput = String(
            (targets[targets.length - 1]?.output as { text?: string } | string | null) instanceof Object
              ? ((targets[targets.length - 1]?.output as { text?: string })?.text ?? "")
              : (targets[targets.length - 1]?.output ?? ""),
          );
        } catch {
          turnOutput = "";
        }
        iterations.push({ message: currentMessage, output: turnOutput });
        appendRunProgress(db, runId, {
          turn,
          message: currentMessage,
          output: turnOutput,
          elapsedMs: Date.now() - turnStartedAt,
        });
        notifyRunChanged(runId);

        // 单轮模式：跑完就走
        if (!auto?.enabled) break;

        // 最后一轮不再判定（没有下一轮可发了），但要在进度里说明原因
        if (turn >= maxTurns) {
          stoppedReason = `达到最大轮数（${maxTurns}）`;
          appendRunProgress(db, runId, { turn, judge: { done: false, reason: stoppedReason } });
          notifyRunChanged(runId);
          break;
        }

        // 裁判判定
        let judge: { done: boolean; reason: string; nextMessage: string };
        try {
          const { connection } = await resolveEvalConnection(db, null);
          judge = await judgeTaskProgress(
            { ...connection, ...(auto.judgeModel ? { model: auto.judgeModel } : {}) },
            {
              goal: run.prompt,
              criteria: auto.criteria ?? null,
              iterations,
              turnsUsed: turn,
              maxTurns,
            },
          );
        } catch (e) {
          // 裁判调用失败不该把任务判成失败：已经跑出来的轮次是有价值的。
          // 停止自动推进并把原因写清楚，让用户决定是否手动再跑。
          stoppedReason = `裁判模型调用失败，已停止自动推进：${e instanceof Error ? e.message : String(e)}`;
          appendRunProgress(db, runId, { turn, judge: { error: stoppedReason } });
          notifyRunChanged(runId);
          break;
        }

        appendRunProgress(db, runId, { turn, judge });
        notifyRunChanged(runId);

        if (judge.done) {
          stoppedReason = `裁判判定目标已达成：${judge.reason}`;
          break;
        }
        if (!judge.nextMessage.trim()) {
          stoppedReason = "裁判未给出下一步指令，已停止";
          break;
        }
        currentMessage = judge.nextMessage;
      }

      langfuseRepo.updateRun(db, runId, {
        status: "COMPLETED",
        endedAt: Date.now(),
        error: stoppedReason,
      });
      notifyRunChanged(runId);

      // 可选：跑完立刻评测
      if (options.evaluateAfter?.evaluatorIds?.length && sessionId) {
        try {
          const evaluators = options.evaluateAfter.evaluatorIds.map((id) =>
            langfuseEval.resolveEvaluator(db, id),
          );
          const needsLlm = evaluators.some((e) => e.type === "LLM_AS_JUDGE");
          let connection: LlmConnection | null = null;
          if (needsLlm) connection = (await resolveEvalConnection(db, null)).connection;

          const { targets } = await buildTargetsForSession(
            db,
            sessionId,
            options.evaluateAfter.scope ?? "turn",
          );
          if (targets.length > 0) {
            const evalRun = langfuseRepo.createRun(db, {
              kind: "EVAL",
              status: "RUNNING",
              sessionId,
              workspaceRoot,
              config: { evaluatorIds: options.evaluateAfter.evaluatorIds, parentSessionRun: runId },
            });
            const { failures } = await langfuseEval.evaluateTargets({
              db,
              runId: evalRun.id,
              sessionId,
              evaluators,
              targets,
              connection: connection ?? { baseUrl: "unused://rule-only", apiKey: "", model: "unused" },
            });
            langfuseRepo.updateRun(db, evalRun.id, {
              status: "COMPLETED",
              startedAt: Date.now(),
              endedAt: Date.now(),
              error: failures.length > 0 ? `${failures.length} 条评测失败` : null,
            });
            notifyRunChanged(evalRun.id);
          }
        } catch (e) {
          // 自动评测失败不影响任务本身的状态，单独记一条评测失败
          process.stderr.write(
            `[langfuse] 自动评测失败: ${e instanceof Error ? e.message : String(e)}\n`,
          );
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      langfuseRepo.updateRun(db, runId, {
        status: "FAILED",
        endedAt: Date.now(),
        error: message,
        sessionId,
      });
      appendRunProgress(db, runId, { error: message });
      notifyRunChanged(runId);
    } finally {
      runningRunIds.delete(runId);
    }
  };

  /**
   * 启动任务执行。**立即返回**，不等任务跑完 ——
   * 一个自动推进的任务可能跑几分钟，让 IPC 一直挂着会让界面卡在"执行中"且
   * 看不到任何中间过程。进度通过 langfuse:run-changed 通知推给面板。
   */
  ipcMain.handle(
    "langfuse:runs:execute",
    async (
      _event,
      payload: {
        runId: string;
        autoContinue?: AutoContinueOptions | null;
        evaluateAfter?: { evaluatorIds: string[]; scope?: "turn" | "generation" | "both" } | null;
      },
    ) => {
      const { db } = ensureLangfuseReady();
      const run = langfuseRepo.getRun(db, payload.runId);
      if (!run) throw new Error(`任务不存在：${payload.runId}`);
      if (runningRunIds.has(payload.runId)) return { started: false, reason: "该任务正在执行中" };
      void executeRunInBackground(db, payload.runId, {
        autoContinue: payload.autoContinue ?? null,
        evaluateAfter: payload.evaluateAfter ?? null,
      });
      return { started: true };
    },
  );

  /**
   * 串行执行队列里所有待执行任务。
   *
   * 也做成后台：它可能连续跑很多个任务。返回时只说明"已开始，处理了多少个"，
   * 每个任务的实际状态由面板通过通知刷新。
   */
  ipcMain.handle("langfuse:runs:executeQueue", async (_event, payload: { limit?: number } | undefined) => {
    const { db } = ensureLangfuseReady();
    if (queueLoopRunning) return { started: false, reason: "队列已在执行中", processed: 0, results: [] };

    const limit = payload?.limit && payload.limit > 0 ? payload.limit : 20;
    const claimed: Array<{ runId: string; autoContinue: AutoContinueOptions | null; evaluateAfter: { evaluatorIds: string[]; scope?: "turn" | "generation" | "both" } | null }> = [];

    // 先把要跑的任务全部 claim 下来（置为 RUNNING），避免执行过程中被别的入口再次选中
    for (let i = 0; i < limit; i++) {
      const next = langfuseRepo.claimNextPendingRun(db);
      if (!next) break;
      const cfg = langfuseRepo.json.parse<{
        autoContinue?: AutoContinueOptions | null;
        evaluateAfter?: { evaluatorIds: string[]; scope?: "turn" | "generation" | "both" } | null;
      } | null>(next.config_json, null);
      claimed.push({
        runId: next.id,
        autoContinue: cfg?.autoContinue ?? null,
        evaluateAfter: cfg?.evaluateAfter ?? null,
      });
    }

    if (claimed.length === 0) return { started: false, reason: "队列里没有待执行的任务", processed: 0, results: [] };

    queueLoopRunning = true;
    void (async () => {
      try {
        for (const item of claimed) {
          await executeRunInBackground(db, item.runId, {
            autoContinue: item.autoContinue,
            evaluateAfter: item.evaluateAfter,
          });
        }
      } finally {
        queueLoopRunning = false;
      }
    })();

    return {
      started: true,
      processed: claimed.length,
      results: claimed.map((c) => ({ runId: c.runId, sessionId: null, status: "RUNNING" })),
    };
  });

  // --- 追踪补建 ---
  //
  // 追踪采集是后加的能力，UDASH 里既有的会话都没有追踪数据。这个通道把
  // agent-core 的会话记录转成 traces + observations 落库，让历史对话也能在
  // 追踪视图里查看、也能走追踪路径被评测。
  // 补建出的记录带 synthesized 标记，且不含编造的耗时/用量（详见 langfuse-backfill.ts）。
  ipcMain.handle("langfuse:traces:backfill", async (_event, sessionId: string) => {
    const { db, root } = ensureLangfuseReady();
    if (!sessionId) throw new Error("缺少 sessionId");

    const bridge = agentBridge;
    if (!bridge) throw new Error("agent-core 未启动，无法读取会话记录");
    const res = (await bridge.request("session/history", { sessionId })) as { history?: unknown };
    const records = langfuseBackfill.buildBackfillRecords(res?.history ?? [], sessionId, root);

    if (records.traces.length === 0) {
      return {
        turns: 0,
        observations: 0,
        skippedTurns: records.skippedTurns,
        message: "这个会话里没有可重建的内容（没有用户消息也没有助手回复）",
      };
    }

    let observationCount = 0;
    for (const item of records.traces) {
      langfuseRepo.upsertTraceWithObservations(db, item.trace, item.observations);
      observationCount += item.observations.length;
    }
    notifyRunChanged(`backfill:${sessionId}`);
    return {
      turns: records.traces.length,
      observations: observationCount,
      skippedTurns: records.skippedTurns,
      message: `已从会话记录重建 ${records.traces.length} 轮、${observationCount} 个观测`,
    };
  });

  // --- 导出落盘 ---
  //
  // 统一写到 <root>/exports 下，不弹保存对话框：面板只需要"把内容变成文件、
  // 告诉我路径"，用户拿到路径后可以用 openExplorer 定位。这样既省一个系统对话框，
  // 也让所有导出物集中在一处便于查找。CSV 导出与"导出对话"共用这条通道。
  ipcMain.handle(
    "langfuse:writeExport",
    async (_event, fileName: string, content: string, subdir?: string) => {
      const { exportDir } = ensureLangfuseReady();
      // 只取文件名部分，防止调用方用 ../ 逃出导出目录
      const safeName = path.basename(String(fileName || "export.txt"));
      const targetDir = subdir ? path.join(exportDir, path.basename(String(subdir))) : exportDir;
      if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
      const target = path.join(targetDir, safeName);
      await fsp.writeFile(target, String(content ?? ""), "utf-8");
      return { path: target, dir: targetDir, bytes: Buffer.byteLength(String(content ?? ""), "utf-8") };
    },
  );
}

/** 注册 Langfuse 相关的 host RPC handler（agent-core 侧调用，用于追踪采集） */
function registerLangfuseHostHandlers(bridge: AgentBridge): void {
  /**
   * 采集开关查询。agent-core 在每轮开始时问一次并缓存 30 秒 ——
   * 开关的**判定**始终在主进程（唯一真源），agent-core 只缓存结果，
   * 这样被关掉的项目连观测树都不会构造，也就不会白白传输大 payload。
   */
  bridge.onHostRequest("langfuse/trace/enabled", async (params: any) => {
    const { db } = ensureLangfuseReady();
    const workspaceRoot = params?.workspaceRoot ?? null;
    return { enabled: langfuseRepo.isTraceEnabled(db, workspaceRoot) };
  });

  /**
   * 追踪采集入口。agent-core 每完成一个 turn 调用一次，批量提交该 turn 的
   * trace 与其全部 observations —— 一次 RPC 落一整轮，避免每个 span 一次小请求。
   */
  bridge.onHostRequest("langfuse/trace/upsert", async (params: any) => {
    const { db } = ensureLangfuseReady();
    const trace = params?.trace;
    if (!trace?.id || !trace?.sessionId) {
      throw new Error("langfuse/trace/upsert: trace.id 与 trace.sessionId 必填");
    }
    if (!langfuseRepo.isTraceEnabled(db, trace.workspaceRoot ?? null)) {
      return { skipped: true, reason: "trace-disabled" };
    }
    const observations = Array.isArray(params?.observations) ? params.observations : [];
    langfuseRepo.upsertTraceWithObservations(db, trace, observations);
    // 通知渲染层刷新追踪视图（若正开着 Langfuse 面板）
    mainWindow?.webContents.send("langfuse:trace-changed", { traceId: trace.id });
    return { skipped: false, observations: observations.length };
  });
}

// ============================================================
// 便携记录（QuickRecorder / 快捷记录器的 UDash 移植）
// ============================================================
//
// 数据目录：<userData>/learn/record
//   config.json       路径与配色（唯一由 UDash 自己定义的格式）
//   便携记录.txt      正文，QuickRecorder 兼容格式
//   语录.txt          一行一条
//   待办.txt          内容|yyyy-MM-dd
//   热力图数据.txt    年份,月.日,分钟
//
// 渲染层（对话框/文本编辑）与 agent-core（study 模式工具）走的是同一组
// record-store 函数，任一侧写入后广播 learn:record-changed，另一侧刷新。

/** 便携记录的数据目录：<userData>/learn/record */
function getRecordDir(): string {
  return path.join(getLearnRoot(), "record");
}

/** 幂等准备记录目录与配置，返回当前配置（每次都从磁盘重读，改完立即生效） */
function ensureRecordConfig(): { dir: string; configPath: string; config: recordRepo.RecordConfig } {
  const dir = getRecordDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const configPath = path.join(dir, "config.json");
  return { dir, configPath, config: recordRepo.loadConfig(configPath, dir) };
}

function readRecordSnapshot(): recordRepo.RecordSnapshot {
  const { config } = ensureRecordConfig();
  return recordRepo.snapshot(config);
}

function notifyRecordChanged(): void {
  if (!mainWindow || mainWindow.webContents.isDestroyed()) return;
  try {
    mainWindow.webContents.send("learn:record-changed");
  } catch {
    // 渲染进程已退出
  }
}

/**
 * 读配置 → 执行写入 → 广播 → 返回最新快照。
 * 前端的对话框与 study 模式的工具都经这条路径落盘，保证两侧视图都不会停在旧数据上。
 */
function mutateRecord(fn: (config: recordRepo.RecordConfig) => void): recordRepo.RecordSnapshot {
  const { config } = ensureRecordConfig();
  fn(config);
  notifyRecordChanged();
  return recordRepo.snapshot(config);
}

/** 主窗口可能已销毁，dialog 的重载需要区分 */
function pickOpenFile(title: string, defaultPath?: string): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title,
    defaultPath,
    properties: ["openFile"],
    filters: [{ name: "文本文件", extensions: ["txt"] }],
  };
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  return (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)).then(
    (r) => (r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]),
  );
}

function pickSaveFile(title: string, defaultPath?: string): Promise<string | null> {
  const options: Electron.SaveDialogOptions = {
    title,
    defaultPath,
    filters: [{ name: "文本文件", extensions: ["txt"] }],
  };
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  return (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)).then((r) =>
    r.canceled || !r.filePath ? null : r.filePath,
  );
}

/** 把 payload 里的 target 规整成 store 认识的形状（缺字段返回 undefined） */
function asTimeTarget(raw: any): recordRepo.TimeEntryTarget | undefined {
  if (!raw || typeof raw !== "object" || !raw.date || !raw.timeOfDay) return undefined;
  return {
    date: String(raw.date),
    timeOfDay: String(raw.timeOfDay),
    classHour: Number(raw.classHour) || 0,
    minutes: Number(raw.minutes) || 0,
    label: raw.label ?? null,
    content: String(raw.content ?? ""),
  };
}

function asContentTarget(raw: any): recordRepo.ContentTarget | undefined {
  if (!raw || typeof raw !== "object" || !raw.date || !raw.key) return undefined;
  return { date: String(raw.date), key: String(raw.key) };
}

function applyEntryUpsert(config: recordRepo.RecordConfig, payload: any): void {
  const doc = recordRepo.loadDoc(config);
  const value = payload?.value ?? {};
  if (payload?.kind === "content") {
    recordRepo.upsertContent(
      doc,
      String(value.date ?? ""),
      String(value.key ?? ""),
      String(value.content ?? ""),
      asContentTarget(payload?.target),
    );
  } else {
    recordRepo.upsertTimeEntry(
      doc,
      String(value.date ?? ""),
      String(value.timeOfDay ?? ""),
      {
        classHour: Number(value.classHour) || 1,
        minutes: Number(value.minutes) || 0,
        label: value.label ?? null,
        content: String(value.content ?? ""),
      },
      asTimeTarget(payload?.target),
    );
  }
  recordRepo.saveDoc(config, doc);
}

function applyEntryDelete(config: recordRepo.RecordConfig, payload: any): { deleted: boolean } {
  const doc = recordRepo.loadDoc(config);
  const deleted =
    payload?.kind === "content"
      ? (() => {
          const target = asContentTarget(payload?.target);
          return target ? recordRepo.deleteContent(doc, target) : false;
        })()
      : (() => {
          const target = asTimeTarget(payload?.target);
          return target ? recordRepo.deleteTimeEntry(doc, target) : false;
        })();
  if (deleted) recordRepo.saveDoc(config, doc);
  return { deleted };
}

function applyTodoUpsert(config: recordRepo.RecordConfig, payload: any): void {
  const todos = recordRepo.loadTodos(config);
  const value = payload?.value ?? {};
  const item: recordRepo.TodoItem = {
    content: String(value.content ?? "").trim(),
    deadline: String(value.deadline ?? "").trim(),
  };
  const index = Number.isFinite(Number(payload?.index)) ? Number(payload.index) : -1;
  if (index >= 0 && index < todos.length) todos[index] = item;
  else todos.push(item);
  recordRepo.saveTodos(config, todos);
}

function applyTodoDelete(config: recordRepo.RecordConfig, payload: any): { deleted: boolean } {
  const todos = recordRepo.loadTodos(config);
  const index = Number(payload?.index);
  if (!Number.isFinite(index) || index < 0 || index >= todos.length) return { deleted: false };
  todos.splice(index, 1);
  recordRepo.saveTodos(config, todos);
  return { deleted: true };
}

/** 注册便携记录的 IPC（渲染进程调用） */
function registerRecordIpc(): void {
  ipcMain.handle("record:load", async () => readRecordSnapshot());

  // 正文区手改后「确认修改」：与 Java 一样先解析回结构、再按规范格式写回
  ipcMain.handle("record:saveText", async (_e, text: string) =>
    mutateRecord((config) => {
      recordRepo.saveDoc(config, recordRepo.parseDoc(String(text ?? "")));
    }),
  );

  ipcMain.handle("record:entry/upsert", async (_e, payload: any) =>
    mutateRecord((config) => applyEntryUpsert(config, payload)),
  );

  ipcMain.handle("record:entry/delete", async (_e, payload: any) =>
    mutateRecord((config) => applyEntryDelete(config, payload)),
  );

  ipcMain.handle("record:todo/upsert", async (_e, payload: any) =>
    mutateRecord((config) => applyTodoUpsert(config, payload)),
  );

  ipcMain.handle("record:todo/delete", async (_e, payload: any) =>
    mutateRecord((config) => applyTodoDelete(config, payload)),
  );

  ipcMain.handle("record:quotes/save", async (_e, quotes: string[]) =>
    mutateRecord((config) => {
      recordRepo.saveQuotes(
        config,
        (Array.isArray(quotes) ? quotes : []).map((q) => String(q).trim()).filter(Boolean),
      );
    }),
  );

  ipcMain.handle("record:config/save", async (_e, patch: any) =>
    mutateRecord((config) => {
      const { configPath } = ensureRecordConfig();
      const next: recordRepo.RecordConfig = {
        ...config,
        recordPath: typeof patch?.recordPath === "string" && patch.recordPath.trim() ? patch.recordPath : config.recordPath,
        quotesPath: typeof patch?.quotesPath === "string" && patch.quotesPath.trim() ? patch.quotesPath : config.quotesPath,
        todoPath: typeof patch?.todoPath === "string" && patch.todoPath.trim() ? patch.todoPath : config.todoPath,
        heatmapPath: typeof patch?.heatmapPath === "string" && patch.heatmapPath.trim() ? patch.heatmapPath : config.heatmapPath,
      };
      // 旧版本会带 theme / colors 过来（便携记录自己的配色）。视觉已改为跟随
      // CodeDash 的设计令牌，这些字段直接忽略，但也不报错 —— 老前端不会因此崩。
      recordRepo.saveConfig(configPath, next);
      Object.assign(config, next);
    }),
  );

  /**
   * 一键生成学习周报。
   *
   * 周报同时汇总两个数据源：便携记录的学习时长、题库的练习记录（见 record-report.ts）。
   * 落盘位置是资料文件夹下的 `周报/`，所以它会立刻出现在左栏的「文件夹」段里，
   * 也可以用 Monaco 直接改。同一周重复生成会覆盖同名文件。
   */
  ipcMain.handle("record:weeklyReport", async (_e, weekOffset = 0) => {
    try {
      const { config } = ensureRecordConfig();
      const { filesDir, db } = ensureLearnReady();

      const offset = Number(weekOffset) || 0;
      const range = reportRepo.weekRange(offset);
      const prevRange = reportRepo.weekRange(offset - 1);
      const snap = recordRepo.snapshot(config);

      const practice = learnRepo.practiceRangeStats(db, range.start, range.end);
      const prevPractice = learnRepo.practiceRangeStats(db, prevRange.start, prevRange.end);

      const report = reportRepo.buildWeeklyReport({
        doc: snap.doc,
        todos: snap.todos,
        practice,
        prevPractice,
        range,
        prevRange,
      });

      if (!report.hasData) {
        return { ok: false, reason: "empty", start: range.start, end: range.end };
      }

      const dir = path.join(filesDir, "周报");
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, reportRepo.reportFileName(range));
      fs.writeFileSync(target, report.markdown, "utf-8");

      return {
        ok: true,
        path: target,
        markdown: report.markdown,
        start: range.start,
        end: range.end,
        minutes: report.minutes,
        practice: report.practice,
      };
    } catch (e) {
      return { ok: false, reason: "error", message: e instanceof Error ? e.message : String(e) };
    }
  });

  // 新建 / 切换正文文件（对应 Java 的「新建/切换文本」）
  ipcMain.handle("record:pickFile", async (_e, mode: "new" | "open") => {
    const { config, configPath } = ensureRecordConfig();
    if (mode === "new") {
      const picked = await pickSaveFile("新建记录文件", path.join(app.getPath("home"), "便携记录.txt"));
      if (!picked) return { ok: false };
      const target = picked.toLowerCase().endsWith(".txt") ? picked : `${picked}.txt`;
      recordRepo.saveConfig(configPath, { ...config, recordPath: target });
      notifyRecordChanged();
      return { ok: true, path: target };
    }
    const picked = await pickOpenFile("选择记录文件", config.recordPath);
    if (!picked) return { ok: false };
    recordRepo.saveConfig(configPath, { ...config, recordPath: picked });
    notifyRecordChanged();
    return { ok: true, path: picked };
  });

  // 让用户单独挑某个附属文件（语录 / 待办 / 热力图）
  ipcMain.handle("record:pickAuxFile", async (_e, kind: "quotes" | "todo" | "heatmap") => {
    const { config, configPath } = ensureRecordConfig();
    const current = kind === "quotes" ? config.quotesPath : kind === "todo" ? config.todoPath : config.heatmapPath;
    const picked = await pickOpenFile("选择文件", current);
    if (!picked) return { ok: false };
    const next = { ...config };
    if (kind === "quotes") next.quotesPath = picked;
    else if (kind === "todo") next.todoPath = picked;
    else next.heatmapPath = picked;
    recordRepo.saveConfig(configPath, next);
    notifyRecordChanged();
    return { ok: true, path: picked };
  });

  /**
   * 一键指向 Java 版 QuickRecorder 的数据：
   * 选它的主记录文件，然后尽量把同目录 / 配置里写明的语录与待办文件一起接过来。
   */
  ipcMain.handle("record:importJava", async () => {
    const { config, configPath } = ensureRecordConfig();
    const picked = await pickOpenFile("选择 QuickRecorder 的主记录文件（快捷记录器.txt）", app.getPath("home"));
    if (!picked) return { ok: false };

    const dir = path.dirname(picked);
    const next: recordRepo.RecordConfig = { ...config, recordPath: picked };

    // Java 把附属文件路径记在 QuickRecordConfig.txt 里（key=value）
    const javaCfgPath = path.join(dir, "QuickRecordConfig.txt");
    const javaCfg = new Map<string, string>();
    try {
      for (const line of fs.readFileSync(javaCfgPath, "utf-8").split(/\r?\n/)) {
        const idx = line.indexOf("=");
        if (idx > 0) javaCfg.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
      }
    } catch {
      // 没有配置文件就走同目录同名文件的兜底
    }

    const pickSibling = (fromConfig: string | undefined, fallbackName: string): string | null => {
      if (fromConfig && fs.existsSync(fromConfig)) return fromConfig;
      const sibling = path.join(dir, fallbackName);
      return fs.existsSync(sibling) ? sibling : null;
    };

    const quotes = pickSibling(javaCfg.get("quotesStoragePath"), "语录录存储.txt");
    if (quotes) next.quotesPath = quotes;
    const todos = pickSibling(javaCfg.get("todoStoragePath"), "待办事项.txt");
    if (todos) next.todoPath = todos;
    const heatmap = pickSibling(undefined, "热力图数据.txt");
    if (heatmap) next.heatmapPath = heatmap;

    recordRepo.saveConfig(configPath, next);
    notifyRecordChanged();
    return {
      ok: true,
      path: picked,
      linked: {
        quotes: quotes ?? null,
        todos: todos ?? null,
        heatmap: heatmap ?? null,
      },
    };
  });

  /** 用系统默认程序打开记录所在目录 */
  ipcMain.handle("record:revealPath", async () => {
    const { config } = ensureRecordConfig();
    const { shell } = await import("electron");
    shell.showItemInFolder(config.recordPath);
    return true;
  });
}

/** 注册便携记录的 host RPC（agent-core 的 study 模式工具调用） */
function registerRecordHostHandlers(bridge: AgentBridge): void {
  bridge.onHostRequest("record/get", async () => {
    const { config } = ensureRecordConfig();
    const snap = recordRepo.snapshot(config);
    return {
      path: config.recordPath,
      text: recordRepo.serializeDoc(snap.doc, { tabContent: false }),
      doc: snap.doc,
      stats: snap.stats,
      todos: snap.todos,
    };
  });

  bridge.onHostRequest("record/entry/upsert", async (params: any) => {
    const snap = mutateRecord((config) => applyEntryUpsert(config, params));
    return { doc: snap.doc, text: recordRepo.serializeDoc(snap.doc, { tabContent: false }) };
  });

  bridge.onHostRequest("record/entry/delete", async (params: any) => {
    const { config } = ensureRecordConfig();
    const result = applyEntryDelete(config, params);
    if (result.deleted) notifyRecordChanged();
    return result;
  });

  bridge.onHostRequest("record/todo/upsert", async (params: any) => {
    const snap = mutateRecord((config) => applyTodoUpsert(config, params));
    return { todos: snap.todos };
  });

  bridge.onHostRequest("record/todo/delete", async (params: any) => {
    const { config } = ensureRecordConfig();
    const result = applyTodoDelete(config, params);
    if (result.deleted) notifyRecordChanged();
    return result;
  });
}

// --- 创建窗口 ---
function createWindow() {
  // 去除 X-Frame-Options 和 CSP frame-ancestors 限制，允许任意网站在 iframe 中嵌入
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    delete headers["x-frame-options"];
    delete headers["X-Frame-Options"];
    if (headers["content-security-policy"]) {
      const cspHeaders = Array.isArray(headers["content-security-policy"])
        ? headers["content-security-policy"]
        : [headers["content-security-policy"]];
      headers["content-security-policy"] = cspHeaders.map((h) =>
        h.replace(/frame-ancestors\s+[^;]+;?/gi, "").replace(/;;/g, ";"),
      );
    }
    callback({ responseHeaders: headers });
  });

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    title: "CodeDash",
    icon: path.join(__dirname, "..", "public", "icon-codedash.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // 拦截所有新窗口请求 → 转为浏览器新标签页
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url && url !== 'about:blank') {
      mainWindow?.webContents.send("browser:open-tab", url);
    }
    return { action: "deny" };
  });

  // 启动 agent-core
  const agentPath = app.isPackaged
    ? path.join(process.resourcesPath, "agent-core", "dist", "index.js")
    : path.join(__dirname, "..", "..", "agent-core", "src", "index.ts");
  agentBridge = new AgentBridge(agentPath);

  // 注册主机端文件 I/O 处理器
  registerHostHandlers(agentBridge);

  // 注册 Git IPC 处理器
  registerGitHandlers();

  // 注册 learn 模式的 host RPC（study 工具）与 IPC（渲染层）
  registerLearnHostHandlers(agentBridge);
  registerLearnIpc();

  // 注册 Langfuse 单例项目的 host RPC（追踪采集）与 IPC（渲染层）
  registerLangfuseHostHandlers(agentBridge);
  registerLangfuseIpc();

  // 注册便携记录（QuickRecorder 移植）的 IPC 与 host RPC
  registerRecordIpc();
  registerRecordHostHandlers(agentBridge);

  // 注册 ask_user 的作答通道（交互式提问卡片）
  registerAskHandlers(agentBridge);

  // 转发 agent-core 通知给渲染进程（渲染进程崩溃后静默丢弃）
  agentBridge.on("notification", (method, params) => {
    if (!mainWindow || mainWindow.webContents.isDestroyed()) return;
    try {
      mainWindow.webContents.send("agent:notification", { method, params });
    } catch {
      // 渲染进程已崩溃，停止转发
    }
  });

  // --- IPC handlers ---

  // agent:request — 转发到 agent-core
  ipcMain.handle("agent:request", async (_event, method: string, params?: unknown) => {
    if (!agentBridge) throw new Error("Agent not started");
    return agentBridge.request(method, params);
  });

  // dialog:openFolder — 打开文件夹对话框
  ipcMain.handle("dialog:openFolder", async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ["openDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // dir:scan — 扫描目录返回文件树
  ipcMain.handle("dir:scan", async (_event, dirPath: string) => {
    return await scanDir(dirPath);
  });

  // project:readConfig — 读取 .udash/project.json
  ipcMain.handle("project:readConfig", async (_event, dirPath: string) => {
    try {
      const configPath = path.join(dirPath, ".udash", "project.json");
      if (!fs.existsSync(configPath)) return null;
      const raw = fs.readFileSync(configPath, "utf-8");
      return JSON.parse(raw);
    } catch {
      return null;
    }
  });

  // project:writeConfig — 写入 .udash/project.json
  ipcMain.handle("project:writeConfig", async (_event, dirPath: string, config: { type: string; metadata?: Record<string, unknown> }) => {
    try {
      const udashDir = path.join(dirPath, ".udash");
      if (!fs.existsSync(udashDir)) {
        fs.mkdirSync(udashDir, { recursive: true });
      }
      const configPath = path.join(udashDir, "project.json");
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // dir:isEmpty — 检查目录是否为空 (忽略以 . 开头的文件和 node_modules)
  ipcMain.handle("dir:isEmpty", async (_event, dirPath: string) => {
    try {
      if (!fs.existsSync(dirPath)) return true;
      const entries = fs.readdirSync(dirPath);
      const visible = entries.filter((e) => !e.startsWith(".") && e !== "node_modules");
      return visible.length === 0;
    } catch {
      return false;
    }
  });

  // file:read — 直接读取文件内容返回
  ipcMain.handle("file:read", async (_event, filePath: string) => {
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      return { content };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });

  // file:write — 直接写入文件内容（编辑器选择修改）
  ipcMain.handle("file:write", async (_event, filePath: string, content: string) => {
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, content, "utf-8");
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // file:create — 创建空文件
  ipcMain.handle("file:create", async (_event, filePath: string) => {
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, "", "utf-8");
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // dir:create — 创建文件夹
  ipcMain.handle("dir:create", async (_event, dirPath: string) => {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // file:delete — 删除文件或文件夹
  ipcMain.handle("file:delete", async (_event, targetPath: string) => {
    try {
      const stat = fs.statSync(targetPath);
      if (stat.isDirectory()) {
        fs.rmSync(targetPath, { recursive: true, force: true });
      } else {
        fs.unlinkSync(targetPath);
      }
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // file:rename — 重命名文件或文件夹
  ipcMain.handle("file:rename", async (_event, oldPath: string, newPath: string) => {
    try {
      fs.renameSync(oldPath, newPath);
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // shell:openExplorer — 在资源管理器中打开
  ipcMain.handle("shell:openExplorer", async (_event, targetPath: string) => {
    try {
      const { shell } = await import("electron");
      const stat = fs.statSync(targetPath);
      shell.showItemInFolder(stat.isDirectory() ? targetPath : targetPath);
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // terminal:create — 在指定目录创建 PTY
  ipcMain.handle("terminal:create", async (_event, winId: string, cwd: string) => {
    return spawnPtyForWindow(winId, cwd);
  });

  // terminal:write — 向 PTY 写入数据
  ipcMain.on("terminal:write", (_event, winId: string, data: string) => {
    const pty = terminals.get(winId);
    if (pty) pty.write(data);
  });

  // terminal:resize — 调整 PTY 大小
  ipcMain.on("terminal:resize", (_event, winId: string, cols: number, rows: number) => {
    const pty = terminals.get(winId);
    if (pty) pty.resize(cols, rows);
  });

  // terminal:kill — 销毁 PTY
  ipcMain.on("terminal:kill", (_event, winId: string) => {
    const pty = terminals.get(winId);
    if (pty) { pty.kill(); terminals.delete(winId); }
  });

  // shell/openTerminal — 在指定目录打开外部终端 (Powershell 优先)
  ipcMain.handle("shell:openTerminal", async (_event, cwd: string) => {
    try {
      const os = await import("node:os");
      const platform = os.platform();
      let cmd: string;
      let args: string[];

      if (platform === "win32") {
        // Windows: 优先 Powershell，回退 cmd
        const psPath = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
        try {
          fs.accessSync(psPath, fs.constants.X_OK);
          cmd = "start";
          args = ["powershell.exe", "-NoExit", "-Command", `Set-Location '${cwd}'`];
        } catch {
          cmd = "start";
          args = ["cmd.exe", "/K", `cd /d "${cwd}"`];
        }
      } else if (platform === "darwin") {
        cmd = "open";
        args = ["-a", "Terminal", cwd];
      } else {
        // Linux: 尝试常见终端模拟器
        const terms = ["gnome-terminal", "x-terminal-emulator", "xterm", "konsole"];
        cmd = "";
        for (const t of terms) {
          try {
            const { execSync } = await import("node:child_process");
            execSync(`which ${t}`, { stdio: "ignore" });
            cmd = t;
            break;
          } catch {
            continue;
          }
        }
        if (!cmd) {
          return { success: false, error: "No terminal emulator found on Linux" };
        }
        args = ["--working-directory", cwd];
      }

      const { spawn } = await import("node:child_process");
      const proc = spawn(cmd, args, {
        shell: true,
        detached: true,
        stdio: "ignore",
        cwd,
      });
      proc.unref();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // --- 窗口控制 ---
  ipcMain.on("window:minimize", () => mainWindow?.minimize());
  ipcMain.on("window:maximize", () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });
  ipcMain.on("window:close", () => mainWindow?.close());
  ipcMain.handle("window:isMaximized", () => mainWindow?.isMaximized() ?? false);

  // --- BrowserView 前端控制 ---
  ipcMain.handle("browser:hide", async () => {
    hideBrowserView();
    mainWindow?.webContents.send("browser:state", { visible: false });
    return { success: true };
  });

  // --- 系统桌面通知（通过 Electron 主进程 Notification 模块） ---
  ipcMain.handle("notification:show", async (_event, title: string, body: string) => {
    try {
      const n = new Notification({ title, body, silent: true });
      n.show();
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    }
  });

  // --- Vosk STT（语音转文字） ---

  /** STT 配置文件路径 */
  const STT_CONFIG_PATH = path.join(app.getPath("userData"), "stt-config.json");

  function readSttConfig(): { modelPath?: string } {
    try {
      if (fs.existsSync(STT_CONFIG_PATH)) {
        return JSON.parse(fs.readFileSync(STT_CONFIG_PATH, "utf-8"));
      }
    } catch { /* ignore */ }
    return {};
  }

  // ---- 流式 STT 状态 ----
  let sttStreamWorker: ReturnType<typeof spawn> | null = null;

  /** 查找 Vosk 中文模型目录，优先级：用户设置 > env > 项目根 > userData */
  function resolveVoskModelPath(): string | null {
    const cfg = readSttConfig();
    const candidates = [
      cfg.modelPath,
      process.env.VOSK_MODEL_PATH,
      path.join(process.cwd(), "vosk-model-cn-0.22"),
      path.join(app.getPath("userData"), "vosk-model-cn-0.22"),
    ];
    for (const p of candidates) {
      if (p && fs.existsSync(p) && fs.existsSync(path.join(p, "am"))) {
        return p;
      }
    }
    return null;
  }

  ipcMain.handle("stt:checkModel", async () => {
    const modelPath = resolveVoskModelPath();
    return { available: !!modelPath, modelPath };
  });

  ipcMain.handle("stt:setModelPath", async (_event, p: string) => {
    try {
      const dir = p.trim();
      if (dir && !fs.existsSync(dir)) {
        return { success: false, error: "目录不存在" };
      }
      if (dir && !fs.existsSync(path.join(dir, "am"))) {
        return { success: false, error: "该目录不包含 Vosk 模型（缺少 am 子目录）" };
      }
      fs.writeFileSync(STT_CONFIG_PATH, JSON.stringify({ modelPath: dir || undefined }, null, 2));
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle("stt:openModelFolder", async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: "选择 Vosk 模型目录",
      properties: ["openDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle("stt:recognize", async (_event, pcmBase64: string) => {
    const modelPath = resolveVoskModelPath();
    if (!modelPath) {
      return { success: false, error: "Vosk 中文模型未找到。请下载 vosk-model-cn-0.22 并放到项目根目录。" };
    }

    const workerPath = app.isPackaged
      ? path.join(__dirname, "stt-worker.js")
      : path.join(__dirname, "..", "electron", "stt-worker.js");
    const tmpFile = path.join(os.tmpdir(), `udash-stt-${Date.now()}.pcm`);

    try {
      // 写入临时 PCM 文件
      fs.writeFileSync(tmpFile, Buffer.from(pcmBase64, "base64"));

      // spawn 独立 Node 进程执行识别
      const result = await new Promise<{ success: boolean; text?: string; error?: string }>((resolve) => {
        const child = spawn("node", [workerPath, modelPath, tmpFile], {
          env: {
            ...process.env,
            NODE_PATH: path.join(__dirname, "..", "node_modules"),
          },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 30000, // 30s 超时
        });

        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
        child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));

        child.on("close", (code) => {
          if (code !== 0) {
            resolve({ success: false, error: stderr || `Worker exited with code ${code}` });
          } else {
            try {
              resolve(JSON.parse(stdout));
            } catch {
              resolve({ success: false, error: "无法解析识别结果" });
            }
          }
        });

        child.on("error", (err) => {
          resolve({ success: false, error: err.message });
        });
      });

      return result;
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    } finally {
      try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
    }
  });

  // ---- 流式 STT（持续监听模式）----

  ipcMain.handle("stt:startStreaming", async () => {
    if (sttStreamWorker) {
      return { success: false, error: "已有流式会话在运行" };
    }
    const modelPath = resolveVoskModelPath();
    if (!modelPath) {
      return { success: false, error: "Vosk 中文模型未找到" };
    }
    const workerPath = app.isPackaged
      ? path.join(__dirname, "stt-worker.js")
      : path.join(__dirname, "..", "electron", "stt-worker.js");

    try {
      sttStreamWorker = spawn("node", [workerPath, modelPath], {
        env: {
          ...process.env,
          NODE_PATH: path.join(__dirname, "..", "node_modules"),
        },
        stdio: ["pipe", "pipe", "pipe"],
      });

      // 逐行读取 stdout，推送给渲染进程
      let lineBuf = "";
      sttStreamWorker.stdout!.on("data", (d: Buffer) => {
        lineBuf += d.toString();
        const lines = lineBuf.split("\n");
        lineBuf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            mainWindow?.webContents.send("stt:result", parsed);
          } catch { /* ignore malformed */ }
        }
      });

      sttStreamWorker.stderr!.on("data", (_d: Buffer) => {
        // Vosk 模型日志走 stderr，静默忽略
      });

      sttStreamWorker.on("close", () => {
        sttStreamWorker = null;
        mainWindow?.webContents.send("stt:result", { type: "closed" });
      });

      sttStreamWorker.on("error", (err) => {
        sttStreamWorker = null;
        mainWindow?.webContents.send("stt:result", { type: "error", error: err.message });
      });

      return { success: true };
    } catch (e: any) {
      sttStreamWorker = null;
      return { success: false, error: e.message || String(e) };
    }
  });

  // 写入长度前缀的 Int16 PCM chunk
  ipcMain.handle("stt:sendAudio", async (_event, pcmBase64: string) => {
    if (!sttStreamWorker || !sttStreamWorker.stdin) {
      return { success: false, error: "流式会话未启动" };
    }
    try {
      const buf = Buffer.from(pcmBase64, "base64");
      // 4 字节 BE 长度前缀
      const header = Buffer.alloc(4);
      header.writeUInt32BE(buf.length, 0);
      sttStreamWorker.stdin.write(Buffer.concat([header, buf]));
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    }
  });

  ipcMain.handle("stt:stopStreaming", async () => {
    if (!sttStreamWorker) {
      return { success: true };
    }
    try {
      if (sttStreamWorker.stdin) sttStreamWorker.stdin.end();
      setTimeout(() => {
        if (sttStreamWorker) {
          sttStreamWorker.kill();
          sttStreamWorker = null;
        }
      }, 3000); // 给 worker 3 秒处理剩余缓冲
    } catch { /* ignore */ }
    return { success: true };
  });

  mainWindow.on("maximize", () => mainWindow?.webContents.send("window:state-change", true));
  mainWindow.on("unmaximize", () => mainWindow?.webContents.send("window:state-change", false));

  // 渲染进程控制台转发：默认关闭，排查界面问题时用 UDASH_DEBUG_RENDERER=1 打开。
  // 渲染进程的报错默认不会进 stdout，没有这条通道就只能靠猜；
  // 保留它是为了下次定位渲染问题时不必再加一遍。
  if (process.env.UDASH_DEBUG_RENDERER === "1") {
    mainWindow.webContents.on(
      "console-message",
      (_e: any, level: any, message: any, line: any, sourceId: any) => {
        console.log(`[renderer:${level}] ${message}  (${sourceId}:${line})`);
      },
    );
  }

  // 界面截图：默认关闭，UDASH_DEBUG_SCREENSHOT=1 时在启动若干秒后把窗口画面存成 PNG。
  // 用途是排查"白屏 / 样式没生效"这类只能靠看的问题 —— 渲染日志能告诉你有没有报错，
  // 但"渲染出来了但看不见"只有截图能回答。
  if (process.env.UDASH_DEBUG_SCREENSHOT === "1") {
    const delayMs = Number(process.env.UDASH_DEBUG_SCREENSHOT_DELAY_MS ?? 12000);
    setTimeout(() => {
      void (async () => {
        try {
          const image = await mainWindow!.webContents.capturePage();
          const out = path.join(app.getPath("userData"), "debug-shot.png");
          fs.writeFileSync(out, image.toPNG());
          console.log(`[debug] 已保存截图: ${out}`);
        } catch (err) {
          console.error("[debug] 截图失败:", err);
        }
      })();
    }, delayMs);
  }

  // 加载页面
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  agentBridge?.stop();
  destroyBrowserView();
  for (const [, pty] of terminals) {
    try { pty.kill(); } catch {}
  }
  terminals.clear();
  if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => {
  agentBridge?.stop();
  destroyBrowserView();
  for (const [, pty] of terminals) {
    try { pty.kill(); } catch {}
  }
  terminals.clear();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
