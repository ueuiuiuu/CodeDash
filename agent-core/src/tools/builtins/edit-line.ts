/**
 * EditLine — 行级文件编辑（追加、替换指定行）
 *
 * 从 EditFile 拆分出的独立工具，用于按行号替换或追加内容。
 */

import type { ToolDef, ToolResult, ToolDiff } from "../../types.js";
import { resolvePath, toWritablePath, config } from "../../config.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  file_path: string;
  new_string: string;
  /** 追加模式：在文件末尾追加 new_string 作为新行 */
  append_line?: boolean;
  /** 按行号替换：替换第 line_number 行（1-indexed） */
  line_number?: number;
};

// ---- 行尾符检测与适配 ----

type LineEnding = "\r\n" | "\n" | "\r";

function detectLineEnding(text: string): LineEnding {
  if (text.includes("\r\n")) return "\r\n";
  if (text.includes("\r")) return "\r";
  return "\n";
}

function normalizeTo(text: string, le: LineEnding): string {
  const unified = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (le === "\n") return unified;
  return unified.replace(/\n/g, le);
}

/** 写入回退 + 验证 */
async function writeWithFallback(targetPath: string, content: string): Promise<{ writtenPath: string }> {
  const result = (await hostRequest("file/write", { path: targetPath, content })) as any;
  if (!result.error) return { writtenPath: targetPath };
  const code = result.code as string | undefined;
  if (code === "EACCES" || code === "EPERM") {
    const fallbackPath = toWritablePath(targetPath);
    const fbResult = (await hostRequest("file/write", { path: fallbackPath, content })) as any;
    if (!fbResult.error) return { writtenPath: fallbackPath };
    throw new Error(`Write failed on both paths. Original: ${targetPath} (${result.error}). Fallback: ${fallbackPath} (${fbResult.error})`);
  }
  throw new Error(result.error);
}

async function verifyWrite(expectedContent: string, targetPath: string, writtenPath: string, retries: number = 1): Promise<void> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      await hostRequest("file/write", { path: targetPath, content: expectedContent });
    }
    const verify = (await hostRequest("file/read", { path: writtenPath })) as any;
    if (verify.content === expectedContent) return;
    if (attempt < retries) continue;
    throw new Error(
      `Write verification failed after ${retries + 1} attempt(s): expected ${expectedContent.length} bytes, got ${(verify.content ?? "").length} bytes.`,
    );
  }
}

export const editLineTool: ToolDef = {
  name: "EditLine",
  description:
    "Edit a file by line number or append a new line at the end. " +
    "Use this for simple line operations where you know the line number.\n" +
    "MODES:\n" +
    "- Append: append_line=true → appends new_string as a new line at end of file\n" +
    "- Replace by line: line_number=N → replaces the Nth line with new_string\n" +
    "When to use: adding imports, changing a single line, appending to config files. " +
    "For CONTEXTUAL replacements (matching exact text), use EditFile instead.",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path to the file" },
      new_string: { type: "string", description: "Content for the new line or replacement line" },
      append_line: { type: "boolean", description: "If true, appends new_string as a new line at end of file. line_number is ignored." },
      line_number: { type: "number", description: "1-indexed line number to replace with new_string" },
    },
    required: ["file_path", "new_string"],
  },
  requiresApproval: true,
  execute: async (args, options) => {
    const { file_path, new_string, append_line, line_number } = args as Args;
    const resolvedPath = resolvePath(file_path);

    const preview = (p: string) => options?.onProgress?.({ filePath: p, preview: new_string.length > 500 ? new_string.slice(0, 500) + "..." : new_string });

    const existsResult = await hostRequest("file/exists", { path: resolvedPath }) as any;
    if (!existsResult.exists) {
      return { success: false, output: "", error: `File not found: ${resolvedPath}` };
    }

    const readResult = await hostRequest("file/read", { path: resolvedPath }) as any;
    const content: string = readResult.content;
    const fileLe = detectLineEnding(content);

    // ---- Append mode ----
    if (append_line) {
      const normalizedNew = normalizeTo(new_string, fileLe);
      const appended = content.endsWith("\n")
        ? content + normalizedNew + fileLe
        : content + fileLe + normalizedNew;
      const trimmed = appended.replace(/\n+$/, "\n");
      const { writtenPath } = await writeWithFallback(resolvedPath, trimmed);
      await verifyWrite(trimmed, resolvedPath, writtenPath, 1);
      preview(resolvedPath);
      const isFallback = writtenPath !== resolvedPath;
      return {
        success: true,
        output: isFallback ? `1 line appended to ${writtenPath} (fallback)` : "1 line appended",
      };
    }

    // ---- Replace by line number ----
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
      lines[idx] = normalizeTo(new_string, fileLe);
      const replaced = lines.join("\n");
      const { writtenPath } = await writeWithFallback(resolvedPath, replaced);
      await verifyWrite(replaced, resolvedPath, writtenPath, 1);
      preview(resolvedPath);
      const isFallback = writtenPath !== resolvedPath;
      return {
        success: true,
        output: isFallback ? `Line ${line_number} replaced in ${writtenPath} (fallback)` : `Line ${line_number} replaced`,
      };
    }

    return {
      success: false,
      output: "",
      error: "Either append_line=true or line_number=N must be provided.",
    };
  },
};
