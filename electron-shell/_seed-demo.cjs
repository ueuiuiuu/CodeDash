/**
 * 往真实的 langfuse.db 里灌一条演示 trace，用于验证"移植过来的追踪视图能否渲染"。
 *
 * 必须用 Electron 跑（better-sqlite3 是 Electron ABI）。脚本自带 esbuild 打包步骤。
 *
 * 用法：npx electron _seed-demo.cjs
 */

const fs = require("node:fs");
const path = require("node:path");

process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT: " + (err && err.stack ? err.stack : String(err)));
  process.exit(1);
});

const ROOT = __dirname;
const DB_PATH = path.join(
  process.env.APPDATA,
  "udash-electron-shell",
  "langfuse",
  "langfuse.db",
);

// ---- 打包数据层 ----
const esbuild = require("esbuild");
const outRoot = path.join(ROOT, "node_modules", ".cache", "seed-demo");
fs.mkdirSync(outRoot, { recursive: true });
const bundlePath = path.join(outRoot, "langfuse-db.cjs");
esbuild.buildSync({
  entryPoints: [path.join(ROOT, "electron", "langfuse-db.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["better-sqlite3"],
  outfile: bundlePath,
  logLevel: "warning",
});

const dbm = require(bundlePath);

console.log("库: " + DB_PATH);
if (!fs.existsSync(DB_PATH)) {
  console.error("找不到数据库，请先在应用里打开一次 Langfuse 项目");
  process.exit(1);
}

const db = dbm.openLangfuseDb(DB_PATH);

const t0 = Date.now() - 60_000;
const traceId = "demo-turn-1";
const sessionId = "demo-session-1";

// 一条有层次的执行树：Agent → (模型调用, 工具调用 → 子步骤, 模型调用)
const observations = [
  {
    id: "demo-obs-root",
    traceId,
    type: "AGENT",
    name: "turn",
    startTime: t0,
    endTime: t0 + 9000,
    input: { text: "把 utils 里的日期格式化函数抽成公共模块" },
    output: { text: "已完成重构，新增 src/shared/date.ts" },
  },
  {
    id: "demo-obs-plan",
    traceId,
    parentObservationId: "demo-obs-root",
    type: "SPAN",
    name: "任务规划",
    startTime: t0 + 100,
    endTime: t0 + 900,
    input: { text: "拆解任务" },
    output: { tasks: 3 },
  },
  {
    id: "demo-obs-gen-1",
    traceId,
    parentObservationId: "demo-obs-root",
    type: "GENERATION",
    name: "初版方案",
    startTime: t0 + 1000,
    endTime: t0 + 3200,
    completionStartTime: t0 + 1500,
    model: "gpt-4o",
    usageDetails: { input: 1480, output: 320 },
    inputUsage: 1480,
    outputUsage: 320,
    totalUsage: 1800,
    inputCost: 0.0074,
    outputCost: 0.0032,
    totalCost: 0.0106,
    input: { text: "把 utils 里的日期格式化函数抽成公共模块" },
    output: { text: "我打算新建 src/shared/date.ts，并替换 6 处引用" },
  },
  {
    id: "demo-obs-search",
    traceId,
    parentObservationId: "demo-obs-root",
    type: "TOOL",
    name: "grep_search",
    startTime: t0 + 3300,
    endTime: t0 + 3700,
    input: { pattern: "formatDate\\(", path: "src" },
    output: { matches: 6 },
    toolCallNames: ["grep_search"],
  },
  {
    id: "demo-obs-subagent",
    traceId,
    parentObservationId: "demo-obs-root",
    type: "AGENT",
    name: "subagent_explore",
    startTime: t0 + 3800,
    endTime: t0 + 6200,
    input: { prompt: "调研这 6 处引用的上下文" },
    output: { conclusion: "4 处可直接替换，2 处需要保留本地时区处理" },
  },
  {
    id: "demo-obs-sub-1",
    traceId,
    parentObservationId: "demo-obs-subagent",
    type: "TOOL",
    name: "read_file",
    startTime: t0 + 3900,
    endTime: t0 + 4300,
    input: { path: "src/utils/format.ts" },
    output: { lines: 120 },
    toolCallNames: ["read_file"],
  },
  {
    id: "demo-obs-sub-2",
    traceId,
    parentObservationId: "demo-obs-subagent",
    type: "TOOL",
    name: "read_file",
    startTime: t0 + 4400,
    endTime: t0 + 4800,
    input: { path: "src/views/report.tsx" },
    output: { lines: 260 },
    toolCallNames: ["read_file"],
  },
  {
    id: "demo-obs-write",
    traceId,
    parentObservationId: "demo-obs-root",
    type: "TOOL",
    name: "write_file",
    startTime: t0 + 6300,
    endTime: t0 + 7000,
    input: { path: "src/shared/date.ts" },
    output: { created: true },
    toolCallNames: ["write_file"],
  },
  {
    id: "demo-obs-gen-2",
    traceId,
    parentObservationId: "demo-obs-root",
    type: "GENERATION",
    name: "收尾总结",
    startTime: t0 + 7100,
    endTime: t0 + 8900,
    level: "WARNING",
    statusMessage: "本次回复接近输出上限",
    model: "gpt-4o",
    usageDetails: { input: 2600, output: 780 },
    inputUsage: 2600,
    outputUsage: 780,
    totalUsage: 3380,
    totalCost: 0.0187,
    input: { text: "总结改动" },
    output: { text: "新增 1 个模块，改动 6 个文件" },
  },
];

dbm.upsertTraceWithObservations(
  db,
  {
    id: traceId,
    sessionId,
    // 用当前目录而不是作者机器上的绝对路径：这是个可复现的示例脚本
    workspaceRoot: process.cwd(),
    name: "抽取日期格式化公共模块",
    timestamp: t0,
    input: { text: "把 utils 里的日期格式化函数抽成公共模块" },
    output: { text: "已完成重构，新增 src/shared/date.ts" },
    metadata: { model: "gpt-4o", turns: 1 },
  },
  observations,
);

// 一个评分，验证树的评分徽章与聚合
dbm.upsertScore(db, {
  id: "demo-score-1",
  sessionId,
  traceId,
  observationId: "demo-obs-gen-2",
  name: "有用性",
  value: 4,
  dataType: "NUMERIC",
  source: "EVAL",
  comment: "改动说明清楚，但缺少回滚方式",
});

// 一条待执行任务，验证任务面板
const existing = dbm.listRuns(db, { limit: 5 });
if (!existing.some((r) => r.session_id === sessionId)) {
  const run = dbm.createRun(db, {
    kind: "SESSION",
    workspaceRoot: process.cwd(),
    prompt: "把 utils 里的日期格式化函数抽成公共模块",
  });
  dbm.updateRun(db, run.id, { status: "COMPLETED", sessionId, startedAt: t0, endedAt: t0 + 9000 });
}

console.log("已写入:");
console.log("  trace     " + traceId + "  observations=" + dbm.listObservations(db, traceId).length);
console.log("  session   " + sessionId);
console.log("  runs      " + dbm.listRuns(db, { limit: 100 }).length);
console.log("  scores    " + dbm.listScores(db, { limit: 100 }).length);
db.close();
process.exit(0);
