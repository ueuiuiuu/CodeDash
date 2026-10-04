/**
 * MCP 插件链路测试
 *
 * 运行: npx tsx --test test/mcp.test.ts
 *
 * 覆盖的是「插件能被模型用上」这条链路的几个必经环节：
 *   1. 配置往返 + mcp-admin 的「不可删」约定
 *   2. 示例插件端到端：start → tools/list → tools/call → stop
 *   3. 工具注册/注销（含 mcp-admin 起停两次不再抛 Tool already registered）
 *   4. 空闲超时自动停止
 *   5. MCP 握手：initialize 之后必须补发 notifications/initialized
 *
 * 注意: 不依赖 LLM API，也不依赖网络。
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { McpClient } from "../src/mcp/client.js";
import { McpManager } from "../src/mcp/manager.js";
import { ToolRegistry } from "../src/tools/registry.js";
import type { McpServerConfig } from "../src/mcp/types.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 仓库里随包携带的示例插件（零依赖 CommonJS） */
const DEMO_SERVER = path.resolve(HERE, "..", "mcp", "demo-server.cjs");

/** agent-core 跑在 node/tsx 下，所以 process.execPath 就是 node 本身 */
const DEMO_CONFIG: McpServerConfig = {
  name: "demo",
  description: "内置示例插件",
  command: process.execPath,
  args: [DEMO_SERVER],
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 进程是否还活着（`kill(pid, 0)` 只做存在性检查） */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 轮询等待进程退出 */
async function waitUntilDead(pid: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await sleep(50);
  }
  return !isAlive(pid);
}

// ============================================================
// 1. 配置
// ============================================================

describe("MCP 配置", () => {
  let cfg: typeof import("../src/config.js");

  test("准备隔离的配置目录", async () => {
    // CONFIG_DIR 是模块加载时算出来的，所以必须先设环境变量再动态 import
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "udash-mcp-test-"));
    process.env.UDASH_CONFIG_DIR = dir;
    cfg = await import("../src/config.js");
    assert.ok(fs.existsSync(DEMO_SERVER), `示例插件缺失: ${DEMO_SERVER}`);
  });

  test("默认配置同时包含内置 mcp-admin 与示例插件 demo", () => {
    const names = cfg.config.mcp.servers.map((s) => s.name);
    assert.ok(names.includes("mcp-admin"), "mcp-admin 应当始终存在");
    assert.ok(names.includes("demo"), "示例插件 demo 应当在默认配置里");

    const demo = cfg.config.mcp.servers.find((s) => s.name === "demo")!;
    assert.equal(demo.command, process.execPath);
    assert.equal(demo.enabled, true);
    assert.equal(demo.autoStart, false, "示例插件不该随会话自动启动");
    assert.ok(demo.args[0].endsWith("demo-server.cjs"));
  });

  test("配置落盘后能原样读回", () => {
    cfg.config.mcp.servers.push({
      name: "roundtrip",
      description: "往返测试",
      command: "node",
      args: ["-e", "0"],
    });
    cfg.saveConfig();

    const raw = JSON.parse(
      fs.readFileSync(path.join(process.env.UDASH_CONFIG_DIR!, "config.json"), "utf-8"),
    );
    assert.ok(
      raw.mcpServers.some((s: { name: string }) => s.name === "roundtrip"),
      "落盘文件里应当有 roundtrip",
    );

    cfg.loadConfig();
    assert.ok(
      cfg.config.mcp.servers.some((s) => s.name === "roundtrip"),
      "重新加载后 roundtrip 应当还在",
    );
  });

  test("mcp-admin 被删掉后 ensureAdminPlugin() 会补回", () => {
    cfg.config.mcp.servers = cfg.config.mcp.servers.filter((s) => s.name !== "mcp-admin");
    assert.ok(!cfg.config.mcp.servers.some((s) => s.name === "mcp-admin"));

    cfg.ensureAdminPlugin();

    assert.equal(cfg.config.mcp.servers[0].name, "mcp-admin", "补回的 mcp-admin 应当在列表首位");
    // 清理往返测试留下的条目，避免影响后续断言
    cfg.config.mcp.servers = cfg.config.mcp.servers.filter((s) => s.name !== "roundtrip");
  });
});

// ============================================================
// 2. 示例插件端到端
// ============================================================

describe("示例插件端到端", () => {
  test("start → tools/list → tools/call → stop", async () => {
    const client = new McpClient(DEMO_CONFIG);
    await client.start();
    try {
      assert.equal(client.running, true);

      // 这一步同时验证了握手：demo-server 在收到 notifications/initialized
      // 之前会一律用 -32002 拒绝 tools/list
      const tools = await client.listTools();
      assert.equal(tools.length, 2, "示例插件应当暴露 2 个工具");
      assert.deepEqual(
        tools.map((t) => t.name).sort(),
        ["echo", "now"],
      );

      const echoed = await client.callTool("echo", { text: "hello mcp" });
      assert.equal(echoed.isError ?? false, false);
      assert.equal(echoed.content[0].text, "hello mcp");

      const now = await client.callTool("now", {});
      assert.ok(!Number.isNaN(Date.parse(now.content[0].text!)), "now 应当返回可解析的时间");
    } finally {
      const pid = client.pid;
      await client.stop();
      assert.equal(client.running, false, "stop() 之后不应再是 running");
      if (pid !== undefined) {
        assert.ok(await waitUntilDead(pid), `子进程 ${pid} 应当已经退出`);
      }
    }
  });

  test("未知工具返回 isError", async () => {
    const client = new McpClient(DEMO_CONFIG);
    await client.start();
    try {
      const res = await client.callTool("nope", {});
      assert.equal(res.isError, true);
    } finally {
      await client.stop();
    }
  });
});

// ============================================================
// 3. 工具注册 / 注销
// ============================================================

describe("工具注册与注销", () => {
  test("demo 插件的工具随启停出现与消失", async () => {
    const registry = new ToolRegistry();
    const mgr = new McpManager(registry);
    mgr.setTimeoutMs(0); // 测试里不启用空闲超时
    mgr.loadConfig([DEMO_CONFIG]);

    const started = await mgr.startPlugin("demo");
    assert.ok(started.tools.includes("mcp_demo_echo"), `实际注册: ${started.tools.join(", ")}`);
    assert.ok(registry.get("mcp_demo_echo"), "注册表里应当出现 mcp_demo_echo");
    assert.ok(registry.get("mcp_demo_now"), "注册表里应当出现 mcp_demo_now");

    // 真正执行一次模型会调的入口，确认包装器把参数透传给了插件
    const echo = registry.get("mcp_demo_echo")!;
    const execResult = await echo.execute({ text: "via registry" });
    assert.equal(execResult.success, true);
    assert.equal(execResult.output, "via registry");

    await mgr.stopPlugin("demo");
    assert.equal(registry.get("mcp_demo_echo"), undefined, "停止后 mcp_demo_echo 应当被注销");
    assert.equal(registry.get("mcp_demo_now"), undefined, "停止后 mcp_demo_now 应当被注销");
  });

  test("mcp-admin 起停两次不抛 Tool already registered", async () => {
    const registry = new ToolRegistry();
    const mgr = new McpManager(registry);
    mgr.setTimeoutMs(0);
    mgr.loadConfig([
      {
        name: "mcp-admin",
        description: "内置插件管理",
        command: "", // 内置插件没有外部进程
        args: [],
      },
    ]);

    // 第一次：启动 → 停止。旧实现里停止时按前缀 mcp_mcp-admin_ 注销，
    // 一个也匹配不上，4 个工具会永远留在注册表里。
    await mgr.startPlugin("mcp-admin");
    assert.ok(registry.get("mcp_admin_list_servers"), "第一次启动应当注册 mcp_admin_list_servers");
    await mgr.stopPlugin("mcp-admin");
    assert.equal(
      registry.get("mcp_admin_list_servers"),
      undefined,
      "停止后 mcp_admin_list_servers 应当被注销",
    );

    // 第二次：再启动一次，旧实现会在这里抛 Tool already registered
    await assert.doesNotReject(async () => {
      await mgr.startPlugin("mcp-admin");
    }, "第二次启动不应抛错");
    assert.ok(registry.get("mcp_admin_list_servers"), "第二次启动应当重新注册工具");

    // 重复调用 startPlugin（未停止）应当是幂等的
    await mgr.startPlugin("mcp-admin");

    await mgr.stopPlugin("mcp-admin");
    assert.equal(registry.get("mcp_admin_list_servers"), undefined);
  });
});

// ============================================================
// 4. 空闲超时
// ============================================================

describe("空闲超时", () => {
  test("超过阈值后插件被自动停止并注销工具", async () => {
    const registry = new ToolRegistry();
    const mgr = new McpManager(registry);
    mgr.setTimeoutMs(50); // 定时器实际在 50 + 1000ms 后触发
    mgr.loadConfig([DEMO_CONFIG]);

    await mgr.startPlugin("demo");
    assert.ok(registry.get("mcp_demo_echo"));

    // 等待超时触发（给足余量）
    await sleep(2000);

    const status = mgr.getStatuses().find((s) => s.name === "demo");
    assert.equal(status?.running, false, "空闲超时后插件应当已停止");
    assert.equal(registry.get("mcp_demo_echo"), undefined, "空闲超时后工具应当被注销");

    await mgr.stopAll(); // 兜底清理
  });
});

// ============================================================
// 5. MCP 握手
// ============================================================

describe("MCP 握手", () => {
  /** 直接拉起示例插件，用最原始的 JSON-RPC 说话，绕开 McpClient */
  function spawnRawServer() {
    const proc = spawn(process.execPath, [DEMO_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
    const pending = new Map<number, (msg: any) => void>();
    const rl = createInterface({ input: proc.stdout! });
    rl.on("line", (line: string) => {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.id != null && pending.has(msg.id)) {
        const resolve = pending.get(msg.id)!;
        pending.delete(msg.id);
        resolve(msg);
      }
    });

    let seq = 0;
    const call = (method: string, params?: unknown): Promise<any> =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`raw request "${method}" timed out`));
        }, 5000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });

    const notify = (method: string, params?: unknown): void => {
      proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    };

    return { proc, call, notify, close: () => proc.kill() };
  }

  test("示例插件在收到 notifications/initialized 之前拒绝 tools/list", async () => {
    const srv = spawnRawServer();
    try {
      const init = await srv.call("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "udash-mcp-test", version: "1.0.0" },
      });
      assert.equal(init.result.serverInfo.name, "udash-mcp-demo");

      // 握手没完成 → 严格拒绝。McpClient 的端到端测试能通过，
      // 就说明客户端确实补发了这条通知。
      const denied = await srv.call("tools/list");
      assert.ok(denied.error, "握手完成前 tools/list 应当被拒绝");
      assert.equal(denied.error.code, -32002);

      srv.notify("notifications/initialized");

      const ok = await srv.call("tools/list");
      assert.equal(ok.result.tools.length, 2, "握手完成后应当返回 2 个工具");
    } finally {
      srv.close();
    }
  });

  test("McpClient 会补发 notifications/initialized", async () => {
    // 间接断言：demo-server 是严格实现，握手没完成 listTools 必然失败
    const client = new McpClient(DEMO_CONFIG);
    await client.start();
    try {
      const tools = await client.listTools();
      assert.equal(tools.length, 2);
    } finally {
      await client.stop();
    }
  });
});
