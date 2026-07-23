/**
 * 会话状态机
 *
 * 管理单个会话的状态转换与 turn 日志。
 * 状态: idle → thinking → executing_tools → done → idle
 */

import type { Session, SessionState, Turn, Message } from "../types.js";

const TRANSITIONS: Record<SessionState, SessionState[]> = {
  idle: ["thinking", "idle"],
  thinking: ["thinking", "executing_tools", "done"],
  executing_tools: ["executing_tools", "thinking", "done"],
  done: ["idle", "thinking"],
};

export class SessionManager {
  #session: Session;
  #onChange?: () => void;

  constructor(session: Session, onChange?: () => void) {
    this.#session = session;
    this.#onChange = onChange;
  }

  get session(): Readonly<Session> {
    return this.#session;
  }

  /** 尝试状态迁移，非法则抛错 */
  transition(to: SessionState): void {
    const allowed = TRANSITIONS[this.#session.state];
    if (!allowed.includes(to)) {
      // 安全兜底：如果状态已 done 但试图执行工具，自动回退到 thinking
      // 这通常发生在异步时序边缘情况（如自动化任务回调与用户输入竞争）
      if (this.#session.state === "done" && to === "executing_tools") {
        this.#session.state = "thinking";
        this.#session.updatedAt = Date.now();
        this.#onChange?.();
        return;
      }
      throw new Error(
        `Invalid state transition: ${this.#session.state} → ${to}. Allowed: [${allowed.join(", ")}]`,
      );
    }
    this.#session.state = to;
    this.#session.updatedAt = Date.now();
    this.#onChange?.();
  }

  /** 追加一个 turn */
  addTurn(turn: Turn): void {
    this.#session.turns.push(turn);
    this.#session.updatedAt = Date.now();
    this.#onChange?.();
  }

  /** 获取最近的 N 个 turn */
  recentTurns(n: number): Turn[] {
    return this.#session.turns.slice(-n);
  }

  /** 获取会话中所有任务的 turn 范围 */
  getTaskTurns(taskId: string): Turn[] {
    return this.#session.turns.filter((t) => t.taskId === taskId);
  }

  /** 估算会话当前总 token 数 (简易字符估算) */
  estimateTokens(): number {
    let tokens = 0;
    for (const turn of this.#session.turns) {
      for (const msg of turn.messages) {
        tokens += Math.ceil(msg.content.length / 3.5);
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            tokens += Math.ceil(tc.function.arguments.length / 3.5);
          }
        }
      }
    }
    return tokens;
  }
}