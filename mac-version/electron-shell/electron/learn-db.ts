/**
 * learn 模式的 SQLite 数据层
 *
 * 设计来源：wwKnowing 的 backend/models.py + backend/routers/practice.py
 * 表结构忠实移植（去掉限时测验相关的 is_test_mode 语义），并新增 learn_artifacts
 * 用于承载「显示提取产物」的中间窗口内容。
 *
 * 为什么放在 Electron 主进程：
 *   agent-core 是独立 Node 子进程，原生模块需匹配 ABI；而主进程里 node-pty
 *   这类原生模块已在正常工作。且 agent-core 本就不直接碰磁盘，所有 I/O 走
 *   host RPC 回到主进程，把数据库操作放进同一条通道最一致。
 *
 * 本模块不依赖 electron，便于单测；路径由调用方注入。
 */

import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export type LearnDb = Database.Database;

// ============================================================
// 表结构
// ============================================================

const DDL = `
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
  folder_type TEXT DEFAULT 'normal',
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  question_type TEXT DEFAULT 'text',
  question_text TEXT NOT NULL,
  order_index INTEGER DEFAULT 0,
  options TEXT,
  answer TEXT,
  explanation TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS question_status (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL UNIQUE REFERENCES questions(id) ON DELETE CASCADE,
  collection_level INTEGER DEFAULT 0,
  mastered INTEGER DEFAULT 0,
  times_correct INTEGER DEFAULT 0,
  times_wrong INTEGER DEFAULT 0,
  last_practiced_at TEXT
);

CREATE TABLE IF NOT EXISTS practice_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS daily_stats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL UNIQUE,
  count INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS learn_artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  format TEXT DEFAULT 'markdown',
  content TEXT,
  created_at TEXT
);
`;

/**
 * 索引单独执行，且必须在 migrate() 之后。
 *
 * 原因：idx_questions_order 引用 questions.order_index。旧库若缺这一列，
 * 先建索引会直接抛 "no such column"，整个 openLearnDb 失败 —— 迁移逻辑
 * 就永远没机会被触发。先建表、再补列、最后建索引，才能让旧库平滑升级。
 */
const DDL_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_questions_folder ON questions(folder_id);
CREATE INDEX IF NOT EXISTS idx_questions_order ON questions(folder_id, order_index, id);
CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id);
CREATE INDEX IF NOT EXISTS idx_records_date ON practice_records(date);
`;

/** 期望存在的列 → 类型。用于无框架的 ALTER TABLE 式迁移（照抄 Knowing 的做法） */
const EXPECTED_COLUMNS: Record<string, Record<string, string>> = {
  folders: { folder_type: "TEXT DEFAULT 'normal'" },
  questions: { order_index: "INTEGER DEFAULT 0" },
  question_status: { collection_level: "INTEGER DEFAULT 0" },
};

const RECOVERY_FOLDER_NAME = "恢复文件夹";

// ============================================================
// 时间与工具
// ============================================================

/** 本地日期 YYYY-MM-DD（与 Knowing 的 date.today() 语义一致，不用 UTC） */
export function localDate(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

/** 关闭外键时执行（供批量删除/恢复使用） */
function withForeignKeys(db: LearnDb, on: boolean, fn: () => void): void {
  db.pragma(`foreign_keys = ${on ? "ON" : "OFF"}`);
  try {
    fn();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

// ============================================================
// 初始化
// ============================================================

/** 打开（或创建）数据库并完成建表 + 迁移 + 孤儿恢复。幂等。 */
export function openLearnDb(dbPath: string): LearnDb {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(DDL);
  migrate(db);
  db.exec(DDL_INDEXES);
  recoverOrphanQuestions(db);
  return db;
}

/** 用 PRAGMA table_info 检查缺失列并 ALTER TABLE 补齐 */
function migrate(db: LearnDb): void {
  for (const [table, columns] of Object.entries(EXPECTED_COLUMNS)) {
    const existing = new Set(
      (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name),
    );
    for (const [col, type] of Object.entries(columns)) {
      if (!existing.has(col)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
      }
    }
  }
}

/** 把 folder_id 失效的题目迁到「恢复文件夹」，不删数据 */
function recoverOrphanQuestions(db: LearnDb): void {
  const orphans = db
    .prepare(
      `SELECT id FROM questions
       WHERE folder_id IS NULL
          OR folder_id NOT IN (SELECT id FROM folders)`,
    )
    .all() as Array<{ id: number }>;
  if (orphans.length === 0) return;

  withForeignKeys(db, false, () => {
    let folder = db
      .prepare(`SELECT id FROM folders WHERE name = ? AND parent_id IS NULL`)
      .get(RECOVERY_FOLDER_NAME) as { id: number } | undefined;
    if (!folder) {
      const info = db
        .prepare(`INSERT INTO folders (name, parent_id, folder_type, created_at) VALUES (?, NULL, 'normal', ?)`)
        .run(RECOVERY_FOLDER_NAME, nowIso());
      folder = { id: Number(info.lastInsertRowid) };
    }
    const stmt = db.prepare(`UPDATE questions SET folder_id = ? WHERE id = ?`);
    const tx = db.transaction((ids: number[]) => {
      for (const id of ids) stmt.run(folder!.id, id);
    });
    tx(orphans.map((o) => o.id));
  });
}

// ============================================================
// 状态辅助
// ============================================================

function ensureStatus(db: LearnDb, questionId: number): void {
  db.prepare(
    `INSERT OR IGNORE INTO question_status (question_id, collection_level, mastered, times_correct, times_wrong)
     VALUES (?, 0, 0, 0, 0)`,
  ).run(questionId);
}

// ============================================================
// 文件夹
// ============================================================

export type FolderRow = {
  id: number;
  name: string;
  parent_id: number | null;
  folder_type: string;
  created_at: string | null;
  question_count: number;
  child_count: number;
};

export function listFolders(db: LearnDb, parentId: number | null): FolderRow[] {
  const rows = db
    .prepare(
      `SELECT f.id, f.name, f.parent_id, f.folder_type, f.created_at,
              (SELECT COUNT(*) FROM questions q WHERE q.folder_id = f.id) AS question_count,
              (SELECT COUNT(*) FROM folders c WHERE c.parent_id = f.id) AS child_count
       FROM folders f
       WHERE ${parentId === null ? "f.parent_id IS NULL" : "f.parent_id = ?"}
       ORDER BY f.name COLLATE NOCASE`,
    )
    .all(...(parentId === null ? [] : [parentId])) as FolderRow[];
  return rows;
}

/** 完整树（含题目数），供左栏导航使用 */
export function getFolderTree(db: LearnDb): FolderRow[] {
  const all = db
    .prepare(
      `SELECT f.id, f.name, f.parent_id, f.folder_type, f.created_at,
              (SELECT COUNT(*) FROM questions q WHERE q.folder_id = f.id) AS question_count,
              (SELECT COUNT(*) FROM folders c WHERE c.parent_id = f.id) AS child_count
       FROM folders f
       ORDER BY f.name COLLATE NOCASE`,
    )
    .all() as FolderRow[];
  return all;
}

export function getFolder(db: LearnDb, id: number): FolderRow | null {
  const row = db
    .prepare(
      `SELECT f.id, f.name, f.parent_id, f.folder_type, f.created_at,
              (SELECT COUNT(*) FROM questions q WHERE q.folder_id = f.id) AS question_count,
              (SELECT COUNT(*) FROM folders c WHERE c.parent_id = f.id) AS child_count
       FROM folders f WHERE f.id = ?`,
    )
    .get(id) as FolderRow | undefined;
  return row ?? null;
}

/** 面包屑：从根到当前文件夹 */
export function getFolderPath(db: LearnDb, id: number): Array<{ id: number; name: string }> {
  const chain: Array<{ id: number; name: string }> = [];
  let cur: number | null = id;
  let guard = 0;
  while (cur !== null && guard++ < 100) {
    const row = db
      .prepare(`SELECT id, name, parent_id FROM folders WHERE id = ?`)
      .get(cur) as { id: number; name: string; parent_id: number | null } | undefined;
    if (!row) break;
    chain.unshift({ id: row.id, name: row.name });
    cur = row.parent_id;
  }
  return chain;
}

export function createFolder(db: LearnDb, name: string, parentId: number | null): number {
  const info = db
    .prepare(`INSERT INTO folders (name, parent_id, folder_type, created_at) VALUES (?, ?, 'normal', ?)`)
    .run(name, parentId, nowIso());
  return Number(info.lastInsertRowid);
}

export function updateFolder(db: LearnDb, id: number, name: string): void {
  db.prepare(`UPDATE folders SET name = ? WHERE id = ?`).run(name, id);
}

/** 级联删除子文件夹与题目（依赖 ON DELETE CASCADE） */
export function deleteFolder(db: LearnDb, id: number): void {
  db.prepare(`DELETE FROM folders WHERE id = ?`).run(id);
}

// ============================================================
// 题目
// ============================================================

export type QuestionRow = {
  id: number;
  folder_id: number;
  question_type: string;
  question_text: string;
  order_index: number;
  options: string | null;
  answer: string | null;
  explanation: string | null;
  created_at: string | null;
  updated_at: string | null;
  collection_level: number;
  mastered: number;
  times_correct: number;
  times_wrong: number;
  last_practiced_at: string | null;
  folder_name?: string;
};

const QUESTION_SELECT = `
  SELECT q.id, q.folder_id, q.question_type, q.question_text, q.order_index,
         q.options, q.answer, q.explanation, q.created_at, q.updated_at,
         COALESCE(s.collection_level, 0) AS collection_level,
         COALESCE(s.mastered, 0) AS mastered,
         COALESCE(s.times_correct, 0) AS times_correct,
         COALESCE(s.times_wrong, 0) AS times_wrong,
         s.last_practiced_at
  FROM questions q
  LEFT JOIN question_status s ON s.question_id = q.id
`;

export function listQuestions(db: LearnDb, folderId: number): QuestionRow[] {
  return db
    .prepare(`${QUESTION_SELECT} WHERE q.folder_id = ? ORDER BY q.order_index, q.id`)
    .all(folderId) as QuestionRow[];
}

export function getQuestion(db: LearnDb, id: number): QuestionRow | null {
  const row = db.prepare(`${QUESTION_SELECT} WHERE q.id = ?`).get(id) as QuestionRow | undefined;
  return row ?? null;
}

export type QuestionInput = {
  folder_id: number;
  question_type?: string;
  question_text: string;
  options?: string | null;
  answer?: string | null;
  explanation?: string | null;
  order_index?: number;
};

export function createQuestion(db: LearnDb, data: QuestionInput): number {
  let orderIndex = data.order_index;
  if (orderIndex === undefined) {
    const max = db
      .prepare(`SELECT COALESCE(MAX(order_index), 0) AS m FROM questions WHERE folder_id = ?`)
      .get(data.folder_id) as { m: number };
    orderIndex = max.m + 1;
  }
  const ts = nowIso();
  const info = db
    .prepare(
      `INSERT INTO questions
         (folder_id, question_type, question_text, order_index, options, answer, explanation, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      data.folder_id,
      data.question_type ?? "text",
      data.question_text,
      orderIndex,
      data.options ?? null,
      data.answer ?? null,
      data.explanation ?? null,
      ts,
      ts,
    );
  const id = Number(info.lastInsertRowid);
  ensureStatus(db, id);
  return id;
}

export type QuestionUpdate = {
  question_text?: string;
  question_type?: string;
  options?: string | null;
  answer?: string | null;
  explanation?: string | null;
  folder_id?: number;
  order_index?: number;
};

const UPDATABLE_FIELDS = [
  "question_text",
  "question_type",
  "options",
  "answer",
  "explanation",
  "folder_id",
  "order_index",
] as const;

export function updateQuestion(db: LearnDb, id: number, patch: QuestionUpdate): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const key of UPDATABLE_FIELDS) {
    if (patch[key] !== undefined) {
      sets.push(`${key} = ?`);
      values.push(patch[key]);
    }
  }
  if (sets.length === 0) return;
  sets.push("updated_at = ?");
  values.push(nowIso());
  values.push(id);
  db.prepare(`UPDATE questions SET ${sets.join(", ")} WHERE id = ?`).run(...values);
}

export function deleteQuestion(db: LearnDb, id: number): void {
  db.prepare(`DELETE FROM questions WHERE id = ?`).run(id);
}

/**
 * 打乱并持久化：把顺序写回 order_index。
 * 对应 Knowing 的 POST /api/questions/shuffle/{folder_id}
 */
export function shuffleFolder(db: LearnDb, folderId: number): number {
  const ids = (
    db.prepare(`SELECT id FROM questions WHERE folder_id = ? ORDER BY order_index, id`).all(folderId) as Array<{
      id: number;
    }>
  ).map((r) => r.id);
  // Fisher-Yates
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const stmt = db.prepare(`UPDATE questions SET order_index = ? WHERE id = ?`);
  const tx = db.transaction(() => {
    ids.forEach((id, idx) => stmt.run(idx + 1, id));
  });
  tx();
  return ids.length;
}

export function batchImport(db: LearnDb, folderId: number, items: QuestionInput[]): number[] {
  const tx = db.transaction(() => items.map((it) => createQuestion(db, { ...it, folder_id: folderId })));
  return tx() as number[];
}

// ============================================================
// 练习记录与收藏（语义等价于 Knowing 的 practice.py）
// ============================================================

function bumpDailyStats(db: LearnDb, d: string): void {
  db.prepare(
    `INSERT INTO daily_stats (date, count) VALUES (?, 1)
     ON CONFLICT(date) DO UPDATE SET count = count + 1`,
  ).run(d);
}

export function recordPractice(
  db: LearnDb,
  questionId: number,
  result: "correct" | "wrong",
  date?: string,
): void {
  const exists = db.prepare(`SELECT id FROM questions WHERE id = ?`).get(questionId);
  if (!exists) throw new Error(`Question ${questionId} not found`);
  ensureStatus(db, questionId);

  const d = date ?? localDate();
  db.prepare(`INSERT INTO practice_records (question_id, date, result, created_at) VALUES (?, ?, ?, ?)`).run(
    questionId,
    d,
    result,
    nowIso(),
  );

  const col = result === "correct" ? "times_correct" : "times_wrong";
  db.prepare(`UPDATE question_status SET ${col} = ${col} + 1, last_practiced_at = ? WHERE question_id = ?`).run(
    nowIso(),
    questionId,
  );

  bumpDailyStats(db, d);
}

export type MarkResult = { collection_level: number; mastered: number };

/**
 * 「会了 / 不会」——收藏分级升降。
 * 忠实移植 Knowing practice.py::mark_question：
 *   会了：3 → mastered；2 → 1；1 → mastered（留在收藏）；0 → mastered
 *   不会：0 → 1；1 → 2；2 / 3 不变
 */
export function markQuestion(db: LearnDb, questionId: number, knows: boolean): MarkResult {
  const exists = db.prepare(`SELECT id FROM questions WHERE id = ?`).get(questionId);
  if (!exists) throw new Error(`Question ${questionId} not found`);
  ensureStatus(db, questionId);

  const st = db
    .prepare(`SELECT collection_level, mastered FROM question_status WHERE question_id = ?`)
    .get(questionId) as { collection_level: number; mastered: number };

  let level = st.collection_level;
  let mastered = st.mastered;

  if (knows) {
    if (level === 3) mastered = 1;
    else if (level === 2) level = 1;
    else if (level === 1) mastered = 1;
    else mastered = 1;
  } else {
    if (level === 0) level = 1;
    else if (level === 1) level = 2;
  }

  db.prepare(`UPDATE question_status SET collection_level = ?, mastered = ? WHERE question_id = ?`).run(
    level,
    mastered,
    questionId,
  );
  return { collection_level: level, mastered };
}

function setCollectionLevel(db: LearnDb, questionId: number, level: number): number {
  const exists = db.prepare(`SELECT id FROM questions WHERE id = ?`).get(questionId);
  if (!exists) throw new Error(`Question ${questionId} not found`);
  ensureStatus(db, questionId);
  db.prepare(`UPDATE question_status SET collection_level = ? WHERE question_id = ?`).run(level, questionId);
  return level;
}

/** 一级收藏（手动收藏，会受「不会」升级影响） */
export const collectQuestion = (db: LearnDb, id: number) => setCollectionLevel(db, id, 1);
export const uncollectQuestion = (db: LearnDb, id: number) => setCollectionLevel(db, id, 0);
/** 置顶收藏（零级收藏：手动保存，不会被「会了」自动移除，也不会因「不会」升级） */
export const favoriteQuestion = (db: LearnDb, id: number) => setCollectionLevel(db, id, 3);
export const unfavoriteQuestion = (db: LearnDb, id: number) => setCollectionLevel(db, id, 0);

export function setMastered(db: LearnDb, questionId: number, mastered: boolean): boolean {
  const exists = db.prepare(`SELECT id FROM questions WHERE id = ?`).get(questionId);
  if (!exists) throw new Error(`Question ${questionId} not found`);
  ensureStatus(db, questionId);
  db.prepare(`UPDATE question_status SET mastered = ? WHERE question_id = ?`).run(mastered ? 1 : 0, questionId);
  return mastered;
}

/** 重置整夹掌握状态 */
export function resetFolderMastered(db: LearnDb, folderId: number): number {
  const rows = db.prepare(`SELECT id FROM questions WHERE folder_id = ?`).all(folderId) as Array<{ id: number }>;
  const stmt = db.prepare(`UPDATE question_status SET mastered = 0 WHERE question_id = ?`);
  const tx = db.transaction(() => {
    for (const r of rows) {
      ensureStatus(db, r.id);
      stmt.run(r.id);
    }
  });
  tx();
  return rows.length;
}

/** 按收藏等级列出题目（收藏视图用） */
export function listByCollectionLevel(db: LearnDb, level: number): QuestionRow[] {
  return db
    .prepare(
      `${QUESTION_SELECT}
       JOIN folders f ON f.id = q.folder_id
       WHERE s.collection_level = ?
       ORDER BY s.mastered ASC, q.id DESC`,
    )
    .all(level) as QuestionRow[];
}

/** 收藏统计：每个等级各有多少题 */
export function collectionCounts(db: LearnDb): Record<string, number> {
  const rows = db
    .prepare(`SELECT collection_level AS level, COUNT(*) AS n FROM question_status GROUP BY collection_level`)
    .all() as Array<{ level: number; n: number }>;
  const out: Record<string, number> = { "0": 0, "1": 0, "2": 0, "3": 0 };
  for (const r of rows) out[String(r.level)] = r.n;
  return out;
}

// ============================================================
// 检索
// ============================================================

/** 中文友好的关键词检索：按 2-gram 命中打分，返回 top-K。 */
export function searchQuestions(db: LearnDb, query: string, topK = 20): QuestionRow[] {
  const q = query.trim();
  if (!q) return [];

  const rows = db.prepare(`${QUESTION_SELECT}`).all() as QuestionRow[];
  const terms = buildSearchTerms(q);

  const scored = rows
    .map((r) => {
      const hay = `${r.question_text}\n${r.answer ?? ""}\n${r.explanation ?? ""}`.toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (!t) continue;
        let idx = hay.indexOf(t);
        while (idx !== -1) {
          score += t.length >= 2 ? 2 : 1;
          idx = hay.indexOf(t, idx + t.length);
        }
      }
      return { row: r, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  return scored.map((s) => s.row);
}

/** 中文按 2-gram、英文数字按词切分 */
function buildSearchTerms(input: string): string[] {
  const lower = input.toLowerCase();
  const terms = new Set<string>();

  // 英文/数字词（含单字符：查询「2」这类短词也要能命中，否则整串兜底也失效）
  for (const w of lower.match(/[a-z0-9_]+/g) ?? []) {
    terms.add(w);
  }
  // 中日韩字符 → 2-gram
  const cjk = lower.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g) ?? [];
  for (const run of cjk) {
    if (run.length === 1) {
      terms.add(run);
      continue;
    }
    for (let i = 0; i + 2 <= run.length; i++) terms.add(run.slice(i, i + 2));
  }
  // 整串作为兜底
  if (lower.length >= 2) terms.add(lower);
  return [...terms];
}

// ============================================================
// 统计
// ============================================================

export type StatsSummary = {
  total_questions: number;
  total_practiced: number;
  today_count: number;
  mastered_count: number;
  collection_count: number;
};

export function statsSummary(db: LearnDb): StatsSummary {
  const one = <T>(sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as T);
  return {
    total_questions: one<{ n: number }>(`SELECT COUNT(*) AS n FROM questions`).n,
    total_practiced: one<{ n: number }>(`SELECT COUNT(*) AS n FROM practice_records`).n,
    today_count: one<{ n: number }>(`SELECT COUNT(*) AS n FROM practice_records WHERE date = ?`, localDate()).n,
    mastered_count: one<{ n: number }>(`SELECT COUNT(*) AS n FROM question_status WHERE mastered = 1`).n,
    collection_count: one<{ n: number }>(`SELECT COUNT(*) AS n FROM question_status WHERE collection_level > 0`).n,
  };
}

/**
 * 一段日期区间的练习统计（学习周报用）。
 *
 * date 用本地日期字符串（yyyy-MM-dd）比较，与 practice_records/daily_stats 的存法一致。
 * created 是区间内**新增题目**数：questions.created_at 存的是 ISO UTC 时间戳，
 * 直接和本地日期区间比会有几小时误差（凌晨新建的题可能算到前一天），
 * 所以这里先按 UTC 宽带粗筛、再用 localDate 精确判一遍。
 */
export function practiceRangeStats(
  db: LearnDb,
  start: string,
  end: string,
): { byDate: Record<string, { correct: number; wrong: number }>; created: number } {
  const rows = db
    .prepare(
      `SELECT date, result, COUNT(*) AS n FROM practice_records
       WHERE date >= ? AND date <= ?
       GROUP BY date, result`,
    )
    .all(start, end) as Array<{ date: string; result: string; n: number }>;

  const byDate: Record<string, { correct: number; wrong: number }> = {};
  for (const r of rows) {
    const slot = byDate[r.date] ?? (byDate[r.date] = { correct: 0, wrong: 0 });
    if (r.result === "correct") slot.correct += r.n;
    else slot.wrong += r.n;
  }

  const candidates = db
    .prepare(`SELECT created_at FROM questions WHERE created_at IS NOT NULL`)
    .all() as Array<{ created_at: string }>;
  let created = 0;
  for (const c of candidates) {
    const d = new Date(c.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const day = localDate(d);
    if (day >= start && day <= end) created += 1;
  }

  return { byDate, created };
}

/** 热力图：{ 'YYYY-MM-DD': count }。year 给定则只取该年。 */
export function heatmapData(db: LearnDb, days = 365, year?: number): Record<string, number> {
  let rows: Array<{ date: string; count: number }>;
  if (year !== undefined) {
    rows = db
      .prepare(`SELECT date, count FROM daily_stats WHERE date >= ? AND date <= ? ORDER BY date`)
      .all(`${year}-01-01`, `${year}-12-31`) as Array<{ date: string; count: number }>;
  } else {
    const start = new Date();
    start.setDate(start.getDate() - days);
    rows = db
      .prepare(`SELECT date, count FROM daily_stats WHERE date >= ? ORDER BY date`)
      .all(localDate(start)) as Array<{ date: string; count: number }>;
  }
  const out: Record<string, number> = {};
  for (const r of rows) out[r.date] = r.count;
  return out;
}

export function dailyStats(db: LearnDb, days = 365): Array<{ date: string; count: number }> {
  const start = new Date();
  start.setDate(start.getDate() - days);
  return db
    .prepare(`SELECT date, count FROM daily_stats WHERE date >= ? ORDER BY date`)
    .all(localDate(start)) as Array<{ date: string; count: number }>;
}

// ============================================================
// 提取产物（替代 Knowing 的「问题预览」面板）
// ============================================================

export type ArtifactRow = {
  id: number;
  title: string;
  format: string; // markdown | questions
  content: string | null;
  created_at: string | null;
};

export function createArtifact(
  db: LearnDb,
  title: string,
  format: string,
  content: string,
): number {
  const info = db
    .prepare(`INSERT INTO learn_artifacts (title, format, content, created_at) VALUES (?, ?, ?, ?)`)
    .run(title, format, content, nowIso());
  return Number(info.lastInsertRowid);
}

export function getArtifact(db: LearnDb, id: number): ArtifactRow | null {
  const row = db
    .prepare(`SELECT id, title, format, content, created_at FROM learn_artifacts WHERE id = ?`)
    .get(id) as ArtifactRow | undefined;
  return row ?? null;
}

export function listArtifacts(db: LearnDb, limit = 50): ArtifactRow[] {
  return db
    .prepare(`SELECT id, title, format, content, created_at FROM learn_artifacts ORDER BY id DESC LIMIT ?`)
    .all(limit) as ArtifactRow[];
}

export function deleteArtifact(db: LearnDb, id: number): void {
  db.prepare(`DELETE FROM learn_artifacts WHERE id = ?`).run(id);
}
