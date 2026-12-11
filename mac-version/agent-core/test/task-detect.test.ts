/**
 * 任务边界检测器测试
 *
 * 验证启发式检测在多种场景下的正确性。
 * 运行: tsx --test test/task-detect.test.ts
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import { detectTaskBoundary } from "../src/orchestrator/task-detector.js";
import type { Turn } from "../src/types.js";

function makeTurn(
  id: string,
  userContent: string,
  fileChanges?: string[],
): Turn {
  return {
    id,
    timestamp: Date.now() + parseInt(id) * 1000,
    messages: [{ role: "user", content: userContent }],
    indexed: false,
    fileChanges,
  };
}

describe("detectTaskBoundary", () => {
  test("空缓冲区 → 无边界", () => {
    const result = detectTaskBoundary([]);
    assert.equal(result.isTask, false);
  });

  test("用户说 '完成了' → 触发边界", () => {
    const turns = [
      makeTurn("1", "修复 bug"),
      makeTurn("2", "测试通过，完成了"),
    ];
    const result = detectTaskBoundary(turns);
    assert.equal(result.isTask, true);
    assert.match(result.reason, /completion signal/);
  });

  test("用户说 '搞定了' → 触发边界", () => {
    const turns = [
      makeTurn("1", "实现登录功能"),
      makeTurn("2", "搞定了，测试通过"),
    ];
    const result = detectTaskBoundary(turns);
    assert.equal(result.isTask, true);
  });

  test("文件集合收敛 → 触发边界", () => {
    const turns = [
      makeTurn("1", "开始", ["a.ts", "b.ts"]),
      makeTurn("2", "继续", ["a.ts", "b.ts"]),
      makeTurn("3", "修改", ["a.ts"]),
    ];
    const result = detectTaskBoundary(turns);
    assert.equal(result.isTask, true);
    assert.match(result.reason, /file convergence/);
  });

  test("缓冲区超长 → 强制触发", () => {
    const turns = Array.from({ length: 13 }, (_, i) =>
      makeTurn(`${i}`, `turn ${i}`),
    );
    const result = detectTaskBoundary(turns);
    assert.equal(result.isTask, true);
    assert.match(result.reason, /pending buffer full/);
  });

  test("少量不相关 turn → 无边界", () => {
    const turns = [
      makeTurn("1", "开始", ["a.ts"]),
      makeTurn("2", "继续编辑", ["a.ts"]),
    ];
    const result = detectTaskBoundary(turns);
    assert.equal(result.isTask, false);
  });
});