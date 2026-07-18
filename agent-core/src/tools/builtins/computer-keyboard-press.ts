/**
 * ComputerKeyboardPress — 按下组合键
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = { keys: string[] };

export const computerKeyboardPressTool: ToolDef = {
  name: "ComputerKeyboardPress",
  description:
    "Press a key combination like Ctrl+C, Alt+Tab, or Win+R. " +
    "Pass an array of key names: ['ctrl', 'c'], ['alt', 'tab'], ['win', 'r']. " +
    "Supported modifiers: ctrl, alt, shift, meta/cmd/win. " +
    "Supported special keys: enter, tab, escape, backspace, delete, space, " +
    "up, down, left, right, home, end, pageup, pagedown.",
  parameters: {
    type: "object",
    properties: {
      keys: { type: "array", items: { type: "string" }, description: "Array of key names, e.g. ['ctrl','c']" },
    },
    required: ["keys"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { keys } = args as Args;
    try {
      const result = await hostRequest("comp/keyboardPress", { keys }) as any;
      return { success: true, output: `Pressed: ${result.pressed}` };
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }
  },
};