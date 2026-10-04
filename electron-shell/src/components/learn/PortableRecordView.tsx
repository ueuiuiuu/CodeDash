/**
 * learn://record —— 便携记录（QuickRecorder / 快捷记录器的 UDash 移植）
 *
 * 布局对齐 Java 的 Main.initializeUI()：
 *   顶栏        今天日期(MM.dd) | 语录跑马灯 | 随机
 *   左栏按钮列  统计+年度热力图(同一格上下叠) / 生成学习周报 / 添加内容块 / 添加时间块 /
 *               设置存储地址 / 设置语录 / 新建切换文本 / 关闭
 *   右栏        搜索栏(默认隐藏) → 正文区 + 确认修改 → 待办区(固定高 180)
 *
 * 正文区与 Java 一样是「直接可编辑的文本」，「确认修改」把文本解析回结构再规范化写回。
 *
 * 有意偏离 Java 的三处：
 *   1. 单击任意一行就会弹对话框是 Java 的行为，会导致根本无法放置光标；
 *      这里改成双击打开对应的对话框，单击只是定位光标。
 *   2. Java 的「关闭」是 System.exit(0)；这里只关闭这个标签页。
 *   3. 风格完全跟随 CodeDash：配色走设计令牌（原 Java 的「设置颜色 / 切换风格」
 *      已移除，不存在本页自己的皮肤），按钮 / 输入框用 .learn-btn / .learn-input，
 *      对话框用通用的 .modal-*（见 record/RecordModal.tsx）。
 *
 * 比 Java 多的一个功能：左栏「生成学习周报」会把这周的学习时长与做题量
 * 聚合成 Markdown 落到资料文件夹（见 electron/record-report.ts）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { editorStore } from "../../store/editor";
import { learnStore } from "../../store/learn";
import { learnDocKey } from "../../store/virtual-docs";
import { useT } from "../../i18n";
import { type TimeEntryTarget } from "../../store/record-types";
import RecordContentDialog, { newContentDialogState, type ContentDialogState } from "./record/RecordContentDialog";
import RecordTimeDialog, { newTimeDialogState, parseTimeLineForEdit, type TimeDialogState } from "./record/RecordTimeDialog";
import RecordTodoPanel from "./record/RecordTodoPanel";
import RecordModal from "./record/RecordModal";
import RecordStatsDialog from "./record/RecordStatsDialog";
import RecordWeeklyDialog, { type WeeklyDialogState } from "./record/RecordWeeklyDialog";
import { RecordPathsDialog, RecordQuotesDialog } from "./record/RecordSettingsDialogs";
import { useRecord } from "./record/useRecord";

const DATE_LINE_RE = /^\d{1,2}\.\d{1,2}$/;
const TIME_OF_DAY_RE = /^(早上|中午|晚上)\s*:(.*)$/;
/** 跑马灯速度：Java 是 50ms 移动 1px，即 20px/s */
const MARQUEE_PX_PER_SEC = 20;

type SettingsKind = "paths" | "quotes" | null;

export default function PortableRecordView() {
  const t = useT();
  const { snap, error, loading } = useRecord();

  const [text, setText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [externalWarning, setExternalWarning] = useState(false);

  const [quote, setQuote] = useState("");
  const [marqueeDur, setMarqueeDur] = useState(30);
  const trackRef = useRef<HTMLDivElement>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [matches, setMatches] = useState<number[]>([]);
  const [matchIndex, setMatchIndex] = useState(-1);
  const [searchHint, setSearchHint] = useState<string | null>(null);

  const [todoSelected, setTodoSelected] = useState(-1);
  const [timeDialog, setTimeDialog] = useState<TimeDialogState | null>(null);
  const [contentDialog, setContentDialog] = useState<ContentDialogState | null>(null);
  const [statsMode, setStatsMode] = useState<"summary" | "heatmap" | null>(null);
  const [settings, setSettings] = useState<SettingsKind>(null);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [weekly, setWeekly] = useState<WeeklyDialogState | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const syncedTextRef = useRef<string>("");

  // ---- 快照 → 正文区 ----
  // 外部（Agent / 其他窗口）改了文件时：如果本地有未保存的编辑就保留并提示，
  // 否则直接覆盖 —— 否则一个字的手改就会把 AI 刚写的内容吞掉。
  useEffect(() => {
    if (!snap) return;
    if (snap.text === syncedTextRef.current) return;
    syncedTextRef.current = snap.text;
    setText((prev) => {
      if (dirty && prev !== "") {
        setExternalWarning(true);
        return prev;
      }
      setDirty(false);
      return snap.text;
    });
  }, [snap, dirty]);

  // 首次加载时把语录播起来（对应 Java 的 startMarquee 取 quotesList.get(0)）
  useEffect(() => {
    if (quote || !snap || snap.quotes.length === 0) return;
    setQuote(snap.quotes[0]);
  }, [snap, quote]);

  // 语录变了或宽度变了就重算跑马灯周期
  useEffect(() => {
    const width = trackRef.current?.scrollWidth ?? 0;
    if (!quote || width <= 0) return;
    const period = width / 2; // 两份文本 → 一个循环恰好走一份的宽度
    setMarqueeDur(Math.max(6, period / MARQUEE_PX_PER_SEC));
  }, [quote, snap]);

  const mutate = useCallback(async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  }, []);

  /** 把正文区文本解析回结构再写回（Java 的「确认修改」） */
  const saveText = useCallback(async () => {
    await mutate(async () => {
      await window.udash.recordSaveText(text);
      setDirty(false);
      setExternalWarning(false);
      setNotice("修改已保存");
    });
  }, [mutate, text]);

  const randomQuote = useCallback(() => {
    if (!snap || snap.quotes.length === 0) return;
    setQuote(snap.quotes[Math.floor(Math.random() * snap.quotes.length)]);
  }, [snap]);

  // ---- 双击正文行 → 打开对应对话框 ----
  const openDialogAtCaret = useCallback(() => {
    if (!snap) return;
    const el = textareaRef.current;
    if (!el) return;
    const lines = text.split("\n");
    const caret = el.selectionStart;
    let offset = 0;
    let lineIndex = 0;
    for (let i = 0; i < lines.length; i++) {
      if (offset + lines[i].length >= caret) {
        lineIndex = i;
        break;
      }
      offset += lines[i].length + 1;
    }
    const raw = lines[lineIndex] ?? "";
    const line = raw.replace(/\t/g, "").trim();
    if (!line || DATE_LINE_RE.test(line)) return;

    // 向上回溯最近的日期行（Java 同样做法；找不到用今天）
    let date = snap.today;
    for (let i = lineIndex - 1; i >= 0; i--) {
      const prev = (lines[i] ?? "").replace(/\t/g, "").trim();
      if (DATE_LINE_RE.test(prev)) {
        date = prev;
        break;
      }
    }

    const tod = TIME_OF_DAY_RE.exec(line);
    if (tod) {
      const parsed = parseTimeLineForEdit(line);
      if (!parsed) return;
      const target: TimeEntryTarget = {
        date,
        timeOfDay: tod[1],
        classHour: parsed.classHour,
        minutes: parsed.minutes,
        label: parsed.label,
        content: parsed.content,
      };
      setTimeDialog({ date, timeOfDay: tod[1], ...parsed, target });
      return;
    }

    const colon = line.indexOf(":");
    if (colon > 0) {
      const key = line.slice(0, colon).trim();
      const content = line.slice(colon + 1).trim();
      if (!key) return;
      setContentDialog({ date, key, content, target: { date, key } });
    }
  }, [snap, text]);

  // ---- 搜索（Java 的 searchtext / goToPrev / goToNext / clearHighlights）----
  const runSearch = useCallback(
    (query: string) => {
      const q = query.trim();
      if (!q) {
        setMatches([]);
        setMatchIndex(-1);
        setSearchHint(null);
        return;
      }
      // Java 把 * 当 .*?、? 当 .，忽略大小写
      const pattern = q.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*?").replace(/\?/g, ".");
      let re: RegExp;
      try {
        re = new RegExp(pattern, "gi");
      } catch {
        setSearchHint("搜索表达式不正确");
        return;
      }
      const found: number[] = [];
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        found.push(m.index);
        if (m.index === re.lastIndex) re.lastIndex++;
      }
      setMatches(found);
      setMatchIndex(found.length > 0 ? 0 : -1);
      setSearchHint(found.length > 0 ? `找到 ${found.length} 个匹配项` : "未找到匹配项");
      if (found.length > 0) selectMatch(found[0], q.length);
    },
    [text],
  );

  const selectMatch = useCallback((start: number, length: number) => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(start, start + length);
  }, []);

  const stepMatch = useCallback(
    (delta: number) => {
      if (matches.length === 0) return;
      const next = (matchIndex + delta + matches.length) % matches.length;
      setMatchIndex(next);
      selectMatch(matches[next], searchText.trim().length);
    },
    [matches, matchIndex, searchText, selectMatch],
  );

  const closeDialog = useCallback(() => {
    setTimeDialog(null);
    setContentDialog(null);
  }, []);

  /**
   * 一键生成学习周报。
   * 主进程负责聚合与落盘（electron/record-report.ts），这里只负责把它开出来：
   * 把生成的 Markdown 直接作为内容打开，同时通知左栏刷新资料文件夹树，
   * 让这个文件立刻出现在「文件夹」段里。
   */
  const [reportBusy, setReportBusy] = useState(false);
  const generateWeekly = useCallback(async () => {
    setReportBusy(true);
    setNotice(null);
    try {
      const res = await window.udash.recordWeeklyReport();
      if (!res.ok) {
        setWeekly({ ok: false, reason: res.reason, message: res.message ?? "生成失败" });
        return;
      }
      if (res.path && res.markdown !== undefined) {
        editorStore.openFile(res.path, res.markdown);
      }
      learnStore.notifyFilesChanged();
      setWeekly({
        ok: true,
        path: res.path,
        start: res.start,
        end: res.end,
        minutes: res.minutes ?? 0,
        practice: res.practice ?? 0,
      });
    } catch (e) {
      setWeekly({ ok: false, reason: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setReportBusy(false);
    }
  }, []);

  if (!snap) {
    return (
      <div className="record-doc">
        <div className="record-loading">
          {loading ? "正在读取便携记录…" : `读取失败：${error ?? "未知错误"}`}
        </div>
      </div>
    );
  }

  const todoCount = snap.todos.length;
  const todoSummary =
    todoCount === 0 ? "没有待办事项" : (() => {
      const nearest = snap.todos
        .map((t, i) => ({ i, t }))
        .filter(({ t }) => {
          const [y, m, d] = t.deadline.split("-").map(Number);
          return Math.trunc((new Date(y, m - 1, d).getTime() - Date.now()) / 86400000) >= 0;
        })
        .sort((a, b) => a.t.deadline.localeCompare(b.t.deadline))[0];
      if (!nearest) return "所有待办事项都已逾期";
      const [y, m, d] = nearest.t.deadline.split("-").map(Number);
      const days = Math.trunc((new Date(y, m - 1, d).getTime() - Date.now()) / 86400000);
      return `距离最近截止日期（${nearest.t.deadline}）剩余：${days} 天`;
    })();

  return (
    <div className="record-doc">
      {/* ── 顶栏 ── */}
      <div className="record-topbar">
        <span className="record-date">{snap.today}</span>
        <div className="record-marquee" title={quote}>
          <div ref={trackRef} className="record-marquee-track" style={{ animationDuration: `${marqueeDur}s` }}>
            <span className="record-marquee-text">{quote || "（还没有语录）"}</span>
            <span className="record-marquee-text">{quote || "（还没有语录）"}</span>
          </div>
        </div>
        <button className="learn-btn" onClick={randomQuote} title="随机换一条语录">
          随机
        </button>
        <button
          className={`learn-btn ${searchOpen ? "active" : ""}`}
          onClick={() => setSearchOpen((v) => !v)}
          title="搜索（Java 版隐藏了这个面板，这里补一个开关）"
        >
          搜索
        </button>
      </div>

      {/* ── 主内容 ── */}
      <div className="record-main">
        {/* 左栏按钮列 */}
        <div className="record-left">
          <div className="record-action-group">
            <button className="learn-btn" onClick={() => setStatsMode("summary")}>
              统计
            </button>
            <button className="learn-btn" onClick={() => setStatsMode("heatmap")}>
              年度热力图
            </button>
          </div>
          <button
            className="learn-btn"
            onClick={generateWeekly}
            disabled={reportBusy}
            title="把这周的学习时长与做题量汇总成 Markdown，存进资料文件夹"
          >
            {reportBusy ? "生成中…" : "生成学习周报"}
          </button>
          <button className="learn-btn" onClick={() => setContentDialog(newContentDialogState(snap.doc))}>
            添加内容块
          </button>
          <button className="learn-btn" onClick={() => setTimeDialog(newTimeDialogState(snap.doc))}>
            添加时间块
          </button>
          <button className="learn-btn" onClick={() => setSettings("paths")}>
            设置存储地址
          </button>
          <button className="learn-btn" onClick={() => setSettings("quotes")}>
            设置语录
          </button>
          <button className="learn-btn" onClick={() => setSwitchOpen(true)}>
            新建/切换文本
          </button>
          <button className="learn-btn" onClick={() => editorStore.closeFile(learnDocKey({ kind: "record" }))}>
            关闭
          </button>
        </div>

        {/* 右栏 */}
        <div className="record-right">
          {searchOpen && (
            <div className="record-search">
              <input
                className="learn-input"
                value={searchText}
                placeholder="搜索正文，支持 * 与 ?"
                autoFocus
                onChange={(e) => setSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") runSearch(searchText);
                }}
              />
              <button className="learn-btn" onClick={() => runSearch(searchText)} title="搜索">
                🔍
              </button>
              <button className="learn-btn" onClick={() => stepMatch(-1)} title="上一个">
                ↑
              </button>
              <button className="learn-btn" onClick={() => stepMatch(1)} title="下一个">
                ↓
              </button>
              <button
                className="learn-btn"
                onClick={() => {
                  setSearchText("");
                  setMatches([]);
                  setMatchIndex(-1);
                  setSearchHint(null);
                }}
                title="清除高亮"
              >
                ✕
              </button>
              {searchHint && <span className="record-search-hint">{searchHint}</span>}
            </div>
          )}

          <div className="record-text-panel">
            <textarea
              ref={textareaRef}
              className="record-textarea"
              value={text}
              spellCheck={false}
              placeholder={"还没有任何记录。\n点左侧「添加时间块 / 添加内容块」开始，或者直接让右侧 AI 帮你记。"}
              onChange={(e) => {
                setText(e.target.value);
                setDirty(true);
                setNotice(null);
              }}
              onDoubleClick={openDialogAtCaret}
            />
            <div className="record-text-actions">
              <span className="record-hint-inline">单击定位光标，双击一行可编辑该条目</span>
              {(dirty || notice) && (
                <>
                  {dirty && (
                    <button className="learn-btn primary" onClick={saveText}>
                      确认修改
                    </button>
                  )}
                  {notice && <span className="record-notice-inline">{notice}</span>}
                </>
              )}
            </div>
          </div>

          {externalWarning && (
            <div className="record-warn">
              记录文件已被外部修改（可能是右侧 AI 写入的）。你在这里有未保存的编辑，
              直接点「确认修改」会用当前内容覆盖外部改动。
              <button className="learn-btn" onClick={() => setExternalWarning(false)}>
                知道了
              </button>
            </div>
          )}

          <RecordTodoPanel todos={snap.todos} selected={todoSelected} onSelect={setTodoSelected} />
        </div>
      </div>

      {/* ── 弹窗 ── */}
      {timeDialog && <RecordTimeDialog doc={snap.doc} state={timeDialog} onClose={closeDialog} />}
      {contentDialog && <RecordContentDialog doc={snap.doc} state={contentDialog} onClose={closeDialog} />}
      {statsMode && <RecordStatsDialog mode={statsMode} snap={snap} onClose={() => setStatsMode(null)} />}
      {weekly && <RecordWeeklyDialog state={weekly} onClose={() => setWeekly(null)} />}

      {settings === "paths" && <RecordPathsDialog config={snap.config} onClose={() => setSettings(null)} />}
      {settings === "quotes" && (
        <RecordQuotesDialog config={snap.config} quotes={snap.quotes} onClose={() => setSettings(null)} />
      )}

      {switchOpen && (
        <RecordModal title="新建/切换文本" width={500} onClose={() => setSwitchOpen(false)}>
          <div className="record-hint">当前文件: {snap.config.recordPath}</div>
          <div className="record-switch-actions">
            <button
              className="learn-btn"
              onClick={async () => {
                await mutate(async () => {
                  await window.udash.recordPickFile("new");
                  setSwitchOpen(false);
                });
              }}
            >
              新建文本
            </button>
            <button
              className="learn-btn"
              onClick={async () => {
                await mutate(async () => {
                  await window.udash.recordPickFile("open");
                  setSwitchOpen(false);
                });
              }}
            >
              切换文本
            </button>
          </div>
        </RecordModal>
      )}

      {/* 隐藏节点：把 t 用上，避免未使用告警同时保持可本地化 */}
      <span hidden>{t("learn.record.title")}</span>
      <span hidden>{todoSummary}</span>
    </div>
  );
}
