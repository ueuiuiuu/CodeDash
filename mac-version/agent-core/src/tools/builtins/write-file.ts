/**
 * WriteFile — 写入文件（支持覆盖写和追加写）
 *
 * 对于大文件，使用 append=true 分块写入，避免单次函数调用参数过大被截断。
 */

import type { ToolDef, ToolResult, ToolDiff } from "../../types.js";
import { resolvePath, toWritablePath, config } from "../../config.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  file_path: string;
  content: string;
  /** 追加模式：如果 true，将 content 追加到文件末尾而非覆盖。用于分块写入大文件。 */
  append?: boolean;
};

/** 尝试写入文件，若目标路径只读则自动回退到可写路径 */
async function tryWriteFile(
  targetPath: string,
  content: string,
): Promise<{ writtenPath: string; bytes: number }> {
  const result = (await hostRequest("file/write", { path: targetPath, content })) as any;

  if (!result.error) {
    return { writtenPath: targetPath, bytes: result.bytes ?? content.length };
  }

  const code = result.code as string | undefined;
  if (code === "EACCES" || code === "EPERM") {
    const fallbackPath = toWritablePath(targetPath);
    const fbResult = (await hostRequest("file/write", { path: fallbackPath, content })) as any;
    if (!fbResult.error) {
      return { writtenPath: fallbackPath, bytes: fbResult.bytes ?? content.length };
    }
    throw new Error(`Write failed on both paths. Original: ${targetPath} (${result.error}). Fallback: ${fallbackPath} (${fbResult.error})`);
  }

  throw new Error(result.error);
}

/** 追加内容到文件末尾 */
async function tryAppendFile(targetPath: string, content: string): Promise<{ path: string; bytes: number }> {
  // 读现有内容
  const readResult = await hostRequest("file/read", { path: targetPath }) as any;
  const existing = readResult.content ?? "";
  const newContent = existing + content;
  const writeResult = await hostRequest("file/write", { path: targetPath, content: newContent }) as any;
  if (writeResult.error) {
    throw new Error(writeResult.error);
  }
  return { path: targetPath, bytes: content.length };
}

/** 写入后验证，检测截断 */
async function verifyWriteLength(targetPath: string, expectedContent: string): Promise<string | null> {
  try {
    const verify = await hostRequest("file/read", { path: targetPath }) as any;
    if (!verify || !verify.content) return `File written but read back empty`;
    const actual = verify.content as string;
    if (actual.length === expectedContent.length) return null;
    // 容忍行尾符差异
    const lfExpected = expectedContent.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const lfActual = actual.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (lfExpected === lfActual) return null;
    // 长度确实不匹配 — 重试一次
    await hostRequest("file/write", { path: targetPath, content: expectedContent });
    const verify2 = await hostRequest("file/read", { path: targetPath }) as any;
    if (verify2.content?.length === expectedContent.length) return null;
    return `Write verification failed: expected ${expectedContent.length} bytes, got ${(verify2.content ?? "").length} bytes. Content was truncated. Try using append=true to write in smaller chunks.`;
  } catch {
    return `Failed to verify write`;
  }
}

export const writeFileTool: ToolDef = {
  name: "WriteFile",
  description:
    "Write content to a file. Creates parent directories if needed.\n" +
    "MODES:\n" +
    "- Default (overwrite): replaces entire file with new content\n" +
    "- append=true: appends content to end of existing file (creates file if not exists)\n\n" +
    "STRATEGY FOR LARGE FILES (+2000 chars):\n" +
    "1. Write the skeleton/structure first: WriteFile(path, '<html>...')\n" +
    "2. Append content in chunks: WriteFile(path, 'section content...', append=true)\n" +
    "3. Repeat step 2 for each section\n" +
    "This avoids function call argument truncation for very large content.\n\n" +
    "For SMALL changes to existing files, prefer EditFile (precise string replacement).",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path to the file" },
      content: { type: "string", description: "Content to write. Keep under ~1500 chars per call to avoid truncation; use append=true for larger content in chunks." },
      append: { type: "boolean", description: "If true, appends content to end of file instead of overwriting. Use for chunked writes." },
    },
    required: ["file_path", "content"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { file_path, content, append } = args as Args;
    const resolvedPath = resolvePath(file_path);

    // 读取原始文件内容用于 undo
    let originalContent = "";
    if (!append) {
      try {
        const existsResult = await hostRequest("file/exists", { path: resolvedPath }) as any;
        if (existsResult.exists) {
          const readResult = await hostRequest("file/read", { path: resolvedPath }) as any;
          originalContent = readResult.content ?? "";
        }
      } catch { /* ignore */ }
    }

    let writtenPath: string;
    let bytes: number;
    let verifyContent: string;

    if (append) {
      // 追加模式：读-拼接-写
      const existingResult = await hostRequest("file/read", { path: resolvedPath }) as any;
      const existing = existingResult.content ?? "";
      const newContent = existing + content;
      try {
        ({ writtenPath } = await tryWriteFile(resolvedPath, newContent));
        bytes = content.length;
        verifyContent = newContent;
      } catch (err: any) {
        return { success: false, output: "", error: err.message };
      }
    } else {
      // 覆盖模式
      try {
        ({ writtenPath, bytes } = await tryWriteFile(resolvedPath, content));
        verifyContent = content;
      } catch (err: any) {
        return { success: false, output: "", error: err.message };
      }
    }

    // 验证写入完整
    const verifyErr = await verifyWriteLength(writtenPath, verifyContent);
    if (verifyErr) {
      return { success: false, output: "", error: verifyErr };
    }

    const isFallback = writtenPath !== resolvedPath;
    const mode = append ? "Appended" : "Wrote";
    const msg = isFallback
      ? `${mode} ${bytes} bytes to ${writtenPath} (fallback)`
      : `${mode} ${bytes} bytes to ${writtenPath}`;

    // 只有覆盖模式才构建 diff（追加模式的 diff 无意义）
    if (!append) {
      const oldLines = originalContent ? originalContent.split("\n") : [];
      const newLines = content.split("\n");
      const diff: ToolDiff = { file_path: resolvedPath, line_start: 1, old_lines: oldLines, new_lines: newLines };
      if (originalContent) diff.revert = { original_content: originalContent };
      return { success: true, output: msg, diff };
    }

    return { success: true, output: msg };
  },
};

/**
 * CreateFile — 创建空文件或确保文件存在
 */
export const createFileTool: ToolDef = {
  name: "CreateFile",
  description:
    "Create a new empty file or ensure a file exists. Creates parent directories if needed. Does NOT overwrite existing files unless force is true.",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path to the file to create" },
      force: { type: "boolean", description: "Overwrite if file exists (default: false)" },
    },
    required: ["file_path"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { file_path, force } = args as { file_path: string; force?: boolean };
    const resolvedPath = resolvePath(file_path);

    // 检查是否已存在
    const exists = (await hostRequest("file/exists", { path: resolvedPath })) as any;
    if (exists.exists && !exists.isDirectory && !force) {
      return { success: false, output: "", error: `File already exists: ${resolvedPath}. Use force: true to overwrite.` };
    }

    let writtenPath: string;
    try {
      ({ writtenPath } = await tryWriteFile(resolvedPath, ""));
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }

    const isFallback = writtenPath !== resolvedPath;
    const msg = isFallback
      ? `Created ${writtenPath} (workspace is read-only, used fallback temp: ${config.tools.writableRoot})`
      : `Created ${writtenPath}`;
    return { success: true, output: msg };
  },
};
