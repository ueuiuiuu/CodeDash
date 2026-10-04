/**
 * 「便携记录」的领域类型（渲染进程侧）
 *
 * 与 electron/record-store.ts 的结构保持一致 —— 那边在主进程，渲染层 import 不到，
 * 所以这里镜像一份类型；纯展示用的小工具（时长格式、待办状态等）也在这里重实现。
 * 改结构时两处必须同步，与 store/learn-types.ts 的做法一致。
 */

export type TimeOfDay = "早上" | "中午" | "晚上";

/** 时段渲染顺序固定，与 record-store.ts / Java 一致 */
export const TIME_OF_DAY_ORDER: TimeOfDay[] = ["早上", "中午", "晚上"];

export type TimeEntry = {
  classHour: number;
  minutes: number;
  label: string | null;
  content: string;
};

export type RecordDay = {
  /** MM.dd */
  date: string;
  times: Record<string, TimeEntry[]>;
  contents: Record<string, string>;
};

export type RecordDoc = {
  days: RecordDay[];
};

/** 定位一条已有时间块：四元组全等匹配第一条 */
export type TimeEntryTarget = {
  date: string;
  timeOfDay: string;
  classHour: number;
  minutes: number;
  label: string | null;
  content: string;
};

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
  daily: Record<string, number>;
  byTimeOfDay: Record<string, number>;
  byLabel: Record<string, number>;
  totalMinutes: number;
  dayCount: number;
};

export type HeatmapData = Record<string, Record<string, number>>;

export type RecordConfig = {
  recordPath: string;
  quotesPath: string;
  todoPath: string;
  heatmapPath: string;
};

export type RecordSnapshot = {
  config: RecordConfig;
  /** 界面文本（内容行带制表符） */
  text: string;
  doc: RecordDoc;
  stats: RecordStats;
  quotes: string[];
  todos: TodoItem[];
  heatmap: HeatmapData;
  pieColors: string[];
  heatmapColors: string[];
  heatmapLegend: string[];
  today: string;
};

/** 一键生成学习周报的结果（主进程 record-report.ts 产出） */
export type WeeklyReportResult = {
  ok: boolean;
  /** 落盘的 Markdown 文件绝对路径 */
  path?: string;
  /** 生成的 Markdown 正文（前端可直接打开，不必再读一次磁盘） */
  markdown?: string;
  /** 本周区间（yyyy-MM-dd） */
  start?: string;
  end?: string;
  minutes?: number;
  practice?: number;
  /** ok=false 时的原因：empty（本周没有任何数据）/ error */
  reason?: "empty" | "error";
  message?: string;
};

export type EntryUpsertPayload =
  | {
      kind: "time";
      target?: TimeEntryTarget;
      value: { date: string; timeOfDay: string; classHour: number; minutes: number; label?: string | null; content: string };
    }
  | {
      kind: "content";
      target?: ContentTarget;
      value: { date: string; key: string; content: string };
    };

// ============================================================
// 展示用小工具（与 record-store.ts 保持一致）
// ============================================================

/** 分钟数文本：整数补 .0，与 Java 的 double 序列化一致 */
export function formatMinutes(minutes: number): string {
  if (!Number.isFinite(minutes)) return "0.0";
  return Number.isInteger(minutes) ? `${minutes}.0` : String(minutes);
}

/** `12h34m` */
export function formatDuration(minutes: number): string {
  const total = Math.round(minutes);
  return `${Math.floor(total / 60)}h${total % 60}m`;
}

/** `12.3h`，统计图例用 */
export function formatHours(minutes: number): string {
  return `${(minutes / 60).toFixed(1)}h`;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDeadline(value: string): boolean {
  if (!DATE_ONLY_RE.test(String(value ?? "").trim())) return false;
  const [y, m, d] = value.trim().split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** 待办状态文案，天数算法与 Java 一致（向零截断，所以「今天截止」整天成立） */
export function todoStatus(deadline: string, now: Date = new Date()): string {
  if (!isValidDeadline(deadline)) return "日期无效";
  const [y, m, d] = deadline.split("-").map(Number);
  const deadlineMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const days = Math.trunc((deadlineMs - now.getTime()) / 86400000);
  if (days === 0) return "今天截止";
  if (days > 0) return `${days}天后截止`;
  return `已逾期${-days}天`;
}

/** 最近一个未逾期的截止日 */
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

/** 分钟 → 年度热力图档位（阈值同 Java） */
export function heatmapLevel(minutes: number): number {
  const hours = minutes / 60;
  if (minutes <= 0) return 0;
  if (hours >= 8) return 5;
  if (hours >= 5) return 4;
  if (hours >= 3) return 3;
  if (hours >= 1) return 2;
  return 1;
}

/** 按当前小时猜时段，同 Java：5-11 早上，12-17 中午，其余晚上 */
export function guessTimeOfDay(now: Date = new Date()): TimeOfDay {
  const h = now.getHours();
  if (h >= 5 && h <= 11) return "早上";
  if (h >= 12 && h <= 17) return "中午";
  return "晚上";
}

/** MM.dd */
export function todayLabel(now: Date = new Date()): string {
  return `${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`;
}

/** yyyy-MM-dd */
export function todayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** 饼图取色：超出调色板用黄金角生成，同 Java */
export function pieColor(palette: string[], index: number): string {
  if (index < palette.length) return palette[index];
  const hue = ((index * 137.5) % 360 + 360) % 360;
  const sat = Math.min(0.7 + (index % 3) * 0.1, 1);
  const bri = Math.min(0.7 + (index % 5) * 0.06, 1);
  return `hsl(${hue} ${Math.round(sat * 100)}% ${Math.round(bri * 100)}%)`;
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
  return max + 1 > 16 ? 1 : max + 1;
}
