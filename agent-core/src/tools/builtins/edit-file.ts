/**
 * EditFile — 精确字符串替换编辑
 *
 * 自动适配 CRLF/LF 行尾符差异，并在匹配失败时给出详细错误信息。
 */

import type { ToolDef, ToolResult, ToolDiff } from "../../types.js";
import { resolvePath, toWritablePath, config } from "../../config.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  file_path: string;
  old_string?: string;
  new_string: string;
  replace_all?: boolean;
  /** 尾行追加模式：在文件末尾追加 new_string 作为新行（忽略 old_string） */
  append_line?: boolean;
  /** 按行号替换：替换第 line_number 行（1-indexed），old_string 可选用于交叉校验 */
  line_number?: number;
};

// ---- 行尾符检测与适配 ----

type LineEnding = "\r\n" | "\n" | "\r";

function detectLineEnding(text: string): LineEnding {
  if (text.includes("\r\n")) return "\r\n";
  if (text.includes("\r")) return "\r";
  return "\n";
}

/** 将任意文本的行尾符统一为指定样式 */
function normalizeTo(text: string, le: LineEnding): string {
  // 先归一化到 LF，再替换为目标样式
  const unified = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (le === "\n") return unified;
  return unified.replace(/\n/g, le);
}

/** 尝试多种行尾符匹配方案，返回匹配索引和使用的行尾符 */
function tryMatch(
  content: string,
  oldStr: string,
): { index: number; matchedLe: LineEnding } | null {
  // 1. 先尝试精确匹配
  const exactIdx = content.indexOf(oldStr);
  if (exactIdx >= 0) {
    return { index: exactIdx, matchedLe: detectLineEnding(content) };
  }

  // 2. 检测文件行尾符并归一化后匹配
  const fileLe = detectLineEnding(content);
  const searchLe = detectLineEnding(oldStr);

  if (fileLe !== searchLe) {
    // 将 old_string 转换为文件的换行符风格再试
    const normalizedOld = normalizeTo(oldStr, fileLe);
    const normIdx = content.indexOf(normalizedOld);
    if (normIdx >= 0) {
      return { index: normIdx, matchedLe: fileLe };
    }

    // 反过来，将 content 转换为 old_string 的风格再试
    const normalizedContent = normalizeTo(content, searchLe);
    const revIdx = normalizedContent.indexOf(oldStr);
    if (revIdx >= 0) {
      return { index: revIdx, matchedLe: searchLe };
    }
  }

  // 3. 全套归一化到 LF 再匹配（最兼容）
  {
    const lfContent = normalizeTo(content, "\n");
    const lfSearch = normalizeTo(oldStr, "\n");
    const lfIdx = lfContent.indexOf(lfSearch);
    if (lfIdx >= 0) {
      return { index: lfIdx, matchedLe: "\n" };
    }
  }

  return null;
}

// ---- 写入回退 ----

async function writeWithFallback(
  targetPath: string,
  content: string,
): Promise<{ writtenPath: string }> {
  const result = (await hostRequest("file/write", { path: targetPath, content })) as any;
  if (!result.error) {
    return { writtenPath: targetPath };
  }
  const code = result.code as string | undefined;
  if (code === "EACCES" || code === "EPERM") {
    const fallbackPath = toWritablePath(targetPath);
    const fbResult = (await hostRequest("file/write", { path: fallbackPath, content })) as any;
    if (!fbResult.error) {
      return { writtenPath: fallbackPath };
    }
    throw new Error(`Write failed on both paths. Original: ${targetPath} (${result.error}). Fallback: ${fallbackPath} (${fbResult.error})`);
  }
  throw new Error(result.error);
}

// ---- Diff 构建 ----

function buildDiff(
  content: string,
  oldString: string,
  newString: string,
  matchIndex: number,
  filePath: string,
): ToolDiff {
  const before = content.slice(0, matchIndex);
  const afterOld = content.slice(matchIndex + oldString.length);
  const beforeLines = before.split("\n");
  const lineStart = beforeLines.length;
  const ctxBefore = beforeLines.length >= 2 ? beforeLines[beforeLines.length - 2] : "";
  const afterLines = afterOld.split("\n");
  const ctxAfter = afterLines[0] ?? "";
  const oldLines: string[] = [];
  if (ctxBefore) oldLines.push(ctxBefore);
  oldLines.push(...oldString.split("\n"));
  if (ctxAfter) oldLines.push(ctxAfter);
  const newLines: string[] = [];
  if (ctxBefore) newLines.push(ctxBefore);
  newLines.push(...newString.split("\n"));
  if (ctxAfter) newLines.push(ctxAfter);
  return { file_path: filePath, line_start: lineStart, old_lines: oldLines, new_lines: newLines, revert: { original_content: content } };
}

// ---- 主工具 ----

export const editFileTool: ToolDef = {
  name: "EditFile",
  description:
    "Make targeted edits to a file by replacing an exact string match. " +
    "This is your PREFERRED tool for modifying existing files — more precise and safer than WriteFile.\n" +
    "FEATURES: Auto-adapts CRLF/LF line endings. " +
    "replace_all=true replaces ALL old_string occurrences. " +
    "append_line=true appends new_string as new line at end. " +
    "line_number (1-indexed) replaces a specific line.\n" +
    "STRATEGY: ReadFile first to get EXACT content for old_string. " +
    "Include surrounding context in old_string for unique matching. " +
    "ReadFile after edit to verify correctness. " +
    "If match fails: re-read file (content may have changed) and retry.",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path to the file" },
      old_string: { type: "string", description: "Exact text to replace (optional when append_line or line_number used alone)" },
      new_string: { type: "string", description: "Replacement text, or line content for append_line / line_number" },
      replace_all: { type: "boolean", description: "Replace all occurrences (default: false)" },
      append_line: { type: "boolean", description: "Append new_string as a new line at end of file (ignores old_string)" },
      line_number: { type: "number", description: "1-indexed line number to replace with new_string (old_string optional for cross-check)" },
    },
    required: ["file_path", "new_string"],
  },
  requiresApproval: true,
  execute: async (args, options) => {
    const { file_path, old_string, new_string, replace_all, append_line, line_number } = args as Args;
    const resolvedPath = resolvePath(file_path);

    // 辅助：写入后发送预览
    const preview = (p: string) => options?.onProgress?.({ filePath: p, preview: new_string.length > 500 ? new_string.slice(0, 500) + "..." : new_string });

    const existsResult = await hostRequest("file/exists", { path: resolvedPath }) as any;
    if (!existsResult.exists) {
      return { success: false, output: "", error: `File not found: ${resolvedPath}` };
    }

    const readResult = await hostRequest("file/read", { path: resolvedPath }) as any;
    const content: string = readResult.content;
    const fileLe = detectLineEnding(content);

    // ---- append_line 模式：在文件末尾追加新行 ----
    if (append_line) {
      const normalizedNew = normalizeTo(new_string, fileLe);
      const appended = content.endsWith("\n")
        ? content + normalizedNew + fileLe
        : content + fileLe + normalizedNew;
      // 去掉末尾多余空行：确保文件以单换行结尾
      const trimmed = appended.replace(/\n+$/, "\n");
      const { writtenPath } = await writeWithFallback(resolvedPath, trimmed);
      preview(resolvedPath);
      const isFallback = writtenPath !== resolvedPath;
      return {
        success: true,
        output: isFallback
          ? `1 line appended to ${writtenPath} (fallback)`
          : "1 line appended",
      };
    }

    // ---- line_number 模式：替换指定行 ----
    if (line_number != null && line_number > 0) {
      const lines = content.split("\n");
      const idx = line_number - 1;
      if (idx >= lines.length) {
        return {
          success: false,
          output: "",
          error: `Line ${line_number} exceeds file length (${lines.length} lines)`,
        };
      }
      const targetLine = lines[idx];

      if (old_string) {
        // 交叉校验：old_string 必须在目标行中出现
        const normalizedOld = normalizeTo(old_string, fileLe);
        const normalizedTarget = normalizeTo(targetLine, fileLe);
        if (!normalizedTarget.includes(normalizedOld)) {
          return oldStringNotFound(resolvedPath, old_string, content, fileLe);
        }
        lines[idx] = normalizedTarget.replace(normalizedOld, normalizeTo(new_string, fileLe));
      } else {
        lines[idx] = normalizeTo(new_string, fileLe);
      }

      const replaced = lines.join("\n");
      const diff = buildDiff(content, targetLine, lines[idx], content.indexOf(targetLine), resolvedPath);
      const { writtenPath } = await writeWithFallback(resolvedPath, replaced);
      preview(resolvedPath);
      const isFallback = writtenPath !== resolvedPath;
      return {
        success: true,
        output: isFallback
          ? `Line ${line_number} replaced in ${writtenPath} (fallback)`
          : `Line ${line_number} replaced`,
        diff,
      };
    }

    // 传统模式：old_string 必须提供
    if (!old_string) {
      return { success: false, output: "", error: "old_string is required when neither append_line nor line_number is set" };
    }

    if (replace_all) {
      const match = tryMatch(content, old_string);
      if (!match) {
        return oldStringNotFound(resolvedPath, old_string, content, fileLe);
      }

      // 将 old_string 归一化到匹配的行尾符用于全局替换
      const matchedOld = match.matchedLe !== detectLineEnding(old_string)
        ? normalizeTo(old_string, match.matchedLe)
        : old_string;

      if (!content.includes(matchedOld)) {
        return oldStringNotFound(resolvedPath, old_string, content, fileLe);
      }

      const diff = buildDiff(content, matchedOld, normalizeTo(new_string, match.matchedLe), match.index, resolvedPath);
      const replaced = content.split(matchedOld).join(normalizeTo(new_string, match.matchedLe));
      const { writtenPath } = await writeWithFallback(resolvedPath, replaced);
      preview(resolvedPath);
      const count = content.split(matchedOld).length - 1;
      const isFallback = writtenPath !== resolvedPath;
      const msg = isFallback
        ? `Replaced ${count} occurrence(s) in ${writtenPath} (workspace is read-only, used fallback: ${config.tools.writableRoot})`
        : `Replaced ${count} occurrence(s)`;
      return { success: true, output: msg, diff };
    }

    // 单次替换
    const match = tryMatch(content, old_string);
    if (!match) {
      return oldStringNotFound(resolvedPath, old_string, content, fileLe);
    }

    // 检查唯一性（使用匹配后的字符串）
    const matchedOld = match.matchedLe !== detectLineEnding(old_string)
      ? normalizeTo(old_string, match.matchedLe)
      : old_string;
    const matchesInContent = content.split(matchedOld).length - 1;
    if (matchesInContent > 1) {
      return {
        success: false,
        output: "",
        error: `old_string matches ${matchesInContent} occurrences. Use replace_all: true or make old_string more specific.`,
      };
    }

    // 构建替换：保持文件原有的行尾符
    const matchedNew = normalizeTo(new_string, match.matchedLe);
    const diff = buildDiff(content, matchedOld, matchedNew, match.index, resolvedPath);
    const replaced = content.slice(0, match.index) + matchedNew + content.slice(match.index + matchedOld.length);

    // 写回后验证
    const { writtenPath } = await writeWithFallback(resolvedPath, replaced);
    preview(resolvedPath);

    // 验证写入正确
    try {
      const verify = (await hostRequest("file/read", { path: writtenPath })) as any;
      if (verify.content) {
        const expected = replaced;
        if (verify.content !== expected) {
          return {
            success: false,
            output: "",
            error: `Write verification failed: file content differs from expected. Expected ${expected.length} bytes, got ${verify.content.length} bytes. diff may still have been applied incorrectly.`,
          };
        }
      }
    } catch {
      // 读取失败不影响主流程
    }

    const isFallback = writtenPath !== resolvedPath;
    const msg = isFallback
      ? `1 occurrence replaced in ${writtenPath} (workspace is read-only, used fallback: ${config.tools.writableRoot})`
      : "1 occurrence replaced";
    return { success: true, output: msg, diff };
  },
};

// ---- 错误信息构建 ----

function leLabel(le: LineEnding): string {
  return le === "\r\n" ? "CRLF" : le === "\r" ? "CR" : "LF";
}

function oldStringNotFound(filePath: string, search: string, content: string, fileLe: LineEnding): ToolResult {
  const searchLe = detectLineEnding(search);

  // 行尾符不匹配提示
  let leHint = "";
  if (searchLe !== fileLe) {
    leHint = ` File uses ${leLabel(fileLe)} line endings but old_string uses ${leLabel(searchLe)}. Will auto-adapt on next attempt.`;
  }

  // 尝试找相似行
  const searchLine = search.split("\n")[0].trim();
  const fileLines = content.split("\n");
  let bestMatches: string[] = [];

  if (searchLine.length > 3) {
    for (let i = 0; i < fileLines.length; i++) {
      const line = fileLines[i].trim();
      // 使用归一化后的比较
      if (line.length > 0 && (
        line.includes(searchLine.slice(0, Math.min(30, searchLine.length))) ||
        searchLine.includes(line.slice(0, Math.min(30, line.length)))
      )) {
        bestMatches.push(`  L${i + 1}: ${fileLines[i].slice(0, 80)}`);
        if (bestMatches.length >= 3) break;
      }
    }
  }

  let errorMsg = `old_string not found. Ensure exact whitespace/indentation match.${leHint}`;
  if (bestMatches.length > 0) {
    const previewSearched = search.slice(0, 120).replace(/\r?\n/g, "\\n");
    errorMsg += `\nSearched: "${previewSearched}"`;
    errorMsg += `\nSimilar lines:\n${bestMatches.join("\n")}`;
  } else {
    const filePreview = fileLines.slice(0, 8).map((l, i) => `  L${i + 1}: ${l}`).join("\n");
    errorMsg += `\nFile starts with:\n${filePreview}`;
  }
  return { success: false, output: "", error: errorMsg };
}
