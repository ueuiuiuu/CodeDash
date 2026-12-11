/**
 * langfuse-db.ts 的运行期测试（SQL 正确性 + 幂等性 + 孤儿恢复）。
 *
 * 为什么必须用 Electron 跑：
 *   electron-shell 的 better-sqlite3 是按 Electron ABI 构建的预编译产物
 *   （见 scripts/fetch-sqlite-electron.cjs），普通 Node 加载会因 ABI 不匹配失败。
 *
 * 为什么脚本内自带打包：
 *   langfuse-db.ts 是 TypeScript，Electron 主进程不能直接 require .ts。
 *   这里用 esbuild（随 vite 一起安装）把它打成 CJS 放到临时目录再加载，
 *   使得整条命令只有一步：npm run test:langfuse-db
 *
 * 用法：npm run test:langfuse-db
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// 迁移测试需要直接开一个"老结构"的库，所以这里直接用 better-sqlite3
const Database = require("better-sqlite3");

// 兜底：模块加载或打包阶段抛错时，必须让进程退出。
// 否则 Electron 主进程会挂着（既不退出也不报结论），CI 里表现为卡死。
process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT: " + (err && err.stack ? err.stack : String(err)));
  process.exit(1);
});

const ROOT = path.resolve(__dirname, "..");
const ENTRY = path.join(ROOT, "electron", "langfuse-db.ts");

// ---------- 打包被测模块 ----------
const esbuild = require("esbuild");
// 产物必须放在项目内：better-sqlite3 是 external，Node 会从产物所在目录向上找
// node_modules。放到系统临时目录（os.tmpdir()）会找不到模块而报
// "Cannot find module 'better-sqlite3'"。
const outRoot = path.join(ROOT, "node_modules", ".cache", "langfuse-db-test");
fs.mkdirSync(outRoot, { recursive: true });
const bundlePath = path.join(outRoot, "langfuse-db.cjs");
esbuild.buildSync({
  entryPoints: [ENTRY],
  bundle: true,
  platform: "node",
  format: "cjs",
  // better-sqlite3 是原生模块，不能打进 bundle
  external: ["better-sqlite3"],
  outfile: bundlePath,
  logLevel: "warning",
});

const dbm = require(bundlePath);

// ---------- 断言辅助 ----------
let pass = 0;
let fail = 0;

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log("  PASS  " + name);
  } else {
    fail++;
    console.log("  FAIL  " + name + (extra !== undefined ? "  -> " + JSON.stringify(extra) : ""));
  }
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-db-data-"));
const dbPath = path.join(dataDir, "langfuse.db");
console.log("=== langfuse-db 测试 ===");
console.log("库文件: " + dbPath + "\n");

// ---------- 建库 ----------
console.log("[openLangfuseDb]");
let db = dbm.openLangfuseDb(dbPath);
check("建库返回实例", !!db);
db.close();
db = dbm.openLangfuseDb(dbPath);
check("重复 open 幂等（WAL 与建表可重入）", !!db);

// ---------- 数据集 ----------
console.log("\n[datasets]");
const ds = dbm.createDataset(db, { name: "回归集", description: "测试用" });
check("createDataset", ds.id.length > 0 && ds.name === "回归集");
dbm.createDataset(db, { name: "空集" });
check("listDatasets 数量", dbm.listDatasets(db).length === 2);
check(
  "listDatasets 带 item_count",
  dbm.listDatasets(db).find((d) => d.id === ds.id).item_count === 0,
);
check("updateDataset", dbm.updateDataset(db, ds.id, { name: "回归集v2" }).name === "回归集v2");

console.log("\n[dataset_items]");
const it1 = dbm.createDatasetItem(db, {
  datasetId: ds.id,
  input: { q: "你好" },
  expectedOutput: "世界",
  metadata: { lang: "zh" },
  sourceSessionId: "sess-1",
  sourceTurnId: "turn-1",
});
check("createDatasetItem", it1.dataset_id === ds.id && JSON.parse(it1.input).q === "你好");
const many = dbm.createManyDatasetItems(db, ds.id, [
  { input: { q: "a" }, expectedOutput: "A" },
  { input: { q: "b" }, expectedOutput: "B" },
  { input: { q: "c" } },
]);
check("createManyDatasetItems 单事务批量", many.length === 3);
check("listDatasetItems 总数", dbm.listDatasetItems(db, { datasetId: ds.id }).length === 4);
check(
  "listDatasets 的 item_count 已更新",
  dbm.listDatasets(db).find((d) => d.id === ds.id).item_count === 4,
);
check("updateDatasetItem", dbm.updateDatasetItem(db, it1.id, { status: "ARCHIVED" }).status === "ARCHIVED");
check("deleteDatasetItem", dbm.deleteDatasetItem(db, many[2].id) === true);
check(
  "listDatasetItems 按 status 过滤",
  dbm.listDatasetItems(db, { datasetId: ds.id, status: "ARCHIVED" }).length === 1,
);

// 条目的输入是"一次会话的输入"，可以多轮；三种历史形态都要能读成轮次列表
{
  const multi = dbm.createDatasetItem(db, {
    datasetId: ds.id,
    input: dbm.buildItemInput(["先读一下 README", "然后总结成三句话"]),
  });
  check("多轮输入存成 {turns:[...]}", JSON.parse(multi.input).turns.length === 2);
  check(
    "itemInputTurns 解析多轮",
    JSON.stringify(dbm.itemInputTurns(multi.input)) ===
      JSON.stringify(["先读一下 README", "然后总结成三句话"]),
  );
  check("itemInputTurns 解析纯字符串形态", dbm.itemInputTurns('"一句话"').length === 1);
  check("itemInputTurns 解析裸文本（不是 JSON）", dbm.itemInputTurns("没写引号的一句话")[0] === "没写引号的一句话");
  check("itemInputTurns 对结构化 JSON 兜底成一整轮", dbm.itemInputTurns('{"k":1}')[0].includes('"k"'));
  check("itemInputTurns 对空输入返回空数组", dbm.itemInputTurns(null).length === 0);
  check("itemInputTurns 丢掉空白轮次", dbm.itemInputTurns('{"turns":["a","  ","b"]}').length === 2);
}

// 记忆模式：挂在条目上，决定这条用例用同步还是异步压缩策略跑。
// 默认必须是 async —— 与 agent-core 不带 compressionMode 时的行为一致，
// 这样老用例升级上来不会莫名其妙变慢。
{
  const def = dbm.createDatasetItem(db, { datasetId: ds.id, input: { q: "默认模式" } });
  check("条目记忆模式默认 async", def.compression_mode === "async");

  const syncItem = dbm.createDatasetItem(db, {
    datasetId: ds.id,
    input: { q: "要压上下文的长会话" },
    compressionMode: "sync",
  });
  check("新建条目可指定 sync", syncItem.compression_mode === "sync");

  check(
    "单条可改回 async",
    dbm.updateDatasetItem(db, syncItem.id, { compressionMode: "async" }).compression_mode === "async",
  );

  // 批量设置是数据集面板的主用法：挑一批长会话统一改成同步模式
  const bulkA = dbm.createDatasetItem(db, { datasetId: ds.id, input: { q: "批量-1" } });
  const bulkB = dbm.createDatasetItem(db, { datasetId: ds.id, input: { q: "批量-2" } });
  const changed = dbm.setDatasetItemsCompressionMode(
    db,
    [bulkA.id, bulkB.id, "不存在的-id"],
    "sync",
  );
  check("批量设置返回实际更新条数（不存在的 id 不计）", changed === 2, changed);
  check(
    "批量设置后两条都是 sync",
    dbm.getDatasetItem(db, bulkA.id).compression_mode === "sync" &&
      dbm.getDatasetItem(db, bulkB.id).compression_mode === "sync",
  );
  check("批量设置为空数组时不动库", dbm.setDatasetItemsCompressionMode(db, [], "sync") === 0);
  check("非法模式兜底成 async", dbm.normalizeCompressionMode("whatever") === "async");
  check("模式大小写容错", dbm.normalizeCompressionMode(" SYNC ") === "sync");
  check("模式中文写法容错", dbm.normalizeCompressionMode("同步") === "sync");
}

// ---------- 评测器与版本 ----------
console.log("\n[evaluators]");
const evRule = dbm.createEvaluator(db, { name: "含关键词", type: "RULE" });
const evLlm = dbm.createEvaluator(db, { name: "有用性裁判", type: "LLM_AS_JUDGE" });
check("createEvaluator x2", dbm.listEvaluators(db).length === 2);

const v1 = dbm.createEvaluatorVersion(db, {
  evaluatorId: evRule.id,
  ruleConfig: { field: "output", op: "contains", pattern: "世界", scoreName: "hit", dataType: "BOOLEAN" },
});
check("首次版本号为 1", v1.version === 1);
const v2 = dbm.createEvaluatorVersion(db, {
  evaluatorId: evRule.id,
  ruleConfig: { field: "output", op: "regex", pattern: "^世", scoreName: "hit", dataType: "BOOLEAN" },
});
check("版本号自增到 2", v2.version === 2);
check("getLatestEvaluatorVersion 取最新", dbm.getLatestEvaluatorVersion(db, evRule.id).id === v2.id);
check("listEvaluatorVersions 倒序", dbm.listEvaluatorVersions(db, evRule.id)[0].id === v2.id);

const withLatest = dbm.listEvaluatorsWithLatest(db).find((e) => e.id === evRule.id);
check("listEvaluatorsWithLatest 带版本数", withLatest.version_count === 2 && withLatest.latest.id === v2.id);

// ---------- 评测规则与关联 ----------
console.log("\n[evaluation_rules]");
const rule = dbm.createEvaluationRule(db, {
  name: "每次会话后评测",
  targetObject: "session",
  filter: { workspaceRoot: "D:/proj" },
  sampling: 1,
});
check("createEvaluationRule", rule.status === "ACTIVE" && JSON.parse(rule.filter).workspaceRoot === "D:/proj");
const a1 = dbm.assignEvaluatorToRule(db, rule.id, evRule.id);
check("assignEvaluatorToRule", a1.rule_id === rule.id);
const a1again = dbm.assignEvaluatorToRule(db, rule.id, evRule.id, [
  { templateVariable: "out", sourceField: "output" },
]);
check(
  "重复挂载幂等（更新同一行而非新增）",
  dbm.listRuleAssignments(db, rule.id).length === 1 && a1again.id === a1.id,
);
dbm.assignEvaluatorToRule(db, rule.id, evLlm.id);
const withEvals = dbm.listRulesWithEvaluators(db).find((r) => r.id === rule.id);
check("listRulesWithEvaluators 带出两个评测器", withEvals.evaluators.length === 2);
check("unassignEvaluatorFromRule", dbm.unassignEvaluatorFromRule(db, rule.id, evLlm.id) === true);

// ---------- 任务 ----------
console.log("\n[runs]");
const r1 = dbm.createRun(db, {
  kind: "SESSION",
  workspaceRoot: "D:/proj",
  prompt: "写一个快排",
  config: { model: "gpt-4o" },
});
check("createRun 默认 PENDING", r1.status === "PENDING" && r1.kind === "SESSION");
const r2 = dbm.createRun(db, { kind: "SESSION", sessionId: "sess-1", ruleId: rule.id });
// 队列只领"会话"类型的执行（kind='SESSION'）：评测批次不是对话，跑不了
const evalRun = dbm.createRun(db, { kind: "EVAL", sessionId: "sess-1", ruleId: rule.id });

const claimed = dbm.claimNextPendingRun(db);
check("claimNextPendingRun 取最早的一条并置 RUNNING", claimed.id === r1.id && claimed.status === "RUNNING");
const claimed2 = dbm.claimNextPendingRun(db);
check(
  "再次 claim 取到下一条（严格 FIFO，靠 rowid tiebreaker）",
  claimed2.id === r2.id && claimed2.status === "RUNNING",
);
check(
  "评测批次不会被队列领走（它不是对话）",
  dbm.getRun(db, evalRun.id).status === "PENDING",
);
check("队列里没有可跑的会话时返回 null", dbm.claimNextPendingRun(db) === null);
check(
  "listRuns 按 status 过滤",
  dbm.listRuns(db, { status: "RUNNING" }).length === 2 &&
    dbm.listRuns(db, { status: "PENDING" }).length === 1,
);
const done = dbm.updateRun(db, r1.id, { status: "COMPLETED", endedAt: Date.now(), sessionId: "sess-9" });
check("updateRun", done.status === "COMPLETED" && done.session_id === "sess-9");

const rr = dbm.rerunRun(db, r1.id);
check(
  "rerunRun 克隆出新任务且父指针正确",
  rr.id !== r1.id && rr.parent_run_id === r1.id && rr.status === "PENDING",
);
check("rerunRun 复制了 prompt 但重置了运行结果", rr.prompt === "写一个快排" && rr.ended_at === null);

// ---------- 评分 ----------
console.log("\n[scores]");
const scoreId = "fixed-score-id-1";
const s1 = dbm.upsertScore(db, {
  id: scoreId,
  runId: r2.id,
  sessionId: "sess-1",
  traceId: "turn-1",
  name: "hit",
  value: 1,
  dataType: "BOOLEAN",
  source: "EVAL",
  evaluatorId: evRule.id,
});
check("upsertScore 首次写入", s1.value === 1);
const s1b = dbm.upsertScore(db, {
  id: scoreId,
  runId: r2.id,
  sessionId: "sess-1",
  traceId: "turn-1",
  name: "hit",
  value: 0,
  dataType: "BOOLEAN",
  source: "EVAL",
  evaluatorId: evRule.id,
  comment: "重跑后变为未命中",
});
check("同 id 重写幂等（值更新，行数不增）", s1b.value === 0 && dbm.listScores(db).length === 1);
dbm.upsertScore(db, {
  id: "fixed-score-id-2",
  runId: r2.id,
  sessionId: "sess-1",
  name: "usefulness",
  value: 4,
  dataType: "NUMERIC",
  source: "EVAL",
  evaluatorId: evLlm.id,
});
dbm.upsertScore(db, {
  id: "fixed-score-id-3",
  runId: r2.id,
  sessionId: "sess-1",
  name: "tone",
  stringValue: "友好",
  dataType: "CATEGORICAL",
  source: "EVAL",
  evaluatorId: evLlm.id,
});
check("listScores 按 sessionId 过滤", dbm.listScores(db, { sessionId: "sess-1" }).length === 3);
const useful = dbm.aggregateScores(db, { sessionId: "sess-1" }).find((a) => a.name === "usefulness");
check("aggregateScores 数值聚合", useful && useful.count === 1 && useful.avg_value === 4);
const cat = dbm.aggregateCategoricalScores(db, { sessionId: "sess-1" });
check("aggregateCategoricalScores", cat.length === 1 && cat[0].string_value === "友好");
check("deleteScoresByRun 清空该次执行的分", dbm.deleteScoresByRun(db, r2.id) === 3);
check("清空后无残留", dbm.listScores(db, { sessionId: "sess-1" }).length === 0);

// ---------- 追踪 ----------
console.log("\n[traces / observations]");
const t1 = {
  id: "turn-A",
  sessionId: "sess-A",
  workspaceRoot: "D:/proj",
  name: "写快排",
  timestamp: 1000,
  input: { text: "写一个快排" },
  metadata: { mode: "chat" },
};
const obs = [
  {
    id: "obs-root",
    traceId: "turn-A",
    type: "AGENT",
    name: "turn",
    startTime: 1000,
    endTime: 5000,
    input: { text: "写一个快排" },
    output: { text: "好的" },
  },
  {
    id: "obs-gen-1",
    traceId: "turn-A",
    parentObservationId: "obs-root",
    type: "GENERATION",
    level: "DEFAULT",
    startTime: 1100,
    endTime: 2400,
    completionStartTime: 1600,
    model: "gpt-4o",
    usageDetails: { input: 120, output: 45 },
    inputUsage: 120,
    outputUsage: 45,
    totalUsage: 165,
    totalCost: 0.0012,
  },
  {
    id: "obs-tool-1",
    traceId: "turn-A",
    parentObservationId: "obs-root",
    type: "TOOL",
    name: "write_file",
    startTime: 2500,
    endTime: 3100,
    input: { path: "a.ts" },
    output: { ok: true },
    toolCallNames: ["write_file"],
  },
  {
    id: "obs-gen-2",
    traceId: "turn-A",
    parentObservationId: "obs-root",
    type: "GENERATION",
    startTime: 3200,
    endTime: 4900,
    level: "WARNING",
    statusMessage: "接近上限",
  },
];
dbm.upsertTraceWithObservations(db, t1, obs);
check("listTraces", dbm.listTraces(db).length === 1);
check("listObservations 全部落库", dbm.listObservations(db, "turn-A").length === 4);
const gen1 = dbm.getObservation(db, "obs-gen-1");
check("usage / cost 落库", gen1.input_usage === 120 && gen1.total_cost === 0.0012);
check("model 落库", gen1.model === "gpt-4o");
check("parent 关系落库", dbm.getObservation(db, "obs-tool-1").parent_observation_id === "obs-root");

dbm.upsertTraceWithObservations(db, { ...t1, output: { text: "改过" } }, [{ ...obs[0], endTime: 6000 }]);
check("重复提交同一 turn 幂等（trace 不重复）", dbm.listTraces(db).length === 1);
check("重复提交幂等（observation 不重复）", dbm.listObservations(db, "turn-A").length === 4);
check("重复提交会更新字段", dbm.getTrace(db, "turn-A").output === '{"text":"改过"}');

dbm.upsertTraceWithObservations(
  db,
  { id: "turn-B", sessionId: "sess-B", workspaceRoot: "D:/other", timestamp: 9000 },
  [{ id: "obs-b", traceId: "turn-B", type: "AGENT", startTime: 9000, endTime: 9500, totalCost: 0.5, totalUsage: 10 }],
);
const sessions = dbm.listTraceSessions(db);
check("listTraceSessions 聚合出两个会话", sessions.length === 2);
const sessA = sessions.find((s) => s.session_id === "sess-A");
check(
  "会话聚合统计正确",
  sessA.trace_count === 1 &&
    sessA.observation_count === 4 &&
    sessA.first_ts === 1000 &&
    sessA.last_ts === 1000,
);
const sessB = sessions.find((s) => s.session_id === "sess-B");
check("会话按 cost / usage 求和", sessB.total_cost === 0.5 && sessB.total_usage === 10);
check("listTraces 按 workspaceRoot 过滤", dbm.listTraces(db, { workspaceRoot: "D:/other" }).length === 1);
check(
  "deleteTracesBySession 级联删掉 observations",
  dbm.deleteTracesBySession(db, "sess-A") === 1 && dbm.listObservations(db, "turn-A").length === 0,
);

// ---------- 采集开关 ----------
console.log("\n[trace_settings]");
check("默认启用（无记录）", dbm.isTraceEnabled(db, "D:/proj") === true);
dbm.setTraceEnabled(db, "D:/proj", false);
check("关闭后读到 false", dbm.isTraceEnabled(db, "D:/proj") === false);
check("未配置的项目仍默认启用", dbm.isTraceEnabled(db, "D:/other") === true);
check("workspaceRoot 为空时放行", dbm.isTraceEnabled(db, null) === true);
dbm.setTraceEnabled(db, "D:/proj", true);
check("可再次开启", dbm.isTraceEnabled(db, "D:/proj") === true);
check("listTraceSettings", dbm.listTraceSettings(db).length === 1);

// ---------- 评测模型配置（单例） ----------
console.log("\n[eval_model_config]");
check("初始为空", dbm.getEvalModelConfig(db) === null);
const m1 = dbm.setEvalModelConfig(db, {
  provider: "openai",
  baseUrl: "https://x/v1",
  apiKey: "sk-1",
  model: "gpt-4o-mini",
});
check("写入配置", m1.model === "gpt-4o-mini");
check("未指定 mode 时默认 inherit（跟随 UDASH 对话模型）", m1.mode === "inherit");
const m2 = dbm.setEvalModelConfig(db, {
  mode: "custom",
  baseUrl: "https://x/v1",
  apiKey: "sk-2",
  model: "gpt-4o",
});
check("再次写入仍只有一行（单例）", m2.id === m1.id && dbm.getEvalModelConfig(db).model === "gpt-4o");
check("可切换到 custom", dbm.getEvalModelConfig(db).mode === "custom");
dbm.setEvalModelConfig(db, { mode: "inherit" });
check("可切回 inherit", dbm.getEvalModelConfig(db).mode === "inherit");

// 老库升级路径：早期版本没有 mode 列，升级后应当自动补列且默认 inherit
{
  const legacyPath = path.join(dataDir, "legacy.db");
  const legacy = new Database(legacyPath);
  legacy.pragma("journal_mode = WAL");
  legacy.exec(`
    CREATE TABLE eval_model_config (
      id TEXT PRIMARY KEY,
      provider TEXT,
      base_url TEXT,
      api_key TEXT,
      model TEXT,
      model_params TEXT,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO eval_model_config (id, provider, base_url, api_key, model, model_params, updated_at)
    VALUES ('legacy-1', 'openai', 'https://legacy/v1', 'sk-legacy', 'legacy-model', NULL, 1);
  `);
  legacy.close();

  const upgraded = dbm.openLangfuseDb(legacyPath);
  const migrated = dbm.getEvalModelConfig(upgraded);
  check("迁移后补上 mode 列", migrated !== null && "mode" in migrated);
  check("迁移后默认 inherit", migrated.mode === "inherit");
  check("迁移不丢原有自定义配置", migrated.model === "legacy-model" && migrated.base_url === "https://legacy/v1");
  upgraded.close();
}

// 老库升级路径：会话集上线之前的库没有 session_sets 表，runs 也少三列。
// 升级后应当补列/建表，并且老数据仍然可读、可归入会话集。
{
  const legacyPath = path.join(dataDir, "legacy-runs.db");
  const legacy = new Database(legacyPath);
  legacy.pragma("journal_mode = WAL");
  legacy.exec(`
    CREATE TABLE runs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      parent_run_id TEXT,
      workspace_root TEXT,
      session_id TEXT,
      dataset_id TEXT,
      rule_id TEXT,
      config_json TEXT,
      error TEXT,
      prompt TEXT,
      started_at INTEGER,
      ended_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO runs (id, kind, status, prompt, created_at, updated_at)
    VALUES ('legacy-run-1', 'SESSION', 'COMPLETED', '老版本的执行', 1, 1);
  `);
  legacy.close();

  const upgraded = dbm.openLangfuseDb(legacyPath);
  const legacyRun = dbm.getRun(upgraded, "legacy-run-1");
  check("迁移后老执行仍可读", legacyRun !== null && legacyRun.prompt === "老版本的执行");
  check("迁移后补上 session_set_id 列（老数据为空 → 未归类）", legacyRun.session_set_id === null);
  check("迁移后补上 dataset_item_id 列", "dataset_item_id" in legacyRun && legacyRun.dataset_item_id === null);
  check("迁移后补上 name 列", "name" in legacyRun && legacyRun.name === null);
  check("迁移后会话集表已建好", dbm.listSessionSets(upgraded).length === 0);

  const set = dbm.createSessionSet(upgraded, { name: "升级后新建的集" });
  check("迁移后可以新建会话集", set.id.length > 0 && set.dataset_id === null);
  check(
    "迁移后可以把老执行归入会话集",
    dbm.assignRunsToSessionSet(upgraded, ["legacy-run-1"], set.id) === 1 &&
      dbm.listSessionSetMembers(upgraded, set.id).length === 1,
  );
  check("迁移后重跑会克隆归属", dbm.rerunRun(upgraded, "legacy-run-1").session_set_id === set.id);
  upgraded.close();
}

// 老库升级路径：记忆模式上线之前的 dataset_items 没有 compression_mode 列。
// 升级后应当补上并统一落到 async，老条目照常可读、可批量改。
{
  const legacyPath = path.join(dataDir, "legacy-items.db");
  const legacy = new Database(legacyPath);
  legacy.pragma("journal_mode = WAL");
  legacy.exec(`
    CREATE TABLE datasets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      metadata TEXT,
      input_schema TEXT,
      expected_output_schema TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE dataset_items (
      id TEXT PRIMARY KEY,
      dataset_id TEXT REFERENCES datasets(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      input TEXT,
      expected_output TEXT,
      metadata TEXT,
      source_session_id TEXT,
      source_turn_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO datasets (id, name, created_at, updated_at) VALUES ('legacy-ds', '老数据集', 1, 1);
    INSERT INTO dataset_items (id, dataset_id, status, input, created_at, updated_at)
    VALUES ('legacy-item', 'legacy-ds', 'ACTIVE', '"老条目"', 1, 1);
  `);
  legacy.close();

  const upgraded = dbm.openLangfuseDb(legacyPath);
  const legacyItem = dbm.getDatasetItem(upgraded, "legacy-item");
  check("迁移后老条目仍可读", legacyItem !== null && legacyItem.input.includes("老条目"));
  check("迁移后补上 compression_mode 列并默认 async", legacyItem.compression_mode === "async");
  check(
    "迁移后老条目可以直接批量改模式",
    dbm.setDatasetItemsCompressionMode(upgraded, ["legacy-item"], "sync") === 1 &&
      dbm.getDatasetItem(upgraded, "legacy-item").compression_mode === "sync",
  );
  upgraded.close();
}

// ---------- 孤儿恢复 ----------
console.log("\n[孤儿恢复]");
const dsTmp = dbm.createDataset(db, { name: "待删数据集" });
dbm.createDatasetItem(db, { datasetId: dsTmp.id, input: { q: 1 } });
dbm.createDatasetItem(db, { datasetId: dsTmp.id, input: { q: 2 } });
dbm.deleteDataset(db, dsTmp.id);
db.close();
db = dbm.openLangfuseDb(dbPath);
const recovered = dbm.listDatasets(db).find((d) => d.name === dbm.RECOVERED_DATASET_NAME);
check("重建库时创建了占位数据集", !!recovered);
check("两个悬空条目被迁入占位集", recovered && recovered.item_count === 2);
check("原数据集已不在", !dbm.listDatasets(db).some((d) => d.name === "待删数据集"));

// ---------- 提示词版本库 ----------
console.log("\n[prompt_versions]");
{
  const slot = "system.main";
  const v1 = dbm.createPromptVersion(db, { slot, name: "v1-精简", content: "第一版内容" });
  const v2 = dbm.createPromptVersion(db, { slot, name: "v2-严格", content: "第二版内容" });
  check("新建版本默认都不激活", v1.active_in_console === 0 && v1.pushed_to_udash === 0);
  check("按槽位列出", dbm.listPromptVersions(db, slot).length === 2);

  const c1 = dbm.setPromptVersionActive(db, v1.id, "console", true);
  check("控制台激活", c1.active_in_console === 1);
  const c2 = dbm.setPromptVersionActive(db, v2.id, "console", true);
  check("同槽位控制台激活互斥（后激活的生效）", c2.active_in_console === 1);
  check(
    "被顶掉的那版被清 0",
    dbm.listPromptVersions(db, slot).find((v) => v.id === v1.id).active_in_console === 0,
  );

  const u1 = dbm.setPromptVersionActive(db, v1.id, "udash", true);
  check("推到 UDash", u1.pushed_to_udash === 1);
  check("推 UDash 不影响控制台激活", u1.active_in_console === 0);
  check(
    "两个标记可以落在不同版本上",
    dbm.listPromptVersions(db, slot).find((v) => v.id === v2.id).active_in_console === 1,
  );

  const overrides = dbm.activeConsolePromptOverrides(db);
  check("取控制台激活的覆盖", overrides[slot] === "第二版内容");

  check("取消激活", dbm.setPromptVersionActive(db, v2.id, "console", false).active_in_console === 0);
  check("取消后覆盖里不再有它", dbm.activeConsolePromptOverrides(db)[slot] === undefined);

  check("更新版本内容", dbm.updatePromptVersion(db, v1.id, { content: "改过的内容" }).content === "改过的内容");
  check("删除版本", dbm.deletePromptVersion(db, v1.id) === true);
  check("删除后只剩一条", dbm.listPromptVersions(db, slot).length === 1);
}

db.close();
console.log("\n结果: " + pass + " 通过, " + fail + " 失败");console.log("数据目录: " + dataDir);

// 清理打包产物，保留数据目录便于排查
try {
  fs.rmSync(outRoot, { recursive: true, force: true });
} catch {
  /* 清理失败不影响结论 */
}

process.exit(fail === 0 ? 0 : 1);
