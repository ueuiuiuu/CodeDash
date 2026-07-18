/**
 * 工具执行引擎
 *
 * 构建工具依赖图，实现组内并行执行、组间顺序执行。
 */

import type { ToolCall, ToolResult, ToolDef } from "../types.js";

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
 * 关键改进：
 *   - 当 inString=true 且遇到 " 时，前瞻判断它是否后跟 , } ] 或 EOF
 *     若是 → 合法字符串结束，正常切换状态
 *     否则 → 未转义的内部引号（如 HTML 属性），对其转义为 \"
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
      result += ch;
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
        if (peek.ch === "," || peek.ch === "}" || peek.ch === "]" || peek.ch === "") {
          // 合法结束
          inString = false;
          result += ch;
        } else {
          // 未转义的内部引号 → 转义它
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

    // Yolo 模式: 分组并行
    const groups = this.#buildGroups(calls);
    const results: ToolResult[] = [];

    for (const group of groups) {
      const groupResults = await Promise.all(
        group.map((call) => this.#executeOne(call, permissionMode, onProgress)),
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

    try {
      const args = safeParseJson(call.function.arguments);
      return await tool.execute(args, { onProgress });
    } catch (err) {
      return {
        success: false,
        output: "",
        error: err instanceof Error ? err.message : String(err),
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