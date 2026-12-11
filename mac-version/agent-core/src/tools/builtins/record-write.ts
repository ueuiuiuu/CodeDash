/**
 * study 模式的「便携记录」工具
 *
 * 便携记录页（learn://record）移植自 Java 的 QuickRecorder，正文是一份结构化纯文本：
 *
 *   10.04
 *   早上: 1[60.0(数学: 第一章) 45.0(英语)]
 *   备注: 今天状态不错        ← 内容块（key: 内容）
 *
 * 所有写入都经 host RPC 落回主进程的 electron/record-store.ts：
 * 那边负责解析 → 改结构 → 按规范格式重新序列化 → 广播 learn:record-changed，
 * 页面因此会自动刷新。**不要让模型直接 WriteFile 改这个 txt** —— 那样既不会
 * 规范化格式，页面也收不到刷新通知。
 *
 * 删除类操作 requiresApproval=true（与 bank_delete_question 一致）；
 * 增改在 study 模式下不做逐条审批，靠工具描述约束「只有用户明确要求才写」。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

// ============================================================
// 与主进程 record-store.ts 对齐的轻量工具函数（那边在 electron 侧，import 不到）
// ============================================================

const TIME_OF_DAY_ORDER = ["早上", "中午", "晚上"] as const;

type TimeEntry = {
  classHour: number;
  minutes: number;
  label: string | null;
  content: string;
};

type RecordDay = {
  date: string;
  times: Record<string, TimeEntry[]>;
  contents: Record<string, string>;
};

type RecordDoc = { days: RecordDay[] };

type TodoItem = { content: string; deadline: string };

type RecordGetResult = {
  path: string;
  text: string;
  doc: RecordDoc;
  todos: TodoItem[];
};

/** MM.dd，与 Java 的标题栏日期一致 */
function todayLabel(now = new Date()): string {
  return `${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`;
}

/** 5-11 早上，12-17 中午，其余晚上（同 Java） */
function guessTimeOfDay(now = new Date()): string {
  const h = now.getHours();
  if (h >= 5 && h <= 11) return "早上";
  if (h >= 12 && h <= 17) return "中午";
  return "晚上";
}

/** 当天已用最大课时 + 1，超过 16 回到 1（同 Java） */
function nextClassHour(doc: RecordDoc, date: string): number {
  const day = doc.days.find((d) => d.date === date);
  if (!day) return 1;
  let max = 0;
  for (const list of Object.values(day.times)) {
    for (const e of list) max = Math.max(max, e.classHour);
  }
  if (max === 0) return 1;
  return max + 1 > 16 ? 1 : max + 1;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MM_DD_RE = /^\d{1,2}\.\d{1,2}$/;

function isValidDeadline(value: string): boolean {
  if (!DATE_ONLY_RE.test(value.trim())) return false;
  const [y, m, d] = value.trim().split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** 待办状态文案，天数按 Java 的向零截断算法 */
function todoStatus(deadline: string, now = new Date()): string {
  if (!isValidDeadline(deadline)) return "日期无效";
  const [y, m, d] = deadline.split("-").map(Number);
  const days = Math.trunc((new Date(y, m - 1, d, 0, 0, 0, 0).getTime() - now.getTime()) / 86400000);
  if (days === 0) return "今天截止";
  if (days > 0) return `${days}天后截止`;
  return `已逾期${-days}天`;
}

async function fetchRecord(): Promise<RecordGetResult> {
  const res = (await hostRequest("record/get", {})) as any;
  return {
    path: String(res?.path ?? ""),
    text: String(res?.text ?? ""),
    doc: (res?.doc ?? { days: [] }) as RecordDoc,
    todos: (res?.todos ?? []) as TodoItem[],
  };
}

// ============================================================
// 条目定位
// ============================================================

/** 定位条件：只给关心的字段，其余留空表示「不限」 */
type MatchArgs = {
  date?: string;
  timeOfDay?: string;
  classHour?: number;
  minutes?: number;
  label?: string | null;
  content?: string;
  key?: string;
};

type TimeHit = { date: string; timeOfDay: string; entry: TimeEntry };

function sameLabel(a: string | null, b: string | null): boolean {
  return (a ?? "") === (b ?? "");
}

function findTimeEntries(doc: RecordDoc, match: MatchArgs): TimeHit[] {
  const hits: TimeHit[] = [];
  for (const day of doc.days) {
    if (match.date && day.date !== match.date) continue;
    for (const timeOfDay of Object.keys(day.times)) {
      if (match.timeOfDay && timeOfDay !== match.timeOfDay) continue;
      for (const entry of day.times[timeOfDay] ?? []) {
        if (match.classHour != null && entry.classHour !== match.classHour) continue;
        if (match.minutes != null && Math.abs(entry.minutes - match.minutes) > 1e-9) continue;
        if (match.label !== undefined && !sameLabel(entry.label, match.label ?? null)) continue;
        // content 用包含匹配：模型常只记得半句话
        if (match.content && !entry.content.includes(match.content)) continue;
        hits.push({ date: day.date, timeOfDay, entry });
      }
    }
  }
  return hits;
}

type ContentHit = { date: string; key: string; content: string };

function findContentEntries(doc: RecordDoc, match: MatchArgs): ContentHit[] {
  const hits: ContentHit[] = [];
  for (const day of doc.days) {
    if (match.date && day.date !== match.date) continue;
    for (const [key, content] of Object.entries(day.contents)) {
      if (match.key && key !== match.key && !key.includes(match.key)) continue;
      if (match.content && !content.includes(match.content)) continue;
      hits.push({ date: day.date, key, content });
    }
  }
  return hits;
}

/** 命中多条时的提示，让模型补充条件再来一次 */
function ambiguityHint(hits: Array<{ date: string }>, what: string): string {
  const dates = [...new Set(hits.map((h) => h.date))].join("、");
  return `匹配到 ${hits.length} 条${what}（日期：${dates}），无法确定改哪一条。请用更精确的 match（加 date / content 等）重新调用。`;
}

function formatHit(hit: TimeHit): string {
  const label = hit.entry.label ? `${hit.entry.label}: ` : "";
  return `${hit.date} ${hit.timeOfDay} ${hit.entry.classHour}[${hit.entry.minutes}(${label}${hit.entry.content})]`;
}

// ============================================================
// record_read
// ============================================================

export const recordReadTool: ToolDef = {
  name: "record_read",
  description:
    "读取「便携记录」（QuickRecorder 移植的日程/学习时长记录）的当前内容。\n" +
    "返回 path（真实文件路径）、text（正文原文）与 todos（待办列表，带剩余天数）。\n" +
    "正文格式：日期行 MM.dd，下挂 `早上:/中午:/晚上:` 时间块（课时[分钟(标签: 内容)]）与 `key: 内容` 内容块。\n" +
    "任何修改之前都应当先读一次，不要凭记忆改。",
  parameters: {
    type: "object",
    properties: {
      includeText: {
        type: "boolean",
        description: "是否返回正文原文（默认 true）。只想看待办时传 false。",
      },
    },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { includeText } = args as { includeText?: boolean };
    try {
      const rec = await fetchRecord();
      const lines: string[] = [`文件：${rec.path}`, ""];
      if (includeText !== false) {
        lines.push("## 正文", rec.text.trim() ? rec.text.trimEnd() : "（空）", "");
      }
      lines.push("## 待办");
      if (rec.todos.length === 0) {
        lines.push("（无）");
      } else {
        rec.todos.forEach((t, i) => {
          lines.push(`${i + 1}. ${t.content}（${t.deadline}）- ${todoStatus(t.deadline)}`);
        });
      }
      return { success: true, output: lines.join("\n") };
    } catch (e) {
      return { success: false, output: "", error: e instanceof Error ? e.message : String(e) };
    }
  },
};

// ============================================================
// record_write_entry（新增 / 修改）
// ============================================================

/** value 字段 → 主进程 payload 的公共部分 */
function normalizeTimeOfDay(value: unknown): string | null {
  const v = typeof value === "string" ? value.trim() : "";
  return (TIME_OF_DAY_ORDER as readonly string[]).includes(v) ? v : null;
}

export const recordWriteEntryTool: ToolDef = {
  name: "record_write_entry",
  description:
    "在「便携记录」里新增或修改一条记录。kind=\"time\" 是时间块（学习/工作时长），kind=\"content\" 是内容块（任意 key: 内容）。\n" +
    "**只在该用户明确要求记录时才调用**；用户只是聊到某事、或你在讲解题目时，不要顺手往里写。\n" +
    "新增：省略 match，给出 date / timeOfDay / minutes / content 等字段即可；\n" +
    "   date 省略取今天，timeOfDay 省略按当前时间猜，classHour 省略取当天最大课时 + 1。\n" +
    "修改：给出 match（先 record_read 确认要改哪条），再给出要改的字段；未给的字段保持原值。\n" +
    "match 支持 date / timeOfDay / classHour / minutes / label / content；content 是包含匹配。\n" +
    "调用前先 record_read，改完用一句话告诉用户加了/改了什么，不要复述整份记录。",
  parameters: {
    type: "object",
    properties: {
      kind: { type: "string", description: "\"time\"（时间块）或 \"content\"（内容块）" },
      match: {
        type: "object",
        description: "可选。给出表示「修改已有条目」，定位条件；省略表示「新增一条」。",
        properties: {
          date: { type: "string", description: "MM.dd" },
          timeOfDay: { type: "string", description: "早上 / 中午 / 晚上" },
          classHour: { type: "integer", description: "课时" },
          minutes: { type: "number", description: "时长（分钟）" },
          label: { type: "string", description: "标签，如「数学」" },
          content: { type: "string", description: "内容片段（包含匹配）" },
          key: { type: "string", description: "kind=\"content\" 时的 key" },
        },
      },
      value: {
        type: "object",
        description: "要写入的字段。新增时 time 需要 minutes + content，content 需要 key + content。",
        properties: {
          date: { type: "string", description: "MM.dd" },
          timeOfDay: { type: "string", description: "早上 / 中午 / 晚上" },
          classHour: { type: "integer", description: "课时，1-16" },
          minutes: { type: "number", description: "时长（分钟）" },
          label: { type: "string", description: "标签，可留空" },
          content: { type: "string", description: "内容" },
          key: { type: "string", description: "kind=\"content\" 时的 key" },
        },
      },
    },
    required: ["kind", "value"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { kind, match, value } = args as {
      kind?: string;
      match?: MatchArgs;
      value?: Record<string, unknown>;
    };
    const isContent = kind === "content";
    const val = value ?? {};

    try {
      const rec = await fetchRecord();
      const doc = rec.doc;

      if (isContent) {
        const target = match ? findContentEntries(doc, match) : [];
        if (match && target.length === 0) {
          return { success: false, output: "", error: "没有匹配到要修改的内容块，请先 record_read 确认当前内容。" };
        }
        if (target.length > 1) {
          return { success: false, output: "", error: ambiguityHint(target, "内容块") };
        }
        const prev = target[0];
        const key = typeof val.key === "string" && val.key.trim() ? val.key.trim() : prev?.key;
        const content =
          typeof val.content === "string" && val.content.trim() ? val.content.trim() : prev?.content;
        const date = typeof val.date === "string" && val.date.trim() ? val.date.trim() : (prev?.date ?? todayLabel());
        if (!MM_DD_RE.test(date)) {
          return { success: false, output: "", error: `日期格式不正确：${date}（应为 MM.dd）` };
        }
        if (!key) return { success: false, output: "", error: "缺少 key" };
        if (!content) return { success: false, output: "", error: "缺少 content" };

        await hostRequest("record/entry/upsert", {
          kind: "content",
          target: prev ? { date: prev.date, key: prev.key } : undefined,
          value: { date, key, content },
        });
        return {
          success: true,
          output: prev
            ? `已修改内容块：${prev.date} ${prev.key} → ${date} ${key}: ${content}`
            : `已新增内容块：${date} ${key}: ${content}`,
        };
      }

      // ---- 时间块 ----
      const hits = match ? findTimeEntries(doc, match) : [];
      if (match && hits.length === 0) {
        return { success: false, output: "", error: "没有匹配到要修改的时间块，请先 record_read 确认当前内容。" };
      }
      if (hits.length > 1) {
        return { success: false, output: "", error: ambiguityHint(hits, "时间块") };
      }
      const prev = hits[0];

      const date =
        typeof val.date === "string" && val.date.trim() ? val.date.trim() : (prev?.date ?? todayLabel());
      if (!MM_DD_RE.test(date)) {
        return { success: false, output: "", error: `日期格式不正确：${date}（应为 MM.dd，例如 10.04）` };
      }
      const timeOfDay =
        normalizeTimeOfDay(val.timeOfDay) ?? prev?.timeOfDay ?? guessTimeOfDay();
      const minutes = val.minutes != null ? Number(val.minutes) : prev?.entry.minutes;
      if (!Number.isFinite(minutes) || (minutes as number) <= 0) {
        return { success: false, output: "", error: "minutes 必须是大于 0 的数字" };
      }
      const content =
        typeof val.content === "string" && val.content.trim() ? val.content.trim() : prev?.entry.content;
      if (!content) return { success: false, output: "", error: "缺少 content" };
      const classHour =
        val.classHour != null ? Number(val.classHour) : (prev?.entry.classHour ?? nextClassHour(doc, date));
      if (!Number.isFinite(classHour) || classHour < 1) {
        return { success: false, output: "", error: "classHour 必须是 1 以上的整数" };
      }
      const label =
        typeof val.label === "string" ? val.label.trim() || null : (prev?.entry.label ?? null);

      await hostRequest("record/entry/upsert", {
        kind: "time",
        target: prev
          ? {
              date: prev.date,
              timeOfDay: prev.timeOfDay,
              classHour: prev.entry.classHour,
              minutes: prev.entry.minutes,
              label: prev.entry.label,
              content: prev.entry.content,
            }
          : undefined,
        value: { date, timeOfDay, classHour, minutes, label, content },
      });

      const labelPrefix = label ? `${label}: ` : "";
      const summary = `${date} ${timeOfDay} ${classHour}[${minutes}(${labelPrefix}${content})]`;
      return { success: true, output: prev ? `已修改时间块：${formatHit(prev)} → ${summary}` : `已新增时间块：${summary}` };
    } catch (e) {
      return { success: false, output: "", error: e instanceof Error ? e.message : String(e) };
    }
  },
};

// ============================================================
// record_delete_entry
// ============================================================

export const recordDeleteEntryTool: ToolDef = {
  name: "record_delete_entry",
  description:
    "从「便携记录」删除一条时间块 / 内容块 / 待办（不可恢复）。\n" +
    "**必须先 record_read 读出当前内容，并向用户复述要删的那条、得到明确同意后再调用。**\n" +
    "kind=\"time\" / \"content\" 时用 match 定位（content 为包含匹配）；\n" +
    "kind=\"todo\" 时用 index 指定待办序号（record_read 输出里的 1-based 序号）。\n" +
    "定位到多条会返回错误，请补充 match 条件重试。",
  parameters: {
    type: "object",
    properties: {
      kind: { type: "string", description: "\"time\" / \"content\" / \"todo\"" },
      match: {
        type: "object",
        description: "kind 为 time / content 时的定位条件",
        properties: {
          date: { type: "string", description: "MM.dd" },
          timeOfDay: { type: "string", description: "早上 / 中午 / 晚上" },
          classHour: { type: "integer", description: "课时" },
          minutes: { type: "number", description: "时长（分钟）" },
          label: { type: "string", description: "标签" },
          content: { type: "string", description: "内容片段（包含匹配）" },
          key: { type: "string", description: "kind=\"content\" 时的 key" },
        },
      },
      index: { type: "integer", description: "kind=\"todo\" 时待办的序号（从 1 开始，同 record_read 输出）" },
    },
    required: ["kind"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { kind, match, index } = args as { kind?: string; match?: MatchArgs; index?: number };
    try {
      const rec = await fetchRecord();
      const doc = rec.doc;

      if (kind === "todo") {
        const n = Number(index);
        if (!Number.isFinite(n) || n < 1 || n > rec.todos.length) {
          return { success: false, output: "", error: `待办序号 ${index} 不存在（当前共 ${rec.todos.length} 条）` };
        }
        const removed = rec.todos[n - 1];
        const res = (await hostRequest("record/todo/delete", { index: n - 1 })) as any;
        if (!res?.deleted) return { success: false, output: "", error: "删除失败" };
        return { success: true, output: `已删除待办 #${n}：${removed.content}（${removed.deadline}）` };
      }

      if (!match) return { success: false, output: "", error: "缺少 match（kind 为 time / content 时必须给出定位条件）" };

      if (kind === "content") {
        const hits = findContentEntries(doc, match);
        if (hits.length === 0) return { success: false, output: "", error: "没有匹配到要删除的内容块。" };
        if (hits.length > 1) return { success: false, output: "", error: ambiguityHint(hits, "内容块") };
        const hit = hits[0];
        const res = (await hostRequest("record/entry/delete", {
          kind: "content",
          target: { date: hit.date, key: hit.key },
        })) as any;
        if (!res?.deleted) return { success: false, output: "", error: "删除失败" };
        return { success: true, output: `已删除内容块：${hit.date} ${hit.key}: ${hit.content}` };
      }

      const hits = findTimeEntries(doc, match);
      if (hits.length === 0) return { success: false, output: "", error: "没有匹配到要删除的时间块。" };
      if (hits.length > 1) return { success: false, output: "", error: ambiguityHint(hits, "时间块") };
      const hit = hits[0];
      const res = (await hostRequest("record/entry/delete", {
        kind: "time",
        target: {
          date: hit.date,
          timeOfDay: hit.timeOfDay,
          classHour: hit.entry.classHour,
          minutes: hit.entry.minutes,
          label: hit.entry.label,
          content: hit.entry.content,
        },
      })) as any;
      if (!res?.deleted) return { success: false, output: "", error: "删除失败" };
      return { success: true, output: `已删除时间块：${formatHit(hit)}` };
    } catch (e) {
      return { success: false, output: "", error: e instanceof Error ? e.message : String(e) };
    }
  },
};

// ============================================================
// record_write_todo
// ============================================================

export const recordWriteTodoTool: ToolDef = {
  name: "record_write_todo",
  description:
    "在「便携记录」里新增或修改待办事项。\n" +
    "action=\"add\"：给出 content 与 deadline（yyyy-MM-dd，必填，不能猜）。\n" +
    "action=\"update\"：给出 index（record_read 输出里的 1-based 序号）与要改的字段。\n" +
    "**只在该用户明确要求记待办时才调用。**删除待办请用 record_delete_entry（kind=\"todo\"）。",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", description: "\"add\" 或 \"update\"" },
      index: { type: "integer", description: "action=\"update\" 时的待办序号（从 1 开始）" },
      content: { type: "string", description: "待办内容" },
      deadline: { type: "string", description: "截止日期 yyyy-MM-dd" },
    },
    required: ["action"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { action, index, content, deadline } = args as {
      action?: string;
      index?: number;
      content?: string;
      deadline?: string;
    };
    try {
      if (action === "update") {
        const rec = await fetchRecord();
        const n = Number(index);
        if (!Number.isFinite(n) || n < 1 || n > rec.todos.length) {
          return { success: false, output: "", error: `待办序号 ${index} 不存在（当前共 ${rec.todos.length} 条）` };
        }
        const prev = rec.todos[n - 1];
        const nextContent = typeof content === "string" && content.trim() ? content.trim() : prev.content;
        const nextDeadline = typeof deadline === "string" && deadline.trim() ? deadline.trim() : prev.deadline;
        if (!isValidDeadline(nextDeadline)) {
          return { success: false, output: "", error: `截止日期格式不正确：${nextDeadline}（应为 yyyy-MM-dd）` };
        }
        await hostRequest("record/todo/upsert", {
          index: n - 1,
          value: { content: nextContent, deadline: nextDeadline },
        });
        return {
          success: true,
          output: `已修改待办 #${n}：${prev.content}（${prev.deadline}） → ${nextContent}（${nextDeadline}）`,
        };
      }

      // 默认 add
      if (!content || !String(content).trim()) {
        return { success: false, output: "", error: "缺少 content" };
      }
      const dl = typeof deadline === "string" ? deadline.trim() : "";
      if (!isValidDeadline(dl)) {
        return {
          success: false,
          output: "",
          error: `截止日期 ${dl || "(空)"} 无效，请向用户确认后按 yyyy-MM-dd 传入。`,
        };
      }
      await hostRequest("record/todo/upsert", {
        value: { content: String(content).trim(), deadline: dl },
      });
      return { success: true, output: `已新增待办：${String(content).trim()}（${dl}）- ${todoStatus(dl)}` };
    } catch (e) {
      return { success: false, output: "", error: e instanceof Error ? e.message : String(e) };
    }
  },
};
