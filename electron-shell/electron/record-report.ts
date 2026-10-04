/**
 * 「学习周报」生成器
 *
 * 纯函数模块：不依赖 electron，输入「便携记录正文 + 题库练习数据」，输出 Markdown。
 * 这样它既能被主进程的 IPC handler 调用，也能被 scripts/record-report.smoke.cjs 直接测。
 *
 * 数据来自两处，这是刻意的：
 *   - 便携记录（record-store）：按标签/时段累计的**学习时长**
 *   - 题库（learn-db）：按日期累计的**做题量**与正确率
 * 单看任何一边都答不出「这周投入多少、效果如何」，所以周报把两者并排放在总览里，
 * 并且都给出与上周的对比 —— 没有对比的数字读不出趋势。
 *
 * 日期对齐的固有约束：便携记录的日期行只有 MM.dd，没有年份（QuickRecorder 的格式
 * 就是这样）。所以周报是按「月.日」去匹配记录条目的。跨年那一周（12.29–01.04）里，
 * 同月同日的旧年份条目会被一并算进来 —— 这是 Java 版就有的限制，此处保持同语义，
 * 不额外发明年份推断。
 */

import {
  computeStats,
  formatDuration,
  sortDays,
  TIME_OF_DAY_ORDER,
  todoStatus,
  type RecordDoc,
  type RecordDay,
  type RecordStats,
  type TodoItem,
} from "./record-store";

// ============================================================
// 日期区间
// ============================================================

export type WeekRange = {
  /** 周一，yyyy-MM-dd */
  start: string;
  /** 周日，yyyy-MM-dd */
  end: string;
  /** 区间内每一天，周一 → 周日 */
  days: string[];
};

/** yyyy-MM-dd（本地时区，不用 toISOString 以免被 UTC 偏移推错一天） */
export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** yyyy-MM-dd → MM.dd（便携记录的日期行格式） */
export function isoToMd(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${m}.${d}`;
}

/**
 * 取某一周的周一~周日。以周一为一周之首（中文习惯）。
 * offsetWeeks=0 是本周，-1 是上周。
 */
export function weekRange(offsetWeeks = 0, now = new Date()): WeekRange {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dow = (base.getDay() + 6) % 7; // 0 = 周一
  const monday = new Date(base);
  monday.setDate(base.getDate() - dow + offsetWeeks * 7);

  const days: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    days.push(isoDate(d));
  }
  return { start: days[0], end: days[6], days };
}

const WEEKDAY_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

// ============================================================
// 练习数据
// ============================================================

export type DayPractice = { correct: number; wrong: number };

export type PracticeStats = {
  /** yyyy-MM-dd → 当天对错数 */
  byDate: Record<string, DayPractice>;
  /** 本周新增题目数 */
  created: number;
};

export function emptyPractice(): PracticeStats {
  return { byDate: {}, created: 0 };
}

type Totals = {
  minutes: number;
  days: number;
  avgMinutes: number;
  practice: number;
  correct: number;
  accuracy: number | null;
  created: number;
};

function totalsOf(stats: RecordStats, practice: PracticeStats): Totals {
  let p = 0;
  let c = 0;
  for (const v of Object.values(practice.byDate)) {
    p += v.correct + v.wrong;
    c += v.correct;
  }
  return {
    minutes: stats.totalMinutes,
    days: stats.dayCount,
    avgMinutes: stats.dayCount > 0 ? stats.totalMinutes / stats.dayCount : 0,
    practice: p,
    correct: c,
    accuracy: p > 0 ? (c / p) * 100 : null,
    created: practice.created,
  };
}

// ============================================================
// 文案小工具
// ============================================================

function pct(part: number, whole: number): string {
  if (whole <= 0) return "0.0%";
  return `${((part / whole) * 100).toFixed(1)}%`;
}

/** 时长差值，带 +/- 号 */
function deltaDuration(now: number, prev: number): string {
  const diff = now - prev;
  if (Math.abs(diff) < 0.5) return "持平";
  return `${diff > 0 ? "+" : "−"}${formatDuration(Math.abs(diff))}`;
}

function deltaNumber(now: number, prev: number, unit = ""): string {
  const diff = now - prev;
  if (diff === 0) return "持平";
  return `${diff > 0 ? "+" : "−"}${Math.abs(diff)}${unit}`;
}

/** 表格单元格里的竖线会破坏 Markdown 表格，统一转义 */
function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function accuracyText(accuracy: number | null): string {
  return accuracy === null ? "—" : `${accuracy.toFixed(1)}%`;
}

// ============================================================
// 明细
// ============================================================

function entryLine(e: { classHour: number; minutes: number; label: string | null; content: string }): string {
  const label = e.label ? `**${e.label}**：` : "";
  return `${formatDuration(e.minutes)}（课时 ${e.classHour}）${label}${e.content}`;
}

function dayDetail(day: RecordDay): string[] {
  const lines: string[] = [];
  for (const tod of TIME_OF_DAY_ORDER) {
    for (const e of day.times[tod] ?? []) {
      lines.push(`- ${tod}　${entryLine(e)}`);
    }
  }
  for (const [key, content] of Object.entries(day.contents).sort()) {
    lines.push(`- 备注　**${key}**：${content}`);
  }
  return lines;
}

function dayMinutes(day: RecordDay): number {
  let total = 0;
  for (const tod of TIME_OF_DAY_ORDER) {
    for (const e of day.times[tod] ?? []) total += e.minutes;
  }
  return total;
}

// ============================================================
// 主入口
// ============================================================

export type WeeklyReportInput = {
  doc: RecordDoc;
  todos: TodoItem[];
  /** 本周练习数据 */
  practice: PracticeStats;
  /** 上周练习数据（用于对比） */
  prevPractice: PracticeStats;
  range: WeekRange;
  prevRange: WeekRange;
  generatedAt?: Date;
};

export type WeeklyReport = {
  markdown: string;
  /** 本周是否值得一提（至少有一条时间块或一次练习）。false 时调用方应拒绝生成文件。 */
  hasData: boolean;
  minutes: number;
  practice: number;
};

export function buildWeeklyReport(input: WeeklyReportInput): WeeklyReport {
  const { doc, todos, practice, prevPractice, range, prevRange } = input;
  const generatedAt = input.generatedAt ?? new Date();

  // 按 MM.dd 把记录里的日期行归到本周
  const dayByMd = new Map<string, RecordDay>();
  for (const d of doc.days) dayByMd.set(d.date, d);

  const weekDays: RecordDay[] = range.days
    .map((iso) => dayByMd.get(isoToMd(iso)))
    .filter((d): d is RecordDay => Boolean(d));

  // 本周 / 上周各自算一份统计
  const thisStats = computeStats({ days: sortDays(weekDays) });
  const prevMonthDays = prevRange.days
    .map((iso) => dayByMd.get(isoToMd(iso)))
    .filter((d): d is RecordDay => Boolean(d));
  const prevStats = computeStats({ days: sortDays(prevMonthDays) });

  const now = totalsOf(thisStats, practice);
  const prev = totalsOf(prevStats, prevPractice);

  const hasData = now.minutes > 0 || now.practice > 0;

  const md: string[] = [];
  const startMd = isoToMd(range.start);
  const endMd = isoToMd(range.end);

  md.push(`# 学习周报 ${range.start} ~ ${range.end}`, "");
  md.push(
    `> 生成时间：${isoDate(generatedAt)} ${String(generatedAt.getHours()).padStart(2, "0")}:${String(
      generatedAt.getMinutes(),
    ).padStart(2, "0")}　·　数据来源：便携记录（学习时长）+ 题库练习记录`,
    "",
    "",
  );

  // ---- 总览 ----
  md.push("## 一、总览", "");
  md.push("| 指标 | 本周 | 上周 | 变化 |");
  md.push("| --- | ---: | ---: | ---: |");
  md.push(`| 学习时长 | ${formatDuration(now.minutes)} | ${formatDuration(prev.minutes)} | ${deltaDuration(now.minutes, prev.minutes)} |`);
  md.push(`| 有记录天数 | ${now.days} 天 | ${prev.days} 天 | ${deltaNumber(now.days, prev.days, " 天")} |`);
  md.push(
    `| 日均时长 | ${formatDuration(now.avgMinutes)} | ${formatDuration(prev.avgMinutes)} | ${deltaDuration(
      now.avgMinutes,
      prev.avgMinutes,
    )} |`,
  );
  md.push(`| 做题数 | ${now.practice} | ${prev.practice} | ${deltaNumber(now.practice, prev.practice)} |`);
  md.push(
    `| 正确率 | ${accuracyText(now.accuracy)} | ${accuracyText(prev.accuracy)} | ${
      now.accuracy === null || prev.accuracy === null
        ? "—"
        : `${now.accuracy - prev.accuracy >= 0 ? "+" : "−"}${Math.abs(now.accuracy - prev.accuracy).toFixed(1)} 个百分点`
    } |`,
  );
  md.push(`| 新增题目 | ${now.created} | ${prev.created} | ${deltaNumber(now.created, prev.created)} |`);
  md.push("");

  if (!hasData) {
    md.push("> 本周没有记录任何学习时长，也没有练习记录。", "");
  }

  // ---- 每日 ----
  md.push("## 二、每日明细", "");
  md.push("| 日期 | 星期 | 时长 | 做题数 | 主要投入 |");
  md.push("| --- | --- | ---: | ---: | --- |");
  range.days.forEach((iso, i) => {
    const day = dayByMd.get(isoToMd(iso));
    const practiceOfDay = practice.byDate[iso];
    const practiceCount = practiceOfDay ? practiceOfDay.correct + practiceOfDay.wrong : 0;
    const minutes = day ? dayMinutes(day) : 0;

    // 主要投入：当天标签里时长最高的那个
    const labels = new Map<string, number>();
    for (const tod of TIME_OF_DAY_ORDER) {
      for (const e of day?.times[tod] ?? []) {
        if (e.label) labels.set(e.label, (labels.get(e.label) ?? 0) + e.minutes);
      }
    }
    const top = [...labels.entries()].sort((a, b) => b[1] - a[1])[0];
    const main = top ? `${top[0]}（${formatDuration(top[1])}）` : "—";

    md.push(
      `| ${isoToMd(iso)} | ${WEEKDAY_NAMES[i]} | ${minutes > 0 ? formatDuration(minutes) : "—"} | ${
        practiceCount > 0 ? String(practiceCount) : "—"
      } | ${main} |`,
    );
  });
  md.push("");

  // ---- 时段分布 ----
  md.push("## 三、时段分布", "");
  const todTotal = TIME_OF_DAY_ORDER.reduce((sum, k) => sum + (thisStats.byTimeOfDay[k] ?? 0), 0);
  if (todTotal <= 0) {
    md.push("本周没有可统计的时段数据。", "");
  } else {
    for (const tod of TIME_OF_DAY_ORDER) {
      const v = thisStats.byTimeOfDay[tod] ?? 0;
      md.push(`- **${tod}**：${formatDuration(v)}（${pct(v, todTotal)}）`);
    }
    md.push("");
  }

  // ---- 标签投入 ----
  md.push("## 四、标签投入", "");
  const labelEntries = Object.entries(thisStats.byLabel).sort((a, b) => b[1] - a[1]);
  const labelTotal = labelEntries.reduce((sum, [, v]) => sum + v, 0);
  if (labelEntries.length === 0) {
    md.push(
      "本周没有带标签的记录。",
      "",
      "> 提示：便携记录里的 `60.0(数学: 第一章)` 这种写法会被算作「数学」标签；",
      "> 写成 `60.0(第一章)` 则只有内容、不进标签统计。",
      "",
    );
  } else {
    md.push("| 标签 | 时长 | 占比 |");
    md.push("| --- | ---: | ---: |");
    for (const [name, v] of labelEntries) {
      md.push(`| ${cell(name)} | ${formatDuration(v)} | ${pct(v, labelTotal)} |`);
    }
    md.push("");
    const untagged = thisStats.totalMinutes - labelTotal;
    if (untagged > 0.5) {
      md.push(`> 另有 ${formatDuration(untagged)} 的记录没有标签，未计入上表。`, "");
    }
  }

  // ---- 本周记录 ----
  md.push("## 五、本周记录", "");
  if (weekDays.length === 0) {
    md.push("本周没有记录条目。", "");
  } else {
    for (const day of sortDays(weekDays)) {
      const lines = dayDetail(day);
      md.push(`### ${day.date}（${formatDuration(dayMinutes(day))}）`, "");
      md.push(...(lines.length > 0 ? lines : ["- （空）"]));
      md.push("");
    }
  }

  // ---- 待办 ----
  md.push("## 六、待办事项", "");
  if (todos.length === 0) {
    md.push("没有待办事项。", "");
  } else {
    md.push("| # | 内容 | 截止日期 | 状态 |");
    md.push("| ---: | --- | --- | --- |");
    todos.forEach((t, i) => {
      md.push(`| ${i + 1} | ${cell(t.content)} | ${t.deadline} | ${todoStatus(t.deadline, generatedAt)} |`);
    });
    md.push("");
  }

  return {
    markdown: `${md.join("\n").trimEnd()}\n`,
    hasData,
    minutes: now.minutes,
    practice: now.practice,
  };
}

/** 周报的落盘文件名（同一天再生成会覆盖，便于反复刷新） */
export function reportFileName(range: WeekRange): string {
  return `学习周报 ${range.start} ~ ${range.end}.md`;
}
