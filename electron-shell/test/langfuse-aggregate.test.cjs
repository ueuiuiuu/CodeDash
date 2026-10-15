/**
 * 追踪聚合层测试（画布用的 DataPoint 是怎么算出来的）
 *
 * 为什么要单独测：图表画得对不对取决于分桶/求和/分组这些算术；眼睛看图只能发现
 * "图很怪"，发现不了"耗时被求和了""token 被平均了"这类口径错误。
 *
 * 用法：npm run test:langfuse-aggregate
 */

const fs = require("node:fs");
const path = require("node:path");

process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT: " + (err && err.stack ? err.stack : String(err)));
  process.exit(1);
});

const ROOT = path.resolve(__dirname, "..");
const esbuild = require("esbuild");
const outRoot = path.join(ROOT, "node_modules", ".cache", "langfuse-aggregate-test");
fs.mkdirSync(outRoot, { recursive: true });
esbuild.buildSync({
  entryPoints: [path.join(ROOT, "src", "langfuse", "data", "aggregate.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: path.join(outRoot, "aggregate.cjs"),
  logLevel: "warning",
});

const agg = require(path.join(outRoot, "aggregate.cjs"));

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

console.log("=== 追踪聚合层测试 ===\n");

// 构造观测：字段名与数据库列一致（聚合层直接吃 SQLite 行）
//
// 注意 `?? ` 会把显式传入的 null 当成"未提供"。这个 helper 里需要区分
// "没写这个字段"和"写了但值是 null"，所以用 in 判断而不是 ??。
const T0 = Date.parse("2026-10-15T10:00:00.000Z");
function obs(patch) {
  const pick = (key, fallback) => (key in patch ? patch[key] : fallback);
  return {
    id: patch.id ?? Math.random().toString(36).slice(2),
    trace_id: patch.trace_id ?? "t1",
    parent_observation_id: null,
    type: pick("type", "GENERATION"),
    name: pick("name", null),
    level: pick("level", "DEFAULT"),
    status_message: null,
    start_time: pick("start_time", T0),
    end_time: pick("end_time", null),
    completion_start_time: null,
    model: pick("model", "gpt-4o"),
    model_parameters: null,
    input: null,
    output: null,
    metadata: null,
    usage_details: null,
    cost_details: null,
    input_usage: null,
    output_usage: null,
    total_usage: pick("total_usage", null),
    input_cost: null,
    output_cost: null,
    total_cost: pick("total_cost", null),
    tool_definitions: null,
    tool_calls: null,
    tool_call_names: pick("tool_call_names", null),
    created_at: pick("start_time", T0),
  };
}

console.log("[metricOf]");
check("count 恒为 1", agg.metricOf(obs({}), "count") === 1);
check("tokens 取 total_usage", agg.metricOf(obs({ total_usage: 120 }), "tokens") === 120);
check("缺 token 时返回 null（而不是 0）", agg.metricOf(obs({}), "tokens") === null);
check("cost 取 total_cost", agg.metricOf(obs({ total_cost: 0.01 }), "cost") === 0.01);
check(
  "latency 换算成秒",
  agg.metricOf(obs({ start_time: T0, end_time: T0 + 2500 }), "latency") === 2.5,
);
check("没有结束时间时 latency 为 null", agg.metricOf(obs({ end_time: null }), "latency") === null);

console.log("\n[timeSeries：分桶与聚合口径]");
{
  // 同一分钟内的三次模型调用
  const items = [
    obs({ start_time: T0, end_time: T0 + 1000, total_usage: 100, type: "GENERATION" }),
    obs({ start_time: T0 + 10_000, end_time: T0 + 13_000, total_usage: 200, type: "GENERATION" }),
    obs({ start_time: T0 + 20_000, end_time: T0 + 21_000, total_usage: 300, type: "GENERATION" }),
  ];

  const latency = agg.timeSeries(items, { metric: "latency", grainMs: 60_000, group: "none" });
  check("同一分钟归一个桶", latency.length === 1, latency.length);
  check("耗时取平均（1,3,1 秒 → 5/3 秒），不是求和", Math.abs(latency[0].metric - 5 / 3) < 1e-6, latency[0].metric);

  const tokens = agg.timeSeries(items, { metric: "tokens", grainMs: 60_000, group: "none" });
  check("token 取求和（100+200+300）", tokens[0].metric === 600, tokens[0].metric);

  const count = agg.timeSeries(items, { metric: "count", grainMs: 60_000, group: "none" });
  check("count 为条数", count[0].metric === 3);

  check("time_dimension 是 ISO 字符串", typeof tokens[0].time_dimension === "string" && tokens[0].time_dimension.includes("T"));
  check("group=none 时 dimension 为 undefined", tokens[0].dimension === undefined);

  // 跨桶 + 排序
  const spread = [
    obs({ start_time: T0 + 120_000, end_time: T0 + 121_000, type: "GENERATION" }),
    obs({ start_time: T0, end_time: T0 + 1000, type: "GENERATION" }),
  ];
  const sorted = agg.timeSeries(spread, { metric: "latency", grainMs: 60_000, group: "none" });
  check("跨桶分成 2 个点", sorted.length === 2);
  check(
    "按时间升序（图表 X 轴才不会错乱）",
    String(sorted[0].time_dimension) < String(sorted[1].time_dimension),
  );

  // 分组
  const grouped = agg.timeSeries(
    [
      obs({ start_time: T0, end_time: T0 + 1000, type: "GENERATION" }),
      obs({ start_time: T0 + 1000, end_time: T0 + 3000, type: "TOOL" }),
    ],
    { metric: "latency", grainMs: 60_000, group: "type" },
  );
  check("按类型分出两条线", grouped.length === 2);
  check(
    "各自独立取平均",
    grouped.find((p) => p.dimension === "GENERATION").metric === 1 &&
      grouped.find((p) => p.dimension === "TOOL").metric === 2,
  );

  // 缺值跳过而不是记 0
  const withNull = agg.timeSeries(
    [obs({ start_time: T0, end_time: T0 + 1000 }), obs({ start_time: T0 + 1000, end_time: null })],
    { metric: "latency", grainMs: 60_000, group: "none" },
  );
  check("缺耗时的观测被跳过（不记 0，否则均值被拉低）", withNull[0].metric === 1, withNull[0].metric);
}

console.log("\n[categorical：分类分布]");
{
  const items = [
    obs({ type: "GENERATION", model: "gpt-4o" }),
    obs({ type: "GENERATION", model: "gpt-4o" }),
    obs({ type: "TOOL", model: null }),
    obs({ type: "TOOL", model: null }),
    obs({ type: "TOOL", model: null }),
  ];

  const byType = agg.categorical(items, "type");
  check("类型计数", byType.find((p) => p.dimension === "TOOL").metric === 3);
  check("按数量降序（排行榜才好看）", byType[0].dimension === "TOOL");
  check("分类图没有 time_dimension", byType[0].time_dimension === undefined);

  const byModel = agg.categorical(items, "model");
  check("模型计数", byModel.find((p) => p.dimension === "gpt-4o").metric === 2);
  check("模型为空的不计入（而不是记成「null」）", byModel.length === 1, byModel.length);

  const withTools = [
    obs({ type: "TOOL", name: "read_file", tool_call_names: JSON.stringify(["read_file"]) }),
    obs({ type: "TOOL", name: "grep", tool_call_names: JSON.stringify(["grep", "read_file"]) }),
  ];
  const byTool = agg.categorical(withTools, "tool");
  check("一次调用挂多个工具名时逐个计数", byTool.find((p) => p.dimension === "read_file").metric === 2);
  check("工具排行包含另一个工具", byTool.find((p) => p.dimension === "grep").metric === 1);

  const brokenJson = agg.categorical(
    [obs({ type: "TOOL", name: "fallback", tool_call_names: "{坏的" })],
    "tool",
  );
  check("工具名 JSON 坏掉时回退用 name", brokenJson[0].dimension === "fallback");

  const withLevels = agg.categorical(
    [obs({ level: "ERROR" }), obs({ level: "DEFAULT" }), obs({ level: "ERROR" })],
    "level",
  );
  check("级别计数", withLevels.find((p) => p.dimension === "ERROR").metric === 2);
}

console.log("\n[overviewOf：概览数字]");
{
  const items = [
    obs({ start_time: T0, end_time: T0 + 1000, total_usage: 100, total_cost: 0.01 }),
    obs({ start_time: T0 + 5000, end_time: T0 + 9000, total_usage: 50, total_cost: 0.005, type: "TOOL" }),
    obs({ start_time: T0 + 2000, end_time: T0 + 3000, type: "GENERATION", level: "ERROR" }),
  ];
  const o = agg.overviewOf(items, 2);
  check("trace 数与观测数", o.traceCount === 2 && o.observationCount === 3);
  check("模型调用数", o.generationCount === 2);
  check("工具数", o.toolCount === 1);
  check("错误数", o.errorCount === 1);
  check("token 求和", o.totalTokens === 150);
  check("成本求和（浮点）", Math.abs(o.totalCost - 0.015) < 1e-9);
  check("墙钟跨度取最早开始到最晚结束（9 秒）", o.wallClockSeconds === 9, o.wallClockSeconds);

  const empty = agg.overviewOf([], 0);
  check("空集合不产生 NaN", empty.wallClockSeconds === null && empty.totalTokens === 0);
}

console.log("\n结果: " + pass + " 通过, " + fail + " 失败");
try {
  fs.rmSync(outRoot, { recursive: true, force: true });
} catch {
  /* 清理失败不影响结论 */
}
process.exit(fail === 0 ? 0 : 1);
