/**
 * 精确的"运行时未解析 import"清单（用 esbuild 算，而不是文本匹配）
 *
 * 为什么不能用文本匹配：上游大量写成
 *   import { SomeType } from "@/src/features/xxx"
 * 这种**没有被标记为 type-only、但只用在类型位置**的导入。TypeScript 编译时会把
 * 它们擦除，运行时不产生依赖 —— 但文本匹配看不出来，会把整条服务端链条（clickhouse /
 * redis / 邮件模板）都算成"缺失依赖"，导致清单虚高到 100+ 个包，实际根本不需要。
 *
 * esbuild 会正确做类型擦除，并把自己解析不了的说明符作为 error 报出来。
 * 这里复用与 vite.config.ts 一致的别名，跑一次 bundle（不写盘）即可拿到准确清单。
 *
 * 用法：node _vendor-unresolved.cjs
 */

const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.resolve(__dirname);
const VENDOR = path.join(ROOT, "src", "langfuse", "vendor");
const WEB_SRC = path.join(VENDOR, "web", "src");

const esbuild = require("esbuild");

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "vendor") continue; // 入口只取控制台自身的文件
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** 与 vite.config.ts 保持一致的别名解析，用 onResolve 实现（支持正则语义） */
const ALIASES = [
  { re: /^@\/src\//, to: (s) => path.join(WEB_SRC, s.slice("@/src/".length)) },
  { re: /^@langfuse\/shared$/, to: () => path.join(VENDOR, "packages/shared/src/index.ts") },
  { re: /^@langfuse\/shared\/query$/, to: () => path.join(VENDOR, "packages/shared/src/features/query/index.ts") },
  { re: /^@langfuse\/shared\//, to: (s) => path.join(VENDOR, "packages/shared", s.slice("@langfuse/shared/".length)) },
  { re: /^@prisma\/client$/, to: () => path.join(VENDOR, "prisma-client-stub/index.ts") },
  { re: /^next\/link$/, to: () => path.join(VENDOR, "next-stubs/link.tsx") },
  { re: /^next\/router$/, to: () => path.join(VENDOR, "next-stubs/router.ts") },
  { re: /^next\/navigation$/, to: () => path.join(VENDOR, "next-stubs/navigation.ts") },
  { re: /^next\/image$/, to: () => path.join(VENDOR, "next-stubs/image.tsx") },
  { re: /^next\/head$/, to: () => path.join(VENDOR, "next-stubs/head.tsx") },
  { re: /^next-auth\/react$/, to: () => path.join(VENDOR, "next-stubs/next-auth-react.ts") },
  { re: /^next-query-params$/, to: () => path.join(VENDOR, "next-stubs/next-query-params.tsx") },
  { re: /^@sentry\/nextjs$/, to: () => path.join(VENDOR, "next-stubs/sentry-nextjs.tsx") },
  { re: /^posthog-(js|node)$/, to: () => path.join(VENDOR, "next-stubs/posthog-js.ts") },
  { re: /^@\/src\/env\.mjs$/, to: () => path.join(VENDOR, "web/src/env.mjs.ts") },
  { re: /^@udash\/stub-runtime$/, to: () => path.join(VENDOR, "next-stubs/stub-runtime.ts") },
  { re: /^@\/src\/utils\/api$/, to: () => path.join(VENDOR, "next-stubs/trpc-api.ts") },
  { re: /^@langfuse\/shared\//, to: (s) => path.join(VENDOR, "packages/shared", s.slice(15)) },
];

/** 插件返回的路径不会自动补扩展名，这里自己补 */
const CANDIDATE_EXTS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css"];
function withExtension(base) {
  for (const ext of CANDIDATE_EXTS) {
    const p = base + ext;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  for (const ext of [".ts", ".tsx", ".js", ".jsx"]) {
    const p = path.join(base, "index" + ext);
    if (fs.existsSync(p)) return p;
  }
  return base;
}

/** 收集 esbuild 的未解析错误（build 会抛，需要从 e.errors 取） */
function collectErrors(e) {
  if (Array.isArray(e?.errors)) return e.errors;
  if (Array.isArray(e?.warnings)) return [];
  return [];
}

const entries = walk(path.join(ROOT, "src"));

async function main() {
let result;
try {
  result = await esbuild.build({
  entryPoints: entries,
  bundle: true,
  write: false,
  outdir: path.join(ROOT, "node_modules", ".cache", "vendor-check"),
  metafile: true,
  platform: "browser",
  format: "esm",
  logLevel: "silent",
  absWorkingDir: ROOT,
  loader: { ".css": "empty", ".png": "empty", ".svg": "empty", ".woff2": "empty", ".ttf": "empty" },
  resolveExtensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css"],
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "udash-aliases",
      setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          // 相对路径与 node: 交给默认解析
          if (args.path.startsWith(".") || args.path.startsWith("node:")) return undefined;
          for (const { re, to } of ALIASES) {
            if (re.test(args.path)) {
              return { path: withExtension(to(args.path)) };
            }
          }
          return undefined;
        });
      },
    },
  ],
  });
} catch (e) {
  // esbuild 在有未解析导入时会抛错；错误详情在 e.errors 里，仍要继续汇总
  result = { errors: collectErrors(e) };
}

const unresolved = new Map();
for (const err of result.errors) {
  const m = /Could not resolve "([^"]+)"/.exec(err.text);
  if (!m) continue;
  const spec = m[1];
  const file = err.location?.file ? path.relative(ROOT, err.location.file).replace(/\\/g, "/") : "(未知)";
  if (!unresolved.has(spec)) unresolved.set(spec, new Set());
  unresolved.get(spec).add(file);
}

if (unresolved.size === 0) {
  console.log("没有未解析的导入 —— 模块图完整。");
  process.exit(0);
}

console.log(`esbuild 报出 ${unresolved.size} 个未解析说明符（类型导入已正确擦除）：\n`);
const rows = [...unresolved.entries()].sort((a, b) => b[1].size - a[1].size);
for (const [spec, files] of rows) {
  console.log(`  ${spec}   (${files.size})`);
  for (const f of [...files].slice(0, 2)) console.log(`      ${f}`);
}

const pkgs = new Set();
for (const spec of unresolved.keys()) {
  if (spec.startsWith("@/") || spec.startsWith(".")) continue;
  pkgs.add(spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);
}
const missingDirs = [...unresolved.keys()].filter((s) => s.startsWith("@/"));
if (missingDirs.length) {
  console.log(`\n需要补复制或写桩的内部路径：${missingDirs.length} 个`);
}
if (pkgs.size) {
  console.log(`\n需要安装的 npm 包（${pkgs.size} 个）：`);
  console.log("npm i -D " + [...pkgs].join(" "));
}
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
