/**
 * 抽取某个外部模块在 vendor 里被导入的所有符号名。
 *
 * 用途：给"服务端 SDK 的桩"补导出时，手工一个个撞构建错误非常慢。
 * 这个脚本一次列出全部被引用的名字，便于把桩补到"用到的都有"。
 *
 * 用法：node _imported-names.cjs @sentry/nextjs
 *       node _imported-names.cjs posthog-js
 */

const fs = require("node:fs");
const path = require("node:path");

const VENDOR = path.join(__dirname, "src", "langfuse", "vendor");
const target = process.argv[2];

if (!target) {
  console.error("用法: node _imported-names.cjs <模块名>");
  process.exit(1);
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

const named = new Set();
const ns = new Set();
const dflt = new Set();
const esc = target.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const reNamed = new RegExp(`import\\s+(?:type\\s+)?\\{([^}]+)\\}\\s+from\\s+["']${esc}["']`, "g");
const reNs = new RegExp(`import\\s+\\*\\s+as\\s+(\\w+)\\s+from\\s+["']${esc}["']`, "g");
const reDefault = new RegExp(`import\\s+(?:type\\s+)?(\\w+)\\s+from\\s+["']${esc}["']`, "g");

for (const f of walk(VENDOR)) {
  const t = fs.readFileSync(f, "utf8");
  for (const m of t.matchAll(reNamed)) {
    for (const raw of m[1].split(",")) {
      const n = raw.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
      if (n && n !== "type") named.add(n);
    }
  }
  for (const m of t.matchAll(reNs)) ns.add(m[1]);
  for (const m of t.matchAll(reDefault)) dflt.add(m[1]);
}

console.log(`模块: ${target}`);
console.log(`\n具名导入（${named.size}）：`);
console.log([...named].sort().join(" "));
console.log(`\n命名空间导入（${ns.size}）：`);
console.log([...ns].sort().join(" ") || "(无)");
console.log(`\n默认导入（${dflt.size}）：`);
console.log([...dflt].sort().join(" ") || "(无)");
