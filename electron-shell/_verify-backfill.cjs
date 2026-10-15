/**
 * 用真实会话记录验证追踪补建（对应用户在界面上点的那个按钮）。
 *
 * 直接读 agent-core 的会话 JSON（跳过 host RPC），做的转换与落库和 IPC 通道完全一致。
 * 用法：npx electron _verify-backfill.cjs [sessionIdPrefix]
 */

const fs = require("node:fs");
const path = require("node:path");

process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT: " + (err && err.stack ? err.stack : String(err)));
  process.exit(1);
});

const ROOT = __dirname;
const SESSIONS_DIR = path.join(ROOT, "..", "agent-core", "sessions");
const DB_PATH = path.join(process.env.APPDATA, "udash-electron-shell", "langfuse", "langfuse.db");
const prefix = process.argv[2] || "";

const esbuild = require("esbuild");
const outRoot = path.join(ROOT, "node_modules", ".cache", "verify-backfill");
fs.mkdirSync(outRoot, { recursive: true });
esbuild.buildSync({
  entryPoints: [
    path.join(ROOT, "electron", "langfuse-backfill.ts"),
    path.join(ROOT, "electron", "langfuse-db.ts"),
  ],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["better-sqlite3"],
  outdir: outRoot,
  logLevel: "warning",
});
const bf = require(path.join(outRoot, "langfuse-backfill.js"));
const repo = require(path.join(outRoot, "langfuse-db.js"));

// 找一个含真实对话的会话文件（带 turns 与 messages）
const candidates = fs
  .readdirSync(SESSIONS_DIR)
  .filter((f) => f.endsWith(".json") && !f.includes(".tasklayer") && !f.includes(".turnlayer") && !f.includes(".chain") && !f.includes(".todos"))
  .filter((f) => (prefix ? f.startsWith(prefix) : true));

let picked = null;
for (const f of candidates) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, f), "utf-8"));
    const turns = Array.isArray(data.turns) ? data.turns : [];
    const withMessages = turns.filter((t) => Array.isArray(t.messages) && t.messages.length > 0);
    if (withMessages.length > 0) {
      picked = { file: f, session: data, turns: withMessages.length };
      if (!prefix) break;
    }
  } catch {
    /* 跳过坏文件 */
  }
}

if (!picked) {
  console.log("没找到含对话的会话文件");
  process.exit(1);
}

console.log("会话文件: " + picked.file);
console.log("会话 ID: " + picked.session.id);
console.log("含消息的轮次数: " + picked.turns);
console.log("工作区: " + (picked.session.workspaceRoot ?? "(无)") + "\n");

const records = bf.buildBackfillRecords(
  picked.session.turns,
  picked.session.id,
  picked.session.workspaceRoot ?? null,
);
console.log("转换结果:");
console.log("  trace 数: " + records.traces.length);
console.log("  观测数: " + records.traces.reduce((n, t) => n + t.observations.length, 0));
console.log("  跳过轮次: " + records.skippedTurns);

const first = records.traces[0];
if (first) {
  console.log("\n第一条 trace:");
  console.log("  id: " + first.trace.id);
  console.log("  名称: " + first.trace.name);
  console.log("  输入: " + JSON.stringify(first.trace.input).slice(0, 120));
  console.log("  输出: " + JSON.stringify(first.trace.output).slice(0, 120));
  const byType = {};
  for (const o of first.observations) byType[o.type] = (byType[o.type] ?? 0) + 1;
  console.log("  观测构成: " + JSON.stringify(byType));
}

const db = repo.openLangfuseDb(DB_PATH);
for (const item of records.traces) {
  repo.upsertTraceWithObservations(db, item.trace, item.observations);
}

const sessions = repo.listTraceSessions(db, { limit: 50 });
console.log("\n补建后，追踪视图能看到的会话:");
for (const s of sessions) {
  console.log(`  ${s.session_id}  轮=${s.trace_count} 步=${s.observation_count}`);
}

// 幂等验证：再跑一遍不应增加行数
const before = repo.listTraces(db, { sessionId: picked.session.id, limit: 1000 }).length;
for (const item of records.traces) {
  repo.upsertTraceWithObservations(db, item.trace, item.observations);
}
const after = repo.listTraces(db, { sessionId: picked.session.id, limit: 1000 }).length;
console.log(`\n幂等检验: 重复补建前 ${before} 条 → 后 ${after} 条 ${before === after ? "（未产生重复）" : "（出现重复！）"}`);

db.close();
process.exit(0);
