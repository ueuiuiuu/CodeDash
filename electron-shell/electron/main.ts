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
