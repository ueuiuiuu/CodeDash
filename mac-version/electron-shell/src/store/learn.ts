/**
 * learn 模式的前端轻量状态
 *
 * 两个职责：
 *   1. 「问AI」结构化投递通道 —— 题目视图（中间区域）向 ChatPanel（右栏）投递请求。
 *      之所以不直连模型：中间区域和右栏是两个互不相识的组件树，而 ChatPanel 才持有
 *      会话、模式与发送逻辑。这里只做一次性事件派发，不保存会话消息。
 *   2. 题库数据变更信号 —— 任何一次增删改后 bump 一个版本号，让左栏导航与各个
 *      虚拟文档视图重新拉取数据（这些视图跨标签页并存，彼此无法直接通知）。
 *
 * 沿用 store/editor.ts 的手写 subscribe/notify 模式，不引入状态库。
 */

import type { LearnQuestion } from "./learn-types";

// ============================================================
// 「问AI」投递
// ============================================================

/** 标记块的开始/结束，与 agent-core 的 buildStudySystemPrompt 约定一致 */
export const ASK_PAYLOAD_OPEN = "<<learn:ask-question>>";
export const ASK_PAYLOAD_CLOSE = "<<end>>";

export type LearnAskRequest = {
  /** 显示在会话里的用户消息（给用户看的中文摘要） */
  displayText: string;
  /** 实际发给模型的内容（含标记块的结构化 JSON） */
  payload: string;
  questionId?: number;
};

/** 把结构化对象包成带标记的文本块 */
export function buildAskPayload(body: Record<string, unknown>): string {
  return `${ASK_PAYLOAD_OPEN}\n${JSON.stringify(body, null, 2)}\n${ASK_PAYLOAD_CLOSE}`;
}

/** 判断一段用户消息是否是「问AI」投递（用于提示词/调试判断） */
export function isAskPayload(text: string): boolean {
  return text.trimStart().startsWith(ASK_PAYLOAD_OPEN);
}

/** 生成题目摘要，用作会话里的显示文本 */
export function questionDisplayLabel(question: Pick<LearnQuestion, "id" | "question_text">): string {
  const raw = (question.question_text ?? "").replace(/\s+/g, " ").trim();
  const short = raw.length > 40 ? `${raw.slice(0, 40)}…` : raw;
  return `[问AI] 第 ${question.id} 题${short ? `：${short}` : ""}`;
}

type Listener = () => void;
type AskListener = (req: LearnAskRequest) => void;

const _listeners = new Set<Listener>();
const _askListeners = new Set<AskListener>();
const _fileListeners = new Set<Listener>();
const _recordListeners = new Set<Listener>();

/** ChatPanel 尚未挂载时暂存一条投递，挂载后立刻补发 */
let _pendingAsk: LearnAskRequest | null = null;
let _bankRevision = 0;
let _filesRevision = 0;
let _recordRevision = 0;

export const learnStore = {
  /** 题库数据版本号；每次变更自增，视图据此重新拉取 */
  get bankRevision(): number {
    return _bankRevision;
  },

  /** 资料文件夹版本号；Agent 写完文件后自增，左栏文件树据此刷新 */
  get filesRevision(): number {
    return _filesRevision;
  },

  /** 便携记录版本号；正文/待办/语录一旦变更自增，记录窗口据此重新拉取 */
  get recordRevision(): number {
    return _recordRevision;
  },

  subscribe(fn: Listener): () => void {
    _listeners.add(fn);
    return () => {
      _listeners.delete(fn);
    };
  },

  /** 订阅资料文件夹变更（Agent 写文件 / 刷新文件树） */
  subscribeFiles(fn: Listener): () => void {
    _fileListeners.add(fn);
    return () => {
      _fileListeners.delete(fn);
    };
  },

  /** 资料文件夹内容可能已变化（Agent 写完文件后由 onRefreshTree 触发） */
  notifyFilesChanged(): void {
    _filesRevision++;
    for (const fn of _fileListeners) fn();
  },

  /** 题库发生写入变更（新增/编辑/删除/收藏/练习记录）后调用 */
  notifyBankChanged(): void {
    _bankRevision++;
    for (const fn of _listeners) fn();
  },

  /** 订阅便携记录变更 */
  subscribeRecord(fn: Listener): () => void {
    _recordListeners.add(fn);
    return () => {
      _recordListeners.delete(fn);
    };
  },

  /** 便携记录发生写入变更（自己写的或 Agent 写的）后调用 */
  notifyRecordChanged(): void {
    _recordRevision++;
    for (const fn of _recordListeners) fn();
  },

  /** 中间区域发起「问AI」 */
  askAi(req: LearnAskRequest): void {
    if (_askListeners.size === 0) {
      // 右栏还没就绪（例如刚切到 learn 模式），暂存待补发
      _pendingAsk = req;
      return;
    }
    for (const fn of _askListeners) fn(req);
  },

  /** ChatPanel 订阅投递；若有暂存请求会立即回调一次 */
  subscribeAsk(fn: AskListener): () => void {
    _askListeners.add(fn);
    if (_pendingAsk) {
      const pending = _pendingAsk;
      _pendingAsk = null;
      fn(pending);
    }
    return () => {
      _askListeners.delete(fn);
    };
  },
};

/**
 * 把主进程的题库 / 便携记录变更事件接到版本号上。
 *
 * 为什么需要：study 模式的题库与记录工具经 host RPC 直接写库/写文件，渲染进程无从感知，
 * 已打开的题库 / 收藏 / 统计 / 记录视图会停在旧数据上。主进程在写入后广播
 * learn:bank-changed 与 learn:record-changed，这里转成版本号自增，让视图重新拉取。
 *
 * 幂等：重复调用只订阅一次。应在 learn 布局挂载时调用一次。
 */
let _bankBridgeBound = false;
export function bindLearnBankEvents(): void {
  if (_bankBridgeBound) return;
  if (typeof window === "undefined" || typeof window.udash?.onLearnBankChanged !== "function") return;
  _bankBridgeBound = true;
  window.udash.onLearnBankChanged(() => learnStore.notifyBankChanged());
  window.udash.onRecordChanged(() => learnStore.notifyRecordChanged());
}
