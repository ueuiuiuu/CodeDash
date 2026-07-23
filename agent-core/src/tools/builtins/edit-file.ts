/**
 * EditFile — 精确字符串替换编辑
 *
 * 自动适配 CRLF/LF 行尾符差异，并在匹配失败时给出详细错误信息。
 * 注意：行级操作（按行号/追加）请使用 EditLine 工具。
 */

import type { ToolDef, ToolResult, ToolDiff } from "../../types.js";
import { resolvePath, toWritablePath, config } from "../../config.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  file_path: string;
  /** 要替换的精确文本。必须与文件中内容完全匹配（含空格和缩进）。配合 ReadFile 获取准确内容。 */
  old_string: string;
  new_string: string;
  /** 替换所有匹配项（默认只替换第一个） */
  replace_all?: boolean;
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

// ---- 写入回退 + 验证 ----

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

/** 写入后验证：确认文件内容与预期一致，不一致自动重试一次 */
async function verifyWrite(
  expectedContent: string,
  targetPath: string,
  writtenPath: string,
  retries: number = 1,
): Promise<void> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      // 重试写入
      await hostRequest("file/write", { path: targetPath, content: expectedContent });
    }
    const verify = (await hostRequest("file/read", { path: writtenPath })) as any;
    if (verify.content === expectedContent) return;
    if (attempt < retries) continue;
    throw new Error(
      `Write verification failed after ${retries + 1} attempt(s): expected ${expectedContent.length} bytes, got ${(verify.content ?? "").length} bytes. ` +
      `File may have been modified externally or write was silently dropped.`,
    );
  }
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
    "Replace exact text in a file. Uses precise string matching — the old_string must match the file content exactly. " +
    "This is your PREFERRED tool for modifying existing files.\n" +
    "HOW TO USE:\n" +
    "1. ReadFile first to get the EXACT current content\n" +
    "2. Copy the exact text you want to replace into old_string\n" +
    "3. Set new_string to the replacement text\n" +
    "4. Use replace_all=true to replace ALL occurrences\n" +
    "5. ReadFile again to verify\n\n" +
    "TIP: Include 2-3 lines of surrounding context in old_string for more reliable matching. " +
    "If replacement fails, re-read the file and retry.\n\n" +
    "For line-number-based edits, use EditLine instead.",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path to the file" },
      old_string: { type: "string", description: "Exact text to find and replace. Copy from ReadFile output. Include surrounding lines for unique matches." },
      new_string: { type: "string", description: "Replacement text" },
      replace_all: { type: "boolean", description: "Replace ALL occurrences (default: false — only replaces first match)" },
    },
    required: ["file_path", "old_string", "new_string"],
  },
  requiresApproval: true,
  execute: async (args, options) => {
    const { file_path, old_string, new_string, replace_all } = args as Args;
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
      const nNew = normalizeTo(new_string, match.matchedLe);
      const replaced = content.split(matchedOld).join(nNew);
      const { writtenPath } = await writeWithFallback(resolvedPath, replaced);
      await verifyWrite(replaced, resolvedPath, writtenPath, 1);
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

    // 写回 + 验证 + 自动重试
    const { writtenPath } = await writeWithFallback(resolvedPath, replaced);
    await verifyWrite(replaced, resolvedPath, writtenPath, 1);
    preview(resolvedPath);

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
