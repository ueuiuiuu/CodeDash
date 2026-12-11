/**
 * CLI 的本地宿主实现
 *
 * agent-core 的工具不直接碰磁盘，而是通过 `hostRequest` 把特权操作交给宿主进程。
 * 桌面端由 Electron 主进程实现这些方法；命令行版本在这里用 Node 原生能力实现同一批契约。
 *
 * 只实现最必要的一组。没实现的会抛错，对应工具会因为拿不到结果而失败 ——
 * 所以 CLI 也刻意不注册那些工具（浏览器 / 桌面控制 / 学习题库 / Langfuse）。
 *
 * 契约来自各工具的调用点：
 *   file/exists   → { exists, isDirectory }
 *   file/read     → { content } | { error }
 *   file/write    → { bytes } | { error }
 *   glob/search   → { files: string[] }
 *   grep/search   → { output: string }
 *   bash/exec     → { stdout, stderr, exitCode }
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { config } from "../config.js";

export type LocalHost = (method: string, params?: unknown) => Promise<unknown>;

/** 遍历时要跳过的目录：体积大且几乎不可能是有意搜索的目标 */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "dist-electron",
  "build",
  "release",
  ".next",
  ".nuxt",
  ".cache",
  "coverage",
  ".venv",
  "__pycache__",
]);

const MAX_GLOB_RESULTS = 2000;
const MAX_GLOB_DEPTH = 15;
const MAX_GREP_MATCHES = 200;
const MAX_GREP_FILE_BYTES = 512 * 1024;
const MAX_OUTPUT_CHARS = 200_000;

/** 把 `{a,b}` 展开成多个模式；不支持嵌套以外的花哨语法 */
function expandBraces(pattern: string): string[] {
  const m = pattern.match(/\{([^{}]+)\}/);
  if (!m) return [pattern];
  const [full, body] = m;
  return body
    .split(",")
    .flatMap((part) => expandBraces(pattern.replace(full, part.trim())));
}

/** glob → 正则。支持 ** / * / ?，其余字符一律转义 */
function globToRegExp(glob: string): RegExp {
  const g = glob.replace(/\\/g, "/");
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === "*") {
      if (g[i + 1] === "*") {
        i++;
        if (g[i + 1] === "/") {
          i++;
          re += "(?:.*/)?"; // **/ 匹配零层或多层目录
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if ("+^${}()|[]\\.".includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  return new RegExp(`^${re}$`);
}

/** 递归列出文件（绝对路径），带深度与数量上限 */
function walkFiles(root: string, onFile: (absPath: string, relPath: string) => void): void {
  const visit = (dir: string, depth: number): void => {
    if (depth > MAX_GLOB_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        visit(abs, depth + 1);
      } else if (entry.isFile()) {
        onFile(abs, path.relative(root, abs).replace(/\\/g, "/"));
      }
    }
  };
  visit(root, 0);
}

function globSearch(pattern: string, dir: string): string[] {
  const root = path.resolve(dir || config.tools.workspaceRoot);
  const raw = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  const matchers = expandBraces(raw).map(globToRegExp);
  // 模式里不含目录分隔符时按"任意层级下的文件名"匹配，符合大多数人的直觉
  const matchBasenameOnly = !raw.includes("/");

  const hits: string[] = [];
  walkFiles(root, (abs, rel) => {
    if (hits.length >= MAX_GLOB_RESULTS) return;
    const target = matchBasenameOnly ? path.basename(abs) : rel;
    if (matchers.some((re) => re.test(target))) hits.push(abs);
  });
  return hits.sort();
}

let _rgChecked = false;
let _rgAvailable = false;

/** ripgrep 可用就用它：比 Node 逐行正则快一个量级 */
function hasRipgrep(): boolean {
  if (_rgChecked) return _rgAvailable;
  _rgChecked = true;
  try {
    execFileSync("rg", ["--version"], { stdio: "ignore" });
    _rgAvailable = true;
  } catch {
    _rgAvailable = false;
  }
  return _rgAvailable;
}

function capOutput(text: string): string {
  return text.length <= MAX_OUTPUT_CHARS
    ? text
    : text.slice(0, MAX_OUTPUT_CHARS) + `\n…（输出已截断，原长 ${text.length} 字符）`;
}

function grepWithRipgrep(
  pattern: string,
  searchPath: string,
  include: string | undefined,
  multiline: boolean | undefined,
): string {
  const args = [
    "--line-number",
    "--no-heading",
    "--color",
    "never",
    "--max-count",
    String(MAX_GREP_MATCHES),
  ];
  // 与 Node 回退实现保持一致的跳过规则：rg 默认不排除 node_modules，
  // 不显式排除的话同一个仓库有无 ripgrep 会得到两种结果。
  // 用 `**/` 前缀：搜索路径是绝对路径时，相对模式匹配不到前缀部分。
  for (const dir of SKIP_DIRS) args.push("-g", `!**/${dir}/**`);
  if (multiline) args.push("-U");
  if (include) args.push("-g", include);
  args.push("-e", pattern, searchPath);

  try {
    return execFileSync("rg", args, {
      encoding: "utf-8",
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (e) {
    // rg 在"没有匹配"时退出码是 1，stdout 为空；真正出错才抛
    const err = e as { status?: number; stdout?: string; stderr?: string };
    if (err.status === 1) return "";
    throw new Error(err.stderr?.trim() || "ripgrep 执行失败");
  }
}

function grepWithNode(
  pattern: string,
  searchPath: string,
  include: string | undefined,
): string {
  const root = fs.existsSync(searchPath) && fs.statSync(searchPath).isDirectory()
    ? searchPath
    : path.dirname(searchPath);
  const re = new RegExp(pattern);
  const includeRes = include ? expandBraces(include).map(globToRegExp) : [];
  const lines: string[] = [];

  walkFiles(root, (abs, rel) => {
    if (lines.length >= MAX_GREP_MATCHES) return;
    if (includeRes.length > 0 && !includeRes.some((r) => r.test(path.basename(abs)))) return;
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      return;
    }
    if (st.size > MAX_GREP_FILE_BYTES) return;

    let content: string;
    try {
      content = fs.readFileSync(abs, "utf-8");
    } catch {
      return; // 二进制 / 无权限
    }
    if (content.includes("\u0000")) return;

    content.split(/\r?\n/).forEach((line, idx) => {
      if (lines.length >= MAX_GREP_MATCHES) return;
      if (re.test(line)) lines.push(`${abs}:${idx + 1}:${line}`);
    });
  });

  return lines.join("\n");
}

/** 执行 shell 命令；超时则杀掉进程并返回 124（与 coreutils timeout 一致） */
function bashExec(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const finish = (exitCode: number): void => {
      if (settled) return;
      settled = true;
      resolve({
        stdout: capOutput(stdout),
        stderr: capOutput(stderr),
        exitCode,
      });
    };

    let child;
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        env: process.env,
      });
    } catch (e) {
      resolve({ stdout: "", stderr: e instanceof Error ? e.message : String(e), exitCode: 1 });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
    }, Math.max(1000, timeoutMs));

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      // 输出失控时直接掐断，避免把内存和终端一起撑爆
      if (stdout.length > MAX_OUTPUT_CHARS * 2) {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      stderr += (stderr ? "\n" : "") + err.message;
      finish(1);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) stderr += (stderr ? "\n" : "") + `[超时 ${Math.round(timeoutMs / 1000)}s，已终止]`;
      finish(timedOut ? 124 : code ?? 0);
    });
  });
}

export function createLocalHost(): LocalHost {
  return async (method, params) => {
    const p = (params ?? {}) as Record<string, unknown>;

    switch (method) {
      case "file/exists": {
        const target = String(p.path ?? "");
        try {
          const st = fs.statSync(target);
          return { exists: true, isDirectory: st.isDirectory() };
        } catch {
          return { exists: false };
        }
      }

      case "file/read": {
        const target = String(p.path ?? "");
        try {
          return { content: fs.readFileSync(target, "utf-8") };
        } catch (e) {
          return { error: e instanceof Error ? e.message : String(e) };
        }
      }

      case "file/write": {
        const target = String(p.path ?? "");
        const content = String(p.content ?? "");
        try {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, content, "utf-8");
          return { bytes: Buffer.byteLength(content, "utf-8") };
        } catch (e) {
          return { error: e instanceof Error ? e.message : String(e) };
        }
      }

      case "glob/search": {
        return {
          files: globSearch(
            String(p.pattern ?? "*"),
            String(p.dir ?? config.tools.workspaceRoot),
          ),
        };
      }

      case "grep/search": {
        const pattern = String(p.pattern ?? "");
        const searchPath = String(p.searchPath ?? config.tools.workspaceRoot);
        const include = p.include ? String(p.include) : undefined;
        const multiline = p.multiline === true;
        try {
          const output = hasRipgrep()
            ? grepWithRipgrep(pattern, searchPath, include, multiline)
            : grepWithNode(pattern, searchPath, include);
          return { output: output.trim() || "(no matches)" };
        } catch (e) {
          // grep.ts 只读 output，不读 error：把失败原因写进 output，模型才看得到
          return { output: `grep 失败: ${e instanceof Error ? e.message : String(e)}` };
        }
      }

      case "bash/exec": {
        return bashExec(
          String(p.command ?? ""),
          String(p.cwd ?? config.tools.workspaceRoot),
          Number(p.timeout) || config.tools.bashTimeoutMs,
        );
      }

      default:
        // 明确报出来，而不是返回 undefined 让上层拿到一个莫名其妙的 TypeError
        throw new Error(
          `CLI 宿主未实现的方法: ${method}。桌面端专属能力（浏览器 / 桌面控制 / 学习题库 / Langfuse）在命令行版本不可用。`,
        );
    }
  };
}
