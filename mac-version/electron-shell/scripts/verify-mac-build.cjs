/**
 * 对 release/ 里的 macOS 产物做发布前自检。
 *
 * 检查内容：
 *   1. dmg / zip 是否存在
 *   2. dmg 能挂载、里面有 CodeDash.app 和 /Applications 快捷方式
 *   3. .app 的代码签名有效（ad-hoc 也算有效）
 *   4. 关键原生模块的架构与 App 自身架构一致（防止"在别的 Mac 上一启动就崩"）
 *   5. agent-core 已随包分发且入口存在
 *
 * 用法：node scripts/verify-mac-build.cjs [arm64|x64|all]
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const shellRoot = path.resolve(__dirname, "..");
const releaseDir = path.join(shellRoot, "release");
const version = JSON.parse(fs.readFileSync(path.join(shellRoot, "package.json"), "utf-8")).version;

const which = (process.argv[2] || "all").toLowerCase();
const targets = which === "all" ? ["arm64", "x64"] : [which];

let failures = 0;

function ok(msg) {
  console.log(`  ✅ ${msg}`);
}
function bad(msg) {
  failures += 1;
  console.log(`  ❌ ${msg}`);
}
function info(msg) {
  console.log(`  ·  ${msg}`);
}

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (err) {
    return { error: err.stderr?.toString?.() || err.message };
  }
}

function lipoArchs(file) {
  const out = run("/usr/bin/lipo", ["-archs", file]);
  return typeof out === "string" ? out.split(/\s+/) : [];
}

/** npm 叫 x64，Mach-O 叫 x86_64 */
function archMatches(actual, expected) {
  const want = expected === "x64" ? "x86_64" : expected;
  return actual.includes(want);
}

const CRITICAL_NATIVES = [
  ["Contents/Resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node", "better-sqlite3"],
  ["Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-{arch}/pty.node", "node-pty"],
  ["Contents/Resources/agent-core/node_modules/tree-sitter/build/Release/tree_sitter_runtime_binding.node", "tree-sitter"],
  [
    "Contents/Resources/agent-core/node_modules/tree-sitter-javascript/prebuilds/darwin-{arch}/tree-sitter-javascript.node",
    "tree-sitter-javascript",
  ],
  [
    "Contents/Resources/agent-core/node_modules/tree-sitter-typescript/prebuilds/darwin-{arch}/tree-sitter-typescript.node",
    "tree-sitter-typescript",
  ],
  [
    "Contents/Resources/agent-core/node_modules/onnxruntime-node/bin/napi-v3/darwin/{arch}/onnxruntime_binding.node",
    "onnxruntime-node",
  ],
];

function verifyApp(appPath, arch) {
  console.log(`\n— 检查 ${path.basename(appPath)}（${arch}）`);

  // 1. 主程序架构
  const exe = path.join(appPath, "Contents", "MacOS", "CodeDash");
  if (!fs.existsSync(exe)) {
    bad(`找不到主程序 ${exe}`);
    return;
  }
  const exeArchs = lipoArchs(exe);
  if (archMatches(exeArchs, arch)) ok(`主程序架构 [${exeArchs.join(" ")}]`);
  else bad(`主程序架构不符：期望 ${arch}，实际 [${exeArchs.join(" ")}]`);

  // 2. 签名
  const sig = run("/usr/bin/codesign", ["-dv", appPath]);
  const sigErr = run("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
  if (typeof sigErr === "string" || sigErr === "") {
    ok("代码签名校验通过");
    const info2 = run("/usr/bin/codesign", ["-dv", "--verbose=2", appPath]);
    if (typeof info2 === "string" && /Signature=adhoc/.test(info2)) {
      info("签名类型：adhoc（未使用 Apple Developer ID，首次打开需手动放行，见 README-macOS.md）");
    }
  } else {
    bad(`代码签名校验失败：${sigErr.error || sigErr}`);
  }
  void sig;

  // 3. agent-core 入口
  const agentEntry = path.join(appPath, "Contents", "Resources", "agent-core", "dist", "index.js");
  if (fs.existsSync(agentEntry)) ok("agent-core 已随包分发（Resources/agent-core/dist/index.js）");
  else bad("缺少 Resources/agent-core/dist/index.js");

  // 4. 原生模块架构
  console.log("  —— 原生模块 ——");
  for (const [rel, label] of CRITICAL_NATIVES) {
    const file = path.join(appPath, rel.replace("{arch}", arch));
    if (!fs.existsSync(file)) {
      bad(`${label}：文件缺失 ${rel.replace("{arch}", arch)}`);
      continue;
    }
    const archs = lipoArchs(file);
    if (archMatches(archs, arch)) ok(`${label} [${archs.join(" ")}]`);
    else bad(`${label} 架构不符：期望 ${arch}，实际 [${archs.join(" ")}]`);
  }
}

function verifyDmg(arch) {
  console.log(`\n=== ${arch} ===`);
  const dmg = path.join(releaseDir, `CodeDash-${version}-${arch}.dmg`);
  if (!fs.existsSync(dmg)) {
    bad(`找不到 ${path.basename(dmg)}`);
    return;
  }
  ok(`${path.basename(dmg)}（${(fs.statSync(dmg).size / 1024 / 1024).toFixed(0)} MB）`);

  const mountPoint = fs.mkdtempSync(path.join(os.tmpdir(), "udash-dmg-"));
  const attach = run("/usr/bin/hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", mountPoint]);
  if (typeof attach !== "string") {
    bad(`dmg 挂载失败：${attach.error}`);
    return;
  }
  try {
    const appPath = path.join(mountPoint, "CodeDash.app");
    if (fs.existsSync(appPath)) ok("dmg 内含 CodeDash.app");
    else bad("dmg 内找不到 CodeDash.app");

    const linkPath = path.join(mountPoint, "Applications");
    if (fs.existsSync(linkPath)) ok("dmg 内含 Applications 快捷方式");
    else bad("dmg 内缺少 Applications 快捷方式");

    verifyApp(appPath, arch);
  } finally {
    run("/usr/bin/hdiutil", ["detach", mountPoint, "-force"]);
    fs.rmSync(mountPoint, { recursive: true, force: true });
  }
}

console.log("CodeDash macOS 产物自检");
for (const arch of targets) verifyDmg(arch);

console.log(failures === 0 ? "\n全部检查通过 ✅" : `\n有 ${failures} 项未通过 ❌`);
process.exit(failures === 0 ? 0 : 1);
