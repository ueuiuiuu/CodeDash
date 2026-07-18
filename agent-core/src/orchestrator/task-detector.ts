/**
 * 任务边界检测器 — 启发式方法
 *
 * 检测多个 turn 是否构成了一个完整的编程任务，
 * 用于触发 IndexerAgent 的任务摘要与 TaskLayer 索引。
 *
 * 启发式信号:
 *   - 文件变更集合收敛 (连续 turn 操作相同的文件)
 *   - 用户结束语 (完成/好了/下一步等)
 *   - 用户切换话题 (文件变更集合突变)
 */

import type { Turn } from "../types.js";
import { contentToStr } from "../types.js";

const COMPLETION_SIGNALS = [
  "完成了", "搞定了", "好了", "done", "ok", "没问题",
  "可以了", "就这样", "that works", "looks good",
  "下一个", "接下来吧", "还有什么", "what's next",
];

const MAX_PENDING_TURNS = 12; // 缓冲区超过此值强制切分

type DetectionResult = {
  isTask: boolean;
  reason: string;
};

export function detectTaskBoundary(pendingTurns: Turn[]): DetectionResult {
  if (pendingTurns.length === 0) {
    return { isTask: false, reason: "no pending turns" };
  }

  // 1. 强制切分: 缓冲区过长
  if (pendingTurns.length >= MAX_PENDING_TURNS) {
    return { isTask: true, reason: `pending buffer full (${pendingTurns.length} turns)` };
  }

  // 2. 检测用户结束语 (仅检查最后一个 turn)
  const lastTurn = pendingTurns[pendingTurns.length - 1];
  for (const msg of lastTurn.messages) {
    if (msg.role === "user") {
      const lower = contentToStr(msg.content).toLowerCase();
      for (const signal of COMPLETION_SIGNALS) {
        if (lower.includes(signal)) {
          return { isTask: true, reason: `completion signal: "${signal}"` };
        }
      }
    }
  }

  // 3. 检测文件变更收敛
  if (pendingTurns.length >= 3) {
    const fileSets = pendingTurns.map((t) => {
      const files = new Set<string>();
      if (t.fileChanges) {
        for (const f of t.fileChanges) files.add(f);
      }
      return files;
    });

    // 检查最近 3 个 turn 的文件集合是否高度重叠
    const last3 = fileSets.slice(-3);
    let overlapCount = 0;
    for (const f of last3[0] ?? []) {
      if (last3[1]?.has(f) || last3[2]?.has(f)) overlapCount++;
    }
    const totalFiles = [...new Set(last3.flatMap((s) => [...s]))].length;
    const overlapRatio = totalFiles > 0 ? overlapCount / totalFiles : 0;

    // 高重叠且文件数开始减少 → 任务收敛
    if (overlapRatio > 0.6 && fileSets.length >= 2) {
      if ((last3[0]?.size ?? 0) <= (last3[1]?.size ?? 0)) {
        return { isTask: true, reason: `file convergence (${overlapRatio.toFixed(1)} overlap)` };
      }
    }
  }

  // 4. 检测话题切换: 文件变更集合突变
  if (pendingTurns.length >= 4) {
    const mid = Math.floor(pendingTurns.length / 2);
    const firstHalf = pendingTurns.slice(0, mid);
    const secondHalf = pendingTurns.slice(mid);

    const firstFiles = new Set(firstHalf.flatMap((t) => t.fileChanges ?? []));
    const secondFiles = new Set(secondHalf.flatMap((t) => t.fileChanges ?? []));

    let topicSwitch = 0;
    for (const f of secondFiles) {
      if (!firstFiles.has(f)) topicSwitch++;
    }

    if (firstFiles.size > 0 && topicSwitch >= 2 && topicSwitch >= secondFiles.size * 0.5) {
      return { isTask: true, reason: "topic switch detected (file set changed)" };
    }
  }

  return { isTask: false, reason: "no boundary detected" };
}