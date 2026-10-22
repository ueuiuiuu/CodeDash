#!/usr/bin/env node
/**
 * CodeDash 命令行版（交互式）
 *
 * 复用 agent-core 的全部编排能力（上下文分层与压缩、工具循环、子 Agent、追踪埋点），
 * 只替换两样东西：
 *   1. 传输层——从 JSON-RPC over stdio 换成 readline 终端
 *   2. 宿主层——从 Electron 主进程换成 ./cli/local-host.ts 里的 Node 实现
 *
 * 用法：
 *   pnpm --filter agent-core cli                 # 在当前目录开始对话
 *   tsx src/cli.ts --workspace /path/to/project  # 指定工作目录
 *   tsx src/cli.ts --yolo                        # 跳过工具审批
 *
 * 模型配置默认读环境变量（UDASH_LLM_URL / UDASH_LLM_KEY / UDASH_LLM_MODEL），
 * 也可以用 --base-url / --api-key / --model 覆盖。
 */

import * as readline from "node:readline/promises";
import * as path from "node:path";
import * as os from "node:os";

import { config, loadConfig } from "./config.js";
import { initHostBridge } from "./ipc/host-bridge.js";
import { createLocalHost } from "./cli/local-host.js";
import { MainAgent } from "./orchestrator/main-agent.js";
import type { StreamEvent } from "./types.js";

import { readFileTool } from "./tools/builtins/read-file.js";
import { createFileTool } from "./tools/builtins/write-file.js";
import { editFileTool } from "./tools/builtins/edit-file.js";
import { editLineTool } from "./tools/builtins/edit-line.js";
import { grepTool } from "./tools/builtins/grep.js";
import { globTool } from "./tools/builtins/glob.js";
import { bashTool } from "./tools/builtins/bash.js";
import { subagentExploreTool } from "./tools/builtins/subagent-explore.js";
import { webFetchTool } from "./tools/builtins/web-fetch.js";
import { webSearchTool, webReadPageTool } from "./tools/builtins/web-tools.js";

// ============================================================
// 终端着色
// ============================================================

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint =
  (code: string) =>
  (text: string): string =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;

const dim = paint("2");
const red = paint("31");
const green = paint("32");
const yellow = paint("33");
const cyan = paint("36");
const bold = paint("1");

// ============================================================
// 参数
// ============================================================

type CliOptions = {
  workspace: string;
  yolo: boolean;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
};

function printUsage(): void {
  console.log(`CodeDash CLI — 命令行版 Agent

用法:
  cli [选项]

选项:
  -w, --workspace <dir>   工作目录（默认当前目录）
  -y, --yolo              跳过工具审批，直接执行
      --base-url <url>    覆盖 LLM Base URL（默认读 UDASH_LLM_URL）
      --api-key <key>     覆盖 API Key（默认读 UDASH_LLM_KEY）
      --model <name>      覆盖模型名（默认读 UDASH_LLM_MODEL）
  -h, --help              显示帮助

交互命令:
  /new      开一个新会话（旧会话仍保留在磁盘上）
  /status   查看当前会话、工作目录与模型
  /help     显示交互命令
  /exit     退出

环境变量:
  UDASH_LLM_URL / UDASH_LLM_KEY / UDASH_LLM_MODEL   模型配置（优先级最高）
  UDASH_SESSION_DIR                                 会话目录（默认 ~/.codedash/cli-sessions）
  NO_COLOR                                          设为任意值可关闭彩色输出

配置来源:
  默认复用 CodeDash 的配置 —— 模型凭据读 ~/.udash/llm.json（桌面端切换模型时写入），
  Skills / Rules / 上下文 / 思考强度 / 联网开关读 ~/.udash/config.json。
  环境变量与命令行参数都优先于这两份文件。`);
}

function parseArgs(argv: string[]): CliOptions | null {
  const opts: CliOptions = { workspace: process.cwd(), yolo: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const v = argv[++i];
      if (!v) {
        console.error(red(`参数 ${arg} 缺少取值`));
        process.exit(1);
      }
      return v;
    };
    switch (arg) {
      case "-h":
      case "--help":
        printUsage();
        return null;
      case "-w":
      case "--workspace":
        opts.workspace = path.resolve(next());
        break;
      case "-y":
      case "--yolo":
        opts.yolo = true;
        break;
      case "--base-url":
        opts.baseUrl = next();
        break;
      case "--api-key":
        opts.apiKey = next();
        break;
      case "--model":
        opts.model = next();
        break;
      default:
        console.error(red(`未知参数: ${arg}`));
        printUsage();
        process.exit(1);
    }
  }
  return opts;
}

// ============================================================
// 输出辅助
// ============================================================

/** 单行化并截断，用于工具参数/结果的预览 */
function brief(value: string | undefined, max = 160): string {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length <= max ? s : s.slice(0, max) + "…";
}

// ============================================================
// 主流程
// ============================================================

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) return;

  // 1) 载入与桌面端共享的配置（Skills / Rules / 上下文 / 联网开关）
  loadConfig();

  // 2) CLI 覆盖项
  if (opts.baseUrl) config.llm.baseUrl = opts.baseUrl;
  if (opts.apiKey) config.llm.apiKey = opts.apiKey;
  if (opts.model) config.llm.model = opts.model;
  config.tools.workspaceRoot = opts.workspace;
  // 命令行默认走审批：Bash 直接执行的风险太高，--yolo 才是显式放弃确认
  config.tools.permissionMode = opts.yolo ? "yolo" : "ask";
  // 会话单独存放：混进桌面端的会话目录会让两边的会话列表互相污染
  config.session.dir =
    process.env.UDASH_SESSION_DIR ?? path.join(os.homedir(), ".codedash", "cli-sessions");

  // 3) 宿主：必须在 new MainAgent 之前接好，工具执行时才拿得到结果
  initHostBridge(createLocalHost());

  const agent = new MainAgent();
  agent.registerTools([
    readFileTool,
    createFileTool,
    editFileTool,
    editLineTool,
    grepTool,
    globTool,
    bashTool,
    subagentExploreTool,
    webFetchTool,
    webSearchTool,
    webReadPageTool,
    // 刻意不注册：browser_* / computer_*（依赖 Electron）、bank_*/record_*
    // （依赖各自数据库）、langfuse_*（依赖主进程的 langfuse.db）、
    // ask_user（依赖图形选择卡片）、code_search（需要先建索引）
  ]);

  let session = agent.createNewSession(opts.workspace, "async", "chat");

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  let turnActive = false;
  rl.on("SIGINT", () => {
    if (turnActive) {
      agent.abortCurrentTurn();
      process.stdout.write(yellow("\n[已请求中止当前轮]\n"));
    } else {
      rl.close();
      process.exit(0);
    }
  });

  // 4) 环境自检：缺 Key 时先提示，避免第一条消息换来一个网络错误
  console.log(bold("CodeDash CLI"));
  console.log(dim(`工作目录  ${config.tools.workspaceRoot}`));
  console.log(dim(`会话目录  ${config.session.dir}`));
  console.log(dim(`模型      ${config.llm.model}  (${config.llm.baseUrl})`));
  console.log(dim(`工具审批  ${opts.yolo ? "yolo（全部自动执行）" : "ask（危险操作前确认）"}`));
  if (!config.llm.apiKey) {
    console.log(yellow("! 未找到模型凭据。"));
    console.log(
      dim("  桌面端的模型配置存在渲染层的 localStorage 里，只有桌面端用新版跑过一次之后，"),
    );
    console.log(dim("  agent-core 才会把它写入 ~/.udash/llm.json 供命令行复用。"));
    console.log(dim("  现在可以："));
    console.log(dim("    1) 先启动一次 CodeDash（开发态重启即可，无需重新打包）"));
    console.log(dim("    2) 或用 --api-key / UDASH_LLM_KEY 临时指定"));
  }
  console.log(dim("输入任务开始对话；/help 查看命令，Ctrl+C 中止或退出。\n"));

  /** 审批：与桌面端 tool/approve 一致，一次处理队首，处理完继续问下一个 */
  const handleApproval = async (toolName: string, args: string): Promise<void> => {
    const queue = agent.pendingApprovals;
    const pending = queue[0];
    if (!pending) return;
    let answer = "";
    try {
      answer = await rl.question(
        `\n${yellow("!")} 允许执行 ${bold(toolName)} ${dim(brief(args))} ? (y/N) `,
      );
    } catch {
      // 输入流已关闭：按拒绝处理，避免整个 turn 挂死
      answer = "";
    }
    queue.shift();
    if (/^y(es)?$/i.test(answer.trim())) pending.approve();
    else pending.reject();

    const next = queue[0];
    if (next) void handleApproval(next.toolName, next.args);
  };

  const render = (ev: StreamEvent): void => {
    switch (ev.type) {
      case "thinking_delta":
        process.stdout.write(dim(ev.content));
        break;
      case "thinking_end":
        process.stdout.write("\n");
        break;
      case "text_delta":
        process.stdout.write(ev.content);
        break;
      case "tool_call":
        process.stdout.write(
          `\n${cyan("→")} ${bold(ev.call.function.name)} ${dim(brief(ev.call.function.arguments, 120))}\n`,
        );
        break;
      case "tool_result": {
        const r = ev.result;
        if (r.success) {
          process.stdout.write(`${green("  ✓")} ${dim(brief(r.output, 500))}\n`);
        } else {
          process.stdout.write(`${red("  ✗")} ${dim(brief(r.error ?? r.output, 300))}\n`);
        }
        break;
      }
      case "approval_needed":
        void handleApproval(ev.toolName, ev.arguments);
        break;
      case "error":
        process.stdout.write(`\n${red("✗ " + ev.message)}\n`);
        break;
      case "done":
        process.stdout.write("\n");
        break;
      case "subagent_start":
        process.stdout.write(`\n${dim("↳ 子 Agent 开始探索…")}\n`);
        break;
      case "subagent_end":
        process.stdout.write(`${dim("↳ 子 Agent 完成")}\n`);
        break;
      default:
        // queue_status / recalling / context_ready / indexing_status 等纯 UI 事件，
        // 在终端里没有呈现价值，直接忽略
        break;
    }
  };

  const runTurn = async (text: string): Promise<void> => {
    turnActive = true;
    try {
      await agent.chat(text, render, session.id, config.tools.workspaceRoot, undefined, "agent");
    } catch (e) {
      console.error(red("✗ ") + (e instanceof Error ? e.message : String(e)));
    } finally {
      turnActive = false;
      // 保证思考块/回答结束后光标回到行首
      process.stdout.write("\n");
    }
  };

  // 5) REPL
  for (;;) {
    let line: string;
    try {
      line = await rl.question(cyan("> "));
    } catch {
      break; // Ctrl+C 或输入流结束
    }
    const text = line.trim();
    if (!text) continue;

    if (text === "/exit" || text === "/quit") break;
    if (text === "/help") {
      console.log(
        [
          dim("  /new      开一个新会话"),
          dim("  /status   当前会话 / 工作目录 / 模型"),
          dim("  /help     本帮助"),
          dim("  /exit     退出"),
        ].join("\n"),
      );
      continue;
    }
    if (text === "/status") {
      console.log(dim(`  会话      ${session.id}`));
      console.log(dim(`  轮次      ${session.turns.length}`));
      console.log(dim(`  工作目录  ${config.tools.workspaceRoot}`));
      console.log(dim(`  模型      ${config.llm.model}  (${config.llm.baseUrl})`));
      console.log(dim(`  审批      ${config.tools.permissionMode}`));
      continue;
    }
    if (text === "/new") {
      session = agent.createNewSession(config.tools.workspaceRoot, "async", "chat");
      console.log(dim(`  已开始新会话 ${session.id}`));
      continue;
    }

    await runTurn(text);
  }

  rl.close();
  agent.abortCurrentTurn();
  console.log(dim("再见。"));
}

main().catch((e) => {
  console.error(red("启动失败: ") + (e instanceof Error ? e.message : String(e)));
  process.exit(1);
});
