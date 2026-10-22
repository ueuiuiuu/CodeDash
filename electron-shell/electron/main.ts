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

import { app, BrowserWindow, BrowserView, ipcMain, dialog, session, Notification, nativeImage } from "electron";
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

/**
 * 「未归类」这个虚拟分组在 IPC 里用的哨兵 id。
 * 它不是真实存在的会话集 —— 未归类指的是"会话集上线之前跑出来的执行"，
 * 用哨兵是为了让面板侧只维护一个"当前选中的集 id"状态。
 */
const UNASSIGNED_SET_ID = "__unassigned__";

/**
 * 从会话历史里取首条用户消息，用作导入成员的名字。
 *
 * 会话历史是**扁平**的消息数组（role/content/tool_calls/timestamp），
 * 没有标题字段。用首条用户消息当标签，比"会话 ab12cd34"有用得多。
 * 内容可能是纯文本，也可能是多模态分块数组（带截图的消息），两种都要能取。
 */
function firstUserMessageOf(history: unknown): string | null {
  if (!Array.isArray(history)) return null;
  for (const item of history) {
    const m = item as { role?: unknown; content?: unknown } | null;
    if (m?.role !== "user") continue;
    const text =
      typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? (m.content as Array<{ type?: string; text?: string }>)
              .filter((p) => p?.type === "text")
              .map((p) => p.text ?? "")
              .join("\n")
          : "";
    if (text.trim()) return text.trim().slice(0, 200);
  }
  return null;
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
  /**
   * 批量设置条目的记忆模式（同步 / 异步）。
   *
   * 单行下拉和批量操作共用这一个入口：单行传一个 id，批量传选中的多个 id。
   * 之所以放在"跑会话集之前"而不是之后：模式决定的是这条用例**怎么跑**，
   * 已经跑出来的会话再改模式不会回滚重跑，只影响下一次从数据集建集。
   */
  handle("langfuse:datasetItems:setCompressionMode", (db, ids: string[], mode: string) => ({
    updated: langfuseRepo.setDatasetItemsCompressionMode(db, ids, mode),
  }));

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
  // 列表页只要一个数字，不必把行都拉回渲染进程
  ipcMain.handle("langfuse:runs:countUnassigned", async () => {
    const { db } = ensureLangfuseReady();
    return langfuseRepo.countUnassignedRuns(db);
  });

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
            // 单会话/单轮评测也会出现在「评测记录」列表里，所以也给它一个名字
            // （来自 label），否则一列"（未命名）"没人分得清是哪次。
            name: payload.label ?? null,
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
  /**
   * 给这个会话的评测对象补上数据集的期望输出。
   *
   * 会话集是"把数据集的输入跑一遍"，所以每个会话都记得自己来自哪条条目
   * （runs.dataset_item_id）。有了这层精确对应，"与期望输出比对"这类评测才有依据 ——
   * 否则评测对象上这个字段永远是空的，LLM 型评测器里引用它的变量会被渲染成空字符串，
   * 判出来的分看着像真的、其实是错的。
   *
   * 挂在**每个**对象上（包括 turn 粒度）：留空比给错值更糟。但要判断"这次对话整体
   * 达标了吗"，应该用 scope="session" —— 早期轮次相对最终期望本来就是没达成的。
   */
  const attachExpectedOutput = (
    db: LangfuseDb,
    sessionId: string,
    targets: langfuseEval.EvalTarget[],
  ): langfuseEval.EvalTarget[] => {
    if (targets.length === 0) return targets;
    const run = langfuseRepo
      .listRuns(db, { sessionId, kind: "SESSION", limit: 50 })
      .find((r) => r.dataset_item_id);
    if (!run?.dataset_item_id) return targets;
    const item = langfuseRepo.getDatasetItem(db, run.dataset_item_id);
    if (!item) return targets;
    const expected = langfuseRepo.json.parse<unknown>(item.expected_output, null);
    if (expected === null || expected === undefined) return targets;
    return targets.map((t) => ({ ...t, expectedOutput: expected }));
  };

  const buildTargetsForSession = async (
    db: LangfuseDb,
    sessionId: string,
    scope: langfuseEval.EvalScope,
  ): Promise<{ targets: langfuseEval.EvalTarget[]; source: "trace" | "history" | "none" }> => {
    const fromTraces = langfuseEval.buildTargetsFromSession(db, sessionId, scope);
    if (fromTraces.length > 0) {
      return { targets: attachExpectedOutput(db, sessionId, fromTraces), source: "trace" };
    }

    const bridge = agentBridge;
    if (!bridge) return { targets: [], source: "none" };
    try {
      const res = (await bridge.request("session/history", { sessionId })) as {
        history?: unknown;
        turns?: unknown;
      };
      // 会话历史是扁平消息，而"轮"的粒度要 turns；老版本不返回 turns 时退回 history
      const fromHistory = langfuseEval.buildTargetsFromHistory(res?.turns ?? res?.history ?? [], scope);
      return {
        targets: attachExpectedOutput(db, sessionId, fromHistory),
        source: fromHistory.length > 0 ? "history" : "none",
      };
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
        scope?: langfuseEval.EvalScope;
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
    options: { autoContinue?: AutoContinueOptions | null; evaluateAfter?: { evaluatorIds: string[]; scope?: langfuseEval.EvalScope } | null },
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

    /**
     * 预设的多轮输入（数据集条目带过来的）。
     *
     * 一次会话可以有**多轮输入**：先把第一轮发给 Agent，它答完再发第二轮 ——
     * 和 UDash 的 Chain 是一个意思。这些轮次由用户写好、按顺序发，**不经过裁判**；
     * 全部发完（且开了自动推进）之后才交给裁判决定是否继续。
     * 没有预设轮次时退化成"单条提示词"，与以前的行为一致。
     */
    const runConfig = langfuseRepo.json.parse<Record<string, unknown>>(run.config_json, {}) ?? {};
    /** 这条用例用哪种记忆模式跑。老记录里没有这个字段，按异步处理（与 agent-core 默认一致） */
    const compressionMode = langfuseRepo.normalizeCompressionMode(runConfig.compressionMode);
    const presetTurns = Array.isArray(runConfig.presetTurns)
      ? (runConfig.presetTurns as unknown[]).map((t) => String(t ?? "")).filter((t) => t.trim())
      : [];
    const effectivePresets = presetTurns.length > 0 ? presetTurns : [run.prompt];
    /** 裁判要判断的"总目标"：多轮时把每一轮都列出来，别只给第一轮 */
    const goalText =
      effectivePresets.length > 1
        ? effectivePresets.map((t, i) => `第 ${i + 1} 轮：${t}`).join("\n")
        : run.prompt;

    const autoIterations = auto?.enabled ? Math.max(1, auto.maxIterations ?? 4) : 0;
    const maxTurns = effectivePresets.length + autoIterations;
    const deadline = Date.now() + (auto?.timeoutMs ?? 20 * 60_000);

    langfuseRepo.updateRun(db, runId, {
      status: "RUNNING",
      startedAt: Date.now(),
      error: null,
      // 记下这次的执行参数，便于事后解释"为什么跑了这么多轮"
      config: {
        ...runConfig,
        // 显式写回实际生效的记忆模式：老记录没有这个字段时，这里会补上默认值，
        // 事后翻这条记录就能看到它到底是按同步还是异步跑的。
        compressionMode,
        progress: [],
        presetTurns: effectivePresets,
        // 记下这次跑的时候生效的"渠道"参数，便于事后解释"为什么它的表现和别组不一样"
        promptOverrideSlots: Object.keys(langfuseRepo.activeConsolePromptOverrides(db)),
        autoContinue: auto?.enabled
          ? {
              maxIterations: autoIterations,
              timeoutMs: auto.timeoutMs ?? 20 * 60_000,
              judgeModel: auto.judgeModel ?? null,
              criteria: auto.criteria ?? null,
            }
          : null,
      },
    });
    notifyRunChanged(runId);

    let sessionId: string | null = null;
    const iterations: Array<{ message: string; output: string }> = [];

    try {
      const created = (await bridge.request("session/create", {
        workspaceRoot,
        // 记忆模式是会话级属性，只能在建会话时定：同步模式走阻塞式全文压缩，
        // 异步模式走分层注入 + 后台压缩，两者的消息装配方式不同。
        compressionMode,
        // 标记为评测跑批产生的会话：它不会出现在用户自己的会话列表里，
        // 只属于这次跑批，应该在 Langfuse 控制台的追踪 / 会话集里看。
        origin: "eval",
      })) as { sessionId?: string };
      sessionId = created?.sessionId ?? null;
      if (sessionId) langfuseRepo.updateRun(db, runId, { sessionId });
      notifyRunChanged(runId);

      let currentMessage = effectivePresets[0];
      let stoppedReason =
        effectivePresets.length > 1 ? "预设的多轮输入已全部执行完成" : "单轮执行完成";

      /**
       * 「接上 UDash 的渠道」这一步的具体落点：
       *
       *   - 提示词：控制台里激活的版本按调用传给 agent-core（不改全局设置），
       *     没激活任何版本时它就是空对象，行为与以前完全一致；
       *   - 工具面：会话集/会话上如果指定了 RBAC 角色，把它的工具白名单传下去，
       *     这样"只读角色跑一批"这种配置才真的生效（不传 = 全量工具）。
       *
       * 其余（模型、权限模式、设置页里的提示词、MCP 插件）本来就走同一份全局配置，
       * 不需要在这里传：它就是 UDash 那个 Agent，只是换了个会话和入口。
       */
      const consolePromptOverrides = langfuseRepo.activeConsolePromptOverrides(db);
      const promptOverridesArg =
        Object.keys(consolePromptOverrides).length > 0 ? consolePromptOverrides : undefined;
      const allowedTools = Array.isArray(runConfig.allowedTools)
        ? (runConfig.allowedTools as unknown[]).map(String)
        : undefined;

      for (let turn = 1; turn <= maxTurns; turn++) {
        if (Date.now() > deadline) {
          stoppedReason = "超过总超时时间";
          break;
        }

        // 前 N 轮是用户预设的输入，之后才是裁判写的下一条指令
        const isPresetTurn = turn <= effectivePresets.length;
        const messageForThisTurn = isPresetTurn ? effectivePresets[turn - 1] : currentMessage;

        const turnStartedAt = Date.now();
        await bridge.request("agent/chat", {
          message: messageForThisTurn,
          sessionId: sessionId ?? undefined,
          workspaceRoot,
          promptOverrides: promptOverridesArg,
          allowedTools,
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
        iterations.push({ message: messageForThisTurn, output: turnOutput });
        appendRunProgress(db, runId, {
          turn,
          preset: isPresetTurn,
          message: messageForThisTurn,
          output: turnOutput,
          elapsedMs: Date.now() - turnStartedAt,
        });
        notifyRunChanged(runId);

        // 还有预设轮次要发：直接进下一轮，不劳烦裁判
        if (isPresetTurn && turn < effectivePresets.length) continue;

        // 没开自动推进：预设发完就结束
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
              goal: goalText,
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
        evaluateAfter?: { evaluatorIds: string[]; scope?: langfuseEval.EvalScope } | null;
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
   * 把某个会话集里待执行的会话按顺序跑掉（后台执行，立即返回）。
   *
   * 抽成函数是因为三个入口都要用它：从数据集建集后立刻跑、重跑失败的会话、
   * 以及助手工具。三处各写一遍的话，迟早会出现"面板里跑得了、助手调不动"这种偏差。
   *
   * 每个会话的实际状态由面板通过通知刷新（一次跑十几个可能要好几分钟）。
   */
  const runCaseQueue = (
    db: LangfuseDb,
    opts: { sessionSetId: string; limit?: number },
  ): {
    started: boolean;
    reason?: string;
    processed: number;
    results: Array<{ runId: string; sessionId: string | null; status: string; error?: string }>;
  } => {
    if (queueLoopRunning) {
      return { started: false, reason: "队列已在执行中（同一时间只跑一个队列）", processed: 0, results: [] };
    }
    const limit = opts.limit && opts.limit > 0 ? opts.limit : 50;
    const claimed: Array<{
      runId: string;
      autoContinue: AutoContinueOptions | null;
      evaluateAfter: { evaluatorIds: string[]; scope?: langfuseEval.EvalScope } | null;
    }> = [];

    // 先把要跑的会话全部 claim 下来（置为 RUNNING），避免执行过程中被别的入口再次选中。
    // 按会话集收窄：不收窄会把别的集里排队的会话也一起领走。
    for (let i = 0; i < limit; i++) {
      const next = langfuseRepo.claimNextPendingRun(db, { sessionSetId: opts.sessionSetId });
      if (!next) break;
      const cfg = langfuseRepo.json.parse<{
        autoContinue?: AutoContinueOptions | null;
        evaluateAfter?: { evaluatorIds: string[]; scope?: langfuseEval.EvalScope } | null;
      } | null>(next.config_json, null);
      claimed.push({
        runId: next.id,
        autoContinue: cfg?.autoContinue ?? null,
        evaluateAfter: cfg?.evaluateAfter ?? null,
      });
    }

    if (claimed.length === 0) {
      return { started: false, reason: "这个会话集里没有待执行的会话", processed: 0, results: [] };
    }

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
  };

  ipcMain.handle(
    "langfuse:runs:executeQueue",
    async (_event, payload: { sessionSetId: string; limit?: number }) => {
      const { db } = ensureLangfuseReady();
      const sessionSetId = String(payload?.sessionSetId ?? "");
      if (!sessionSetId) throw new Error("必须指定会话集");
      return runCaseQueue(db, { sessionSetId, limit: payload?.limit });
    },
  );

  /** 重跑集里失败的会话：先重置状态再排队（队列只领 PENDING，见 DB 层注释） */
  ipcMain.handle(
    "langfuse:sessionSets:rerunFailed",
    async (_event, payload: { sessionSetId: string; limit?: number }) => {
      const { db } = ensureLangfuseReady();
      const sessionSetId = String(payload?.sessionSetId ?? "");
      if (!sessionSetId) throw new Error("必须指定会话集");
      const reset = langfuseRepo.resetFailedRunsToPending(db, sessionSetId);
      if (reset === 0) {
        return { reset: 0, started: false, reason: "这个会话集里没有失败的会话" };
      }
      return { reset, ...runCaseQueue(db, { sessionSetId, limit: payload?.limit }) };
    },
  );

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
    const res = (await bridge.request("session/history", { sessionId })) as {
      history?: unknown;
      turns?: unknown;
    };
    // 追踪重建要的是"轮"这个粒度（一轮一条 trace），所以优先用 turns；
    // history 是扁平消息、拆不出轮边界，只在拿不到 turns 时兜底。
    const records = langfuseBackfill.buildBackfillRecords(
      res?.turns ?? res?.history ?? [],
      sessionId,
      root,
    );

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

  // --- Langfuse 助手：统一 host RPC ---
  //
  // 助手的所有工具都转成 `langfuse/agent/op` 这一个 RPC，用 op 名区分。
  // 为什么用一个通道而不是十几个：这些操作共享同一批依赖（DB、评测引擎、
  // 任务执行器），拆成多条通道只会在主进程里复制同样的前置检查。用 op 分发
  // 之后，新增一个助手能力只需要在 switch 里加一个分支 + 在 agent-core 侧加一个工具。
  //
  // 放在 registerLangfuseIpc 里是因为它要用到上面定义的任务执行器与评测入口
  // （它们依赖 ensureLangfuseReady 的返回值，无法在模块作用域构造）。
  // 用模块级的 agentBridge 注册 —— 它由 whenReady 在调用本函数之前就绪。
  const MAX_TEXT = 6000;
  const clip = (s: string, max = MAX_TEXT): string =>
    s.length <= max ? s : s.slice(0, max) + `\n…（已截断，共 ${s.length} 字符）`;

  const jsonBrief = (raw: string | null, max = 300): string => {
    const v = langfuseRepo.json.parse<unknown>(raw, null);
    if (v === null || v === undefined) return "（空）";
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return s.length <= max ? s : s.slice(0, max) + "…";
  };

  /**
   * 把一条 GENERATION 观测的 input 渲染成「模型这几条消息分别是什么」。
   *
   * input 的形状来自 agent-core 的 compactMessages：{ messages: [{role, content, ...}], ... }。
   * 这是回答「分层记忆到底注入了什么」的唯一入口 —— 冷/热摘要、召回结果、
   * 时间线都在 role=system 的那几条里。
   */
  const renderModelInput = (
    obs: { id: string; input: string | null },
    perMessage = 400,
  ): string[] => {
    const parsed = langfuseRepo.json.parse<any>(obs.input, null);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.messages)) {
      return [`模型输入（observation=${obs.id}）：${jsonBrief(obs.input, 600)}`];
    }
    const out: string[] = [
      `模型实际收到的消息（observation=${obs.id}）：共 ${parsed.messageCount ?? parsed.messages.length} 条` +
        `，其中 system ${parsed.systemCount ?? "?"} 条` +
        (parsed.omittedNonSystem
          ? `；追踪未留存的较早非 system 消息 ${parsed.omittedNonSystem} 条`
          : "") +
        `，下面按顺序列出留存的 ${parsed.messages.length} 条`,
    ];
    parsed.messages.forEach((m: any, i: number) => {
      const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
      const body = content.length <= perMessage ? content : content.slice(0, perMessage) + "…";
      const calls =
        Array.isArray(m.tool_calls) && m.tool_calls.length > 0
          ? `（tool_calls: ${m.tool_calls.map((c: any) => c?.name).filter(Boolean).join(", ")}）`
          : "";
      out.push(`  [${i + 1}] role=${m.role}${calls}\n    ${body.replace(/\n/g, "\n    ")}`);
    });
    out.push(`（完整原文用 langfuse_get_observation，observationId=${obs.id}）`);
    return out;
  };

  const agentOps: Record<string, (db: LangfuseDb, params: any) => Promise<string> | string> = {
    overview: (db) => {
      const datasets = langfuseRepo.listDatasets(db);
      const evaluators = langfuseRepo.listEvaluatorsWithLatest(db);
      const rules = langfuseRepo.listEvaluationRules(db);
      const runs = langfuseRepo.listRuns(db, { limit: 1000 });
      const sessions = langfuseRepo.listTraceSessions(db, { limit: 1000 });
      const scores = langfuseRepo.listScores(db, { limit: 10000 });
      const evaluations = langfuseRepo.listEvaluations(db, { limit: 500 });
      const cfg = langfuseRepo.getEvalModelConfig(db);
      const sessionSets = langfuseRepo.listSessionSets(db);
      const unassigned = langfuseRepo.listUnassignedRuns(db).length;
      // 只数会话集里的"会话"（kind=SESSION）：评测批次也是 runs 行，
      // 混进来会让"有几个会话"这个数字莫名其妙地偏大。
      const members = runs.filter((r) => r.kind === "SESSION");
      const byStatus = members.reduce<Record<string, number>>((acc, r) => {
        acc[r.status] = (acc[r.status] ?? 0) + 1;
        return acc;
      }, {});
      return [
        `数据集 ${datasets.length} 个，共 ${datasets.reduce((n, d) => n + Number((d as any).item_count ?? 0), 0)} 条条目`,
        `评测器 ${evaluators.length} 个（可执行 ${evaluators.filter((e) => e.version_count > 0).length} 个），评测规则 ${rules.length} 条`,
        `会话集 ${sessionSets.length} 个，共 ${members.length} 个会话（${Object.entries(byStatus).map(([k, v]) => `${k}=${v}`).join(" ") || "无"}）${unassigned > 0 ? `；另有未归类的历史执行 ${unassigned} 个` : ""}`,
        `评测记录 ${evaluations.length} 条${evaluations[0] ? `（最近一条：${evaluations[0].name ?? "（未命名）"}）` : ""}`,
        `有追踪数据的会话 ${sessions.length} 个`,
        `评分数 ${scores.length} 条`,
        `评测模型：${cfg?.mode === "custom" ? `自定义 ${cfg.model ?? "(未填)"}` : "跟随 UDash 的对话模型"}`,
      ].join("\n");
    },

    list_datasets: (db) => {
      const rows = langfuseRepo.listDatasets(db);
      if (rows.length === 0) return "还没有数据集。";
      return rows
        .map((d) => `- ${d.name}（${(d as any).item_count} 条）id=${d.id}${d.description ? `\n    说明：${d.description}` : ""}`)
        .join("\n");
    },

    create_dataset: (db, p) => {
      const d = langfuseRepo.createDataset(db, { name: String(p.name), description: p.description ?? null });
      return `已创建数据集「${d.name}」，id=${d.id}`;
    },

    add_dataset_items: (db, p) => {
      const raw = Array.isArray(p.items) ? p.items : [];
      const items = raw.map((it: any) => {
        const turns = Array.isArray(it?.turns) ? it.turns.map(String) : null;
        return {
          ...it,
          // 条目就是"一次会话的输入"，可以多轮：助手给 turns 时规范成 {"turns":[...]}；
          // 只给 input 就原样存（读取时 itemInputTurns 会统一解析）
          ...(turns ? { input: langfuseRepo.buildItemInput(turns) } : {}),
        };
      });
      const created = langfuseRepo.createManyDatasetItems(db, String(p.datasetId), items);
      const ds = langfuseRepo.getDataset(db, String(p.datasetId));
      // 顺手报一下模式分布：助手刚建的这批里如果有同步模式，
      // 用户接下来问"为什么慢"时就有据可依。
      const syncCount = created.filter((it) => it.compression_mode === "sync").length;
      const modeNote =
        syncCount > 0
          ? `其中 ${syncCount} 条用同步记忆模式（阻塞式全文压缩），其余 ${created.length - syncCount} 条用异步。`
          : `全部使用异步记忆模式（分层注入 + 后台压缩）。`;
      return `已往「${ds?.name ?? p.datasetId}」添加 ${created.length} 条条目，现在共 ${(
        langfuseRepo.listDatasets(db).find((d) => d.id === p.datasetId) as any
      )?.item_count ?? "?"} 条。${modeNote}这些条目会被跑成会话（一条 = 一次会话，input 里的多轮会按顺序发给 Agent）。`;
    },

    list_dataset_items: (db, p) => {
      // 支持 id 或名字定位数据集，与 create_session_set 的用法保持一致
      const wantedId = String(p.datasetId ?? "").trim();
      const wantedName = String(p.datasetName ?? "").trim();
      const ds = wantedId
        ? langfuseRepo.getDataset(db, wantedId)
        : langfuseRepo.listDatasets(db).find((d) => d.name.includes(wantedName));
      if (!ds) throw new Error(`找不到数据集：${wantedId || wantedName || "（未指定）"}`);

      const limit = Math.min(Math.max(Number(p.limit) || 50, 1), 200);
      const items = langfuseRepo.listDatasetItems(db, { datasetId: ds.id, limit });
      if (items.length === 0) return `数据集「${ds.name}」里还没有条目。`;

      const modeName = (m: string) => (m === "sync" ? "同步" : m === "manual" ? "手动" : "异步");
      return [
        `数据集「${ds.name}」的条目（最多列 ${limit} 条，共 ${items.length} 条）：`,
        ...items.map((it, i) => {
          const turns = langfuseRepo.itemInputTurns(it.input);
          const first = (turns[0] ?? "").replace(/\s+/g, " ").slice(0, 80);
          return (
            `- #${i + 1} id=${it.id} [${it.status}] 记忆模式=${modeName(it.compression_mode)} 轮数=${turns.length}` +
            `\n    第一轮：${first || "（空）"}`
          );
        }),
      ].join("\n");
    },

    set_item_mode: (db, p) => {
      const mode = langfuseRepo.normalizeCompressionMode(p.mode);
      const explicitIds = Array.isArray(p.itemIds) ? p.itemIds.map(String).filter(Boolean) : [];
      // 两种改法：给 itemIds 精确改，或给 datasetId 整集改。
      // 整集改是助手最常用的形态（"这批长会话都用同步跑"），省掉先列一遍 id。
      const datasetId = String(p.datasetId ?? "").trim();
      const targetIds =
        explicitIds.length > 0
          ? explicitIds
          : datasetId
            ? langfuseRepo.listDatasetItems(db, { datasetId, limit: 5000 }).map((it) => it.id)
            : [];
      if (targetIds.length === 0) {
        throw new Error("要么给 itemIds（指定条目），要么给 datasetId（整个数据集）");
      }
      const changed = langfuseRepo.setDatasetItemsCompressionMode(db, targetIds, mode);
      const label = mode === "sync" ? "同步" : mode === "manual" ? "手动" : "异步";
      return (
        `已把 ${changed} 条条目的记忆模式设为「${label}」。` +
        `注意：这只影响**下一次**从数据集建会话集时新建的会话；已经跑过的会话不会因此改变。`
      );
    },

    list_evaluators: (db) => {
      const rows = langfuseRepo.listEvaluatorsWithLatest(db);
      if (rows.length === 0) return "还没有评测器。";
      return rows
        .map((e) => {
          const usable = e.version_count > 0;
          const detail = (() => {
            if (!e.latest) return "（没有版本，无法执行）";
            if (e.type === "RULE") {
              const r = langfuseRepo.json.parse<any>(e.latest.rule_config, null);
              return r
                ? `${r.field} ${r.op}${r.pattern ? `「${r.pattern}」` : ""} → 分数「${r.scoreName}」(${r.dataType})`
                : "（规则配置缺失）";
            }
            const def = langfuseRepo.json.parse<any>(e.latest.output_definition, null);
            return def ? `输出 ${def.dataType}` : "（输出定义缺失）";
          })();
          return `- ${e.name} [${e.type === "RULE" ? "规则型·不花钱" : "LLM型·会花钱"}] ${usable ? `v${e.latest?.version}` : "无版本"} ${detail}\n    id=${e.id}`;
        })
        .join("\n");
    },

    create_evaluator: async (db, p) => {
      const type = p.type === "LLM_AS_JUDGE" ? "LLM_AS_JUDGE" : "RULE";
      const ev = langfuseRepo.createEvaluator(db, {
        name: String(p.name),
        type,
        description: p.description ?? null,
      });
      try {
        const version = langfuseRepo.createEvaluatorVersion(db, {
          evaluatorId: ev.id,
          ruleConfig: type === "RULE" ? p.ruleConfig : null,
          promptMessages: type === "LLM_AS_JUDGE" ? p.promptMessages : null,
          outputDefinition: type === "LLM_AS_JUDGE" ? p.outputDefinition : null,
          variableMapping: type === "LLM_AS_JUDGE" ? p.variableMapping ?? null : null,
        });
        return `已创建评测器「${ev.name}」(${type === "RULE" ? "规则型" : "LLM 型"}) v${version.version}，id=${ev.id}`;
      } catch (e) {
        // 建了评测器但版本没落库会留下一个"无法执行"的空壳，明确说出来免得用户困惑
        throw new Error(
          `评测器「${ev.name}」已创建（id=${ev.id}），但保存首个版本失败：${e instanceof Error ? e.message : String(e)}。` +
            `请到控制台「评测器」页补全并保存版本。`,
        );
      }
    },

    list_tasks: (db, p) => {
      const rows = langfuseRepo.listRuns(db, {
        status: p.status || undefined,
        kind: "SESSION",
        limit: 30,
      });
      if (rows.length === 0) return "没有符合条件的会话。";
      const setNames = new Map(langfuseRepo.listSessionSets(db).map((s) => [s.id, s.name]));
      return rows
        .map((r) => {
          const cfg = langfuseRepo.json.parse<any>(r.config_json, {}) ?? {};
          const turns = Array.isArray(cfg.progress) ? cfg.progress.filter((x: any) => x.turn).length : 0;
          const auto = cfg.autoContinue?.enabled ? `自动推进≤${cfg.autoContinue.maxIterations ?? 4}轮` : "单轮";
          const imported = cfg.source === "IMPORTED";
          const setLabel = r.session_set_id
            ? (setNames.get(r.session_set_id) ?? r.session_set_id)
            : "未归类";
          return [
            `- [${r.status}] ${(r.prompt ?? "").slice(0, 60) || "(导入的会话)"}`,
            `    id=${r.id} 会话集=${setLabel} 会话=${r.session_id ?? "无"} ${
              imported ? `导入的对话（${turns} 轮）` : auto
            }${imported ? "" : ` 已跑${turns}轮`}`,
            r.error ? `    结束原因：${r.error.slice(0, 200)}` : "",
          ]
            .filter(Boolean)
            .join("\n");
        })
        .join("\n");
    },

    create_task: (db, p) => {
      // 目标会话集：id 优先；给了名字就按名字找，找不到就顺手建一个
      // （"把这个跑进回归集"是助手很自然的说法，不该因为集不存在就失败）
      let setForNewCase: string | null = p.sessionSetId ? String(p.sessionSetId) : null;
      if (!setForNewCase && p.sessionSetName) {
        const key = String(p.sessionSetName).trim();
        const found = findSetByName(db, key);
        setForNewCase = found
          ? found.id
          : langfuseRepo.createSessionSet(db, { name: key || "新会话集" }).id;
      }
      const setLabel = setForNewCase
        ? (langfuseRepo.getSessionSet(db, setForNewCase)?.name ?? setForNewCase)
        : "未归类";

      const auto = p.autoContinue?.enabled
        ? {
            enabled: true,
            maxIterations: Number(p.autoContinue.maxIterations ?? 3),
            timeoutMs: Number(p.autoContinue.timeoutMinutes ?? 15) * 60_000,
            judgeModel: p.autoContinue.judgeModel ?? null,
            criteria: p.autoContinue.criteria ?? null,
          }
        : null;
      const run = langfuseRepo.createRun(db, {
        kind: "SESSION",
        // 可以指定放进哪个会话集（给了新名字就顺手建一个）——
        // 不指定的话这条执行会落在「未归类」里，与用户在界面上看到的分类不一致。
        sessionSetId: setForNewCase,
        workspaceRoot: p.workspaceRoot ?? null,
        prompt: String(p.prompt),
        config: {
          autoContinue: auto,
          evaluateAfter: p.evaluatorId
            ? { evaluatorIds: [String(p.evaluatorId)], scope: p.scope ?? "turn" }
            : null,
        },
      });
      return [
        `已创建会话（尚未执行），runId=${run.id}`,
        `会话集：${setLabel}`,
        `目标：${String(p.prompt).slice(0, 200)}`,
        `目标目录：${p.workspaceRoot ?? "（未指定，将用 Langfuse 项目目录）"}`,
        `模式：${auto ? `自动推进，最多额外 ${auto.maxIterations} 轮，总超时 ${auto.timeoutMs! / 60000} 分钟${auto.criteria ? `，完成标准「${auto.criteria}」` : ""}` : "单轮"}`,
        `跑起来用 run_task(runId="${run.id}")；整集评测用 run_session_set_eval。`,
      ].join("\n");
    },

    run_task: async (db, p) => {
      const run = langfuseRepo.getRun(db, String(p.runId));
      if (!run) throw new Error(`找不到任务 ${p.runId}`);
      if (run.status === "RUNNING") throw new Error("这个任务正在执行中，不要重复启动");
      if (runningRunIds.has(run.id)) throw new Error("这个任务正在执行中，不要重复启动");
      const cfg = langfuseRepo.json.parse<any>(run.config_json, {}) ?? {};
      void executeRunInBackground(db, run.id, {
        autoContinue: cfg.autoContinue ?? null,
        evaluateAfter: cfg.evaluateAfter ?? null,
      });
      return `任务 ${run.id} 已在后台开始执行。它不会立刻完成 —— 稍后用 list_tasks 看状态（RUNNING/COMPLETED/FAILED），或用 get_trace 看执行过程。`;
    },

    list_sessions: (db, p) => {
      const rows = langfuseRepo.listTraceSessions(db, { limit: Number(p.limit ?? 30) });
      if (rows.length === 0) {
        return "还没有任何有追踪数据的会话。需要在 UDash 里真实跑一轮对话，或对历史会话做补建（backfill_session）。";
      }
      return rows
        .map(
          (s) =>
            `- 会话 ${s.session_id}：${s.trace_count} 轮 / ${s.observation_count} 个观测，最近活跃 ${new Date(s.last_ts).toLocaleString()}${s.total_cost ? `，成本 $${Number(s.total_cost).toFixed(4)}` : ""}`,
        )
        .join("\n");
    },

    get_trace: (db, p) => {
      const sessionId = String(p.sessionId);
      const maxTurns = Number(p.maxTurns ?? 5);
      const includeIO = p.includeIO !== false;
      /**
       * 是否内联「模型实际收到的 messages」。默认关：
       * 一轮里可能有多次模型调用、几十条消息，全展开会淹没结论。
       * 打开时只展开本轮**最后一次**调用（上下文是递进的，最后一次最完整）。
       */
      const includeModelInput = p.includeModelInput === true;
      const traces = langfuseRepo.listTraces(db, { sessionId, limit: 200 });
      if (traces.length === 0) {
        return `会话 ${sessionId} 没有追踪数据。可以用 backfill_session 从会话记录重建。`;
      }
      // 最近的优先
      const picked = [...traces].sort((a, b) => b.timestamp - a.timestamp).slice(0, maxTurns);
      const blocks = picked.map((t, idx) => {
        const obs = langfuseRepo.listObservations(db, t.id);
        const lines: string[] = [];
        lines.push(`### 第 ${idx + 1} 轮（按时间倒序） ${t.name ?? ""}`);
        lines.push(`id=${t.id} 时间=${new Date(t.timestamp).toLocaleString()}`);
        if (includeIO) {
          lines.push(`输入：${jsonBrief(t.input, 400)}`);
          lines.push(`输出：${jsonBrief(t.output, 800)}`);
        }
        const errors = obs.filter((o) => o.level === "ERROR");
        if (errors.length > 0) {
          lines.push(`**有 ${errors.length} 个错误**：`);
          for (const e of errors.slice(0, 5)) {
            lines.push(`  - ${e.name ?? e.type}：${(e.status_message ?? "").slice(0, 200)}`);
          }
        }
        // 观测构成与耗时/用量
        const byType = obs.reduce<Record<string, number>>((acc, o) => {
          acc[o.type] = (acc[o.type] ?? 0) + 1;
          return acc;
        }, {});
        lines.push(`观测构成：${Object.entries(byType).map(([k, v]) => `${k}×${v}`).join(" ")}`);
        const gens = obs.filter((o) => o.type === "GENERATION");
        const totalTokens = gens.reduce((n, g) => n + (g.total_usage ?? 0), 0);
        const totalCost = gens.reduce((n, g) => n + (g.total_cost ?? 0), 0);
        if (totalTokens || totalCost) {
          lines.push(`模型调用 ${gens.length} 次，token ${totalTokens}，成本 $${totalCost.toFixed(4)}`);
        }
        const slowest = [...obs]
          .filter((o) => o.end_time)
          .sort((a, b) => (b.end_time! - b.start_time) - (a.end_time! - a.start_time))
          .slice(0, 3);
        if (slowest.length > 0) {
          lines.push(
            `最慢的步骤：${slowest
              .map((o) => `${o.name ?? o.type} ${((o.end_time! - o.start_time) / 1000).toFixed(1)}s`)
              .join("，")}`,
          );
        }
        const tools = obs.filter((o) => o.type === "TOOL");
        if (tools.length > 0) {
          lines.push(
            `工具调用：${tools
              .slice(0, 10)
              .map((o) => `${o.name ?? "?"}${o.status_message ? "(失败)" : ""}`)
              .join("，")}`,
          );
        }
        // 观测清单（带 id）：助手要下钻「某次模型调用到底看到了什么」，
        // 得先拿到 observationId。以前这里只报 "GENERATION×3" 这种计数，
        // 助手根本无从引用具体的那一条。
        lines.push("观测清单：");
        for (const o of obs) {
          const dur = o.end_time ? `${((o.end_time - o.start_time) / 1000).toFixed(1)}s` : "进行中";
          const usage = o.total_usage ? ` tok=${o.input_usage ?? 0}/${o.output_usage ?? 0}` : "";
          lines.push(
            `  - [${o.type}] ${o.name ?? "（无名称）"} id=${o.id} ${dur}${usage}` +
              `${o.level === "ERROR" ? " 失败" : ""}`,
          );
        }

        // 内联模型输入：只取最后一次调用 —— 同一轮里前几次的上下文是它的子集，
        // 全部展开只会让输出翻几倍而信息不增加。
        if (includeModelInput) {
          const gens = obs.filter((o) => o.type === "GENERATION");
          const lastGen = gens[gens.length - 1];
          lines.push("");
          if (lastGen) {
            lines.push(...renderModelInput(lastGen));
          } else {
            lines.push("（本轮没有模型调用，没有可展开的 messages）");
          }
        }

        return lines.join("\n");
      });
      return clip(`会话 ${sessionId} 共 ${traces.length} 轮，以下是最近 ${picked.length} 轮：\n\n${blocks.join("\n\n")}`);
    },

    /**
     * 取单个观测的完整输入/输出 JSON。
     *
     * 这是「原文」入口：get_trace 为了省 token 只给摘要与结构，
     * 这里才把 compactMessages 存下来的 messages 原样吐出来。
     * 典型用法：看某一轮注入的 system 摘要到底写了什么。
     */
    get_observation: (db, p) => {
      const id = String(p.observationId ?? "").trim();
      if (!id) throw new Error("observationId 必填");
      const o = langfuseRepo.getObservation(db, id);
      if (!o) throw new Error(`找不到观测 ${id}`);

      const pretty = (raw: string | null, max: number): string => {
        const v = langfuseRepo.json.parse<unknown>(raw, null);
        if (v === null || v === undefined) return "（空）";
        const s = typeof v === "string" ? v : JSON.stringify(v, null, 2);
        return clip(s, max);
      };

      const head = [
        `观测 ${o.id}`,
        `类型=${o.type} 名称=${o.name ?? "（无）"} 级别=${o.level}`,
        `耗时=${o.end_time ? `${((o.end_time - o.start_time) / 1000).toFixed(2)}s` : "进行中"}` +
          (o.total_usage
            ? ` token=${o.input_usage ?? 0}/${o.output_usage ?? 0}（共 ${o.total_usage}）`
            : ""),
      ];
      if (o.model) head.push(`模型=${o.model}`);
      if (o.status_message) head.push(`状态信息：${o.status_message}`);

      return [
        ...head,
        "",
        "--- 输入（完整） ---",
        pretty(o.input, 20000),
        "",
        "--- 输出（完整） ---",
        pretty(o.output, 8000),
      ].join("\n");
    },

    backfill_session: async (db, p) => {
      const sessionId = String(p.sessionId);
      const bridge = agentBridge;
      if (!bridge) throw new Error("agent-core 未启动");
      const res = (await bridge.request("session/history", { sessionId })) as {
        history?: unknown;
        turns?: unknown;
      };
      const records = langfuseBackfill.buildBackfillRecords(
        // 同上：轮粒度优先，history 只作兜底
        res?.turns ?? res?.history ?? [],
        sessionId,
        getLangfuseRoot(),
      );
      if (records.traces.length === 0) {
        return `会话 ${sessionId} 里没有可重建的内容（没有用户消息也没有助手回复）。`;
      }
      let obs = 0;
      for (const item of records.traces) {
        langfuseRepo.upsertTraceWithObservations(db, item.trace, item.observations);
        obs += item.observations.length;
      }
      mainWindow?.webContents.send("langfuse:trace-changed", { traceId: records.traces[0].trace.id });
      return `已从会话记录重建 ${records.traces.length} 轮、${obs} 个观测。现在可以在追踪视图里看它了。注意重建的数据不含真实耗时与 token 用量（历史里没有记录）。`;
    },

    run_eval: async (db, p) => {
      const sessionId = String(p.sessionId);
      const evaluatorIds: string[] = Array.isArray(p.evaluatorIds) ? p.evaluatorIds.map(String) : [];
      const scope = (p.scope ?? "turn") as langfuseEval.EvalScope;
      const { targets, source } = await buildTargetsForSession(db, sessionId, scope);
      if (targets.length === 0) {
        throw new Error("这个会话里没有可评测的内容（既没有追踪数据，会话记录里也没有可用的输入输出）");
      }
      const result = await runEvaluation(db, {
        targets,
        evaluatorIds,
        sessionId,
        label: `助手发起：会话评测 ${sessionId.slice(0, 8)}`,
        connectionOverride: null,
      });
      const agg = langfuseRepo.aggregateScores(db, { sessionId });
      const aggText = agg.map((a) => `${a.name}: ${a.count} 条${a.avg_value !== null ? `，均值 ${a.avg_value.toFixed(3)}` : ""}`).join("；");
      return clip(
        [
          `评测完成（数据来源：${source === "trace" ? "追踪数据" : "会话记录"}）`,
          `评测器 ${result.evaluatorCount} 个 × 对象 ${result.targetCount} 个，写入 ${result.scoreCount} 条分数，耗时 ${(result.elapsedMs / 1000).toFixed(1)} 秒`,
          result.failureCount > 0
            ? `有 ${result.failureCount} 条失败：${result.failures.slice(0, 5).map((f) => `${f.scoreName}：${f.error.slice(0, 120)}`).join("；")}`
            : "无失败",
          aggText ? `该会话当前分数汇总：${aggText}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    },

    score_summary: (db, p) => {
      const opts = { evaluatorId: p.evaluatorId || undefined, sessionId: p.sessionId || undefined };
      const agg = langfuseRepo.aggregateScores(db, opts);
      if (agg.length === 0) return "没有符合条件的评分。";
      const cats = langfuseRepo.aggregateCategoricalScores(db, opts);
      const lines = agg.map((a) => {
        const base = `- ${a.name} [${a.data_type}] ${a.count} 条`;
        if (a.data_type === "NUMERIC" && a.avg_value !== null) {
          return `${base}：均值 ${a.avg_value.toFixed(3)}，范围 ${a.min_value}~${a.max_value}`;
        }
        if (a.data_type === "BOOLEAN" && a.avg_value !== null) {
          return `${base}：命中率 ${(a.avg_value * 100).toFixed(1)}%`;
        }
        return base;
      });
      if (cats.length > 0) {
        const byName = cats.reduce<Record<string, string[]>>((acc, c) => {
          (acc[c.name] ??= []).push(`${c.string_value ?? "(空)"}×${c.count}`);
          return acc;
        }, {});
        for (const [name, list] of Object.entries(byName)) {
          lines.push(`- ${name} 分类分布：${list.join("，")}`);
        }
      }
      return lines.join("\n");
    },
  };

  agentBridge?.onHostRequest("langfuse/agent/op", async (params: any) => {
    const op = String(params?.op ?? "");
    const handler = agentOps[op];
    if (!handler) {
      return {
        ok: false,
        error: `未知操作 "${op}"。可用操作：${Object.keys(agentOps).join(", ")}`,
      };
    }
    try {
      const { db } = ensureLangfuseReady();
      return { ok: true, text: await handler(db, params?.params ?? {}) };
    } catch (e) {
      // 返回可读错误而不是抛异常：工具调用失败要让模型看到原因才好自行纠正
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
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

  // ==========================================================
  // 会话集：一组会话的容器
  // ==========================================================
  //
  // 术语与数据模型（控制台的其余部分都按这套说法）：
  //   会话集 = 一个任务（这里刻意不叫"任务"，因为成员本身就是"一次对话"，
  //            叫任务会把两者混起来）
  //   会话   = 会话集里的一个成员，落库就是一条 kind='SESSION' 的 runs
  //   评测   = 一条独立的、有名字的记录：对某个集跑一次，产出"每个会话各自的分数 + 这次的整体结论"
  //
  // 关键一环：分数按 session_id（哪个会话）与 run_id（哪次评测）两个维度落库。
  // 所以"这次评测怎么样"就按 run_id 聚合，"哪个会话拖后腿"就按 run_id × session_id 聚合 ——
  // 这也是"每次评测都留痕、互不覆盖"能成立的原因。

  /** 成员视图：把 runs 行 + 它的评分统计整理成面板要的形态 */
  const toMemberView = (db: LangfuseDb, run: langfuseRepo.RunRow, withScores = true) => {
    const cfg = langfuseRepo.json.parse<Record<string, unknown>>(run.config_json, {}) ?? {};
    const isImported = cfg.source === "IMPORTED";
    const progress = Array.isArray(cfg.progress) ? (cfg.progress as Array<{ turn?: number }>) : [];
    // 执行出来的会话：轮次来自 progress；导入的会话：轮次在导入时写进 config.turns
    const turns = isImported
      ? Number(cfg.turns ?? 0)
      : progress.filter((p) => typeof p.turn === "number").length;

    let scoreCount = 0;
    let lastScoredAt: number | null = null;
    if (withScores && run.session_id) {
      const rows = langfuseRepo.listScores(db, { sessionId: run.session_id, limit: 10000 });
      scoreCount = rows.length;
      lastScoredAt = rows.reduce<number | null>(
        (max, r) => (max === null || r.timestamp > max ? r.timestamp : max),
        null,
      );
    }

    return {
      runId: run.id,
      sessionId: run.session_id,
      label:
        (run.prompt ?? "").trim().slice(0, 80) ||
        (run.session_id ? `会话 ${run.session_id.slice(0, 8)}` : "（无标题）"),
      prompt: run.prompt,
      source: isImported ? ("IMPORTED" as const) : ("EXECUTED" as const),
      workspaceRoot: run.workspace_root,
      status: run.status,
      error: run.error,
      turns,
      durationMs: run.started_at && run.ended_at ? run.ended_at - run.started_at : null,
      createdAt: run.created_at,
      scoreCount,
      lastScoredAt,
    };
  };

  ipcMain.handle("langfuse:sessionSets:list", async () => {
    const { db } = ensureLangfuseReady();
    return langfuseRepo.listSessionSets(db);
  });

  ipcMain.handle("langfuse:sessionSets:get", async (_event, sessionSetId: string) => {
    const { db } = ensureLangfuseReady();
    const set =
      sessionSetId === UNASSIGNED_SET_ID
        ? {
            id: UNASSIGNED_SET_ID,
            name: "未归类",
            description: "会话集上线之前跑出来的执行。可以选中它们归入某个会话集。",
            dataset_id: null,
            workspace_root: null,
            config_json: null,
            created_at: 0,
            updated_at: 0,
          }
        : langfuseRepo.getSessionSet(db, sessionSetId);
    if (!set) return null;
    const runs =
      sessionSetId === UNASSIGNED_SET_ID
        ? langfuseRepo.listUnassignedRuns(db)
        : langfuseRepo.listSessionSetMembers(db, sessionSetId);
    return {
      set,
      members: runs.map((r) => toMemberView(db, r)),
      // 评测记录只用于"这个集评过几次、最近那次叫什么"并跳到评测结果栏看，
      // 结论本身不在会话集页里展示。
      evaluations:
        sessionSetId === UNASSIGNED_SET_ID
          ? []
          : langfuseRepo.listEvaluations(db, { sessionSetId, limit: 50 }).map((e) => ({
              id: e.id,
              name: e.name ?? "（未命名评测）",
              status: e.status,
              createdAt: e.created_at,
              scoreCount: e.score_count,
              scoreNames: e.score_names,
            })),
    };
  });

  ipcMain.handle(
    "langfuse:sessionSets:create",
    async (
      _event,
      payload: {
        name: string;
        description?: string | null;
        datasetId?: string | null;
        workspaceRoot?: string | null;
      },
    ) => {
      const { db } = ensureLangfuseReady();
      const name = String(payload?.name ?? "").trim();
      if (!name) throw new Error("会话集名称不能为空");
      return langfuseRepo.createSessionSet(db, {
        name,
        description: payload?.description ?? null,
        datasetId: payload?.datasetId ?? null,
        workspaceRoot: payload?.workspaceRoot ?? null,
      });
    },
  );

  /** 每个数据集被跑成了多少组会话集（数据集列表上那个「已跑 N 组」） */
  ipcMain.handle("langfuse:sessionSets:countsByDataset", async () => {
    const { db } = ensureLangfuseReady();
    return langfuseRepo.countSessionSetsByDataset(db);
  });

  // ==========================================================
  // 提示词版本库
  // ==========================================================
  //
  // 槽位目录（有哪些 key、叫什么、默认文本长什么样）在渲染层的 PROMPT_DEFS 里 ——
  // 主进程只管版本的存取与两个激活标记。这样分工的好处：新增一个可覆盖的提示词时，
  // 只需要在 PROMPT_DEFS 里加一条，这里一行都不用改。
  //
  // 两个标记的含义见 DB 层注释：active_in_console 只影响控制台发起的运行，
  // pushed_to_udash 由渲染层写进 UDash 的设置（与设置页共用同一套保存函数）。

  ipcMain.handle("langfuse:prompts:list", async (_event, slot?: string) => {
    const { db } = ensureLangfuseReady();
    return langfuseRepo.listPromptVersions(db, slot ? String(slot) : undefined);
  });

  ipcMain.handle(
    "langfuse:prompts:create",
    async (_event, payload: { slot: string; name: string; content: string; note?: string | null }) => {
      const { db } = ensureLangfuseReady();
      const slot = String(payload?.slot ?? "").trim();
      const name = String(payload?.name ?? "").trim();
      const content = String(payload?.content ?? "");
      if (!slot) throw new Error("slot 必填");
      if (!name) throw new Error("版本名不能为空");
      if (!content.trim()) throw new Error("提示词内容不能为空");
      return langfuseRepo.createPromptVersion(db, { slot, name, content, note: payload?.note ?? null });
    },
  );

  ipcMain.handle(
    "langfuse:prompts:update",
    async (_event, id: string, patch: { name?: string; content?: string; note?: string | null }) => {
      const { db } = ensureLangfuseReady();
      return langfuseRepo.updatePromptVersion(db, String(id), patch ?? {});
    },
  );

  ipcMain.handle("langfuse:prompts:delete", async (_event, id: string) => {
    const { db } = ensureLangfuseReady();
    return langfuseRepo.deletePromptVersion(db, String(id));
  });

  /** 设置激活标记（同一槽位内互斥）。target: console=控制台用哪版 / udash=推给 UDash 哪版 */
  ipcMain.handle(
    "langfuse:prompts:setActive",
    async (_event, id: string, target: "console" | "udash", active: boolean) => {
      const { db } = ensureLangfuseReady();
      if (target !== "console" && target !== "udash") throw new Error("target 必须是 console 或 udash");
      return langfuseRepo.setPromptVersionActive(db, String(id), target, !!active);
    },
  );

  /** 控制台当前激活的全部覆盖（slot → 文本）。面板用它显示"现在生效的是什么" */
  ipcMain.handle("langfuse:prompts:consoleOverrides", async () => {
    const { db } = ensureLangfuseReady();
    return langfuseRepo.activeConsolePromptOverrides(db);
  });

  ipcMain.handle(
    "langfuse:sessionSets:update",
    async (
      _event,
      id: string,
      patch: {
        name?: string;
        description?: string | null;
        datasetId?: string | null;
        workspaceRoot?: string | null;
      },
    ) => {
      const { db } = ensureLangfuseReady();
      return langfuseRepo.updateSessionSet(db, id, patch);
    },
  );

  ipcMain.handle("langfuse:sessionSets:delete", async (_event, id: string) => {
    const { db } = ensureLangfuseReady();
    return langfuseRepo.deleteSessionSet(db, id);
  });

  /**
   * 从数据集跑出一个会话集（IPC 与助手工具共用这一份实现）。
   *
   * 这是"新建会话集"的主路径 —— 会话集的含义就是"把某个数据集的输入跑一遍的结果"。
   * 同一个数据集可以反复跑出多组（改了提示词/换了模型之后各跑一次），所以：
   *   - 集名不默认成数据集名（会撞），由调用方给；
   *   - 每个会话记下它来自哪条条目（runs.dataset_item_id），评测时据此带上期望输出。
   *
   * 条目 input 可能是字符串（常见）或结构化 JSON（比如一次请求的完整参数），
   * 后者序列化成文本当提示词 —— 直接把对象丢给 Agent 会得到 "[object Object]"。
   */
  const createSessionSetFromDataset = (
    db: LangfuseDb,
    payload: {
      datasetId: string;
      name: string;
      description?: string | null;
      workspaceRoot?: string | null;
      /** 自动推进配置，整集都用同一份 */
      autoContinue?: AutoContinueOptions | null;
      /**
       * 工具白名单（RBAC 角色的 toolNames）。不传 = 全量工具。
       * 这是"接上 UDash 那条渠道"的一部分：主界面选了角色之后工具面会收窄，
       * 这里跟着传下去，跑批与手动聊才是同一套工具面。
       */
      allowedTools?: string[] | null;
      /** 只跑前 N 条（调试时用），不给就跑全部 */
      limit?: number;
    },
  ) => {
    const datasetId = String(payload?.datasetId ?? "");
    if (!datasetId) throw new Error("必须选择数据集");
    const dataset = langfuseRepo.getDataset(db, datasetId);
    if (!dataset) throw new Error(`找不到数据集 ${datasetId}`);
    const name = String(payload?.name ?? "").trim();
    if (!name) throw new Error("会话集名称不能为空");

    const items = langfuseRepo.listDatasetItems(db, { datasetId, limit: 500 });
    const wanted = payload?.limit && payload.limit > 0 ? items.slice(0, payload.limit) : items;
    if (wanted.length === 0) {
      throw new Error(`数据集「${dataset.name}」里还没有条目，先生成条目再跑会话集`);
    }

    const workspaceRoot = payload?.workspaceRoot?.trim() || getLangfuseRoot();
    const autoContinue = payload?.autoContinue ?? null;
    const allowedTools =
      Array.isArray(payload?.allowedTools) && payload.allowedTools.length > 0
        ? payload.allowedTools.map(String)
        : null;

    // 记下这一集里同步 / 异步各占多少条：事后看结果时，"为什么这组延迟偏高"
    // 第一眼就能从会话集配置里读出来，不必逐条翻用例。
    const compressionModes = wanted.reduce<Record<string, number>>((acc, it) => {
      const mode = langfuseRepo.normalizeCompressionMode(it.compression_mode);
      acc[mode] = (acc[mode] ?? 0) + 1;
      return acc;
    }, {});

    const set = langfuseRepo.createSessionSet(db, {
      name,
      description: payload?.description ?? null,
      datasetId,
      workspaceRoot,
      config: { autoContinue, itemCount: wanted.length, allowedTools, compressionModes },
    });

    const skipped: Array<{ itemId: string; reason: string }> = [];
    let created = 0;
    for (const item of wanted) {
      // 条目就是"一次会话的输入"，可能是多轮（第一轮发完、它答完再发第二轮）
      const turns = langfuseRepo.itemInputTurns(item.input);
      if (turns.length === 0) {
        skipped.push({ itemId: item.id, reason: "这条条目没有输入内容" });
        continue;
      }
      langfuseRepo.createRun(db, {
        kind: "SESSION",
        sessionSetId: set.id,
        datasetId,
        datasetItemId: item.id,
        workspaceRoot,
        // prompt 只记第一轮（列表标题用它），完整的多轮输入放在 config.presetTurns，
        // 执行时按顺序发；这样"这次会话要发几轮"一眼能看到
        prompt: turns[0],
        status: "PENDING",
        config: {
          autoContinue,
          fromDatasetItem: item.id,
          presetTurns: turns,
          allowedTools,
          // 记忆模式跟着条目走：同一个数据集里可以混着跑同步与异步用例，
          // 执行时 runCaseQueue 从这份 config 里取出来传给 session/create。
          compressionMode: langfuseRepo.normalizeCompressionMode(item.compression_mode),
        },
      });
      created++;
    }

    if (created === 0) {
      // 一条都没建成就不该留下一个空集（列表里会多一个点不开的僵尸）
      langfuseRepo.deleteSessionSet(db, set.id);
      throw new Error(`没有可跑的条目${skipped.length > 0 ? `：${skipped[0].reason}` : ""}`);
    }

    const queued = runCaseQueue(db, { sessionSetId: set.id, limit: created });
    return {
      sessionSetId: set.id,
      sessionSetName: set.name,
      datasetName: dataset.name,
      caseCount: created,
      skipped,
      queue: queued,
    };
  };

  ipcMain.handle(
    "langfuse:sessionSets:createFromDataset",
    async (_event, payload: any) => {
      const { db } = ensureLangfuseReady();
      return createSessionSetFromDataset(db, payload);
    },
  );

  /** 把若干条执行归入某个会话集；sessionSetId 传 null 表示移出（回到未归类） */
  ipcMain.handle(
    "langfuse:sessionSets:assign",
    async (_event, payload: { runIds: string[]; sessionSetId: string | null }) => {
      const { db } = ensureLangfuseReady();
      const runIds = Array.isArray(payload?.runIds) ? payload.runIds.map(String) : [];
      const target = payload?.sessionSetId === UNASSIGNED_SET_ID ? null : (payload?.sessionSetId ?? null);
      const moved = langfuseRepo.assignRunsToSessionSet(db, runIds, target);
      if (target) langfuseRepo.updateSessionSet(db, target, {});
      return { moved };
    },
  );

  /**
   * 可导入的 UDash 会话。
   *
   * 不带 workspaceRoot 调 session/list 会拿到**所有**项目的会话 —— 这正是需求要的
   * "可能从不同项目中的会话"。已在某个会话集里的会话会带上 sessionSetId，
   * 让面板能把它们标出来、避免重复导入。
   */
  /** 可导入的 UDash 会话（IPC 与助手工具共用） */
  const listUdashSessions = async (db: LangfuseDb) => {
    const bridge = agentBridge;
    if (!bridge) throw new Error("agent-core 未启动，无法读取会话列表");

    const res = (await bridge.request("session/list", {})) as {
      sessions?: Array<{
        id: string;
        title?: string;
        workspaceRoot?: string;
        createdAt?: number;
        turnCount?: number;
      }>;
    };
    const sessions = res?.sessions ?? [];

    // 已经被导入到某个会话集里的 sessionId → 集合信息，面板据此提示"已导入"
    const ownStmt = db.prepare(
      `SELECT r.session_id, r.session_set_id, s.name
       FROM runs r LEFT JOIN session_sets s ON s.id = r.session_set_id
       WHERE r.kind = 'SESSION' AND r.session_id IN (${sessions.map(() => "?").join(",") || "NULL"})`,
    );
    const owned = new Map<string, { sessionSetId: string | null; sessionSetName: string | null }>();
    if (sessions.length > 0) {
      for (const row of ownStmt.all(...sessions.map((s) => s.id)) as Array<{
        session_id: string;
        session_set_id: string | null;
        name: string | null;
      }>) {
        owned.set(row.session_id, { sessionSetId: row.session_set_id, sessionSetName: row.name });
      }
    }

    return sessions
      .map((s) => ({
        sessionId: s.id,
        title: (s.title ?? "").trim() || "未命名会话",
        workspaceRoot: s.workspaceRoot ?? null,
        createdAt: Number(s.createdAt) || 0,
        turnCount: Number(s.turnCount ?? 0),
        sessionSetId: owned.get(s.id)?.sessionSetId ?? null,
        sessionSetName: owned.get(s.id)?.sessionSetName ?? null,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  };

  ipcMain.handle("langfuse:udashSessions:list", async () => {
    const { db } = ensureLangfuseReady();
    return listUdashSessions(db);
  });

  /**
   * 导入 UDash 会话到会话集（IPC 与助手工具共用这一份实现）。
   *
   * 两件事一起做：
   *   1. 每个会话建一条成员记录（kind='SESSION' 的 runs），状态直接是 COMPLETED ——
   *      导入的是"已经发生过的对话"，不是待执行的任务；prompt 取它的首条用户消息，
   *      这样列表里能看出这是哪次对话。
   *   2. 用会话记录重建追踪数据（复用 traces:backfill 同一套轮子），
   *      否则导入的会话在追踪栏里是空的，评测也只能走历史回退路径。
   *
   * 同一个会话重复导入同一个集是幂等的（直接跳过），免得连点两下多出一堆副本。
   */
  const importSessionsIntoSet = async (
    db: LangfuseDb,
    root: string,
    payload: {
      sessionSetId?: string | null;
      name?: string | null;
      description?: string | null;
      workspaceRoot?: string | null;
      sessions: Array<{ sessionId: string; workspaceRoot?: string | null }>;
    },
  ) => {
    const bridge = agentBridge;
    if (!bridge) throw new Error("agent-core 未启动，无法读取会话记录");

    const wanted = (Array.isArray(payload?.sessions) ? payload.sessions : [])
      .map((s) => ({
        sessionId: String(s?.sessionId ?? ""),
        workspaceRoot: s?.workspaceRoot ? String(s.workspaceRoot) : null,
      }))
      .filter((s) => s.sessionId);
    if (wanted.length === 0) throw new Error("没有选择任何会话");

    // 目的地：给了就追加，没给就新建一个集
    let setId = payload.sessionSetId ? String(payload.sessionSetId) : null;
    if (setId && !langfuseRepo.getSessionSet(db, setId)) {
      throw new Error(`找不到会话集 ${setId}`);
    }
    if (!setId) {
      const created = langfuseRepo.createSessionSet(db, {
        name: (payload.name ?? "").trim() || `导入 ${wanted.length} 个会话`,
        description: payload.description ?? null,
        workspaceRoot: payload.workspaceRoot ?? null,
      });
      setId = created.id;
    }

    const imported: Array<{ sessionId: string; runId: string; turns: number; observations: number }> = [];
    const skipped: Array<{ sessionId: string; reason: string }> = [];

    for (const item of wanted) {
      if (
        langfuseRepo
          .listRuns(db, { sessionId: item.sessionId, kind: "SESSION", limit: 200 })
          .some((r) => r.session_set_id === setId)
      ) {
        skipped.push({ sessionId: item.sessionId, reason: "已经在这个会话集里" });
        continue;
      }

      let history: unknown = [];
      let turns: unknown = [];
      try {
        const res = (await bridge.request("session/history", { sessionId: item.sessionId })) as {
          history?: unknown;
          turns?: unknown;
        };
        history = res?.history ?? [];
        turns = res?.turns ?? [];
      } catch {
        history = [];
        turns = [];
      }

      const records = langfuseBackfill.buildBackfillRecords(
        // 追踪重建按"轮"来做，所以用 turns；history 只用于取首条用户消息当标题
        turns ?? history,
        item.sessionId,
        item.workspaceRoot ?? root,
      );

      let observations = 0;
      for (const rec of records.traces) {
        langfuseRepo.upsertTraceWithObservations(db, rec.trace, rec.observations);
        observations += rec.observations.length;
      }

      if (records.traces.length === 0) {
        skipped.push({
          sessionId: item.sessionId,
          reason: "这个会话里没有可导入的内容（没有用户消息也没有助手回复）",
        });
        continue;
      }

      const run = langfuseRepo.createRun(db, {
        kind: "SESSION",
        sessionSetId: setId,
        sessionId: item.sessionId,
        workspaceRoot: item.workspaceRoot ?? root,
        prompt: firstUserMessageOf(history),
        // 导入的是已经结束的对话，不是待执行的输入
        status: "COMPLETED",
        config: {
          source: "IMPORTED",
          turns: records.traces.length,
          observations,
          importedAt: Date.now(),
        },
      });
      imported.push({
        sessionId: item.sessionId,
        runId: run.id,
        turns: records.traces.length,
        observations,
      });
    }

    langfuseRepo.updateSessionSet(db, setId, {});
    const set = langfuseRepo.getSessionSet(db, setId);
    return { sessionSetId: setId, sessionSetName: set?.name ?? null, imported, skipped };
  };

  ipcMain.handle("langfuse:sessionSets:importSessions", async (_event, payload: any) => {
    const { db, root } = ensureLangfuseReady();
    return importSessionsIntoSet(db, root, payload);
  });

  /**
   * 整集评测（IPC 与助手工具共用这一份实现）。
   *
   * 逐个成员各调一次 evaluateTargets，共用同一条评测批次记录：
   *   - 每个成员的分都以其 session_id 落库 → 面板能按会话展开；
   *   - 某一个成员失败（模型抽风/限流）不会中断整批，只记进 failures；
   *   - 用同一条批次记录而不是每个成员一条，是为了让"这次整集评测"在历史里是一件事。
   */
  const evaluateSessionSet = async (
    db: LangfuseDb,
    root: string,
    payload: {
      sessionSetId: string;
      /** 评测的名字（必填）—— 评测记录要靠它被人认出来 */
      name: string;
      evaluatorIds: string[];
      scope?: langfuseEval.EvalScope;
      connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
      temperature?: number;
      maxTokens?: number;
    },
  ) => {
    const scope = payload.scope ?? "turn";
    const name = String(payload.name ?? "").trim();
    if (!name) throw new Error("评测要有名字（列表里靠它区分是哪一次）");
    const sessionSetId = String(payload.sessionSetId ?? "");
    if (!sessionSetId) throw new Error("必须指定会话集");
    const evaluatorIds = Array.isArray(payload.evaluatorIds) ? payload.evaluatorIds.map(String) : [];
    if (evaluatorIds.length === 0) throw new Error("没有选择任何评测器");

    const members = langfuseRepo
      .listSessionSetMembers(db, sessionSetId)
      .filter((r) => r.session_id);
    if (members.length === 0) throw new Error("这个会话集里还没有会话，先跑一批或导入一些会话");

    const evaluators = evaluatorIds.map((id) => langfuseEval.resolveEvaluator(db, id));
    for (const ev of evaluators) {
      const invalid = langfuseEval.validateResolvedEvaluator(ev);
      if (invalid) throw new Error(`评测器「${ev.evaluatorName}」不可用：${invalid}`);
    }
    const needsLlm = evaluators.some((e) => e.type === "LLM_AS_JUDGE");
    const connection = needsLlm
      ? (await resolveEvalConnection(db, payload.connectionOverride)).connection
      : null;

    const startedAt = Date.now();
    // 每次评测都是一条独立记录，**不复用上一次的批次**：
    // 用户要的是"每次评测都留下来"，所以分数按各自的记录归属，互不覆盖。
    const batch = langfuseRepo.createRun(db, {
      kind: "EVAL",
      name,
      // 带上集 id：这样能查到"这个集评测过几次"
      sessionSetId,
      workspaceRoot: root,
      status: "RUNNING",
      config: {
        evaluatorIds,
        label: name,
        scope,
        memberCount: members.length,
      },
    });
    langfuseRepo.updateRun(db, batch.id, { status: "RUNNING", startedAt });

    const perSession: Array<{
      runId: string;
      sessionId: string;
      label: string;
      targetCount: number;
      scoreCount: number;
      failureCount: number;
      failures: Array<{ scoreName: string; error: string }>;
      skipped: string | null;
    }> = [];
    let scoreCount = 0;
    const failures: Array<{
      scoreName: string;
      evaluatorId: string;
      traceId?: string | null;
      observationId?: string | null;
      error: string;
      sessionId: string;
    }> = [];

    for (const member of members) {
      const sessionId = member.session_id!;
      const view = toMemberView(db, member, false);
      try {
        const { targets, source } = await buildTargetsForSession(db, sessionId, scope);
        if (targets.length === 0) {
          perSession.push({
            runId: member.id,
            sessionId,
            label: view.label,
            targetCount: 0,
            scoreCount: 0,
            failureCount: 0,
            failures: [],
            skipped: "这个会话里没有可评测的内容",
          });
          continue;
        }
        void source;
        const res = await langfuseEval.evaluateTargets({
          db,
          runId: batch.id,
          sessionId,
          evaluators,
          targets,
          connection: connection!,
          temperature: payload.temperature,
          maxTokens: payload.maxTokens,
        });
        scoreCount += res.scoreCount;
        for (const f of res.failures) failures.push({ ...f, sessionId });
        perSession.push({
          runId: member.id,
          sessionId,
          label: view.label,
          targetCount: targets.length,
          scoreCount: res.scoreCount,
          failureCount: res.failures.length,
          failures: res.failures.map((f) => ({ scoreName: f.scoreName, error: f.error.slice(0, 300) })),
          skipped: null,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        failures.push({
          scoreName: "（整集评测）",
          evaluatorId: "",
          error: msg,
          sessionId,
        });
        perSession.push({
          runId: member.id,
          sessionId,
          label: view.label,
          targetCount: 0,
          scoreCount: 0,
          failureCount: 1,
          failures: [{ scoreName: "（整集评测）", error: msg.slice(0, 300) }],
          skipped: msg,
        });
      }
    }

    const elapsedMs = Date.now() - startedAt;
    const status = scoreCount > 0 ? "COMPLETED" : "FAILED";
    langfuseRepo.updateRun(db, batch.id, {
      status,
      endedAt: Date.now(),
      error: scoreCount === 0 ? failures[0]?.error?.slice(0, 500) ?? "没有任何分数产出" : null,
      config: {
        evaluatorIds,
        label: name,
        scope,
        memberCount: members.length,
        scoreCount,
        failureCount: failures.length,
        elapsedMs,
      },
    });
    notifyRunChanged(batch.id);

    return {
      evaluationId: batch.id,
      runId: batch.id,
      name,
      sessionSetId,
      status,
      memberCount: members.length,
      evaluatedCount: perSession.filter((p) => !p.skipped).length,
      targetCount: perSession.reduce((n, p) => n + p.targetCount, 0),
      evaluatorCount: evaluators.length,
      scoreCount,
      failureCount: failures.length,
      failures: failures.slice(0, 40),
      perSession,
      elapsedMs,
    };
  };

  /** 新建一次评测并跑起来（每次都是一条独立记录） */
  ipcMain.handle(
    "langfuse:evaluations:create",
    async (_event, payload: {
      sessionSetId: string;
      name: string;
      evaluatorIds: string[];
      scope?: langfuseEval.EvalScope;
      connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
      temperature?: number;
      maxTokens?: number;
    }) => {
      const { db, root } = ensureLangfuseReady();
      return evaluateSessionSet(db, root, payload);
    },
  );

  /** 评测记录列表（可按会话集过滤） */
  ipcMain.handle(
    "langfuse:evaluations:list",
    async (_event, opts: { sessionSetId?: string | null; limit?: number } | undefined) => {
      const { db } = ensureLangfuseReady();
      return langfuseRepo.listEvaluations(db, {
        sessionSetId: opts?.sessionSetId ? String(opts.sessionSetId) : undefined,
        limit: opts?.limit,
      });
    },
  );

  /**
   * 某一次评测的结论。
   *
   * 与"按会话集聚合"的关键差别：这里所有聚合都带 `runId` 条件，
   * 所以看到的**只是这一次评测**的结果，不会混进同一集的其它评测
   * （分数按 run_id 归属，这正是"每次评测留痕"的实现基础）。
   */
  ipcMain.handle(
    "langfuse:evaluations:get",
    async (
      _event,
      payload: { evaluationId: string; evaluatorId?: string | null },
    ) => {
      const { db } = ensureLangfuseReady();
      const evaluationId = String(payload?.evaluationId ?? "");
      if (!evaluationId) throw new Error("必须指定评测记录");
      const evaluation = langfuseRepo.getEvaluation(db, evaluationId);
      if (!evaluation) throw new Error(`找不到评测记录 ${evaluationId}`);
      const evaluatorId = payload?.evaluatorId ? String(payload.evaluatorId) : undefined;

      const members = evaluation.session_set_id
        ? langfuseRepo.listSessionSetMembers(db, evaluation.session_set_id)
        : [];
      const memberResults = members
        .filter((m) => m.session_id)
        .map((m) => {
          const view = toMemberView(db, m, false);
          const scores = langfuseRepo.aggregateScores(db, {
            runId: evaluationId,
            sessionId: m.session_id!,
            evaluatorId,
          });
          const rows = langfuseRepo.listScores(db, {
            runId: evaluationId,
            sessionId: m.session_id!,
            limit: 10000,
          });
          return {
            ...view,
            scoredCount: rows.length,
            scores,
          };
        });

      return {
        evaluation: {
          id: evaluation.id,
          name: evaluation.name ?? "（未命名评测）",
          sessionSetId: evaluation.session_set_id,
          sessionSetName: evaluation.session_set_name,
          status: evaluation.status,
          createdAt: evaluation.created_at,
          startedAt: evaluation.started_at,
          endedAt: evaluation.ended_at,
          error: evaluation.error,
          scoreCount: evaluation.score_count,
          scoreNames: evaluation.score_names,
          evaluatorIds: (langfuseRepo.json.parse<{ evaluatorIds?: string[] }>(
            evaluation.config_json,
            {},
          ) ?? {}).evaluatorIds ?? [],
          scope: (langfuseRepo.json.parse<{ scope?: string }>(evaluation.config_json, {}) ?? {})
            .scope ?? null,
        },
        overall: langfuseRepo.aggregateScores(db, { runId: evaluationId, evaluatorId }),
        categories: langfuseRepo.aggregateCategoricalScores(db, { runId: evaluationId, evaluatorId }),
        members: memberResults,
        memberCount: memberResults.length,
        scoredMembers: memberResults.filter((m) => m.scoredCount > 0).length,
      };
    },
  );

  /** 删除一条评测记录（连带它的分数，见 DB 层注释） */
  ipcMain.handle("langfuse:evaluations:delete", async (_event, id: string) => {
    const { db } = ensureLangfuseReady();
    return langfuseRepo.deleteEvaluation(db, String(id));
  });

  // ==========================================================
  // 助手工具：数据集 / 会话集 / 导入会话 / 评测记录
  // ==========================================================
  //
  // 这些 op 与上面面板走的 IPC **是同一份实现**（importSessionsIntoSet /
  // evaluateSessionSet / listUdashSessions），所以助手所说的"会话集""导入""评级"
  // 与用户在界面上点出来的语义完全一致 —— 两套行为会让人没法信任任何一套。
  //
  // 输出一律是给模型读的紧凑文本（只挑它下一步要用到的信息），不是原始 JSON：
  // runs 行里有一堆内部字段，全塞过去既费 token 又干扰判断。

  /** 按名字找会话集：先精确后包含，方便助手用"回归集"这种口语引用 */
  const findSetByName = (db: LangfuseDb, name: string) => {
    const key = String(name ?? "").trim();
    if (!key) return null;
    const all = langfuseRepo.listSessionSets(db);
    return all.find((s) => s.name === key) ?? all.find((s) => s.name.includes(key)) ?? null;
  };

  /** 把聚合结果压成一行行的中文（整集结论与单会话结论共用） */
  const aggText = (rows: Array<Record<string, any>>): string => {
    if (rows.length === 0) return "（还没有评分）";
    return rows
      .map((a) => {
        const base = `${a.name}: ${a.count} 条`;
        if (a.data_type === "NUMERIC" && a.avg_value !== null && a.avg_value !== undefined) {
          return `${base}，均值 ${Number(a.avg_value).toFixed(3)}`;
        }
        if (a.data_type === "BOOLEAN" && a.avg_value !== null && a.avg_value !== undefined) {
          return `${base}，命中率 ${(Number(a.avg_value) * 100).toFixed(1)}%`;
        }
        return base;
      })
      .join("；");
  };

  /** 会话集成员的紧凑文本（列表与详情共用） */
  const memberLines = (db: LangfuseDb, runs: langfuseRepo.RunRow[], max = 40): string =>
    runs
      .slice(0, max)
      .map((r, i) => {
        const m = toMemberView(db, r, true);
        const parts = [
          `${i + 1}. ${m.label}`,
          m.source === "IMPORTED" ? "导入" : "执行",
          m.status,
          `${m.turns} 轮`,
          m.sessionId ? `会话=${m.sessionId}` : "无会话",
          m.scoreCount > 0 ? `已评 ${m.scoreCount} 条` : "未评",
        ];
        return `- ${parts.join("｜")}\n    runId=${m.runId}${m.error ? `\n    结束原因：${m.error.slice(0, 120)}` : ""}`;
      })
      .join("\n") + (runs.length > max ? `\n（共 ${runs.length} 个，只列了前 ${max} 个）` : "");

  Object.assign(agentOps, {
    list_session_sets: (db: LangfuseDb) => {
      const sets = langfuseRepo.listSessionSets(db);
      const unassigned = langfuseRepo.listUnassignedRuns(db).length;
      const lines = sets.map(
        (s) =>
          `- ${s.name}（${s.member_count} 个会话：完成 ${s.completed_count}／失败 ${s.failed_count}／未跑 ${s.running_count}）` +
          `${s.last_scored_at ? `，最近评测 ${new Date(s.last_scored_at).toLocaleString()}` : "，还没评过"}` +
          `\n    id=${s.id}${s.description ? `\n    说明：${s.description}` : ""}`,
      );
      return [
        `会话集 ${sets.length} 个：`,
        lines.length > 0 ? lines.join("\n") : "（还没有会话集）",
        unassigned > 0
          ? `\n另有「未归类」的历史执行 ${unassigned} 个（会话集上线之前跑出来的，可用 assign_runs 归入某个集）`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
    },

    create_session_set: (db: LangfuseDb, p: any) => {
      const name = String(p.name ?? "").trim();
      if (!name) throw new Error("name 必填");

      // 给了数据集就是主路径：把数据集的输入跑一遍，直接得到一组会话
      let datasetId: string | null = p.datasetId ? String(p.datasetId) : null;
      if (!datasetId && p.datasetName) {
        const key = String(p.datasetName).trim();
        const ds =
          langfuseRepo.listDatasets(db).find((d) => d.name === key) ??
          langfuseRepo.listDatasets(db).find((d) => d.name.includes(key));
        if (!ds) throw new Error(`找不到名字像「${key}」的数据集（用 list_datasets 看有哪些）`);
        datasetId = ds.id;
      }
      if (datasetId) {
        const res = createSessionSetFromDataset(db, {
          datasetId,
          name,
          description: p.description ?? null,
          workspaceRoot: p.workspaceRoot ?? null,
          autoContinue: p.autoContinue ?? null,
          limit: p.limit,
        });
        return [
          `已从数据集「${res.datasetName}」建出会话集「${res.sessionSetName}」（id=${res.sessionSetId}），共 ${res.caseCount} 个会话。`,
          res.queue.started
            ? `正在后台依次执行（${res.queue.processed} 个）。它不会立刻跑完，之后用 get_session_set 看状态。`
            : `未能开始执行：${res.queue.reason ?? "未知原因"}`,
          res.skipped.length > 0
            ? `有 ${res.skipped.length} 条条目因为输入为空被跳过。`
            : "",
          `同一个数据集可以跑多组，所以会话集名带上时间或版本更好区分。`,
        ]
          .filter(Boolean)
          .join("\n");
      }

      // 没给数据集：只建一个空集（之后可以 import_sessions 或临时 create_task）
      const set = langfuseRepo.createSessionSet(db, {
        name,
        description: p.description ?? null,
        workspaceRoot: p.workspaceRoot ?? null,
      });
      return `已创建空会话集「${set.name}」，id=${set.id}。注意它没有来源数据集，所以里面的会话不会有"期望输出"。要成批跑输入请给 datasetId/datasetName。`;
    },

    list_udash_sessions: async (db: LangfuseDb, p: any) => {
      const all = await listUdashSessions(db);
      const q = String(p.query ?? "").trim().toLowerCase();
      const onlyNew = p.onlyUnimported !== false;
      const filtered = all.filter((s) => {
        if (onlyNew && s.sessionSetId) return false;
        if (!q) return true;
        return (
          s.title.toLowerCase().includes(q) ||
          String(s.workspaceRoot ?? "").toLowerCase().includes(q) ||
          s.sessionId.toLowerCase().includes(q)
        );
      });
      const limit = Math.min(Number(p.limit ?? 40), 100);
      if (filtered.length === 0) {
        return q
          ? `没有匹配「${q}」的可导入会话。`
          : "没有可导入的会话（可能都已经导入过了，把 onlyUnimported 设为 false 可以看全部）。";
      }
      return [
        `可导入的 UDash 会话 ${filtered.length} 个${q ? `（匹配「${q}」）` : ""}，按时间倒序：`,
        ...filtered.slice(0, limit).map(
          (s) =>
            `- ${s.title}｜${s.turnCount} 轮｜${s.workspaceRoot ?? "（无项目）"}｜${new Date(s.createdAt).toLocaleString()}` +
            `\n    sessionId=${s.sessionId}${s.sessionSetName ? `（已在「${s.sessionSetName}」里）` : ""}`,
        ),
        filtered.length > limit ? `（共 ${filtered.length} 个，只列了前 ${limit} 个；可用 query 缩小范围）` : "",
      ]
        .filter(Boolean)
        .join("\n");
    },

    import_sessions: async (db: LangfuseDb, p: any) => {
      const sessionIds: string[] = Array.isArray(p.sessionIds)
        ? p.sessionIds.map(String)
        : p.sessionId
          ? [String(p.sessionId)]
          : [];
      if (sessionIds.length === 0) throw new Error("sessionIds 至少要给一个");

      // 允许用名字指定目标集（"放进回归集"这种说法助手很自然会用）
      let setId: string | null = p.sessionSetId ? String(p.sessionSetId) : null;
      if (!setId && p.sessionSetName) {
        const found = findSetByName(db, String(p.sessionSetName));
        if (!found) throw new Error(`找不到名字像「${p.sessionSetName}」的会话集`);
        setId = found.id;
      }

      const all = await listUdashSessions(db);
      const byId = new Map(all.map((s) => [s.sessionId, s]));
      const res = await importSessionsIntoSet(db, getLangfuseRoot(), {
        sessionSetId: setId,
        name: p.name ?? null,
        description: p.description ?? null,
        sessions: sessionIds.map((id) => ({
          sessionId: id,
          workspaceRoot: byId.get(id)?.workspaceRoot ?? null,
        })),
      });

      return [
        `已导入到会话集「${res.sessionSetName}」（id=${res.sessionSetId}）：成功 ${res.imported.length} 个，跳过 ${res.skipped.length} 个。`,
        ...res.imported.map(
          (r) =>
            `- 会话 ${r.sessionId}：重建 ${r.turns} 轮、${r.observations} 个观测  runId=${r.runId}`,
        ),
        ...res.skipped.map((s) => `- 跳过 ${s.sessionId}：${s.reason}`),
        res.imported.length > 0
          ? "导入的会话状态是 COMPLETED（它们是已经发生过的对话，不需要再执行），可以直接对其跑评测。"
          : "",
      ]
        .filter(Boolean)
        .join("\n");
    },

    get_session_set: (db: LangfuseDb, p: any) => {
      let setId = p.sessionSetId ? String(p.sessionSetId) : null;
      if (!setId && p.sessionSetName) {
        const found = findSetByName(db, String(p.sessionSetName));
        if (!found) throw new Error(`找不到名字像「${p.sessionSetName}」的会话集`);
        setId = found.id;
      }
      if (!setId) throw new Error("sessionSetId 或 sessionSetName 必填");

      const set = langfuseRepo.getSessionSet(db, setId);
      if (!set) throw new Error(`找不到会话集 ${setId}`);
      const members = langfuseRepo.listSessionSetMembers(db, setId);
      const overall = langfuseRepo.aggregateScores(db, { sessionSetId: setId });
      const scored = members.filter(
        (m) => m.session_id && langfuseRepo.listScores(db, { sessionId: m.session_id, limit: 1 }).length > 0,
      ).length;

      return clip(
        [
          `会话集「${set.name}」 id=${set.id}`,
          set.description ? `说明：${set.description}` : "",
          `会话 ${members.length} 个，其中 ${scored} 个已评过分`,
          "",
          "会话列表：",
          members.length > 0 ? memberLines(db, members) : "（还是空的：用 import_sessions 导入已有会话，或 create_task + run_task 跑新的）",
          "",
          `整集评分汇总：${aggText(overall)}`,
          "",
          "要对整集跑评测用 run_session_set_eval；要看某个会话的执行过程用 langfuse_get_trace（传它的 sessionId）。",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    },

    run_session_set_eval: async (db: LangfuseDb, p: any) => {
      let setId: string | null = p.sessionSetId ? String(p.sessionSetId) : null;
      if (!setId && p.sessionSetName) {
        const found = findSetByName(db, String(p.sessionSetName));
        if (!found) throw new Error(`找不到名字像「${p.sessionSetName}」的会话集`);
        setId = found.id;
      }
      if (!setId) throw new Error("sessionSetId 或 sessionSetName 必填");
      const evaluatorIds = Array.isArray(p.evaluatorIds) ? p.evaluatorIds.map(String) : [];
      if (evaluatorIds.length === 0) {
        throw new Error("evaluatorIds 必填（先用 list_evaluators 拿 id）");
      }
      // 每次评测都是一条有名字的独立记录（界面上的"新建评测"就是这件事）。
      // 助手没给名字也要给一个可辨认的默认名，否则评测记录列表里全是"未命名"。
      const name =
        String(p.name ?? "").trim() ||
        `助手评测 ${new Date().toLocaleString("zh-CN", { hour12: false })}`;

      const res = await evaluateSessionSet(db, getLangfuseRoot(), {
        sessionSetId: setId,
        name,
        evaluatorIds,
        scope: p.scope ?? "turn",
        temperature: p.temperature,
        maxTokens: p.maxTokens,
      });

      const agg = langfuseRepo.aggregateScores(db, { runId: res.evaluationId });
      const bad = res.perSession.filter((s) => s.skipped || s.failureCount > 0);
      return clip(
        [
          `已创建并跑完一次评测「${name}」（评测记录 id=${res.evaluationId}）：`,
          `${res.memberCount} 个会话，实际评了 ${res.evaluatedCount} 个；评测器 ${res.evaluatorCount} 个 × 对象 ${res.targetCount} 个，写入 ${res.scoreCount} 条分数，耗时 ${(res.elapsedMs / 1000).toFixed(1)} 秒`,
          "",
          "这次评测里每个会话的结果：",
          ...res.perSession.map(
            (s) =>
              `- ${s.label}：对象 ${s.targetCount}，分数 ${s.scoreCount}${s.failureCount > 0 ? `，失败 ${s.failureCount}` : ""}` +
              `${s.skipped ? `（跳过：${s.skipped.slice(0, 120)}）` : ""}`,
          ),
          "",
          `这次评测的整体结论：${aggText(agg)}`,
          bad.length > 0
            ? `\n有 ${bad.length} 个会话没跑出分或部分失败 —— 需要的话逐个看会话内容判断是数据问题还是评测器问题。`
            : "",
          "这条评测已经留在评测记录里了，之后可以用 list_evaluations 找到它、用 get_evaluation 再看结论。",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    },

    list_evaluations: (db: LangfuseDb, p: any) => {
      let setId: string | null = p.sessionSetId ? String(p.sessionSetId) : null;
      if (!setId && p.sessionSetName) {
        const found = findSetByName(db, String(p.sessionSetName));
        if (found) setId = found.id;
      }
      const rows = langfuseRepo.listEvaluations(db, { sessionSetId: setId ?? undefined, limit: 50 });
      if (rows.length === 0) {
        return setId
          ? "这个会话集还没有评测记录。用 run_session_set_eval 跑一次。"
          : "还没有任何评测记录。";
      }
      return [
        `评测记录 ${rows.length} 条（最近的在前）：`,
        ...rows.map(
          (e) =>
            `- ${e.name ?? "（未命名）"}｜${e.session_set_name ?? (e.session_set_id ? "（会话集已删除）" : "独立评测")}｜${e.status}｜${e.score_count} 条分数｜${new Date(e.created_at).toLocaleString()}` +
            `${e.score_names.length > 0 ? `\n    分数名：${e.score_names.join("、")}` : ""}\n    id=${e.id}`,
        ),
      ].join("\n");
    },

    get_evaluation: (db: LangfuseDb, p: any) => {
      let id: string | null = p.evaluationId ? String(p.evaluationId) : null;
      if (!id && p.name) {
        const key = String(p.name).trim();
        const all = langfuseRepo.listEvaluations(db, { limit: 200 });
        const found = all.find((e) => e.name === key) ?? all.find((e) => (e.name ?? "").includes(key));
        if (!found) throw new Error(`找不到名字像「${key}」的评测记录（用 list_evaluations 看有哪些）`);
        id = found.id;
      }
      if (!id) throw new Error("evaluationId 或 name 必填");
      const evaluation = langfuseRepo.getEvaluation(db, id);
      if (!evaluation) throw new Error(`找不到评测记录 ${id}`);

      const evaluatorId = p.evaluatorId ? String(p.evaluatorId) : undefined;
      const overall = langfuseRepo.aggregateScores(db, { runId: id, evaluatorId });
      const members = evaluation.session_set_id
        ? langfuseRepo.listSessionSetMembers(db, evaluation.session_set_id)
        : [];
      const memberLines = members
        .filter((m) => m.session_id)
        .map((m) => {
          const view = toMemberView(db, m, false);
          const scores = langfuseRepo.aggregateScores(db, {
            runId: id,
            sessionId: m.session_id!,
            evaluatorId,
          });
          const rows = langfuseRepo.listScores(db, { runId: id, sessionId: m.session_id!, limit: 5000 });
          return `- ${view.label}｜${view.turns} 轮｜${rows.length} 条分数：${aggText(scores)}`;
        });

      return clip(
        [
          `评测「${evaluation.name ?? "（未命名）"}」 id=${evaluation.id}`,
          `会话集：${evaluation.session_set_name ?? (evaluation.session_set_id ? "（已删除）" : "独立评测（不属于任何会话集）")}｜状态 ${evaluation.status}｜${new Date(evaluation.created_at).toLocaleString()}`,
          evaluation.error ? `失败原因：${evaluation.error.slice(0, 300)}` : "",
          "",
          `整体结论：${aggText(overall)}`,
          "",
          "每个会话的结果：",
          memberLines.length > 0 ? memberLines.join("\n") : "（这个会话集里没有会话了）",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    },

    assign_runs: (db: LangfuseDb, p: any) => {
      const runIds = Array.isArray(p.runIds) ? p.runIds.map(String) : [];
      if (runIds.length === 0) throw new Error("runIds 至少要给一个");
      let setId: string | null = null;
      if (p.sessionSetId) setId = String(p.sessionSetId);
      else if (p.sessionSetName) {
        const found = findSetByName(db, String(p.sessionSetName));
        if (found) setId = found.id;
        else {
          const created = langfuseRepo.createSessionSet(db, { name: String(p.sessionSetName) });
          setId = created.id;
        }
      } else {
        throw new Error("要归入哪里：给 sessionSetId 或 sessionSetName");
      }
      const moved = langfuseRepo.assignRunsToSessionSet(db, runIds, setId);
      if (moved > 0) langfuseRepo.updateSessionSet(db, setId, {});
      const set = langfuseRepo.getSessionSet(db, setId);
      return `已把 ${moved} 个会话归入「${set?.name ?? setId}」（id=${setId}）。`;
    },
  });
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

  /**
   * dialog:pickImages — 选择图片并返回缩略图与预览图。
   *
   * 为什么由主进程生成图：渲染层是 http:// 环境（dev 下是 vite），
   * 直接引用 file:// 会被 webSecurity 拦掉；把整张原图转 base64 传过去
   * 又会把几 MB 的字符串塞进 IPC。
   * 所以这里给两张：96px 缩略图（输入框芯片）和 960px 预览图（点开放的灯箱）。
   */
  const imageDataUrlOfPath = (filePath: string, maxWidth: number): string => {
    try {
      const image = nativeImage.createFromPath(filePath);
      if (image.isEmpty()) return "";
      const { width } = image.getSize();
      // 小于目标宽度就不放大，避免糊图
      return (width > maxWidth ? image.resize({ width: maxWidth }) : image).toDataURL();
    } catch {
      return "";
    }
  };

  const imageDataUrlOfBuffer = (buffer: Buffer, maxWidth: number): string => {
    try {
      const image = nativeImage.createFromBuffer(buffer);
      if (image.isEmpty()) return "";
      const { width } = image.getSize();
      return (width > maxWidth ? image.resize({ width: maxWidth }) : image).toDataURL();
    } catch {
      return "";
    }
  };

  ipcMain.handle("dialog:pickImages", async () => {
    if (!mainWindow) return [];
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择图片",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "图片", extensions: ["jpg", "jpeg", "png", "gif", "webp"] }],
    });
    if (result.canceled) return [];

    return result.filePaths.map((filePath) => {
      let size = 0;
      try {
        size = fs.statSync(filePath).size;
      } catch {
        /* 读不到大小不影响后续上传 */
      }
      return {
        path: filePath,
        name: path.basename(filePath),
        size,
        dataUrl: imageDataUrlOfPath(filePath, 96),
        previewUrl: imageDataUrlOfPath(filePath, 960),
      };
    });
  });

  /**
   * clipboard:saveImage — 把剪贴板里的位图落成临时文件，返回与选图一致的形状。
   *
   * 为什么要落盘而不是直接把 base64 传给 agent-core：
   *   上传接口读的是本地文件，复用同一条路径就不用给上传 RPC 再加一套字节流分支；
   *   而且临时文件还能被 ReadFile 等工具看到，行为与"选一张图"完全一致。
   * 文件名带时间戳+随机串，避免同名覆盖；目录放在系统 temp 下，不污染用户项目。
   */
  ipcMain.handle(
    "clipboard:saveImage",
    async (_event, data: Uint8Array | ArrayBuffer, mimeType: string) => {
      const buffer = Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
      const ext =
        mimeType === "image/png" ? ".png"
        : mimeType === "image/gif" ? ".gif"
        : mimeType === "image/webp" ? ".webp"
        : ".jpg";
      const dir = path.join(os.tmpdir(), "udash-clipboard");
      fs.mkdirSync(dir, { recursive: true });
      // 顺手清掉一天前的旧图：粘贴的图片会不断堆积，不清就没有上限。
      // 失败一律忽略 —— 清理是附属动作，不该影响本次保存。
      try {
        const cutoff = Date.now() - 24 * 60 * 60 * 1000;
        for (const old of fs.readdirSync(dir)) {
          const oldPath = path.join(dir, old);
          try {
            if (fs.statSync(oldPath).mtimeMs < cutoff) fs.unlinkSync(oldPath);
          } catch {
            /* 正被占用就留着 */
          }
        }
      } catch {
        /* 忽略 */
      }
      const name = `paste-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
      const filePath = path.join(dir, name);
      fs.writeFileSync(filePath, buffer);

      return {
        path: filePath,
        name,
        size: buffer.length,
        dataUrl: imageDataUrlOfBuffer(buffer, 96),
        previewUrl: imageDataUrlOfBuffer(buffer, 960),
      };
    },
  );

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
