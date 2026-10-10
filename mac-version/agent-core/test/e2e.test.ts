/**
 * 端到端测试 — 不依赖 LLM API
 *
 * 测试 JSON-RPC 协议、状态机、Session 持久化。
 * 运行: tsx --test test/e2e.test.ts
 *
 * 此测试模拟 Qt 发送 JSON-RPC 请求，验证基本协议正确性。
 * LLM 相关的 agent/chat 端到端测试需要配置 API key 后手动运行。
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import { JsonRpcServer } from "../src/ipc/jsonrpc.js";
import type { JsonRpcRequest, JsonRpcResponse } from "../src/types.js";
import { SessionManager } from "../src/session/session.js";
import { SessionStore } from "../src/session/session-store.js";
import type { Session, Turn } from "../src/types.js";

// 用 pipe 方式测试 JSON-RPC server
// 注: 此处测试 server 核心逻辑, 非完整 stdio

describe("JSON-RPC 协议", () => {
  function parseResponse(line: string): JsonRpcResponse {
    return JSON.parse(line);
  }

  test("health 返回 ok", async () => {
    const server = new JsonRpcServer();
    server.on("health", async () => ({ status: "ok" }));
    server.start();

    // 模拟 Qt 发来的 JSON-RPC 请求
    const req: JsonRpcRequest = {
      jsonrpc: "2.0",
      method: "health",
      id: 1,
    };

    process.stdin.emit("data", JSON.stringify(req) + "\n");

    // 注: 由于 stdout 不可在测试中简单捕获,
    // 此测试仅验证 handler 注册不报错
    // 实际调试: 通过 tsx src/index.ts 手动测试
  });
});

describe("会话状态机", () => {
  test("合法状态转换", () => {
    const session: Session = {
      id: "test-1",
      state: "idle",
      turns: [],
      tasks: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const sm = new SessionManager(session);

    sm.transition("thinking");
    assert.equal(session.state, "thinking");

    sm.transition("executing_tools");
    assert.equal(session.state, "executing_tools");

    sm.transition("thinking");
    assert.equal(session.state, "thinking");

    sm.transition("done");
    assert.equal(session.state, "done");
  });

  test("非法状态转换抛错", () => {
    const session: Session = {
      id: "test-2",
      state: "idle",
      turns: [],
      tasks: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const sm = new SessionManager(session);

    assert.throws(() => sm.transition("executing_tools"), /Invalid state/);
    assert.throws(() => sm.transition("done"), /Invalid state/);
  });
});

describe("Session 持久化", () => {
  test("创建 → 保存 → 加载", () => {
    const testDir = "./test-sessions";
    const store = new SessionStore(testDir);

    const session = store.create();
    assert.ok(session.id);
    assert.equal(session.state, "idle");

    const loaded = store.load(session.id);
    assert.ok(loaded);
    assert.equal(loaded.id, session.id);

    // cleanup
    store.delete(session.id);
  });

  test("追加 turn", () => {
    const testDir = "./test-sessions";
    const store = new SessionStore(testDir);

    const session = store.create();
    const sm = new SessionManager(session);

    const turn: Turn = {
      id: "turn-1",
      timestamp: Date.now(),
      messages: [{ role: "user", content: "hello" }],
      indexed: false,
    };

    sm.addTurn(turn);
    store.save(session);

    const loaded = store.load(session.id)!;
    assert.equal(loaded.turns.length, 1);
    assert.equal(loaded.turns[0].id, "turn-1");

    // cleanup
    store.delete(session.id);
  });

  test("listIds 列出所有会话", () => {
    const testDir = "./test-sessions";
    const store = new SessionStore(testDir);

    store.create();
    store.create();

    const ids = store.listIds();
    assert.ok(ids.length >= 2);

    // cleanup
    for (const id of ids) store.delete(id);
  });
});