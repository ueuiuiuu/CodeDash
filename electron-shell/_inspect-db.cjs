/**
 * 检查真实库里的追踪与任务状态，用于定位"任务没有追踪数据"的原因。
 *
 * 只读，不改任何数据。
 * 用法：npx electron _inspect-db.cjs
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT: " + (err && err.stack ? err.stack : String(err)));
  process.exit(1);
});

const ROOT = __dirname;
const DB_PATH = path.join(process.env.APPDATA, "udash-electron-shell", "langfuse", "langfuse.db");

const esbuild = require("esbuild");
const outRoot = path.join(ROOT, "node_modules", ".cache", "inspect-db");
fs.mkdirSync(outRoot, { recursive: true });
esbuild.buildSync({
  entryPoints: [path.join(ROOT, "electron", "langfuse-db.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["better-sqlite3"],
  outfile: path.join(outRoot, "langfuse-db.cjs"),
  logLevel: "warning",
});
const dbm = require(path.join(outRoot, "langfuse-db.cjs"));

console.log("库: " + DB_PATH);
console.log("存在: " + fs.existsSync(DB_PATH) + "\n");
if (!fs.existsSync(DB_PATH)) process.exit(0);

const db = dbm.openLangfuseDb(DB_PATH);

const now = Date.now();
const fmt = (ms) => (ms ? new Date(ms).toLocaleString() : "—");

console.log("=== 追踪数据 ===");
const sessions = dbm.listTraceSessions(db, { limit: 100 });
console.log("有追踪数据的会话数: " + sessions.length);
for (const s of sessions.slice(0, 10)) {
  console.log(`  ${s.session_id}  轮=${s.trace_count} 步=${s.observation_count}  最近=${fmt(s.last_ts)}`);
}

console.log("\n=== 任务 ===");
const runs = dbm.listRuns(db, { limit: 100 });
console.log("任务数: " + runs.length);
for (const r of runs.slice(0, 20)) {
  const cfg = dbm.json.parse(r.config_json, {}) || {};
  const progress = Array.isArray(cfg.progress) ? cfg.progress : [];
  let hasTrace = "—";
  if (r.session_id) {
    const t = dbm.listTraces(db, { sessionId: r.session_id, limit: 1 });
    hasTrace = t.length > 0 ? "有" : "无";
  }
  console.log(
    `  [${r.status}] sid=${r.session_id ? r.session_id.slice(0, 12) : "（无）"} ` +
      `进度条目=${progress.length} 追踪=${hasTrace} 创建=${fmt(r.created_at)} 结束=${fmt(r.ended_at)}`,
  );
  if (r.error) console.log(`      错误: ${r.error.slice(0, 160)}`);
}

console.log("\n=== 评分 ===");
console.log("分数条数: " + dbm.listScores(db, { limit: 1000 }).length);

console.log("\n=== 评测器 / 规则 ===");
console.log("评测器: " + dbm.listEvaluators(db).length + "  规则: " + dbm.listEvaluationRules(db).length);

db.close();
process.exit(0);
