/**
 * 为指定架构准备 macOS 原生模块（必须在 electron-builder 之前跑）。
 *
 * 需要处理的只有两个包，其余都自带 macOS 预编译产物：
 *   - better-sqlite3：非 N-API，必须匹配 Electron ABI → 用 prebuild-install 拉 electron 产物
 *   - tree-sitter   ：上游未发布 prebuilds，必须本地编译。注意它的 binding.gyp 写死
 *                     -std=c++17，而 Electron 32 的 V8 头文件要求 C++20，
 *                     所以这里通过 CXXFLAGS 覆盖成 c++20。
 *   其余：node-pty（自带 darwin-arm64/x64）、@nut-tree/libnut-darwin（universal）、
 *         onnxruntime-node（自带 darwin x64/arm64）、tree-sitter 各语法包（自带 prebuilds）
 *
 * 用法：node scripts/prepare-natives-mac.cjs [arm64|x64]
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const shellRoot = path.resolve(__dirname, "..");
const coreRoot = path.resolve(shellRoot, "..", "agent-core");
const targetArch = process.argv[2] || process.arch;

if (!["arm64", "x64"].includes(targetArch)) {
  console.error(`[natives] 不支持的架构：${targetArch}（只支持 arm64 / x64）`);
  process.exit(1);
}

function log(msg) {
  console.log(`[natives] ${msg}`);
}

function electronVersion() {
  const pkg = path.join(shellRoot, "node_modules", "electron", "package.json");
  if (!fs.existsSync(pkg)) throw new Error("找不到 electron，请先 npm install");
  return JSON.parse(fs.readFileSync(pkg, "utf-8")).version;
}

/** 用 lipo 读 Mach-O 文件包含的架构，用于构建后自检 */
function archsOf(file) {
  try {
    return execFileSync("/usr/bin/lipo", ["-archs", file], { encoding: "utf-8" }).trim();
  } catch {
    return "<无法读取>";
  }
}

/** 断言产物架构正确，避免"打包出来的 App 在目标机器上跑不起来"这种静默失败 */
function assertArch(file, arch, label) {
  if (!fs.existsSync(file)) {
    log(`⚠️  断言跳过（文件不存在）：${label || file}`);
    return false;
  }
  const archs = archsOf(file);
  // lipo 用的是 Mach-O 命名：npm 的 x64 在 lipo 里叫 x86_64
  const expected = arch === "x64" ? ["x64", "x86_64"] : [arch];
  const ok = expected.some((a) => archs.split(/\s+/).includes(a));
  log(`${ok ? "✅" : "❌"} ${path.relative(shellRoot, file)} → [${archs}] 期望 ${arch}`);
  if (!ok) throw new Error(`${file} 未包含架构 ${arch}（实际：[${archs}]）`);
  return true;
}

function buildBetterSqlite3(version) {
  const dir = path.join(shellRoot, "node_modules", "better-sqlite3");
  if (!fs.existsSync(dir)) {
    log("跳过 better-sqlite3（未安装）");
    return;
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf-8"));
  const abi = electronAbi();
  const file = `better-sqlite3-v${pkg.version}-electron-v${abi}-darwin-${targetArch}.tar.gz`;

  // GitHub release 在国内网络经常超时，优先用 npmmirror 镜像，失败再回落到 GitHub
  const hosts = [
    process.env.BETTER_SQLITE3_MIRROR || "https://registry.npmmirror.com/-/binary/better-sqlite3",
    "https://github.com/WiseLibs/better-sqlite3/releases/download",
  ];

  const tmpFile = path.join(os.tmpdir(), file);
  let downloaded = false;
  for (const host of hosts) {
    const url = `${host}/v${pkg.version}/${file}`;
    log(`better-sqlite3：尝试下载 ${url}`);
    try {
      execFileSync("curl", ["-fL", "--max-time", "300", "-o", tmpFile, url], { stdio: ["ignore", "ignore", "ignore"] });
      downloaded = true;
      log(`better-sqlite3：下载成功（${host}）`);
      break;
    } catch {
      log(`better-sqlite3：该源不可用，换下一个`);
    }
  }
  if (!downloaded) {
    throw new Error(
      "better-sqlite3 预编译产物下载失败。可手动下载后解压到 node_modules/better-sqlite3，或设置 BETTER_SQLITE3_MIRROR 指向可用镜像。",
    );
  }

  log("better-sqlite3：解压覆盖");
  execFileSync("tar", ["-xzf", tmpFile, "-C", dir], { stdio: "inherit" });
  fs.rmSync(tmpFile, { force: true });

  assertArch(path.join(dir, "build", "Release", "better_sqlite3.node"), targetArch, "better-sqlite3");
}

/** 让 Electron 自己报告 ABI（process.versions.modules），避免手工维护版本映射表 */
function electronAbi() {
  const bin = path.join(shellRoot, "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron");
  if (!fs.existsSync(bin)) throw new Error("找不到 Electron 主程序，请先 node node_modules/electron/install.js");
  const out = execFileSync(bin, ["-p", "process.versions.modules"], {
    encoding: "utf-8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  }).trim();
  log(`Electron ABI = ${out}`);
  return out;
}

function buildTreeSitter(version) {
  const dir = path.join(coreRoot, "node_modules", "tree-sitter");
  if (!fs.existsSync(dir)) {
    log("跳过 tree-sitter（未安装）");
    return;
  }
  const nodeGyp = path.join(
    path.dirname(process.execPath),
    "..",
    "lib",
    "node_modules",
    "npm",
    "node_modules",
    "node-gyp",
    "bin",
    "node-gyp.js",
  );
  const gyp = fs.existsSync(nodeGyp) ? nodeGyp : "node-gyp";
  log(`tree-sitter：以 C++20 针对 electron ${version} / ${targetArch} 编译`);
  execFileSync(
    process.execPath,
    [
      gyp,
      "rebuild",
      "--runtime=electron",
      `--target=${version}`,
      "--dist-url=https://electronjs.org/headers",
      `--arch=${targetArch}`,
    ],
    {
      cwd: dir,
      stdio: "inherit",
      env: { ...process.env, CXXFLAGS: "-std=c++20" },
    },
  );
  assertArch(path.join(dir, "build", "Release", "tree_sitter_runtime_binding.node"), targetArch, "tree-sitter");
}

function reportBundledPrebuilds() {
  const checks = [
    [path.join(coreRoot, "node_modules", "onnxruntime-node", "bin", "napi-v3", "darwin", targetArch, "onnxruntime_binding.node"), "onnxruntime-node"],
    [path.join(shellRoot, "node_modules", "node-pty", "prebuilds", `darwin-${targetArch}`, "pty.node"), "node-pty"],
    [path.join(coreRoot, "node_modules", "tree-sitter-javascript", "prebuilds", `darwin-${targetArch}`, "tree-sitter-javascript.node"), "tree-sitter-javascript"],
    [path.join(coreRoot, "node_modules", "tree-sitter-python", "prebuilds", `darwin-${targetArch}`, "tree-sitter-python.node"), "tree-sitter-python"],
    [path.join(coreRoot, "node_modules", "tree-sitter-typescript", "prebuilds", `darwin-${targetArch}`, "tree-sitter-typescript.node"), "tree-sitter-typescript"],
    [path.join(shellRoot, "node_modules", "@nut-tree", "libnut-darwin", "build", "Release", "libnut.node"), "libnut (universal)"],
  ];
  log("—— 自带预编译产物自检 ——");
  for (const [file, label] of checks) assertArch(file, targetArch, label);
}

const version = electronVersion();
log(`目标：electron ${version} / darwin-${targetArch}`);
buildBetterSqlite3(version);
buildTreeSitter(version);
reportBundledPrebuilds();
log("全部原生模块就绪");
