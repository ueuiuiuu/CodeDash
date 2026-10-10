/**
 * afterPack 钩子：对 macOS 产物做 ad-hoc 签名（codesign --sign -）。
 *
 * 背景：
 *   - 本机没有 Apple Developer ID 证书，electron-builder 会跳过签名；
 *   - 但 Apple Silicon 上 "完全未签名" 的 App 根本不能启动（内核要求至少 ad-hoc 签名），
 *     且未签名的 .node 原生模块在 Library Validation 下也无法加载；
 *   - 所以这里在打包完成后、生成 dmg 之前，把整个 bundle 由内向外重新签一遍。
 *
 * 为什么不用 `codesign --deep`：Apple 已废弃 --deep，且它不会覆盖
 * app.asar.unpacked 里的原生模块。这里手工按路径深度倒序签名，
 * 保证先签内层文件/子 bundle，再签外层 bundle，顺序不会互相失效。
 *
 * 换成正式证书后：把 package.json 里 mac.identity 改成证书名，
 * 并把 mac.hardenedRuntime 打开，即可由 electron-builder 自行签名 + notarize；
 * 本脚本会自动跳过（见下方 hasRealIdentity 判断）。
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MACHO_MAGICS = new Set([
  0xfeedface, // 32-bit
  0xfeedfacf, // 64-bit
  0xcafebabe, // fat (big endian)
  0xbebafeca, // fat (little endian)
  0xcffaedfe, // 64-bit little endian
  0xcefaedfe, // 32-bit little endian
]);

/** 读文件头判断是不是 Mach-O 可执行文件 / 动态库 */
function isMachO(file) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(4);
    if (fs.readSync(fd, buf, 0, 4, 0) !== 4) return false;
    return MACHO_MAGICS.has(buf.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/** 递归收集目录下所有文件（不跟随符号链接） */
function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      out.push(full); // 目录也收集，用于识别 .app/.framework bundle
      walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function codesign(target, entitlementsPath) {
  const args = [
    "--force",
    "--sign",
    "-",
    "--timestamp=none",
    "--preserve-metadata=identifier,requirements,flags,runtime",
  ];
  if (entitlementsPath && fs.existsSync(entitlementsPath)) {
    args.push("--entitlements", entitlementsPath);
  }
  args.push(target);
  execFileSync("/usr/bin/codesign", args, { stdio: ["ignore", "pipe", "pipe"] });
}

exports.default = async function afterPackMac(context) {
  if (context.electronPlatformName !== "darwin") return;

  const macOptions = context.packager.platformSpecificBuildOptions || {};
  const identity = macOptions.identity;
  if (identity && identity !== "-") {
    console.log(`[adhoc-sign] mac.identity = ${identity}，交给 electron-builder 正式签名，跳过 ad-hoc`);
    return;
  }

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  if (!fs.existsSync(appPath)) {
    console.warn(`[adhoc-sign] 找不到 ${appPath}，跳过`);
    return;
  }

  const entitlementsPath = path.join(__dirname, "..", "build", "entitlements.mac.plist");
  const archLabel = context.arch != null ? ` (${context.arch})` : "";
  console.log(`[adhoc-sign] ad-hoc 签名${archLabel}：${appPath}`);

  const all = walk(appPath);

  // 按路径深度倒序：先签最深处的文件，再逐层向外，最后签根 bundle
  all.sort((a, b) => b.split(path.sep).length - a.split(path.sep).length);

  let signedFiles = 0;
  for (const target of all) {
    const stat = fs.lstatSync(target);
    const isBundle = stat.isDirectory() && /\.(app|framework|xpc)$/.test(target);
    if (!isBundle && !isMachO(target)) continue;
    // 根 bundle 留到最后单独签
    if (target === appPath) continue;
    try {
      codesign(target, entitlementsPath);
      signedFiles += 1;
    } catch (err) {
      console.warn(`[adhoc-sign] 签名失败（已忽略）：${target}\n  ${err.stderr?.toString?.() || err.message}`);
    }
  }

  // 最后签根 App bundle（不带 entitlements 之外的多余参数）
  codesign(appPath, entitlementsPath);

  // 校验签名有效性
  try {
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    console.log(`[adhoc-sign] 完成，共签名 ${signedFiles} 个内层目标，bundle 校验通过`);
  } catch (err) {
    console.warn(`[adhoc-sign] bundle 校验有告警：\n${err.stderr?.toString?.() || err.message}`);
  }
};
