/**
 * DiffPanel — 中间 Panel 全宽 diff 视图
 *
 * 接收 ToolDiff，展示完整文件变更。
 * 从 ToolCallLine 或 FileChangeBar 点击打开。
 */

import type { ToolDiff } from "../store/agent";

type Props = {
  diff: ToolDiff;
  onClose: () => void;
};

export default function DiffPanel({ diff, onClose }: Props) {
  const rows = buildRows(diff);

  return (
    <div className="diff-panel">
      <div className="diff-panel-header">
        <span className="diff-panel-path">{diff.file_path}</span>
        <button className="diff-panel-close" onClick={onClose}>×</button>
      </div>
      <div className="diff-panel-body">
        <div className="diff-block">
          <div className="diff-lines">
            {rows.map((r, i) => (
              <div key={i} className={`diff-line ${r.kind}`}>
                <span className="diff-num">
                  {r.kind === "removed" ? r.num : r.kind === "context" ? r.num : ""}
                </span>
                <span className="diff-prefix">
                  {r.kind === "removed" ? "-" : r.kind === "added" ? "+" : " "}
                </span>
                <span className="diff-text">{r.text}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function buildRows(diff: ToolDiff) {
  const { line_start, old_lines, new_lines } = diff;
  const rows: { kind: "context" | "removed" | "added"; num: number | null; text: string }[] = [];
  let oi = 0;
  let ni = 0;
  let ln = line_start;

  while (oi < old_lines.length || ni < new_lines.length) {
    const ol = old_lines[oi];
    const nl = new_lines[ni];

    if (ol !== undefined && nl !== undefined && ol === nl) {
      rows.push({ kind: "context", num: ln, text: ol });
      oi++;
      ni++;
      ln++;
    } else {
      if (ol !== undefined && (nl === undefined || ol !== nl)) {
        rows.push({ kind: "removed", num: ln, text: ol });
        oi++;
        ln++;
      }
      if (nl !== undefined && (ol === undefined || ol !== nl)) {
        rows.push({ kind: "added", num: null, text: nl });
        ni++;
      }
    }
  }

  return rows;
}