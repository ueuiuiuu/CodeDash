/**
 * BrowserUpload — 上传文件到页面中的 file input
 *
 * 在主进程读取文件，通过 base64 传入页面创建 File 对象，设置到 file input 并触发 change 事件。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  selector: string;
  filePath: string;
};

export const browserUploadTool: ToolDef = {
  name: "BrowserUpload",
  description:
    "Upload a local file to a file input element on the page. " +
    "Reads the file from disk and sets it on the input[type=file] element. " +
    "Triggers change and input events for framework compatibility.",
  parameters: {
    type: "object",
    properties: {
      selector: {
        type: "string",
        description:
          "CSS selector for the file input element (e.g. 'input[type=file]', '#upload')",
      },
      filePath: {
        type: "string",
        description: "Absolute path to the file to upload",
      },
    },
    required: ["selector", "filePath"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { selector, filePath } = args as Args;

    try {
      const result = (await hostRequest("browser/upload", { selector, filePath })) as {
        success: boolean;
        file?: string;
        size?: number;
        error?: string;
      };

      if (!result.success) {
        return { success: false, output: "", error: result.error || "Upload failed" };
      }

      return {
        success: true,
        output: `Uploaded: ${result.file} (${result.size} bytes)`,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Upload failed: ${err.message}`,
      };
    }
  },
};