/**
 * 便携记录页面的弹窗外壳
 *
 * 不自己造一套：直接复用 CodeDash 的通用弹窗骨架
 * （`.modal-overlay / .modal-dialog / .modal-header / .modal-body / .modal-footer`，
 * 与 CreateProjectDialog、ExploreModal 是同一套），这样便携记录的对话框和
 * 应用其它对话框长得一样，切主题时一起变。
 *
 * 本文件只额外提供两点便携记录自己的**排版**（不是皮肤）：
 *   - `.record-form`：字段逐行竖排
 *   - `Field`：左标签右控件两列
 */

import type { ReactNode } from "react";

type Props = {
  title: string;
  width?: number;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
};

export default function RecordModal({ title, width = 500, onClose, children, footer }: Props) {
  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div
        className="modal-dialog"
        style={{ width, maxWidth: "92%" }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span className="modal-title">{title}</span>
          <button className="modal-close" onClick={onClose} aria-label="关闭">
            &times;
          </button>
        </div>
        <div className="modal-body">
          <div className="record-form">{children}</div>
        </div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

/** 同时提供具名导出，方便调用方按需 import */
export { RecordModal };

/** 表单行：左标签右控件，对齐 Java 的 GridBagLayout 两列布局 */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="record-field">
      <span className="record-field-label">{label}</span>
      <span className="record-field-control">{children}</span>
    </label>
  );
}
