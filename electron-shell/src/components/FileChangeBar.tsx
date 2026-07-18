/**
 * FileChangeBar — assistant 消息下方的小行
 *
 * 显示：文件名 | +N -M | undo accept keep
 * 每条文件变更独立一行，依次排队确认。
 * 点击文件名 → 打开 DiffPanel。
 */

import type { ToolDiff } from "../store/agent";

export type FileChangeItem = {
  id: string;
  diff: ToolDiff;
  accepted: boolean;
};

type Props = {
  items: FileChangeItem[];
  onUndo: (item: FileChangeItem) => void;
  onAccept: (item: FileChangeItem) => void;
  onKeepAll: () => void;
  onOpenDiff: (diff: ToolDiff) => void;
};

export default function FileChangeBar({ items, onUndo, onAccept, onKeepAll, onOpenDiff }: Props) {
  const pending = items.filter((it) => !it.accepted);
  if (pending.length === 0) return null;

  return (
    <div className="file-change-bar">
      {pending.map((item) => (
        <div key={item.id} className="fcb-row">
          <span
            className="fcb-file"
            onClick={() => onOpenDiff(item.diff)}
            title="点击查看完整 diff"
          >
            {item.diff.file_path}
          </span>
          <span className="fcb-stats">
            <span className="fcb-added">+{item.diff.new_lines.length}</span>
            {" "}
            <span className="fcb-removed">-{item.diff.old_lines.length}</span>
          </span>
          <span className="fcb-actions">
            <button
              className="fcb-btn fcb-undo"
              onClick={() => onUndo(item)}
              title="回退此文件变更"
            >undo</button>
            <button
              className="fcb-btn fcb-accept"
              onClick={() => onAccept(item)}
              title="接受此文件变更"
            >accept</button>
            <button
              className="fcb-btn fcb-keep"
              onClick={onKeepAll}
              title="一次性接受全部文件变更"
            >Keep</button>
          </span>
        </div>
      ))}
    </div>
  );
}