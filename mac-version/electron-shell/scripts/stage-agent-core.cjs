/**
 * 把 agent-core 打包成可随 Electron 分发的运行时目录（build/agent-core）。
 *
 * 产物结构：
 *   build/agent-core/
 *     package.json        ← 保留 "type": "module"，Node 才知道按 ESM 解析 dist/*.js
 *     dist/               ← tsc 编译产物
 *     node_modules/       ← 仅生产依赖（由 `npm ls --omit=dev` 精确枚举，避免把
 *                           typescript / @types / tsx 这些开发依赖塞进安装包）
 *
 * 注意 tree-sitter 的编译产物位于 node_modules/tree-sitter/build/Release/*.node，
 * 是按 Electron ABI 编译的，必须一并复制，否则打包后解析器加载失败。
 *
 * 用法：node scripts/stage-agent-core.cjs
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const shellRoot = path.resolve(__dirname, "..");
const coreRoot = path.resolve(shellRoot, "..", "agent-core");
const outRoot = path.join(shellRoot, "build", "agent-core");

/** 这些包只在浏览器环境用得到，Node 运行时不会加载，删掉可显著减小安装包 */
const DROP = new Set(["onnxruntime-web"]);

function log(msg) {
  console.log(`[stage-agent-core] ${msg}`);
}

function copyDirContents(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue; // 由 npm ls 单独枚举
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      fs.cpSync(src, dest, { recursive: true, dereference: true });
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dest);
    }
  }
}

function main() {
  if (!fs.existsSync(path.join(coreRoot, "dist", "index.js"))) {
    throw new Error(`找不到 ${coreRoot}/dist/index.js，请先在 agent-core 执行 npx tsc`);
  }

  log("清空旧的 staging 目录");
  fs.rmSync(outRoot, { recursive: true, force: true });
  fs.mkdirSync(outRoot, { recursive: true });

  log("复制 package.json");
  fs.copyFileSync(path.join(coreRoot, "package.json"), path.join(outRoot, "package.json"));

  log("复制 dist/");
  fs.cpSync(path.join(coreRoot, "dist"), path.join(outRoot, "dist"), { recursive: true });

  log("枚举生产依赖（npm ls --omit=dev）");
  let stdout;
  try {
    stdout = execFileSync(
      process.platform === "win32" ? "npm.cmd" : "npm",
      ["ls", "--omit=dev", "--all", "--parseable"],
      { cwd: coreRoot, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch (err) {
    // npm ls 在有 peer 冲突时返回非 0，但 stdout 仍然可用
    stdout = err.stdout || "";
    if (!stdout) throw err;
  }

  const pkgDirs = stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((p) => p.startsWith(coreRoot + path.sep) && p !== coreRoot);

  const prodModules = pkgDirs.filter((p) => /[\\/]node_modules[\\/]/.test(p));
  const skipped = prodModules.filter((p) => DROP.has(path.basename(p)));
  const kept = prodModules.filter((p) => !DROP.has(path.basename(p)));

  log(`需要复制 ${kept.length} 个生产依赖包（跳过 ${skipped.length} 个：${[...DROP].join(", ")}）`);

  // 自顶向下复制：先建父目录，保证嵌套 node_modules 的父路径存在
  kept.sort((a, b) => a.length - b.length);
  for (const dir of kept) {
    const rel = path.relative(coreRoot, dir);
    const dest = path.join(outRoot, rel);
    copyDirContents(dir, dest);
  }

  // 顶层 node_modules 里的 .bin 软链不需要；统计体积
  pruneForeignPlatforms(outRoot);

  const sizeMb = dirSizeMb(outRoot);
  log(`完成：${outRoot}（约 ${sizeMb} MB）`);
}

/**
 * 删除与 macOS 无关的平台产物，显著减小安装包：
 *   - onnxruntime-node 里的 linux / win32 动态库
 *   - 各包 prebuilds 下的 win32-* / linux-* 预编译产物（保留 darwin-arm64 / darwin-x64）
 *   - tree-sitter 语法包的 .wasm（运行时走原生绑定，用不到 wasm 版本）
 */
function pruneForeignPlatforms(root) {
  let removedBytes = 0;

  const removeDir = (dir) => {
    if (!fs.existsSync(dir)) return;
    const before = dirSizeMb(dir);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      removedBytes += before * 1024 * 1024;
    } catch (err) {
      log(`删除失败（已忽略）${dir}: ${err.message}`);
    }
  };

  const removeFile = (file) => {
    if (!fs.existsSync(file)) return;
    try {
      removedBytes += fs.statSync(file).size;
      fs.rmSync(file, { force: true });
    } catch (err) {
      log(`删除失败（已忽略）${file}: ${err.message}`);
    }
  };

  const nm = path.join(root, "node_modules");

  // onnxruntime-node：只保留 darwin
  const ortBin = path.join(nm, "onnxruntime-node", "bin", "napi-v3");
  removeDir(path.join(ortBin, "linux"));
  removeDir(path.join(ortBin, "win32"));

  // 遍历所有 prebuilds 目录，删掉非 darwin 的平台子目录
  const stack = [nm];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(cur, entry.name);
      if (entry.name === "prebuilds") {
        for (const plat of fs.readdirSync(full, { withFileTypes: true })) {
          if (plat.isDirectory() && /^(win32|linux|freebsd|android)/.test(plat.name)) {
            removeDir(path.join(full, plat.name));
          }
        }
        continue;
      }
      stack.push(full);
    }
  }

  // tree-sitter 语法包的 wasm 副本（原生绑定已满足需求）
  const tsPackages = ["tree-sitter-javascript", "tree-sitter-python", "tree-sitter-typescript"];
  for (const pkg of tsPackages) {
    const dir = path.join(nm, pkg);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith(".wasm")) removeFile(path.join(dir, f));
    }
  }

  log(`清理非 macOS 平台产物，节省约 ${Math.round(removedBytes / 1024 / 1024)} MB`);
}

function dirSizeMb(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          /* ignore */
        }
      }
    }
  }
  return Math.round(total / 1024 / 1024);
}

main();
