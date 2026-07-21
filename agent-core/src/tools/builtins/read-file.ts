/**
 * ReadFile — 读取文件内容或指定范围
 */

import type { ToolDef, ToolResult } from "../../types.js";
import { resolvePath, checkSkillPathAccess } from "../../config.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  file_path: string;
  offset?: number;
  limit?: number;
};

export const readFileTool: ToolDef = {
  name: "ReadFile",
  description:
    "Read a file from the local filesystem. This is your PRIMARY tool for understanding code. " +
    "ALWAYS read a file before editing it — never rely on memory or assumptions.\n" +
    "USAGE: Full file: omit offset/limit. Range: use offset (1-indexed line) and limit (line count).\n" +
    "STRATEGY: Read before every edit. Read after every write/edit to verify correctness. " +
    "If EditFile fails with 'string not found', re-read the file to get fresh content, then retry. " +
    "For large files, read only the relevant section using offset/limit.",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path to the file" },
      offset: { type: "integer", description: "1-indexed starting line (optional)" },
      limit: { type: "integer", description: "Max number of lines to read (optional)" },
    },
    required: ["file_path"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { file_path, offset, limit } = args as Args;
    const resolvedPath = resolvePath(file_path);

    // 拦截对已禁用/关闭 Skill 文件的访问
    const skillBlock = checkSkillPathAccess(resolvedPath);
    if (skillBlock) {
      return { success: false, output: "", error: skillBlock };
    }

    const existsResult = await hostRequest("file/exists", { path: resolvedPath }) as any;
    if (!existsResult.exists) {
      return { success: false, output: "", error: `File not found: ${resolvedPath}` };
    }
    if (existsResult.isDirectory) {
      return { success: false, output: "", error: `Path is a directory: ${resolvedPath}` };
    }

    const readResult = await hostRequest("file/read", { path: resolvedPath }) as any;
    const content: string = readResult.content;

    if (offset === undefined && limit === undefined) {
      return { success: true, output: content };
    }

    const lines = content.split("\n");
    const start = (offset ?? 1) - 1;
    const end = limit ? start + limit : lines.length;
    const slice = lines.slice(start, end);

    let output = "";
    for (let i = 0; i < slice.length; i++) {
      output += `${start + i + 1}|${slice[i]}\n`;
    }

    return { success: true, output };
  },
};
