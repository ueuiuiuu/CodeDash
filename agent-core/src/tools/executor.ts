/**
 * 工具执行引擎
 *
 * 构建工具依赖图，实现组内并行执行、组间顺序执行。
 */

import type { ToolCall, ToolResult, ToolDef } from "../types.js";
import { config } from "../config.js";

/** 带并发上限的并行执行器 */
export async function parallelWithLimit<T>(
  tasks: (() => Promise<T>)[],
  concurrency: number,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < tasks.length) {
      const idx = cursor++;
      results[idx] = await tasks[idx]();
    }
  };

  // 安全兜底：concurrency 至少为 1
  const limit = Number.isFinite(concurrency) && concurrency > 0 ? concurrency : 1;
  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
}

/** 安全解析 LLM 生成的 JSON 参数，容错处理常见格式问题 */
function safeParseJson(raw: string): Record<string, unknown> {
  // 1. 直接解析
  try {
    return JSON.parse(raw);
  } catch {
    // continue
  }

  // 2. 修复真实换行 + 未转义内部引号
  let fixed = fixUnescapedContent(raw.trim());
  try {
    return JSON.parse(fixed);
  } catch {
    // continue
  }

  // 3. 激进修复：再次尝试，这次也处理尾部截断等
  fixed = aggressiveJsonRepair(fixed);
  try {
    return JSON.parse(fixed);
  } catch {
    // 仍然失败
  }

  throw new Error(`Failed to parse tool arguments JSON. Raw: ${raw.slice(0, 200)}...`);
}

/**
 * 前瞻非空白字符，返回该字符及其在原始串中的索引。
 * 用于判断当前 " 是否是合法的字符串终止符。
 */
function peekNextNonSpace(s: string, start: number): { ch: string; idx: number } {
  for (let i = start; i < s.length; i++) {
    if (s[i] !== " " && s[i] !== "\t" && s[i] !== "\n" && s[i] !== "\r") {
      return { ch: s[i], idx: i };
    }
  }
  return { ch: "", idx: s.length };
}

/**
 * 修复 JSON 字符串中的真实控制字符和未转义内部双引号。
 *
 * 修复策略：
 *   - JSON 合法转义后接 : 也视为合法终止符（避免误伤 key 的结束 "）
 *   - 遇到非法转义序列（如 Windows 路径的 \C）自动补反斜杠
 *   - 字符串内部真实换行符 \n \r \t 转为转义形式
 *   - 保留已正确转义的 \\ 序列
 */
function fixUnescapedContent(json: string): string {
  let inString = false;
  let escaped = false;
  let result = "";

  for (let i = 0; i < json.length; i++) {
    const ch = json[i];

    if (escaped) {
      escaped = false;
      // 检查是否为非法转义序列（如 Windows 路径的 \C, \0, \U, \T 等）
      // JSON 合法转义字符: " \ / b f n r t u
      if (inString && !['"', "\\", "/", "b", "f", "n", "r", "t", "u"].includes(ch)) {
        // 非法转义：将 \X 改为 \\X（去掉之前加的 \，改为 \\）
        result = result.slice(0, -1) + "\\\\" + ch;
      } else {
        result += ch;
      }
      continue;
    }

    if (ch === "\\") {
      escaped = true;
      result += ch;
      continue;
    }

    if (ch === '"') {
      if (inString) {
        // 前瞻：判断此 " 是否合法结束字符串
        const peek = peekNextNonSpace(json, i + 1);
        // 合法终止符: , } ] :（加 : 避免误伤 JSON key 的结束 "）
        if (peek.ch === "," || peek.ch === "}" || peek.ch === "]" || peek.ch === ":" || peek.ch === "") {
          // 合法结束
          inString = false;
          result += ch;
        } else {
          // 未转义的内部引号（如 HTML 属性）→ 转义它
          result += '\\"';
        }
      } else {
        inString = true;
        result += ch;
      }
      continue;
    }

    if (inString) {
      if (ch === "\n") {
        result += "\\n";
      } else if (ch === "\r") {
        result += "\\r";
      } else if (ch === "\t") {
        result += "\\t";
      } else {
        result += ch;
      }
    } else {
      result += ch;
    }
  }

  // 若字符串未闭合，补一个 "
  if (inString) {
    result += '"';
  }

  return result;
}

/**
 * 最后手段：当 JSON 仍然无法解析时，尝试激进修复。
 * 处理边界情况：尾部截断、缺少闭合括号等。
 */
function aggressiveJsonRepair(json: string): string {
  let s = json.trim();

  // 去除 BOM
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);

  // 如果以 { 开头但不以 } 结尾，尝试补全
  if (s.startsWith("{") && !s.endsWith("}")) {
    // 找到最后一个未闭合的字符串值，截断并补 }
    let inStr = false;
    let escaped2 = false;
    let lastCommaOrColon = -1;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (escaped2) { escaped2 = false; continue; }
      if (c === "\\") { escaped2 = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (!inStr && (c === "," || c === ":")) lastCommaOrColon = i;
    }
    if (lastCommaOrColon > 0 && s[lastCommaOrColon] === ",") {
      // 截断到最后一个逗号后，补一个空的字符串值再闭合
      const truncated = s.slice(0, lastCommaOrColon);
      // 找到截断点之前最后一个 key，用空字符串补值
      const lastColon = truncated.lastIndexOf(":");
      if (lastColon > 0) {
        s = truncated + '""}';
      } else {
        s = truncated + "}";
      }
    } else {
      // 简单补闭合
      s = s + "}";
    }
  }

  // 修复尾部多余逗号: {"a": 1,} → {"a": 1}
  s = s.replace(/,\s*}/g, "}");

  return s;
}

type ExecutionGroup = ToolCall[];

export type PendingApproval = {
  call: ToolCall;
  tool: ToolDef;
  resolve: (approved: boolean) => void;
};

export class ToolExecutor {
  #registry: { get(name: string): ToolDef | undefined };
  #onPendingApproval?: (pending: PendingApproval) => void;

  constructor(
    registry: { get(name: string): ToolDef | undefined },
    onPendingApproval?: (pending: PendingApproval) => void,
  ) {
    this.#registry = registry;
    this.#onPendingApproval = onPendingApproval;
  }

  /**
   * 执行一组 tool_calls
   * 自动检测依赖关系, 分组执行
   */
  async execute(
    calls: ToolCall[],
    permissionMode: "ask" | "yolo",
    onProgress?: import("../types.js").ToolProgressCallback,
  ): Promise<ToolResult[]> {
    if (calls.length === 0) return [];

    // Ask 模式: 顺序执行，逐个请求用户批准
    if (permissionMode === "ask") {
      const results: ToolResult[] = [];
      for (const call of calls) {
        results.push(await this.#executeOne(call, permissionMode, onProgress));
      }
      return results;
    }

    // Yolo 模式: 分组并行，受 maxParallelTools 约束
    const groups = this.#buildGroups(calls);
    const results: ToolResult[] = [];
    const limit = config.tools.maxParallelTools;

    for (const group of groups) {
      const groupResults = await parallelWithLimit(
        group.map((call) => () => this.#executeOne(call, permissionMode, onProgress)),
        limit,
      );
      results.push(...groupResults);
    }

    return results;
  }

  // --- private ---

  /**
   * 简化依赖分组: 同一批调用的工具默认并行,
   * 除非工具显式声明 dependencies (暂未实现跨组依赖解析)
   */
  #buildGroups(calls: ToolCall[]): ExecutionGroup[] {
    const independent: ToolCall[] = [];
    const dependent: ToolCall[] = [];

    for (const call of calls) {
      const tool = this.#registry.get(call.function.name);
      if (tool?.dependencies && tool.dependencies.length > 0) {
        dependent.push(call);
      } else {
        independent.push(call);
      }
    }

    const groups: ExecutionGroup[] = [];
    if (independent.length > 0) groups.push(independent);
    if (dependent.length > 0) groups.push(dependent);
    return groups;
  }

  /**
   * 根据工具名和执行参数生成恢复提示。
   * 这些提示被追加到错误消息尾部，指导 LLM 如何从失败中恢复。
   */
  static buildRecoveryHint(toolName: string, args?: Record<string, unknown>): string {
    switch (toolName) {
      case "EditFile":
        return `\n[恢复提示] EditFile 因字符串不匹配失败，请先用 ReadFile 读取文件最新内容，再用找到的准确字符串重试 EditFile。`;
      case "WriteFile":
        return `\n[恢复提示] WriteFile 写入失败，请确认 file_path 的父目录存在，且文件未被其他进程锁定。`;
      case "ReadFile":
        return `\n[恢复提示] ReadFile 读取失败，请确认文件路径存在且可读。使用 Glob 查找正确路径。`;
      case "Bash":
        return `\n[恢复提示] Bash 执行失败，请检查：1) 命令语法是否正确 2) 路径/文件名是否存在 3) 是否有执行权限 4) 是否需要安装依赖。`;
      case "Grep":
        return `\n[恢复提示] Grep 搜索失败，请检查 pattern 是否为正则表达式格式有效，path 是否存在。`;
      case "Glob":
        return `\n[恢复提示] Glob 匹配失败，请确认 pattern 格式正确，目标目录存在。`;
      case "WebFetch":
        return `\n[恢复提示] WebFetch 请求失败，请检查：1) URL 格式是否正确 2) 网络是否可达 3) 是否需要更换镜像/代理。`;
      case "subagent_explore":
        return `\n[恢复提示] SubAgent 探索失败，请简化探索范围，或改用 Grep/Glob 手动探索。`;
      case "code_search":
        return `\n[恢复提示] 代码搜索失败，请尝试更换查询词或改用 Grep 进行正则搜索。`;
      default:
        if (toolName.startsWith("Browser")) {
          return `\n[恢复提示] 浏览器操作失败，请先用 BrowserNavigate 确认页面已加载，再用 BrowserSnapshot 获取当前页面状态。`;
        }
        if (toolName.startsWith("Computer")) {
          return `\n[恢复提示] 桌面操作失败，请先用 ComputerScreenshot 确认当前桌面状态，再重试操作。`;
        }
        return "";
    }
  }

  async #executeOne(
    call: ToolCall,
    permissionMode: "ask" | "yolo",
    onProgress?: import("../types.js").ToolProgressCallback,
  ): Promise<ToolResult> {
    const tool = this.#registry.get(call.function.name);
    if (!tool) {
      return { success: false, output: "", error: `Unknown tool: ${call.function.name}` };
    }

    // 权限检查
    if (tool.requiresApproval && permissionMode === "ask") {
      const approved = await this.#askApproval(call, tool);
      if (!approved) {
        return { success: false, output: "", error: `Tool rejected by user: ${call.function.name}` };
      }
    }

    let args: Record<string, unknown>;
    try {
      args = safeParseJson(call.function.arguments);
    } catch (err) {
      const parseErr = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        output: "",
        error: `Failed to parse arguments for ${call.function.name}: ${parseErr}${ToolExecutor.buildRecoveryHint(call.function.name)}`,
      };
    }

    // 校验必要参数是否存在
    if (tool.parameters.required && Array.isArray(tool.parameters.required)) {
      const missing = tool.parameters.required.filter((k: string) => args![k] === undefined || args![k] === null);
      if (missing.length > 0) {
        return {
          success: false,
          output: "",
          error: `Missing required arguments for ${call.function.name}: ${missing.join(", ")}`,
        };
      }
    }

    try {
      const result = await tool.execute(args, { onProgress });
      if (!result.success) {
        // 工具执行成功（无异常）但返回了失败结果 → 追加恢复提示
        return {
          ...result,
          error: (result.error ?? "Unknown error") + ToolExecutor.buildRecoveryHint(call.function.name, args),
        };
      }
      return result;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        output: "",
        error: errMsg + ToolExecutor.buildRecoveryHint(call.function.name, args!),
      };
    }
  }

  #askApproval(call: ToolCall, tool: ToolDef): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (approved: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(approved);
      };

      if (this.#onPendingApproval) {
        this.#onPendingApproval({ call, tool, resolve: done });
      } else {
        done(false);
        return;
      }

      const timer = setTimeout(() => {
        done(false);
      }, 120_000); // 2 分钟超时，防止永久挂起
    });
  }
}