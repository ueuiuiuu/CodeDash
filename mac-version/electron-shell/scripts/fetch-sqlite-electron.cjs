/**
 * 为 better-sqlite3 拉取匹配当前 Electron 版本的预编译二进制。
 *
 * 背景：better-sqlite3 走 node-gyp / prebuild-install 分发预编译产物，默认拉取的是
 * Node.js ABI 版本，直接放进 Electron 主进程会因 ABI 不匹配崩溃（0xC0000005）。
 * 官方同时发布了 Electron ABI 的产物（形如 better-sqlite3-vX-electron-v128-win32-x64），
 * 所以这里按 node_modules/electron 的实际版本重新拉一次即可，无需本地编译工具链。
 *
 * 用法：node scripts/fetch-sqlite-electron.cjs [--soft]
 *   --soft 表示失败时只告警不中断（postinstall 场景用，避免离线环境装不上依赖）。
 * 需要时（重新 npm install 之后、打包之前）执行一次。幂等。
 */

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** 由 postinstall 调用时使用：失败不阻断安装流程 */
const SOFT = process.argv.includes("--soft");

const root = path.resolve(__dirname, "..");
const moduleDir = path.join(root, "node_modules", "better-sqlite3");
const electronPkgPath = path.join(root, "node_modules", "electron", "package.json");

function fail(message) {
  if (SOFT) {
    console.warn(`[fetch-sqlite-electron] 跳过：${message}`);
    console.warn("[fetch-sqlite-electron] 运行期若报 ABI 错误，请手动执行 npm run prepare:sqlite");
    process.exit(0);
  }
  console.error(`[fetch-sqlite-electron] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(moduleDir)) fail(`找不到 ${moduleDir}，请先执行 npm install`);
if (!fs.existsSync(electronPkgPath)) fail(`找不到 ${electronPkgPath}，请先执行 npm install`);

const electronVersion = JSON.parse(fs.readFileSync(electronPkgPath, "utf-8")).version;
const major = electronVersion.split(".")[0];

// prebuild-install 的 CLI 入口（Windows 上是 .cmd，POSIX 上是无扩展名的 shell 包装）
const binName = process.platform === "win32" ? "prebuild-install.cmd" : "prebuild-install";
const prebuildInstallBin = path.join(moduleDir, "node_modules", ".bin", binName);
const fallbackBin = path.join(root, "node_modules", ".bin", binName);
const bin = fs.existsSync(prebuildInstallBin) ? prebuildInstallBin : fallbackBin;
if (!fs.existsSync(bin)) fail(`找不到 prebuild-install（${binName}），请先执行 npm install`);

console.log(`[fetch-sqlite-electron] 目标 Electron ${electronVersion}（ABI major ${major}）`);

const result = spawnSync(
  bin,
  ["-r", "electron", "-t", electronVersion, "--verbose"],
  { cwd: moduleDir, stdio: "inherit", shell: true },
);

if (result.status !== 0) {
  fail(
    `拉取 Electron 预编译产物失败（exit ${result.status}）。` +
      `请确认网络可访问 github.com，或改用本地编译：cd node_modules/better-sqlite3 && node-gyp rebuild --target=${electronVersion} --dist-url=https://electronjs.org/headers`,
  );
}

console.log("[fetch-sqlite-electron] 完成，better-sqlite3 已匹配 Electron ABI");
