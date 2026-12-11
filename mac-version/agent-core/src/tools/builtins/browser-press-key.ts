/**
 * BrowserPressKey — 按下键盘按键
 *
 * 在页面当前焦点元素上触发键盘事件。
 * Enter 会额外触发表单 submit，Escape 会发送到 document。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  key: string;
};

export const browserPressKeyTool: ToolDef = {
  name: "BrowserPressKey",
  description:
    "Press a keyboard key on the current page. " +
    "Supports Enter (also triggers form submit), Escape, Tab, ArrowUp/Down, etc. " +
    "The key event is dispatched on the currently focused element. " +
    "Use this to submit forms, navigate with keyboard, or close modals.",
  parameters: {
    type: "object",
    properties: {
      key: {
        type: "string",
        description:
          "Key name to press (e.g. 'Enter', 'Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'Backspace')",
      },
    },
    required: ["key"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { key } = args as Args;

    try {
      const result = (await hostRequest("browser/press-key", { key })) as {
        success: boolean;
        key: string;
      };

      return {
        success: true,
        output: `Pressed: ${result.key}`,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `PressKey failed: ${err.message}`,
      };
    }
  },
};