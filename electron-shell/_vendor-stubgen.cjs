/**
 * 桩生成器：为不可达的上游功能模块产出"名字对得上"的桩文件。
 *
 * 背景：可达集里仍有约 20 个 `@/src/features/xxx` 模块是我们不移植的功能
 * （rbac 权限、notifications 提示、projects/organizations/entitlements 多租户、
 * feature-flags 开关、dashboard 调度器等）。它们的调用点分散在若干可达文件里，
 * 手写几十个桩既慢又容易漏名字。
 *
 * 做法：先从可达文件里收集每个缺失模块的**实际被导入的名字**，再据此生成桩。
 * 语义按名字猜：
 *   - `useXxx`        → 返回一个"什么属性都有、调用也不报错"的结果对象
 *   - `isXxx/hasXxx/canXxx/shouldXxx` → false（权限与开关默认关闭 = 隐藏入口）
 *   - 其余            → 可调用、可属性访问的宽松代理
 * 这样既不会白屏（不抛错），也不会因为"默认放行"而暴露出不该有的入口。
 *
 * media 与 env.mjs 不在这里生成 —— 它们在关键路径上且语义明确，手写见
 * vendor/web/src/features/media/index.ts 与 vendor/web/src/env.mjs。
 *
 * 用法：node _vendor-stubgen.cjs [--apply]
 */

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname);
const SRC = path.join(ROOT, "src");
const VENDOR = path.join(SRC, "langfuse", "vendor");
const WEB_SRC = path.join(VENDOR, "web", "src");
const APPLY = process.argv.includes("--apply");

const EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".json"];

/** 这些模块不生成（手写，或由别名接管） */
const SKIP = new Set([
  "@/src/env.mjs",
  "@/src/utils/api",
  "@/src/server/api/root",
  "@/src/server/api/trpc",
]);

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
  else if (spec.startsWith("@langfuse/shared/")) base = path.join(VENDOR, "packages/shared", spec.slice("@langfuse/shared/".length));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(importer), spec);
  else return null;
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

function importsOf(file) {
  const text = fs.readFileSync(file, "utf8");
  const specs = new Set();
  for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) specs.add(m[1]);
  return [...specs];
}

// ---- 1. 可达集 ----
const entries = walk(SRC).filter((f) => !f.startsWith(VENDOR));
const visited = new Set(entries);
const queue = [...entries];
while (queue.length) {
  const f = queue.pop();
  for (const spec of importsOf(f)) {
    const t = resolveInternal(spec, f);
    if (t && !visited.has(t)) {
      visited.add(t);
      queue.push(t);
    }
  }
}

// ---- 2. 收集缺失模块的被导入名字 ----
/** spec -> { names:Set<string>, hasDefault:boolean, hasNamespace:boolean, importers:Set<string> } */
const missing = new Map();

const IMPORT_RE = /import\s+(type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/g;

for (const file of visited) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(IMPORT_RE)) {
    const isTypeOnly = Boolean(m[1]);
    const clause = m[2];
    const spec = m[3];
    if (!spec.startsWith("@/src/") && !spec.startsWith("@langfuse/shared/")) continue;
    if (SKIP.has(spec)) continue;
    if (resolveInternal(spec, file)) continue;

    // 纯类型导入不产生运行时依赖，不必为它建桩
    if (isTypeOnly) continue;

    if (!missing.has(spec)) {
      missing.set(spec, { names: new Set(), hasDefault: false, hasNamespace: false, importers: new Set() });
    }
    const rec = missing.get(spec);
    rec.importers.add(path.relative(ROOT, file).replace(/\\/g, "/"));

    const braces = clause.match(/\{([\s\S]*?)\}/);
    if (braces) {
      for (const raw of braces[1].split(",")) {
        const name = raw.trim().split(/\s+as\s+/)[0].trim();
        if (name && name !== "type" && !name.startsWith("type ")) {
          const clean = name.replace(/^type\s+/, "");
          if (clean) rec.names.add(clean);
        }
      }
    }
    const beforeBraces = clause.split("{")[0].replace(/,\s*$/, "").trim();
    if (beforeBraces.startsWith("*")) rec.hasNamespace = true;
    else if (beforeBraces.length > 0) rec.hasDefault = true;
  }
}

console.log(`可达 ${visited.size} 文件，需生成桩的模块 ${missing.size} 个\n`);

function stubSource(spec, rec) {
  const lines = [];
  lines.push(`/* eslint-disable @typescript-eslint/no-explicit-any */`);
  lines.push(`/**`);
  lines.push(` * 自动生成的桩：${spec}`);
  lines.push(` *`);
  lines.push(` * 上游这个模块属于未移植的功能（权限 / 提示 / 多租户 / 开关 / 调度等），`);
  lines.push(` * 但被追踪视图间接引用。为了让渲染进程不被这些与展示无关的依赖卡住，`);
  lines.push(` * 这里按"实际被导入的名字"生成最小导出。`);
  lines.push(` *`);
  lines.push(` * 语义约定：`);
  lines.push(` *   - useXxx                 → 返回宽松结果对象（不抛错，属性访问都得得到东西）`);
  lines.push(` *   - is/has/can/shouldXxx   → false（默认关闭，避免暴露不该出现的入口）`);
  lines.push(` *   - 其它                   → 可调用、可属性访问的宽松代理`);
  lines.push(` *`);
  lines.push(` * 由 _vendor-stubgen.cjs 生成，请勿手工编辑；需要真实语义时改为手写实现并`);
  lines.push(` * 从生成器里排除。`);
  lines.push(` *`);
  lines.push(` * 引用方（${rec.importers.size} 个文件）：`);
  for (const u of [...rec.importers].slice(0, 6)) lines.push(` *   ${u}`);
  if (rec.importers.size > 6) lines.push(` *   …还有 ${rec.importers.size - 6} 个`);
  lines.push(` */`);
  lines.push(``);
  lines.push(`/* eslint-disable @typescript-eslint/no-explicit-any */`);
  lines.push(`import { callable, hookResult, denied } from "@udash/stub-runtime";`);
  lines.push(``);

  const names = [...rec.names].sort();
  if (names.length === 0 && !rec.hasDefault) {
    lines.push(`export {};`);
  } else {
    for (const name of names) {
      if (/^use[A-Z_]/.test(name)) {
        lines.push(`export const ${name}: any = hookResult("${name}");`);
      } else if (isCollectionExport(name)) {
        // 集合型导出必须给真数组：调用方普遍对它做展开/迭代/下标，
        // 给函数会在模块加载期就抛 "is not iterable"（见 stub-runtime 的注释）
        lines.push(`export const ${name}: any = [];`);
      } else if (/^(is|has|can|should|are|was|will)[A-Z_]/.test(name)) {
        lines.push(`export const ${name}: any = denied;`);
      } else {
        lines.push(`export const ${name}: any = callable("${name}");`);
      }
    }
    if (rec.hasDefault) {
      lines.push(``);
      lines.push(`export default callable();`);
    }
  }
  return lines.join("\n") + "\n";
}

/**
 * 判断一个导出是否"应当是集合"。
 *
 * 依据是命名约定（表格列配置以 Cols/Columns 结尾、筛选以 Filters 结尾、
 * 编辑器扩展以 Panel/Extensions 结尾）加上一份显式清单。
 * 这些值在上游都是数组，给成函数会让调用方在展开时抛 "is not iterable"。
 */
const ARRAY_EXPORTS = new Set([
  "codeMirrorSearchPanel",
  "scoresTableCols",
  "evalConfigFilterColumns",
  "evalExecutionsFilterCols",
  "experimentsTableCols",
  "experimentItemsTableCols",
]);

function isCollectionExport(name) {
  if (ARRAY_EXPORTS.has(name)) return true;
  return /(Cols|Columns|Filters|Extensions|Options|ColumnsConfig)$/.test(name);
}

let written = 0;
for (const [spec, rec] of missing) {
  const names = [...rec.names].sort();
  console.log(`  ${spec}  →  ${names.length} 个名字${rec.hasDefault ? " + default" : ""}`);
  if (names.length) console.log(`      ${names.slice(0, 12).join(", ")}${names.length > 12 ? " …" : ""}`);
  if (!APPLY) continue;

  const relPath = spec.startsWith("@/src/") ? spec.slice("@/src/".length) : spec.slice("@langfuse/shared/".length);
  const target = spec.startsWith("@/src/")
    ? path.join(WEB_SRC, relPath)
    : path.join(VENDOR, "packages/shared", relPath);
  const file = target.endsWith(".ts") || target.endsWith(".tsx") ? target : target + ".ts";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, stubSource(spec, rec), "utf8");
  written++;
}

if (!APPLY) console.log("\n（未写入。加 --apply 才会生成文件）");
else console.log(`\n已生成 ${written} 个桩文件`);
