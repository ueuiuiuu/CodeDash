"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __typeError = (msg) => {
  throw TypeError(msg);
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __accessCheck = (obj, member, msg) => member.has(obj) || __typeError("Cannot " + msg);
var __privateGet = (obj, member, getter) => (__accessCheck(obj, member, "read from private field"), getter ? getter.call(obj) : member.get(obj));
var __privateAdd = (obj, member, value) => member.has(obj) ? __typeError("Cannot add the same private member more than once") : member instanceof WeakSet ? member.add(obj) : member.set(obj, value);
var __privateSet = (obj, member, value, setter) => (__accessCheck(obj, member, "write to private field"), setter ? setter.call(obj, value) : member.set(obj, value), value);
var __privateMethod = (obj, member, method) => (__accessCheck(obj, member, "access private method"), method);
var __privateWrapper = (obj, member, setter, getter) => ({
  set _(value) {
    __privateSet(obj, member, value, setter);
  },
  get _() {
    return __privateGet(obj, member, getter);
  }
});
var _proc, _pid, _pending, _nextId, _bufferedLine, _hostHandlers, _AgentBridge_instances, handleStdout_fn, handleAgentRequest_fn;
const electron = require("electron");
const node_child_process = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const node_events = require("node:events");
const nutJs = require("@nut-tree/nut-js");
class AgentBridge extends node_events.EventEmitter {
  constructor(agentEntry) {
    var _a, _b;
    super();
    __privateAdd(this, _AgentBridge_instances);
    __privateAdd(this, _proc, null);
    __privateAdd(this, _pid, null);
    __privateAdd(this, _pending, /* @__PURE__ */ new Map());
    __privateAdd(this, _nextId, 1);
    __privateAdd(this, _bufferedLine, "");
    __privateAdd(this, _hostHandlers, /* @__PURE__ */ new Map());
    __privateSet(this, _proc, node_child_process.spawn("npx", ["tsx", agentEntry], {
      cwd: path.join(agentEntry, "..", ".."),
      stdio: ["pipe", "pipe", "pipe"],
      shell: true
    }));
    __privateSet(this, _pid, __privateGet(this, _proc).pid ?? null);
    (_a = __privateGet(this, _proc).stdout) == null ? void 0 : _a.on("data", (chunk) => {
      __privateMethod(this, _AgentBridge_instances, handleStdout_fn).call(this, chunk.toString());
    });
    (_b = __privateGet(this, _proc).stderr) == null ? void 0 : _b.on("data", (chunk) => {
      process.stderr.write(`[agent-core] ${chunk}`);
    });
    __privateGet(this, _proc).on("close", (code) => {
      process.stderr.write(`[agent-core] exited with code ${code}
`);
      __privateSet(this, _proc, null);
      __privateSet(this, _pid, null);
    });
    __privateGet(this, _proc).on("error", (err) => {
      process.stderr.write(`[agent-core] spawn error: ${err.message}
`);
    });
  }
  /** 发送 JSON-RPC 请求到 agent-core，返回 Promise */
  request(method, params) {
    return new Promise((resolve, reject) => {
      var _a, _b;
      const id = __privateWrapper(this, _nextId)._++;
      const req = JSON.stringify({
        jsonrpc: "2.0",
        method,
        params,
        id
      });
      (_b = (_a = __privateGet(this, _proc)) == null ? void 0 : _a.stdin) == null ? void 0 : _b.write(req + "\n");
      __privateGet(this, _pending).set(id, { resolve, reject });
      const timeoutMs = method === "agent/chat" ? 18e5 : 3e5;
      setTimeout(() => {
        if (__privateGet(this, _pending).has(id)) {
          __privateGet(this, _pending).delete(id);
          reject(new Error(`Request timeout: ${method}`));
        }
      }, timeoutMs);
    });
  }
  /** 注册 agent-core → 主进程的请求处理器 */
  onHostRequest(method, handler) {
    __privateGet(this, _hostHandlers).set(method, handler);
  }
  /** 停止 agent-core */
  stop() {
    const pid = __privateGet(this, _pid);
    if (!pid) return;
    try {
      if (os.platform() === "win32") {
        node_child_process.execSync(`taskkill /PID ${pid} /T /F`, { stdio: "ignore" });
      } else {
        process.kill(-pid, "SIGTERM");
      }
    } catch {
    }
    __privateSet(this, _proc, null);
    __privateSet(this, _pid, null);
  }
}
_proc = new WeakMap();
_pid = new WeakMap();
_pending = new WeakMap();
_nextId = new WeakMap();
_bufferedLine = new WeakMap();
_hostHandlers = new WeakMap();
_AgentBridge_instances = new WeakSet();
// --- private ---
handleStdout_fn = function(data) {
  __privateSet(this, _bufferedLine, __privateGet(this, _bufferedLine) + data);
  const lines = __privateGet(this, _bufferedLine).split("\n");
  __privateSet(this, _bufferedLine, lines.pop() ?? "");
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      if ("id" in msg && msg.id !== null && "method" in msg && !("result" in msg) && !("error" in msg)) {
        __privateMethod(this, _AgentBridge_instances, handleAgentRequest_fn).call(this, msg);
        continue;
      }
      if ("id" in msg && msg.id !== null && "result" in msg) {
        const pending = __privateGet(this, _pending).get(msg.id);
        if (pending) {
          __privateGet(this, _pending).delete(msg.id);
          pending.resolve(msg.result);
        }
        continue;
      }
      if ("id" in msg && msg.id !== null && "error" in msg) {
        const pending = __privateGet(this, _pending).get(msg.id);
        if (pending) {
          __privateGet(this, _pending).delete(msg.id);
          pending.reject(new Error(msg.error.message));
        }
        continue;
      }
      if ("method" in msg) {
        this.emit("notification", msg.method, msg.params);
      }
    } catch {
    }
  }
};
handleAgentRequest_fn = async function(req) {
  var _a, _b, _c, _d, _e, _f;
  const handler = __privateGet(this, _hostHandlers).get(req.method);
  if (!handler) {
    (_b = (_a = __privateGet(this, _proc)) == null ? void 0 : _a.stdin) == null ? void 0 : _b.write(JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32601, message: `Host method not found: ${req.method}` },
      id: req.id
    }) + "\n");
    return;
  }
  try {
    const result = await handler(req.params);
    (_d = (_c = __privateGet(this, _proc)) == null ? void 0 : _c.stdin) == null ? void 0 : _d.write(JSON.stringify({
      jsonrpc: "2.0",
      result,
      id: req.id
    }) + "\n");
  } catch (err) {
    (_f = (_e = __privateGet(this, _proc)) == null ? void 0 : _e.stdin) == null ? void 0 : _f.write(JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32603, message: err.message ?? String(err) },
      id: req.id
    }) + "\n");
  }
};
let mainWindow = null;
let agentBridge = null;
let browserView = null;
const terminals = /* @__PURE__ */ new Map();
async function spawnPtyForWindow(winId, cwd) {
  var _a;
  if (terminals.has(winId)) {
    const existing = terminals.get(winId);
    (_a = existing.kill) == null ? void 0 : _a.call(existing);
    terminals.delete(winId);
  }
  try {
    const pty = await import("node-pty");
    const shell = process.platform === "win32" ? "powershell.exe" : process.env.SHELL || "bash";
    const ptyProcess = pty.spawn(shell, [], {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd: cwd || process.cwd(),
      env: process.env
    });
    ptyProcess.onData((data) => {
      mainWindow == null ? void 0 : mainWindow.webContents.send("terminal:data", { winId, data });
    });
    ptyProcess.onExit(() => {
      terminals.delete(winId);
      mainWindow == null ? void 0 : mainWindow.webContents.send("terminal:exit", { winId });
    });
    terminals.set(winId, ptyProcess);
    return true;
  } catch (e) {
    console.error("[main] Failed to spawn PTY:", e);
    return false;
  }
}
function scanDir(dirPath) {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    return entries.filter((e) => !e.name.startsWith(".") && e.name !== "node_modules").map((e) => ({
      name: e.name,
      path: path.join(dirPath, e.name).replace(/\\/g, "/"),
      isDir: e.isDirectory(),
      children: e.isDirectory() ? scanDir(path.join(dirPath, e.name)) : void 0
    }));
  } catch {
    return [];
  }
}
function registerHostHandlers(bridge) {
  bridge.onHostRequest("file/read", async (params) => {
    try {
      const content = fs.readFileSync(params.path, "utf-8");
      return { content };
    } catch (err) {
      throw new Error(`Cannot read ${params.path}: ${err.message}`);
    }
  });
  bridge.onHostRequest("file/write", async (params) => {
    try {
      const dir = path.dirname(params.path);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(params.path, params.content, "utf-8");
      process.stderr.write(`[main] Wrote ${params.content.length} bytes to ${params.path}
`);
      return { success: true, path: params.path, bytes: params.content.length };
    } catch (err) {
      const code = err.code;
      const isPerm = code === "EACCES" || code === "EPERM";
      let message = err.message;
      if (isPerm) {
        const os2 = await import("node:os");
        message = `${message}
The directory may be read-only (e.g. Docker read-only mount). Writable temp: ${os2.tmpdir()}`;
      }
      process.stderr.write(`[main] Write FAILED ${params.path}: ${message}
`);
      return { success: false, error: message, code };
    }
  });
  bridge.onHostRequest("file/exists", async (params) => {
    try {
      const exists = fs.existsSync(params.path);
      if (!exists) return { exists: false };
      const stat = fs.statSync(params.path);
      return { exists: true, isDirectory: stat.isDirectory() };
    } catch (err) {
      return { exists: false, error: err.message };
    }
  });
  bridge.onHostRequest("grep/search", async (params) => {
    const { pattern, searchPath, include, multiline } = params;
    try {
      const output = await runRg(pattern, searchPath, { include, multiline });
      return { output: output.slice(0, 1e4) || "(no matches)" };
    } catch {
      const results = searchFiles(searchPath, new RegExp(pattern, "g" + (multiline ? "s" : "")), include);
      return { output: results.slice(0, 1e4) || "(no matches)" };
    }
  });
  bridge.onHostRequest("glob/search", async (params) => {
    const { pattern, dir } = params;
    const normalized = pattern.startsWith("**/") ? pattern : `**/${pattern}`;
    const regex = globToRegex(normalized);
    const results = [];
    walkFiles(dir, dir, regex, results);
    return { files: results.sort() };
  });
  bridge.onHostRequest("bash/exec", async (params) => {
    const { command, cwd, timeout } = params;
    return new Promise((resolve) => {
      const proc = node_child_process.spawn(command, [], {
        shell: true,
        cwd: cwd || process.cwd(),
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", (d) => stdout += d.toString());
      proc.stderr.on("data", (d) => stderr += d.toString());
      const timer = setTimeout(() => {
        proc.kill();
        resolve({ stdout: stdout.slice(0, 1e4), stderr: `Timed out after ${timeout}ms`, exitCode: -1 });
      }, timeout || 3e4);
      proc.on("close", (code) => {
        clearTimeout(timer);
        resolve({
          stdout: stdout.slice(0, 1e4),
          stderr: stderr.slice(0, 1e4),
          exitCode: code ?? -1
        });
      });
      proc.on("error", (err) => {
        clearTimeout(timer);
        resolve({ stdout: "", stderr: err.message, exitCode: -1 });
      });
    });
  });
  bridge.onHostRequest("browser/navigate", async (params) => {
    const { url } = params;
    if (!url) throw new Error("url is required");
    let target = url.trim();
    if (!target.startsWith("http://") && !target.startsWith("https://")) {
      target = "https://" + target;
    }
    const bv = getOrCreateBrowserView();
    await bv.webContents.loadURL(target);
    await sleep(500);
    const title = bv.webContents.getTitle();
    const currentUrl = bv.webContents.getURL();
    showBrowserView();
    mainWindow == null ? void 0 : mainWindow.webContents.send("browser:state", { navigating: false, url: currentUrl, title, visible: true });
    return { success: true, title, url: currentUrl };
  });
  bridge.onHostRequest("browser/snapshot", async (params) => {
    const bv = getOrCreateBrowserView();
    const format = (params == null ? void 0 : params.format) || "structured";
    try {
      await bv.webContents.executeJavaScript(`
        new Promise(resolve => {
          if (document.readyState === 'complete') resolve();
          else window.addEventListener('load', () => resolve(), { once: true });
        })
      `);
    } catch {
    }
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
    try {
      const parsed = JSON.parse(raw);
      _browserRefCache.clear();
      for (const ref of parsed.refs || []) {
        _browserRefCache.set(ref.id, { x: ref.x, y: ref.y, w: ref.w, h: ref.h });
      }
      const output = parsed.text || "";
      const title = bv.webContents.getTitle();
      const currentUrl = bv.webContents.getURL();
      return { success: true, title, url: currentUrl, text: output || "(empty)", format: "structured" };
    } catch {
      const title = bv.webContents.getTitle();
      const currentUrl = bv.webContents.getURL();
      return { success: true, title, url: currentUrl, text: raw || "(empty)", format: "structured" };
    }
  });
  bridge.onHostRequest("browser/click", async (params) => {
    const { selector, text, ref, coords } = params;
    const bv = getOrCreateBrowserView();
    if (coords && typeof coords.x === "number" && typeof coords.y === "number") {
      const r = await clickAtCoords(bv, coords.x, coords.y);
      return r;
    }
    if (ref !== void 0 && ref !== null) {
      const cached = _browserRefCache.get(Number(ref));
      if (!cached) {
        return { success: false, error: "Ref not found: " + String(ref) + ". Run BrowserSnapshot first." };
      }
      const r = await clickAtCoords(bv, cached.x, cached.y);
      return { success: true, clicked: r.clicked + " [e" + ref + "]" };
    }
    if (text) {
      const escapedText = String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const result2 = await bv.webContents.executeJavaScript(
        '(function() {const search = "' + escapedText + `";const xpath = '//*[normalize-space(text())="' + search + '"] | //*[contains(text(), "' + search + '")]';const results = document.evaluate(xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);var best = null, bestDepth = -1;for (var i = 0; i < results.snapshotLength; i++) {var el = results.snapshotItem(i);if (!el || el.offsetParent === null) continue;var depth = el.querySelectorAll('*').length;if (depth > bestDepth) { best = el; bestDepth = depth; }}if (!best) return { success: false, error: 'No visible element with text: ' + search };best.scrollIntoView({ behavior: 'instant', block: 'center' });best.click();return { success: true, clicked: best.tagName.toLowerCase() + ': "' + (best.textContent || '').trim().slice(0, 80) + '"' };})()`
      );
      return result2;
    }
    if (!selector) throw new Error("One of coords, ref, text, or selector is required");
    const escapedSelector = selector.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const result = await bv.webContents.executeJavaScript(
      '(function() {const el = document.querySelector("' + escapedSelector + `");if (!el) return { success: false, error: 'Element not found: ` + escapedSelector + `' };const tag = el.tagName.toLowerCase();const txt = (el.textContent || '').trim().slice(0, 100);el.scrollIntoView({ behavior: 'instant', block: 'center' });el.click();return { success: true, clicked: tag + (txt ? ': "' + txt + '"' : '') };})()`
    );
    return result;
  });
  bridge.onHostRequest("browser/type", async (params) => {
    const { selector, text, ref, coords } = params;
    if (text === void 0) throw new Error("text is required");
    const bv = getOrCreateBrowserView();
    const escapedText = JSON.stringify(text);
    const resolved = await bv.webContents.executeJavaScript(
      "(function() {var sel = " + JSON.stringify(selector || null) + ";var txt = " + JSON.stringify(text || null) + ";var refId = " + JSON.stringify(ref !== void 0 && ref !== null ? Number(ref) : null) + ";var cx = " + JSON.stringify(coords && typeof coords.x === "number" ? Math.round(coords.x) : null) + ";var cy = " + JSON.stringify(coords && typeof coords.y === "number" ? Math.round(coords.y) : null) + `;if (cx !== null && cy !== null) {  var el = document.elementFromPoint(cx, cy);  if (!el) return { error: 'No element at (' + cx + ',' + cy + ')' };  return { elTag: el.tagName.toLowerCase(), elText: (el.textContent||'').trim().slice(0,80) };}if (refId !== null) {  return { needRef: true, refId: refId };}if (txt !== null) {  var all = document.querySelectorAll('input, textarea, [contenteditable="true"]');  for (var j = 0; j < all.length; j++) {    var e = all[j];    var label = e.getAttribute('aria-label') || e.getAttribute('placeholder') || '';    var nid = e.id || '';    var nm = e.name || '';    var near = ((e.closest('label') || (e.parentElement && e.parentElement.querySelector('label'))) || {}).textContent || '';    near = near.trim();    if (label.indexOf(txt) !== -1 || nid.indexOf(txt) !== -1 || nm.indexOf(txt) !== -1 || near.indexOf(txt) !== -1) {      return { elTag: e.tagName.toLowerCase(), elText: (e.textContent||'').trim().slice(0,80) };    }  }  return { error: 'No input matching text: ' + txt };}if (sel !== null) {  var el = document.querySelector(sel);  if (!el) return { error: 'Element not found: ' + sel };  return { elTag: el.tagName.toLowerCase(), elText: (el.textContent||'').trim().slice(0,80) };}return { error: 'One of coords, ref, text, or selector is required' };})()`
    );
    if (resolved.needRef) {
      const cached = _browserRefCache.get(Number(ref));
      if (!cached) return { success: false, error: "Ref not found: " + String(ref) + ". Run BrowserSnapshot first." };
      return await resolveAndTypeAtCoords(bv, Math.round(cached.x), Math.round(cached.y), text);
    }
    if (resolved.error) return { success: false, error: resolved.error };
    const typeResult = await bv.webContents.executeJavaScript(
      "(function() {var sel = " + JSON.stringify(selector || null) + ";var coords = " + JSON.stringify(coords) + ";var el;if (coords && coords.x !== undefined) {  el = document.elementFromPoint(Math.round(coords.x), Math.round(coords.y));} else if (sel) {  el = document.querySelector(sel);  if (!el) return { success: false, error: 'Element vanished: ' + sel };} else {  return { success: false, error: 'No element to type into' };}var tag = el.tagName.toLowerCase();var isInput = tag === 'input' || tag === 'textarea';var isEditable = el.isContentEditable || el.getAttribute('contenteditable') === 'true';if (!isInput && !isEditable) return { success: false, error: 'Element is not an input: ' + tag };el.scrollIntoView({ behavior: 'instant', block: 'center' });el.focus();var txt = " + escapedText + ";if (isInput) {  el.value = txt;  el.dispatchEvent(new Event('input', { bubbles: true }));  el.dispatchEvent(new Event('change', { bubbles: true }));} else {  el.textContent = txt;  el.dispatchEvent(new InputEvent('input', { bubbles: true }));}return { success: true, typed: tag };})()"
    );
    return typeResult;
  });
  bridge.onHostRequest("browser/scroll", async (params) => {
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
  bridge.onHostRequest("browser/hover", async (params) => {
    const { selector, text, ref, coords } = params;
    const bv = getOrCreateBrowserView();
    if (coords && typeof coords.x === "number" && typeof coords.y === "number") {
      const rx = Math.round(coords.x);
      const ry = Math.round(coords.y);
      return await bv.webContents.executeJavaScript(
        "(function() {const el = document.elementFromPoint(" + rx + "," + ry + ");if (!el) return { success: false, error: 'No element at (" + rx + "," + ry + `)' };el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));const tag = el.tagName.toLowerCase();const txt = (el.textContent || '').trim().slice(0, 80);return { success: true, hovered: tag + (txt ? ': "' + txt + '"' : '') + ' at (` + rx + "," + ry + ")' };})()"
      );
    }
    if (ref !== void 0 && ref !== null) {
      const cached = _browserRefCache.get(Number(ref));
      if (!cached) return { success: false, error: "Ref not found: " + String(ref) + ". Run BrowserSnapshot first." };
      const rx = Math.round(cached.x);
      const ry = Math.round(cached.y);
      return await bv.webContents.executeJavaScript(
        "(function() {const el = document.elementFromPoint(" + rx + "," + ry + ");if (!el) return { success: false, error: 'Element at ref " + ref + ` not found' };el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));const tag = el.tagName.toLowerCase();const txt = (el.textContent || '').trim().slice(0, 80);return { success: true, hovered: tag + (txt ? ': "' + txt + '"' : '') + ' [e` + ref + "]' };})()"
      );
    }
    if (text) {
      const escapedText = String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      return await bv.webContents.executeJavaScript(
        '(function() {const search = "' + escapedText + `";const xpath = '//*[normalize-space(text())="' + search + '"] | //*[contains(text(), "' + search + '")]';const results = document.evaluate(xpath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);var best = null;for (var i = 0; i < results.snapshotLength; i++) {var el = results.snapshotItem(i);if (!el || el.offsetParent === null) continue;if (!best || el.querySelectorAll('*').length > best.querySelectorAll('*').length) best = el;}if (!best) return { success: false, error: 'No visible element with text: ' + search };best.scrollIntoView({ behavior: 'instant', block: 'center' });best.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));best.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));return { success: true, hovered: best.tagName.toLowerCase() + ': "' + (best.textContent || '').trim().slice(0, 80) + '"' };})()`
      );
    }
    if (!selector) throw new Error("One of coords, ref, text, or selector is required");
    const escapedSelector = selector.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return await bv.webContents.executeJavaScript(
      '(function() {const el = document.querySelector("' + escapedSelector + `");if (!el) return { success: false, error: 'Element not found: ` + escapedSelector + `' };el.scrollIntoView({ behavior: 'instant', block: 'center' });el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));const tag = el.tagName.toLowerCase();const txt = (el.textContent || '').trim().slice(0, 80);return { success: true, hovered: tag + (txt ? ': "' + txt + '"' : '') };})()`
    );
  });
  bridge.onHostRequest("browser/upload", async (params) => {
    const { selector, filePath } = params;
    if (!selector) throw new Error("selector is required");
    if (!filePath) throw new Error("filePath is required");
    const bv = getOrCreateBrowserView();
    const absPath = path.isAbsolute(filePath) ? filePath : path.join(process.cwd(), filePath);
    let fileBuffer;
    try {
      fileBuffer = fs.readFileSync(absPath);
    } catch (err) {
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
  bridge.onHostRequest("browser/screenshot", async (_params) => {
    const bv = getOrCreateBrowserView();
    try {
      const image = await bv.webContents.capturePage();
      const buf = image.toPNG();
      const base64 = buf.toString("base64");
      const size = Math.round(base64.length * 0.75);
      return { success: true, image: base64, format: "png", size };
    } catch (err) {
      return { success: false, error: "Screenshot failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("browser/hide", async (_params) => {
    hideBrowserView();
    mainWindow == null ? void 0 : mainWindow.webContents.send("browser:state", { visible: false });
    return { success: true };
  });
  bridge.onHostRequest("browser/wait", async (params) => {
    const { selector, timeout } = params;
    if (!selector) throw new Error("selector is required");
    const maxMs = Math.min(timeout || 1e4, 3e4);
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
  bridge.onHostRequest("browser/press-key", async (params) => {
    const { key } = params;
    if (!key) throw new Error("key is required");
    const bv = getOrCreateBrowserView();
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
  bridge.onHostRequest("browser/click-text", async (params) => {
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
  bridge.onHostRequest("comp/screenshot", async (_params) => {
    try {
      const { screen } = await import("electron");
      const { default: screenshot } = await import("screenshot-desktop");
      const displays = screen.getAllDisplays();
      const primary = displays[0] || { size: { width: 1920, height: 1080 } };
      const imgBuf = await screenshot({ format: "png" });
      const base64 = imgBuf.toString("base64");
      const size = Math.round(base64.length * 0.75);
      return { success: true, image: base64, format: "png", size, screen: { width: primary.size.width, height: primary.size.height } };
    } catch (err) {
      return { success: false, error: "Screenshot failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/mouseMove", async (params) => {
    const { x, y } = params;
    process.stderr.write(`[comp] mouseMove called: (${x}, ${y})
`);
    if (typeof x !== "number" || typeof y !== "number") {
      process.stderr.write(`[comp] mouseMove FAILED: invalid params
`);
      return { success: false, error: "x and y (numbers) are required" };
    }
    try {
      await nutJs.mouse.setPosition({ x: Math.round(x), y: Math.round(y) });
      process.stderr.write(`[comp] mouseMove OK: (${Math.round(x)}, ${Math.round(y)})
`);
      return { success: true, position: { x: Math.round(x), y: Math.round(y) } };
    } catch (err) {
      process.stderr.write(`[comp] mouseMove ERROR: ${err.message || String(err)}
`);
      return { success: false, error: "Mouse move failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/mouseClick", async (params) => {
    const { x, y, button } = params;
    try {
      if (typeof x === "number" && typeof y === "number") {
        await nutJs.mouse.setPosition({ x: Math.round(x), y: Math.round(y) });
        await new Promise((r) => setTimeout(r, 50));
      }
      const btn = button || "left";
      if (btn === "right") await nutJs.mouse.rightClick();
      else if (btn === "middle") await nutJs.mouse.click(1);
      else await nutJs.mouse.leftClick();
      return { success: true, clicked: btn };
    } catch (err) {
      return { success: false, error: "Mouse click failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/mouseDoubleClick", async (params) => {
    const { x, y } = params;
    try {
      if (typeof x === "number" && typeof y === "number") {
        await nutJs.mouse.setPosition({ x: Math.round(x), y: Math.round(y) });
        await new Promise((r) => setTimeout(r, 50));
      }
      await nutJs.mouse.doubleClick(0);
      return { success: true, doubleClicked: "left" };
    } catch (err) {
      return { success: false, error: "Double click failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/mouseDrag", async (params) => {
    const { from, to } = params;
    if (!from || !to || typeof from.x !== "number" || typeof from.y !== "number" || typeof to.x !== "number" || typeof to.y !== "number") {
      return { success: false, error: "from and to with {x,y} are required" };
    }
    try {
      const { Point } = await import("@nut-tree/nut-js");
      await nutJs.mouse.drag([
        new Point(Math.round(from.x), Math.round(from.y)),
        new Point(Math.round(to.x), Math.round(to.y))
      ]);
      return { success: true, dragged: { from, to } };
    } catch (err) {
      return { success: false, error: "Drag failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/mouseScroll", async (params) => {
    const { direction, amount } = params;
    const amt = amount || 3;
    try {
      if (direction === "up") {
        await nutJs.mouse.scrollUp(amt);
      } else {
        await nutJs.mouse.scrollDown(amt);
      }
      return { success: true, scrolled: direction || "down", amount: amt };
    } catch (err) {
      return { success: false, error: "Scroll failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/keyboardType", async (params) => {
    const { text } = params;
    if (typeof text !== "string") {
      return { success: false, error: "text (string) is required" };
    }
    try {
      await nutJs.keyboard.type(text);
      return { success: true, typed: text.slice(0, 200) };
    } catch (err) {
      return { success: false, error: "Keyboard type failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/keyboardPress", async (params) => {
    const { keys } = params;
    if (!keys || !Array.isArray(keys) || keys.length === 0) {
      return { success: false, error: "keys (string array) is required, e.g. ['ctrl','c']" };
    }
    try {
      const { Key } = await import("@nut-tree/nut-js");
      const keyMap = {
        "ctrl": Key.LeftControl,
        "control": Key.LeftControl,
        "alt": Key.LeftAlt,
        "shift": Key.LeftShift,
        "meta": Key.LeftSuper,
        "cmd": Key.LeftSuper,
        "win": Key.LeftSuper,
        "enter": Key.Enter,
        "return": Key.Enter,
        "tab": Key.Tab,
        "escape": Key.Escape,
        "esc": Key.Escape,
        "backspace": Key.Backspace,
        "delete": Key.Delete,
        "space": Key.Space,
        "up": Key.Up,
        "down": Key.Down,
        "left": Key.Left,
        "right": Key.Right,
        "home": Key.Home,
        "end": Key.End,
        "pageup": Key.PageUp,
        "pagedown": Key.PageDown
      };
      for (const k of keys) {
        const key = keyMap[k.toLowerCase()] || k;
        await nutJs.keyboard.pressKey(key);
      }
      await new Promise((r) => setTimeout(r, 30));
      for (const k of [...keys].reverse()) {
        const key = keyMap[k.toLowerCase()] || k;
        await nutJs.keyboard.releaseKey(key);
      }
      return { success: true, pressed: keys.join("+") };
    } catch (err) {
      return { success: false, error: "Keyboard press failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/wait", async (params) => {
    const { ms } = params;
    const delay = Math.min(Math.max(ms || 1e3, 100), 3e4);
    await new Promise((r) => setTimeout(r, delay));
    return { success: true, waited: delay };
  });
  bridge.onHostRequest("comp/getScreenSize", async (_params) => {
    try {
      const { screen: electronScreen } = await import("electron");
      const primary = electronScreen.getPrimaryDisplay();
      return {
        success: true,
        width: primary.size.width,
        height: primary.size.height,
        scaleFactor: primary.scaleFactor
      };
    } catch (err) {
      return { success: false, error: "Get screen size failed: " + (err.message || String(err)) };
    }
  });
}
function runRg(pattern, searchPath, opts) {
  return new Promise((resolve, reject) => {
    const args = ["--line-number", "--no-heading", "--color=never"];
    if (opts.include) args.push("--glob", opts.include);
    if (opts.multiline) args.push("--multiline", "--multiline-dotall");
    args.push(pattern, searchPath);
    const proc = node_child_process.spawn("rg", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    proc.stdout.on("data", (d) => stdout += d.toString());
    proc.on("close", (code) => {
      if (code === 0 || code === 1) resolve(stdout);
      else reject(new Error(`rg exited with ${code}`));
    });
    proc.on("error", reject);
  });
}
function searchFiles(dir, regex, include) {
  const results = [];
  try {
    const stat = fs.statSync(dir);
    if (stat.isFile()) {
      if (include && !matchGlob(path.basename(dir), include)) return "";
      try {
        const content = fs.readFileSync(dir, "utf-8");
        let match;
        regex.lastIndex = 0;
        while ((match = regex.exec(content)) !== null) {
          const lines = content.slice(0, match.index).split("\n");
          results.push(`${dir}:${lines.length}: ${match[0].slice(0, 200)}`);
        }
      } catch {
      }
      return results.join("\n");
    }
  } catch {
    return "";
  }
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return "";
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = searchFiles(fullPath, regex, include);
      if (sub) results.push(sub);
    } else if (entry.isFile()) {
      if (include && !matchGlob(entry.name, include)) continue;
      try {
        const content = fs.readFileSync(fullPath, "utf-8");
        let match;
        regex.lastIndex = 0;
        while ((match = regex.exec(content)) !== null) {
          const lines = content.slice(0, match.index).split("\n");
          results.push(`${fullPath}:${lines.length}: ${match[0].slice(0, 200)}`);
        }
      } catch {
      }
    }
  }
  return results.join("\n");
}
function globToRegex(pattern) {
  let regex = "^";
  let i = 0;
  while (i < pattern.length) {
    if (pattern.slice(i, i + 3) === "**/") {
      regex += "(.*/)?";
      i += 3;
    } else if (pattern[i] === "*") {
      regex += "[^/]*";
      i++;
    } else if (pattern[i] === "?") {
      regex += "[^/]";
      i++;
    } else if (pattern[i] === ".") {
      regex += "\\.";
      i++;
    } else if (pattern[i] === "/") {
      regex += "\\/";
      i++;
    } else {
      regex += pattern[i];
      i++;
    }
  }
  regex += "$";
  return new RegExp(regex);
}
function walkFiles(base, current, regex, results) {
  let entries;
  try {
    entries = fs.readdirSync(current, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const fullPath = path.join(current, entry.name);
    const relative = path.relative(base, fullPath).replace(/\\/g, "/");
    if (entry.isDirectory()) {
      walkFiles(base, fullPath, regex, results);
    } else if (entry.isFile()) {
      if (regex.test(relative)) results.push(relative);
    }
  }
}
function matchGlob(filename, pattern) {
  const regex = new RegExp("^" + pattern.replace(/\./g, "\\.").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
  return regex.test(filename);
}
function getMimeType(filename) {
  const ext = path.extname(filename).toLowerCase();
  const map = {
    ".txt": "text/plain",
    ".html": "text/html",
    ".css": "text/css",
    ".js": "application/javascript",
    ".json": "application/json",
    ".xml": "application/xml",
    ".csv": "text/csv",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".pdf": "application/pdf",
    ".zip": "application/zip",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".wav": "audio/wav"
  };
  return map[ext] || "application/octet-stream";
}
let _browserResizeHandler = null;
let _browserPollTimer = null;
let _browserRefCache = /* @__PURE__ */ new Map();
async function clickAtCoords(bv, x, y) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  return bv.webContents.executeJavaScript(
    "(function() {const el = document.elementFromPoint(" + rx + "," + ry + ");if (!el) return { success: false, error: 'No element at (" + rx + "," + ry + ")' };el.dispatchEvent(new MouseEvent('click', { clientX: " + rx + ", clientY: " + ry + `, bubbles: true, cancelable: true, view: window }));const tag = el.tagName.toLowerCase();const text = (el.textContent || '').trim().slice(0, 80);return { success: true, clicked: tag + (text ? ': "' + text + '"' : '') + ' at (` + rx + "," + ry + ")' };})()"
  );
}
async function resolveAndTypeAtCoords(bv, x, y, text) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  const escapedText = JSON.stringify(text);
  return bv.webContents.executeJavaScript(
    "(function() {const el = document.elementFromPoint(" + rx + "," + ry + ");if (!el) return { success: false, error: 'No element at (" + rx + "," + ry + ")' };const tag = el.tagName.toLowerCase();const isInput = tag === 'input' || tag === 'textarea';const isEditable = el.isContentEditable || el.getAttribute('contenteditable') === 'true';if (!isInput && !isEditable) return { success: false, error: 'Element is not an input: ' + tag };el.scrollIntoView({ behavior: 'instant', block: 'center' });el.focus();const txt = " + escapedText + ";if (isInput) { el.value = txt; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }else { el.textContent = txt; el.dispatchEvent(new InputEvent('input', { bubbles: true })); }return { success: true, typed: tag };})()"
  );
}
function getOrCreateBrowserView() {
  if (!browserView) {
    browserView = new electron.BrowserView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    });
    mainWindow == null ? void 0 : mainWindow.setBrowserView(browserView);
    browserView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  }
  return browserView;
}
function showBrowserView() {
  if (!browserView || !mainWindow) return;
  mainWindow.webContents.executeJavaScript(`
    (() => {
      const el = document.querySelector('.center-col');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    })()
  `).then((bounds) => {
    if (bounds && browserView) {
      browserView.setBounds({ x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h });
    }
  });
  if (!_browserResizeHandler) {
    _browserResizeHandler = () => updateBrowserViewBounds();
    mainWindow.on("resize", _browserResizeHandler);
  }
  if (!_browserPollTimer) {
    _browserPollTimer = setInterval(() => updateBrowserViewBounds(), 300);
  }
}
function updateBrowserViewBounds() {
  if (!browserView || !mainWindow) return;
  mainWindow.webContents.executeJavaScript(`
    (() => {
      const el = document.querySelector('.center-col');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    })()
  `).then((bounds) => {
    if (bounds && browserView) {
      browserView.setBounds({ x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h });
    }
  });
}
function hideBrowserView() {
  if (_browserPollTimer) {
    clearInterval(_browserPollTimer);
    _browserPollTimer = null;
  }
  if (browserView) {
    browserView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  }
}
function destroyBrowserView() {
  var _a, _b;
  if (_browserPollTimer) {
    clearInterval(_browserPollTimer);
    _browserPollTimer = null;
  }
  if (_browserResizeHandler && mainWindow) {
    mainWindow.off("resize", _browserResizeHandler);
    _browserResizeHandler = null;
  }
  if (browserView) {
    mainWindow == null ? void 0 : mainWindow.removeBrowserView(browserView);
    try {
      (_b = (_a = browserView.webContents).destroy) == null ? void 0 : _b.call(_a);
    } catch {
    }
    browserView = null;
  }
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function createWindow() {
  electron.session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    delete headers["x-frame-options"];
    delete headers["X-Frame-Options"];
    if (headers["content-security-policy"]) {
      const cspHeaders = Array.isArray(headers["content-security-policy"]) ? headers["content-security-policy"] : [headers["content-security-policy"]];
      headers["content-security-policy"] = cspHeaders.map(
        (h) => h.replace(/frame-ancestors\s+[^;]+;?/gi, "").replace(/;;/g, ";")
      );
    }
    callback({ responseHeaders: headers });
  });
  mainWindow = new electron.BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    title: "CodeDash",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url && url !== "about:blank") {
      mainWindow == null ? void 0 : mainWindow.webContents.send("browser:open-tab", url);
    }
    return { action: "deny" };
  });
  const agentPath = path.join(__dirname, "..", "..", "agent-core", "src", "index.ts");
  agentBridge = new AgentBridge(agentPath);
  registerHostHandlers(agentBridge);
  agentBridge.on("notification", (method, params) => {
    mainWindow == null ? void 0 : mainWindow.webContents.send("agent:notification", { method, params });
  });
  electron.ipcMain.handle("agent:request", async (_event, method, params) => {
    if (!agentBridge) throw new Error("Agent not started");
    return agentBridge.request(method, params);
  });
  electron.ipcMain.handle("dialog:openFolder", async () => {
    const result = await electron.dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory"]
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });
  electron.ipcMain.handle("dir:scan", async (_event, dirPath) => {
    return scanDir(dirPath);
  });
  electron.ipcMain.handle("project:readConfig", async (_event, dirPath) => {
    try {
      const configPath = path.join(dirPath, ".udash", "project.json");
      if (!fs.existsSync(configPath)) return null;
      const raw = fs.readFileSync(configPath, "utf-8");
      return JSON.parse(raw);
    } catch {
      return null;
    }
  });
  electron.ipcMain.handle("project:writeConfig", async (_event, dirPath, config) => {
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
  electron.ipcMain.handle("dir:isEmpty", async (_event, dirPath) => {
    try {
      if (!fs.existsSync(dirPath)) return true;
      const entries = fs.readdirSync(dirPath);
      const visible = entries.filter((e) => !e.startsWith(".") && e !== "node_modules");
      return visible.length === 0;
    } catch {
      return false;
    }
  });
  electron.ipcMain.handle("file:read", async (_event, filePath) => {
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      return { content };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });
  electron.ipcMain.handle("file:write", async (_event, filePath, content) => {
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
  electron.ipcMain.handle("file:create", async (_event, filePath) => {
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
  electron.ipcMain.handle("dir:create", async (_event, dirPath) => {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  electron.ipcMain.handle("file:delete", async (_event, targetPath) => {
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
  electron.ipcMain.handle("file:rename", async (_event, oldPath, newPath) => {
    try {
      fs.renameSync(oldPath, newPath);
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  electron.ipcMain.handle("shell:openExplorer", async (_event, targetPath) => {
    try {
      const { shell } = await import("electron");
      const stat = fs.statSync(targetPath);
      shell.showItemInFolder(stat.isDirectory() ? targetPath : targetPath);
      return { success: true };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  electron.ipcMain.handle("terminal:create", async (_event, winId, cwd) => {
    return spawnPtyForWindow(winId, cwd);
  });
  electron.ipcMain.on("terminal:write", (_event, winId, data) => {
    const pty = terminals.get(winId);
    if (pty) pty.write(data);
  });
  electron.ipcMain.on("terminal:resize", (_event, winId, cols, rows) => {
    const pty = terminals.get(winId);
    if (pty) pty.resize(cols, rows);
  });
  electron.ipcMain.on("terminal:kill", (_event, winId) => {
    const pty = terminals.get(winId);
    if (pty) {
      pty.kill();
      terminals.delete(winId);
    }
  });
  electron.ipcMain.handle("shell:openTerminal", async (_event, cwd) => {
    try {
      const os2 = await import("node:os");
      const platform = os2.platform();
      let cmd;
      let args;
      if (platform === "win32") {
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
      const { spawn: spawn2 } = await import("node:child_process");
      const proc = spawn2(cmd, args, {
        shell: true,
        detached: true,
        stdio: "ignore",
        cwd
      });
      proc.unref();
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
  electron.ipcMain.on("window:minimize", () => mainWindow == null ? void 0 : mainWindow.minimize());
  electron.ipcMain.on("window:maximize", () => {
    if (mainWindow == null ? void 0 : mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow == null ? void 0 : mainWindow.maximize();
    }
  });
  electron.ipcMain.on("window:close", () => mainWindow == null ? void 0 : mainWindow.close());
  electron.ipcMain.handle("window:isMaximized", () => (mainWindow == null ? void 0 : mainWindow.isMaximized()) ?? false);
  electron.ipcMain.handle("browser:hide", async () => {
    hideBrowserView();
    mainWindow == null ? void 0 : mainWindow.webContents.send("browser:state", { visible: false });
    return { success: true };
  });
  electron.ipcMain.handle("notification:show", async (_event, title, body) => {
    try {
      const n = new electron.Notification({ title, body, silent: true });
      n.show();
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message || String(e) };
    }
  });
  const STT_CONFIG_PATH = path.join(electron.app.getPath("userData"), "stt-config.json");
  function readSttConfig() {
    try {
      if (fs.existsSync(STT_CONFIG_PATH)) {
        return JSON.parse(fs.readFileSync(STT_CONFIG_PATH, "utf-8"));
      }
    } catch {
    }
    return {};
  }
  let sttStreamWorker = null;
  function resolveVoskModelPath() {
    const cfg = readSttConfig();
    const candidates = [
      cfg.modelPath,
      process.env.VOSK_MODEL_PATH,
      path.join(process.cwd(), "vosk-model-cn-0.22"),
      path.join(electron.app.getPath("userData"), "vosk-model-cn-0.22")
    ];
    for (const p of candidates) {
      if (p && fs.existsSync(p) && fs.existsSync(path.join(p, "am"))) {
        return p;
      }
    }
    return null;
  }
  electron.ipcMain.handle("stt:checkModel", async () => {
    const modelPath = resolveVoskModelPath();
    return { available: !!modelPath, modelPath };
  });
  electron.ipcMain.handle("stt:setModelPath", async (_event, p) => {
    try {
      const dir = p.trim();
      if (dir && !fs.existsSync(dir)) {
        return { success: false, error: "目录不存在" };
      }
      if (dir && !fs.existsSync(path.join(dir, "am"))) {
        return { success: false, error: "该目录不包含 Vosk 模型（缺少 am 子目录）" };
      }
      fs.writeFileSync(STT_CONFIG_PATH, JSON.stringify({ modelPath: dir || void 0 }, null, 2));
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
  electron.ipcMain.handle("stt:openModelFolder", async () => {
    const result = await electron.dialog.showOpenDialog(mainWindow, {
      title: "选择 Vosk 模型目录",
      properties: ["openDirectory"]
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });
  electron.ipcMain.handle("stt:recognize", async (_event, pcmBase64) => {
    const modelPath = resolveVoskModelPath();
    if (!modelPath) {
      return { success: false, error: "Vosk 中文模型未找到。请下载 vosk-model-cn-0.22 并放到项目根目录。" };
    }
    const workerPath = electron.app.isPackaged ? path.join(__dirname, "stt-worker.js") : path.join(__dirname, "..", "electron", "stt-worker.js");
    const tmpFile = path.join(os.tmpdir(), `udash-stt-${Date.now()}.pcm`);
    try {
      fs.writeFileSync(tmpFile, Buffer.from(pcmBase64, "base64"));
      const result = await new Promise((resolve) => {
        const child = node_child_process.spawn("node", [workerPath, modelPath, tmpFile], {
          env: {
            ...process.env,
            NODE_PATH: path.join(__dirname, "..", "node_modules")
          },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 3e4
          // 30s 超时
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => stdout += d.toString());
        child.stderr.on("data", (d) => stderr += d.toString());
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
    } catch (e) {
      return { success: false, error: e.message || String(e) };
    } finally {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
      }
    }
  });
  electron.ipcMain.handle("stt:startStreaming", async () => {
    if (sttStreamWorker) {
      return { success: false, error: "已有流式会话在运行" };
    }
    const modelPath = resolveVoskModelPath();
    if (!modelPath) {
      return { success: false, error: "Vosk 中文模型未找到" };
    }
    const workerPath = electron.app.isPackaged ? path.join(__dirname, "stt-worker.js") : path.join(__dirname, "..", "electron", "stt-worker.js");
    try {
      sttStreamWorker = node_child_process.spawn("node", [workerPath, modelPath], {
        env: {
          ...process.env,
          NODE_PATH: path.join(__dirname, "..", "node_modules")
        },
        stdio: ["pipe", "pipe", "pipe"]
      });
      let lineBuf = "";
      sttStreamWorker.stdout.on("data", (d) => {
        lineBuf += d.toString();
        const lines = lineBuf.split("\n");
        lineBuf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            mainWindow == null ? void 0 : mainWindow.webContents.send("stt:result", parsed);
          } catch {
          }
        }
      });
      sttStreamWorker.stderr.on("data", (_d) => {
      });
      sttStreamWorker.on("close", () => {
        sttStreamWorker = null;
        mainWindow == null ? void 0 : mainWindow.webContents.send("stt:result", { type: "closed" });
      });
      sttStreamWorker.on("error", (err) => {
        sttStreamWorker = null;
        mainWindow == null ? void 0 : mainWindow.webContents.send("stt:result", { type: "error", error: err.message });
      });
      return { success: true };
    } catch (e) {
      sttStreamWorker = null;
      return { success: false, error: e.message || String(e) };
    }
  });
  electron.ipcMain.handle("stt:sendAudio", async (_event, pcmBase64) => {
    if (!sttStreamWorker || !sttStreamWorker.stdin) {
      return { success: false, error: "流式会话未启动" };
    }
    try {
      const buf = Buffer.from(pcmBase64, "base64");
      const header = Buffer.alloc(4);
      header.writeUInt32BE(buf.length, 0);
      sttStreamWorker.stdin.write(Buffer.concat([header, buf]));
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message || String(e) };
    }
  });
  electron.ipcMain.handle("stt:stopStreaming", async () => {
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
      }, 3e3);
    } catch {
    }
    return { success: true };
  });
  mainWindow.on("maximize", () => mainWindow == null ? void 0 : mainWindow.webContents.send("window:state-change", true));
  mainWindow.on("unmaximize", () => mainWindow == null ? void 0 : mainWindow.webContents.send("window:state-change", false));
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}
electron.app.whenReady().then(createWindow);
electron.app.on("window-all-closed", () => {
  agentBridge == null ? void 0 : agentBridge.stop();
  destroyBrowserView();
  for (const [, pty] of terminals) {
    try {
      pty.kill();
    } catch {
    }
  }
  terminals.clear();
  if (process.platform !== "darwin") electron.app.quit();
});
electron.app.on("will-quit", () => {
  agentBridge == null ? void 0 : agentBridge.stop();
  destroyBrowserView();
  for (const [, pty] of terminals) {
    try {
      pty.kill();
    } catch {
    }
  }
  terminals.clear();
});
electron.app.on("activate", () => {
  if (electron.BrowserWindow.getAllWindows().length === 0) createWindow();
});
