/**
 * 依赖链路追踪：某个 npm 包是经由哪条 import 链被引进渲染进程的？
 *
 * 用途：裁剪移植过来的代码时，"这个服务端依赖怎么进来的"是最难查的一环。
 * 尤其是上游的 barrel 文件（features/xxx/index.ts）常常把页面组件与服务端模块
 * 一起 re-export，导致一个无关的 import 就把 clickhouse / redis 拖进前端包。
 *
 * 做法：从入口做 BFS，记录每个文件的父节点，命中目标包时回溯打印整条链。
 *
 * 用法：node _vendor-why.cjs bullmq
 *       node _vendor-why.cjs @clickhouse/client
 */

const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

const ROOT = path.resolve(__dirname);
const SRC = path.join(ROOT, "src");
const VENDOR = path.join(SRC, "langfuse", "vendor");
const WEB_SRC = path.join(VENDOR, "web", "src");
const SHARED = path.join(VENDOR, "packages", "shared");
const require_ = createRequire(path.join(ROOT, "package.json"));

const target = process.argv[2];
if (!target) {
  console.error("用法: node _vendor-why.cjs <包名或模块说明符>");
  process.exit(1);
}

const EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".json"];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

function resolveInternal(spec, importer) {
  let base = null;
  if (spec.startsWith("@/src/")) base = path.join(WEB_SRC, spec.slice("@/src/".length));
  else if (spec === "@langfuse/shared") {
    const idx = path.join(SHARED, "src/index.ts");
    return fs.existsSync(idx) ? idx : null;
  } else if (spec.startsWith("@langfuse/shared/")) {
    base = path.join(SHARED, spec.slice("@langfuse/shared/".length));
  } else if (spec.startsWith(".")) {
    base = path.resolve(path.dirname(importer), spec);
  } else return null;

  if (fs.existsSync(base)) {
    const st = fs.statSync(base);
    if (st.isFile()) return base;
    if (st.isDirectory()) {
      for (const ext of EXTS) {
        const idx = path.join(base, "index" + ext);
        if (fs.existsSync(idx)) return idx;
      }
    }
  }
  for (const ext of EXTS) if (fs.existsSync(base + ext)) return base + ext;
  return null;
}

function isInternal(spec) {
  return (
    spec.startsWith("@/src/") ||
    spec === "@langfuse/shared" ||
    spec.startsWith("@langfuse/shared/") ||
    spec.startsWith(".")
  );
}

function importsOf(file) {
  const text = fs.readFileSync(file, "utf8");
  const specs = new Set();
  for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) specs.add(m[1]);
  for (const m of text.matchAll(/require\s*\(\s*["']([^"']+)["']\s*\)/g)) specs.add(m[1]);
  return [...specs];
}

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, "/");

const entries = walk(SRC).filter((f) => !f.startsWith(VENDOR));
const parent = new Map(); // file -> { from: file|null, spec: string }
for (const f of entries) parent.set(f, { from: null, spec: "(入口)" });

const queue = [...entries];
const hits = [];

while (queue.length) {
  const file = queue.shift();
  for (const spec of importsOf(file)) {
    const pkgOf = (s) => (s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0]);
    if (spec === target || pkgOf(spec) === target || spec.startsWith(target + "/")) {
      hits.push({ file, spec });
    }
    if (!isInternal(spec)) continue;
    const t = resolveInternal(spec, file);
    if (!t || parent.has(t)) continue;
    parent.set(t, { from: file, spec });
    queue.push(t);
  }
}

if (hits.length === 0) {
  console.log(`可达集里没有引用 "${target}"`);
  process.exit(0);
}

console.log(`"${target}" 在可达集里有 ${hits.length} 处引用，前 5 条链路：\n`);
for (const hit of hits.slice(0, 5)) {
  const chain = [];
  let cur = hit.file;
  while (cur) {
    chain.unshift(cur);
    cur = parent.get(cur)?.from ?? null;
  }
  console.log(`■ ${rel(hit.file)}`);
  console.log(`    import "${hit.spec}"`);
  console.log(`  链路（入口 → …）：`);
  for (const [i, node] of chain.entries()) {
    console.log(`    ${"  ".repeat(Math.min(i, 8))}${rel(node)}`);
  }
  console.log("");
}
