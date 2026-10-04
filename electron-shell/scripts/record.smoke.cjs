/**
 * 「便携记录 + 学习周报」数据层冒烟测试
 *
 *   node scripts/record.smoke.cjs
 *
 * electron/record-store.ts 与 electron/record-report.ts 都不依赖 electron，
 * 所以这里用 typescript 的 transpileModule 就地编译成 CommonJS 后直接 require，
 * 不需要先跑完整构建。
 *
 * 覆盖：
 *   record-store —— Java 兼容格式的解析/序列化往返、时间块与内容块的增删改、统计、
 *                   待办、语录、热力图（含保留历年数据）、配置往返、畸形输入不抛异常
 *   record-report —— 周区间计算、周报的每个小节、与上周的对比、空数据的判定
 *
 * 改这两个模块的格式约定时，这里会先炸 —— 也就顺手当回归测试用。
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");

/** 把 TS 源码就地转成 CommonJS 并写进临时目录（保留相对 import 结构） */
function transpileTo(tmpDir, srcFile) {
  const code = fs.readFileSync(srcFile, "utf-8");
  const { outputText, diagnostics } = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      // 源码用的是 `import path from "node:path"` 默认导入，
      // 不开 esModuleInterop 编译出来的 `.default` 是 undefined
      esModuleInterop: true,
    },
    reportDiagnostics: true,
    fileName: srcFile,
  });
  const errors = (diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errors.length > 0) {
    throw new Error(`${path.basename(srcFile)} 编译失败：${ts.flattenDiagnosticMessageText(errors[0].messageText, " ")}`);
  }
  const out = path.join(tmpDir, path.basename(srcFile).replace(/\.ts$/, ".js"));
  fs.writeFileSync(out, outputText, "utf-8");
  return out;
}

const electronDir = path.join(__dirname, "..", "electron");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rec-smoke-"));
let R;
let REPORT;
try {
  transpileTo(tmpDir, path.join(electronDir, "record-store.ts"));
  const reportEntry = transpileTo(tmpDir, path.join(electronDir, "record-report.ts"));
  R = require(path.join(tmpDir, "record-store.js"));
  REPORT = require(reportEntry);
} catch (e) {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.error(e.message);
  process.exit(1);
}

let failed = 0;
function eq(name, actual, expected) {
  const a = typeof actual === "string" ? actual : JSON.stringify(actual);
  const e = typeof expected === "string" ? expected : JSON.stringify(expected);
  if (a !== e) {
    failed++;
    console.log(`FAIL ${name}\n  actual  = ${JSON.stringify(a)}\n  expected= ${JSON.stringify(e)}`);
  } else {
    console.log(`ok   ${name}`);
  }
}
function has(name, haystack, needle) {
  if (haystack.includes(needle)) {
    console.log(`ok   ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}\n  未找到 = ${JSON.stringify(needle)}\n  实际内容 = ${JSON.stringify(haystack.slice(0, 1200))}`);
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rec-"));
const cfgPath = path.join(dir, "config.json");
const cfg = R.defaultConfig(dir);
R.saveConfig(cfgPath, cfg);

// ============================================================
// 一、record-store：解析 / 序列化
// ============================================================

const javaText = [
  "10.04",
  "早上: 1[60.0(数学: 第一章) 45.0(英语)]",
  "\t备注: 今天状态不错",
  "",
  "10.03",
  "晚上: 2[90.0(物理)]",
].join("\n");
const doc = R.parseDoc(javaText);
eq("解析：日期数", doc.days.length, 2);
eq("解析：日期顺序（降序）", doc.days.map((d) => d.date), ["10.04", "10.03"]);
eq("解析：早上条目数", doc.days[0].times["早上"].length, 2);
eq("解析：标签", doc.days[0].times["早上"][0].label, "数学");
eq("解析：内容（冒号后不截断）", doc.days[0].times["早上"][0].content, "第一章");
eq("解析：内容块", doc.days[0].contents["备注"], "今天状态不错");

const rendered = R.renderText(doc);
eq(
  "序列化：界面文本",
  rendered,
  ["10.04", "早上: 1[60.0(数学: 第一章) 45.0(英语)]", "\t备注: 今天状态不错", "", "10.03", "晚上: 2[90.0(物理)]", ""].join("\n"),
);
eq("序列化：落盘文本不带 tab", R.serializeDoc(doc).includes("\t"), false);
eq("往返后结构一致", R.renderText(R.parseDoc(rendered)), rendered);

// ============================================================
// 二、record-store：统计
// ============================================================

const stats = R.computeStats(doc);
eq("统计：总分钟", stats.totalMinutes, 195);
eq("统计：有记录天数", stats.dayCount, 2);
eq("统计：早上累计", stats.byTimeOfDay["早上"], 105);
// 只有 `label: 内容` 形式才算标签；`45.0(英语)` 是纯内容，同 Java
eq("统计：标签累计", stats.byLabel, { 数学: 60 });
eq("格式化分钟：整数补 .0", R.formatMinutes(60), "60.0");
eq("格式化时长", R.formatDuration(105), "1h45m");

// ============================================================
// 三、record-store：时间块 / 内容块 增删改
// ============================================================

const doc2 = R.parseDoc(javaText);
R.upsertTimeEntry(doc2, "10.04", "中午", { classHour: 3, minutes: 30, label: "化学", content: "第二章" });
eq("新增时间块", R.parseDoc(R.serializeDoc(doc2)).days.find((d) => d.date === "10.04").times["中午"].length, 1);

R.upsertTimeEntry(
  doc2,
  "10.04",
  "早上",
  { classHour: 1, minutes: 60, label: "数学", content: "第一章（已修订）" },
  { date: "10.04", timeOfDay: "早上", classHour: 1, minutes: 60, label: "数学", content: "第一章" },
);
const edited = R.parseDoc(R.serializeDoc(doc2));
// Java 的编辑流程是 removeTimeEntry → addTimeEntry，所以改完会追加到该时段末尾
eq(
  "修改时间块：旧条目已移除",
  edited.days.find((d) => d.date === "10.04").times["早上"].some((e) => e.content === "第一章"),
  false,
);
eq("修改时间块：新条目在末尾", edited.days.find((d) => d.date === "10.04").times["早上"][1].content, "第一章（已修订）");
eq("修改时间块：未新增重复", edited.days.find((d) => d.date === "10.04").times["早上"].length, 2);

const okDel = R.deleteTimeEntry(doc2, {
  date: "10.03",
  timeOfDay: "晚上",
  classHour: 2,
  minutes: 90,
  label: null,
  content: "物理",
});
eq("删除时间块：返回 true", okDel, true);
eq("删除时间块：空日期被清理", R.parseDoc(R.serializeDoc(doc2)).days.some((d) => d.date === "10.03"), false);

const doc3 = R.parseDoc(javaText);
R.upsertContent(doc3, "10.04", "备注", "改过了");
eq("修改内容块", R.parseDoc(R.serializeDoc(doc3)).days[0].contents["备注"], "改过了");
eq("删除内容块", R.deleteContent(doc3, { date: "10.04", key: "备注" }), true);
eq("删除后 key 消失", "备注" in R.parseDoc(R.serializeDoc(doc3)).days[0].contents, false);

eq("课时推断：空文档取 1", R.nextClassHour(R.parseDoc(""), "10.04"), 1);
eq("课时推断：超过 16 回到 1", R.nextClassHour(R.parseDoc(["10.04", "早上: 1[10.0(a)] 16[10.0(b)]"].join("\n")), "10.04"), 1);

// ============================================================
// 四、record-store：待办 / 语录 / 热力图 / 配置
// ============================================================

const cfg2 = { ...cfg, todoPath: path.join(dir, "待办.txt") };
R.saveTodos(cfg2, [
  { content: "写作业", deadline: "2030-01-02" },
  { content: "复习", deadline: "2030-01-01" },
]);
eq("待办：按截止日升序", R.loadTodos(cfg2).map((t) => t.content), ["复习", "写作业"]);
eq("待办：格式", fs.readFileSync(cfg2.todoPath, "utf-8"), "复习|2030-01-01\n写作业|2030-01-02\n");
eq("待办：文件不存在时为空", R.loadTodos({ ...cfg2, todoPath: path.join(dir, "bad.txt") }).length, 0);
fs.writeFileSync(cfg2.todoPath, "坏行没有分隔符\n好的|2030-01-01\n坏的|不是日期\n", "utf-8");
eq("待办：混合输入只留合法行", R.loadTodos(cfg2).map((t) => t.content), ["好的"]);
eq("待办状态：今天截止", R.todoStatus("2030-01-01", new Date(2030, 0, 1, 23, 59)), "今天截止");
// Java 按「截止日 00:00 − 当前时刻」向零截断，所以不足三天也会显示 2 天
eq("待办状态：未来（向零截断）", R.todoStatus("2030-01-04", new Date(2030, 0, 1, 12, 0)), "2天后截止");
eq("待办状态：逾期", R.todoStatus("2029-12-30", new Date(2030, 0, 1, 12, 0)), "已逾期2天");

const cfg3 = { ...cfg, quotesPath: path.join(dir, "语录.txt") };
eq("语录：首次读取写入默认值", R.loadQuotes(cfg3), R.DEFAULT_QUOTES);
R.saveQuotes(cfg3, ["a", "b"]);
eq("语录：保存后读取", R.loadQuotes(cfg3), ["a", "b"]);

const cfg4 = { ...cfg, heatmapPath: path.join(dir, "热力图数据.txt") };
fs.writeFileSync(cfg4.heatmapPath, "# header\n2024,10.04,120\n", "utf-8");
R.mergeHeatmap(cfg4, R.computeStats(doc), 2030);
const hmText = fs.readFileSync(cfg4.heatmapPath, "utf-8");
eq("热力图：保留 2024", hmText.includes("2024,10.04,120"), true);
eq("热力图：写入 2030 当天", hmText.includes("2030,10.04,105"), true);
eq("热力图：档位", [0, 30, 120, 200, 400, 500].map(R.heatmapLevel), [0, 1, 2, 3, 4, 5]);

// 旧 config.json 里带过 theme / colors（便携记录自己的配色），现在应当被忽略且不报错
fs.writeFileSync(
  cfgPath,
  JSON.stringify({ ...cfg, theme: "sakura", colors: { backgroundColor: "#33222A" } }, null, 2),
  "utf-8",
);
const loaded = R.loadConfig(cfgPath, dir);
eq("配置：忽略遗留的 theme 字段", loaded.theme, undefined);
eq("配置：忽略遗留的 colors 字段", loaded.colors, undefined);
eq("配置：四个路径仍然读出来", path.isAbsolute(loaded.recordPath), true);
eq("配置：路径缺失时回落到默认值", R.loadConfig(path.join(dir, "nope.json"), dir).recordPath, cfg.recordPath);

const snap = R.snapshot(cfg4);
eq("快照：含正文文本", typeof snap.text, "string");
eq("快照：含待办", Array.isArray(snap.todos), true);
eq("快照：不再下发 themes", "themes" in snap, false);
eq("快照：颜色档位 6 个", snap.heatmapColors.length, 6);

R.saveDoc(cfg, doc);
eq("saveDoc：落盘不带 tab", fs.readFileSync(cfg.recordPath, "utf-8").includes("\t"), false);
eq("saveDoc：落盘可再次解析", R.parseDoc(fs.readFileSync(cfg.recordPath, "utf-8")).days.length, 2);

try {
  R.parseDoc("随便\n乱写\n: 没有 key\n10.04\n早上: 1[abc]\n晚上: 1[(x)]\n\t\t\n\n====\n10.99\n");
  R.computeStats(R.parseDoc(""));
  eq("畸形输入不抛异常", true, true);
} catch (e) {
  failed++;
  console.log("FAIL 畸形输入抛异常: " + e.message);
}

// ============================================================
// 五、record-report：周区间
// ============================================================

// 2026-10-04 是周日，所以它所在的这一周是 09-28(一) ~ 10-04(日)
const week = REPORT.weekRange(0, new Date(2026, 9, 4, 15, 0));
eq("周区间：周一~周日", [week.start, week.end], ["2026-09-28", "2026-10-04"]);
eq("周区间：正好 7 天", week.days.length, 7);
eq("周区间：跨月边界正确", week.days[5], "2026-10-03");
const prevWeek = REPORT.weekRange(-1, new Date(2026, 9, 4, 15, 0));
eq("上周区间", [prevWeek.start, prevWeek.end], ["2026-09-21", "2026-09-27"]);
eq("周区间：周中也归到同一周", REPORT.weekRange(0, new Date(2026, 9, 1, 9, 0)).start, "2026-09-28");
eq("周区间：跨年那一周", REPORT.weekRange(0, new Date(2027, 0, 1, 9, 0)).start, "2026-12-28");
eq("日期换算：iso → MM.dd", REPORT.isoToMd("2026-10-04"), "10.04");
eq("周报文件名", REPORT.reportFileName(week), "学习周报 2026-09-28 ~ 2026-10-04.md");

// ============================================================
// 六、record-report：周报内容
// ============================================================

// 本周两条（10.01 / 09.29），上周一条（09.24）—— 日期行只有 MM.dd，按月.日归周
const reportDoc = R.parseDoc(
  [
    "10.01",
    "早上: 1[120.0(数学: 第一章)]",
    "",
    "09.29",
    "晚上: 1[60.0(英语)]",
    "",
    "09.24",
    "早上: 1[30.0(语文)]",
  ].join("\n"),
);

const report = REPORT.buildWeeklyReport({
  doc: reportDoc,
  todos: [{ content: "交作业", deadline: "2026-10-06" }],
  practice: {
    byDate: {
      "2026-10-01": { correct: 3, wrong: 1 },
      "2026-09-29": { correct: 2, wrong: 0 },
    },
    created: 2,
  },
  prevPractice: { byDate: { "2026-09-24": { correct: 1, wrong: 1 } }, created: 1 },
  range: week,
  prevRange: prevWeek,
  generatedAt: new Date(2026, 9, 4, 15, 0),
});

const md = report.markdown;
eq("周报：判定有数据", report.hasData, true);
eq("周报：总时长", report.minutes, 180);
eq("周报：做题数", report.practice, 6);
has("周报：标题含区间", md, "# 学习周报 2026-09-28 ~ 2026-10-04");
has("周报：总览列了学习时长与上周对比", md, "| 学习时长 | 3h0m | 0h30m | +2h30m |");
has("周报：总览有记录天数", md, "| 有记录天数 | 2 天 | 1 天 | +1 天 |");
has("周报：总览日均时长", md, "| 日均时长 | 1h30m | 0h30m | +1h0m |");
has("周报：总览做题数", md, "| 做题数 | 6 | 2 | +4 |");
has("周报：总览正确率", md, "| 正确率 | 83.3% | 50.0% | +33.3 个百分点 |");
has("周报：总览新增题目", md, "| 新增题目 | 2 | 1 | +1 |");
has("周报：每日明细有 10.01 那行", md, "| 10.01 | 周四 | 2h0m | 4 | 数学（2h0m） |");
has("周报：每日明细空白天给横杠", md, "| 09.30 | 周三 | — | — | — |");
has("周报：时段分布", md, "**早上**：2h0m（66.7%）");
has("周报：时段分布含晚上", md, "**晚上**：1h0m（33.3%）");
has("周报：标签投入表头", md, "| 标签 | 时长 | 占比 |");
// 只有 `label: 内容` 才算标签：`60.0(英语)` 是纯内容，所以它不进标签表
has("周报：标签投入只算带标签的记录", md, "| 数学 | 2h0m | 100.0% |");
has("周报：无标签的时长单独说明", md, "> 另有 1h0m 的记录没有标签，未计入上表。");
has("周报：本周记录列出条目", md, "- 早上　2h0m（课时 1）**数学**：第一章");
has("周报：待办状态按生成时间算", md, "| 1 | 交作业 | 2026-10-06 | 1天后截止 |");
eq("周报：结尾只有一个换行", md.endsWith("\n") && !md.endsWith("\n\n"), true);

// 上周那条（09.24）只应出现在"上周"的对比里，不能混进本周明细
eq("周报：上周条目不进本周明细", md.includes("09.24 | 周六"), false);

// 完全没有数据：必须拒绝生成文件
const emptyDoc = R.parseDoc("");
const emptyReport = REPORT.buildWeeklyReport({
  doc: emptyDoc,
  todos: [],
  practice: REPORT.emptyPractice(),
  prevPractice: { byDate: {}, created: 0 },
  range: week,
  prevRange: prevWeek,
  generatedAt: new Date(2026, 9, 4, 15, 0),
});
eq("周报：空数据判定为无内容", emptyReport.hasData, false);
has("周报：空数据也给出说明", emptyReport.markdown, "本周没有记录任何学习时长");

// 只有练习记录、没有时长，也算有数据
const practiceOnly = REPORT.buildWeeklyReport({
  doc: emptyDoc,
  todos: [],
  practice: { byDate: { "2026-10-02": { correct: 5, wrong: 5 } }, created: 0 },
  prevPractice: { byDate: {}, created: 0 },
  range: week,
  prevRange: prevWeek,
  generatedAt: new Date(2026, 9, 4, 15, 0),
});
eq("周报：只有练习也算有数据", practiceOnly.hasData, true);
has("周报：无时长时的正确率", practiceOnly.markdown, "| 正确率 | 50.0% | — | — |");

// 模板里的 `|` 不能破坏表格（待办内容里带竖线）
const pipeDoc = REPORT.buildWeeklyReport({
  doc: reportDoc,
  todos: [{ content: "数学|英语 都复习", deadline: "2026-10-06" }],
  practice: { byDate: {}, created: 0 },
  prevPractice: { byDate: {}, created: 0 },
  range: week,
  prevRange: prevWeek,
  generatedAt: new Date(2026, 9, 4, 15, 0),
});
has("周报：待办内容里的竖线被转义", pipeDoc.markdown, "数学\\|英语 都复习");

fs.rmSync(tmpDir, { recursive: true, force: true });
fs.rmSync(dir, { recursive: true, force: true });

console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
