/**
 * `process` shim —— 必须在渲染入口的**第一行**导入。
 *
 * 为什么需要：移植过来的 Langfuse 前端有若干文件在**模块作用域**读 process.env
 * （`NEXT_PUBLIC_BASE_PATH`、`NEXT_PUBLIC_LANGFUSE_CLOUD_REGION`、
 * `NEXT_PUBLIC_LANGFUSE_BLOB_EXPORT_CUTOFF` 等）。浏览器里没有 `process`，
 * 一读就 `ReferenceError: process is not defined`，而模块作用域的异常会让
 * **整张模块图加载失败**，表现是白屏且控制台只有一行难以定位的报错。
 *
 * 为什么打包模式曾经"看起来没事"：rollup 会把没人用到的文件摇掉，所以那些文件
 * 在生产包里根本没被执行。开发模式不摇树 —— barrel（@langfuse/shared 的 index）
 * 能到达的每个文件都会被执行，问题就暴露了。换句话说这不是"开发模式的问题"，
 * 而是"生产模式恰好掩盖了它"。所以修复放在入口，两种模式同时受益。
 *
 * 为什么不用 vite 的 define 替换：define 的值必须是合法 JSON 或标识符。
 * 写 `({})` 会被 esbuild 拒绝；写 `{}` 会让 `process.env.X` 变成 `{}.X`
 * （表达式位置上的块语句）直接语法错误。注入 shim 是唯一同时覆盖
 * `process.env` 与 `process.platform` 这类访问的做法。
 *
 * 语义取舍：读到的所有值都是 undefined。vendored 代码里的 `?? 默认值` 与
 * `=== "DEV"` / `=== "development"` 之类判断因此一律走默认分支 —— 这正是我们想要的
 * （本地部署没有云端区域、没有 basePath、没有导出截止日的环境变量覆盖）。
 */

type ProcessLike = {
  env?: Record<string, string | undefined>;
  platform?: string;
  version?: string;
  versions?: Record<string, string>;
  argv?: string[];
  browser?: boolean;
  nextTick?: (cb: (...args: unknown[]) => void) => void;
  cwd?: () => string;
  [key: string]: unknown;
};

const globalRef = globalThis as unknown as { process?: ProcessLike };

if (!globalRef.process) {
  globalRef.process = {};
}

const proc = globalRef.process;

// Electron 渲染进程在某些配置下会暴露一个受限的 process，但可能没有 env；
// 所以这里逐项补齐而不是整体覆盖，避免把已有的可用字段冲掉。
if (!proc.env) {
  proc.env = {};
}
if (proc.platform === undefined) {
  // 取值用 "browser"：vendored 代码里若有 `process.platform === "win32"` 之类的判断，
  // 让它走"非本机平台"的分支而不是意外命中。
  proc.platform = "browser";
}
if (proc.version === undefined) {
  proc.version = "";
}
if (proc.versions === undefined) {
  proc.versions = {};
}
if (proc.argv === undefined) {
  proc.argv = [];
}
if (proc.browser === undefined) {
  proc.browser = true;
}
if (proc.cwd === undefined) {
  proc.cwd = () => "/";
}
if (proc.nextTick === undefined) {
  proc.nextTick = (cb: (...args: unknown[]) => void, ...args: unknown[]) => {
    queueMicrotask(() => cb(...args));
  };
}

export {};
