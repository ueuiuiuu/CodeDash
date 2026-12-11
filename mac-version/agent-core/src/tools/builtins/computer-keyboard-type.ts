/**
 * ComputerKeyboardType — 键盘输入文本
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = { text: string };

export const computerKeyboardTypeTool: ToolDef = {
  name: "ComputerKeyboardType",
  description:
    "Type text using the keyboard. Simulates individual keystrokes. " +
    "Use after clicking on an input field to enter text.",
  parameters: {
    type: "object",
    properties: {
      text: { type: "string", description: "The text to type" },
    },
    required: ["text"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { text } = args as Args;
    try {
      await hostRequest("comp/keyboardType", { text });
      return { success: true, output: `Typed: "${text.slice(0, 200)}"` };
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }
  },
};