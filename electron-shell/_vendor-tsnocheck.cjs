/**
 * 给 vendored 的第三方代码加 `// @ts-nocheck`。
 *
 * 为什么需要：移植过来的 Langfuse 前端有约 1200 个文件，是在**上游自己的 tsconfig**
 * （React 19 + 他们的一套 lib/strict 设置）下写的。放进 UDash 的 tsconfig 里会产生
 * 近 2000 条类型错误 —— 这些错误不影响打包（vite/esbuild 不做类型检查，构建是通过的），
 * 但会把 `npx tsc --noEmit` 的结果淹没，让**我们自己代码**的类型错误看不见。
 *
 * 处理方式：对 vendor 下**原样复制过来的文件**加 @ts-nocheck；我手写的桩与适配层
 * 保持被检查（它们是我们的代码，类型错误应该暴露出来）。
 *
 * 效果：tsc 仍然会解析这些文件（所以我的代码能从它们拿到类型），只是不再报告
 * 它们内部的错误。
 *
 * 用法：node _vendor-tsnocheck.cjs [--apply]
 */

const fs = require("node:fs");
const path = require("node:path");

const VENDOR = path.join(__dirname, "src", "langfuse", "vendor");
const APPLY = process.argv.includes("--apply");

/** 这些目录/文件是我手写的，保持类型检查 */
const MINE = [
  path.join(VENDOR, "next-stubs"),
  path.join(VENDOR, "prisma-client-stub"),
  path.join(VENDOR, "web", "src", "server"), // 类型桩（traces 路由的返回类型）
  path.join(VENDOR, "web", "src", "features", "posthog-analytics"),
  path.join(VENDOR, "web", "src", "features", "trace-graph-view"),
  path.join(VENDOR, "packages", "shared", "src", "udash-stubs"),
  path.join(VENDOR, "web", "src", "env.mjs.ts"),
];

const MARKER = "// @ts-nocheck";

function isMine(p) {
  return MINE.some((m) => p === m || p.startsWith(m + path.sep) || p.startsWith(m + "/"));
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

const files = walk(VENDOR).filter((f) => !isMine(f));
let changed = 0;
let already = 0;

for (const f of files) {
  const text = fs.readFileSync(f, "utf8");
  if (text.startsWith(MARKER)) {
    already++;
    continue;
  }
  if (!APPLY) continue;
  fs.writeFileSync(f, `${MARKER}\n${text}`, "utf8");
  changed++;
}

console.log(`vendor 文件（不含我手写的桩）: ${files.length}`);
console.log(`已有标记: ${already}`);
if (APPLY) console.log(`本次添加: ${changed}`);
else console.log("（未写入。加 --apply 才会修改文件）");
