/**
 * ComputerMouseDrag — 拖拽鼠标
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = { from: { x: number; y: number }; to: { x: number; y: number } };

export const computerMouseDragTool: ToolDef = {
  name: "ComputerMouseDrag",
  description:
    "Drag the mouse from one screen position to another. " +
    "Useful for drag-and-drop operations, selecting text, or moving windows.",
  parameters: {
    type: "object",
    properties: {
      from: { type: "object", description: "Starting position {x, y}" },
      to: { type: "object", description: "Ending position {x, y}" },
    },
    required: ["from", "to"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { from, to } = args as Args;
    try {
      await hostRequest("comp/mouseDrag", { from, to });
      return { success: true, output: `Dragged from (${from.x},${from.y}) to (${to.x},${to.y})` };
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }
  },
};