/**
 * 双层召回测试
 *
 * 验证 TaskLayer + TurnLayer 的 BM25 搜索与融合排序。
 * 运行: tsx --test test/recall.test.ts
 *
 * 注意: 此测试不依赖 LLM API。
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import { TaskLayer } from "../src/context/task-layer.js";
import { TurnLayer } from "../src/context/turn-layer.js";
import { recall } from "../src/orchestrator/recall.js";
import type { Task, Turn } from "../src/types.js";

function makeTask(
  id: string,
  summary: string,
  keyFiles: string[] = [],
): Task {
  return {
    taskId: id,
    sessionId: "test-session",
    turnRange: { start: 0, end: 0 },
    summary,
    keyDecisions: [],
    keyFiles,
    completionSignal: "completed",
    createdAt: Date.now(),
  };
}

function makeTurn(
  id: string,
  taskId: string,
  summary: string,
  content: string,
): Turn {
  return {
    id,
    timestamp: Date.now(),
    messages: [
      { role: "system", content: summary },
      { role: "user", content: content },
      { role: "assistant", content: `处理了: ${content}` },
    ],
    summary,
    taskId,
    indexed: true,
    fileChanges: [],
  };
}

describe("recall", () => {
  test("空索引 → 返回空", async () => {
    const tl = new TaskLayer();
    const tr = new TurnLayer();
    const results = await recall("查询", tl, tr);
    assert.equal(results.length, 0);
  });

  test("单任务单 turn → 精准召回", async () => {
    const tl = new TaskLayer();
    const tr = new TurnLayer();

    const task = makeTask("t1", "实现用户登录功能");
    tl.addTask(task);

    const turn = makeTurn("turn1", "t1", "添加了 bcrypt 密码加密", "实现 bcrypt 加密");
    tr.addTurn(turn);

    const results = await recall("登录 密码加密", tl, tr);
    assert.ok(results.length > 0);
    assert.equal(results[0].task?.taskId, "t1");
    assert.match(results[0].snippet, /加密/);
  });

  test("多任务 → 命中最相关任务", async () => {
    const tl = new TaskLayer();
    const tr = new TurnLayer();

    // 任务 1: 登录
    const t1 = makeTask("t1", "用户登录功能，包括 OAuth2.0 集成");
    tl.addTask(t1);
    tr.addTurn(makeTurn("a1", "t1", "添加 OAuth 配置", "配置 OAuth2.0 client"));

    // 任务 2: 数据库
    const t2 = makeTask("t2", "PostgreSQL 数据库迁移，添加 users 表");
    tl.addTask(t2);
    tr.addTurn(makeTurn("a2", "t2", "迁移文件，创建 users 表", "CREATE TABLE users"));

    // 查询关于登录的
    const results = await recall("OAuth 登录", tl, tr);
    assert.ok(results.length > 0);
    assert.equal(results[0].task?.taskId, "t1");
  });

  test("精搜限定在命中任务内", async () => {
    const tl = new TaskLayer();
    const tr = new TurnLayer();

    const t1 = makeTask("t1", "实现支付功能");
    tl.addTask(t1);
    tr.addTurn(makeTurn("p1", "t1", "支付宝集成", "配置支付宝 SDK"));

    const t2 = makeTask("t2", "文件上传功能");
    tl.addTask(t2);
    tr.addTurn(makeTurn("p2", "t2", "配置 multer 中间件", "实现文件上传 API"));

    // 查询文件上传
    const results = await recall("文件上传 API", tl, tr);
    assert.ok(results.length > 0);
    // 应该命中 t2 而非 t1
    const taskIds = new Set(results.map((r) => r.task?.taskId));
    assert.ok(taskIds.has("t2"));
  });

  test("无匹配 → 空结果", async () => {
    const tl = new TaskLayer();
    const tr = new TurnLayer();

    const t1 = makeTask("t1", "前端页面样式调整");
    tl.addTask(t1);
    tr.addTurn(makeTurn("f1", "t1", "CSS 网格布局", "修改 flexbox 布局"));

    const results = await recall("数据库分片策略 PostgreSQL 查询优化", tl, tr);
    assert.equal(results.length, 0);
  });
});