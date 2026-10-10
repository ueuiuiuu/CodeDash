/**
 * 「便携记录」数据层 —— QuickRecorder（快捷记录器，Java Swing）的 UDash 移植
 *
 * 与 electron/learn-db.ts 同构：本模块不依赖 electron，路径由调用方注入，便于单测。
 *
 * 为什么用纯文本而不是 SQLite：
 *   QuickRecorder 的正文本来就是一份**结构化纯文本**，格式是它自己定的
 *   （日期行 MM.dd + `早上:/中午:/晚上: 课时[分钟(标签: 内容) …]` + `key: 内容`）。
 *   沿用这套格式意味着：用户已有的 `快捷记录器.txt` 可以直接指过来用，
 *   Java 版和 UDash 能打开同一份文件，左栏「文件夹」树里也能看到它、用 Monaco 编辑。
 *   代价是解析必须对畸形输入足够宽容 —— 所以下面所有 parse 函数都不抛异常。
 *
 * 与 Java 版的行为差异（有意为之，此处集中记录）：
 *   1. 日期行判定用 `^\d{1,2}\.\d{1,2}$`，Java 用 lenient 的 SimpleDateFormat 前缀匹配，
 *      会把 `1.5: 备注` 这种整行误判成日期行。这里收紧，避免误吞正文。
 *   2. Java 的「统计文件」（记录时间统计.txt / 标签时间统计.txt）写出去后从不被读回，
 *      统计每次都由正文现算，所以这里不再产出这两个文件。
 *   3. Java 启动时 `saveStatsData → saveHeatmapData` 会把热力图文件里的历年数据覆盖掉
 *      （只留当年）。这里改成「先读热力图 → 合并当年 → 再写」，历年数据不会丢。
 *   4. 分钟数以 double 序列化，整数补 `.0`（`60` → `60.0`），与 Java 逐字节一致。
 *   5. 视觉上不再沿用 Java 的深色界面与「设置颜色 / 切换风格」：那些配色是随
 *      Java 版一起带过来的，与 CodeDash 其余界面并排会显得是两个程序。
 *      现在页面一律用 CodeDash 的设计令牌（--bg / --fg / --border / --accent …），
 *      随应用主题（深色/浅色/护眼…）一起变。原始配色与 27 种 LookAndFeel 的对应
 *      关系已经不需要保留，`config.json` 里遗留的 theme / colors 字段会被忽略。
 */

import fs from "node:fs";
import path from "node:path";

// ============================================================
// 类型
// ============================================================

export type TimeOfDay = "早上" | "中午" | "晚上";

/** 时段渲染顺序固定，与 Java 的 Arrays.asList("早上","中午","晚上") 一致 */
export const TIME_OF_DAY_ORDER: TimeOfDay[] = ["早上", "中午", "晚上"];

/** 时间块的一条记录：课时 / 时长(分钟) / 标签(可空) / 内容 */
export type TimeEntry = {
  classHour: number;
  minutes: number;
  label: string | null;
  content: string;
};

export type RecordDay = {
  /** MM.dd */
  date: string;
  /** 时段 → 条目列表（只会出现 早上/中午/晚上） */
  times: Record<string, TimeEntry[]>;
  /** 内容块：key → 内容 */
  contents: Record<string, string>;
};

export type RecordDoc = {
  /** 按日期降序（先比月、再比日），与 Java 的 render 顺序一致 */
  days: RecordDay[];
};

/** 定位一条已有时间块（用于改/删）。四元组全等匹配第一条，同 Java 的 getTimeEntryFromLine */
export type TimeEntryTarget = {
  date: string;
  timeOfDay: string;
  classHour: number;
  minutes: number;
  label: string | null;
  content: string;
};

/** 定位一条已有内容块 */
export type ContentTarget = {
  date: string;
  key: string;
};

export type TodoItem = {
  content: string;
  /** yyyy-MM-dd */
  deadline: string;
};

export type RecordStats = {
  /** 日期 → 当天总分钟 */
  daily: Record<string, number>;
  /** 时段 → 累计分钟 */
  byTimeOfDay: Record<string, number>;
  /** 标签 → 累计分钟（未标标签的条目不参与，同 Java 的 labelStats） */
  byLabel: Record<string, number>;
  /** 全部条目分钟总和 */
  totalMinutes: number;
  /** 有记录的天数 */
  dayCount: number;
};

/** 热力图数据：年份 → (MM.dd → 分钟) */
export type HeatmapData = Record<string, Record<string, number>>;

export type RecordConfig = {
  // 存储路径
  recordPath: string;
  quotesPath: string;
  todoPath: string;
  heatmapPath: string;
};

// ============================================================
// 调色板（仅用于统计图表）
// ============================================================
//
// 这一节与「视觉主题」无关，是**数据语义**用的：饼图需要有辨识度的分片色、
// 热力图需要 6 档递进的色阶。页面本身的配色一律走 CodeDash 的设计令牌，
// 不再由便携记录自己维护一套（见文件头说明第 5 条）。

/**
 * 饼图取色，逐色照抄 Java 的 PieChartPanel.getColorForIndex 前 40 个基础色。
 * 超出 40 个索引时 Java 用黄金角生成，这里同样实现。
 */
export const PIE_COLORS: string[] = [
  // 红
  "#FF6384", "#FF9FA4", "#FF6347", "#DC143C",
  // 蓝
  "#36A2EB", "#4682B4", "#6495ED", "#1E90FF",
  // 黄
  "#FFCE56", "#FFD700", "#FFC125", "#EECBAD",
  // 绿
  "#4BC0C0", "#2E8B57", "#3CB371", "#20B2AA",
  // 紫
  "#9966FF", "#8A2BE2", "#9370DB", "#BA55D3",
  // 橙
  "#FF9F40", "#FF8C00", "#FFA500", "#FF7F50",
  // 粉
  "#FFB6C1", "#FF69B4", "#DB7093", "#FF1493",
  // 青
  "#00CED1", "#40E0D0", "#48D1CC", "#7FFFD4",
  // 棕
  "#D2691E", "#B8860B", "#CD853F", "#F4A460",
  // 灰
  "#808080", "#A9A9A9", "#C0C0C0", "#696969",
];

function hsbToHex(hDeg: number, s: number, v: number): string {
  const h = ((hDeg % 360) + 360) % 360 / 60;
  const c = v * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 1) [r, g, b] = [c, x, 0];
  else if (h < 2) [r, g, b] = [x, c, 0];
  else if (h < 3) [r, g, b] = [0, c, x];
  else if (h < 4) [r, g, b] = [0, x, c];
  else if (h < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const to255 = (n: number) => Math.round((n + m) * 255);
  const hex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
  return `#${hex(to255(r))}${hex(to255(g))}${hex(to255(b))}`;
}

export function pieColor(index: number): string {
  if (index < PIE_COLORS.length) return PIE_COLORS[index];
  // 黄金角分布，同 Java
  const hue = (index * 137.5) % 360;
  const sat = 0.7 + (index % 3) * 0.1;
  const bri = 0.7 + (index % 5) * 0.06;
  return hsbToHex(hue, Math.min(sat, 1), Math.min(bri, 1));
}

/** 年度热力图 6 档配色，照抄 Java 的 HEATMAP_COLORS */
export const HEATMAP_COLORS: string[] = [
  "#E6E6E6", // 无记录 (230,230,230)
  "#D2F0D2", // <1h
  "#A0E6A0", // 1-3h
  "#64D264", // 3-5h
  "#32BE32", // 5-8h
  "#00A000", // >8h
];

export const HEATMAP_LEGEND: string[] = ["无记录", "<1小时", "1-3小时", "3-5小时", "5-8小时", ">8小时"];

/** 分钟 → 热力图档位（0=无记录，1..5），阈值同 Java */
export function heatmapLevel(minutes: number): number {
  const hours = minutes / 60;
  if (minutes <= 0) return 0;
  if (hours >= 8) return 5;
  if (hours >= 5) return 4;
  if (hours >= 3) return 3;
  if (hours >= 1) return 2;
  return 1;
}

// ============================================================
// 默认语录 / 待办 / 配置
// ============================================================

export const DEFAULT_QUOTES: string[] = ["欢迎使用快捷记录器", "记录生活的每一个瞬间"];

export function defaultConfig(dir: string): RecordConfig {
  return {
    recordPath: path.join(dir, "便携记录.txt"),
    quotesPath: path.join(dir, "语录.txt"),
    todoPath: path.join(dir, "待办.txt"),
    heatmapPath: path.join(dir, "热力图数据.txt"),
  };
}

// ============================================================
// 文本解析 / 序列化
// ============================================================

/** 日期行：MM.dd（比 Java 的 SimpleDateFormat 前缀匹配更严格，见文件头说明） */
const DATE_LINE_RE = /^\d{1,2}\.\d{1,2}$/;

export function isDateLine(line: string): boolean {
  return DATE_LINE_RE.test(line.trim());
}

/** 日期排序键：月 * 100 + 日。解析失败返回 0 */
function dateSortKey(date: string): number {
  const m = /^(\d{1,2})\.(\d{1,2})$/.exec(date.trim());
  if (!m) return 0;
  return Number(m[1]) * 100 + Number(m[2]);
}

/** 分钟数的文本形式。整数补 .0，与 Java 的 double 序列化一致 */
export function formatMinutes(minutes: number): string {
  if (!Number.isFinite(minutes)) return "0.0";
  return Number.isInteger(minutes) ? `${minutes}.0` : String(minutes);
}

const CLASS_HOUR_RE = /(\d+)\[([^\]]*)\]/g;
const ENTRY_RE = /(\d+(?:\.\d+)?)\(([^)]*)\)/g;

/**
 * 解析 `1[60.0(数学: 第一章) 45.0(英语)]` 形式的时间块内容。
 * 取第一个冒号切分 label / content，与 Java 一致（内容里含冒号会被截断）。
 */
export function parseTimeEntries(rest: string): TimeEntry[] {
  const out: TimeEntry[] = [];
  CLASS_HOUR_RE.lastIndex = 0;
  let group: RegExpExecArray | null;
  while ((group = CLASS_HOUR_RE.exec(rest)) !== null) {
    const classHour = Number(group[1]);
    const inner = group[2] ?? "";
    ENTRY_RE.lastIndex = 0;
    let entry: RegExpExecArray | null;
    while ((entry = ENTRY_RE.exec(inner)) !== null) {
      const minutes = Number(entry[1]);
      const raw = (entry[2] ?? "").trim();
      const colon = raw.indexOf(":");
      let label: string | null = null;
      let content = raw;
      if (colon > 0) {
        label = raw.slice(0, colon).trim() || null;
        content = raw.slice(colon + 1).trim();
      }
      if (!Number.isFinite(minutes) || minutes <= 0) continue;
      out.push({ classHour, minutes, label, content });
    }
  }
  return out;
}

/** 把一段时间的条目按课时分组、课时升序，拼成 Java 的 `1[...] 2[...]` 形式 */
export function serializeTimeEntries(entries: TimeEntry[]): string {
  const groups = new Map<number, TimeEntry[]>();
  for (const e of entries) {
    const list = groups.get(e.classHour);
    if (list) list.push(e);
    else groups.set(e.classHour, [e]);
  }
  const hours = [...groups.keys()].sort((a, b) => a - b);
  return hours
    .map((h) => {
      const items = groups.get(h)!.map((e) => {
        const labelPrefix = e.label ? `${e.label}: ` : "";
        return `${formatMinutes(e.minutes)}(${labelPrefix}${e.content})`;
      });
      return `${h}[${items.join(" ")}]`;
    })
    .join(" ");
}

/**
 * 文本 → 结构化文档。
 * 宽容策略：任何无法归类的行直接丢弃，不抛异常（Java 的 loadData 也是忽略）。
 */
export function parseDoc(text: string): RecordDoc {
  const byDate = new Map<string, RecordDay>();
  let current: RecordDay | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\t/g, "").trim();
    if (!line) continue;

    if (isDateLine(line)) {
      const date = line;
      let day = byDate.get(date);
      if (!day) {
        day = { date, times: {}, contents: {} };
        byDate.set(date, day);
      }
      current = day;
      continue;
    }

    const todMatch = /^(早上|中午|晚上)\s*:(.*)$/.exec(line);
    if (todMatch) {
      if (!current) continue;
      const timeOfDay = todMatch[1];
      const entries = parseTimeEntries(todMatch[2] ?? "");
      const list = current.times[timeOfDay] ?? [];
      current.times[timeOfDay] = list.concat(entries);
      continue;
    }

    const colon = line.indexOf(":");
    if (colon > 0) {
      if (!current) continue;
      const key = line.slice(0, colon).trim();
      const content = line.slice(colon + 1).trim();
      if (!key) continue;
      current.contents[key] = content;
    }
  }

  return { days: sortDays([...byDate.values()]) };
}

/** 日期降序（先月后日） */
export function sortDays(days: RecordDay[]): RecordDay[] {
  return [...days].sort((a, b) => dateSortKey(b.date) - dateSortKey(a.date));
}

/**
 * 结构化文档 → 文本。
 * Java 里文件名与界面的唯一差异是内容行前多一个制表符，所以用一个开关表示。
 */
export function serializeDoc(doc: RecordDoc, opts: { tabContent?: boolean } = {}): string {
  const tab = opts.tabContent ? "\t" : "";
  const chunks: string[] = [];
  for (const day of sortDays(doc.days)) {
    const lines: string[] = [day.date];
    for (const timeOfDay of TIME_OF_DAY_ORDER) {
      const entries = day.times[timeOfDay];
      if (!entries || entries.length === 0) continue;
      const body = serializeTimeEntries(entries);
      lines.push(`${timeOfDay}: ${body}`);
    }
    for (const key of Object.keys(day.contents).sort()) {
      lines.push(`${tab}${key}: ${day.contents[key]}`);
    }
    chunks.push(`${lines.join("\n")}\n`);
  }
  return chunks.join("\n");
}

/** 界面文本（内容行带制表符） */
export function renderText(doc: RecordDoc): string {
  return serializeDoc(doc, { tabContent: true });
}

// ============================================================
// 统计
// ============================================================

export function emptyStats(): RecordStats {
  return { daily: {}, byTimeOfDay: {}, byLabel: {}, totalMinutes: 0, dayCount: 0 };
}

export function computeStats(doc: RecordDoc): RecordStats {
  const stats = emptyStats();
  for (const day of doc.days) {
    let dayTotal = 0;
    for (const timeOfDay of TIME_OF_DAY_ORDER) {
      for (const e of day.times[timeOfDay] ?? []) {
        dayTotal += e.minutes;
        stats.byTimeOfDay[timeOfDay] = (stats.byTimeOfDay[timeOfDay] ?? 0) + e.minutes;
        if (e.label) stats.byLabel[e.label] = (stats.byLabel[e.label] ?? 0) + e.minutes;
      }
    }
    if (dayTotal > 0) {
      stats.daily[day.date] = dayTotal;
      stats.totalMinutes += dayTotal;
      stats.dayCount += 1;
    }
  }
  return stats;
}

/** 便于阅读的 `12h34m`（Java 用 %dh%dm，数值取整） */
export function formatDuration(minutes: number): string {
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h}h${m}m`;
}

// ============================================================
// 文件读写
// ============================================================

function readTextSafe(filePath: string): string {
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch {
    return "";
  }
}

function writeText(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, content, "utf-8");
}

export function readRecordText(config: RecordConfig): string {
  return readTextSafe(config.recordPath);
}

export function loadDoc(config: RecordConfig): RecordDoc {
  return parseDoc(readRecordText(config));
}

// ============================================================
// 配置
// ============================================================

export function loadConfig(configPath: string, dir: string): RecordConfig {
  const fallback = defaultConfig(dir);
  const raw = readTextSafe(configPath);
  if (!raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<RecordConfig>;
    // 早期版本在这里存过 theme / colors（便携记录自己的配色）。现在视觉一律走
    // CodeDash 的设计令牌，这两个字段直接忽略 —— 旧 config.json 不需要迁移也能用。
    return {
      recordPath: str(parsed.recordPath, fallback.recordPath),
      quotesPath: str(parsed.quotesPath, fallback.quotesPath),
      todoPath: str(parsed.todoPath, fallback.todoPath),
      heatmapPath: str(parsed.heatmapPath, fallback.heatmapPath),
    };
  } catch {
    return fallback;
  }
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

export function saveConfig(configPath: string, config: RecordConfig): void {
  writeText(configPath, `${JSON.stringify(config, null, 2)}\n`);
}

// ============================================================
// 热力图
// ============================================================

const HEATMAP_HEADER = "# 热力图数据格式: 年份,月.日,学习分钟数";

export function loadHeatmap(filePath: string): HeatmapData {
  const out: HeatmapData = {};
  const raw = readTextSafe(filePath);
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(",");
    if (parts.length < 3) continue;
    const year = Number(parts[0]);
    const date = parts[1].trim();
    const minutes = Number(parts[2]);
    if (!Number.isFinite(year) || !date || !Number.isFinite(minutes) || minutes <= 0) continue;
    const key = String(year);
    if (!out[key]) out[key] = {};
    out[key][date] = minutes;
  }
  return out;
}

export function saveHeatmap(filePath: string, data: HeatmapData): void {
  const lines: string[] = [HEATMAP_HEADER];
  for (const year of Object.keys(data).sort()) {
    for (const date of Object.keys(data[year]).sort()) {
      const minutes = data[year][date];
      if (minutes > 0) lines.push(`${year},${date},${minutes}`);
    }
  }
  writeText(filePath, `${lines.join("\n")}\n`);
}

/**
 * 把当天的分钟数并入热力图。
 * 注意：正文只有 MM.dd，没有年份，因此一年之后同一天会被覆盖 —— 这是 Java 版
 * 的固有限制（它按写入时的当前年份归类），此处保持同样的语义。
 */
export function mergeHeatmap(config: RecordConfig, stats: RecordStats, year = new Date().getFullYear()): HeatmapData {
  const data = loadHeatmap(config.heatmapPath);
  const key = String(year);
  if (!data[key]) data[key] = {};
  // 本年的日期完全以当前正文为准，避免删掉条目后热力图残留旧值
  const next: Record<string, number> = {};
  for (const [date, minutes] of Object.entries(stats.daily)) {
    if (minutes > 0) next[date] = minutes;
  }
  data[key] = next;
  saveHeatmap(config.heatmapPath, data);
  return data;
}

// ============================================================
// 语录
// ============================================================

export function loadQuotes(config: RecordConfig): string[] {
  if (!fs.existsSync(config.quotesPath)) {
    saveQuotes(config, DEFAULT_QUOTES);
    return [...DEFAULT_QUOTES];
  }
  return readTextSafe(config.quotesPath)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

export function saveQuotes(config: RecordConfig, quotes: string[]): void {
  writeText(config.quotesPath, quotes.length ? `${quotes.join("\n")}\n` : "");
}

// ============================================================
// 待办
// ============================================================

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDeadline(value: string): boolean {
  if (!DATE_ONLY_RE.test(value.trim())) return false;
  const [y, m, d] = value.trim().split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function loadTodos(config: RecordConfig): TodoItem[] {
  const raw = readTextSafe(config.todoPath);
  const out: TodoItem[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf("|");
    if (idx <= 0) continue;
    const content = trimmed.slice(0, idx).trim();
    const deadline = trimmed.slice(idx + 1).trim();
    if (!content || !isValidDeadline(deadline)) continue;
    out.push({ content, deadline });
  }
  return sortTodos(out);
}

export function saveTodos(config: RecordConfig, todos: TodoItem[]): void {
  const body = sortTodos(todos)
    .map((t) => `${t.content}|${t.deadline}`)
    .join("\n");
  writeText(config.todoPath, body ? `${body}\n` : "");
}

/** 按截止日期升序，同 Java 的 todoItems.sort(Comparator.comparing(deadline)) */
export function sortTodos(todos: TodoItem[]): TodoItem[] {
  return [...todos].sort((a, b) => a.deadline.localeCompare(b.deadline));
}

/**
 * 待办状态文案。天数按 Java 的算法：截止日 00:00 与当前时刻之差毫秒数除以一天、
 * 向零截断 —— 所以「今天截止」在当天任何时刻都成立，逾期不足一天也可能显示「已逾期0天」。
 */
export function todoStatus(deadline: string, now: Date = new Date()): string {
  if (!isValidDeadline(deadline)) return "日期无效";
  const [y, m, d] = deadline.split("-").map(Number);
  const deadlineMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const days = Math.trunc((deadlineMs - now.getTime()) / 86400000);
  if (days === 0) return "今天截止";
  if (days > 0) return `${days}天后截止`;
  return `已逾期${-days}天`;
}

/** 最近一个未逾期的截止日；没有返回 null */
export function nearestDeadline(todos: TodoItem[], now: Date = new Date()): { deadline: string; days: number } | null {
  let best: { deadline: string; days: number } | null = null;
  for (const t of todos) {
    if (!isValidDeadline(t.deadline)) continue;
    const [y, m, d] = t.deadline.split("-").map(Number);
    const deadlineMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
    const days = Math.trunc((deadlineMs - now.getTime()) / 86400000);
    if (days < 0) continue;
    if (!best || days < best.days) best = { deadline: t.deadline, days };
  }
  return best;
}

// ============================================================
// 结构化写入（前端对话框与 study 模式工具共用）
// ============================================================

function ensureDay(doc: RecordDoc, date: string): RecordDay {
  let day = doc.days.find((d) => d.date === date);
  if (!day) {
    day = { date, times: {}, contents: {} };
    doc.days.push(day);
  }
  return day;
}

function sameEntry(a: TimeEntry, target: TimeEntryTarget): boolean {
  return (
    a.classHour === target.classHour &&
    Math.abs(a.minutes - target.minutes) < 1e-9 &&
    (a.label ?? null) === (target.label ?? null) &&
    a.content === target.content
  );
}

/** 从文档里剔除空日期 / 空时段，避免序列化出空壳 */
function pruneDoc(doc: RecordDoc): void {
  for (const day of doc.days) {
    for (const timeOfDay of Object.keys(day.times)) {
      const list = day.times[timeOfDay].filter((e) => e.content.trim() || e.minutes > 0);
      if (list.length === 0) delete day.times[timeOfDay];
      else day.times[timeOfDay] = list;
    }
  }
  doc.days = sortDays(doc.days);
}

function removeDayIfEmpty(doc: RecordDoc, date: string): void {
  const day = doc.days.find((d) => d.date === date);
  if (!day) return;
  const hasTimes = Object.values(day.times).some((list) => list.length > 0);
  const hasContents = Object.keys(day.contents).length > 0;
  if (!hasTimes && !hasContents) doc.days = doc.days.filter((d) => d.date !== date);
}

export type TimeEntryInput = {
  classHour: number;
  minutes: number;
  label?: string | null;
  content: string;
};

/**
 * 新增或修改时间块。
 * 传 target 表示改已有条目（先删旧再插新，同 Java 的编辑流程）；不传就是新增。
 * 编辑时如果换了日期/时段，会从原位置删除。
 */
export function upsertTimeEntry(
  doc: RecordDoc,
  date: string,
  timeOfDay: string,
  value: TimeEntryInput,
  target?: TimeEntryTarget,
): void {
  if (target) {
    const fromDay = doc.days.find((d) => d.date === target.date);
    if (fromDay) {
      const list = fromDay.times[target.timeOfDay];
      if (list) {
        const idx = list.findIndex((e) => sameEntry(e, target));
        if (idx >= 0) list.splice(idx, 1);
      }
      removeDayIfEmpty(doc, target.date);
    }
  }
  const day = ensureDay(doc, date);
  const entry: TimeEntry = {
    classHour: value.classHour,
    minutes: value.minutes,
    label: value.label?.trim() ? value.label.trim() : null,
    content: value.content.trim(),
  };
  const list = day.times[timeOfDay] ?? [];
  list.push(entry);
  day.times[timeOfDay] = list;
  pruneDoc(doc);
}

export function deleteTimeEntry(doc: RecordDoc, target: TimeEntryTarget): boolean {
  const day = doc.days.find((d) => d.date === target.date);
  if (!day) return false;
  const list = day.times[target.timeOfDay];
  if (!list) return false;
  const idx = list.findIndex((e) => sameEntry(e, target));
  if (idx < 0) return false;
  list.splice(idx, 1);
  if (list.length === 0) delete day.times[target.timeOfDay];
  removeDayIfEmpty(doc, target.date);
  pruneDoc(doc);
  return true;
}

export function upsertContent(doc: RecordDoc, date: string, key: string, content: string, target?: ContentTarget): void {
  if (target) {
    const fromDay = doc.days.find((d) => d.date === target.date);
    if (fromDay) {
      delete fromDay.contents[target.key];
      removeDayIfEmpty(doc, target.date);
    }
  }
  const day = ensureDay(doc, date);
  day.contents[key.trim()] = content.trim();
  pruneDoc(doc);
}

export function deleteContent(doc: RecordDoc, target: ContentTarget): boolean {
  const day = doc.days.find((d) => d.date === target.date);
  if (!day) return false;
  if (!(target.key in day.contents)) return false;
  delete day.contents[target.key];
  removeDayIfEmpty(doc, target.date);
  pruneDoc(doc);
  return true;
}

/** 当天已用的最大课时 + 1（超过 16 回到 1），同 Java 的默认课时逻辑 */
export function nextClassHour(doc: RecordDoc, date: string): number {
  const day = doc.days.find((d) => d.date === date);
  if (!day) return 1;
  let max = 0;
  for (const list of Object.values(day.times)) {
    for (const e of list) max = Math.max(max, e.classHour);
  }
  if (max === 0) return 1;
  const next = max + 1;
  return next > 16 ? 1 : next;
}

/** 标题栏日期，MM.dd（补零），与 Java 的 DATE_FORMAT 一致 */
export function todayLabel(now: Date = new Date()): string {
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${m}.${d}`;
}

/** 按当前小时猜时段，同 Java 的 getStringJComboBox：5-11 早上，12-17 中午，其余晚上 */
export function guessTimeOfDay(now: Date = new Date()): TimeOfDay {
  const h = now.getHours();
  if (h >= 5 && h <= 11) return "早上";
  if (h >= 12 && h <= 17) return "中午";
  return "晚上";
}

// ============================================================
// 汇总给前端的快照
// ============================================================

export type RecordSnapshot = {
  config: RecordConfig;
  /** 界面文本（内容行带制表符） */
  text: string;
  doc: RecordDoc;
  stats: RecordStats;
  quotes: string[];
  todos: TodoItem[];
  heatmap: HeatmapData;
  /** 图表调色板随快照下发，避免渲染层再维护一份副本 */
  pieColors: string[];
  heatmapColors: string[];
  heatmapLegend: string[];
  today: string;
};

export function snapshot(config: RecordConfig): RecordSnapshot {
  const doc = loadDoc(config);
  return {
    config,
    text: renderText(doc),
    doc,
    stats: computeStats(doc),
    quotes: loadQuotes(config),
    todos: loadTodos(config),
    heatmap: loadHeatmap(config.heatmapPath),
    pieColors: PIE_COLORS,
    heatmapColors: HEATMAP_COLORS,
    heatmapLegend: HEATMAP_LEGEND,
    today: todayLabel(),
  };
}

/** 写回正文并同步热力图 */
export function saveDoc(config: RecordConfig, doc: RecordDoc): void {
  writeText(config.recordPath, serializeDoc(doc, { tabContent: false }));
  mergeHeatmap(config, computeStats(doc));
}
