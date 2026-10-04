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
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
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
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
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
const fsp = require("node:fs/promises");
const os = require("node:os");
const node_events = require("node:events");
const require$$0$1 = require("fs");
const require$$1 = require("tty");
const require$$1$1 = require("util");
const require$$0 = require("os");
const child_process = require("child_process");
const nutJs = require("@nut-tree/nut-js");
const Database = require("better-sqlite3");
class AgentBridge extends node_events.EventEmitter {
  constructor(agentEntry) {
    var _a2, _b;
    super();
    __privateAdd(this, _AgentBridge_instances);
    __privateAdd(this, _proc, null);
    __privateAdd(this, _pid, null);
    __privateAdd(this, _pending, /* @__PURE__ */ new Map());
    __privateAdd(this, _nextId, 1);
    __privateAdd(this, _bufferedLine, "");
    __privateAdd(this, _hostHandlers, /* @__PURE__ */ new Map());
    const isPackaged = !agentEntry.includes("src") && agentEntry.endsWith(".js");
    if (isPackaged) {
      __privateSet(this, _proc, node_child_process.spawn("node", [agentEntry], {
        cwd: path.dirname(agentEntry),
        stdio: ["pipe", "pipe", "pipe"],
        shell: true
      }));
    } else {
      __privateSet(this, _proc, node_child_process.spawn("npx", ["tsx", agentEntry], {
        cwd: path.join(agentEntry, "..", ".."),
        stdio: ["pipe", "pipe", "pipe"],
        shell: true
      }));
    }
    __privateSet(this, _pid, __privateGet(this, _proc).pid ?? null);
    (_a2 = __privateGet(this, _proc).stdout) == null ? void 0 : _a2.on("data", (chunk) => {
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
      var _a2, _b;
      const id = __privateWrapper(this, _nextId)._++;
      const req = JSON.stringify({
        jsonrpc: "2.0",
        method,
        params,
        id
      });
      (_b = (_a2 = __privateGet(this, _proc)) == null ? void 0 : _a2.stdin) == null ? void 0 : _b.write(req + "\n");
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
  var _a2, _b, _c, _d, _e, _f;
  const handler = __privateGet(this, _hostHandlers).get(req.method);
  if (!handler) {
    (_b = (_a2 = __privateGet(this, _proc)) == null ? void 0 : _a2.stdin) == null ? void 0 : _b.write(JSON.stringify({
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
var commonjsGlobal = typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : typeof global !== "undefined" ? global : typeof self !== "undefined" ? self : {};
function getDefaultExportFromCjs(x2) {
  return x2 && x2.__esModule && Object.prototype.hasOwnProperty.call(x2, "default") ? x2["default"] : x2;
}
var dist$1 = {};
var src$1 = {};
var src = { exports: {} };
var browser = { exports: {} };
var ms;
var hasRequiredMs;
function requireMs() {
  if (hasRequiredMs) return ms;
  hasRequiredMs = 1;
  var s = 1e3;
  var m = s * 60;
  var h2 = m * 60;
  var d = h2 * 24;
  var w = d * 7;
  var y2 = d * 365.25;
  ms = function(val, options) {
    options = options || {};
    var type = typeof val;
    if (type === "string" && val.length > 0) {
      return parse(val);
    } else if (type === "number" && isFinite(val)) {
      return options.long ? fmtLong(val) : fmtShort(val);
    }
    throw new Error(
      "val is not a non-empty string or a valid number. val=" + JSON.stringify(val)
    );
  };
  function parse(str2) {
    str2 = String(str2);
    if (str2.length > 100) {
      return;
    }
    var match = /^(-?(?:\d+)?\.?\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i.exec(
      str2
    );
    if (!match) {
      return;
    }
    var n = parseFloat(match[1]);
    var type = (match[2] || "ms").toLowerCase();
    switch (type) {
      case "years":
      case "year":
      case "yrs":
      case "yr":
      case "y":
        return n * y2;
      case "weeks":
      case "week":
      case "w":
        return n * w;
      case "days":
      case "day":
      case "d":
        return n * d;
      case "hours":
      case "hour":
      case "hrs":
      case "hr":
      case "h":
        return n * h2;
      case "minutes":
      case "minute":
      case "mins":
      case "min":
      case "m":
        return n * m;
      case "seconds":
      case "second":
      case "secs":
      case "sec":
      case "s":
        return n * s;
      case "milliseconds":
      case "millisecond":
      case "msecs":
      case "msec":
      case "ms":
        return n;
      default:
        return void 0;
    }
  }
  function fmtShort(ms2) {
    var msAbs = Math.abs(ms2);
    if (msAbs >= d) {
      return Math.round(ms2 / d) + "d";
    }
    if (msAbs >= h2) {
      return Math.round(ms2 / h2) + "h";
    }
    if (msAbs >= m) {
      return Math.round(ms2 / m) + "m";
    }
    if (msAbs >= s) {
      return Math.round(ms2 / s) + "s";
    }
    return ms2 + "ms";
  }
  function fmtLong(ms2) {
    var msAbs = Math.abs(ms2);
    if (msAbs >= d) {
      return plural(ms2, msAbs, d, "day");
    }
    if (msAbs >= h2) {
      return plural(ms2, msAbs, h2, "hour");
    }
    if (msAbs >= m) {
      return plural(ms2, msAbs, m, "minute");
    }
    if (msAbs >= s) {
      return plural(ms2, msAbs, s, "second");
    }
    return ms2 + " ms";
  }
  function plural(ms2, msAbs, n, name) {
    var isPlural = msAbs >= n * 1.5;
    return Math.round(ms2 / n) + " " + name + (isPlural ? "s" : "");
  }
  return ms;
}
var common;
var hasRequiredCommon;
function requireCommon() {
  if (hasRequiredCommon) return common;
  hasRequiredCommon = 1;
  function setup(env) {
    createDebug.debug = createDebug;
    createDebug.default = createDebug;
    createDebug.coerce = coerce;
    createDebug.disable = disable;
    createDebug.enable = enable;
    createDebug.enabled = enabled;
    createDebug.humanize = requireMs();
    createDebug.destroy = destroy;
    Object.keys(env).forEach((key) => {
      createDebug[key] = env[key];
    });
    createDebug.names = [];
    createDebug.skips = [];
    createDebug.formatters = {};
    function selectColor(namespace) {
      let hash = 0;
      for (let i2 = 0; i2 < namespace.length; i2++) {
        hash = (hash << 5) - hash + namespace.charCodeAt(i2);
        hash |= 0;
      }
      return createDebug.colors[Math.abs(hash) % createDebug.colors.length];
    }
    createDebug.selectColor = selectColor;
    function createDebug(namespace) {
      let prevTime;
      let enableOverride = null;
      let namespacesCache;
      let enabledCache;
      function debug2(...args) {
        if (!debug2.enabled) {
          return;
        }
        const self2 = debug2;
        const curr = Number(/* @__PURE__ */ new Date());
        const ms2 = curr - (prevTime || curr);
        self2.diff = ms2;
        self2.prev = prevTime;
        self2.curr = curr;
        prevTime = curr;
        args[0] = createDebug.coerce(args[0]);
        if (typeof args[0] !== "string") {
          args.unshift("%O");
        }
        let index = 0;
        args[0] = args[0].replace(/%([a-zA-Z%])/g, (match, format) => {
          if (match === "%%") {
            return "%";
          }
          index++;
          const formatter = createDebug.formatters[format];
          if (typeof formatter === "function") {
            const val = args[index];
            match = formatter.call(self2, val);
            args.splice(index, 1);
            index--;
          }
          return match;
        });
        createDebug.formatArgs.call(self2, args);
        const logFn = self2.log || createDebug.log;
        logFn.apply(self2, args);
      }
      debug2.namespace = namespace;
      debug2.useColors = createDebug.useColors();
      debug2.color = createDebug.selectColor(namespace);
      debug2.extend = extend;
      debug2.destroy = createDebug.destroy;
      Object.defineProperty(debug2, "enabled", {
        enumerable: true,
        configurable: false,
        get: () => {
          if (enableOverride !== null) {
            return enableOverride;
          }
          if (namespacesCache !== createDebug.namespaces) {
            namespacesCache = createDebug.namespaces;
            enabledCache = createDebug.enabled(namespace);
          }
          return enabledCache;
        },
        set: (v) => {
          enableOverride = v;
        }
      });
      if (typeof createDebug.init === "function") {
        createDebug.init(debug2);
      }
      return debug2;
    }
    function extend(namespace, delimiter) {
      const newDebug = createDebug(this.namespace + (typeof delimiter === "undefined" ? ":" : delimiter) + namespace);
      newDebug.log = this.log;
      return newDebug;
    }
    function enable(namespaces) {
      createDebug.save(namespaces);
      createDebug.namespaces = namespaces;
      createDebug.names = [];
      createDebug.skips = [];
      const split = (typeof namespaces === "string" ? namespaces : "").trim().replace(/\s+/g, ",").split(",").filter(Boolean);
      for (const ns of split) {
        if (ns[0] === "-") {
          createDebug.skips.push(ns.slice(1));
        } else {
          createDebug.names.push(ns);
        }
      }
    }
    function matchesTemplate(search, template) {
      let searchIndex = 0;
      let templateIndex = 0;
      let starIndex = -1;
      let matchIndex = 0;
      while (searchIndex < search.length) {
        if (templateIndex < template.length && (template[templateIndex] === search[searchIndex] || template[templateIndex] === "*")) {
          if (template[templateIndex] === "*") {
            starIndex = templateIndex;
            matchIndex = searchIndex;
            templateIndex++;
          } else {
            searchIndex++;
            templateIndex++;
          }
        } else if (starIndex !== -1) {
          templateIndex = starIndex + 1;
          matchIndex++;
          searchIndex = matchIndex;
        } else {
          return false;
        }
      }
      while (templateIndex < template.length && template[templateIndex] === "*") {
        templateIndex++;
      }
      return templateIndex === template.length;
    }
    function disable() {
      const namespaces = [
        ...createDebug.names,
        ...createDebug.skips.map((namespace) => "-" + namespace)
      ].join(",");
      createDebug.enable("");
      return namespaces;
    }
    function enabled(name) {
      for (const skip of createDebug.skips) {
        if (matchesTemplate(name, skip)) {
          return false;
        }
      }
      for (const ns of createDebug.names) {
        if (matchesTemplate(name, ns)) {
          return true;
        }
      }
      return false;
    }
    function coerce(val) {
      if (val instanceof Error) {
        return val.stack || val.message;
      }
      return val;
    }
    function destroy() {
      console.warn("Instance method `debug.destroy()` is deprecated and no longer does anything. It will be removed in the next major version of `debug`.");
    }
    createDebug.enable(createDebug.load());
    return createDebug;
  }
  common = setup;
  return common;
}
var hasRequiredBrowser;
function requireBrowser() {
  if (hasRequiredBrowser) return browser.exports;
  hasRequiredBrowser = 1;
  (function(module2, exports) {
    exports.formatArgs = formatArgs;
    exports.save = save;
    exports.load = load;
    exports.useColors = useColors;
    exports.storage = localstorage();
    exports.destroy = /* @__PURE__ */ (() => {
      let warned = false;
      return () => {
        if (!warned) {
          warned = true;
          console.warn("Instance method `debug.destroy()` is deprecated and no longer does anything. It will be removed in the next major version of `debug`.");
        }
      };
    })();
    exports.colors = [
      "#0000CC",
      "#0000FF",
      "#0033CC",
      "#0033FF",
      "#0066CC",
      "#0066FF",
      "#0099CC",
      "#0099FF",
      "#00CC00",
      "#00CC33",
      "#00CC66",
      "#00CC99",
      "#00CCCC",
      "#00CCFF",
      "#3300CC",
      "#3300FF",
      "#3333CC",
      "#3333FF",
      "#3366CC",
      "#3366FF",
      "#3399CC",
      "#3399FF",
      "#33CC00",
      "#33CC33",
      "#33CC66",
      "#33CC99",
      "#33CCCC",
      "#33CCFF",
      "#6600CC",
      "#6600FF",
      "#6633CC",
      "#6633FF",
      "#66CC00",
      "#66CC33",
      "#9900CC",
      "#9900FF",
      "#9933CC",
      "#9933FF",
      "#99CC00",
      "#99CC33",
      "#CC0000",
      "#CC0033",
      "#CC0066",
      "#CC0099",
      "#CC00CC",
      "#CC00FF",
      "#CC3300",
      "#CC3333",
      "#CC3366",
      "#CC3399",
      "#CC33CC",
      "#CC33FF",
      "#CC6600",
      "#CC6633",
      "#CC9900",
      "#CC9933",
      "#CCCC00",
      "#CCCC33",
      "#FF0000",
      "#FF0033",
      "#FF0066",
      "#FF0099",
      "#FF00CC",
      "#FF00FF",
      "#FF3300",
      "#FF3333",
      "#FF3366",
      "#FF3399",
      "#FF33CC",
      "#FF33FF",
      "#FF6600",
      "#FF6633",
      "#FF9900",
      "#FF9933",
      "#FFCC00",
      "#FFCC33"
    ];
    function useColors() {
      if (typeof window !== "undefined" && window.process && (window.process.type === "renderer" || window.process.__nwjs)) {
        return true;
      }
      if (typeof navigator !== "undefined" && navigator.userAgent && navigator.userAgent.toLowerCase().match(/(edge|trident)\/(\d+)/)) {
        return false;
      }
      let m;
      return typeof document !== "undefined" && document.documentElement && document.documentElement.style && document.documentElement.style.WebkitAppearance || // Is firebug? http://stackoverflow.com/a/398120/376773
      typeof window !== "undefined" && window.console && (window.console.firebug || window.console.exception && window.console.table) || // Is firefox >= v31?
      // https://developer.mozilla.org/en-US/docs/Tools/Web_Console#Styling_messages
      typeof navigator !== "undefined" && navigator.userAgent && (m = navigator.userAgent.toLowerCase().match(/firefox\/(\d+)/)) && parseInt(m[1], 10) >= 31 || // Double check webkit in userAgent just in case we are in a worker
      typeof navigator !== "undefined" && navigator.userAgent && navigator.userAgent.toLowerCase().match(/applewebkit\/(\d+)/);
    }
    function formatArgs(args) {
      args[0] = (this.useColors ? "%c" : "") + this.namespace + (this.useColors ? " %c" : " ") + args[0] + (this.useColors ? "%c " : " ") + "+" + module2.exports.humanize(this.diff);
      if (!this.useColors) {
        return;
      }
      const c2 = "color: " + this.color;
      args.splice(1, 0, c2, "color: inherit");
      let index = 0;
      let lastC = 0;
      args[0].replace(/%[a-zA-Z%]/g, (match) => {
        if (match === "%%") {
          return;
        }
        index++;
        if (match === "%c") {
          lastC = index;
        }
      });
      args.splice(lastC, 0, c2);
    }
    exports.log = console.debug || console.log || (() => {
    });
    function save(namespaces) {
      try {
        if (namespaces) {
          exports.storage.setItem("debug", namespaces);
        } else {
          exports.storage.removeItem("debug");
        }
      } catch (error) {
      }
    }
    function load() {
      let r2;
      try {
        r2 = exports.storage.getItem("debug") || exports.storage.getItem("DEBUG");
      } catch (error) {
      }
      if (!r2 && typeof process !== "undefined" && "env" in process) {
        r2 = process.env.DEBUG;
      }
      return r2;
    }
    function localstorage() {
      try {
        return localStorage;
      } catch (error) {
      }
    }
    module2.exports = requireCommon()(exports);
    const { formatters } = module2.exports;
    formatters.j = function(v) {
      try {
        return JSON.stringify(v);
      } catch (error) {
        return "[UnexpectedJSONParseError]: " + error.message;
      }
    };
  })(browser, browser.exports);
  return browser.exports;
}
var node = { exports: {} };
var hasFlag;
var hasRequiredHasFlag;
function requireHasFlag() {
  if (hasRequiredHasFlag) return hasFlag;
  hasRequiredHasFlag = 1;
  hasFlag = (flag, argv = process.argv) => {
    const prefix = flag.startsWith("-") ? "" : flag.length === 1 ? "-" : "--";
    const position = argv.indexOf(prefix + flag);
    const terminatorPosition = argv.indexOf("--");
    return position !== -1 && (terminatorPosition === -1 || position < terminatorPosition);
  };
  return hasFlag;
}
var supportsColor_1;
var hasRequiredSupportsColor;
function requireSupportsColor() {
  if (hasRequiredSupportsColor) return supportsColor_1;
  hasRequiredSupportsColor = 1;
  const os2 = require$$0;
  const tty = require$$1;
  const hasFlag2 = requireHasFlag();
  const { env } = process;
  let forceColor;
  if (hasFlag2("no-color") || hasFlag2("no-colors") || hasFlag2("color=false") || hasFlag2("color=never")) {
    forceColor = 0;
  } else if (hasFlag2("color") || hasFlag2("colors") || hasFlag2("color=true") || hasFlag2("color=always")) {
    forceColor = 1;
  }
  if ("FORCE_COLOR" in env) {
    if (env.FORCE_COLOR === "true") {
      forceColor = 1;
    } else if (env.FORCE_COLOR === "false") {
      forceColor = 0;
    } else {
      forceColor = env.FORCE_COLOR.length === 0 ? 1 : Math.min(parseInt(env.FORCE_COLOR, 10), 3);
    }
  }
  function translateLevel(level) {
    if (level === 0) {
      return false;
    }
    return {
      level,
      hasBasic: true,
      has256: level >= 2,
      has16m: level >= 3
    };
  }
  function supportsColor(haveStream, streamIsTTY) {
    if (forceColor === 0) {
      return 0;
    }
    if (hasFlag2("color=16m") || hasFlag2("color=full") || hasFlag2("color=truecolor")) {
      return 3;
    }
    if (hasFlag2("color=256")) {
      return 2;
    }
    if (haveStream && !streamIsTTY && forceColor === void 0) {
      return 0;
    }
    const min = forceColor || 0;
    if (env.TERM === "dumb") {
      return min;
    }
    if (process.platform === "win32") {
      const osRelease = os2.release().split(".");
      if (Number(osRelease[0]) >= 10 && Number(osRelease[2]) >= 10586) {
        return Number(osRelease[2]) >= 14931 ? 3 : 2;
      }
      return 1;
    }
    if ("CI" in env) {
      if (["TRAVIS", "CIRCLECI", "APPVEYOR", "GITLAB_CI", "GITHUB_ACTIONS", "BUILDKITE"].some((sign) => sign in env) || env.CI_NAME === "codeship") {
        return 1;
      }
      return min;
    }
    if ("TEAMCITY_VERSION" in env) {
      return /^(9\.(0*[1-9]\d*)\.|\d{2,}\.)/.test(env.TEAMCITY_VERSION) ? 1 : 0;
    }
    if (env.COLORTERM === "truecolor") {
      return 3;
    }
    if ("TERM_PROGRAM" in env) {
      const version = parseInt((env.TERM_PROGRAM_VERSION || "").split(".")[0], 10);
      switch (env.TERM_PROGRAM) {
        case "iTerm.app":
          return version >= 3 ? 3 : 2;
        case "Apple_Terminal":
          return 2;
      }
    }
    if (/-256(color)?$/i.test(env.TERM)) {
      return 2;
    }
    if (/^screen|^xterm|^vt100|^vt220|^rxvt|color|ansi|cygwin|linux/i.test(env.TERM)) {
      return 1;
    }
    if ("COLORTERM" in env) {
      return 1;
    }
    return min;
  }
  function getSupportLevel(stream) {
    const level = supportsColor(stream, stream && stream.isTTY);
    return translateLevel(level);
  }
  supportsColor_1 = {
    supportsColor: getSupportLevel,
    stdout: translateLevel(supportsColor(true, tty.isatty(1))),
    stderr: translateLevel(supportsColor(true, tty.isatty(2)))
  };
  return supportsColor_1;
}
var hasRequiredNode;
function requireNode() {
  if (hasRequiredNode) return node.exports;
  hasRequiredNode = 1;
  (function(module2, exports) {
    const tty = require$$1;
    const util = require$$1$1;
    exports.init = init;
    exports.log = log;
    exports.formatArgs = formatArgs;
    exports.save = save;
    exports.load = load;
    exports.useColors = useColors;
    exports.destroy = util.deprecate(
      () => {
      },
      "Instance method `debug.destroy()` is deprecated and no longer does anything. It will be removed in the next major version of `debug`."
    );
    exports.colors = [6, 2, 3, 4, 5, 1];
    try {
      const supportsColor = requireSupportsColor();
      if (supportsColor && (supportsColor.stderr || supportsColor).level >= 2) {
        exports.colors = [
          20,
          21,
          26,
          27,
          32,
          33,
          38,
          39,
          40,
          41,
          42,
          43,
          44,
          45,
          56,
          57,
          62,
          63,
          68,
          69,
          74,
          75,
          76,
          77,
          78,
          79,
          80,
          81,
          92,
          93,
          98,
          99,
          112,
          113,
          128,
          129,
          134,
          135,
          148,
          149,
          160,
          161,
          162,
          163,
          164,
          165,
          166,
          167,
          168,
          169,
          170,
          171,
          172,
          173,
          178,
          179,
          184,
          185,
          196,
          197,
          198,
          199,
          200,
          201,
          202,
          203,
          204,
          205,
          206,
          207,
          208,
          209,
          214,
          215,
          220,
          221
        ];
      }
    } catch (error) {
    }
    exports.inspectOpts = Object.keys(process.env).filter((key) => {
      return /^debug_/i.test(key);
    }).reduce((obj, key) => {
      const prop = key.substring(6).toLowerCase().replace(/_([a-z])/g, (_2, k2) => {
        return k2.toUpperCase();
      });
      let val = process.env[key];
      if (/^(yes|on|true|enabled)$/i.test(val)) {
        val = true;
      } else if (/^(no|off|false|disabled)$/i.test(val)) {
        val = false;
      } else if (val === "null") {
        val = null;
      } else {
        val = Number(val);
      }
      obj[prop] = val;
      return obj;
    }, {});
    function useColors() {
      return "colors" in exports.inspectOpts ? Boolean(exports.inspectOpts.colors) : tty.isatty(process.stderr.fd);
    }
    function formatArgs(args) {
      const { namespace: name, useColors: useColors2 } = this;
      if (useColors2) {
        const c2 = this.color;
        const colorCode = "\x1B[3" + (c2 < 8 ? c2 : "8;5;" + c2);
        const prefix = `  ${colorCode};1m${name} \x1B[0m`;
        args[0] = prefix + args[0].split("\n").join("\n" + prefix);
        args.push(colorCode + "m+" + module2.exports.humanize(this.diff) + "\x1B[0m");
      } else {
        args[0] = getDate() + name + " " + args[0];
      }
    }
    function getDate() {
      if (exports.inspectOpts.hideDate) {
        return "";
      }
      return (/* @__PURE__ */ new Date()).toISOString() + " ";
    }
    function log(...args) {
      return process.stderr.write(util.formatWithOptions(exports.inspectOpts, ...args) + "\n");
    }
    function save(namespaces) {
      if (namespaces) {
        process.env.DEBUG = namespaces;
      } else {
        delete process.env.DEBUG;
      }
    }
    function load() {
      return process.env.DEBUG;
    }
    function init(debug2) {
      debug2.inspectOpts = {};
      const keys = Object.keys(exports.inspectOpts);
      for (let i2 = 0; i2 < keys.length; i2++) {
        debug2.inspectOpts[keys[i2]] = exports.inspectOpts[keys[i2]];
      }
    }
    module2.exports = requireCommon()(exports);
    const { formatters } = module2.exports;
    formatters.o = function(v) {
      this.inspectOpts.colors = this.useColors;
      return util.inspect(v, this.inspectOpts).split("\n").map((str2) => str2.trim()).join(" ");
    };
    formatters.O = function(v) {
      this.inspectOpts.colors = this.useColors;
      return util.inspect(v, this.inspectOpts);
    };
  })(node, node.exports);
  return node.exports;
}
if (typeof process === "undefined" || process.type === "renderer" || process.browser === true || process.__nwjs) {
  src.exports = requireBrowser();
} else {
  src.exports = requireNode();
}
var srcExports = src.exports;
const debug = /* @__PURE__ */ getDefaultExportFromCjs(srcExports);
(function(exports) {
  var __importDefault = commonjsGlobal && commonjsGlobal.__importDefault || function(mod) {
    return mod && mod.__esModule ? mod : { "default": mod };
  };
  Object.defineProperty(exports, "__esModule", { value: true });
  const fs_1 = require$$0$1;
  const debug_1 = __importDefault(srcExports);
  const log = debug_1.default("@kwsites/file-exists");
  function check(path2, isFile, isDirectory) {
    log(`checking %s`, path2);
    try {
      const stat = fs_1.statSync(path2);
      if (stat.isFile() && isFile) {
        log(`[OK] path represents a file`);
        return true;
      }
      if (stat.isDirectory() && isDirectory) {
        log(`[OK] path represents a directory`);
        return true;
      }
      log(`[FAIL] path represents something other than a file or directory`);
      return false;
    } catch (e) {
      if (e.code === "ENOENT") {
        log(`[FAIL] path is not accessible: %o`, e);
        return false;
      }
      log(`[FATAL] %o`, e);
      throw e;
    }
  }
  function exists(path2, type = exports.READABLE) {
    return check(path2, (type & exports.FILE) > 0, (type & exports.FOLDER) > 0);
  }
  exports.exists = exists;
  exports.FILE = 1;
  exports.FOLDER = 2;
  exports.READABLE = exports.FILE + exports.FOLDER;
})(src$1);
(function(exports) {
  function __export2(m) {
    for (var p2 in m) if (!exports.hasOwnProperty(p2)) exports[p2] = m[p2];
  }
  Object.defineProperty(exports, "__esModule", { value: true });
  __export2(src$1);
})(dist$1);
const t = /* @__PURE__ */ new WeakMap();
function c$1(...n) {
  const e = new String(n);
  return t.set(e, n), e;
}
function r(n) {
  return n instanceof String && t.has(n);
}
function o(n) {
  return t.get(n) ?? [];
}
var dist = {};
Object.defineProperty(dist, "__esModule", { value: true });
var createDeferred = dist.createDeferred = deferred_1 = dist.deferred = void 0;
function deferred() {
  let done;
  let fail;
  let status = "pending";
  const promise = new Promise((_done, _fail) => {
    done = _done;
    fail = _fail;
  });
  return {
    promise,
    done(result) {
      if (status === "pending") {
        status = "resolved";
        done(result);
      }
    },
    fail(error) {
      if (status === "pending") {
        status = "rejected";
        fail(error);
      }
    },
    get fulfilled() {
      return status !== "pending";
    },
    get status() {
      return status;
    }
  };
}
var deferred_1 = dist.deferred = deferred;
createDeferred = dist.createDeferred = deferred;
dist.default = deferred;
function* U(e, t2) {
  const n = t2 === "global";
  for (const o2 of e)
    o2.isGlobal === n && (yield o2);
}
const k = /* @__PURE__ */ new Set([
  "--add",
  "--edit",
  "--remove-section",
  "--rename-section",
  "--replace-all",
  "--unset",
  "--unset-all",
  "-e"
]), S = /* @__PURE__ */ new Set([
  "--get",
  "--get-all",
  "--get-color",
  "--get-colorbool",
  "--get-regexp",
  "--get-urlmatch",
  "--list",
  "-l"
]), P = /* @__PURE__ */ new Set([
  "edit",
  "remove-section",
  "rename-section",
  "set",
  "unset"
]), E = /* @__PURE__ */ new Set(["get", "get-color", "get-colorbool", "list"]);
function F(e, t2) {
  var _a2;
  for (const { name: o2 } of U(e, "task")) {
    if (k.has(o2))
      return p(true, t2);
    if (S.has(o2))
      return p(false, t2);
  }
  const n = (_a2 = t2.at(0)) == null ? void 0 : _a2.toLowerCase();
  return n === void 0 ? null : P.has(n) ? p(true, t2.slice(1)) : E.has(n) ? p(false, t2.slice(1)) : t2.length === 1 ? p(false, t2) : p(true, t2);
}
function p(e = false, t2 = []) {
  var _a2;
  const n = (_a2 = t2.at(0)) == null ? void 0 : _a2.toLowerCase();
  return n === void 0 ? null : {
    isWrite: e,
    isRead: !e,
    key: n,
    value: t2.at(1)
  };
}
function A(e, t2) {
  return t2.isWrite && t2.value !== void 0 ? { key: t2.key, value: t2.value, scope: e } : { key: t2.key, scope: e };
}
function M(e) {
  const t2 = (e == null ? void 0 : e.indexOf("=")) || -1;
  return !e || t2 < 0 ? null : {
    key: e.slice(0, t2).trim().toLowerCase(),
    value: e.slice(t2 + 1)
  };
}
function N(e) {
  for (const { name: t2 } of U(e, "task"))
    switch (t2) {
      case "--global":
        return "global";
      case "--system":
        return "system";
      case "--worktree":
        return "worktree";
      case "--local":
        return "local";
      case "--file":
      case "-f":
        return "file";
    }
  return "local";
}
function G({ name: e }) {
  if (e === "-c" || e === "--config")
    return "inline";
  if (e === "--config-env")
    return "env";
}
function* O(e) {
  for (const t2 of e) {
    const n = G(t2), o2 = n && M(t2.value);
    o2 && (yield {
      ...o2,
      scope: n
    });
  }
}
function L(e, t2, n) {
  const o2 = {
    read: [],
    write: [...O(t2)]
  };
  return e === "config" && $(
    o2,
    N(t2),
    F(t2, n)
  ), o2;
}
function $(e, t2, n) {
  if (n === null)
    return;
  const o2 = A(t2, n);
  n.isWrite ? e.write.push(o2) : e.read.push(o2);
}
const x = {
  short: /* @__PURE__ */ new Map([
    ["c", true]
    //  -c <k=v>    set config key for this invocation
  ])
}, D = {
  short: new Map([
    ["C", true],
    //  -C <path>   change working directory
    ["P", false],
    // -P          no pager (alias for --no-pager)
    ["h", false],
    // -h          help
    ["p", false],
    // -p          paginate
    ["v", false],
    // -v          version
    ...x.short.entries()
  ]),
  long: /* @__PURE__ */ new Set([
    "attr-source",
    "config-env",
    "exec-path",
    "git-dir",
    "list-cmds",
    "namespace",
    "super-prefix",
    "work-tree"
  ])
}, R = {
  clone: {
    short: /* @__PURE__ */ new Map([
      ["b", true],
      // -b <branch>
      ["j", true],
      // -j <n>          parallel jobs
      ["l", false],
      // -l local
      ["n", false],
      // -n no-checkout
      ["o", true],
      // -o <name>       remote name
      ["q", false],
      // -q quiet
      ["s", false],
      // -s shared
      ["u", true]
      // -u <upload-pack>
    ]),
    long: /* @__PURE__ */ new Set(["branch", "config", "jobs", "origin", "upload-pack", "u", "template"])
  },
  commit: {
    short: /* @__PURE__ */ new Map([
      ["C", true],
      // -C <commit>  reuse message
      ["F", true],
      // -F <file>    read message from file
      ["c", true],
      // -c <commit>  reedit message
      ["m", true],
      // -m <msg>
      ["t", true]
      // -t <template>
    ]),
    long: /* @__PURE__ */ new Set(["file", "message", "reedit-message", "reuse-message", "template"])
  },
  config: {
    short: /* @__PURE__ */ new Map([
      ["e", false],
      // -e  open editor
      ["f", true],
      //  -f <file>
      ["l", false]
      // -l  list
    ]),
    long: /* @__PURE__ */ new Set(["blob", "comment", "default", "file", "type", "value"])
  },
  fetch: {
    short: /* @__PURE__ */ new Map(),
    long: /* @__PURE__ */ new Set(["upload-pack"])
  },
  init: {
    short: /* @__PURE__ */ new Map(),
    long: /* @__PURE__ */ new Set(["template"])
  },
  pull: {
    short: /* @__PURE__ */ new Map(),
    long: /* @__PURE__ */ new Set(["upload-pack"])
  },
  push: {
    short: /* @__PURE__ */ new Map(),
    long: /* @__PURE__ */ new Set(["exec", "receive-pack"])
  }
}, T = { short: /* @__PURE__ */ new Map(), long: /* @__PURE__ */ new Set() };
function I(e) {
  const t2 = R[e ?? ""] ?? T;
  return {
    short: new Map([...x.short.entries(), ...t2.short.entries()]),
    long: t2.long
  };
}
function b(e, t2 = D) {
  if (e.startsWith("--")) {
    const n = e.indexOf("=");
    if (n > 2)
      return [{ name: e.slice(0, n), value: e.slice(n + 1), needsNext: false }];
    const o2 = e.slice(2);
    return [{ name: e, needsNext: t2.long.has(o2) }];
  }
  if (e.length === 2) {
    const n = e.charAt(1), o2 = t2.short.get(n);
    return [{ name: e, needsNext: o2 === true }];
  }
  return W(e, t2.short);
}
function W(e, t2) {
  const n = e.slice(1).split(""), o2 = [];
  for (let s = 0; s < n.length; s++) {
    const r2 = n[s], l = t2.get(r2);
    if (l === void 0)
      return [{ name: e, needsNext: false }];
    if (l) {
      const a = n.slice(s + 1).join("");
      if (a && ![...a].every((w) => t2.has(w)))
        return o2.push({ name: `-${r2}`, value: a, needsNext: false }), o2;
    }
    o2.push({ name: `-${r2}`, needsNext: l });
  }
  return o2;
}
function j(e, t2 = []) {
  let n = 0;
  for (; n < e.length; ) {
    const o2 = String(e[n]);
    if (!o2.startsWith("-") || o2.length < 2) break;
    const s = b(o2);
    let r2 = n + 1;
    for (const l of s) {
      const a = {
        name: l.name,
        value: l.value,
        absorbedNext: false,
        isGlobal: true
      };
      l.needsNext && a.value === void 0 && r2 < e.length && (a.value = String(e[r2]), a.absorbedNext = true, r2++), t2.push(a);
    }
    n = r2;
  }
  return { flags: t2, taskIndex: n };
}
function B(e, t2, n = []) {
  const o$1 = I(t2), s = [], r$1 = [];
  let l = 0;
  for (; l < e.length; ) {
    const a = e[l];
    if (r(a)) {
      r$1.push(...o(a)), l++;
      continue;
    }
    const f = String(a);
    if (f === "--") {
      for (let g = l + 1; g < e.length; g++) {
        const u = e[g];
        r(u) ? r$1.push(...o(u)) : r$1.push(String(u));
      }
      break;
    }
    if (!f.startsWith("-") || f.length < 2) {
      s.push(f), l++;
      continue;
    }
    const w = b(f, o$1);
    let d = l + 1;
    for (const g of w) {
      const u = {
        name: g.name,
        value: g.value,
        absorbedNext: false,
        isGlobal: false
      };
      g.needsNext && u.value === void 0 && d < e.length && !r(e[d]) && (u.value = String(e[d]), u.absorbedNext = true, d++), n.push(u);
    }
    l = d;
  }
  return { flags: n, positionals: s, pathspecs: r$1 };
}
function* V({
  write: e
}) {
  for (const t2 of e)
    for (const n of q) {
      const o2 = n(t2.key);
      o2 && (yield o2);
    }
}
function c(e, t2, n = String(e)) {
  const o2 = typeof e == "string" ? new RegExp(`\\s*${e.toLowerCase()}`) : e;
  return function(r2) {
    if (o2.test(r2))
      return {
        category: t2,
        message: `Configuring ${n} is not permitted without enabling ${t2}`
      };
  };
}
function i(e, t2) {
  const n = new RegExp(`\\s*${e.toLowerCase().replace(/\./g, "(..+)?.")}`);
  return c(n, t2, e);
}
const q = [
  c("alias", "allowUnsafeAlias"),
  c("core.askPass", "allowUnsafeAskPass"),
  c("core.editor", "allowUnsafeEditor"),
  c("core.fsmonitor", "allowUnsafeFsMonitor"),
  c("core.gitProxy", "allowUnsafeGitProxy"),
  c("core.hooksPath", "allowUnsafeHooksPath"),
  c("core.pager", "allowUnsafePager"),
  c("core.sshCommand", "allowUnsafeSshCommand"),
  i("credential.helper", "allowUnsafeCredentialHelper"),
  i("diff.command", "allowUnsafeDiffExternal"),
  c("diff.external", "allowUnsafeDiffExternal"),
  i("diff.textconv", "allowUnsafeDiffTextConv"),
  i("filter.clean", "allowUnsafeFilter"),
  i("filter.smudge", "allowUnsafeFilter"),
  i("gpg.program", "allowUnsafeGpgProgram"),
  c("init.templateDir", "allowUnsafeTemplateDir"),
  i("merge.driver", "allowUnsafeMergeDriver"),
  i("mergetool.path", "allowUnsafeMergeDriver"),
  i("mergetool.cmd", "allowUnsafeMergeDriver"),
  i("protocol.allow", "allowUnsafeProtocolOverride"),
  i("remote.receivepack", "allowUnsafePack"),
  i("remote.uploadpack", "allowUnsafePack"),
  c("sequence.editor", "allowUnsafeEditor")
];
function* K(e, t2) {
  for (const n of t2)
    for (const o2 of H) {
      const s = o2(e, n.name);
      s && (yield s);
    }
}
function h(e, t2, n, o2 = String(t2)) {
  const s = typeof t2 == "string" ? new RegExp(`\\s*${t2.toLowerCase()}`) : t2, r2 = `Use of ${e ? `${e} with option ` : ""}${o2} is not permitted without enabling ${n}`;
  return function(a, f) {
    if ((!e || a === e) && s.test(f))
      return {
        category: n,
        message: r2
      };
  };
}
const H = [
  h(
    null,
    /--(upload|receive)-pack/,
    "allowUnsafePack",
    "--upload-pack or --receive-pack"
  ),
  h("clone", /^-\w*u/, "allowUnsafePack"),
  h("clone", "--u", "allowUnsafePack"),
  h("push", "--exec", "allowUnsafePack"),
  h(null, "--template", "allowUnsafeTemplateDir")
];
function C(e, t2, n) {
  return [...K(e, t2), ...V(n)];
}
function Y(...e) {
  const { flags: t2, taskIndex: n } = j(e), o2 = n < e.length ? String(e[n]).toLowerCase() : null, s = o2 !== null ? e.slice(n + 1) : [], { positionals: r2, pathspecs: l } = B(s, o2, t2), a = L(o2, t2, r2);
  return {
    task: o2,
    flags: t2.map(J),
    paths: l,
    config: a,
    vulnerabilities: z(C(o2, t2, a))
  };
}
function z(e) {
  return Object.defineProperty(e, "vulnerabilities", {
    value: e
  });
}
function J({ value: e, name: t2 }) {
  return e !== void 0 ? { name: t2, value: e } : { name: t2 };
}
const y = {
  editor: "allowUnsafeEditor",
  git_askpass: "allowUnsafeAskPass",
  git_config_global: "allowUnsafeConfigPaths",
  git_config_system: "allowUnsafeConfigPaths",
  git_config_count: "allowUnsafeConfigEnvCount",
  git_config: "allowUnsafeConfigPaths",
  git_editor: "allowUnsafeEditor",
  git_exec_path: "allowUnsafeConfigPaths",
  git_external_diff: "allowUnsafeDiffExternal",
  git_pager: "allowUnsafePager",
  git_proxy_command: "allowUnsafeGitProxy",
  git_template_dir: "allowUnsafeTemplateDir",
  git_sequence_editor: "allowUnsafeEditor",
  git_ssh: "allowUnsafeSshCommand",
  git_ssh_command: "allowUnsafeSshCommand",
  pager: "allowUnsafePager",
  prefix: "allowUnsafeConfigPaths",
  ssh_askpass: "allowUnsafeAskPass"
};
function* Q(e) {
  const t2 = parseInt(e.git_config_count ?? "0", 10);
  for (let n = 0; n < t2; n++) {
    const o2 = e[`git_config_key_${n}`], s = e[`git_config_value_${n}`];
    o2 !== void 0 && (yield { key: o2.toLowerCase().trim(), value: s, scope: "env" });
  }
}
function* X(e) {
  for (const t2 of Object.keys(e))
    if (_(t2)) {
      const n = y[t2];
      yield {
        category: n,
        message: `Use of "${t2.toUpperCase()}" is not permitted without enabling ${n}`
      };
    }
}
function _(e) {
  return Object.hasOwn(y, e);
}
function Z(e) {
  const t2 = {};
  for (const [n, o2] of Object.entries(e)) {
    const s = n.toLowerCase().trim();
    (_(s) || s.startsWith("git")) && (t2[s] = String(o2));
  }
  return t2;
}
function ee(e) {
  const t2 = Z(e), n = {
    read: [],
    write: [...Q(t2)]
  }, o2 = [
    ...X(t2),
    ...C(null, [], n)
  ];
  return {
    config: n,
    vulnerabilities: o2
  };
}
function ne(e, t2) {
  return [...Y(...e).vulnerabilities, ...ee(t2).vulnerabilities];
}
var __defProp2 = Object.defineProperty;
var __getOwnPropDesc2 = Object.getOwnPropertyDescriptor;
var __getOwnPropNames2 = Object.getOwnPropertyNames;
var __hasOwnProp2 = Object.prototype.hasOwnProperty;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames2(fn)[0]])(fn = 0)), res;
};
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames2(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp2(target, name, { get: all[name], enumerable: true });
};
var __copyProps2 = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames2(from))
      if (!__hasOwnProp2.call(to, key) && key !== except)
        __defProp2(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc2(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps2(__defProp2({}, "__esModule", { value: true }), mod);
var GitError;
var init_git_error = __esm({
  "src/lib/errors/git-error.ts"() {
    GitError = class extends Error {
      constructor(task, message) {
        super(message);
        this.task = task;
        Object.setPrototypeOf(this, new.target.prototype);
      }
    };
  }
});
var GitResponseError;
var init_git_response_error = __esm({
  "src/lib/errors/git-response-error.ts"() {
    init_git_error();
    GitResponseError = class extends GitError {
      constructor(git, message) {
        super(void 0, message || String(git));
        this.git = git;
      }
    };
  }
});
var TaskConfigurationError;
var init_task_configuration_error = __esm({
  "src/lib/errors/task-configuration-error.ts"() {
    init_git_error();
    TaskConfigurationError = class extends GitError {
      constructor(message) {
        super(void 0, message);
      }
    };
  }
});
function asFunction(source) {
  if (typeof source !== "function") {
    return NOOP;
  }
  return source;
}
function isUserFunction(source) {
  return typeof source === "function" && source !== NOOP;
}
function splitOn(input, char) {
  const index = input.indexOf(char);
  if (index <= 0) {
    return [input, ""];
  }
  return [input.substr(0, index), input.substr(index + 1)];
}
function first(input, offset = 0) {
  return isArrayLike(input) && input.length > offset ? input[offset] : void 0;
}
function last(input, offset = 0) {
  if (isArrayLike(input) && input.length > offset) {
    return input[input.length - 1 - offset];
  }
}
function isArrayLike(input) {
  return filterHasLength(input);
}
function toLinesWithContent(input = "", trimmed2 = true, separator = "\n") {
  return input.split(separator).reduce((output, line) => {
    const lineContent = trimmed2 ? line.trim() : line;
    if (lineContent) {
      output.push(lineContent);
    }
    return output;
  }, []);
}
function forEachLineWithContent(input, callback) {
  return toLinesWithContent(input, true).map((line) => callback(line));
}
function folderExists(path2) {
  return dist$1.exists(path2, dist$1.FOLDER);
}
function append(target, item) {
  if (Array.isArray(target)) {
    if (!target.includes(item)) {
      target.push(item);
    }
  } else {
    target.add(item);
  }
  return item;
}
function including(target, item) {
  if (Array.isArray(target) && !target.includes(item)) {
    target.push(item);
  }
  return target;
}
function remove(target, item) {
  if (Array.isArray(target)) {
    const index = target.indexOf(item);
    if (index >= 0) {
      target.splice(index, 1);
    }
  } else {
    target.delete(item);
  }
  return item;
}
function asArray(source) {
  return Array.isArray(source) ? source : [source];
}
function asCamelCase(str2) {
  return str2.replace(/[\s-]+(.)/g, (_all, chr) => {
    return chr.toUpperCase();
  });
}
function asStringArray(source) {
  return asArray(source).map((item) => {
    return item instanceof String ? item : String(item);
  });
}
function asNumber(source, onNaN = 0) {
  if (source == null) {
    return onNaN;
  }
  const num = parseInt(source, 10);
  return Number.isNaN(num) ? onNaN : num;
}
function prefixedArray(input, prefix) {
  const output = [];
  for (let i2 = 0, max = input.length; i2 < max; i2++) {
    output.push(prefix, input[i2]);
  }
  return output;
}
function bufferToString(input) {
  return (Array.isArray(input) ? Buffer.concat(input) : input).toString("utf-8");
}
function pick(source, properties) {
  const out = {};
  properties.forEach((key) => {
    if (source[key] !== void 0) {
      out[key] = source[key];
    }
  });
  return out;
}
function delay(duration = 0) {
  return new Promise((done) => setTimeout(done, duration));
}
function orVoid(input) {
  if (input === false) {
    return void 0;
  }
  return input;
}
var NULL, NOOP, objectToString;
var init_util = __esm({
  "src/lib/utils/util.ts"() {
    init_argument_filters();
    NULL = "\0";
    NOOP = () => {
    };
    objectToString = Object.prototype.toString.call.bind(Object.prototype.toString);
  }
});
function filterType(input, filter, def) {
  if (filter(input)) {
    return input;
  }
  return arguments.length > 2 ? def : void 0;
}
function filterPrimitives(input, omit) {
  const type = r(input) ? "string" : typeof input;
  return /number|string|boolean/.test(type) && (!omit || !omit.includes(type));
}
function filterPlainObject(input) {
  return !!input && objectToString(input) === "[object Object]";
}
function filterFunction(input) {
  return typeof input === "function";
}
var filterArray, filterNumber, filterString, filterStringOrStringArray, filterHasLength;
var init_argument_filters = __esm({
  "src/lib/utils/argument-filters.ts"() {
    init_util();
    filterArray = (input) => {
      return Array.isArray(input);
    };
    filterNumber = (input) => {
      return typeof input === "number";
    };
    filterString = (input) => {
      return typeof input === "string" || r(input);
    };
    filterStringOrStringArray = (input) => {
      return filterString(input) || Array.isArray(input) && input.every(filterString);
    };
    filterHasLength = (input) => {
      if (input == null || "number|boolean|function".includes(typeof input)) {
        return false;
      }
      return typeof input.length === "number";
    };
  }
});
var ExitCodes;
var init_exit_codes = __esm({
  "src/lib/utils/exit-codes.ts"() {
    ExitCodes = /* @__PURE__ */ ((ExitCodes2) => {
      ExitCodes2[ExitCodes2["SUCCESS"] = 0] = "SUCCESS";
      ExitCodes2[ExitCodes2["ERROR"] = 1] = "ERROR";
      ExitCodes2[ExitCodes2["NOT_FOUND"] = -2] = "NOT_FOUND";
      ExitCodes2[ExitCodes2["UNCLEAN"] = 128] = "UNCLEAN";
      return ExitCodes2;
    })(ExitCodes || {});
  }
});
var GitOutputStreams;
var init_git_output_streams = __esm({
  "src/lib/utils/git-output-streams.ts"() {
    GitOutputStreams = class _GitOutputStreams {
      constructor(stdOut, stdErr) {
        this.stdOut = stdOut;
        this.stdErr = stdErr;
      }
      asStrings() {
        return new _GitOutputStreams(this.stdOut.toString("utf8"), this.stdErr.toString("utf8"));
      }
    };
  }
});
function useMatchesDefault() {
  throw new Error(`LineParser:useMatches not implemented`);
}
var LineParser, RemoteLineParser;
var init_line_parser = __esm({
  "src/lib/utils/line-parser.ts"() {
    LineParser = class {
      constructor(regExp, useMatches) {
        this.matches = [];
        this.useMatches = useMatchesDefault;
        this.parse = (line, target) => {
          this.resetMatches();
          if (!this._regExp.every((reg, index) => this.addMatch(reg, index, line(index)))) {
            return false;
          }
          return this.useMatches(target, this.prepareMatches()) !== false;
        };
        this._regExp = Array.isArray(regExp) ? regExp : [regExp];
        if (useMatches) {
          this.useMatches = useMatches;
        }
      }
      resetMatches() {
        this.matches.length = 0;
      }
      prepareMatches() {
        return this.matches;
      }
      addMatch(reg, index, line) {
        const matched = line && reg.exec(line);
        if (matched) {
          this.pushMatch(index, matched);
        }
        return !!matched;
      }
      pushMatch(_index, matched) {
        this.matches.push(...matched.slice(1));
      }
    };
    RemoteLineParser = class extends LineParser {
      addMatch(reg, index, line) {
        return /^remote:\s/.test(String(line)) && super.addMatch(reg, index, line);
      }
      pushMatch(index, matched) {
        if (index > 0 || matched.length > 1) {
          super.pushMatch(index, matched);
        }
      }
    };
  }
});
function createInstanceConfig(...options) {
  const baseDir = process.cwd();
  const config = Object.assign(
    { baseDir, ...defaultOptions },
    ...options.filter((o2) => typeof o2 === "object" && o2)
  );
  config.baseDir = config.baseDir || baseDir;
  config.trimmed = config.trimmed === true;
  return config;
}
var defaultOptions;
var init_simple_git_options = __esm({
  "src/lib/utils/simple-git-options.ts"() {
    defaultOptions = {
      binary: "git",
      maxConcurrentProcesses: 5,
      config: [],
      trimmed: false
    };
  }
});
function appendTaskOptions(options, commands = []) {
  if (!filterPlainObject(options)) {
    return commands;
  }
  return Object.keys(options).reduce((commands2, key) => {
    const value = options[key];
    if (r(value)) {
      commands2.push(value);
    } else if (filterPrimitives(value, ["boolean"])) {
      commands2.push(key + "=" + value);
    } else if (Array.isArray(value)) {
      for (const v of value) {
        if (!filterPrimitives(v, ["string", "number"])) {
          commands2.push(key + "=" + v);
        }
      }
    } else {
      commands2.push(key);
    }
    return commands2;
  }, commands);
}
function getTrailingOptions(args, initialPrimitive = 0, objectOnly = false) {
  const command = [];
  for (let i2 = 0, max = initialPrimitive < 0 ? args.length : initialPrimitive; i2 < max; i2++) {
    if ("string|number".includes(typeof args[i2])) {
      command.push(String(args[i2]));
    }
  }
  appendTaskOptions(trailingOptionsArgument(args), command);
  if (!objectOnly) {
    command.push(...trailingArrayArgument(args));
  }
  return command;
}
function trailingArrayArgument(args) {
  const hasTrailingCallback = typeof last(args) === "function";
  return asStringArray(filterType(last(args, hasTrailingCallback ? 1 : 0), filterArray, []));
}
function trailingOptionsArgument(args) {
  const hasTrailingCallback = filterFunction(last(args));
  return filterType(last(args, hasTrailingCallback ? 1 : 0), filterPlainObject);
}
function trailingFunctionArgument(args, includeNoop = true) {
  const callback = asFunction(last(args));
  return includeNoop || isUserFunction(callback) ? callback : void 0;
}
var init_task_options = __esm({
  "src/lib/utils/task-options.ts"() {
    init_argument_filters();
    init_util();
  }
});
function callTaskParser(parser4, streams) {
  return parser4(streams.stdOut, streams.stdErr);
}
function parseStringResponse(result, parsers12, texts, trim = true) {
  asArray(texts).forEach((text) => {
    for (let lines = toLinesWithContent(text, trim), i2 = 0, max = lines.length; i2 < max; i2++) {
      const line = (offset = 0) => {
        if (i2 + offset >= max) {
          return;
        }
        return lines[i2 + offset];
      };
      parsers12.some(({ parse }) => parse(line, result));
    }
  });
  return result;
}
var init_task_parser = __esm({
  "src/lib/utils/task-parser.ts"() {
    init_util();
  }
});
var utils_exports = {};
__export(utils_exports, {
  ExitCodes: () => ExitCodes,
  GitOutputStreams: () => GitOutputStreams,
  LineParser: () => LineParser,
  NOOP: () => NOOP,
  NULL: () => NULL,
  RemoteLineParser: () => RemoteLineParser,
  append: () => append,
  appendTaskOptions: () => appendTaskOptions,
  asArray: () => asArray,
  asCamelCase: () => asCamelCase,
  asFunction: () => asFunction,
  asNumber: () => asNumber,
  asStringArray: () => asStringArray,
  bufferToString: () => bufferToString,
  callTaskParser: () => callTaskParser,
  createInstanceConfig: () => createInstanceConfig,
  delay: () => delay,
  filterArray: () => filterArray,
  filterFunction: () => filterFunction,
  filterHasLength: () => filterHasLength,
  filterNumber: () => filterNumber,
  filterPlainObject: () => filterPlainObject,
  filterPrimitives: () => filterPrimitives,
  filterString: () => filterString,
  filterStringOrStringArray: () => filterStringOrStringArray,
  filterType: () => filterType,
  first: () => first,
  folderExists: () => folderExists,
  forEachLineWithContent: () => forEachLineWithContent,
  getTrailingOptions: () => getTrailingOptions,
  including: () => including,
  isUserFunction: () => isUserFunction,
  last: () => last,
  objectToString: () => objectToString,
  orVoid: () => orVoid,
  parseStringResponse: () => parseStringResponse,
  pick: () => pick,
  prefixedArray: () => prefixedArray,
  remove: () => remove,
  splitOn: () => splitOn,
  toLinesWithContent: () => toLinesWithContent,
  trailingFunctionArgument: () => trailingFunctionArgument,
  trailingOptionsArgument: () => trailingOptionsArgument
});
var init_utils = __esm({
  "src/lib/utils/index.ts"() {
    init_argument_filters();
    init_exit_codes();
    init_git_output_streams();
    init_line_parser();
    init_simple_git_options();
    init_task_options();
    init_task_parser();
    init_util();
  }
});
var check_is_repo_exports = {};
__export(check_is_repo_exports, {
  CheckRepoActions: () => CheckRepoActions,
  checkIsBareRepoTask: () => checkIsBareRepoTask,
  checkIsRepoRootTask: () => checkIsRepoRootTask,
  checkIsRepoTask: () => checkIsRepoTask
});
function checkIsRepoTask(action) {
  switch (action) {
    case "bare":
      return checkIsBareRepoTask();
    case "root":
      return checkIsRepoRootTask();
  }
  const commands = ["rev-parse", "--is-inside-work-tree"];
  return {
    commands,
    format: "utf-8",
    onError,
    parser
  };
}
function checkIsRepoRootTask() {
  const commands = ["rev-parse", "--git-dir"];
  return {
    commands,
    format: "utf-8",
    onError,
    parser(path2) {
      return /^\.(git)?$/.test(path2.trim());
    }
  };
}
function checkIsBareRepoTask() {
  const commands = ["rev-parse", "--is-bare-repository"];
  return {
    commands,
    format: "utf-8",
    onError,
    parser
  };
}
function isNotRepoMessage(error) {
  return /(Not a git repository|Kein Git-Repository)/i.test(String(error));
}
var CheckRepoActions, onError, parser;
var init_check_is_repo = __esm({
  "src/lib/tasks/check-is-repo.ts"() {
    init_utils();
    CheckRepoActions = /* @__PURE__ */ ((CheckRepoActions2) => {
      CheckRepoActions2["BARE"] = "bare";
      CheckRepoActions2["IN_TREE"] = "tree";
      CheckRepoActions2["IS_REPO_ROOT"] = "root";
      return CheckRepoActions2;
    })(CheckRepoActions || {});
    onError = ({ exitCode }, error, done, fail) => {
      if (exitCode === 128 && isNotRepoMessage(error)) {
        return done(Buffer.from("false"));
      }
      fail(error);
    };
    parser = (text) => {
      return text.trim() === "true";
    };
  }
});
function cleanSummaryParser(dryRun, text) {
  const summary = new CleanResponse(dryRun);
  const regexp = dryRun ? dryRunRemovalRegexp : removalRegexp;
  toLinesWithContent(text).forEach((line) => {
    const removed = line.replace(regexp, "");
    summary.paths.push(removed);
    (isFolderRegexp.test(removed) ? summary.folders : summary.files).push(removed);
  });
  return summary;
}
var CleanResponse, removalRegexp, dryRunRemovalRegexp, isFolderRegexp;
var init_CleanSummary = __esm({
  "src/lib/responses/CleanSummary.ts"() {
    init_utils();
    CleanResponse = class {
      constructor(dryRun) {
        this.dryRun = dryRun;
        this.paths = [];
        this.files = [];
        this.folders = [];
      }
    };
    removalRegexp = /^[a-z]+\s*/i;
    dryRunRemovalRegexp = /^[a-z]+\s+[a-z]+\s*/i;
    isFolderRegexp = /\/$/;
  }
});
var task_exports = {};
__export(task_exports, {
  EMPTY_COMMANDS: () => EMPTY_COMMANDS,
  adhocExecTask: () => adhocExecTask,
  configurationErrorTask: () => configurationErrorTask,
  isBufferTask: () => isBufferTask,
  isEmptyTask: () => isEmptyTask,
  straightThroughBufferTask: () => straightThroughBufferTask,
  straightThroughStringTask: () => straightThroughStringTask
});
function adhocExecTask(parser4) {
  return {
    commands: EMPTY_COMMANDS,
    format: "empty",
    parser: parser4
  };
}
function configurationErrorTask(error) {
  return {
    commands: EMPTY_COMMANDS,
    format: "empty",
    parser() {
      throw typeof error === "string" ? new TaskConfigurationError(error) : error;
    }
  };
}
function straightThroughStringTask(commands, trimmed2 = false) {
  return {
    commands,
    format: "utf-8",
    parser(text) {
      return trimmed2 ? String(text).trim() : text;
    }
  };
}
function straightThroughBufferTask(commands) {
  return {
    commands,
    format: "buffer",
    parser(buffer) {
      return buffer;
    }
  };
}
function isBufferTask(task) {
  return task.format === "buffer";
}
function isEmptyTask(task) {
  return task.format === "empty" || !task.commands.length;
}
var EMPTY_COMMANDS;
var init_task = __esm({
  "src/lib/tasks/task.ts"() {
    init_task_configuration_error();
    EMPTY_COMMANDS = [];
  }
});
var clean_exports = {};
__export(clean_exports, {
  CONFIG_ERROR_INTERACTIVE_MODE: () => CONFIG_ERROR_INTERACTIVE_MODE,
  CONFIG_ERROR_MODE_REQUIRED: () => CONFIG_ERROR_MODE_REQUIRED,
  CONFIG_ERROR_UNKNOWN_OPTION: () => CONFIG_ERROR_UNKNOWN_OPTION,
  CleanOptions: () => CleanOptions,
  cleanTask: () => cleanTask,
  cleanWithOptionsTask: () => cleanWithOptionsTask,
  isCleanOptionsArray: () => isCleanOptionsArray
});
function cleanWithOptionsTask(mode, customArgs) {
  const { cleanMode, options, valid } = getCleanOptions(mode);
  if (!cleanMode) {
    return configurationErrorTask(CONFIG_ERROR_MODE_REQUIRED);
  }
  if (!valid.options) {
    return configurationErrorTask(CONFIG_ERROR_UNKNOWN_OPTION + JSON.stringify(mode));
  }
  options.push(...customArgs);
  if (options.some(isInteractiveMode)) {
    return configurationErrorTask(CONFIG_ERROR_INTERACTIVE_MODE);
  }
  return cleanTask(cleanMode, options);
}
function cleanTask(mode, customArgs) {
  const commands = ["clean", `-${mode}`, ...customArgs];
  return {
    commands,
    format: "utf-8",
    parser(text) {
      return cleanSummaryParser(mode === "n", text);
    }
  };
}
function isCleanOptionsArray(input) {
  return Array.isArray(input) && input.every((test) => CleanOptionValues.has(test));
}
function getCleanOptions(input) {
  let cleanMode;
  let options = [];
  let valid = { cleanMode: false, options: true };
  input.replace(/[^a-z]i/g, "").split("").forEach((char) => {
    if (isCleanMode(char)) {
      cleanMode = char;
      valid.cleanMode = true;
    } else {
      valid.options = valid.options && isKnownOption(options[options.length] = `-${char}`);
    }
  });
  return {
    cleanMode,
    options,
    valid
  };
}
function isCleanMode(cleanMode) {
  return cleanMode === "f" || cleanMode === "n";
}
function isKnownOption(option) {
  return /^-[a-z]$/i.test(option) && CleanOptionValues.has(option.charAt(1));
}
function isInteractiveMode(option) {
  if (/^-[^\-]/.test(option)) {
    return option.indexOf("i") > 0;
  }
  return option === "--interactive";
}
var CONFIG_ERROR_INTERACTIVE_MODE, CONFIG_ERROR_MODE_REQUIRED, CONFIG_ERROR_UNKNOWN_OPTION, CleanOptions, CleanOptionValues;
var init_clean = __esm({
  "src/lib/tasks/clean.ts"() {
    init_CleanSummary();
    init_utils();
    init_task();
    CONFIG_ERROR_INTERACTIVE_MODE = "Git clean interactive mode is not supported";
    CONFIG_ERROR_MODE_REQUIRED = 'Git clean mode parameter ("n" or "f") is required';
    CONFIG_ERROR_UNKNOWN_OPTION = "Git clean unknown option found in: ";
    CleanOptions = /* @__PURE__ */ ((CleanOptions2) => {
      CleanOptions2["DRY_RUN"] = "n";
      CleanOptions2["FORCE"] = "f";
      CleanOptions2["IGNORED_INCLUDED"] = "x";
      CleanOptions2["IGNORED_ONLY"] = "X";
      CleanOptions2["EXCLUDING"] = "e";
      CleanOptions2["QUIET"] = "q";
      CleanOptions2["RECURSIVE"] = "d";
      return CleanOptions2;
    })(CleanOptions || {});
    CleanOptionValues = /* @__PURE__ */ new Set([
      "i",
      ...asStringArray(Object.values(CleanOptions))
    ]);
  }
});
function configListParser(text) {
  const config = new ConfigList();
  for (const item of configParser(text)) {
    config.addValue(item.file, String(item.key), item.value);
  }
  return config;
}
function configGetParser(text, key) {
  let value = null;
  const values = [];
  const scopes = /* @__PURE__ */ new Map();
  for (const item of configParser(text, key)) {
    if (item.key !== key) {
      continue;
    }
    values.push(value = item.value);
    if (!scopes.has(item.file)) {
      scopes.set(item.file, []);
    }
    scopes.get(item.file).push(value);
  }
  return {
    key,
    paths: Array.from(scopes.keys()),
    scopes,
    value,
    values
  };
}
function configFilePath(filePath) {
  return filePath.replace(/^(file):/, "");
}
function* configParser(text, requestedKey = null) {
  const lines = text.split("\0");
  for (let i2 = 0, max = lines.length - 1; i2 < max; ) {
    const file = configFilePath(lines[i2++]);
    let value = lines[i2++];
    let key = requestedKey;
    if (value.includes("\n")) {
      const line = splitOn(value, "\n");
      key = line[0];
      value = line[1];
    }
    yield { file, key, value };
  }
}
var ConfigList;
var init_ConfigList = __esm({
  "src/lib/responses/ConfigList.ts"() {
    init_utils();
    ConfigList = class {
      constructor() {
        this.files = [];
        this.values = /* @__PURE__ */ Object.create(null);
      }
      get all() {
        if (!this._all) {
          this._all = this.files.reduce((all, file) => {
            return Object.assign(all, this.values[file]);
          }, {});
        }
        return this._all;
      }
      addFile(file) {
        if (!(file in this.values)) {
          const latest = last(this.files);
          this.values[file] = latest ? Object.create(this.values[latest]) : {};
          this.files.push(file);
        }
        return this.values[file];
      }
      addValue(file, key, value) {
        const values = this.addFile(file);
        if (!Object.hasOwn(values, key)) {
          values[key] = value;
        } else if (Array.isArray(values[key])) {
          values[key].push(value);
        } else {
          values[key] = [values[key], value];
        }
        this._all = void 0;
      }
    };
  }
});
function asConfigScope(scope, fallback) {
  if (typeof scope === "string" && Object.hasOwn(GitConfigScope, scope)) {
    return scope;
  }
  return fallback;
}
function addConfigTask(key, value, append2, scope) {
  const commands = ["config", `--${scope}`];
  if (append2) {
    commands.push("--add");
  }
  commands.push(key, value);
  return {
    commands,
    format: "utf-8",
    parser(text) {
      return text;
    }
  };
}
function getConfigTask(key, scope) {
  const commands = ["config", "--null", "--show-origin", "--get-all", key];
  if (scope) {
    commands.splice(1, 0, `--${scope}`);
  }
  return {
    commands,
    format: "utf-8",
    parser(text) {
      return configGetParser(text, key);
    }
  };
}
function listConfigTask(scope) {
  const commands = ["config", "--list", "--show-origin", "--null"];
  if (scope) {
    commands.push(`--${scope}`);
  }
  return {
    commands,
    format: "utf-8",
    parser(text) {
      return configListParser(text);
    }
  };
}
function config_default() {
  return {
    addConfig(key, value, ...rest) {
      return this._runTask(
        addConfigTask(
          key,
          value,
          rest[0] === true,
          asConfigScope(
            rest[1],
            "local"
            /* local */
          )
        ),
        trailingFunctionArgument(arguments)
      );
    },
    getConfig(key, scope) {
      return this._runTask(
        getConfigTask(key, asConfigScope(scope, void 0)),
        trailingFunctionArgument(arguments)
      );
    },
    listConfig(...rest) {
      return this._runTask(
        listConfigTask(asConfigScope(rest[0], void 0)),
        trailingFunctionArgument(arguments)
      );
    }
  };
}
var GitConfigScope;
var init_config = __esm({
  "src/lib/tasks/config.ts"() {
    init_ConfigList();
    init_utils();
    GitConfigScope = /* @__PURE__ */ ((GitConfigScope2) => {
      GitConfigScope2["system"] = "system";
      GitConfigScope2["global"] = "global";
      GitConfigScope2["local"] = "local";
      GitConfigScope2["worktree"] = "worktree";
      return GitConfigScope2;
    })(GitConfigScope || {});
  }
});
function isDiffNameStatus(input) {
  return diffNameStatus.has(input);
}
var DiffNameStatus, diffNameStatus;
var init_diff_name_status = __esm({
  "src/lib/tasks/diff-name-status.ts"() {
    DiffNameStatus = /* @__PURE__ */ ((DiffNameStatus2) => {
      DiffNameStatus2["ADDED"] = "A";
      DiffNameStatus2["COPIED"] = "C";
      DiffNameStatus2["DELETED"] = "D";
      DiffNameStatus2["MODIFIED"] = "M";
      DiffNameStatus2["RENAMED"] = "R";
      DiffNameStatus2["CHANGED"] = "T";
      DiffNameStatus2["UNMERGED"] = "U";
      DiffNameStatus2["UNKNOWN"] = "X";
      DiffNameStatus2["BROKEN"] = "B";
      return DiffNameStatus2;
    })(DiffNameStatus || {});
    diffNameStatus = new Set(Object.values(DiffNameStatus));
  }
});
function grepQueryBuilder(...params) {
  return new GrepQuery().param(...params);
}
function parseGrep(grep) {
  const paths = /* @__PURE__ */ new Set();
  const results = {};
  forEachLineWithContent(grep, (input) => {
    const [path2, line, preview] = input.split(NULL);
    paths.add(path2);
    (results[path2] = results[path2] || []).push({
      line: asNumber(line),
      path: path2,
      preview
    });
  });
  return {
    paths,
    results
  };
}
function grep_default() {
  return {
    grep(searchTerm) {
      const then = trailingFunctionArgument(arguments);
      const options = getTrailingOptions(arguments);
      for (const option of disallowedOptions) {
        if (options.includes(option)) {
          return this._runTask(
            configurationErrorTask(`git.grep: use of "${option}" is not supported.`),
            then
          );
        }
      }
      if (typeof searchTerm === "string") {
        searchTerm = grepQueryBuilder().param(searchTerm);
      }
      const commands = ["grep", "--null", "-n", "--full-name", ...options, ...searchTerm];
      return this._runTask(
        {
          commands,
          format: "utf-8",
          parser(stdOut) {
            return parseGrep(stdOut);
          }
        },
        then
      );
    }
  };
}
var disallowedOptions, Query, _a, GrepQuery;
var init_grep = __esm({
  "src/lib/tasks/grep.ts"() {
    init_utils();
    init_task();
    disallowedOptions = ["-h"];
    Query = Symbol("grepQuery");
    GrepQuery = class {
      constructor() {
        this[_a] = [];
      }
      *[(_a = Query, Symbol.iterator)]() {
        for (const query of this[Query]) {
          yield query;
        }
      }
      and(...and) {
        and.length && this[Query].push("--and", "(", ...prefixedArray(and, "-e"), ")");
        return this;
      }
      param(...param) {
        this[Query].push(...prefixedArray(param, "-e"));
        return this;
      }
    };
  }
});
var reset_exports = {};
__export(reset_exports, {
  ResetMode: () => ResetMode,
  getResetMode: () => getResetMode,
  resetTask: () => resetTask
});
function resetTask(mode, customArgs) {
  const commands = ["reset"];
  if (isValidResetMode(mode)) {
    commands.push(`--${mode}`);
  }
  commands.push(...customArgs);
  return straightThroughStringTask(commands);
}
function getResetMode(mode) {
  if (isValidResetMode(mode)) {
    return mode;
  }
  switch (typeof mode) {
    case "string":
    case "undefined":
      return "soft";
  }
  return;
}
function isValidResetMode(mode) {
  return typeof mode === "string" && validResetModes.includes(mode);
}
var ResetMode, validResetModes;
var init_reset = __esm({
  "src/lib/tasks/reset.ts"() {
    init_utils();
    init_task();
    ResetMode = /* @__PURE__ */ ((ResetMode2) => {
      ResetMode2["MIXED"] = "mixed";
      ResetMode2["SOFT"] = "soft";
      ResetMode2["HARD"] = "hard";
      ResetMode2["MERGE"] = "merge";
      ResetMode2["KEEP"] = "keep";
      return ResetMode2;
    })(ResetMode || {});
    validResetModes = asStringArray(Object.values(ResetMode));
  }
});
function createLog() {
  return debug("simple-git");
}
function prefixedLogger(to, prefix, forward) {
  if (!prefix || !String(prefix).replace(/\s*/, "")) {
    return !forward ? to : (message, ...args) => {
      to(message, ...args);
      forward(message, ...args);
    };
  }
  return (message, ...args) => {
    to(`%s ${message}`, prefix, ...args);
    if (forward) {
      forward(message, ...args);
    }
  };
}
function childLoggerName(name, childDebugger, { namespace: parentNamespace }) {
  if (typeof name === "string") {
    return name;
  }
  const childNamespace = childDebugger && childDebugger.namespace || "";
  if (childNamespace.startsWith(parentNamespace)) {
    return childNamespace.substr(parentNamespace.length + 1);
  }
  return childNamespace || parentNamespace;
}
function createLogger(label, verbose, initialStep, infoDebugger = createLog()) {
  const labelPrefix = label && `[${label}]` || "";
  const spawned = [];
  const debugDebugger = typeof verbose === "string" ? infoDebugger.extend(verbose) : verbose;
  const key = childLoggerName(filterType(verbose, filterString), debugDebugger, infoDebugger);
  return step(initialStep);
  function sibling(name, initial) {
    return append(
      spawned,
      createLogger(label, key.replace(/^[^:]+/, name), initial, infoDebugger)
    );
  }
  function step(phase) {
    const stepPrefix = phase && `[${phase}]` || "";
    const debug2 = debugDebugger && prefixedLogger(debugDebugger, stepPrefix) || NOOP;
    const info = prefixedLogger(infoDebugger, `${labelPrefix} ${stepPrefix}`, debug2);
    return Object.assign(debugDebugger ? debug2 : info, {
      label,
      sibling,
      info,
      step
    });
  }
}
var init_git_logger = __esm({
  "src/lib/git-logger.ts"() {
    init_utils();
    debug.formatters.L = (value) => String(filterHasLength(value) ? value.length : "-");
    debug.formatters.B = (value) => {
      if (Buffer.isBuffer(value)) {
        return value.toString("utf8");
      }
      return objectToString(value);
    };
  }
});
var TasksPendingQueue;
var init_tasks_pending_queue = __esm({
  "src/lib/runners/tasks-pending-queue.ts"() {
    var _a2;
    init_git_error();
    init_git_logger();
    TasksPendingQueue = (_a2 = class {
      constructor(logLabel = "GitExecutor") {
        this.logLabel = logLabel;
        this._queue = /* @__PURE__ */ new Map();
      }
      withProgress(task) {
        return this._queue.get(task);
      }
      createProgress(task) {
        const name = _a2.getName(task.commands[0]);
        const logger = createLogger(this.logLabel, name);
        return {
          task,
          logger,
          name
        };
      }
      push(task) {
        const progress = this.createProgress(task);
        progress.logger("Adding task to the queue, commands = %o", task.commands);
        this._queue.set(task, progress);
        return progress;
      }
      fatal(err) {
        for (const [task, { logger }] of Array.from(this._queue.entries())) {
          if (task === err.task) {
            logger.info(`Failed %o`, err);
            logger(
              `Fatal exception, any as-yet un-started tasks run through this executor will not be attempted`
            );
          } else {
            logger.info(
              `A fatal exception occurred in a previous task, the queue has been purged: %o`,
              err.message
            );
          }
          this.complete(task);
        }
        if (this._queue.size !== 0) {
          throw new Error(`Queue size should be zero after fatal: ${this._queue.size}`);
        }
      }
      complete(task) {
        const progress = this.withProgress(task);
        if (progress) {
          this._queue.delete(task);
        }
      }
      attempt(task) {
        const progress = this.withProgress(task);
        if (!progress) {
          throw new GitError(void 0, "TasksPendingQueue: attempt called for an unknown task");
        }
        progress.logger("Starting task");
        return progress;
      }
      static getName(name = "empty") {
        return `task:${name}:${++_a2.counter}`;
      }
    }, _a2.counter = 0, _a2);
  }
});
function pluginContext(task, commands) {
  return {
    method: first(task.commands) || "",
    commands
  };
}
function onErrorReceived(target, logger) {
  return (err) => {
    logger(`[ERROR] child process exception %o`, err);
    target.push(Buffer.from(String(err.stack), "ascii"));
  };
}
function onDataReceived(target, name, logger, output) {
  return (buffer) => {
    logger(`%s received %L bytes`, name, buffer);
    output(`%B`, buffer);
    target.push(buffer);
  };
}
var GitExecutorChain;
var init_git_executor_chain = __esm({
  "src/lib/runners/git-executor-chain.ts"() {
    init_git_error();
    init_task();
    init_utils();
    init_tasks_pending_queue();
    GitExecutorChain = class {
      constructor(_executor, _scheduler, _plugins) {
        this._executor = _executor;
        this._scheduler = _scheduler;
        this._plugins = _plugins;
        this._chain = Promise.resolve();
        this._queue = new TasksPendingQueue();
      }
      get cwd() {
        return this._cwd || this._executor.cwd;
      }
      set cwd(cwd) {
        this._cwd = cwd;
      }
      get env() {
        return this._executor.env;
      }
      get outputHandler() {
        return this._executor.outputHandler;
      }
      chain() {
        return this;
      }
      push(task) {
        this._queue.push(task);
        return this._chain = this._chain.then(() => this.attemptTask(task));
      }
      async attemptTask(task) {
        const onScheduleComplete = await this._scheduler.next();
        const onQueueComplete = () => this._queue.complete(task);
        try {
          const { logger } = this._queue.attempt(task);
          return await (isEmptyTask(task) ? this.attemptEmptyTask(task, logger) : this.attemptRemoteTask(task, logger));
        } catch (e) {
          throw this.onFatalException(task, e);
        } finally {
          onQueueComplete();
          onScheduleComplete();
        }
      }
      onFatalException(task, e) {
        const gitError = e instanceof GitError ? Object.assign(e, { task }) : new GitError(task, e && String(e));
        this._chain = Promise.resolve();
        this._queue.fatal(gitError);
        return gitError;
      }
      async attemptRemoteTask(task, logger) {
        const binary = this._plugins.exec("spawn.binary", "", pluginContext(task, task.commands));
        const args = this._plugins.exec("spawn.args", [...task.commands], {
          ...pluginContext(task, task.commands),
          env: { ...this.env }
        });
        const raw = await this.gitResponse(
          task,
          binary,
          args,
          this.outputHandler,
          logger.step("SPAWN")
        );
        const outputStreams = await this.handleTaskData(task, args, raw, logger.step("HANDLE"));
        logger(`passing response to task's parser as a %s`, task.format);
        if (isBufferTask(task)) {
          return callTaskParser(task.parser, outputStreams);
        }
        return callTaskParser(task.parser, outputStreams.asStrings());
      }
      async attemptEmptyTask(task, logger) {
        logger(`empty task bypassing child process to call to task's parser`);
        return task.parser(this);
      }
      handleTaskData(task, args, result, logger) {
        const { exitCode, rejection, stdOut, stdErr } = result;
        return new Promise((done, fail) => {
          logger(`Preparing to handle process response exitCode=%d stdOut=`, exitCode);
          const { error } = this._plugins.exec(
            "task.error",
            { error: rejection },
            {
              ...pluginContext(task, args),
              ...result
            }
          );
          if (error && task.onError) {
            logger.info(`exitCode=%s handling with custom error handler`);
            return task.onError(
              result,
              error,
              (newStdOut) => {
                logger.info(`custom error handler treated as success`);
                logger(`custom error returned a %s`, objectToString(newStdOut));
                done(
                  new GitOutputStreams(
                    Array.isArray(newStdOut) ? Buffer.concat(newStdOut) : newStdOut,
                    Buffer.concat(stdErr)
                  )
                );
              },
              fail
            );
          }
          if (error) {
            logger.info(
              `handling as error: exitCode=%s stdErr=%s rejection=%o`,
              exitCode,
              stdErr.length,
              rejection
            );
            return fail(error);
          }
          logger.info(`retrieving task output complete`);
          done(new GitOutputStreams(Buffer.concat(stdOut), Buffer.concat(stdErr)));
        });
      }
      async gitResponse(task, command, args, outputHandler, logger) {
        const outputLogger = logger.sibling("output");
        const spawnOptions = this._plugins.exec(
          "spawn.options",
          {
            cwd: this.cwd,
            env: this.env,
            windowsHide: true
          },
          pluginContext(task, task.commands)
        );
        return new Promise((done) => {
          const stdOut = [];
          const stdErr = [];
          logger.info(`%s %o`, command, args);
          logger("%O", spawnOptions);
          let rejection = this._beforeSpawn(task, args);
          if (rejection) {
            return done({
              stdOut,
              stdErr,
              exitCode: 9901,
              rejection
            });
          }
          this._plugins.exec("spawn.before", void 0, {
            ...pluginContext(task, args),
            kill(reason) {
              rejection = reason || rejection;
            }
          });
          const spawned = child_process.spawn(command, args, spawnOptions);
          spawned.stdout.on(
            "data",
            onDataReceived(stdOut, "stdOut", logger, outputLogger.step("stdOut"))
          );
          spawned.stderr.on(
            "data",
            onDataReceived(stdErr, "stdErr", logger, outputLogger.step("stdErr"))
          );
          spawned.on("error", onErrorReceived(stdErr, logger));
          if (outputHandler) {
            logger(`Passing child process stdOut/stdErr to custom outputHandler`);
            outputHandler(command, spawned.stdout, spawned.stderr, [...args]);
          }
          this._plugins.exec("spawn.after", void 0, {
            ...pluginContext(task, args),
            spawned,
            close(exitCode, reason) {
              done({
                stdOut,
                stdErr,
                exitCode,
                rejection: rejection || reason
              });
            },
            kill(reason) {
              if (spawned.killed) {
                return;
              }
              rejection = reason;
              spawned.kill("SIGINT");
            }
          });
        });
      }
      _beforeSpawn(task, args) {
        let rejection;
        this._plugins.exec("spawn.before", void 0, {
          ...pluginContext(task, args),
          kill(reason) {
            rejection = reason || rejection;
          }
        });
        return rejection;
      }
    };
  }
});
var git_executor_exports = {};
__export(git_executor_exports, {
  GitExecutor: () => GitExecutor
});
var GitExecutor;
var init_git_executor = __esm({
  "src/lib/runners/git-executor.ts"() {
    init_git_executor_chain();
    GitExecutor = class {
      constructor(cwd, _scheduler, _plugins) {
        this.cwd = cwd;
        this._scheduler = _scheduler;
        this._plugins = _plugins;
        this._chain = new GitExecutorChain(this, this._scheduler, this._plugins);
      }
      chain() {
        return new GitExecutorChain(this, this._scheduler, this._plugins);
      }
      push(task) {
        return this._chain.push(task);
      }
    };
  }
});
function taskCallback(task, response, callback = NOOP) {
  const onSuccess = (data) => {
    callback(null, data);
  };
  const onError2 = (err) => {
    if ((err == null ? void 0 : err.task) === task) {
      callback(
        err instanceof GitResponseError ? addDeprecationNoticeToError(err) : err,
        void 0
      );
    }
  };
  response.then(onSuccess, onError2);
}
function addDeprecationNoticeToError(err) {
  let log = (name) => {
    console.warn(
      `simple-git deprecation notice: accessing GitResponseError.${name} should be GitResponseError.git.${name}, this will no longer be available in version 3`
    );
    log = NOOP;
  };
  return Object.create(err, Object.getOwnPropertyNames(err.git).reduce(descriptorReducer, {}));
  function descriptorReducer(all, name) {
    if (name in err) {
      return all;
    }
    all[name] = {
      enumerable: false,
      configurable: false,
      get() {
        log(name);
        return err.git[name];
      }
    };
    return all;
  }
}
var init_task_callback = __esm({
  "src/lib/task-callback.ts"() {
    init_git_response_error();
    init_utils();
  }
});
function changeWorkingDirectoryTask(directory, root) {
  return adhocExecTask((instance) => {
    if (!folderExists(directory)) {
      throw new Error(`Git.cwd: cannot change to non-directory "${directory}"`);
    }
    return (root || instance).cwd = directory;
  });
}
var init_change_working_directory = __esm({
  "src/lib/tasks/change-working-directory.ts"() {
    init_utils();
    init_task();
  }
});
function checkoutTask(args) {
  const commands = ["checkout", ...args];
  if (commands[1] === "-b" && commands.includes("-B")) {
    commands[1] = remove(commands, "-B");
  }
  return straightThroughStringTask(commands);
}
function checkout_default() {
  return {
    checkout() {
      return this._runTask(
        checkoutTask(getTrailingOptions(arguments, 1)),
        trailingFunctionArgument(arguments)
      );
    },
    checkoutBranch(branchName, startPoint) {
      return this._runTask(
        checkoutTask(["-b", branchName, startPoint, ...getTrailingOptions(arguments)]),
        trailingFunctionArgument(arguments)
      );
    },
    checkoutLocalBranch(branchName) {
      return this._runTask(
        checkoutTask(["-b", branchName, ...getTrailingOptions(arguments)]),
        trailingFunctionArgument(arguments)
      );
    }
  };
}
var init_checkout = __esm({
  "src/lib/tasks/checkout.ts"() {
    init_utils();
    init_task();
  }
});
function countObjectsResponse() {
  return {
    count: 0,
    garbage: 0,
    inPack: 0,
    packs: 0,
    prunePackable: 0,
    size: 0,
    sizeGarbage: 0,
    sizePack: 0
  };
}
function count_objects_default() {
  return {
    countObjects() {
      return this._runTask({
        commands: ["count-objects", "--verbose"],
        format: "utf-8",
        parser(stdOut) {
          return parseStringResponse(countObjectsResponse(), [parser2], stdOut);
        }
      });
    }
  };
}
var parser2;
var init_count_objects = __esm({
  "src/lib/tasks/count-objects.ts"() {
    init_utils();
    parser2 = new LineParser(
      /([a-z-]+): (\d+)$/,
      (result, [key, value]) => {
        const property = asCamelCase(key);
        if (Object.hasOwn(result, property)) {
          result[property] = asNumber(value);
        }
      }
    );
  }
});
function parseCommitResult(stdOut) {
  const result = {
    author: null,
    branch: "",
    commit: "",
    root: false,
    summary: {
      changes: 0,
      insertions: 0,
      deletions: 0
    }
  };
  return parseStringResponse(result, parsers, stdOut);
}
var parsers;
var init_parse_commit = __esm({
  "src/lib/parsers/parse-commit.ts"() {
    init_utils();
    parsers = [
      new LineParser(/^\[([^\s]+)( \([^)]+\))? ([^\]]+)/, (result, [branch, root, commit]) => {
        result.branch = branch;
        result.commit = commit;
        result.root = !!root;
      }),
      new LineParser(/\s*Author:\s(.+)/i, (result, [author]) => {
        const parts = author.split("<");
        const email = parts.pop();
        if (!email || !email.includes("@")) {
          return;
        }
        result.author = {
          email: email.substr(0, email.length - 1),
          name: parts.join("<").trim()
        };
      }),
      new LineParser(
        /(\d+)[^,]*(?:,\s*(\d+)[^,]*)(?:,\s*(\d+))/g,
        (result, [changes, insertions, deletions]) => {
          result.summary.changes = parseInt(changes, 10) || 0;
          result.summary.insertions = parseInt(insertions, 10) || 0;
          result.summary.deletions = parseInt(deletions, 10) || 0;
        }
      ),
      new LineParser(
        /^(\d+)[^,]*(?:,\s*(\d+)[^(]+\(([+-]))?/,
        (result, [changes, lines, direction]) => {
          result.summary.changes = parseInt(changes, 10) || 0;
          const count = parseInt(lines, 10) || 0;
          if (direction === "-") {
            result.summary.deletions = count;
          } else if (direction === "+") {
            result.summary.insertions = count;
          }
        }
      )
    ];
  }
});
function commitTask(message, files, customArgs) {
  const commands = [
    "-c",
    "core.abbrev=40",
    "commit",
    ...prefixedArray(message, "-m"),
    ...files,
    ...customArgs
  ];
  return {
    commands,
    format: "utf-8",
    parser: parseCommitResult
  };
}
function commit_default() {
  return {
    commit(message, ...rest) {
      const next = trailingFunctionArgument(arguments);
      const task = rejectDeprecatedSignatures(message) || commitTask(
        asArray(message),
        asArray(filterType(rest[0], filterStringOrStringArray, [])),
        [
          ...asStringArray(filterType(rest[1], filterArray, [])),
          ...getTrailingOptions(arguments, 0, true)
        ]
      );
      return this._runTask(task, next);
    }
  };
  function rejectDeprecatedSignatures(message) {
    return !filterStringOrStringArray(message) && configurationErrorTask(
      `git.commit: requires the commit message to be supplied as a string/string[]`
    );
  }
}
var init_commit = __esm({
  "src/lib/tasks/commit.ts"() {
    init_parse_commit();
    init_utils();
    init_task();
  }
});
function first_commit_default() {
  return {
    firstCommit() {
      return this._runTask(
        straightThroughStringTask(["rev-list", "--max-parents=0", "HEAD"], true),
        trailingFunctionArgument(arguments)
      );
    }
  };
}
var init_first_commit = __esm({
  "src/lib/tasks/first-commit.ts"() {
    init_utils();
    init_task();
  }
});
function hashObjectTask(filePath, write) {
  const commands = ["hash-object", filePath];
  if (write) {
    commands.push("-w");
  }
  return straightThroughStringTask(commands, true);
}
var init_hash_object = __esm({
  "src/lib/tasks/hash-object.ts"() {
    init_task();
  }
});
function parseInit(bare, path2, text) {
  const response = String(text).trim();
  let result;
  if (result = initResponseRegex.exec(response)) {
    return new InitSummary(bare, path2, false, result[1]);
  }
  if (result = reInitResponseRegex.exec(response)) {
    return new InitSummary(bare, path2, true, result[1]);
  }
  let gitDir = "";
  const tokens = response.split(" ");
  while (tokens.length) {
    const token = tokens.shift();
    if (token === "in") {
      gitDir = tokens.join(" ");
      break;
    }
  }
  return new InitSummary(bare, path2, /^re/i.test(response), gitDir);
}
var InitSummary, initResponseRegex, reInitResponseRegex;
var init_InitSummary = __esm({
  "src/lib/responses/InitSummary.ts"() {
    InitSummary = class {
      constructor(bare, path2, existing, gitDir) {
        this.bare = bare;
        this.path = path2;
        this.existing = existing;
        this.gitDir = gitDir;
      }
    };
    initResponseRegex = /^Init.+ repository in (.+)$/;
    reInitResponseRegex = /^Rein.+ in (.+)$/;
  }
});
function hasBareCommand(command) {
  return command.includes(bareCommand);
}
function initTask(bare = false, path2, customArgs) {
  const commands = ["init", ...customArgs];
  if (bare && !hasBareCommand(commands)) {
    commands.splice(1, 0, bareCommand);
  }
  return {
    commands,
    format: "utf-8",
    parser(text) {
      return parseInit(commands.includes("--bare"), path2, text);
    }
  };
}
var bareCommand;
var init_init = __esm({
  "src/lib/tasks/init.ts"() {
    init_InitSummary();
    bareCommand = "--bare";
  }
});
function logFormatFromCommand(customArgs) {
  for (let i2 = 0; i2 < customArgs.length; i2++) {
    const format = logFormatRegex.exec(customArgs[i2]);
    if (format) {
      return `--${format[1]}`;
    }
  }
  return "";
}
function isLogFormat(customArg) {
  return logFormatRegex.test(customArg);
}
var logFormatRegex;
var init_log_format = __esm({
  "src/lib/args/log-format.ts"() {
    logFormatRegex = /^--(stat|numstat|name-only|name-status)(=|$)/;
  }
});
var DiffSummary;
var init_DiffSummary = __esm({
  "src/lib/responses/DiffSummary.ts"() {
    DiffSummary = class {
      constructor() {
        this.changed = 0;
        this.deletions = 0;
        this.insertions = 0;
        this.files = [];
      }
    };
  }
});
function getDiffParser(format = "") {
  const parser4 = diffSummaryParsers[format];
  return (stdOut) => parseStringResponse(new DiffSummary(), parser4, stdOut, false);
}
var statParser, numStatParser, nameOnlyParser, nameStatusParser, diffSummaryParsers;
var init_parse_diff_summary = __esm({
  "src/lib/parsers/parse-diff-summary.ts"() {
    init_log_format();
    init_DiffSummary();
    init_diff_name_status();
    init_utils();
    statParser = [
      new LineParser(
        /^(.+)\s+\|\s+(\d+)(\s+[+\-]+)?$/,
        (result, [file, changes, alterations = ""]) => {
          result.files.push({
            file: file.trim(),
            changes: asNumber(changes),
            insertions: alterations.replace(/[^+]/g, "").length,
            deletions: alterations.replace(/[^-]/g, "").length,
            binary: false
          });
        }
      ),
      new LineParser(
        /^(.+) \|\s+Bin ([0-9.]+) -> ([0-9.]+) ([a-z]+)/,
        (result, [file, before, after]) => {
          result.files.push({
            file: file.trim(),
            before: asNumber(before),
            after: asNumber(after),
            binary: true
          });
        }
      ),
      new LineParser(
        /(\d+) files? changed\s*((?:, \d+ [^,]+){0,2})/,
        (result, [changed, summary]) => {
          const inserted = /(\d+) i/.exec(summary);
          const deleted = /(\d+) d/.exec(summary);
          result.changed = asNumber(changed);
          result.insertions = asNumber(inserted == null ? void 0 : inserted[1]);
          result.deletions = asNumber(deleted == null ? void 0 : deleted[1]);
        }
      )
    ];
    numStatParser = [
      new LineParser(
        /(\d+)\t(\d+)\t(.+)$/,
        (result, [changesInsert, changesDelete, file]) => {
          const insertions = asNumber(changesInsert);
          const deletions = asNumber(changesDelete);
          result.changed++;
          result.insertions += insertions;
          result.deletions += deletions;
          result.files.push({
            file,
            changes: insertions + deletions,
            insertions,
            deletions,
            binary: false
          });
        }
      ),
      new LineParser(/-\t-\t(.+)$/, (result, [file]) => {
        result.changed++;
        result.files.push({
          file,
          after: 0,
          before: 0,
          binary: true
        });
      })
    ];
    nameOnlyParser = [
      new LineParser(/(.+)$/, (result, [file]) => {
        result.changed++;
        result.files.push({
          file,
          changes: 0,
          insertions: 0,
          deletions: 0,
          binary: false
        });
      })
    ];
    nameStatusParser = [
      new LineParser(
        /([ACDMRTUXB])([0-9]{0,3})\t(.[^\t]*)(\t(.[^\t]*))?$/,
        (result, [status, similarity, from, _to, to]) => {
          result.changed++;
          result.files.push({
            file: to ?? from,
            changes: 0,
            insertions: 0,
            deletions: 0,
            binary: false,
            status: orVoid(isDiffNameStatus(status) && status),
            from: orVoid(!!to && from !== to && from),
            similarity: asNumber(similarity)
          });
        }
      )
    ];
    diffSummaryParsers = {
      [
        ""
        /* NONE */
      ]: statParser,
      [
        "--stat"
        /* STAT */
      ]: statParser,
      [
        "--numstat"
        /* NUM_STAT */
      ]: numStatParser,
      [
        "--name-status"
        /* NAME_STATUS */
      ]: nameStatusParser,
      [
        "--name-only"
        /* NAME_ONLY */
      ]: nameOnlyParser
    };
  }
});
function lineBuilder(tokens, fields) {
  return fields.reduce(
    (line, field, index) => {
      line[field] = tokens[index] || "";
      return line;
    },
    /* @__PURE__ */ Object.create({ diff: null })
  );
}
function createListLogSummaryParser(splitter = SPLITTER, fields = defaultFieldNames, logFormat = "") {
  const parseDiffResult = getDiffParser(logFormat);
  return function(stdOut) {
    const all = toLinesWithContent(
      stdOut.trim(),
      false,
      START_BOUNDARY
    ).map(function(item) {
      const lineDetail = item.split(COMMIT_BOUNDARY);
      const listLogLine = lineBuilder(lineDetail[0].split(splitter), fields);
      if (lineDetail.length > 1 && !!lineDetail[1].trim()) {
        listLogLine.diff = parseDiffResult(lineDetail[1]);
      }
      return listLogLine;
    });
    return {
      all,
      latest: all.length && all[0] || null,
      total: all.length
    };
  };
}
var START_BOUNDARY, COMMIT_BOUNDARY, SPLITTER, defaultFieldNames;
var init_parse_list_log_summary = __esm({
  "src/lib/parsers/parse-list-log-summary.ts"() {
    init_utils();
    init_parse_diff_summary();
    init_log_format();
    START_BOUNDARY = "òòòòòò ";
    COMMIT_BOUNDARY = " òò";
    SPLITTER = " ò ";
    defaultFieldNames = ["hash", "date", "message", "refs", "author_name", "author_email"];
  }
});
var diff_exports = {};
__export(diff_exports, {
  diffSummaryTask: () => diffSummaryTask,
  validateLogFormatConfig: () => validateLogFormatConfig
});
function diffSummaryTask(customArgs) {
  let logFormat = logFormatFromCommand(customArgs);
  const commands = ["diff"];
  if (logFormat === "") {
    logFormat = "--stat";
    commands.push("--stat=4096");
  }
  commands.push(...customArgs);
  return validateLogFormatConfig(commands) || {
    commands,
    format: "utf-8",
    parser: getDiffParser(logFormat)
  };
}
function validateLogFormatConfig(customArgs) {
  const flags = customArgs.filter(isLogFormat);
  if (flags.length > 1) {
    return configurationErrorTask(
      `Summary flags are mutually exclusive - pick one of ${flags.join(",")}`
    );
  }
  if (flags.length && customArgs.includes("-z")) {
    return configurationErrorTask(
      `Summary flag ${flags} parsing is not compatible with null termination option '-z'`
    );
  }
}
var init_diff = __esm({
  "src/lib/tasks/diff.ts"() {
    init_log_format();
    init_parse_diff_summary();
    init_task();
  }
});
function prettyFormat(format, splitter) {
  const fields = [];
  const formatStr = [];
  Object.keys(format).forEach((field) => {
    fields.push(field);
    formatStr.push(String(format[field]));
  });
  return [fields, formatStr.join(splitter)];
}
function userOptions(input) {
  return Object.keys(input).reduce((out, key) => {
    if (!(key in excludeOptions)) {
      out[key] = input[key];
    }
    return out;
  }, {});
}
function parseLogOptions(opt = {}, customArgs = []) {
  const splitter = filterType(opt.splitter, filterString, SPLITTER);
  const format = filterPlainObject(opt.format) ? opt.format : {
    hash: "%H",
    date: opt.strictDate === false ? "%ai" : "%aI",
    message: "%s",
    refs: "%D",
    body: opt.multiLine ? "%B" : "%b",
    author_name: opt.mailMap !== false ? "%aN" : "%an",
    author_email: opt.mailMap !== false ? "%aE" : "%ae"
  };
  const [fields, formatStr] = prettyFormat(format, splitter);
  const suffix = [];
  const command = [
    `--pretty=format:${START_BOUNDARY}${formatStr}${COMMIT_BOUNDARY}`,
    ...customArgs
  ];
  const maxCount = opt.n || opt["max-count"] || opt.maxCount;
  if (maxCount) {
    command.push(`--max-count=${maxCount}`);
  }
  if (opt.from || opt.to) {
    const rangeOperator = opt.symmetric !== false ? "..." : "..";
    suffix.push(`${opt.from || ""}${rangeOperator}${opt.to || ""}`);
  }
  if (filterString(opt.file)) {
    command.push("--follow", c$1(opt.file));
  }
  appendTaskOptions(userOptions(opt), command);
  return {
    fields,
    splitter,
    commands: [...command, ...suffix]
  };
}
function logTask(splitter, fields, customArgs) {
  const parser4 = createListLogSummaryParser(splitter, fields, logFormatFromCommand(customArgs));
  return {
    commands: ["log", ...customArgs],
    format: "utf-8",
    parser: parser4
  };
}
function log_default() {
  return {
    log(...rest) {
      const next = trailingFunctionArgument(arguments);
      const options = parseLogOptions(
        trailingOptionsArgument(arguments),
        asStringArray(filterType(arguments[0], filterArray, []))
      );
      const task = rejectDeprecatedSignatures(...rest) || validateLogFormatConfig(options.commands) || createLogTask(options);
      return this._runTask(task, next);
    }
  };
  function createLogTask(options) {
    return logTask(options.splitter, options.fields, options.commands);
  }
  function rejectDeprecatedSignatures(from, to) {
    return filterString(from) && filterString(to) && configurationErrorTask(
      `git.log(string, string) should be replaced with git.log({ from: string, to: string })`
    );
  }
}
var excludeOptions;
var init_log = __esm({
  "src/lib/tasks/log.ts"() {
    init_log_format();
    init_parse_list_log_summary();
    init_utils();
    init_task();
    init_diff();
    excludeOptions = /* @__PURE__ */ ((excludeOptions2) => {
      excludeOptions2[excludeOptions2["--pretty"] = 0] = "--pretty";
      excludeOptions2[excludeOptions2["max-count"] = 1] = "max-count";
      excludeOptions2[excludeOptions2["maxCount"] = 2] = "maxCount";
      excludeOptions2[excludeOptions2["n"] = 3] = "n";
      excludeOptions2[excludeOptions2["file"] = 4] = "file";
      excludeOptions2[excludeOptions2["format"] = 5] = "format";
      excludeOptions2[excludeOptions2["from"] = 6] = "from";
      excludeOptions2[excludeOptions2["to"] = 7] = "to";
      excludeOptions2[excludeOptions2["splitter"] = 8] = "splitter";
      excludeOptions2[excludeOptions2["symmetric"] = 9] = "symmetric";
      excludeOptions2[excludeOptions2["mailMap"] = 10] = "mailMap";
      excludeOptions2[excludeOptions2["multiLine"] = 11] = "multiLine";
      excludeOptions2[excludeOptions2["strictDate"] = 12] = "strictDate";
      return excludeOptions2;
    })(excludeOptions || {});
  }
});
var MergeSummaryConflict, MergeSummaryDetail;
var init_MergeSummary = __esm({
  "src/lib/responses/MergeSummary.ts"() {
    MergeSummaryConflict = class {
      constructor(reason, file = null, meta) {
        this.reason = reason;
        this.file = file;
        this.meta = meta;
      }
      toString() {
        return `${this.file}:${this.reason}`;
      }
    };
    MergeSummaryDetail = class {
      constructor() {
        this.conflicts = [];
        this.merges = [];
        this.result = "success";
      }
      get failed() {
        return this.conflicts.length > 0;
      }
      get reason() {
        return this.result;
      }
      toString() {
        if (this.conflicts.length) {
          return `CONFLICTS: ${this.conflicts.join(", ")}`;
        }
        return "OK";
      }
    };
  }
});
var PullSummary, PullFailedSummary;
var init_PullSummary = __esm({
  "src/lib/responses/PullSummary.ts"() {
    PullSummary = class {
      constructor() {
        this.remoteMessages = {
          all: []
        };
        this.created = [];
        this.deleted = [];
        this.files = [];
        this.deletions = {};
        this.insertions = {};
        this.summary = {
          changes: 0,
          deletions: 0,
          insertions: 0
        };
      }
    };
    PullFailedSummary = class {
      constructor() {
        this.remote = "";
        this.hash = {
          local: "",
          remote: ""
        };
        this.branch = {
          local: "",
          remote: ""
        };
        this.message = "";
      }
      toString() {
        return this.message;
      }
    };
  }
});
function objectEnumerationResult(remoteMessages) {
  return remoteMessages.objects = remoteMessages.objects || {
    compressing: 0,
    counting: 0,
    enumerating: 0,
    packReused: 0,
    reused: { count: 0, delta: 0 },
    total: { count: 0, delta: 0 }
  };
}
function asObjectCount(source) {
  const count = /^\s*(\d+)/.exec(source);
  const delta = /delta (\d+)/i.exec(source);
  return {
    count: asNumber(count && count[1] || "0"),
    delta: asNumber(delta && delta[1] || "0")
  };
}
var remoteMessagesObjectParsers;
var init_parse_remote_objects = __esm({
  "src/lib/parsers/parse-remote-objects.ts"() {
    init_utils();
    remoteMessagesObjectParsers = [
      new RemoteLineParser(
        /^remote:\s*(enumerating|counting|compressing) objects: (\d+),/i,
        (result, [action, count]) => {
          const key = action.toLowerCase();
          const enumeration = objectEnumerationResult(result.remoteMessages);
          Object.assign(enumeration, { [key]: asNumber(count) });
        }
      ),
      new RemoteLineParser(
        /^remote:\s*(enumerating|counting|compressing) objects: \d+% \(\d+\/(\d+)\),/i,
        (result, [action, count]) => {
          const key = action.toLowerCase();
          const enumeration = objectEnumerationResult(result.remoteMessages);
          Object.assign(enumeration, { [key]: asNumber(count) });
        }
      ),
      new RemoteLineParser(
        /total ([^,]+), reused ([^,]+), pack-reused (\d+)/i,
        (result, [total, reused, packReused]) => {
          const objects = objectEnumerationResult(result.remoteMessages);
          objects.total = asObjectCount(total);
          objects.reused = asObjectCount(reused);
          objects.packReused = asNumber(packReused);
        }
      )
    ];
  }
});
function parseRemoteMessages(_stdOut, stdErr) {
  return parseStringResponse({ remoteMessages: new RemoteMessageSummary() }, parsers2, stdErr);
}
var parsers2, RemoteMessageSummary;
var init_parse_remote_messages = __esm({
  "src/lib/parsers/parse-remote-messages.ts"() {
    init_utils();
    init_parse_remote_objects();
    parsers2 = [
      new RemoteLineParser(/^remote:\s*(.+)$/, (result, [text]) => {
        result.remoteMessages.all.push(text.trim());
        return false;
      }),
      ...remoteMessagesObjectParsers,
      new RemoteLineParser(
        [/create a (?:pull|merge) request/i, /\s(https?:\/\/\S+)$/],
        (result, [pullRequestUrl]) => {
          result.remoteMessages.pullRequestUrl = pullRequestUrl;
        }
      ),
      new RemoteLineParser(
        [/found (\d+) vulnerabilities.+\(([^)]+)\)/i, /\s(https?:\/\/\S+)$/],
        (result, [count, summary, url]) => {
          result.remoteMessages.vulnerabilities = {
            count: asNumber(count),
            summary,
            url
          };
        }
      )
    ];
    RemoteMessageSummary = class {
      constructor() {
        this.all = [];
      }
    };
  }
});
function parsePullErrorResult(stdOut, stdErr) {
  const pullError = parseStringResponse(new PullFailedSummary(), errorParsers, [stdOut, stdErr]);
  return pullError.message && pullError;
}
var FILE_UPDATE_REGEX, SUMMARY_REGEX, ACTION_REGEX, parsers3, errorParsers, parsePullDetail, parsePullResult;
var init_parse_pull = __esm({
  "src/lib/parsers/parse-pull.ts"() {
    init_PullSummary();
    init_utils();
    init_parse_remote_messages();
    FILE_UPDATE_REGEX = /^\s*(.+?)\s+\|\s+\d+\s*(\+*)(-*)/;
    SUMMARY_REGEX = /(\d+)\D+((\d+)\D+\(\+\))?(\D+(\d+)\D+\(-\))?/;
    ACTION_REGEX = /^(create|delete) mode \d+ (.+)/;
    parsers3 = [
      new LineParser(FILE_UPDATE_REGEX, (result, [file, insertions, deletions]) => {
        result.files.push(file);
        if (insertions) {
          result.insertions[file] = insertions.length;
        }
        if (deletions) {
          result.deletions[file] = deletions.length;
        }
      }),
      new LineParser(SUMMARY_REGEX, (result, [changes, , insertions, , deletions]) => {
        if (insertions !== void 0 || deletions !== void 0) {
          result.summary.changes = +changes || 0;
          result.summary.insertions = +insertions || 0;
          result.summary.deletions = +deletions || 0;
          return true;
        }
        return false;
      }),
      new LineParser(ACTION_REGEX, (result, [action, file]) => {
        append(result.files, file);
        append(action === "create" ? result.created : result.deleted, file);
      })
    ];
    errorParsers = [
      new LineParser(/^from\s(.+)$/i, (result, [remote]) => void (result.remote = remote)),
      new LineParser(/^fatal:\s(.+)$/, (result, [message]) => void (result.message = message)),
      new LineParser(
        /([a-z0-9]+)\.\.([a-z0-9]+)\s+(\S+)\s+->\s+(\S+)$/,
        (result, [hashLocal, hashRemote, branchLocal, branchRemote]) => {
          result.branch.local = branchLocal;
          result.hash.local = hashLocal;
          result.branch.remote = branchRemote;
          result.hash.remote = hashRemote;
        }
      )
    ];
    parsePullDetail = (stdOut, stdErr) => {
      return parseStringResponse(new PullSummary(), parsers3, [stdOut, stdErr]);
    };
    parsePullResult = (stdOut, stdErr) => {
      return Object.assign(
        new PullSummary(),
        parsePullDetail(stdOut, stdErr),
        parseRemoteMessages(stdOut, stdErr)
      );
    };
  }
});
var parsers4, parseMergeResult, parseMergeDetail;
var init_parse_merge = __esm({
  "src/lib/parsers/parse-merge.ts"() {
    init_MergeSummary();
    init_utils();
    init_parse_pull();
    parsers4 = [
      new LineParser(/^Auto-merging\s+(.+)$/, (summary, [autoMerge]) => {
        summary.merges.push(autoMerge);
      }),
      new LineParser(/^CONFLICT\s+\((.+)\): Merge conflict in (.+)$/, (summary, [reason, file]) => {
        summary.conflicts.push(new MergeSummaryConflict(reason, file));
      }),
      new LineParser(
        /^CONFLICT\s+\((.+\/delete)\): (.+) deleted in (.+) and/,
        (summary, [reason, file, deleteRef]) => {
          summary.conflicts.push(new MergeSummaryConflict(reason, file, { deleteRef }));
        }
      ),
      new LineParser(/^CONFLICT\s+\((.+)\):/, (summary, [reason]) => {
        summary.conflicts.push(new MergeSummaryConflict(reason, null));
      }),
      new LineParser(/^Automatic merge failed;\s+(.+)$/, (summary, [result]) => {
        summary.result = result;
      })
    ];
    parseMergeResult = (stdOut, stdErr) => {
      return Object.assign(parseMergeDetail(stdOut, stdErr), parsePullResult(stdOut, stdErr));
    };
    parseMergeDetail = (stdOut) => {
      return parseStringResponse(new MergeSummaryDetail(), parsers4, stdOut);
    };
  }
});
function mergeTask(customArgs) {
  if (!customArgs.length) {
    return configurationErrorTask("Git.merge requires at least one option");
  }
  return {
    commands: ["merge", ...customArgs],
    format: "utf-8",
    parser(stdOut, stdErr) {
      const merge = parseMergeResult(stdOut, stdErr);
      if (merge.failed) {
        throw new GitResponseError(merge);
      }
      return merge;
    }
  };
}
var init_merge = __esm({
  "src/lib/tasks/merge.ts"() {
    init_git_response_error();
    init_parse_merge();
    init_task();
  }
});
function pushResultPushedItem(local, remote, status) {
  const deleted = status.includes("deleted");
  const tag = status.includes("tag") || /^refs\/tags/.test(local);
  const alreadyUpdated = !status.includes("new");
  return {
    deleted,
    tag,
    branch: !tag,
    new: !alreadyUpdated,
    alreadyUpdated,
    local,
    remote
  };
}
var parsers5, parsePushResult, parsePushDetail;
var init_parse_push = __esm({
  "src/lib/parsers/parse-push.ts"() {
    init_utils();
    init_parse_remote_messages();
    parsers5 = [
      new LineParser(/^Pushing to (.+)$/, (result, [repo]) => {
        result.repo = repo;
      }),
      new LineParser(/^updating local tracking ref '(.+)'/, (result, [local]) => {
        result.ref = {
          ...result.ref || {},
          local
        };
      }),
      new LineParser(/^[=*-]\s+([^:]+):(\S+)\s+\[(.+)]$/, (result, [local, remote, type]) => {
        result.pushed.push(pushResultPushedItem(local, remote, type));
      }),
      new LineParser(
        /^Branch '([^']+)' set up to track remote branch '([^']+)' from '([^']+)'/,
        (result, [local, remote, remoteName]) => {
          result.branch = {
            ...result.branch || {},
            local,
            remote,
            remoteName
          };
        }
      ),
      new LineParser(
        /^([^:]+):(\S+)\s+([a-z0-9]+)\.\.([a-z0-9]+)$/,
        (result, [local, remote, from, to]) => {
          result.update = {
            head: {
              local,
              remote
            },
            hash: {
              from,
              to
            }
          };
        }
      )
    ];
    parsePushResult = (stdOut, stdErr) => {
      const pushDetail = parsePushDetail(stdOut, stdErr);
      const responseDetail = parseRemoteMessages(stdOut, stdErr);
      return {
        ...pushDetail,
        ...responseDetail
      };
    };
    parsePushDetail = (stdOut, stdErr) => {
      return parseStringResponse({ pushed: [] }, parsers5, [stdOut, stdErr]);
    };
  }
});
var push_exports = {};
__export(push_exports, {
  pushTagsTask: () => pushTagsTask,
  pushTask: () => pushTask
});
function pushTagsTask(ref = {}, customArgs) {
  append(customArgs, "--tags");
  return pushTask(ref, customArgs);
}
function pushTask(ref = {}, customArgs) {
  const commands = ["push", ...customArgs];
  if (ref.branch) {
    commands.splice(1, 0, ref.branch);
  }
  if (ref.remote) {
    commands.splice(1, 0, ref.remote);
  }
  remove(commands, "-v");
  append(commands, "--verbose");
  append(commands, "--porcelain");
  return {
    commands,
    format: "utf-8",
    parser: parsePushResult
  };
}
var init_push = __esm({
  "src/lib/tasks/push.ts"() {
    init_parse_push();
    init_utils();
  }
});
function show_default() {
  return {
    showBuffer() {
      const commands = ["show", ...getTrailingOptions(arguments, 1)];
      if (!commands.includes("--binary")) {
        commands.splice(1, 0, "--binary");
      }
      return this._runTask(
        straightThroughBufferTask(commands),
        trailingFunctionArgument(arguments)
      );
    },
    show() {
      const commands = ["show", ...getTrailingOptions(arguments, 1)];
      return this._runTask(
        straightThroughStringTask(commands),
        trailingFunctionArgument(arguments)
      );
    }
  };
}
var init_show = __esm({
  "src/lib/tasks/show.ts"() {
    init_utils();
    init_task();
  }
});
var fromPathRegex, FileStatusSummary;
var init_FileStatusSummary = __esm({
  "src/lib/responses/FileStatusSummary.ts"() {
    fromPathRegex = /^(.+)\0(.+)$/;
    FileStatusSummary = class {
      constructor(path2, index, working_dir) {
        this.path = path2;
        this.index = index;
        this.working_dir = working_dir;
        if (index === "R" || working_dir === "R") {
          const detail = fromPathRegex.exec(path2) || [null, path2, path2];
          this.from = detail[2] || "";
          this.path = detail[1] || "";
        }
      }
    };
  }
});
function renamedFile(line) {
  const [to, from] = line.split(NULL);
  return {
    from: from || to,
    to
  };
}
function parser3(indexX, indexY, handler) {
  return [`${indexX}${indexY}`, handler];
}
function conflicts(indexX, ...indexY) {
  return indexY.map((y2) => parser3(indexX, y2, (result, file) => result.conflicted.push(file)));
}
function splitLine(result, lineStr) {
  const trimmed2 = lineStr.trim();
  switch (" ") {
    case trimmed2.charAt(2):
      return data(trimmed2.charAt(0), trimmed2.charAt(1), trimmed2.slice(3));
    case trimmed2.charAt(1):
      return data(" ", trimmed2.charAt(0), trimmed2.slice(2));
    default:
      return;
  }
  function data(index, workingDir, path2) {
    const raw = `${index}${workingDir}`;
    const handler = parsers6.get(raw);
    if (handler) {
      handler(result, path2);
    }
    if (raw !== "##" && raw !== "!!") {
      result.files.push(new FileStatusSummary(path2, index, workingDir));
    }
  }
}
var StatusSummary, parsers6, parseStatusSummary;
var init_StatusSummary = __esm({
  "src/lib/responses/StatusSummary.ts"() {
    init_utils();
    init_FileStatusSummary();
    StatusSummary = class {
      constructor() {
        this.not_added = [];
        this.conflicted = [];
        this.created = [];
        this.deleted = [];
        this.ignored = void 0;
        this.modified = [];
        this.renamed = [];
        this.files = [];
        this.staged = [];
        this.ahead = 0;
        this.behind = 0;
        this.current = null;
        this.tracking = null;
        this.detached = false;
        this.isClean = () => {
          return !this.files.length;
        };
      }
    };
    parsers6 = new Map([
      parser3(
        " ",
        "A",
        (result, file) => result.created.push(file)
      ),
      parser3(
        " ",
        "D",
        (result, file) => result.deleted.push(file)
      ),
      parser3(
        " ",
        "M",
        (result, file) => result.modified.push(file)
      ),
      parser3("A", " ", (result, file) => {
        result.created.push(file);
        result.staged.push(file);
      }),
      parser3("A", "M", (result, file) => {
        result.created.push(file);
        result.staged.push(file);
        result.modified.push(file);
      }),
      parser3("D", " ", (result, file) => {
        result.deleted.push(file);
        result.staged.push(file);
      }),
      parser3("M", " ", (result, file) => {
        result.modified.push(file);
        result.staged.push(file);
      }),
      parser3("M", "M", (result, file) => {
        result.modified.push(file);
        result.staged.push(file);
      }),
      parser3("R", " ", (result, file) => {
        result.renamed.push(renamedFile(file));
      }),
      parser3("R", "M", (result, file) => {
        const renamed = renamedFile(file);
        result.renamed.push(renamed);
        result.modified.push(renamed.to);
      }),
      parser3("!", "!", (_result, _file) => {
        (_result.ignored = _result.ignored || []).push(_file);
      }),
      parser3(
        "?",
        "?",
        (result, file) => result.not_added.push(file)
      ),
      ...conflicts(
        "A",
        "A",
        "U"
        /* UNMERGED */
      ),
      ...conflicts(
        "D",
        "D",
        "U"
        /* UNMERGED */
      ),
      ...conflicts(
        "U",
        "A",
        "D",
        "U"
        /* UNMERGED */
      ),
      [
        "##",
        (result, line) => {
          const aheadReg = /ahead (\d+)/;
          const behindReg = /behind (\d+)/;
          const currentReg = /^(.+?(?=(?:\.{3}|\s|$)))/;
          const trackingReg = /\.{3}(\S*)/;
          const onEmptyBranchReg = /\son\s(\S+?)(?=\.{3}|$)/;
          let regexResult = aheadReg.exec(line);
          result.ahead = regexResult && +regexResult[1] || 0;
          regexResult = behindReg.exec(line);
          result.behind = regexResult && +regexResult[1] || 0;
          regexResult = currentReg.exec(line);
          result.current = filterType(regexResult == null ? void 0 : regexResult[1], filterString, null);
          regexResult = trackingReg.exec(line);
          result.tracking = filterType(regexResult == null ? void 0 : regexResult[1], filterString, null);
          regexResult = onEmptyBranchReg.exec(line);
          if (regexResult) {
            result.current = filterType(regexResult == null ? void 0 : regexResult[1], filterString, result.current);
          }
          result.detached = /\(no branch\)/.test(line);
        }
      ]
    ]);
    parseStatusSummary = function(text) {
      const lines = text.split(NULL);
      const status = new StatusSummary();
      for (let i2 = 0, l = lines.length; i2 < l; ) {
        let line = lines[i2++].trim();
        if (!line) {
          continue;
        }
        if (line.charAt(0) === "R") {
          line += NULL + (lines[i2++] || "");
        }
        splitLine(status, line);
      }
      return status;
    };
  }
});
function statusTask(customArgs) {
  const commands = [
    "status",
    "--porcelain",
    "-b",
    "-u",
    "--null",
    ...customArgs.filter((arg) => !ignoredOptions.includes(arg))
  ];
  return {
    format: "utf-8",
    commands,
    parser(text) {
      return parseStatusSummary(text);
    }
  };
}
var ignoredOptions;
var init_status = __esm({
  "src/lib/tasks/status.ts"() {
    init_StatusSummary();
    ignoredOptions = ["--null", "-z"];
  }
});
function versionResponse(major = 0, minor = 0, patch = 0, agent = "", installed = true) {
  return Object.defineProperty(
    {
      major,
      minor,
      patch,
      agent,
      installed
    },
    "toString",
    {
      value() {
        return `${this.major}.${this.minor}.${this.patch}`;
      },
      configurable: false,
      enumerable: false
    }
  );
}
function notInstalledResponse() {
  return versionResponse(0, 0, 0, "", false);
}
function version_default() {
  return {
    version() {
      return this._runTask({
        commands: ["--version"],
        format: "utf-8",
        parser: versionParser,
        onError(result, error, done, fail) {
          if (result.exitCode === -2) {
            return done(Buffer.from(NOT_INSTALLED));
          }
          fail(error);
        }
      });
    }
  };
}
function versionParser(stdOut) {
  if (stdOut === NOT_INSTALLED) {
    return notInstalledResponse();
  }
  return parseStringResponse(versionResponse(0, 0, 0, stdOut), parsers7, stdOut);
}
var NOT_INSTALLED, parsers7;
var init_version = __esm({
  "src/lib/tasks/version.ts"() {
    init_utils();
    NOT_INSTALLED = "installed=false";
    parsers7 = [
      new LineParser(
        /version (\d+)\.(\d+)\.(\d+)(?:\s*\((.+)\))?/,
        (result, [major, minor, patch, agent = ""]) => {
          Object.assign(
            result,
            versionResponse(asNumber(major), asNumber(minor), asNumber(patch), agent)
          );
        }
      ),
      new LineParser(
        /version (\d+)\.(\d+)\.(\D+)(.+)?$/,
        (result, [major, minor, patch, agent = ""]) => {
          Object.assign(result, versionResponse(asNumber(major), asNumber(minor), patch, agent));
        }
      )
    ];
  }
});
function createCloneTask(api, task, repoPath, ...args) {
  if (!filterString(repoPath)) {
    return configurationErrorTask(`git.${api}() requires a string 'repoPath'`);
  }
  return task(repoPath, filterType(args[0], filterString), getTrailingOptions(arguments));
}
function clone_default() {
  return {
    clone(repo, ...rest) {
      return this._runTask(
        createCloneTask("clone", cloneTask, filterType(repo, filterString), ...rest),
        trailingFunctionArgument(arguments)
      );
    },
    mirror(repo, ...rest) {
      return this._runTask(
        createCloneTask("mirror", cloneMirrorTask, filterType(repo, filterString), ...rest),
        trailingFunctionArgument(arguments)
      );
    }
  };
}
var cloneTask, cloneMirrorTask;
var init_clone = __esm({
  "src/lib/tasks/clone.ts"() {
    init_task();
    init_utils();
    cloneTask = (repo, directory, customArgs) => {
      const commands = ["clone", ...customArgs];
      filterString(repo) && commands.push(c$1(repo));
      filterString(directory) && commands.push(c$1(directory));
      return straightThroughStringTask(commands);
    };
    cloneMirrorTask = (repo, directory, customArgs) => {
      append(customArgs, "--mirror");
      return cloneTask(repo, directory, customArgs);
    };
  }
});
var simple_git_api_exports = {};
__export(simple_git_api_exports, {
  SimpleGitApi: () => SimpleGitApi
});
var SimpleGitApi;
var init_simple_git_api = __esm({
  "src/lib/simple-git-api.ts"() {
    init_task_callback();
    init_change_working_directory();
    init_checkout();
    init_count_objects();
    init_commit();
    init_config();
    init_first_commit();
    init_grep();
    init_hash_object();
    init_init();
    init_log();
    init_merge();
    init_push();
    init_show();
    init_status();
    init_task();
    init_version();
    init_utils();
    init_clone();
    SimpleGitApi = class {
      constructor(_executor) {
        this._executor = _executor;
      }
      _runTask(task, then) {
        const chain = this._executor.chain();
        const promise = chain.push(task);
        if (then) {
          taskCallback(task, promise, then);
        }
        return Object.create(this, {
          then: { value: promise.then.bind(promise) },
          catch: { value: promise.catch.bind(promise) },
          _executor: { value: chain }
        });
      }
      add(files) {
        return this._runTask(
          straightThroughStringTask(["add", ...asArray(files)]),
          trailingFunctionArgument(arguments)
        );
      }
      cwd(directory) {
        const next = trailingFunctionArgument(arguments);
        if (typeof directory === "string") {
          return this._runTask(changeWorkingDirectoryTask(directory, this._executor), next);
        }
        if (typeof (directory == null ? void 0 : directory.path) === "string") {
          return this._runTask(
            changeWorkingDirectoryTask(
              directory.path,
              directory.root && this._executor || void 0
            ),
            next
          );
        }
        return this._runTask(
          configurationErrorTask("Git.cwd: workingDirectory must be supplied as a string"),
          next
        );
      }
      hashObject(path2, write) {
        return this._runTask(
          hashObjectTask(path2, write === true),
          trailingFunctionArgument(arguments)
        );
      }
      init(bare) {
        return this._runTask(
          initTask(bare === true, this._executor.cwd, getTrailingOptions(arguments)),
          trailingFunctionArgument(arguments)
        );
      }
      merge() {
        return this._runTask(
          mergeTask(getTrailingOptions(arguments)),
          trailingFunctionArgument(arguments)
        );
      }
      mergeFromTo(remote, branch) {
        if (!(filterString(remote) && filterString(branch))) {
          return this._runTask(
            configurationErrorTask(
              `Git.mergeFromTo requires that the 'remote' and 'branch' arguments are supplied as strings`
            )
          );
        }
        return this._runTask(
          mergeTask([remote, branch, ...getTrailingOptions(arguments)]),
          trailingFunctionArgument(arguments, false)
        );
      }
      outputHandler(handler) {
        this._executor.outputHandler = handler;
        return this;
      }
      push() {
        const task = pushTask(
          {
            remote: filterType(arguments[0], filterString),
            branch: filterType(arguments[1], filterString)
          },
          getTrailingOptions(arguments)
        );
        return this._runTask(task, trailingFunctionArgument(arguments));
      }
      stash() {
        return this._runTask(
          straightThroughStringTask(["stash", ...getTrailingOptions(arguments)]),
          trailingFunctionArgument(arguments)
        );
      }
      status() {
        return this._runTask(
          statusTask(getTrailingOptions(arguments)),
          trailingFunctionArgument(arguments)
        );
      }
    };
    Object.assign(
      SimpleGitApi.prototype,
      checkout_default(),
      clone_default(),
      commit_default(),
      config_default(),
      count_objects_default(),
      first_commit_default(),
      grep_default(),
      log_default(),
      show_default(),
      version_default()
    );
  }
});
var scheduler_exports = {};
__export(scheduler_exports, {
  Scheduler: () => Scheduler
});
var createScheduledTask, Scheduler;
var init_scheduler = __esm({
  "src/lib/runners/scheduler.ts"() {
    init_utils();
    init_git_logger();
    createScheduledTask = /* @__PURE__ */ (() => {
      let id = 0;
      return () => {
        id++;
        const { promise, done } = createDeferred();
        return {
          promise,
          done,
          id
        };
      };
    })();
    Scheduler = class {
      constructor(concurrency = 2) {
        this.concurrency = concurrency;
        this.logger = createLogger("", "scheduler");
        this.pending = [];
        this.running = [];
        this.logger(`Constructed, concurrency=%s`, concurrency);
      }
      schedule() {
        if (!this.pending.length || this.running.length >= this.concurrency) {
          this.logger(
            `Schedule attempt ignored, pending=%s running=%s concurrency=%s`,
            this.pending.length,
            this.running.length,
            this.concurrency
          );
          return;
        }
        const task = append(this.running, this.pending.shift());
        this.logger(`Attempting id=%s`, task.id);
        task.done(() => {
          this.logger(`Completing id=`, task.id);
          remove(this.running, task);
          this.schedule();
        });
      }
      next() {
        const { promise, id } = append(this.pending, createScheduledTask());
        this.logger(`Scheduling id=%s`, id);
        this.schedule();
        return promise;
      }
    };
  }
});
var apply_patch_exports = {};
__export(apply_patch_exports, {
  applyPatchTask: () => applyPatchTask
});
function applyPatchTask(patches, customArgs) {
  return straightThroughStringTask(["apply", ...customArgs, ...patches]);
}
var init_apply_patch = __esm({
  "src/lib/tasks/apply-patch.ts"() {
    init_task();
  }
});
function branchDeletionSuccess(branch, hash) {
  return {
    branch,
    hash,
    success: true
  };
}
function branchDeletionFailure(branch) {
  return {
    branch,
    hash: null,
    success: false
  };
}
var BranchDeletionBatch;
var init_BranchDeleteSummary = __esm({
  "src/lib/responses/BranchDeleteSummary.ts"() {
    BranchDeletionBatch = class {
      constructor() {
        this.all = [];
        this.branches = {};
        this.errors = [];
      }
      get success() {
        return !this.errors.length;
      }
    };
  }
});
function hasBranchDeletionError(data, processExitCode) {
  return processExitCode === 1 && deleteErrorRegex.test(data);
}
var deleteSuccessRegex, deleteErrorRegex, parsers8, parseBranchDeletions;
var init_parse_branch_delete = __esm({
  "src/lib/parsers/parse-branch-delete.ts"() {
    init_BranchDeleteSummary();
    init_utils();
    deleteSuccessRegex = /(\S+)\s+\(\S+\s([^)]+)\)/;
    deleteErrorRegex = /^error[^']+'([^']+)'/m;
    parsers8 = [
      new LineParser(deleteSuccessRegex, (result, [branch, hash]) => {
        const deletion = branchDeletionSuccess(branch, hash);
        result.all.push(deletion);
        result.branches[branch] = deletion;
      }),
      new LineParser(deleteErrorRegex, (result, [branch]) => {
        const deletion = branchDeletionFailure(branch);
        result.errors.push(deletion);
        result.all.push(deletion);
        result.branches[branch] = deletion;
      })
    ];
    parseBranchDeletions = (stdOut, stdErr) => {
      return parseStringResponse(new BranchDeletionBatch(), parsers8, [stdOut, stdErr]);
    };
  }
});
var BranchSummaryResult;
var init_BranchSummary = __esm({
  "src/lib/responses/BranchSummary.ts"() {
    BranchSummaryResult = class {
      constructor() {
        this.all = [];
        this.branches = {};
        this.current = "";
        this.detached = false;
      }
      push(status, detached, name, commit, label) {
        if (status === "*") {
          this.detached = detached;
          this.current = name;
        }
        this.all.push(name);
        this.branches[name] = {
          current: status === "*",
          linkedWorkTree: status === "+",
          name,
          commit,
          label
        };
      }
    };
  }
});
function branchStatus(input) {
  return input ? input.charAt(0) : "";
}
function parseBranchSummary(stdOut, currentOnly = false) {
  return parseStringResponse(
    new BranchSummaryResult(),
    currentOnly ? [currentBranchParser] : parsers9,
    stdOut
  );
}
var parsers9, currentBranchParser;
var init_parse_branch = __esm({
  "src/lib/parsers/parse-branch.ts"() {
    init_BranchSummary();
    init_utils();
    parsers9 = [
      new LineParser(
        /^([*+]\s)?\((?:HEAD )?detached (?:from|at) (\S+)\)\s+([a-z0-9]+)\s(.*)$/,
        (result, [current, name, commit, label]) => {
          result.push(branchStatus(current), true, name, commit, label);
        }
      ),
      new LineParser(
        /^([*+]\s)?(\S+)\s+([a-z0-9]+)\s?(.*)$/s,
        (result, [current, name, commit, label]) => {
          result.push(branchStatus(current), false, name, commit, label);
        }
      )
    ];
    currentBranchParser = new LineParser(/^(\S+)$/s, (result, [name]) => {
      result.push("*", false, name, "", "");
    });
  }
});
var branch_exports = {};
__export(branch_exports, {
  branchLocalTask: () => branchLocalTask,
  branchTask: () => branchTask,
  containsDeleteBranchCommand: () => containsDeleteBranchCommand,
  deleteBranchTask: () => deleteBranchTask,
  deleteBranchesTask: () => deleteBranchesTask
});
function containsDeleteBranchCommand(commands) {
  const deleteCommands = ["-d", "-D", "--delete"];
  return commands.some((command) => deleteCommands.includes(command));
}
function branchTask(customArgs) {
  const isDelete = containsDeleteBranchCommand(customArgs);
  const isCurrentOnly = customArgs.includes("--show-current");
  const commands = ["branch", ...customArgs];
  if (commands.length === 1) {
    commands.push("-a");
  }
  if (!commands.includes("-v")) {
    commands.splice(1, 0, "-v");
  }
  return {
    format: "utf-8",
    commands,
    parser(stdOut, stdErr) {
      if (isDelete) {
        return parseBranchDeletions(stdOut, stdErr).all[0];
      }
      return parseBranchSummary(stdOut, isCurrentOnly);
    }
  };
}
function branchLocalTask() {
  return {
    format: "utf-8",
    commands: ["branch", "-v"],
    parser(stdOut) {
      return parseBranchSummary(stdOut);
    }
  };
}
function deleteBranchesTask(branches, forceDelete = false) {
  return {
    format: "utf-8",
    commands: ["branch", "-v", forceDelete ? "-D" : "-d", ...branches],
    parser(stdOut, stdErr) {
      return parseBranchDeletions(stdOut, stdErr);
    },
    onError({ exitCode, stdOut }, error, done, fail) {
      if (!hasBranchDeletionError(String(error), exitCode)) {
        return fail(error);
      }
      done(stdOut);
    }
  };
}
function deleteBranchTask(branch, forceDelete = false) {
  const task = {
    format: "utf-8",
    commands: ["branch", "-v", forceDelete ? "-D" : "-d", branch],
    parser(stdOut, stdErr) {
      return parseBranchDeletions(stdOut, stdErr).branches[branch];
    },
    onError({ exitCode, stdErr, stdOut }, error, _2, fail) {
      if (!hasBranchDeletionError(String(error), exitCode)) {
        return fail(error);
      }
      throw new GitResponseError(
        task.parser(bufferToString(stdOut), bufferToString(stdErr)),
        String(error)
      );
    }
  };
  return task;
}
var init_branch = __esm({
  "src/lib/tasks/branch.ts"() {
    init_git_response_error();
    init_parse_branch_delete();
    init_parse_branch();
    init_utils();
  }
});
function toPath(input) {
  const path$1 = input.trim().replace(/^["']|["']$/g, "");
  return path$1 && path.normalize(path$1);
}
var parseCheckIgnore;
var init_CheckIgnore = __esm({
  "src/lib/responses/CheckIgnore.ts"() {
    parseCheckIgnore = (text) => {
      return text.split(/\n/g).map(toPath).filter(Boolean);
    };
  }
});
var check_ignore_exports = {};
__export(check_ignore_exports, {
  checkIgnoreTask: () => checkIgnoreTask
});
function checkIgnoreTask(paths) {
  return {
    commands: ["check-ignore", ...paths],
    format: "utf-8",
    parser: parseCheckIgnore
  };
}
var init_check_ignore = __esm({
  "src/lib/tasks/check-ignore.ts"() {
    init_CheckIgnore();
  }
});
function parseFetchResult(stdOut, stdErr) {
  const result = {
    raw: stdOut,
    remote: null,
    branches: [],
    tags: [],
    updated: [],
    deleted: []
  };
  return parseStringResponse(result, parsers10, [stdOut, stdErr]);
}
var parsers10;
var init_parse_fetch = __esm({
  "src/lib/parsers/parse-fetch.ts"() {
    init_utils();
    parsers10 = [
      new LineParser(/From (.+)$/, (result, [remote]) => {
        result.remote = remote;
      }),
      new LineParser(/\* \[new branch]\s+(\S+)\s*-> (.+)$/, (result, [name, tracking]) => {
        result.branches.push({
          name,
          tracking
        });
      }),
      new LineParser(/\* \[new tag]\s+(\S+)\s*-> (.+)$/, (result, [name, tracking]) => {
        result.tags.push({
          name,
          tracking
        });
      }),
      new LineParser(/- \[deleted]\s+\S+\s*-> (.+)$/, (result, [tracking]) => {
        result.deleted.push({
          tracking
        });
      }),
      new LineParser(
        /\s*([^.]+)\.\.(\S+)\s+(\S+)\s*-> (.+)$/,
        (result, [from, to, name, tracking]) => {
          result.updated.push({
            name,
            tracking,
            to,
            from
          });
        }
      )
    ];
  }
});
var fetch_exports = {};
__export(fetch_exports, {
  fetchTask: () => fetchTask
});
function disallowedCommand(command) {
  return /^--upload-pack(=|$)/.test(command);
}
function fetchTask(remote, branch, customArgs) {
  const commands = ["fetch", ...customArgs];
  if (remote && branch) {
    commands.push(remote, branch);
  }
  const banned = commands.find(disallowedCommand);
  if (banned) {
    return configurationErrorTask(`git.fetch: potential exploit argument blocked.`);
  }
  return {
    commands,
    format: "utf-8",
    parser: parseFetchResult
  };
}
var init_fetch = __esm({
  "src/lib/tasks/fetch.ts"() {
    init_parse_fetch();
    init_task();
  }
});
function parseMoveResult(stdOut) {
  return parseStringResponse({ moves: [] }, parsers11, stdOut);
}
var parsers11;
var init_parse_move = __esm({
  "src/lib/parsers/parse-move.ts"() {
    init_utils();
    parsers11 = [
      new LineParser(/^Renaming (.+) to (.+)$/, (result, [from, to]) => {
        result.moves.push({ from, to });
      })
    ];
  }
});
var move_exports = {};
__export(move_exports, {
  moveTask: () => moveTask
});
function moveTask(from, to) {
  return {
    commands: ["mv", "-v", ...asArray(from), to],
    format: "utf-8",
    parser: parseMoveResult
  };
}
var init_move = __esm({
  "src/lib/tasks/move.ts"() {
    init_parse_move();
    init_utils();
  }
});
var pull_exports = {};
__export(pull_exports, {
  pullTask: () => pullTask
});
function pullTask(remote, branch, customArgs) {
  const commands = ["pull", ...customArgs];
  if (remote && branch) {
    commands.splice(1, 0, remote, branch);
  }
  return {
    commands,
    format: "utf-8",
    parser(stdOut, stdErr) {
      return parsePullResult(stdOut, stdErr);
    },
    onError(result, _error, _done, fail) {
      const pullError = parsePullErrorResult(
        bufferToString(result.stdOut),
        bufferToString(result.stdErr)
      );
      if (pullError) {
        return fail(new GitResponseError(pullError));
      }
      fail(_error);
    }
  };
}
var init_pull = __esm({
  "src/lib/tasks/pull.ts"() {
    init_git_response_error();
    init_parse_pull();
    init_utils();
  }
});
function parseGetRemotes(text) {
  const remotes = {};
  forEach(text, ([name]) => remotes[name] = { name });
  return Object.values(remotes);
}
function parseGetRemotesVerbose(text) {
  const remotes = {};
  forEach(text, ([name, url, purpose]) => {
    if (!Object.hasOwn(remotes, name)) {
      remotes[name] = {
        name,
        refs: { fetch: "", push: "" }
      };
    }
    if (purpose && url) {
      remotes[name].refs[purpose.replace(/[^a-z]/g, "")] = url;
    }
  });
  return Object.values(remotes);
}
function forEach(text, handler) {
  forEachLineWithContent(text, (line) => handler(line.split(/\s+/)));
}
var init_GetRemoteSummary = __esm({
  "src/lib/responses/GetRemoteSummary.ts"() {
    init_utils();
  }
});
var remote_exports = {};
__export(remote_exports, {
  addRemoteTask: () => addRemoteTask,
  getRemotesTask: () => getRemotesTask,
  listRemotesTask: () => listRemotesTask,
  remoteTask: () => remoteTask,
  removeRemoteTask: () => removeRemoteTask
});
function addRemoteTask(remoteName, remoteRepo, customArgs) {
  return straightThroughStringTask(["remote", "add", ...customArgs, remoteName, remoteRepo]);
}
function getRemotesTask(verbose) {
  const commands = ["remote"];
  if (verbose) {
    commands.push("-v");
  }
  return {
    commands,
    format: "utf-8",
    parser: verbose ? parseGetRemotesVerbose : parseGetRemotes
  };
}
function listRemotesTask(customArgs) {
  const commands = [...customArgs];
  if (commands[0] !== "ls-remote") {
    commands.unshift("ls-remote");
  }
  return straightThroughStringTask(commands);
}
function remoteTask(customArgs) {
  const commands = [...customArgs];
  if (commands[0] !== "remote") {
    commands.unshift("remote");
  }
  return straightThroughStringTask(commands);
}
function removeRemoteTask(remoteName) {
  return straightThroughStringTask(["remote", "remove", remoteName]);
}
var init_remote = __esm({
  "src/lib/tasks/remote.ts"() {
    init_GetRemoteSummary();
    init_task();
  }
});
var stash_list_exports = {};
__export(stash_list_exports, {
  stashListTask: () => stashListTask
});
function stashListTask(opt = {}, customArgs) {
  const options = parseLogOptions(opt);
  const commands = ["stash", "list", ...options.commands, ...customArgs];
  const parser4 = createListLogSummaryParser(
    options.splitter,
    options.fields,
    logFormatFromCommand(commands)
  );
  return validateLogFormatConfig(commands) || {
    commands,
    format: "utf-8",
    parser: parser4
  };
}
var init_stash_list = __esm({
  "src/lib/tasks/stash-list.ts"() {
    init_log_format();
    init_parse_list_log_summary();
    init_diff();
    init_log();
  }
});
var sub_module_exports = {};
__export(sub_module_exports, {
  addSubModuleTask: () => addSubModuleTask,
  initSubModuleTask: () => initSubModuleTask,
  subModuleTask: () => subModuleTask,
  updateSubModuleTask: () => updateSubModuleTask
});
function addSubModuleTask(repo, path2) {
  return subModuleTask(["add", repo, path2]);
}
function initSubModuleTask(customArgs) {
  return subModuleTask(["init", ...customArgs]);
}
function subModuleTask(customArgs) {
  const commands = [...customArgs];
  if (commands[0] !== "submodule") {
    commands.unshift("submodule");
  }
  return straightThroughStringTask(commands);
}
function updateSubModuleTask(customArgs) {
  return subModuleTask(["update", ...customArgs]);
}
var init_sub_module = __esm({
  "src/lib/tasks/sub-module.ts"() {
    init_task();
  }
});
function singleSorted(a, b2) {
  const aIsNum = Number.isNaN(a);
  const bIsNum = Number.isNaN(b2);
  if (aIsNum !== bIsNum) {
    return aIsNum ? 1 : -1;
  }
  return aIsNum ? sorted(a, b2) : 0;
}
function sorted(a, b2) {
  return a === b2 ? 0 : a > b2 ? 1 : -1;
}
function trimmed(input) {
  return input.trim();
}
function toNumber(input) {
  if (typeof input === "string") {
    return parseInt(input.replace(/^\D+/g, ""), 10) || 0;
  }
  return 0;
}
var TagList, parseTagList;
var init_TagList = __esm({
  "src/lib/responses/TagList.ts"() {
    TagList = class {
      constructor(all, latest) {
        this.all = all;
        this.latest = latest;
      }
    };
    parseTagList = function(data, customSort = false) {
      const tags = data.split("\n").map(trimmed).filter(Boolean);
      if (!customSort) {
        tags.sort(function(tagA, tagB) {
          const partsA = tagA.split(".");
          const partsB = tagB.split(".");
          if (partsA.length === 1 || partsB.length === 1) {
            return singleSorted(toNumber(partsA[0]), toNumber(partsB[0]));
          }
          for (let i2 = 0, l = Math.max(partsA.length, partsB.length); i2 < l; i2++) {
            const diff = sorted(toNumber(partsA[i2]), toNumber(partsB[i2]));
            if (diff) {
              return diff;
            }
          }
          return 0;
        });
      }
      const latest = customSort ? tags[0] : [...tags].reverse().find((tag) => tag.indexOf(".") >= 0);
      return new TagList(tags, latest);
    };
  }
});
var tag_exports = {};
__export(tag_exports, {
  addAnnotatedTagTask: () => addAnnotatedTagTask,
  addTagTask: () => addTagTask,
  tagListTask: () => tagListTask
});
function tagListTask(customArgs = []) {
  const hasCustomSort = customArgs.some((option) => /^--sort=/.test(option));
  return {
    format: "utf-8",
    commands: ["tag", "-l", ...customArgs],
    parser(text) {
      return parseTagList(text, hasCustomSort);
    }
  };
}
function addTagTask(name) {
  return {
    format: "utf-8",
    commands: ["tag", name],
    parser() {
      return { name };
    }
  };
}
function addAnnotatedTagTask(name, tagMessage) {
  return {
    format: "utf-8",
    commands: ["tag", "-a", "-m", tagMessage, name],
    parser() {
      return { name };
    }
  };
}
var init_tag = __esm({
  "src/lib/tasks/tag.ts"() {
    init_TagList();
  }
});
var require_git = __commonJS({
  "src/git.js"(exports, module2) {
    var { GitExecutor: GitExecutor2 } = (init_git_executor(), __toCommonJS(git_executor_exports));
    var { SimpleGitApi: SimpleGitApi2 } = (init_simple_git_api(), __toCommonJS(simple_git_api_exports));
    var { Scheduler: Scheduler2 } = (init_scheduler(), __toCommonJS(scheduler_exports));
    var { adhocExecTask: adhocExecTask2, configurationErrorTask: configurationErrorTask2 } = (init_task(), __toCommonJS(task_exports));
    var {
      asArray: asArray2,
      filterArray: filterArray2,
      filterPrimitives: filterPrimitives2,
      filterString: filterString2,
      filterStringOrStringArray: filterStringOrStringArray2,
      filterType: filterType2,
      getTrailingOptions: getTrailingOptions2,
      trailingFunctionArgument: trailingFunctionArgument2,
      trailingOptionsArgument: trailingOptionsArgument2
    } = (init_utils(), __toCommonJS(utils_exports));
    var { applyPatchTask: applyPatchTask2 } = (init_apply_patch(), __toCommonJS(apply_patch_exports));
    var {
      branchTask: branchTask2,
      branchLocalTask: branchLocalTask2,
      deleteBranchesTask: deleteBranchesTask2,
      deleteBranchTask: deleteBranchTask2
    } = (init_branch(), __toCommonJS(branch_exports));
    var { checkIgnoreTask: checkIgnoreTask2 } = (init_check_ignore(), __toCommonJS(check_ignore_exports));
    var { checkIsRepoTask: checkIsRepoTask2 } = (init_check_is_repo(), __toCommonJS(check_is_repo_exports));
    var { cleanWithOptionsTask: cleanWithOptionsTask2, isCleanOptionsArray: isCleanOptionsArray2 } = (init_clean(), __toCommonJS(clean_exports));
    var { diffSummaryTask: diffSummaryTask2 } = (init_diff(), __toCommonJS(diff_exports));
    var { fetchTask: fetchTask2 } = (init_fetch(), __toCommonJS(fetch_exports));
    var { moveTask: moveTask2 } = (init_move(), __toCommonJS(move_exports));
    var { pullTask: pullTask2 } = (init_pull(), __toCommonJS(pull_exports));
    var { pushTagsTask: pushTagsTask2 } = (init_push(), __toCommonJS(push_exports));
    var {
      addRemoteTask: addRemoteTask2,
      getRemotesTask: getRemotesTask2,
      listRemotesTask: listRemotesTask2,
      remoteTask: remoteTask2,
      removeRemoteTask: removeRemoteTask2
    } = (init_remote(), __toCommonJS(remote_exports));
    var { getResetMode: getResetMode2, resetTask: resetTask2 } = (init_reset(), __toCommonJS(reset_exports));
    var { stashListTask: stashListTask2 } = (init_stash_list(), __toCommonJS(stash_list_exports));
    var {
      addSubModuleTask: addSubModuleTask2,
      initSubModuleTask: initSubModuleTask2,
      subModuleTask: subModuleTask2,
      updateSubModuleTask: updateSubModuleTask2
    } = (init_sub_module(), __toCommonJS(sub_module_exports));
    var { addAnnotatedTagTask: addAnnotatedTagTask2, addTagTask: addTagTask2, tagListTask: tagListTask2 } = (init_tag(), __toCommonJS(tag_exports));
    var { straightThroughBufferTask: straightThroughBufferTask2, straightThroughStringTask: straightThroughStringTask2 } = (init_task(), __toCommonJS(task_exports));
    function Git2(options, plugins) {
      this._plugins = plugins;
      this._executor = new GitExecutor2(
        options.baseDir,
        new Scheduler2(options.maxConcurrentProcesses),
        plugins
      );
      this._trimmed = options.trimmed;
    }
    (Git2.prototype = Object.create(SimpleGitApi2.prototype)).constructor = Git2;
    Git2.prototype.customBinary = function(command) {
      this._plugins.reconfigure("binary", command);
      return this;
    };
    Git2.prototype.env = function(name, value) {
      if (arguments.length === 1 && typeof name === "object") {
        this._executor.env = name;
      } else {
        (this._executor.env = this._executor.env || {})[name] = value;
      }
      return this;
    };
    Git2.prototype.stashList = function(options) {
      return this._runTask(
        stashListTask2(
          trailingOptionsArgument2(arguments) || {},
          filterArray2(options) && options || []
        ),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.mv = function(from, to) {
      return this._runTask(moveTask2(from, to), trailingFunctionArgument2(arguments));
    };
    Git2.prototype.checkoutLatestTag = function(then) {
      var git = this;
      return this.pull(function() {
        git.tags(function(err, tags) {
          git.checkout(tags.latest, then);
        });
      });
    };
    Git2.prototype.pull = function(remote, branch, options, then) {
      return this._runTask(
        pullTask2(
          filterType2(remote, filterString2),
          filterType2(branch, filterString2),
          getTrailingOptions2(arguments)
        ),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.fetch = function(remote, branch) {
      return this._runTask(
        fetchTask2(
          filterType2(remote, filterString2),
          filterType2(branch, filterString2),
          getTrailingOptions2(arguments)
        ),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.silent = function(silence) {
      return this._runTask(
        adhocExecTask2(
          () => console.warn(
            "simple-git deprecation notice: git.silent: logging should be configured using the `debug` library / `DEBUG` environment variable, this method will be removed."
          )
        )
      );
    };
    Git2.prototype.tags = function(options, then) {
      return this._runTask(
        tagListTask2(getTrailingOptions2(arguments)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.rebase = function() {
      return this._runTask(
        straightThroughStringTask2(["rebase", ...getTrailingOptions2(arguments)]),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.reset = function(mode) {
      return this._runTask(
        resetTask2(getResetMode2(mode), getTrailingOptions2(arguments)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.revert = function(commit) {
      const next = trailingFunctionArgument2(arguments);
      if (typeof commit !== "string") {
        return this._runTask(configurationErrorTask2("Commit must be a string"), next);
      }
      return this._runTask(
        straightThroughStringTask2(["revert", ...getTrailingOptions2(arguments, 0, true), commit]),
        next
      );
    };
    Git2.prototype.addTag = function(name) {
      const task = typeof name === "string" ? addTagTask2(name) : configurationErrorTask2("Git.addTag requires a tag name");
      return this._runTask(task, trailingFunctionArgument2(arguments));
    };
    Git2.prototype.addAnnotatedTag = function(tagName, tagMessage) {
      return this._runTask(
        addAnnotatedTagTask2(tagName, tagMessage),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.deleteLocalBranch = function(branchName, forceDelete, then) {
      return this._runTask(
        deleteBranchTask2(branchName, typeof forceDelete === "boolean" ? forceDelete : false),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.deleteLocalBranches = function(branchNames, forceDelete, then) {
      return this._runTask(
        deleteBranchesTask2(branchNames, typeof forceDelete === "boolean" ? forceDelete : false),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.branch = function(options, then) {
      return this._runTask(
        branchTask2(getTrailingOptions2(arguments)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.branchLocal = function(then) {
      return this._runTask(branchLocalTask2(), trailingFunctionArgument2(arguments));
    };
    Git2.prototype.raw = function(commands) {
      const createRestCommands = !Array.isArray(commands);
      const command = [].slice.call(createRestCommands ? arguments : commands, 0);
      for (let i2 = 0; i2 < command.length && createRestCommands; i2++) {
        if (!filterPrimitives2(command[i2])) {
          command.splice(i2, command.length - i2);
          break;
        }
      }
      command.push(...getTrailingOptions2(arguments, 0, true));
      var next = trailingFunctionArgument2(arguments);
      if (!command.length) {
        return this._runTask(
          configurationErrorTask2("Raw: must supply one or more command to execute"),
          next
        );
      }
      return this._runTask(straightThroughStringTask2(command, this._trimmed), next);
    };
    Git2.prototype.submoduleAdd = function(repo, path2, then) {
      return this._runTask(addSubModuleTask2(repo, path2), trailingFunctionArgument2(arguments));
    };
    Git2.prototype.submoduleUpdate = function(args, then) {
      return this._runTask(
        updateSubModuleTask2(getTrailingOptions2(arguments, true)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.submoduleInit = function(args, then) {
      return this._runTask(
        initSubModuleTask2(getTrailingOptions2(arguments, true)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.subModule = function(options, then) {
      return this._runTask(
        subModuleTask2(getTrailingOptions2(arguments)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.listRemote = function() {
      return this._runTask(
        listRemotesTask2(getTrailingOptions2(arguments)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.addRemote = function(remoteName, remoteRepo, then) {
      return this._runTask(
        addRemoteTask2(remoteName, remoteRepo, getTrailingOptions2(arguments)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.removeRemote = function(remoteName, then) {
      return this._runTask(removeRemoteTask2(remoteName), trailingFunctionArgument2(arguments));
    };
    Git2.prototype.getRemotes = function(verbose, then) {
      return this._runTask(getRemotesTask2(verbose === true), trailingFunctionArgument2(arguments));
    };
    Git2.prototype.remote = function(options, then) {
      return this._runTask(
        remoteTask2(getTrailingOptions2(arguments)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.tag = function(options, then) {
      const command = getTrailingOptions2(arguments);
      if (command[0] !== "tag") {
        command.unshift("tag");
      }
      return this._runTask(straightThroughStringTask2(command), trailingFunctionArgument2(arguments));
    };
    Git2.prototype.updateServerInfo = function(then) {
      return this._runTask(
        straightThroughStringTask2(["update-server-info"]),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.pushTags = function(remote, then) {
      const task = pushTagsTask2(
        { remote: filterType2(remote, filterString2) },
        getTrailingOptions2(arguments)
      );
      return this._runTask(task, trailingFunctionArgument2(arguments));
    };
    Git2.prototype.rm = function(files) {
      return this._runTask(
        straightThroughStringTask2(["rm", "-f", ...asArray2(files)]),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.rmKeepLocal = function(files) {
      return this._runTask(
        straightThroughStringTask2(["rm", "--cached", ...asArray2(files)]),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.catFile = function(options, then) {
      return this._catFile("utf-8", arguments);
    };
    Git2.prototype.binaryCatFile = function() {
      return this._catFile("buffer", arguments);
    };
    Git2.prototype._catFile = function(format, args) {
      var handler = trailingFunctionArgument2(args);
      var command = ["cat-file"];
      var options = args[0];
      if (typeof options === "string") {
        return this._runTask(
          configurationErrorTask2("Git.catFile: options must be supplied as an array of strings"),
          handler
        );
      }
      if (Array.isArray(options)) {
        command.push.apply(command, options);
      }
      const task = format === "buffer" ? straightThroughBufferTask2(command) : straightThroughStringTask2(command);
      return this._runTask(task, handler);
    };
    Git2.prototype.diff = function(options, then) {
      const task = filterString2(options) ? configurationErrorTask2(
        "git.diff: supplying options as a single string is no longer supported, switch to an array of strings"
      ) : straightThroughStringTask2(["diff", ...getTrailingOptions2(arguments)]);
      return this._runTask(task, trailingFunctionArgument2(arguments));
    };
    Git2.prototype.diffSummary = function() {
      return this._runTask(
        diffSummaryTask2(getTrailingOptions2(arguments, 1)),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.applyPatch = function(patches) {
      const task = !filterStringOrStringArray2(patches) ? configurationErrorTask2(
        `git.applyPatch requires one or more string patches as the first argument`
      ) : applyPatchTask2(asArray2(patches), getTrailingOptions2([].slice.call(arguments, 1)));
      return this._runTask(task, trailingFunctionArgument2(arguments));
    };
    Git2.prototype.revparse = function() {
      const commands = ["rev-parse", ...getTrailingOptions2(arguments, true)];
      return this._runTask(
        straightThroughStringTask2(commands, true),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.clean = function(mode, options, then) {
      const usingCleanOptionsArray = isCleanOptionsArray2(mode);
      const cleanMode = usingCleanOptionsArray && mode.join("") || filterType2(mode, filterString2) || "";
      const customArgs = getTrailingOptions2([].slice.call(arguments, usingCleanOptionsArray ? 1 : 0));
      return this._runTask(
        cleanWithOptionsTask2(cleanMode, customArgs),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.exec = function(then) {
      const task = {
        commands: [],
        format: "utf-8",
        parser() {
          if (typeof then === "function") {
            then();
          }
        }
      };
      return this._runTask(task);
    };
    Git2.prototype.clearQueue = function() {
      return this._runTask(
        adhocExecTask2(
          () => console.warn(
            "simple-git deprecation notice: clearQueue() is deprecated and will be removed, switch to using the abortPlugin instead."
          )
        )
      );
    };
    Git2.prototype.checkIgnore = function(pathnames, then) {
      return this._runTask(
        checkIgnoreTask2(asArray2(filterType2(pathnames, filterStringOrStringArray2, []))),
        trailingFunctionArgument2(arguments)
      );
    };
    Git2.prototype.checkIsRepo = function(checkType, then) {
      return this._runTask(
        checkIsRepoTask2(filterType2(checkType, filterString2)),
        trailingFunctionArgument2(arguments)
      );
    };
    module2.exports = Git2;
  }
});
init_git_error();
var GitConstructError = class extends GitError {
  constructor(config, message) {
    super(void 0, message);
    this.config = config;
  }
};
init_git_error();
init_git_error();
var GitPluginError = class extends GitError {
  constructor(task, plugin, message) {
    super(task, message);
    this.task = task;
    this.plugin = plugin;
    Object.setPrototypeOf(this, new.target.prototype);
  }
};
init_git_response_error();
init_task_configuration_error();
init_check_is_repo();
init_clean();
init_config();
init_diff_name_status();
init_grep();
init_reset();
function abortPlugin(signal) {
  if (!signal) {
    return;
  }
  const onSpawnAfter = {
    type: "spawn.after",
    action(_data, context) {
      function kill() {
        context.kill(new GitPluginError(void 0, "abort", "Abort signal received"));
      }
      signal.addEventListener("abort", kill);
      context.spawned.on("close", () => signal.removeEventListener("abort", kill));
    }
  };
  const onSpawnBefore = {
    type: "spawn.before",
    action(_data, context) {
      if (signal.aborted) {
        context.kill(new GitPluginError(void 0, "abort", "Abort already signaled"));
      }
    }
  };
  return [onSpawnBefore, onSpawnAfter];
}
function blockUnsafeOperationsPlugin(options = {}) {
  return {
    type: "spawn.args",
    action(args, { env }) {
      for (const vulnerability of ne(args, env)) {
        if (options[vulnerability.category] !== true) {
          throw new GitPluginError(void 0, "unsafe", vulnerability.message);
        }
      }
      return args;
    }
  };
}
init_utils();
function commandConfigPrefixingPlugin(configuration) {
  const prefix = prefixedArray(configuration, "-c");
  return {
    type: "spawn.args",
    action(data) {
      return [...prefix, ...data];
    }
  };
}
init_utils();
var never = deferred_1().promise;
function completionDetectionPlugin({
  onClose = true,
  onExit = 50
} = {}) {
  function createEvents() {
    let exitCode = -1;
    const events = {
      close: deferred_1(),
      closeTimeout: deferred_1(),
      exit: deferred_1(),
      exitTimeout: deferred_1()
    };
    const result = Promise.race([
      onClose === false ? never : events.closeTimeout.promise,
      onExit === false ? never : events.exitTimeout.promise
    ]);
    configureTimeout(onClose, events.close, events.closeTimeout);
    configureTimeout(onExit, events.exit, events.exitTimeout);
    return {
      close(code) {
        exitCode = code;
        events.close.done();
      },
      exit(code) {
        exitCode = code;
        events.exit.done();
      },
      get exitCode() {
        return exitCode;
      },
      result
    };
  }
  function configureTimeout(flag, event, timeout) {
    if (flag === false) {
      return;
    }
    (flag === true ? event.promise : event.promise.then(() => delay(flag))).then(timeout.done);
  }
  return {
    type: "spawn.after",
    async action(_data, { spawned, close }) {
      var _a2, _b;
      const events = createEvents();
      let deferClose = true;
      let quickClose = () => void (deferClose = false);
      (_a2 = spawned.stdout) == null ? void 0 : _a2.on("data", quickClose);
      (_b = spawned.stderr) == null ? void 0 : _b.on("data", quickClose);
      spawned.on("error", quickClose);
      spawned.on("close", (code) => events.close(code));
      spawned.on("exit", (code) => events.exit(code));
      try {
        await events.result;
        if (deferClose) {
          await delay(50);
        }
        close(events.exitCode);
      } catch (err) {
        close(events.exitCode, err);
      }
    }
  };
}
init_utils();
var WRONG_NUMBER_ERR = `Invalid value supplied for custom binary, requires a single string or an array containing either one or two strings`;
var WRONG_CHARS_ERR = `Invalid value supplied for custom binary, restricted characters must be removed or supply the unsafe.allowUnsafeCustomBinary option`;
function isBadArgument(arg) {
  return !arg || !/^([a-z]:)?([a-z0-9/.\\_~-]+)$/i.test(arg);
}
function toBinaryConfig(input, allowUnsafe) {
  if (input.length < 1 || input.length > 2) {
    throw new GitPluginError(void 0, "binary", WRONG_NUMBER_ERR);
  }
  const isBad = input.some(isBadArgument);
  if (isBad) {
    if (allowUnsafe) {
      console.warn(WRONG_CHARS_ERR);
    } else {
      throw new GitPluginError(void 0, "binary", WRONG_CHARS_ERR);
    }
  }
  const [binary, prefix] = input;
  return {
    binary,
    prefix
  };
}
function customBinaryPlugin(plugins, input = ["git"], allowUnsafe = false) {
  let config = toBinaryConfig(asArray(input), allowUnsafe);
  plugins.on("binary", (input2) => {
    config = toBinaryConfig(asArray(input2), allowUnsafe);
  });
  plugins.append("spawn.binary", () => {
    return config.binary;
  });
  plugins.append("spawn.args", (data) => {
    return config.prefix ? [config.prefix, ...data] : data;
  });
}
init_git_error();
function isTaskError(result) {
  return !!(result.exitCode && result.stdErr.length);
}
function getErrorMessage(result) {
  return Buffer.concat([...result.stdOut, ...result.stdErr]);
}
function errorDetectionHandler(overwrite = false, isError = isTaskError, errorMessage = getErrorMessage) {
  return (error, result) => {
    if (!overwrite && error || !isError(result)) {
      return error;
    }
    return errorMessage(result);
  };
}
function errorDetectionPlugin(config) {
  return {
    type: "task.error",
    action(data, context) {
      const error = config(data.error, {
        stdErr: context.stdErr,
        stdOut: context.stdOut,
        exitCode: context.exitCode
      });
      if (Buffer.isBuffer(error)) {
        return { error: new GitError(void 0, error.toString("utf-8")) };
      }
      return {
        error
      };
    }
  };
}
init_utils();
var PluginStore = class {
  constructor() {
    this.plugins = /* @__PURE__ */ new Set();
    this.events = new node_events.EventEmitter();
  }
  on(type, listener) {
    this.events.on(type, listener);
  }
  reconfigure(type, data) {
    this.events.emit(type, data);
  }
  append(type, action) {
    const plugin = append(this.plugins, { type, action });
    return () => this.plugins.delete(plugin);
  }
  add(plugin) {
    const plugins = [];
    asArray(plugin).forEach((plugin2) => plugin2 && this.plugins.add(append(plugins, plugin2)));
    return () => {
      plugins.forEach((plugin2) => this.plugins.delete(plugin2));
    };
  }
  exec(type, data, context) {
    let output = data;
    const contextual = Object.freeze(Object.create(context));
    for (const plugin of this.plugins) {
      if (plugin.type === type) {
        output = plugin.action(output, contextual);
      }
    }
    return output;
  }
};
init_utils();
function progressMonitorPlugin(progress) {
  const progressCommand = "--progress";
  const progressMethods = ["checkout", "clone", "fetch", "pull", "push"];
  const onProgress = {
    type: "spawn.after",
    action(_data, context) {
      var _a2;
      if (!context.commands.includes(progressCommand)) {
        return;
      }
      (_a2 = context.spawned.stderr) == null ? void 0 : _a2.on("data", (chunk) => {
        const message = /^([\s\S]+?):\s*(\d+)% \((\d+)\/(\d+)\)/.exec(chunk.toString("utf8"));
        if (!message) {
          return;
        }
        progress({
          method: context.method,
          stage: progressEventStage(message[1]),
          progress: asNumber(message[2]),
          processed: asNumber(message[3]),
          total: asNumber(message[4])
        });
      });
    }
  };
  const onArgs = {
    type: "spawn.args",
    action(args, context) {
      if (!progressMethods.includes(context.method)) {
        return args;
      }
      return including(args, progressCommand);
    }
  };
  return [onArgs, onProgress];
}
function progressEventStage(input) {
  return String(input.toLowerCase().split(" ", 1)) || "unknown";
}
init_utils();
function spawnOptionsPlugin(spawnOptions) {
  const options = pick(spawnOptions, ["uid", "gid"]);
  return {
    type: "spawn.options",
    action(data) {
      return { ...options, ...data };
    }
  };
}
function timeoutPlugin({
  block,
  stdErr = true,
  stdOut = true
}) {
  if (block > 0) {
    return {
      type: "spawn.after",
      action(_data, context) {
        var _a2, _b;
        let timeout;
        function wait() {
          timeout && clearTimeout(timeout);
          timeout = setTimeout(kill, block);
        }
        function stop() {
          var _a3, _b2;
          (_a3 = context.spawned.stdout) == null ? void 0 : _a3.off("data", wait);
          (_b2 = context.spawned.stderr) == null ? void 0 : _b2.off("data", wait);
          context.spawned.off("exit", stop);
          context.spawned.off("close", stop);
          timeout && clearTimeout(timeout);
        }
        function kill() {
          stop();
          context.kill(new GitPluginError(void 0, "timeout", `block timeout reached`));
        }
        stdOut && ((_a2 = context.spawned.stdout) == null ? void 0 : _a2.on("data", wait));
        stdErr && ((_b = context.spawned.stderr) == null ? void 0 : _b.on("data", wait));
        context.spawned.on("exit", stop);
        context.spawned.on("close", stop);
        wait();
      }
    };
  }
}
function suffixPathsPlugin() {
  return {
    type: "spawn.args",
    action(data) {
      const prefix = [];
      let suffix;
      function append2(args) {
        (suffix = suffix || []).push(...args);
      }
      for (let i2 = 0; i2 < data.length; i2++) {
        const param = data[i2];
        if (r(param)) {
          append2(o(param));
          continue;
        }
        if (param === "--") {
          append2(
            data.slice(i2 + 1).flatMap((item) => r(item) && o(item) || item)
          );
          break;
        }
        prefix.push(param);
      }
      return !suffix ? prefix : [...prefix, "--", ...suffix.map(String)];
    }
  };
}
init_utils();
var Git = require_git();
function gitInstanceFactory(baseDir, options) {
  var _a2;
  const plugins = new PluginStore();
  const config = createInstanceConfig(
    baseDir && (typeof baseDir === "string" ? { baseDir } : baseDir) || {},
    options
  );
  if (!folderExists(config.baseDir)) {
    throw new GitConstructError(
      config,
      `Cannot use simple-git on a directory that does not exist`
    );
  }
  if (Array.isArray(config.config)) {
    plugins.add(commandConfigPrefixingPlugin(config.config));
  }
  plugins.add(blockUnsafeOperationsPlugin(config.unsafe));
  plugins.add(completionDetectionPlugin(config.completion));
  config.abort && plugins.add(abortPlugin(config.abort));
  config.progress && plugins.add(progressMonitorPlugin(config.progress));
  config.timeout && plugins.add(timeoutPlugin(config.timeout));
  config.spawnOptions && plugins.add(spawnOptionsPlugin(config.spawnOptions));
  plugins.add(suffixPathsPlugin());
  plugins.add(errorDetectionPlugin(errorDetectionHandler(true)));
  config.errors && plugins.add(errorDetectionPlugin(config.errors));
  customBinaryPlugin(plugins, config.binary, (_a2 = config.unsafe) == null ? void 0 : _a2.allowUnsafeCustomBinary);
  return new Git(config, plugins);
}
init_git_response_error();
var simpleGit = gitInstanceFactory;
function parsePorcelain(raw) {
  if (!raw.trim()) return [];
  return raw.split("\n").filter(Boolean).map((line) => {
    const index = line[0] || " ";
    const tree = line[1] || " ";
    let filePath = line.slice(3).trim();
    if (index === "R" || index === "C" && filePath.includes(" -> ")) {
      filePath = filePath.split(" -> ").pop() || filePath;
    }
    filePath = filePath.replace(/^"/, "").replace(/"$/, "");
    return { path: filePath, index, workingTree: tree };
  });
}
function parseDiff(raw, file) {
  const hunks = [];
  const lines = raw.split("\n");
  for (const line of lines) {
    const hdr = line.match(/^@@ -(\d+),?(\d*) \+(\d+),?(\d*) @@/);
    if (hdr) {
      hunks.push({
        oldStart: Number(hdr[1]),
        oldLines: hdr[2] ? Number(hdr[2]) : 1,
        newStart: Number(hdr[3]),
        newLines: hdr[4] ? Number(hdr[4]) : 1,
        lines: []
      });
    } else if (hunks.length > 0) {
      hunks[hunks.length - 1].lines.push(line);
    }
  }
  return { file, hunks };
}
class GitService {
  constructor() {
    __publicField(this, "git", null);
    __publicField(this, "pollTimer", null);
    __publicField(this, "repoRoot", "");
    __publicField(this, "win", null);
  }
  /** 打开仓库 */
  async open(repoPath, window2) {
    this.repoRoot = repoPath;
    this.win = window2;
    this.stopPolling();
    try {
      this.git = simpleGit(repoPath);
      const isRepo = await this.git.checkIsRepo();
      if (!isRepo) {
        this.git = null;
        return null;
      }
      const status = await this.refresh();
      this.startPolling();
      return status;
    } catch {
      this.git = null;
      return null;
    }
  }
  /** 关闭仓库 */
  close() {
    this.stopPolling();
    this.git = null;
    this.repoRoot = "";
    this.win = null;
  }
  /** 获取当前仓库状态，推送更新到渲染进程 */
  async refresh() {
    if (!this.git || !this.win) return null;
    try {
      const status = await this.git.status();
      const porcelainRaw = await this.git.raw("status", "--porcelain");
      const info = {
        current: status.current || "",
        tracking: status.tracking || null,
        files: parsePorcelain(porcelainRaw),
        ahead: status.ahead || 0,
        behind: status.behind || 0,
        isRepo: true
      };
      this.win.webContents.send("git:status-updated", info);
      return info;
    } catch {
      return null;
    }
  }
  /** 获取文件 diff（暂存区或工作区） */
  async getDiff(filePath, staged) {
    if (!this.git) throw new Error("Not a git repository");
    const args = ["diff"];
    if (staged) args.push("--cached");
    const normPath = filePath.replace(/\\/g, "/");
    args.push("--", normPath);
    try {
      const raw = await this.git.raw(args);
      return parseDiff(raw, filePath);
    } catch (err) {
      throw new Error(`Failed to get diff: ${err.message}`);
    }
  }
  /** 获取指定文件相对于 HEAD 的完整 diff（用于编辑器 gutter） */
  async getFileDiffVsHead(filePath) {
    if (!this.git) throw new Error("Not a git repository");
    try {
      const normPath = filePath.replace(/\\/g, "/");
      let raw = await this.git.raw("diff", "HEAD", "--", normPath);
      if (!raw.trim()) {
        raw = await this.git.raw("diff", "--cached", "--", normPath);
      }
      return raw;
    } catch {
      return "";
    }
  }
  /** 暂存文件 */
  async stageFile(filePath) {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.add(filePath);
  }
  /** 暂存所有文件 */
  async stageAll() {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.add(".");
  }
  /** 取消暂存文件 */
  async unstageFile(filePath) {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.raw("restore", "--staged", filePath);
  }
  /** 取消所有暂存 */
  async unstageAll() {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.raw("restore", "--staged", ".");
  }
  /** 丢弃工作区变更 */
  async discardFile(filePath) {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.checkout(filePath);
  }
  /** 提交 */
  async commit(message) {
    if (!this.git) throw new Error("Not a git repository");
    const result = await this.git.commit(message);
    return result.commit || "";
  }
  /** 获取分支列表 */
  async getBranches() {
    var _a2;
    if (!this.git) throw new Error("Not a git repository");
    const result = await this.git.branch();
    const branches = [];
    for (const name of result.all) {
      branches.push({
        name,
        current: name === result.current,
        remote: name.startsWith("remotes/"),
        tracking: (_a2 = result.branches[name]) == null ? void 0 : _a2.tracking
      });
    }
    return branches;
  }
  /** 切换分支 */
  async switchBranch(name) {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.checkout(name);
  }
  /** 创建并切换分支 */
  async createBranch(name) {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.checkoutLocalBranch(name);
  }
  /** 获取提交历史 */
  async getLog(maxCount = 50) {
    if (!this.git) throw new Error("Not a git repository");
    const log = await this.git.log({ maxCount });
    return log.all.map((entry) => ({
      hash: entry.hash,
      shortHash: entry.hash.slice(0, 7),
      message: entry.message,
      author: entry.author_name,
      date: entry.date,
      body: entry.body
    }));
  }
  /** Get diff summary between two commits for a file (or all files) */
  async getCommitDiff(commitHash) {
    if (!this.git) throw new Error("Not a git repository");
    try {
      return await this.git.raw("diff", `${commitHash}^!`);
    } catch {
      return "";
    }
  }
  /** Push */
  async push() {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.push();
  }
  /** Pull */
  async pull() {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.pull();
  }
  /** Fetch */
  async fetch() {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.fetch();
  }
  /** 获取提交图数据（结构化，用于前端渲染 Graph） */
  async getGraph(maxCount = 100) {
    if (!this.git) throw new Error("Not a git repository");
    const format = "%H|%h|%P|%s|%an|%ad";
    const raw = await this.git.raw([
      "log",
      "--all",
      `--max-count=${maxCount}`,
      `--format=${format}`,
      "--date=short"
    ]);
    return raw.split("\n").filter(Boolean).map((line) => {
      const [hash, shortHash, parentsRaw, message, author, date] = line.split("|");
      const parents = (parentsRaw == null ? void 0 : parentsRaw.trim()) ? parentsRaw.split(" ") : [];
      return {
        hash: hash || "",
        shortHash: shortHash || "",
        message: message || "",
        author: author || "",
        date: date || "",
        parents
      };
    });
  }
  /** 合并指定分支到当前分支 */
  async merge(branchName) {
    var _a2;
    if (!this.git) throw new Error("Not a git repository");
    try {
      const result = await this.git.merge([branchName]);
      return String(result.summary || "merged");
    } catch (err) {
      const msg = ((_a2 = err == null ? void 0 : err.git) == null ? void 0 : _a2.conflicts) ? `Merge conflict in: ${err.git.conflicts.map((c2) => c2.file).join(", ")}` : err.message || "Merge failed";
      throw new Error(msg);
    }
  }
  /** 执行原始 git 命令（仅限非破坏性查询，返回 stdout） */
  async raw(args) {
    if (!this.git) throw new Error("Not a git repository");
    const result = await this.git.raw(args);
    return { stdout: result || "", stderr: "" };
  }
  /** 获取单个 commit 的详细信息 */
  async getCommitDetail(commitHash) {
    if (!this.git) throw new Error("Not a git repository");
    const format = "%H|%h|%s|%b|%an|%ad";
    const logRaw = await this.git.raw([
      "log",
      "-1",
      commitHash,
      `--format=${format}`,
      "--date=short"
    ]);
    const [hash, shortHash, message, body, author, date] = logRaw.split("|");
    const filesRaw = await this.git.raw([
      "diff-tree",
      "--no-commit-id",
      "--name-only",
      "-r",
      commitHash
    ]);
    const files = filesRaw.trim().split("\n").filter(Boolean);
    return {
      hash: hash || commitHash,
      shortHash: shortHash || commitHash.slice(0, 7),
      message: message || "",
      body: body || "",
      author: author || "",
      date: date || "",
      files
    };
  }
  /** 定时轮询 git status（2 秒间隔） */
  startPolling() {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      this.refresh();
    }, 2e3);
  }
  /** 停止轮询 */
  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
const gitService = new GitService();
const DDL = `
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
  folder_type TEXT DEFAULT 'normal',
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  question_type TEXT DEFAULT 'text',
  question_text TEXT NOT NULL,
  order_index INTEGER DEFAULT 0,
  options TEXT,
  answer TEXT,
  explanation TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS question_status (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL UNIQUE REFERENCES questions(id) ON DELETE CASCADE,
  collection_level INTEGER DEFAULT 0,
  mastered INTEGER DEFAULT 0,
  times_correct INTEGER DEFAULT 0,
  times_wrong INTEGER DEFAULT 0,
  last_practiced_at TEXT
);

CREATE TABLE IF NOT EXISTS practice_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS daily_stats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL UNIQUE,
  count INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS learn_artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  format TEXT DEFAULT 'markdown',
  content TEXT,
  created_at TEXT
);
`;
const DDL_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_questions_folder ON questions(folder_id);
CREATE INDEX IF NOT EXISTS idx_questions_order ON questions(folder_id, order_index, id);
CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id);
CREATE INDEX IF NOT EXISTS idx_records_date ON practice_records(date);
`;
const EXPECTED_COLUMNS = {
  folders: { folder_type: "TEXT DEFAULT 'normal'" },
  questions: { order_index: "INTEGER DEFAULT 0" },
  question_status: { collection_level: "INTEGER DEFAULT 0" }
};
const RECOVERY_FOLDER_NAME = "恢复文件夹";
function localDate(d = /* @__PURE__ */ new Date()) {
  const y2 = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y2}-${m}-${day}`;
}
function nowIso() {
  return (/* @__PURE__ */ new Date()).toISOString();
}
function withForeignKeys(db, on, fn) {
  db.pragma(`foreign_keys = ${"OFF"}`);
  try {
    fn();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}
function openLearnDb(dbPath) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(DDL);
  migrate(db);
  db.exec(DDL_INDEXES);
  recoverOrphanQuestions(db);
  return db;
}
function migrate(db) {
  for (const [table, columns] of Object.entries(EXPECTED_COLUMNS)) {
    const existing = new Set(
      db.pragma(`table_info(${table})`).map((c2) => c2.name)
    );
    for (const [col, type] of Object.entries(columns)) {
      if (!existing.has(col)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
      }
    }
  }
}
function recoverOrphanQuestions(db) {
  const orphans = db.prepare(
    `SELECT id FROM questions
       WHERE folder_id IS NULL
          OR folder_id NOT IN (SELECT id FROM folders)`
  ).all();
  if (orphans.length === 0) return;
  withForeignKeys(db, false, () => {
    let folder = db.prepare(`SELECT id FROM folders WHERE name = ? AND parent_id IS NULL`).get(RECOVERY_FOLDER_NAME);
    if (!folder) {
      const info = db.prepare(`INSERT INTO folders (name, parent_id, folder_type, created_at) VALUES (?, NULL, 'normal', ?)`).run(RECOVERY_FOLDER_NAME, nowIso());
      folder = { id: Number(info.lastInsertRowid) };
    }
    const stmt = db.prepare(`UPDATE questions SET folder_id = ? WHERE id = ?`);
    const tx = db.transaction((ids) => {
      for (const id of ids) stmt.run(folder.id, id);
    });
    tx(orphans.map((o2) => o2.id));
  });
}
function ensureStatus(db, questionId) {
  db.prepare(
    `INSERT OR IGNORE INTO question_status (question_id, collection_level, mastered, times_correct, times_wrong)
     VALUES (?, 0, 0, 0, 0)`
  ).run(questionId);
}
function listFolders(db, parentId) {
  const rows = db.prepare(
    `SELECT f.id, f.name, f.parent_id, f.folder_type, f.created_at,
              (SELECT COUNT(*) FROM questions q WHERE q.folder_id = f.id) AS question_count,
              (SELECT COUNT(*) FROM folders c WHERE c.parent_id = f.id) AS child_count
       FROM folders f
       WHERE ${parentId === null ? "f.parent_id IS NULL" : "f.parent_id = ?"}
       ORDER BY f.name COLLATE NOCASE`
  ).all(...parentId === null ? [] : [parentId]);
  return rows;
}
function getFolderTree(db) {
  const all = db.prepare(
    `SELECT f.id, f.name, f.parent_id, f.folder_type, f.created_at,
              (SELECT COUNT(*) FROM questions q WHERE q.folder_id = f.id) AS question_count,
              (SELECT COUNT(*) FROM folders c WHERE c.parent_id = f.id) AS child_count
       FROM folders f
       ORDER BY f.name COLLATE NOCASE`
  ).all();
  return all;
}
function getFolder(db, id) {
  const row = db.prepare(
    `SELECT f.id, f.name, f.parent_id, f.folder_type, f.created_at,
              (SELECT COUNT(*) FROM questions q WHERE q.folder_id = f.id) AS question_count,
              (SELECT COUNT(*) FROM folders c WHERE c.parent_id = f.id) AS child_count
       FROM folders f WHERE f.id = ?`
  ).get(id);
  return row ?? null;
}
function getFolderPath(db, id) {
  const chain = [];
  let cur = id;
  let guard = 0;
  while (cur !== null && guard++ < 100) {
    const row = db.prepare(`SELECT id, name, parent_id FROM folders WHERE id = ?`).get(cur);
    if (!row) break;
    chain.unshift({ id: row.id, name: row.name });
    cur = row.parent_id;
  }
  return chain;
}
function createFolder(db, name, parentId) {
  const info = db.prepare(`INSERT INTO folders (name, parent_id, folder_type, created_at) VALUES (?, ?, 'normal', ?)`).run(name, parentId, nowIso());
  return Number(info.lastInsertRowid);
}
function updateFolder(db, id, name) {
  db.prepare(`UPDATE folders SET name = ? WHERE id = ?`).run(name, id);
}
function deleteFolder(db, id) {
  db.prepare(`DELETE FROM folders WHERE id = ?`).run(id);
}
const QUESTION_SELECT = `
  SELECT q.id, q.folder_id, q.question_type, q.question_text, q.order_index,
         q.options, q.answer, q.explanation, q.created_at, q.updated_at,
         COALESCE(s.collection_level, 0) AS collection_level,
         COALESCE(s.mastered, 0) AS mastered,
         COALESCE(s.times_correct, 0) AS times_correct,
         COALESCE(s.times_wrong, 0) AS times_wrong,
         s.last_practiced_at
  FROM questions q
  LEFT JOIN question_status s ON s.question_id = q.id
`;
function listQuestions(db, folderId) {
  return db.prepare(`${QUESTION_SELECT} WHERE q.folder_id = ? ORDER BY q.order_index, q.id`).all(folderId);
}
function getQuestion(db, id) {
  const row = db.prepare(`${QUESTION_SELECT} WHERE q.id = ?`).get(id);
  return row ?? null;
}
function createQuestion(db, data) {
  let orderIndex = data.order_index;
  if (orderIndex === void 0) {
    const max = db.prepare(`SELECT COALESCE(MAX(order_index), 0) AS m FROM questions WHERE folder_id = ?`).get(data.folder_id);
    orderIndex = max.m + 1;
  }
  const ts = nowIso();
  const info = db.prepare(
    `INSERT INTO questions
         (folder_id, question_type, question_text, order_index, options, answer, explanation, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    data.folder_id,
    data.question_type ?? "text",
    data.question_text,
    orderIndex,
    data.options ?? null,
    data.answer ?? null,
    data.explanation ?? null,
    ts,
    ts
  );
  const id = Number(info.lastInsertRowid);
  ensureStatus(db, id);
  return id;
}
const UPDATABLE_FIELDS = [
  "question_text",
  "question_type",
  "options",
  "answer",
  "explanation",
  "folder_id",
  "order_index"
];
function updateQuestion(db, id, patch) {
  const sets = [];
  const values = [];
  for (const key of UPDATABLE_FIELDS) {
    if (patch[key] !== void 0) {
      sets.push(`${key} = ?`);
      values.push(patch[key]);
    }
  }
  if (sets.length === 0) return;
  sets.push("updated_at = ?");
  values.push(nowIso());
  values.push(id);
  db.prepare(`UPDATE questions SET ${sets.join(", ")} WHERE id = ?`).run(...values);
}
function deleteQuestion(db, id) {
  db.prepare(`DELETE FROM questions WHERE id = ?`).run(id);
}
function shuffleFolder(db, folderId) {
  const ids = db.prepare(`SELECT id FROM questions WHERE folder_id = ? ORDER BY order_index, id`).all(folderId).map((r2) => r2.id);
  for (let i2 = ids.length - 1; i2 > 0; i2--) {
    const j2 = Math.floor(Math.random() * (i2 + 1));
    [ids[i2], ids[j2]] = [ids[j2], ids[i2]];
  }
  const stmt = db.prepare(`UPDATE questions SET order_index = ? WHERE id = ?`);
  const tx = db.transaction(() => {
    ids.forEach((id, idx) => stmt.run(idx + 1, id));
  });
  tx();
  return ids.length;
}
function batchImport(db, folderId, items) {
  const tx = db.transaction(() => items.map((it) => createQuestion(db, { ...it, folder_id: folderId })));
  return tx();
}
function bumpDailyStats(db, d) {
  db.prepare(
    `INSERT INTO daily_stats (date, count) VALUES (?, 1)
     ON CONFLICT(date) DO UPDATE SET count = count + 1`
  ).run(d);
}
function recordPractice(db, questionId, result, date) {
  const exists = db.prepare(`SELECT id FROM questions WHERE id = ?`).get(questionId);
  if (!exists) throw new Error(`Question ${questionId} not found`);
  ensureStatus(db, questionId);
  const d = date ?? localDate();
  db.prepare(`INSERT INTO practice_records (question_id, date, result, created_at) VALUES (?, ?, ?, ?)`).run(
    questionId,
    d,
    result,
    nowIso()
  );
  const col = result === "correct" ? "times_correct" : "times_wrong";
  db.prepare(`UPDATE question_status SET ${col} = ${col} + 1, last_practiced_at = ? WHERE question_id = ?`).run(
    nowIso(),
    questionId
  );
  bumpDailyStats(db, d);
}
function markQuestion(db, questionId, knows) {
  const exists = db.prepare(`SELECT id FROM questions WHERE id = ?`).get(questionId);
  if (!exists) throw new Error(`Question ${questionId} not found`);
  ensureStatus(db, questionId);
  const st = db.prepare(`SELECT collection_level, mastered FROM question_status WHERE question_id = ?`).get(questionId);
  let level = st.collection_level;
  let mastered = st.mastered;
  if (knows) {
    if (level === 3) mastered = 1;
    else if (level === 2) level = 1;
    else if (level === 1) mastered = 1;
    else mastered = 1;
  } else {
    if (level === 0) level = 1;
    else if (level === 1) level = 2;
  }
  db.prepare(`UPDATE question_status SET collection_level = ?, mastered = ? WHERE question_id = ?`).run(
    level,
    mastered,
    questionId
  );
  return { collection_level: level, mastered };
}
function setCollectionLevel(db, questionId, level) {
  const exists = db.prepare(`SELECT id FROM questions WHERE id = ?`).get(questionId);
  if (!exists) throw new Error(`Question ${questionId} not found`);
  ensureStatus(db, questionId);
  db.prepare(`UPDATE question_status SET collection_level = ? WHERE question_id = ?`).run(level, questionId);
  return level;
}
const collectQuestion = (db, id) => setCollectionLevel(db, id, 1);
const uncollectQuestion = (db, id) => setCollectionLevel(db, id, 0);
const favoriteQuestion = (db, id) => setCollectionLevel(db, id, 3);
const unfavoriteQuestion = (db, id) => setCollectionLevel(db, id, 0);
function setMastered(db, questionId, mastered) {
  const exists = db.prepare(`SELECT id FROM questions WHERE id = ?`).get(questionId);
  if (!exists) throw new Error(`Question ${questionId} not found`);
  ensureStatus(db, questionId);
  db.prepare(`UPDATE question_status SET mastered = ? WHERE question_id = ?`).run(mastered ? 1 : 0, questionId);
  return mastered;
}
function resetFolderMastered(db, folderId) {
  const rows = db.prepare(`SELECT id FROM questions WHERE folder_id = ?`).all(folderId);
  const stmt = db.prepare(`UPDATE question_status SET mastered = 0 WHERE question_id = ?`);
  const tx = db.transaction(() => {
    for (const r2 of rows) {
      ensureStatus(db, r2.id);
      stmt.run(r2.id);
    }
  });
  tx();
  return rows.length;
}
function listByCollectionLevel(db, level) {
  return db.prepare(
    `${QUESTION_SELECT}
       JOIN folders f ON f.id = q.folder_id
       WHERE s.collection_level = ?
       ORDER BY s.mastered ASC, q.id DESC`
  ).all(level);
}
function collectionCounts(db) {
  const rows = db.prepare(`SELECT collection_level AS level, COUNT(*) AS n FROM question_status GROUP BY collection_level`).all();
  const out = { "0": 0, "1": 0, "2": 0, "3": 0 };
  for (const r2 of rows) out[String(r2.level)] = r2.n;
  return out;
}
function searchQuestions(db, query, topK = 20) {
  const q2 = query.trim();
  if (!q2) return [];
  const rows = db.prepare(`${QUESTION_SELECT}`).all();
  const terms = buildSearchTerms(q2);
  const scored = rows.map((r2) => {
    const hay = `${r2.question_text}
${r2.answer ?? ""}
${r2.explanation ?? ""}`.toLowerCase();
    let score = 0;
    for (const t2 of terms) {
      if (!t2) continue;
      let idx = hay.indexOf(t2);
      while (idx !== -1) {
        score += t2.length >= 2 ? 2 : 1;
        idx = hay.indexOf(t2, idx + t2.length);
      }
    }
    return { row: r2, score };
  }).filter((s) => s.score > 0).sort((a, b2) => b2.score - a.score).slice(0, topK);
  return scored.map((s) => s.row);
}
function buildSearchTerms(input) {
  const lower = input.toLowerCase();
  const terms = /* @__PURE__ */ new Set();
  for (const w of lower.match(/[a-z0-9_]+/g) ?? []) {
    terms.add(w);
  }
  const cjk = lower.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g) ?? [];
  for (const run of cjk) {
    if (run.length === 1) {
      terms.add(run);
      continue;
    }
    for (let i2 = 0; i2 + 2 <= run.length; i2++) terms.add(run.slice(i2, i2 + 2));
  }
  if (lower.length >= 2) terms.add(lower);
  return [...terms];
}
function statsSummary(db) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  return {
    total_questions: one(`SELECT COUNT(*) AS n FROM questions`).n,
    total_practiced: one(`SELECT COUNT(*) AS n FROM practice_records`).n,
    today_count: one(`SELECT COUNT(*) AS n FROM practice_records WHERE date = ?`, localDate()).n,
    mastered_count: one(`SELECT COUNT(*) AS n FROM question_status WHERE mastered = 1`).n,
    collection_count: one(`SELECT COUNT(*) AS n FROM question_status WHERE collection_level > 0`).n
  };
}
function practiceRangeStats(db, start, end) {
  const rows = db.prepare(
    `SELECT date, result, COUNT(*) AS n FROM practice_records
       WHERE date >= ? AND date <= ?
       GROUP BY date, result`
  ).all(start, end);
  const byDate = {};
  for (const r2 of rows) {
    const slot = byDate[r2.date] ?? (byDate[r2.date] = { correct: 0, wrong: 0 });
    if (r2.result === "correct") slot.correct += r2.n;
    else slot.wrong += r2.n;
  }
  const candidates = db.prepare(`SELECT created_at FROM questions WHERE created_at IS NOT NULL`).all();
  let created = 0;
  for (const c2 of candidates) {
    const d = new Date(c2.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const day = localDate(d);
    if (day >= start && day <= end) created += 1;
  }
  return { byDate, created };
}
function heatmapData(db, days = 365, year) {
  let rows;
  if (year !== void 0) {
    rows = db.prepare(`SELECT date, count FROM daily_stats WHERE date >= ? AND date <= ? ORDER BY date`).all(`${year}-01-01`, `${year}-12-31`);
  } else {
    const start = /* @__PURE__ */ new Date();
    start.setDate(start.getDate() - days);
    rows = db.prepare(`SELECT date, count FROM daily_stats WHERE date >= ? ORDER BY date`).all(localDate(start));
  }
  const out = {};
  for (const r2 of rows) out[r2.date] = r2.count;
  return out;
}
function dailyStats(db, days = 365) {
  const start = /* @__PURE__ */ new Date();
  start.setDate(start.getDate() - days);
  return db.prepare(`SELECT date, count FROM daily_stats WHERE date >= ? ORDER BY date`).all(localDate(start));
}
function createArtifact(db, title, format, content) {
  const info = db.prepare(`INSERT INTO learn_artifacts (title, format, content, created_at) VALUES (?, ?, ?, ?)`).run(title, format, content, nowIso());
  return Number(info.lastInsertRowid);
}
function getArtifact(db, id) {
  const row = db.prepare(`SELECT id, title, format, content, created_at FROM learn_artifacts WHERE id = ?`).get(id);
  return row ?? null;
}
function listArtifacts(db, limit = 50) {
  return db.prepare(`SELECT id, title, format, content, created_at FROM learn_artifacts ORDER BY id DESC LIMIT ?`).all(limit);
}
function deleteArtifact(db, id) {
  db.prepare(`DELETE FROM learn_artifacts WHERE id = ?`).run(id);
}
const TIME_OF_DAY_ORDER = ["早上", "中午", "晚上"];
const PIE_COLORS = [
  // 红
  "#FF6384",
  "#FF9FA4",
  "#FF6347",
  "#DC143C",
  // 蓝
  "#36A2EB",
  "#4682B4",
  "#6495ED",
  "#1E90FF",
  // 黄
  "#FFCE56",
  "#FFD700",
  "#FFC125",
  "#EECBAD",
  // 绿
  "#4BC0C0",
  "#2E8B57",
  "#3CB371",
  "#20B2AA",
  // 紫
  "#9966FF",
  "#8A2BE2",
  "#9370DB",
  "#BA55D3",
  // 橙
  "#FF9F40",
  "#FF8C00",
  "#FFA500",
  "#FF7F50",
  // 粉
  "#FFB6C1",
  "#FF69B4",
  "#DB7093",
  "#FF1493",
  // 青
  "#00CED1",
  "#40E0D0",
  "#48D1CC",
  "#7FFFD4",
  // 棕
  "#D2691E",
  "#B8860B",
  "#CD853F",
  "#F4A460",
  // 灰
  "#808080",
  "#A9A9A9",
  "#C0C0C0",
  "#696969"
];
const HEATMAP_COLORS = [
  "#E6E6E6",
  // 无记录 (230,230,230)
  "#D2F0D2",
  // <1h
  "#A0E6A0",
  // 1-3h
  "#64D264",
  // 3-5h
  "#32BE32",
  // 5-8h
  "#00A000"
  // >8h
];
const HEATMAP_LEGEND = ["无记录", "<1小时", "1-3小时", "3-5小时", "5-8小时", ">8小时"];
const DEFAULT_QUOTES = ["欢迎使用快捷记录器", "记录生活的每一个瞬间"];
function defaultConfig(dir) {
  return {
    recordPath: path.join(dir, "便携记录.txt"),
    quotesPath: path.join(dir, "语录.txt"),
    todoPath: path.join(dir, "待办.txt"),
    heatmapPath: path.join(dir, "热力图数据.txt")
  };
}
const DATE_LINE_RE = /^\d{1,2}\.\d{1,2}$/;
function isDateLine(line) {
  return DATE_LINE_RE.test(line.trim());
}
function dateSortKey(date) {
  const m = /^(\d{1,2})\.(\d{1,2})$/.exec(date.trim());
  if (!m) return 0;
  return Number(m[1]) * 100 + Number(m[2]);
}
function formatMinutes(minutes) {
  if (!Number.isFinite(minutes)) return "0.0";
  return Number.isInteger(minutes) ? `${minutes}.0` : String(minutes);
}
const CLASS_HOUR_RE = /(\d+)\[([^\]]*)\]/g;
const ENTRY_RE = /(\d+(?:\.\d+)?)\(([^)]*)\)/g;
function parseTimeEntries(rest) {
  const out = [];
  CLASS_HOUR_RE.lastIndex = 0;
  let group;
  while ((group = CLASS_HOUR_RE.exec(rest)) !== null) {
    const classHour = Number(group[1]);
    const inner = group[2] ?? "";
    ENTRY_RE.lastIndex = 0;
    let entry;
    while ((entry = ENTRY_RE.exec(inner)) !== null) {
      const minutes = Number(entry[1]);
      const raw = (entry[2] ?? "").trim();
      const colon = raw.indexOf(":");
      let label = null;
      let content = raw;
      if (colon > 0) {
        label = raw.slice(0, colon).trim() || null;
        content = raw.slice(colon + 1).trim();
      }
      if (!Number.isFinite(minutes) || minutes <= 0) continue;
      out.push({ classHour, minutes, label, content });
    }
  }
  return out;
}
function serializeTimeEntries(entries) {
  const groups = /* @__PURE__ */ new Map();
  for (const e of entries) {
    const list = groups.get(e.classHour);
    if (list) list.push(e);
    else groups.set(e.classHour, [e]);
  }
  const hours = [...groups.keys()].sort((a, b2) => a - b2);
  return hours.map((h2) => {
    const items = groups.get(h2).map((e) => {
      const labelPrefix = e.label ? `${e.label}: ` : "";
      return `${formatMinutes(e.minutes)}(${labelPrefix}${e.content})`;
    });
    return `${h2}[${items.join(" ")}]`;
  }).join(" ");
}
function parseDoc(text) {
  const byDate = /* @__PURE__ */ new Map();
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\t/g, "").trim();
    if (!line) continue;
    if (isDateLine(line)) {
      const date = line;
      let day = byDate.get(date);
      if (!day) {
        day = { date, times: {}, contents: {} };
        byDate.set(date, day);
      }
      current = day;
      continue;
    }
    const todMatch = /^(早上|中午|晚上)\s*:(.*)$/.exec(line);
    if (todMatch) {
      if (!current) continue;
      const timeOfDay = todMatch[1];
      const entries = parseTimeEntries(todMatch[2] ?? "");
      const list = current.times[timeOfDay] ?? [];
      current.times[timeOfDay] = list.concat(entries);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon > 0) {
      if (!current) continue;
      const key = line.slice(0, colon).trim();
      const content = line.slice(colon + 1).trim();
      if (!key) continue;
      current.contents[key] = content;
    }
  }
  return { days: sortDays([...byDate.values()]) };
}
function sortDays(days) {
  return [...days].sort((a, b2) => dateSortKey(b2.date) - dateSortKey(a.date));
}
function serializeDoc(doc, opts = {}) {
  const tab = opts.tabContent ? "	" : "";
  const chunks = [];
  for (const day of sortDays(doc.days)) {
    const lines = [day.date];
    for (const timeOfDay of TIME_OF_DAY_ORDER) {
      const entries = day.times[timeOfDay];
      if (!entries || entries.length === 0) continue;
      const body = serializeTimeEntries(entries);
      lines.push(`${timeOfDay}: ${body}`);
    }
    for (const key of Object.keys(day.contents).sort()) {
      lines.push(`${tab}${key}: ${day.contents[key]}`);
    }
    chunks.push(`${lines.join("\n")}
`);
  }
  return chunks.join("\n");
}
function renderText(doc) {
  return serializeDoc(doc, { tabContent: true });
}
function emptyStats() {
  return { daily: {}, byTimeOfDay: {}, byLabel: {}, totalMinutes: 0, dayCount: 0 };
}
function computeStats(doc) {
  const stats = emptyStats();
  for (const day of doc.days) {
    let dayTotal = 0;
    for (const timeOfDay of TIME_OF_DAY_ORDER) {
      for (const e of day.times[timeOfDay] ?? []) {
        dayTotal += e.minutes;
        stats.byTimeOfDay[timeOfDay] = (stats.byTimeOfDay[timeOfDay] ?? 0) + e.minutes;
        if (e.label) stats.byLabel[e.label] = (stats.byLabel[e.label] ?? 0) + e.minutes;
      }
    }
    if (dayTotal > 0) {
      stats.daily[day.date] = dayTotal;
      stats.totalMinutes += dayTotal;
      stats.dayCount += 1;
    }
  }
  return stats;
}
function formatDuration(minutes) {
  const total = Math.round(minutes);
  const h2 = Math.floor(total / 60);
  const m = total % 60;
  return `${h2}h${m}m`;
}
function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch {
    return "";
  }
}
function writeText(filePath, content) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, content, "utf-8");
}
function readRecordText(config) {
  return readTextSafe(config.recordPath);
}
function loadDoc(config) {
  return parseDoc(readRecordText(config));
}
function loadConfig(configPath, dir) {
  const fallback = defaultConfig(dir);
  const raw = readTextSafe(configPath);
  if (!raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return {
      recordPath: str(parsed.recordPath, fallback.recordPath),
      quotesPath: str(parsed.quotesPath, fallback.quotesPath),
      todoPath: str(parsed.todoPath, fallback.todoPath),
      heatmapPath: str(parsed.heatmapPath, fallback.heatmapPath)
    };
  } catch {
    return fallback;
  }
}
function str(value, fallback) {
  return typeof value === "string" && value.trim() ? value : fallback;
}
function saveConfig(configPath, config) {
  writeText(configPath, `${JSON.stringify(config, null, 2)}
`);
}
const HEATMAP_HEADER = "# 热力图数据格式: 年份,月.日,学习分钟数";
function loadHeatmap(filePath) {
  const out = {};
  const raw = readTextSafe(filePath);
  for (const line of raw.split(/\r?\n/)) {
    const trimmed2 = line.trim();
    if (!trimmed2 || trimmed2.startsWith("#")) continue;
    const parts = trimmed2.split(",");
    if (parts.length < 3) continue;
    const year = Number(parts[0]);
    const date = parts[1].trim();
    const minutes = Number(parts[2]);
    if (!Number.isFinite(year) || !date || !Number.isFinite(minutes) || minutes <= 0) continue;
    const key = String(year);
    if (!out[key]) out[key] = {};
    out[key][date] = minutes;
  }
  return out;
}
function saveHeatmap(filePath, data) {
  const lines = [HEATMAP_HEADER];
  for (const year of Object.keys(data).sort()) {
    for (const date of Object.keys(data[year]).sort()) {
      const minutes = data[year][date];
      if (minutes > 0) lines.push(`${year},${date},${minutes}`);
    }
  }
  writeText(filePath, `${lines.join("\n")}
`);
}
function mergeHeatmap(config, stats, year = (/* @__PURE__ */ new Date()).getFullYear()) {
  const data = loadHeatmap(config.heatmapPath);
  const key = String(year);
  if (!data[key]) data[key] = {};
  const next = {};
  for (const [date, minutes] of Object.entries(stats.daily)) {
    if (minutes > 0) next[date] = minutes;
  }
  data[key] = next;
  saveHeatmap(config.heatmapPath, data);
  return data;
}
function loadQuotes(config) {
  if (!fs.existsSync(config.quotesPath)) {
    saveQuotes(config, DEFAULT_QUOTES);
    return [...DEFAULT_QUOTES];
  }
  return readTextSafe(config.quotesPath).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}
function saveQuotes(config, quotes) {
  writeText(config.quotesPath, quotes.length ? `${quotes.join("\n")}
` : "");
}
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
function isValidDeadline(value) {
  if (!DATE_ONLY_RE.test(value.trim())) return false;
  const [y2, m, d] = value.trim().split("-").map(Number);
  const dt = new Date(y2, m - 1, d);
  return dt.getFullYear() === y2 && dt.getMonth() === m - 1 && dt.getDate() === d;
}
function loadTodos(config) {
  const raw = readTextSafe(config.todoPath);
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed2 = line.trim();
    if (!trimmed2) continue;
    const idx = trimmed2.indexOf("|");
    if (idx <= 0) continue;
    const content = trimmed2.slice(0, idx).trim();
    const deadline = trimmed2.slice(idx + 1).trim();
    if (!content || !isValidDeadline(deadline)) continue;
    out.push({ content, deadline });
  }
  return sortTodos(out);
}
function saveTodos(config, todos) {
  const body = sortTodos(todos).map((t2) => `${t2.content}|${t2.deadline}`).join("\n");
  writeText(config.todoPath, body ? `${body}
` : "");
}
function sortTodos(todos) {
  return [...todos].sort((a, b2) => a.deadline.localeCompare(b2.deadline));
}
function todoStatus(deadline, now = /* @__PURE__ */ new Date()) {
  if (!isValidDeadline(deadline)) return "日期无效";
  const [y2, m, d] = deadline.split("-").map(Number);
  const deadlineMs = new Date(y2, m - 1, d, 0, 0, 0, 0).getTime();
  const days = Math.trunc((deadlineMs - now.getTime()) / 864e5);
  if (days === 0) return "今天截止";
  if (days > 0) return `${days}天后截止`;
  return `已逾期${-days}天`;
}
function ensureDay(doc, date) {
  let day = doc.days.find((d) => d.date === date);
  if (!day) {
    day = { date, times: {}, contents: {} };
    doc.days.push(day);
  }
  return day;
}
function sameEntry(a, target) {
  return a.classHour === target.classHour && Math.abs(a.minutes - target.minutes) < 1e-9 && (a.label ?? null) === (target.label ?? null) && a.content === target.content;
}
function pruneDoc(doc) {
  for (const day of doc.days) {
    for (const timeOfDay of Object.keys(day.times)) {
      const list = day.times[timeOfDay].filter((e) => e.content.trim() || e.minutes > 0);
      if (list.length === 0) delete day.times[timeOfDay];
      else day.times[timeOfDay] = list;
    }
  }
  doc.days = sortDays(doc.days);
}
function removeDayIfEmpty(doc, date) {
  const day = doc.days.find((d) => d.date === date);
  if (!day) return;
  const hasTimes = Object.values(day.times).some((list) => list.length > 0);
  const hasContents = Object.keys(day.contents).length > 0;
  if (!hasTimes && !hasContents) doc.days = doc.days.filter((d) => d.date !== date);
}
function upsertTimeEntry(doc, date, timeOfDay, value, target) {
  var _a2;
  if (target) {
    const fromDay = doc.days.find((d) => d.date === target.date);
    if (fromDay) {
      const list2 = fromDay.times[target.timeOfDay];
      if (list2) {
        const idx = list2.findIndex((e) => sameEntry(e, target));
        if (idx >= 0) list2.splice(idx, 1);
      }
      removeDayIfEmpty(doc, target.date);
    }
  }
  const day = ensureDay(doc, date);
  const entry = {
    classHour: value.classHour,
    minutes: value.minutes,
    label: ((_a2 = value.label) == null ? void 0 : _a2.trim()) ? value.label.trim() : null,
    content: value.content.trim()
  };
  const list = day.times[timeOfDay] ?? [];
  list.push(entry);
  day.times[timeOfDay] = list;
  pruneDoc(doc);
}
function deleteTimeEntry(doc, target) {
  const day = doc.days.find((d) => d.date === target.date);
  if (!day) return false;
  const list = day.times[target.timeOfDay];
  if (!list) return false;
  const idx = list.findIndex((e) => sameEntry(e, target));
  if (idx < 0) return false;
  list.splice(idx, 1);
  if (list.length === 0) delete day.times[target.timeOfDay];
  removeDayIfEmpty(doc, target.date);
  pruneDoc(doc);
  return true;
}
function upsertContent(doc, date, key, content, target) {
  if (target) {
    const fromDay = doc.days.find((d) => d.date === target.date);
    if (fromDay) {
      delete fromDay.contents[target.key];
      removeDayIfEmpty(doc, target.date);
    }
  }
  const day = ensureDay(doc, date);
  day.contents[key.trim()] = content.trim();
  pruneDoc(doc);
}
function deleteContent(doc, target) {
  const day = doc.days.find((d) => d.date === target.date);
  if (!day) return false;
  if (!(target.key in day.contents)) return false;
  delete day.contents[target.key];
  removeDayIfEmpty(doc, target.date);
  pruneDoc(doc);
  return true;
}
function todayLabel(now = /* @__PURE__ */ new Date()) {
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${m}.${d}`;
}
function snapshot(config) {
  const doc = loadDoc(config);
  return {
    config,
    text: renderText(doc),
    doc,
    stats: computeStats(doc),
    quotes: loadQuotes(config),
    todos: loadTodos(config),
    heatmap: loadHeatmap(config.heatmapPath),
    pieColors: PIE_COLORS,
    heatmapColors: HEATMAP_COLORS,
    heatmapLegend: HEATMAP_LEGEND,
    today: todayLabel()
  };
}
function saveDoc(config, doc) {
  writeText(config.recordPath, serializeDoc(doc, { tabContent: false }));
  mergeHeatmap(config, computeStats(doc));
}
function isoDate(d) {
  const y2 = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y2}-${m}-${day}`;
}
function isoToMd(iso) {
  const [, m, d] = iso.split("-");
  return `${m}.${d}`;
}
function weekRange(offsetWeeks = 0, now = /* @__PURE__ */ new Date()) {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dow = (base.getDay() + 6) % 7;
  const monday = new Date(base);
  monday.setDate(base.getDate() - dow + offsetWeeks * 7);
  const days = [];
  for (let i2 = 0; i2 < 7; i2++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i2);
    days.push(isoDate(d));
  }
  return { start: days[0], end: days[6], days };
}
const WEEKDAY_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
function totalsOf(stats, practice) {
  let p2 = 0;
  let c2 = 0;
  for (const v of Object.values(practice.byDate)) {
    p2 += v.correct + v.wrong;
    c2 += v.correct;
  }
  return {
    minutes: stats.totalMinutes,
    days: stats.dayCount,
    avgMinutes: stats.dayCount > 0 ? stats.totalMinutes / stats.dayCount : 0,
    practice: p2,
    correct: c2,
    accuracy: p2 > 0 ? c2 / p2 * 100 : null,
    created: practice.created
  };
}
function pct(part, whole) {
  if (whole <= 0) return "0.0%";
  return `${(part / whole * 100).toFixed(1)}%`;
}
function deltaDuration(now, prev) {
  const diff = now - prev;
  if (Math.abs(diff) < 0.5) return "持平";
  return `${diff > 0 ? "+" : "−"}${formatDuration(Math.abs(diff))}`;
}
function deltaNumber(now, prev, unit = "") {
  const diff = now - prev;
  if (diff === 0) return "持平";
  return `${diff > 0 ? "+" : "−"}${Math.abs(diff)}${unit}`;
}
function cell(text) {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}
function accuracyText(accuracy) {
  return accuracy === null ? "—" : `${accuracy.toFixed(1)}%`;
}
function entryLine(e) {
  const label = e.label ? `**${e.label}**：` : "";
  return `${formatDuration(e.minutes)}（课时 ${e.classHour}）${label}${e.content}`;
}
function dayDetail(day) {
  const lines = [];
  for (const tod of TIME_OF_DAY_ORDER) {
    for (const e of day.times[tod] ?? []) {
      lines.push(`- ${tod}　${entryLine(e)}`);
    }
  }
  for (const [key, content] of Object.entries(day.contents).sort()) {
    lines.push(`- 备注　**${key}**：${content}`);
  }
  return lines;
}
function dayMinutes(day) {
  let total = 0;
  for (const tod of TIME_OF_DAY_ORDER) {
    for (const e of day.times[tod] ?? []) total += e.minutes;
  }
  return total;
}
function buildWeeklyReport(input) {
  const { doc, todos, practice, prevPractice, range, prevRange } = input;
  const generatedAt = input.generatedAt ?? /* @__PURE__ */ new Date();
  const dayByMd = /* @__PURE__ */ new Map();
  for (const d of doc.days) dayByMd.set(d.date, d);
  const weekDays = range.days.map((iso) => dayByMd.get(isoToMd(iso))).filter((d) => Boolean(d));
  const thisStats = computeStats({ days: sortDays(weekDays) });
  const prevMonthDays = prevRange.days.map((iso) => dayByMd.get(isoToMd(iso))).filter((d) => Boolean(d));
  const prevStats = computeStats({ days: sortDays(prevMonthDays) });
  const now = totalsOf(thisStats, practice);
  const prev = totalsOf(prevStats, prevPractice);
  const hasData = now.minutes > 0 || now.practice > 0;
  const md = [];
  isoToMd(range.start);
  isoToMd(range.end);
  md.push(`# 学习周报 ${range.start} ~ ${range.end}`, "");
  md.push(
    `> 生成时间：${isoDate(generatedAt)} ${String(generatedAt.getHours()).padStart(2, "0")}:${String(
      generatedAt.getMinutes()
    ).padStart(2, "0")}　·　数据来源：便携记录（学习时长）+ 题库练习记录`,
    "",
    ""
  );
  md.push("## 一、总览", "");
  md.push("| 指标 | 本周 | 上周 | 变化 |");
  md.push("| --- | ---: | ---: | ---: |");
  md.push(`| 学习时长 | ${formatDuration(now.minutes)} | ${formatDuration(prev.minutes)} | ${deltaDuration(now.minutes, prev.minutes)} |`);
  md.push(`| 有记录天数 | ${now.days} 天 | ${prev.days} 天 | ${deltaNumber(now.days, prev.days, " 天")} |`);
  md.push(
    `| 日均时长 | ${formatDuration(now.avgMinutes)} | ${formatDuration(prev.avgMinutes)} | ${deltaDuration(
      now.avgMinutes,
      prev.avgMinutes
    )} |`
  );
  md.push(`| 做题数 | ${now.practice} | ${prev.practice} | ${deltaNumber(now.practice, prev.practice)} |`);
  md.push(
    `| 正确率 | ${accuracyText(now.accuracy)} | ${accuracyText(prev.accuracy)} | ${now.accuracy === null || prev.accuracy === null ? "—" : `${now.accuracy - prev.accuracy >= 0 ? "+" : "−"}${Math.abs(now.accuracy - prev.accuracy).toFixed(1)} 个百分点`} |`
  );
  md.push(`| 新增题目 | ${now.created} | ${prev.created} | ${deltaNumber(now.created, prev.created)} |`);
  md.push("");
  if (!hasData) {
    md.push("> 本周没有记录任何学习时长，也没有练习记录。", "");
  }
  md.push("## 二、每日明细", "");
  md.push("| 日期 | 星期 | 时长 | 做题数 | 主要投入 |");
  md.push("| --- | --- | ---: | ---: | --- |");
  range.days.forEach((iso, i2) => {
    const day = dayByMd.get(isoToMd(iso));
    const practiceOfDay = practice.byDate[iso];
    const practiceCount = practiceOfDay ? practiceOfDay.correct + practiceOfDay.wrong : 0;
    const minutes = day ? dayMinutes(day) : 0;
    const labels = /* @__PURE__ */ new Map();
    for (const tod of TIME_OF_DAY_ORDER) {
      for (const e of (day == null ? void 0 : day.times[tod]) ?? []) {
        if (e.label) labels.set(e.label, (labels.get(e.label) ?? 0) + e.minutes);
      }
    }
    const top = [...labels.entries()].sort((a, b2) => b2[1] - a[1])[0];
    const main = top ? `${top[0]}（${formatDuration(top[1])}）` : "—";
    md.push(
      `| ${isoToMd(iso)} | ${WEEKDAY_NAMES[i2]} | ${minutes > 0 ? formatDuration(minutes) : "—"} | ${practiceCount > 0 ? String(practiceCount) : "—"} | ${main} |`
    );
  });
  md.push("");
  md.push("## 三、时段分布", "");
  const todTotal = TIME_OF_DAY_ORDER.reduce((sum, k2) => sum + (thisStats.byTimeOfDay[k2] ?? 0), 0);
  if (todTotal <= 0) {
    md.push("本周没有可统计的时段数据。", "");
  } else {
    for (const tod of TIME_OF_DAY_ORDER) {
      const v = thisStats.byTimeOfDay[tod] ?? 0;
      md.push(`- **${tod}**：${formatDuration(v)}（${pct(v, todTotal)}）`);
    }
    md.push("");
  }
  md.push("## 四、标签投入", "");
  const labelEntries = Object.entries(thisStats.byLabel).sort((a, b2) => b2[1] - a[1]);
  const labelTotal = labelEntries.reduce((sum, [, v]) => sum + v, 0);
  if (labelEntries.length === 0) {
    md.push(
      "本周没有带标签的记录。",
      "",
      "> 提示：便携记录里的 `60.0(数学: 第一章)` 这种写法会被算作「数学」标签；",
      "> 写成 `60.0(第一章)` 则只有内容、不进标签统计。",
      ""
    );
  } else {
    md.push("| 标签 | 时长 | 占比 |");
    md.push("| --- | ---: | ---: |");
    for (const [name, v] of labelEntries) {
      md.push(`| ${cell(name)} | ${formatDuration(v)} | ${pct(v, labelTotal)} |`);
    }
    md.push("");
    const untagged = thisStats.totalMinutes - labelTotal;
    if (untagged > 0.5) {
      md.push(`> 另有 ${formatDuration(untagged)} 的记录没有标签，未计入上表。`, "");
    }
  }
  md.push("## 五、本周记录", "");
  if (weekDays.length === 0) {
    md.push("本周没有记录条目。", "");
  } else {
    for (const day of sortDays(weekDays)) {
      const lines = dayDetail(day);
      md.push(`### ${day.date}（${formatDuration(dayMinutes(day))}）`, "");
      md.push(...lines.length > 0 ? lines : ["- （空）"]);
      md.push("");
    }
  }
  md.push("## 六、待办事项", "");
  if (todos.length === 0) {
    md.push("没有待办事项。", "");
  } else {
    md.push("| # | 内容 | 截止日期 | 状态 |");
    md.push("| ---: | --- | --- | --- |");
    todos.forEach((t2, i2) => {
      md.push(`| ${i2 + 1} | ${cell(t2.content)} | ${t2.deadline} | ${todoStatus(t2.deadline, generatedAt)} |`);
    });
    md.push("");
  }
  return {
    markdown: `${md.join("\n").trimEnd()}
`,
    hasData,
    minutes: now.minutes,
    practice: now.practice
  };
}
function reportFileName(range) {
  return `学习周报 ${range.start} ~ ${range.end}.md`;
}
let mainWindow = null;
let agentBridge = null;
let browserView = null;
const terminals = /* @__PURE__ */ new Map();
async function spawnPtyForWindow(winId, cwd) {
  var _a2;
  if (terminals.has(winId)) {
    const existing = terminals.get(winId);
    (_a2 = existing.kill) == null ? void 0 : _a2.call(existing);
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
async function scanDir(dirPath) {
  try {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    const result = [];
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      result.push({
        name: e.name,
        path: path.join(dirPath, e.name).replace(/\\/g, "/"),
        isDir: e.isDirectory(),
        children: e.isDirectory() ? await scanDir(path.join(dirPath, e.name)) : void 0
      });
    }
    return result;
  } catch {
    return [];
  }
}
function registerHostHandlers(bridge) {
  bridge.onHostRequest("file/read", async (params) => {
    try {
      const content = await fsp.readFile(params.path, "utf-8");
      return { content };
    } catch (err) {
      throw new Error(`Cannot read ${params.path}: ${err.message}`);
    }
  });
  bridge.onHostRequest("file/write", async (params) => {
    try {
      const dir = path.dirname(params.path);
      try {
        await fsp.access(dir);
      } catch {
        await fsp.mkdir(dir, { recursive: true });
      }
      await fsp.writeFile(params.path, params.content, "utf-8");
      process.stderr.write(`[main] Wrote ${params.content.length} bytes to ${params.path}
`);
      return { success: true, path: params.path, bytes: params.content.length };
    } catch (err) {
      const code = err.code;
      const isPerm = code === "EACCES" || code === "EPERM";
      let message = err.message;
      if (isPerm) {
        const tmp = await import("node:os");
        message = `${message}
The directory may be read-only (e.g. Docker read-only mount). Writable temp: ${tmp.tmpdir()}`;
      }
      process.stderr.write(`[main] Write FAILED ${params.path}: ${message}
`);
      return { success: false, error: message, code };
    }
  });
  bridge.onHostRequest("file/exists", async (params) => {
    try {
      const stat = await fsp.stat(params.path);
      return { exists: true, isDirectory: stat.isDirectory() };
    } catch {
      return { exists: false };
    }
  });
  bridge.onHostRequest("grep/search", async (params) => {
    const { pattern, searchPath, include, multiline } = params;
    try {
      const output = await runRg(pattern, searchPath, { include, multiline });
      return { output: output.slice(0, 1e4) || "(no matches)" };
    } catch {
      const results = await searchFiles(searchPath, new RegExp(pattern, "g" + (multiline ? "s" : "")), include);
      return { output: results.slice(0, 1e4) || "(no matches)" };
    }
  });
  bridge.onHostRequest("glob/search", async (params) => {
    const { pattern, dir } = params;
    const normalized = pattern.startsWith("**/") ? pattern : `**/${pattern}`;
    const regex = globToRegex(normalized);
    const results = [];
    await walkFiles(dir, dir, regex, results);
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
      const r2 = await clickAtCoords(bv, coords.x, coords.y);
      return r2;
    }
    if (ref !== void 0 && ref !== null) {
      const cached = _browserRefCache.get(Number(ref));
      if (!cached) {
        return { success: false, error: "Ref not found: " + String(ref) + ". Run BrowserSnapshot first." };
      }
      const r2 = await clickAtCoords(bv, cached.x, cached.y);
      return { success: true, clicked: r2.clicked + " [e" + ref + "]" };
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
    const { x: x2, y: y2 } = params;
    process.stderr.write(`[comp] mouseMove called: (${x2}, ${y2})
`);
    if (typeof x2 !== "number" || typeof y2 !== "number") {
      process.stderr.write(`[comp] mouseMove FAILED: invalid params
`);
      return { success: false, error: "x and y (numbers) are required" };
    }
    try {
      await nutJs.mouse.setPosition({ x: Math.round(x2), y: Math.round(y2) });
      process.stderr.write(`[comp] mouseMove OK: (${Math.round(x2)}, ${Math.round(y2)})
`);
      return { success: true, position: { x: Math.round(x2), y: Math.round(y2) } };
    } catch (err) {
      process.stderr.write(`[comp] mouseMove ERROR: ${err.message || String(err)}
`);
      return { success: false, error: "Mouse move failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/mouseClick", async (params) => {
    const { x: x2, y: y2, button } = params;
    try {
      if (typeof x2 === "number" && typeof y2 === "number") {
        await nutJs.mouse.setPosition({ x: Math.round(x2), y: Math.round(y2) });
        await new Promise((r2) => setTimeout(r2, 50));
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
    const { x: x2, y: y2 } = params;
    try {
      if (typeof x2 === "number" && typeof y2 === "number") {
        await nutJs.mouse.setPosition({ x: Math.round(x2), y: Math.round(y2) });
        await new Promise((r2) => setTimeout(r2, 50));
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
      for (const k2 of keys) {
        const key = keyMap[k2.toLowerCase()] || k2;
        await nutJs.keyboard.pressKey(key);
      }
      await new Promise((r2) => setTimeout(r2, 30));
      for (const k2 of [...keys].reverse()) {
        const key = keyMap[k2.toLowerCase()] || k2;
        await nutJs.keyboard.releaseKey(key);
      }
      return { success: true, pressed: keys.join("+") };
    } catch (err) {
      return { success: false, error: "Keyboard press failed: " + (err.message || String(err)) };
    }
  });
  bridge.onHostRequest("comp/wait", async (params) => {
    const { ms: ms2 } = params;
    const delay2 = Math.min(Math.max(ms2 || 1e3, 100), 3e4);
    await new Promise((r2) => setTimeout(r2, delay2));
    return { success: true, waited: delay2 };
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
async function searchFiles(dir, regex, include) {
  const results = [];
  try {
    const stat = await fsp.stat(dir);
    if (stat.isFile()) {
      if (include && !matchGlob(path.basename(dir), include)) return "";
      try {
        const content = await fsp.readFile(dir, "utf-8");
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
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return "";
  }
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
  let i2 = 0;
  while (i2 < pattern.length) {
    if (pattern.slice(i2, i2 + 3) === "**/") {
      regex += "(.*/)?";
      i2 += 3;
    } else if (pattern[i2] === "*") {
      regex += "[^/]*";
      i2++;
    } else if (pattern[i2] === "?") {
      regex += "[^/]";
      i2++;
    } else if (pattern[i2] === ".") {
      regex += "\\.";
      i2++;
    } else if (pattern[i2] === "/") {
      regex += "\\/";
      i2++;
    } else {
      regex += pattern[i2];
      i2++;
    }
  }
  regex += "$";
  return new RegExp(regex);
}
async function walkFiles(base, current, regex, results) {
  let entries;
  try {
    entries = await fsp.readdir(current, { withFileTypes: true });
  } catch {
    return;
  }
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
async function clickAtCoords(bv, x2, y2) {
  const rx = Math.round(x2);
  const ry = Math.round(y2);
  return bv.webContents.executeJavaScript(
    "(function() {const el = document.elementFromPoint(" + rx + "," + ry + ");if (!el) return { success: false, error: 'No element at (" + rx + "," + ry + ")' };el.dispatchEvent(new MouseEvent('click', { clientX: " + rx + ", clientY: " + ry + `, bubbles: true, cancelable: true, view: window }));const tag = el.tagName.toLowerCase();const text = (el.textContent || '').trim().slice(0, 80);return { success: true, clicked: tag + (text ? ': "' + text + '"' : '') + ' at (` + rx + "," + ry + ")' };})()"
  );
}
async function resolveAndTypeAtCoords(bv, x2, y2, text) {
  const rx = Math.round(x2);
  const ry = Math.round(y2);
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
  var _a2, _b;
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
      (_b = (_a2 = browserView.webContents).destroy) == null ? void 0 : _b.call(_a2);
    } catch {
    }
    browserView = null;
  }
}
function sleep(ms2) {
  return new Promise((resolve) => setTimeout(resolve, ms2));
}
function registerGitHandlers() {
  electron.ipcMain.handle("git:open", async (_event, repoPath) => {
    return gitService.open(repoPath, mainWindow);
  });
  electron.ipcMain.handle("git:close", async () => {
    gitService.close();
  });
  electron.ipcMain.handle("git:refresh", async () => {
    return gitService.refresh();
  });
  electron.ipcMain.handle("git:diff", async (_event, filePath, staged) => {
    return gitService.getDiff(filePath, staged);
  });
  electron.ipcMain.handle("git:diff-vs-head", async (_event, filePath) => {
    return gitService.getFileDiffVsHead(filePath);
  });
  electron.ipcMain.handle("git:stage-file", async (_event, filePath) => {
    await gitService.stageFile(filePath);
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:stage-all", async () => {
    await gitService.stageAll();
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:unstage-file", async (_event, filePath) => {
    await gitService.unstageFile(filePath);
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:unstage-all", async () => {
    await gitService.unstageAll();
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:discard-file", async (_event, filePath) => {
    await gitService.discardFile(filePath);
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:commit", async (_event, message) => {
    const hash = await gitService.commit(message);
    await gitService.refresh();
    return { commit: hash };
  });
  electron.ipcMain.handle("git:branches", async () => {
    return gitService.getBranches();
  });
  electron.ipcMain.handle("git:switch-branch", async (_event, name) => {
    await gitService.switchBranch(name);
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:create-branch", async (_event, name) => {
    await gitService.createBranch(name);
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:log", async (_event, maxCount) => {
    return gitService.getLog(maxCount);
  });
  electron.ipcMain.handle("git:commit-diff", async (_event, commitHash) => {
    return gitService.getCommitDiff(commitHash);
  });
  electron.ipcMain.handle("git:push", async () => {
    await gitService.push();
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:pull", async () => {
    await gitService.pull();
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:fetch", async () => {
    await gitService.fetch();
    await gitService.refresh();
  });
  electron.ipcMain.handle("git:graph", async (_event, maxCount) => {
    return gitService.getGraph(maxCount);
  });
  electron.ipcMain.handle("git:merge", async (_event, branchName) => {
    const summary = await gitService.merge(branchName);
    await gitService.refresh();
    return { summary };
  });
  electron.ipcMain.handle("git:raw", async (_event, args) => {
    return gitService.raw(args);
  });
  electron.ipcMain.handle("git:commit-detail", async (_event, commitHash) => {
    return gitService.getCommitDetail(commitHash);
  });
}
let learnDbInstance = null;
function getLearnRoot() {
  return path.join(electron.app.getPath("userData"), "learn");
}
function ensureLearnReady() {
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
  }
  if (needWrite) {
    fs.writeFileSync(
      configPath,
      JSON.stringify({ type: "learn", metadata: { singleton: true } }, null, 2),
      "utf-8"
    );
  }
  if (!learnDbInstance) {
    learnDbInstance = openLearnDb(path.join(root, "bank.db"));
  }
  return { root, db: learnDbInstance, filesDir };
}
function registerLearnIpc() {
  const handle = (channel, fn) => {
    electron.ipcMain.handle(channel, async (_event, ...args) => {
      const { db } = ensureLearnReady();
      return fn(db, ...args);
    });
  };
  electron.ipcMain.handle("learn:init", async () => {
    const { root, filesDir } = ensureLearnReady();
    return { root, filesDir };
  });
  electron.ipcMain.handle("learn:root", async () => {
    const { root, filesDir } = ensureLearnReady();
    return { root, filesDir };
  });
  handle("learn:bank:children", (db, parentId) => listFolders(db, parentId));
  handle("learn:bank:tree", (db) => getFolderTree(db));
  handle("learn:bank:folder", (db, id) => getFolder(db, id));
  handle("learn:bank:folderPath", (db, id) => getFolderPath(db, id));
  handle(
    "learn:bank:addFolder",
    (db, name, parentId) => createFolder(db, name, parentId)
  );
  handle("learn:bank:updateFolder", (db, id, name) => {
    updateFolder(db, id, name);
    return true;
  });
  handle("learn:bank:deleteFolder", (db, id) => {
    deleteFolder(db, id);
    return true;
  });
  handle("learn:bank:questions", (db, folderId) => listQuestions(db, folderId));
  handle("learn:bank:question", (db, id) => getQuestion(db, id));
  handle("learn:bank:addQuestion", (db, data) => createQuestion(db, data));
  handle("learn:bank:updateQuestion", (db, id, patch) => {
    updateQuestion(db, id, patch);
    return getQuestion(db, id);
  });
  handle("learn:bank:deleteQuestion", (db, id) => {
    deleteQuestion(db, id);
    return true;
  });
  handle("learn:bank:shuffle", (db, folderId) => shuffleFolder(db, folderId));
  handle(
    "learn:bank:batchImport",
    (db, folderId, items) => batchImport(db, folderId, items)
  );
  handle(
    "learn:bank:search",
    (db, query, topK) => searchQuestions(db, query, topK ?? 20)
  );
  handle("learn:bank:byCollection", (db, level) => listByCollectionLevel(db, level));
  handle("learn:bank:collectionCounts", (db) => collectionCounts(db));
  handle("learn:practice:record", (db, questionId, result, date) => {
    recordPractice(db, questionId, result, date);
    return true;
  });
  handle(
    "learn:practice:mark",
    (db, questionId, knows) => markQuestion(db, questionId, knows)
  );
  handle("learn:practice:collect", (db, id) => collectQuestion(db, id));
  handle("learn:practice:uncollect", (db, id) => uncollectQuestion(db, id));
  handle("learn:practice:favorite", (db, id) => favoriteQuestion(db, id));
  handle("learn:practice:unfavorite", (db, id) => unfavoriteQuestion(db, id));
  handle(
    "learn:practice:setMastered",
    (db, id, mastered) => setMastered(db, id, mastered)
  );
  handle("learn:practice:resetFolder", (db, folderId) => resetFolderMastered(db, folderId));
  handle("learn:stats:summary", (db) => statsSummary(db));
  handle("learn:stats:heatmap", (db, days, year) => heatmapData(db, days ?? 365, year));
  handle("learn:stats:daily", (db, days) => dailyStats(db, days ?? 365));
  handle("learn:artifact:get", (db, id) => getArtifact(db, id));
  handle("learn:artifact:list", (db, limit) => listArtifacts(db, limit ?? 50));
  handle("learn:artifact:delete", (db, id) => {
    deleteArtifact(db, id);
    return true;
  });
  electron.ipcMain.handle("learn:openDoc", async (_event, key, title) => {
    mainWindow == null ? void 0 : mainWindow.webContents.send("learn:open-doc", { key, title });
    return true;
  });
}
const pendingAsks = /* @__PURE__ */ new Map();
let askSeq = 0;
function registerAskHandlers(bridge) {
  bridge.onHostRequest("ui/ask", async (params) => {
    const questions = Array.isArray(params == null ? void 0 : params.questions) ? params.questions : [];
    if (questions.length === 0) throw new Error("ui/ask: questions is required");
    const requestId = `ask_${Date.now()}_${askSeq++}`;
    const payload = {
      requestId,
      title: String((params == null ? void 0 : params.title) ?? "需要你确认"),
      questions
    };
    return new Promise((resolve) => {
      let timer = null;
      const webContents = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
      const finish = (result) => {
        if (!pendingAsks.has(requestId)) return;
        pendingAsks.delete(requestId);
        if (timer) clearTimeout(timer);
        try {
          webContents == null ? void 0 : webContents.removeListener("destroyed", onDestroyed);
        } catch {
        }
        try {
          mainWindow == null ? void 0 : mainWindow.webContents.send("agent:ask-resolved", { requestId, ...result });
        } catch {
        }
        resolve(result);
      };
      const onDestroyed = () => finish({ answered: false, answers: [], reason: "no_window" });
      if (!webContents) {
        resolve({ answered: false, answers: [], reason: "no_window" });
        return;
      }
      pendingAsks.set(requestId, finish);
      timer = setTimeout(() => finish({ answered: false, answers: [], reason: "timeout" }), 10 * 60 * 1e3);
      try {
        webContents.once("destroyed", onDestroyed);
      } catch {
      }
      webContents.send("agent:ask", payload);
    });
  });
  electron.ipcMain.handle("agent:ask-answer", async (_event, requestId, answers) => {
    const finish = pendingAsks.get(requestId);
    if (!finish) return false;
    const list = Array.isArray(answers) ? answers.map((a) => ({
      id: String((a == null ? void 0 : a.id) ?? ""),
      selected: Array.isArray(a == null ? void 0 : a.selected) ? a.selected.map((s) => String(s)) : void 0,
      text: typeof (a == null ? void 0 : a.text) === "string" ? a.text : void 0
    })) : [];
    finish({ answered: list.length > 0, answers: list, reason: list.length > 0 ? void 0 : "skipped" });
    return true;
  });
}
function registerLearnHostHandlers(bridge) {
  const mutating = (method, fn) => {
    bridge.onHostRequest(method, async (params) => {
      const result = await fn(params);
      mainWindow == null ? void 0 : mainWindow.webContents.send("learn:bank-changed");
      return result;
    });
  };
  bridge.onHostRequest("learn/bank/folders", async () => {
    const { db } = ensureLearnReady();
    return { folders: getFolderTree(db) };
  });
  bridge.onHostRequest("learn/bank/search", async (params) => {
    const { db } = ensureLearnReady();
    const results = searchQuestions(db, String((params == null ? void 0 : params.query) ?? ""), (params == null ? void 0 : params.topK) ?? 20);
    return { count: results.length, questions: results };
  });
  bridge.onHostRequest("learn/bank/get", async (params) => {
    const { db } = ensureLearnReady();
    const q2 = getQuestion(db, Number(params == null ? void 0 : params.id));
    if (!q2) throw new Error(`题目 ${params == null ? void 0 : params.id} 不存在`);
    return { question: q2 };
  });
  mutating("learn/bank/add", async (params) => {
    const { db } = ensureLearnReady();
    let folderId = (params == null ? void 0 : params.folder_id) != null ? Number(params.folder_id) : null;
    if (folderId == null) {
      const name = String((params == null ? void 0 : params.folder_name) ?? "默认题库");
      const found = getFolderTree(db).find(
        (f) => f.name === name
      );
      folderId = found ? found.id : createFolder(db, name, null);
    }
    const id = createQuestion(db, {
      folder_id: folderId,
      question_type: (params == null ? void 0 : params.question_type) ?? "text",
      question_text: String((params == null ? void 0 : params.question_text) ?? ""),
      options: (params == null ? void 0 : params.options) ?? null,
      answer: (params == null ? void 0 : params.answer) ?? null,
      explanation: (params == null ? void 0 : params.explanation) ?? null
    });
    return { id, folder_id: folderId };
  });
  mutating("learn/bank/update", async (params) => {
    const { db } = ensureLearnReady();
    const id = Number(params == null ? void 0 : params.id);
    updateQuestion(db, id, {
      question_text: params == null ? void 0 : params.question_text,
      question_type: params == null ? void 0 : params.question_type,
      options: params == null ? void 0 : params.options,
      answer: params == null ? void 0 : params.answer,
      explanation: params == null ? void 0 : params.explanation
    });
    return { question: getQuestion(db, id) };
  });
  mutating("learn/bank/delete", async (params) => {
    const { db } = ensureLearnReady();
    const id = Number(params == null ? void 0 : params.id);
    const before = getQuestion(db, id);
    if (!before) throw new Error(`题目 ${id} 不存在`);
    deleteQuestion(db, id);
    return { deleted: id };
  });
  mutating("learn/bank/folder/add", async (params) => {
    const { db } = ensureLearnReady();
    const id = createFolder(
      db,
      String((params == null ? void 0 : params.name) ?? "新文件夹"),
      (params == null ? void 0 : params.parent_id) != null ? Number(params.parent_id) : null
    );
    return { id };
  });
  mutating("learn/bank/saveExplanation", async (params) => {
    const { db } = ensureLearnReady();
    const id = Number(params == null ? void 0 : params.id);
    const q2 = getQuestion(db, id);
    if (!q2) throw new Error(`题目 ${id} 不存在`);
    const content = String((params == null ? void 0 : params.content) ?? "");
    const mode = (params == null ? void 0 : params.mode) === "append" ? "append" : "overwrite";
    const next = mode === "append" && q2.explanation ? `${q2.explanation}

${content}` : content;
    updateQuestion(db, id, { explanation: next });
    return { id, mode, explanation: next };
  });
  bridge.onHostRequest("learn/artifact/show", async (params) => {
    const { db } = ensureLearnReady();
    const id = createArtifact(
      db,
      String((params == null ? void 0 : params.title) ?? "提取产物"),
      (params == null ? void 0 : params.format) === "questions" ? "questions" : "markdown",
      String((params == null ? void 0 : params.content) ?? "")
    );
    const key = `learn://artifact/${id}`;
    mainWindow == null ? void 0 : mainWindow.webContents.send("learn:open-doc", { key, title: String((params == null ? void 0 : params.title) ?? "提取产物") });
    return { id, key };
  });
  mutating("learn/artifact/saveToBank", async (params) => {
    const { db } = ensureLearnReady();
    const items = (params == null ? void 0 : params.questions) ?? [];
    const folderId = Number(params == null ? void 0 : params.folder_id);
    const ids = batchImport(db, folderId, items);
    return { saved: ids.length, ids };
  });
}
function getRecordDir() {
  return path.join(getLearnRoot(), "record");
}
function ensureRecordConfig() {
  const dir = getRecordDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const configPath = path.join(dir, "config.json");
  return { dir, configPath, config: loadConfig(configPath, dir) };
}
function readRecordSnapshot() {
  const { config } = ensureRecordConfig();
  return snapshot(config);
}
function notifyRecordChanged() {
  if (!mainWindow || mainWindow.webContents.isDestroyed()) return;
  try {
    mainWindow.webContents.send("learn:record-changed");
  } catch {
  }
}
function mutateRecord(fn) {
  const { config } = ensureRecordConfig();
  fn(config);
  notifyRecordChanged();
  return snapshot(config);
}
function pickOpenFile(title, defaultPath) {
  const options = {
    title,
    defaultPath,
    properties: ["openFile"],
    filters: [{ name: "文本文件", extensions: ["txt"] }]
  };
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  return (win ? electron.dialog.showOpenDialog(win, options) : electron.dialog.showOpenDialog(options)).then(
    (r2) => r2.canceled || r2.filePaths.length === 0 ? null : r2.filePaths[0]
  );
}
function pickSaveFile(title, defaultPath) {
  const options = {
    title,
    defaultPath,
    filters: [{ name: "文本文件", extensions: ["txt"] }]
  };
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  return (win ? electron.dialog.showSaveDialog(win, options) : electron.dialog.showSaveDialog(options)).then(
    (r2) => r2.canceled || !r2.filePath ? null : r2.filePath
  );
}
function asTimeTarget(raw) {
  if (!raw || typeof raw !== "object" || !raw.date || !raw.timeOfDay) return void 0;
  return {
    date: String(raw.date),
    timeOfDay: String(raw.timeOfDay),
    classHour: Number(raw.classHour) || 0,
    minutes: Number(raw.minutes) || 0,
    label: raw.label ?? null,
    content: String(raw.content ?? "")
  };
}
function asContentTarget(raw) {
  if (!raw || typeof raw !== "object" || !raw.date || !raw.key) return void 0;
  return { date: String(raw.date), key: String(raw.key) };
}
function applyEntryUpsert(config, payload) {
  const doc = loadDoc(config);
  const value = (payload == null ? void 0 : payload.value) ?? {};
  if ((payload == null ? void 0 : payload.kind) === "content") {
    upsertContent(
      doc,
      String(value.date ?? ""),
      String(value.key ?? ""),
      String(value.content ?? ""),
      asContentTarget(payload == null ? void 0 : payload.target)
    );
  } else {
    upsertTimeEntry(
      doc,
      String(value.date ?? ""),
      String(value.timeOfDay ?? ""),
      {
        classHour: Number(value.classHour) || 1,
        minutes: Number(value.minutes) || 0,
        label: value.label ?? null,
        content: String(value.content ?? "")
      },
      asTimeTarget(payload == null ? void 0 : payload.target)
    );
  }
  saveDoc(config, doc);
}
function applyEntryDelete(config, payload) {
  const doc = loadDoc(config);
  const deleted = (payload == null ? void 0 : payload.kind) === "content" ? (() => {
    const target = asContentTarget(payload == null ? void 0 : payload.target);
    return target ? deleteContent(doc, target) : false;
  })() : (() => {
    const target = asTimeTarget(payload == null ? void 0 : payload.target);
    return target ? deleteTimeEntry(doc, target) : false;
  })();
  if (deleted) saveDoc(config, doc);
  return { deleted };
}
function applyTodoUpsert(config, payload) {
  const todos = loadTodos(config);
  const value = (payload == null ? void 0 : payload.value) ?? {};
  const item = {
    content: String(value.content ?? "").trim(),
    deadline: String(value.deadline ?? "").trim()
  };
  const index = Number.isFinite(Number(payload == null ? void 0 : payload.index)) ? Number(payload.index) : -1;
  if (index >= 0 && index < todos.length) todos[index] = item;
  else todos.push(item);
  saveTodos(config, todos);
}
function applyTodoDelete(config, payload) {
  const todos = loadTodos(config);
  const index = Number(payload == null ? void 0 : payload.index);
  if (!Number.isFinite(index) || index < 0 || index >= todos.length) return { deleted: false };
  todos.splice(index, 1);
  saveTodos(config, todos);
  return { deleted: true };
}
function registerRecordIpc() {
  electron.ipcMain.handle("record:load", async () => readRecordSnapshot());
  electron.ipcMain.handle(
    "record:saveText",
    async (_e, text) => mutateRecord((config) => {
      saveDoc(config, parseDoc(String(text ?? "")));
    })
  );
  electron.ipcMain.handle(
    "record:entry/upsert",
    async (_e, payload) => mutateRecord((config) => applyEntryUpsert(config, payload))
  );
  electron.ipcMain.handle(
    "record:entry/delete",
    async (_e, payload) => mutateRecord((config) => applyEntryDelete(config, payload))
  );
  electron.ipcMain.handle(
    "record:todo/upsert",
    async (_e, payload) => mutateRecord((config) => applyTodoUpsert(config, payload))
  );
  electron.ipcMain.handle(
    "record:todo/delete",
    async (_e, payload) => mutateRecord((config) => applyTodoDelete(config, payload))
  );
  electron.ipcMain.handle(
    "record:quotes/save",
    async (_e, quotes) => mutateRecord((config) => {
      saveQuotes(
        config,
        (Array.isArray(quotes) ? quotes : []).map((q2) => String(q2).trim()).filter(Boolean)
      );
    })
  );
  electron.ipcMain.handle(
    "record:config/save",
    async (_e, patch) => mutateRecord((config) => {
      const { configPath } = ensureRecordConfig();
      const next = {
        ...config,
        recordPath: typeof (patch == null ? void 0 : patch.recordPath) === "string" && patch.recordPath.trim() ? patch.recordPath : config.recordPath,
        quotesPath: typeof (patch == null ? void 0 : patch.quotesPath) === "string" && patch.quotesPath.trim() ? patch.quotesPath : config.quotesPath,
        todoPath: typeof (patch == null ? void 0 : patch.todoPath) === "string" && patch.todoPath.trim() ? patch.todoPath : config.todoPath,
        heatmapPath: typeof (patch == null ? void 0 : patch.heatmapPath) === "string" && patch.heatmapPath.trim() ? patch.heatmapPath : config.heatmapPath
      };
      saveConfig(configPath, next);
      Object.assign(config, next);
    })
  );
  electron.ipcMain.handle("record:weeklyReport", async (_e, weekOffset = 0) => {
    try {
      const { config } = ensureRecordConfig();
      const { filesDir, db } = ensureLearnReady();
      const offset = Number(weekOffset) || 0;
      const range = weekRange(offset);
      const prevRange = weekRange(offset - 1);
      const snap = snapshot(config);
      const practice = practiceRangeStats(db, range.start, range.end);
      const prevPractice = practiceRangeStats(db, prevRange.start, prevRange.end);
      const report = buildWeeklyReport({
        doc: snap.doc,
        todos: snap.todos,
        practice,
        prevPractice,
        range,
        prevRange
      });
      if (!report.hasData) {
        return { ok: false, reason: "empty", start: range.start, end: range.end };
      }
      const dir = path.join(filesDir, "周报");
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, reportFileName(range));
      fs.writeFileSync(target, report.markdown, "utf-8");
      return {
        ok: true,
        path: target,
        markdown: report.markdown,
        start: range.start,
        end: range.end,
        minutes: report.minutes,
        practice: report.practice
      };
    } catch (e) {
      return { ok: false, reason: "error", message: e instanceof Error ? e.message : String(e) };
    }
  });
  electron.ipcMain.handle("record:pickFile", async (_e, mode) => {
    const { config, configPath } = ensureRecordConfig();
    if (mode === "new") {
      const picked2 = await pickSaveFile("新建记录文件", path.join(electron.app.getPath("home"), "便携记录.txt"));
      if (!picked2) return { ok: false };
      const target = picked2.toLowerCase().endsWith(".txt") ? picked2 : `${picked2}.txt`;
      saveConfig(configPath, { ...config, recordPath: target });
      notifyRecordChanged();
      return { ok: true, path: target };
    }
    const picked = await pickOpenFile("选择记录文件", config.recordPath);
    if (!picked) return { ok: false };
    saveConfig(configPath, { ...config, recordPath: picked });
    notifyRecordChanged();
    return { ok: true, path: picked };
  });
  electron.ipcMain.handle("record:pickAuxFile", async (_e, kind) => {
    const { config, configPath } = ensureRecordConfig();
    const current = kind === "quotes" ? config.quotesPath : kind === "todo" ? config.todoPath : config.heatmapPath;
    const picked = await pickOpenFile("选择文件", current);
    if (!picked) return { ok: false };
    const next = { ...config };
    if (kind === "quotes") next.quotesPath = picked;
    else if (kind === "todo") next.todoPath = picked;
    else next.heatmapPath = picked;
    saveConfig(configPath, next);
    notifyRecordChanged();
    return { ok: true, path: picked };
  });
  electron.ipcMain.handle("record:importJava", async () => {
    const { config, configPath } = ensureRecordConfig();
    const picked = await pickOpenFile("选择 QuickRecorder 的主记录文件（快捷记录器.txt）", electron.app.getPath("home"));
    if (!picked) return { ok: false };
    const dir = path.dirname(picked);
    const next = { ...config, recordPath: picked };
    const javaCfgPath = path.join(dir, "QuickRecordConfig.txt");
    const javaCfg = /* @__PURE__ */ new Map();
    try {
      for (const line of fs.readFileSync(javaCfgPath, "utf-8").split(/\r?\n/)) {
        const idx = line.indexOf("=");
        if (idx > 0) javaCfg.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
      }
    } catch {
    }
    const pickSibling = (fromConfig, fallbackName) => {
      if (fromConfig && fs.existsSync(fromConfig)) return fromConfig;
      const sibling = path.join(dir, fallbackName);
      return fs.existsSync(sibling) ? sibling : null;
    };
    const quotes = pickSibling(javaCfg.get("quotesStoragePath"), "语录录存储.txt");
    if (quotes) next.quotesPath = quotes;
    const todos = pickSibling(javaCfg.get("todoStoragePath"), "待办事项.txt");
    if (todos) next.todoPath = todos;
    const heatmap = pickSibling(void 0, "热力图数据.txt");
    if (heatmap) next.heatmapPath = heatmap;
    saveConfig(configPath, next);
    notifyRecordChanged();
    return {
      ok: true,
      path: picked,
      linked: {
        quotes: quotes ?? null,
        todos: todos ?? null,
        heatmap: heatmap ?? null
      }
    };
  });
  electron.ipcMain.handle("record:revealPath", async () => {
    const { config } = ensureRecordConfig();
    const { shell } = await import("electron");
    shell.showItemInFolder(config.recordPath);
    return true;
  });
}
function registerRecordHostHandlers(bridge) {
  bridge.onHostRequest("record/get", async () => {
    const { config } = ensureRecordConfig();
    const snap = snapshot(config);
    return {
      path: config.recordPath,
      text: serializeDoc(snap.doc, { tabContent: false }),
      doc: snap.doc,
      stats: snap.stats,
      todos: snap.todos
    };
  });
  bridge.onHostRequest("record/entry/upsert", async (params) => {
    const snap = mutateRecord((config) => applyEntryUpsert(config, params));
    return { doc: snap.doc, text: serializeDoc(snap.doc, { tabContent: false }) };
  });
  bridge.onHostRequest("record/entry/delete", async (params) => {
    const { config } = ensureRecordConfig();
    const result = applyEntryDelete(config, params);
    if (result.deleted) notifyRecordChanged();
    return result;
  });
  bridge.onHostRequest("record/todo/upsert", async (params) => {
    const snap = mutateRecord((config) => applyTodoUpsert(config, params));
    return { todos: snap.todos };
  });
  bridge.onHostRequest("record/todo/delete", async (params) => {
    const { config } = ensureRecordConfig();
    const result = applyTodoDelete(config, params);
    if (result.deleted) notifyRecordChanged();
    return result;
  });
}
function createWindow() {
  electron.session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    delete headers["x-frame-options"];
    delete headers["X-Frame-Options"];
    if (headers["content-security-policy"]) {
      const cspHeaders = Array.isArray(headers["content-security-policy"]) ? headers["content-security-policy"] : [headers["content-security-policy"]];
      headers["content-security-policy"] = cspHeaders.map(
        (h2) => h2.replace(/frame-ancestors\s+[^;]+;?/gi, "").replace(/;;/g, ";")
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
    icon: path.join(__dirname, "..", "public", "icon-codedash.png"),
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
  const agentPath = electron.app.isPackaged ? path.join(process.resourcesPath, "agent-core", "dist", "index.js") : path.join(__dirname, "..", "..", "agent-core", "src", "index.ts");
  agentBridge = new AgentBridge(agentPath);
  registerHostHandlers(agentBridge);
  registerGitHandlers();
  registerLearnHostHandlers(agentBridge);
  registerLearnIpc();
  registerRecordIpc();
  registerRecordHostHandlers(agentBridge);
  registerAskHandlers(agentBridge);
  agentBridge.on("notification", (method, params) => {
    if (!mainWindow || mainWindow.webContents.isDestroyed()) return;
    try {
      mainWindow.webContents.send("agent:notification", { method, params });
    } catch {
    }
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
    return await scanDir(dirPath);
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
        for (const t2 of terms) {
          try {
            const { execSync } = await import("node:child_process");
            execSync(`which ${t2}`, { stdio: "ignore" });
            cmd = t2;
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
    for (const p2 of candidates) {
      if (p2 && fs.existsSync(p2) && fs.existsSync(path.join(p2, "am"))) {
        return p2;
      }
    }
    return null;
  }
  electron.ipcMain.handle("stt:checkModel", async () => {
    const modelPath = resolveVoskModelPath();
    return { available: !!modelPath, modelPath };
  });
  electron.ipcMain.handle("stt:setModelPath", async (_event, p2) => {
    try {
      const dir = p2.trim();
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
