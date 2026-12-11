import pathlib

PATH = r'<project>\electron-shell\src\components\CleanLeftPanel.tsx'

content = r"""import { useT } from "../i18n";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { agent } from "../store/agent";

type SessionItem = {
  id: string;
  state: string;
  workspaceRoot?: string;
  title?: string;
  compressionMode?: string;
  createdAt: number;
};

type Props = {
  workspaceRoot: string;
  currentSessionId: string;
  onSelectSession: (sessionId: string) => void;
  onOpenProject: (folderPath: string) => void;
  onNewChat: () => void;
  onPlugins: () => void;
  onAutomation: () => void;
  onSettings: () => void;
  isActive: boolean;
};

function timeLabel(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60_000) return "\u521a\u521a";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m\u524d`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h\u524d`;
  return d.toLocaleDateString();
}
"""

print("Content starts with:", content[:50])
pathlib.Path(PATH).write_text(content, encoding='utf-8')
print("Written")
