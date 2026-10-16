/**
 * 同步模式的阻塞压缩测试
 *
 * 验证五件事：
 *   1. 同步模式在越过 syncHotThreshold 时产出 full 压缩任务（不会产出 cold/warm ——
 *      那两级改的是任务摘要，而同步模式不注入任务摘要，压了也没用）；
 *   2. 阈值用的是 syncHotThreshold(0.9) 而不是级联的 cascadeWarn(0.8)；
 *   3. 压缩摘要写回会话后，buildMessages 用它替代被覆盖轮次的原文，token 实打实降下来；
 *   4. 会话继续变长时再压缩，只把未覆盖的轮次交给模型（输入不随会话长度增长），
 *      并带上旧摘要一起合并；
 *   5. 保留的那几轮自己就超阈值时不做徒劳的压缩。
 *
 * 运行: npx tsx --test test/sync-compression.test.ts
 * 不依赖 LLM：压缩执行器用桩替代；上下文预算临时压到 10k，免得造几十万字符的轮次。
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import {
  ContextManager,
  type CompressionExecutor,
  type CompressionTask,
} from "../src/context/context-manager.js";
import { TaskLayer } from "../src/context/task-layer.js";
import { config } from "../src/config.js";
import type { Turn } from "../src/types.js";

/** 估算规则是 字符数 / 3.5，这里按目标 token 反推字符数 */
const charsForTokens = (tokens: number) => Math.round(tokens * 3.5);

/** 造一个轮次。内容以 `TURN{index} ` 开头，便于断言它有没有被注入 */
function makeTurn(index: number, tokens: number): Turn {
  return {
    id: `turn-${index}`,
    timestamp: Date.now(),
    messages: [{ role: "user", content: `TURN${index} ` + "x".repeat(charsForTokens(tokens)) }],
    indexed: true,
  };
}

/** n 个轮次，每个 tokens 大小 */
const makeTurns = (n: number, tokens: number) =>
  Array.from({ length: n }, (_, i) => makeTurn(i, tokens));

/** 压缩执行器桩：只记参数，返回固定摘要 */
function makeExecutorSpy(): {
  executor: CompressionExecutor;
  fullCalls: Array<{ turns: Turn[]; ratio: number; preserveLast: number; previousSummary?: string }>;
} {
  const fullCalls: Array<{
    turns: Turn[];
    ratio: number;
    preserveLast: number;
    previousSummary?: string;
  }> = [];
  const executor: CompressionExecutor = {
    compressCold: async () => new Map(),
    compressWarm: async () => new Map(),
    compressFull: async (turns, ratio, preserveLast, previousSummary) => {
      fullCalls.push({ turns, ratio, preserveLast, previousSummary });
      return "这是一段合并后的摘要";
    },
  };
  return { executor, fullCalls };
}

/** 临时把上下文预算压小，让测试不用造几十万字符的轮次 */
async function withSmallBudget<T>(fn: () => Promise<T> | T): Promise<T> {
  const saved = { ...config.context };
  config.context.maxTokens = 10_000;
  config.context.targetTokens = 8_000;
  try {
    return await fn();
  } finally {
    Object.assign(config.context, saved);
  }
}

/** messages 里出现的轮次标记（只取 `TURNn` 这一段，填充字符不参与比较） */
const turnMarkers = (messages: Array<{ content: unknown }>) =>
  messages
    .map((m) => (typeof m.content === "string" ? m.content : ""))
    .filter((t) => t.startsWith("TURN"))
    .map((t) => t.slice(0, t.indexOf(" ")));

describe("同步模式的阻塞压缩", () => {
  test("越过 syncHotThreshold 产出 full 任务，远低于阈值时不产出", async () => {
    await withSmallBudget(() => {
      const ctx = new ContextManager(new TaskLayer(), "sync");
      // 6 轮 × 2000 token ≈ 12000，120% 超阈值；保留的 3 轮约 6000，压得动
      const turns = makeTurns(6, 2_000);

      const hot = ctx.buildMessages(turns, turns, [], "sys");
      assert.equal(hot.compressionTask?.type, "full");
      // 压缩任务里带的是全部轮次；真正压哪一段由 runTurn 按已有摘要裁剪
      assert.equal((hot.compressionTask as { turns: Turn[] }).turns.length, 6);
      // 必须带"保留最近 N 轮"，否则摘要会把刚发生的事也压掉
      assert.equal(
        (hot.compressionTask as { preserveLast: number }).preserveLast,
        config.compression.preserveLastTurns,
      );

      // 1 轮 2000 token ≈ 20%，不触发
      const cold = ctx.buildMessages(turns.slice(0, 1), turns.slice(0, 1), [], "sys");
      assert.equal(cold.compressionTask, undefined);
    });
  });

  test("同步模式只会拿到 full 级别的任务", async () => {
    await withSmallBudget(() => {
      const ctx = new ContextManager(new TaskLayer(), "sync");
      const turns = makeTurns(6, 2_000);
      assert.equal(ctx.buildMessages(turns, turns, [], "sys").compressionTask?.type, "full");
    });
  });

  test("阈值用 syncHotThreshold，不是级联的 cascadeWarn", async () => {
    await withSmallBudget(() => {
      // 2000×4 + 500 ≈ 8500 token = 85%，落在 cascadeWarn(0.8) 与 syncHotThreshold(0.9) 之间
      const turns = [...makeTurns(4, 2_000), makeTurn(4, 500)];

      const sync = new ContextManager(new TaskLayer(), "sync");
      assert.equal(
        sync.buildMessages(turns, turns, [], "sys").compressionTask,
        undefined,
        "同步模式在 85% 时不应该压缩",
      );

      // 异步模式注入时会把消息截断到 targetTokens，那样就看不出"级联 85% 已经触发"了。
      // 这里把目标线抬到与上限齐平，让异步侧看到真实的 85%。
      config.context.targetTokens = config.context.maxTokens;
      const async = new ContextManager(new TaskLayer(), "async");
      assert.ok(
        async.buildMessages(turns, turns, [], "sys").compressionTask,
        "异步模式在 85% 时应该已经有级联任务",
      );
    });
  });

  test("可压缩的轮次不够保留时（<= preserveLast）不产出任务", async () => {
    await withSmallBudget(() => {
      const ctx = new ContextManager(new TaskLayer(), "sync");
      const turns = makeTurns(1, 11_000); // 远超阈值，但只有一轮
      assert.equal(ctx.buildMessages(turns, turns, [], "sys").compressionTask, undefined);
    });
  });

  test("保留轮次自己就顶到阈值时不做徒劳的压缩", async () => {
    await withSmallBudget(() => {
      const ctx = new ContextManager(new TaskLayer(), "sync");
      // 最后 3 轮各 3500 ≈ 10500 > 0.9 * 10000：压前面的历史也没用，摘要之外照样超
      const turns = [...makeTurns(1, 2_000), makeTurn(1, 3_500), makeTurn(2, 3_500), makeTurn(3, 3_500)];
      assert.equal(ctx.buildMessages(turns, turns, [], "sys").compressionTask, undefined);
    });
  });

  test("手动模式永远不压缩", async () => {
    await withSmallBudget(() => {
      const ctx = new ContextManager(new TaskLayer(), "manual");
      const turns = makeTurns(4, 11_000);
      assert.equal(ctx.buildMessages(turns, turns, [], "sys").compressionTask, undefined);
    });
  });

  test("摘要替代被覆盖轮次的原文，压缩后 token 明显下降", async () => {
    await withSmallBudget(async () => {
      const ctx = new ContextManager(new TaskLayer(), "sync");
      // 10 轮 × 1100 ≈ 11000 token（110%），压缩后只剩 3 轮 + 一段摘要
      const turns = makeTurns(10, 1_100);
      const { executor } = makeExecutorSpy();
      ctx.setCompressionExecutor(executor);

      const before = ctx.buildMessages(turns, turns, [], "sys");
      assert.equal(before.compressionTask?.type, "full");

      // 模拟 runTurn：阻塞压缩 -> 写回会话 -> 用新摘要重新装消息
      const summary = await ctx.runBlockingCompression(before.compressionTask as CompressionTask);
      assert.equal(summary, "这是一段合并后的摘要");

      const coveredTurns = turns.length - config.compression.preserveLastTurns;
      const after = ctx.buildMessages(turns, turns, [], "sys", {
        text: summary as string,
        coveredTurns,
      });

      const texts = after.messages.map((m) => (typeof m.content === "string" ? m.content : ""));
      assert.ok(
        texts.some((t) => t.includes("[上下文压缩摘要]")),
        "摘要要以 system 消息注入",
      );
      assert.deepEqual(
        turnMarkers(after.messages),
        turns.slice(coveredTurns).map((t) => t.id.replace("turn-", "TURN")),
        "只保留未被摘要覆盖的轮次，且顺序不变",
      );
      assert.ok(
        after.totalTokens < before.totalTokens / 2,
        `压缩后 token 应显著下降：${before.totalTokens} -> ${after.totalTokens}`,
      );
      // 压缩之后再装一次不应该再触发压缩，否则每轮都要重压一遍
      assert.equal(after.compressionTask, undefined);
    });
  });

  test("对话继续变长后再压缩：只压未覆盖的轮次，并带上旧摘要合并", async () => {
    await withSmallBudget(async () => {
      const ctx = new ContextManager(new TaskLayer(), "sync");
      const { executor, fullCalls } = makeExecutorSpy();
      ctx.setCompressionExecutor(executor);

      // 第一次：10 轮压缩掉前 7 轮
      const first = makeTurns(10, 1_100);
      const coveredTurns = first.length - config.compression.preserveLastTurns;
      assert.equal(coveredTurns, 7);

      // 之后又聊了 6 轮
      const later = makeTurns(16, 1_100);
      const second = ctx.buildMessages(later, later, [], "sys", {
        text: "第一段摘要",
        coveredTurns,
      });
      assert.equal(second.compressionTask?.type, "full");

      const compressible = later.slice(coveredTurns);
      await ctx.runBlockingCompression({
        ...(second.compressionTask as CompressionTask),
        turns: compressible,
        previousSummary: "第一段摘要",
      });

      assert.equal(fullCalls.length, 1);
      assert.equal(
        fullCalls[0].turns.length,
        later.length - coveredTurns,
        "只压还没被摘要覆盖的轮次，输入不随会话长度增长",
      );
      assert.equal(fullCalls[0].previousSummary, "第一段摘要");
    });
  });
});
