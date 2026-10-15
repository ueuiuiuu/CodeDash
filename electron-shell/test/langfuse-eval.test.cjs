/**
 * 评测引擎测试（规则型算子 / JSON Schema / LLM 输出的解析与归一 / 幂等落分 / 目标构造）
 *
 * 必须用 Electron 跑：引擎依赖 better-sqlite3（Electron ABI）。
 * 脚本自带 esbuild 打包步骤，所以整条命令只有一步。
 *
 * 不联网：所有用例都走纯函数或规则型评测器，LLM 型只测"输出解析"这一段
 * （把假想的模型返回喂给 normalizeLlmOutput），不真的发请求。
 *
 * 用法：npm run test:langfuse-eval
 */

const fs = require("node:fs");
const path = require("node:path");

process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT: " + (err && err.stack ? err.stack : String(err)));
  process.exit(1);
});

const ROOT = path.resolve(__dirname, "..");

const esbuild = require("esbuild");
const outRoot = path.join(ROOT, "node_modules", ".cache", "langfuse-eval-test");
fs.mkdirSync(outRoot, { recursive: true });
// 同时打包引擎与数据层：测试要直接对真实 SQLite 建评测器/写分，
// 所以两边都要能 require。用 outdir（多入口）而不是 outfile。
esbuild.buildSync({
  entryPoints: [
    path.join(ROOT, "electron", "langfuse-eval.ts"),
    path.join(ROOT, "electron", "langfuse-db.ts"),
    path.join(ROOT, "electron", "langfuse-backfill.ts"),
  ],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["better-sqlite3"],
  outdir: outRoot,
  logLevel: "warning",
});

const ev = require(path.join(outRoot, "langfuse-eval.js"));
const repo = require(path.join(outRoot, "langfuse-db.js"));
const bf = require(path.join(outRoot, "langfuse-backfill.js"));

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
/** 断言某段代码抛错，并可选检查错误信息包含某个片段 */
function throws(name, fn, includes) {
  try {
    fn();
    check(name + "（应当抛错但没有）", false);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    check(name, !includes || msg.includes(includes), msg);
  }
}

const dataDir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "lf-eval-data-"));
const dbPath = path.join(dataDir, "langfuse.db");
console.log("=== 评测引擎测试 ===");
console.log("库文件: " + dbPath + "\n");

// ============================================================
console.log("[uuid v5 / 确定性 ID]");
const id1 = ev.uuidV5("hello");
const id2 = ev.uuidV5("hello");
check("同输入同输出（确定性）", id1 === id2 && id1.length === 36);
check("符合 uuid 形态", /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id1), id1);
check("不同输入不同输出", ev.uuidV5("a") !== ev.uuidV5("b"));

const s1 = ev.deterministicScoreId("run-1", "ev:有用性", 0);
const s2 = ev.deterministicScoreId("run-1", "ev:有用性", 0);
const s3 = ev.deterministicScoreId("run-1", "ev:有用性", 1);
check("同 runId/分数名/序号 → 同 ID", s1 === s2);
check("序号不同 → ID 不同", s1 !== s3);

// ============================================================
console.log("\n[规则型评测器：9 种算子]");
const target = {
  input: { question: "1+1=?" },
  output: "答案是 2，这是个基础算术。",
  metadata: { difficulty: "easy", tags: ["math"] },
  toolCalls: ["calculator"],
  name: "回答",
};

const rule = (patch) => ({
  field: "output",
  op: "contains",
  scoreName: "hit",
  dataType: "BOOLEAN",
  ...patch,
});

check(
  "contains 命中",
  ev.evaluateRule(rule({ op: "contains", pattern: "2" }), target)[0].value === 1,
);
check(
  "contains 未命中",
  ev.evaluateRule(rule({ op: "contains", pattern: "99" }), target)[0].value === 0,
);
check(
  "not_contains",
  ev.evaluateRule(rule({ op: "not_contains", pattern: "99" }), target)[0].value === 1,
);
check(
  "regex 命中",
  ev.evaluateRule(rule({ op: "regex", pattern: "^答案是\\s*2" }), target)[0].value === 1,
);
check(
  "not_regex",
  ev.evaluateRule(rule({ op: "not_regex", pattern: "^错误" }), target)[0].value === 1,
);
throws(
  "正则写错时抛错而不是静默判未命中",
  () => ev.evaluateRule(rule({ op: "regex", pattern: "([" }), target),
  "正则",
);
check(
  "equals：字符串相等",
  ev.evaluateRule(rule({ op: "equals", pattern: "答案是 2，这是个基础算术。" }), target)[0].value === 1,
);
check(
  "equals：JSON 按结构比较（键顺序无关）",
  ev.evaluateRule(
    rule({ field: "input", op: "equals", pattern: '{"question":"1+1=?"}' }),
    target,
  )[0].value === 1,
);
check(
  "is_json：对象算合法",
  ev.evaluateRule(rule({ field: "metadata", op: "is_json" }), target)[0].value === 1,
);
check(
  "is_json：纯文本不算",
  ev.evaluateRule(rule({ field: "output", op: "is_json" }), target)[0].value === 0,
);
check(
  "length_gt",
  ev.evaluateRule(rule({ op: "length_gt", threshold: 5 }), target)[0].value === 1,
);
check(
  "length_lt",
  ev.evaluateRule(rule({ op: "length_lt", threshold: 5 }), target)[0].value === 0,
);
check(
  "length：数组按元素数（toolCalls 有 1 项）",
  ev.evaluateRule(rule({ field: "toolCalls", op: "length_gt", threshold: 0 }), target)[0].value === 1,
);
check(
  "json_schema 通过",
  ev.evaluateRule(
    rule({ field: "metadata", op: "json_schema", schema: { type: "object", required: ["difficulty"] } }),
    target,
  )[0].value === 1,
);
check(
  "json_schema 不通过",
  ev.evaluateRule(
    rule({ field: "metadata", op: "json_schema", schema: { type: "object", required: ["missing"] } }),
    target,
  )[0].value === 0,
);
check(
  "ignoreCase 生效",
  ev.evaluateRule(rule({ op: "contains", pattern: "答案是 2，这是个基础算术。", ignoreCase: true }), target)[0]
    .value === 1,
);
check(
  "NUMERIC 类型用 hitValue/missValue",
  ev.evaluateRule(
    rule({ op: "contains", pattern: "2", dataType: "NUMERIC", hitValue: 10, missValue: -1 }),
    target,
  )[0].value === 10,
);
check(
  "CATEGORICAL 类型产出命中/未命中",
  ev.evaluateRule(rule({ op: "contains", pattern: "2", dataType: "CATEGORICAL" }), target)[0]
    .stringValue === "命中",
);
check(
  "comment 里带上判定说明",
  typeof ev.evaluateRule(rule({ op: "contains", pattern: "2" }), target)[0].comment === "string",
);

// ============================================================
console.log("\n[JSON Schema 校验]");
const v = (val, schema) => ev.validateJsonSchema(val, schema);
check("type 匹配", v("x", { type: "string" }) === null);
check("type 不匹配", typeof v(1, { type: "string" }) === "string");
check("integer 接受整数", v(3, { type: "integer" }) === null);
check("integer 拒绝小数", typeof v(3.5, { type: "integer" }) === "string");
check("minimum", v(1, { type: "number", minimum: 2 }) !== null);
check("enum", v("c", { enum: ["a", "b"] }) !== null);
check("required", v({ a: 1 }, { type: "object", required: ["b"] }) !== null);
check("nested properties", v({ a: { b: "x" } }, { properties: { a: { properties: { b: { type: "number" } } } } }) !== null);
check("items", v([1, "x"], { type: "array", items: { type: "number" } }) !== null);
check("maxLength", v("abcd", { type: "string", maxLength: 3 }) !== null);
check("未知关键字不报错", v("x", { whatever: true }) === null);

// ============================================================
console.log("\n[LLM 输出定义 → 模型可见 schema]");
const numericSchema = ev.buildModelFacingSchema({ dataType: "NUMERIC", minValue: 0, maxValue: 5 });
check(
  "字段名用 scoreExplanation 而不是 reasoning（思考型模型会吃掉 reasoning）",
  JSON.stringify(numericSchema.schema).includes("scoreExplanation") &&
    !JSON.stringify(numericSchema.schema).includes("reasoning"),
);
check(
  "数值边界进 schema",
  numericSchema.schema.properties.score.minimum === 0 &&
    numericSchema.schema.properties.score.maximum === 5,
);
const boolSchema = ev.buildModelFacingSchema({ dataType: "BOOLEAN" });
check("布尔 schema 是 boolean", boolSchema.schema.properties.score.type === "boolean");
const catSchema = ev.buildModelFacingSchema({
  dataType: "CATEGORICAL",
  categories: ["优秀", "一般"],
  allowMultiple: false,
});
check("单选分类是 enum 字符串", catSchema.schema.properties.score.enum?.join(",") === "优秀,一般");
const catMulti = ev.buildModelFacingSchema({
  dataType: "CATEGORICAL",
  categories: ["a", "b"],
  allowMultiple: true,
});
check("多选分类是 enum 数组", catMulti.schema.properties.score.type === "array");

// ============================================================
console.log("\n[模型输出 → 分数]");
const numOut = ev.normalizeLlmOutput({ score: 0.8, scoreExplanation: "基本正确" }, { dataType: "NUMERIC" }, "有用性");
check("数值分", numOut[0].value === 0.8 && numOut[0].comment === "基本正确");
check(
  "字符串数字也能解析",
  ev.normalizeLlmOutput({ score: "3" }, { dataType: "NUMERIC" }, "n")[0].value === 3,
);
check(
  "布尔 true → 1",
  ev.normalizeLlmOutput({ score: true }, { dataType: "BOOLEAN" }, "n")[0].value === 1,
);
check(
  "布尔 'true' → 1",
  ev.normalizeLlmOutput({ score: "true" }, { dataType: "BOOLEAN" }, "n")[0].value === 1,
);
check(
  "布尔 false → 0",
  ev.normalizeLlmOutput({ score: false }, { dataType: "BOOLEAN" }, "n")[0].value === 0,
);
const catOut = ev.normalizeLlmOutput({ score: "优秀" }, { dataType: "CATEGORICAL", categories: ["优秀", "一般"] }, "质量");
check("分类单条", catOut.length === 1 && catOut[0].stringValue === "优秀");
const catMultiOut = ev.normalizeLlmOutput(
  { score: ["优秀", "一般"] },
  { dataType: "CATEGORICAL", categories: ["优秀", "一般"], allowMultiple: true },
  "质量",
);
check("分类多选产出多条分", catMultiOut.length === 2);
throws(
  "分类值不在允许集合里要报错",
  () => ev.normalizeLlmOutput({ score: "不存在" }, { dataType: "CATEGORICAL", categories: ["a"] }, "n"),
  "不在允许的取值",
);
throws(
  "数值返回非数字要报错",
  () => ev.normalizeLlmOutput({ score: "abc" }, { dataType: "NUMERIC" }, "n"),
  "不是数字",
);
throws("返回非对象要报错", () => ev.normalizeLlmOutput("plain", { dataType: "BOOLEAN" }, "n"));

// ============================================================
console.log("\n[提示词模板与变量映射]");
const messages = [
  { role: "system", content: "你是裁判。" },
  { role: "user", content: "输入：{{input}}\n输出：{{output}}\n难度：{{meta.difficulty}}" },
];
check(
  "变量名提取",
  ev.promptVariableNames(messages).sort().join(",") === "input,meta.difficulty,output",
);
const compiled = ev.compilePrompt(messages, { input: "A", output: "B", "meta.difficulty": "easy" });
check("compilePrompt 替换", compiled[1].content.includes("A") && compiled[1].content.includes("easy"));
const compiledMissing = ev.compilePrompt(messages, { input: "A" });
check("未提供的变量替换为空串", !compiledMissing[1].content.includes("{{output}}"));

const extracted = ev.extractVariables(
  [
    { templateVariable: "out", sourceField: "output" },
    { templateVariable: "diff", sourceField: "metadata", jsonSelector: "difficulty" },
    { templateVariable: "tag", sourceField: "metadata", jsonSelector: "tags[0]" },
    { templateVariable: "expected", sourceField: "expectedOutput" },
  ],
  { ...target, output: "abc", expectedOutput: "def" },
);
check("整取字段", extracted.out === "abc");
check("jsonSelector 取嵌套", extracted.diff === "easy");
check("jsonSelector 支持数组下标", extracted.tag === "math");
check("expectedOutput 可取", extracted.expected === "def");

// ============================================================
console.log("\n[评测器解析与校验（对真实库）]");
const db = repo.openLangfuseDb(dbPath);

const ruleEvaluator = repo.createEvaluator(db, { name: "含数字", type: "RULE" });
repo.createEvaluatorVersion(db, {
  evaluatorId: ruleEvaluator.id,
  ruleConfig: rule({ op: "contains", pattern: "2", scoreName: "含数字" }),
});
const resolvedRule = ev.resolveEvaluator(db, ruleEvaluator.id);
check("解析规则型评测器", resolvedRule.type === "RULE" && resolvedRule.version === 1);
check("规则型校验通过", ev.validateResolvedEvaluator(resolvedRule) === null);

const noVersion = repo.createEvaluator(db, { name: "没版本", type: "RULE" });
throws("没有版本的评测器无法解析", () => ev.resolveEvaluator(db, noVersion.id), "还没有任何版本");

const llmEvaluator = repo.createEvaluator(db, { name: "有用性", type: "LLM_AS_JUDGE" });
repo.createEvaluatorVersion(db, {
  evaluatorId: llmEvaluator.id,
  promptMessages: [{ role: "user", content: "输出：{{output}}" }],
  outputDefinition: { dataType: "NUMERIC", minValue: 0, maxValue: 1 },
  variableMapping: [{ templateVariable: "output", sourceField: "output" }],
});
const resolvedLlm = ev.resolveEvaluator(db, llmEvaluator.id);
check("解析 LLM 型评测器", resolvedLlm.type === "LLM_AS_JUDGE" && resolvedLlm.outputDefinition.dataType === "NUMERIC");
check("LLM 型校验通过", ev.validateResolvedEvaluator(resolvedLlm) === null);

const badMapping = repo.createEvaluator(db, { name: "缺映射", type: "LLM_AS_JUDGE" });
repo.createEvaluatorVersion(db, {
  evaluatorId: badMapping.id,
  promptMessages: [{ role: "user", content: "输出：{{output}} 期望：{{expected}}" }],
  outputDefinition: { dataType: "BOOLEAN" },
  variableMapping: [{ templateVariable: "output", sourceField: "output" }],
});
const badResolved = ev.resolveEvaluator(db, badMapping.id);
check(
  "提示词变量缺映射时校验报错",
  (ev.validateResolvedEvaluator(badResolved) ?? "").includes("expected"),
);

// ============================================================
console.log("\n[落分与幂等]");
(async () => {
  const run = repo.createRun(db, { kind: "EVAL", status: "RUNNING" });

  const count1 = await ev.runEvaluatorOnTarget({
    db,
    evaluator: resolvedRule,
    target,
    runId: run.id,
    connection: { baseUrl: "unused://", apiKey: "", model: "unused" },
  });
  check("规则型写入 1 条分", count1 === 1);
  const afterFirst = repo.listScores(db, { runId: run.id });
  check("分数行存在", afterFirst.length === 1 && afterFirst[0].name === "含数字");
  check("分数来源标记为 EVAL", afterFirst[0].source === "EVAL");
  check("BOOLEAN 分值为 1", afterFirst[0].value === 1);

  // 同一 runId 再跑一次：确定性 ID 命中主键冲突，走 UPDATE，不应新增行
  await ev.runEvaluatorOnTarget({
    db,
    evaluator: resolvedRule,
    target,
    runId: run.id,
    connection: { baseUrl: "unused://", apiKey: "", model: "unused" },
  });
  check("重复执行不新增分数（幂等）", repo.listScores(db, { runId: run.id }).length === 1);

  // 换一个 runId 应当产生新的一批
  const run2 = repo.createRun(db, { kind: "EVAL", status: "RUNNING" });
  await ev.runEvaluatorOnTarget({
    db,
    evaluator: resolvedRule,
    target,
    runId: run2.id,
    connection: { baseUrl: "unused://", apiKey: "", model: "unused" },
  });
  check("不同 runId 产生独立的一批分", repo.listScores(db, { runId: run2.id }).length === 1);

  // 批量：一个目标 × 两个评测器
  const run3 = repo.createRun(db, { kind: "EVAL", status: "RUNNING" });
  const batch = await ev.evaluateTargets({
    db,
    runId: run3.id,
    evaluators: [resolvedRule, ev.resolveEvaluator(db, ruleEvaluator.id)],
    targets: [target, { ...target, output: "没有数字" }],
    connection: { baseUrl: "unused://", apiKey: "", model: "unused" },
  });
  check("批量执行写入 4 条分（2 目标 × 2 评测器）", batch.scoreCount === 4);
  check("批量执行无失败", batch.failures.length === 0);

  // 失败不中断：一个必然失败的 LLM 型（地址不可达）+ 一个能成功的规则型
  const run4 = repo.createRun(db, { kind: "EVAL", status: "RUNNING" });
  const withFailure = await ev.evaluateTargets({
    db,
    runId: run4.id,
    evaluators: [resolvedLlm, resolvedRule],
    targets: [target],
    connection: { baseUrl: "http://127.0.0.1:1/v1", apiKey: "x", model: "y" },
  });
  check("失败被记录而不是中断整批", withFailure.failures.length === 1 && withFailure.scoreCount === 1);
  check("失败里带评测器名", withFailure.failures[0].scoreName === "有用性");

  // ============================================================
  console.log("\n[从会话构造被评测对象]");
  const traceId = "eval-test-turn-1";
  const sessionId = "eval-test-session";
  repo.upsertTraceWithObservations(
    db,
    {
      id: traceId,
      sessionId,
      workspaceRoot: "D:/proj",
      name: "测试轮次",
      timestamp: Date.now(),
      input: { text: "写一个函数" },
      output: { text: "写好了" },
    },
    [
      { id: "o-root", traceId, type: "AGENT", startTime: 1, endTime: 10, output: { text: "ok" } },
      {
        id: "o-gen",
        traceId,
        parentObservationId: "o-root",
        type: "GENERATION",
        startTime: 2,
        endTime: 8,
        input: { prompt: "p" },
        output: { text: "生成的内容" },
        model: "gpt-4o",
      },
      // 没有输出的工具调用不应成为评测对象
      { id: "o-tool", traceId, parentObservationId: "o-root", type: "TOOL", startTime: 3, endTime: 4 },
    ],
  );

  const turnTargets = ev.buildTargetsFromSession(db, sessionId, "turn");
  check("turn 粒度：每个 trace 一个对象", turnTargets.length === 1 && turnTargets[0].traceId === traceId);
  check("turn 对象的 input/output 已解析", turnTargets[0].output?.text === "写好了");

  const genTargets = ev.buildTargetsFromSession(db, sessionId, "generation");
  check("generation 粒度：只取有输出的模型调用", genTargets.length === 1 && genTargets[0].observationId === "o-gen");

  const bothTargets = ev.buildTargetsFromSession(db, sessionId, "both");
  check("both 粒度：1 + 1 = 2 个对象", bothTargets.length === 2);

  // ============================================================
  console.log("\n[从会话历史构造（无追踪数据的历史对话）]");
  // 这是"评测任意历史 UDASH 对话"的回退路径：追踪采集上线之前的对话没有 trace，
  // 只能从 agent-core 的会话记录里取近似结构。
  const fakeHistory = [
    {
      messages: [
        { role: "user", content: "把 README 里的安装步骤补全" },
        { role: "assistant", content: "我先看一下 README。", reasoning_content: "思考中" },
        { role: "tool", content: "文件内容…", tool_call_id: "t1" },
        { role: "assistant", content: "已补全安装步骤，新增了 3 个命令。" },
      ],
    },
    { messages: [] },
    { messages: [{ role: "assistant", content: "只有一个回复，没有用户消息" }] },
  ];

  const histTurn = ev.buildTargetsFromHistory(fakeHistory, "turn");
  check("turn 粒度：跳过空轮次，得到 2 个对象", histTurn.length === 2, histTurn.length);
  check("input 取该轮第一条 user 消息", histTurn[0].input === "把 README 里的安装步骤补全");
  check(
    "output 拼接该轮所有 assistant 文本",
    String(histTurn[0].output).includes("我先看一下 README") &&
      String(histTurn[0].output).includes("已补全安装步骤"),
  );
  check("tool 消息不进 output", !String(histTurn[0].output).includes("文件内容"));
  check("metadata 标明来源", histTurn[0].metadata.source === "session-history");
  check("没有追踪数据时不编造 traceId", histTurn[0].traceId === null);

  const histGen = ev.buildTargetsFromHistory(fakeHistory, "generation");
  check("generation 粒度：每条有内容的 assistant 各一个", histGen.length === 3, histGen.length);

  const histBoth = ev.buildTargetsFromHistory(fakeHistory, "both");
  check("both 粒度：2 + 3 = 5", histBoth.length === 5, histBoth.length);

  check("非数组输入安全返回空", ev.buildTargetsFromHistory(null, "turn").length === 0);
  check("空历史返回空", ev.buildTargetsFromHistory([], "turn").length === 0);

  // ============================================================
  console.log("\n[追踪数据补建]");
  // 历史会话在追踪采集上线之前就存在，必须能从会话记录重建出来 ——
  // 否则用户点「追踪」只会看到一句报错，等于功能不可用。
  {
    const history = [
      {
        timestamp: 1_700_000_000_000,
        messages: [
          { role: "user", content: "给 README 补安装步骤" },
          {
            role: "assistant",
            content: "我先看一下现有内容。",
            tool_calls: [
              { id: "c1", type: "function", function: { name: "ReadFile", arguments: '{"file_path":"README.md"}' } },
            ],
          },
          { role: "tool", content: "文件内容…", tool_call_id: "c1" },
          { role: "assistant", content: "已补全安装步骤。" },
        ],
      },
      { timestamp: 1_700_000_100_000, messages: [] },
      { timestamp: 1_700_000_200_000, messages: [{ role: "user", content: "再检查一遍" }] },
    ];

    const records = bf.buildBackfillRecords(history, "sess-bf", "D:/proj");
    check("空轮次被跳过", records.skippedTurns === 1, records.skippedTurns);
    check("两轮有效历史 → 两条 trace", records.traces.length === 2, records.traces.length);

    const first = records.traces[0];
    check("trace 的输入是该轮用户消息", first.trace.input.text === "给 README 补安装步骤");
    check("trace 的输出是助手文本汇总", String(first.trace.output.text).includes("已补全安装步骤"));
    check("会话与工作区带上", first.trace.sessionId === "sess-bf" && first.trace.workspaceRoot === "D:/proj");

    const root = first.observations[0];
    check("第一个观测是根 AGENT", root.type === "AGENT" && root.parentObservationId == null);
    check("根观测接手整轮的输入输出", root.input.text === "给 README 补安装步骤");

    const gens = first.observations.filter((o) => o.type === "GENERATION");
    check("每条助手消息一个模型调用观测", gens.length === 2, gens.length);
    const tools = first.observations.filter((o) => o.type === "TOOL");
    check("工具调用单独成观测", tools.length === 1 && tools[0].name === "ReadFile");
    check("工具参数被解析成对象", tools[0].input.file_path === "README.md");
    check("工具观测挂在根下", tools[0].parentObservationId === root.id);

    // 绝不编造数据：历史里没有的字段一律留空
    check("不编造结束时间", first.observations.every((o) => o.endTime === null));
    check("不编造模型名", gens.every((o) => o.model === null));
    check("不编造 token 用量", first.observations.every((o) => o.totalUsage == null));
    check("不编造成本", first.observations.every((o) => o.totalCost == null));
    check(
      "全部标记为合成数据（避免与实测数据混淆）",
      first.observations.every((o) => o.metadata && o.metadata.synthesized === true),
    );

    // 幂等：ID 由会话与轮次确定性派生，重复补建只会覆盖同一批行
    const again = bf.buildBackfillRecords(history, "sess-bf", "D:/proj");
    check("重复补建产生相同的 trace ID", again.traces[0].trace.id === first.trace.id);
    check(
      "重复补建产生相同的观测 ID",
      again.traces[0].observations.map((o) => o.id).join(",") ===
        first.observations.map((o) => o.id).join(","),
    );
    check("不同会话的 ID 不同", bf.backfillTraceId("sess-other", 0) !== bf.backfillTraceId("sess-bf", 0));
    check("同一会话不同轮次的 ID 不同", bf.backfillTraceId("sess-bf", 0) !== bf.backfillTraceId("sess-bf", 1));

    // 落库后能被追踪视图读到
    for (const item of records.traces) {
      repo.upsertTraceWithObservations(db, item.trace, item.observations);
    }
    const fromDb = repo.listTraces(db, { sessionId: "sess-bf", limit: 10 });
    check("补建结果落库后可查", fromDb.length === 2, fromDb.length);
    check(
      "观测数正确",
      repo.listObservations(db, first.trace.id).length === first.observations.length,
    );

    // 只有用户消息、没有助手回复的轮次也要能重建（否则会有会话整轮丢失）
    const onlyUser = bf.buildBackfillRecords(
      [{ timestamp: 1, messages: [{ role: "user", content: "只问了没答" }] }],
      "sess-bf2",
      null,
    );
    check("只有用户消息的轮次也能重建", onlyUser.traces.length === 1);
    check("这种轮次仍然有根观测", onlyUser.traces[0].observations.length === 1);
  }

  db.close();
  console.log("\n结果: " + pass + " 通过, " + fail + " 失败");
  console.log("数据目录: " + dataDir);
  try {
    fs.rmSync(outRoot, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响结论 */
  }
  process.exit(fail === 0 ? 0 : 1);
})();
