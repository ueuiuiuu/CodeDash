/**
 * WriteFile — 写入新文件
 */

import type { ToolDef, ToolResult, ToolDiff } from "../../types.js";
import { resolvePath, toWritablePath, config } from "../../config.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  file_path: string;
  content: string;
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

  // 检测权限错误 (EACCES/EPERM)，尝试回退到可写路径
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

export const writeFileTool: ToolDef = {
  name: "WriteFile",
  description:
    "Write content to a file. Creates parent directories if needed. Overwrites existing files. Use absolute paths.\n" +
    "WHEN TO USE: Creating new files. Replacing entire file contents. " +
    "Writing generated or scaffolded output.\n" +
    "WHEN NOT TO USE: For small changes to existing files, prefer EditFile — " +
    "it's more precise (only replaces what you specify) and less error-prone.",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path to the file to write" },
      content: { type: "string", description: "Content to write" },
    },
    required: ["file_path", "content"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { file_path, content } = args as Args;
    const resolvedPath = resolvePath(file_path);

    // 读取原始文件内容用于 undo
    let originalContent = "";
    try {
      const existsResult = await hostRequest("file/exists", { path: resolvedPath }) as any;
      if (existsResult.exists) {
        const readResult = await hostRequest("file/read", { path: resolvedPath }) as any;
        originalContent = readResult.content ?? "";
      }
    } catch {
      // 读取失败不阻塞写入
    }

    let writtenPath: string;
    let bytes: number;
    try {
      ({ writtenPath, bytes } = await tryWriteFile(resolvedPath, content));
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }

    const isFallback = writtenPath !== resolvedPath;

    // 写入后验证：读回文件确认写入成功
    try {
      const verify = (await hostRequest("file/read", { path: writtenPath })) as any;
      if (!verify.content) {
        return { success: false, output: "", error: `File written but read back empty: ${writtenPath}` };
      }
      // 内容匹配：容忍行尾符差异（WriteFile 的 write 可能在 Windows 上自动转换 LF→CRLF）
      const verifyContent: string = verify.content;
      if (verifyContent.length !== content.length) {
        // 检查是否只是行尾符差异
        const lfExpected = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        const lfActual = verifyContent.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        if (lfExpected !== lfActual) {
          return {
            success: false,
            output: "",
            error: `File size mismatch: wrote ${content.length} bytes but file has ${verifyContent.length} bytes at ${writtenPath}`,
          };
        }
      }
    } catch {
      return { success: false, output: "", error: `File written but cannot verify: failed to read back ${writtenPath}` };
    }

    const msg = isFallback
      ? `Wrote ${bytes} bytes to ${writtenPath} (workspace is read-only, used fallback temp: ${config.tools.writableRoot})`
      : `Wrote ${bytes} bytes to ${writtenPath}`;

    // 构建 diff（新文件无原始内容时为全部新增）
    const oldLines = originalContent ? originalContent.split("\n") : [];
    const newLines = content.split("\n");
    const diff: ToolDiff = { file_path: resolvedPath, line_start: 1, old_lines: oldLines, new_lines: newLines };
    if (originalContent) {
      diff.revert = { original_content: originalContent };
    }

    return { success: true, output: msg, diff };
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
