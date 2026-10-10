/**
 * 「生成学习周报」的结果弹窗
 *
 * 之所以要一个弹窗而不是静默生成：周报是**写文件**的操作，而且有两种失败语义
 * （本周没有任何数据 / 真的出错）。静默失败会让用户以为按钮坏了，
 * 所以这里明确回执：生成了什么、落在哪、或者为什么没生成。
 *
 * 文件本身在生成时就已在编辑器里打开了，这个弹窗只负责说明与善后。
 */

import { RecordModal } from "./RecordModal";
import { formatDuration } from "../../../store/record-types";

export type WeeklyDialogState = {
  ok: boolean;
  reason?: "empty" | "error";
  message?: string;
  path?: string;
  /** 本周区间，yyyy-MM-dd */
  start?: string;
  end?: string;
  minutes?: number;
  practice?: number;
};

export default function RecordWeeklyDialog({
  state,
  onClose,
}: {
  state: WeeklyDialogState;
  onClose: () => void;
}) {
  const range = state.start && state.end ? `${state.start} ~ ${state.end}` : "";

  return (
    <RecordModal
      title={state.ok ? "学习周报已生成" : "没能生成学习周报"}
      width={520}
      onClose={onClose}
      footer={
        <>
          <button className="learn-btn primary" onClick={onClose}>
            知道了
          </button>
        </>
      }
    >
      {state.ok ? (
        <>
          <div className="record-hint">
            {range ? `已汇总 ${range} 这一周的数据，` : ""}Markdown 已存进资料文件夹，并在编辑器里打开。
          </div>
          <div className="record-weekly-summary">
            <div className="record-weekly-row">
              <span className="record-weekly-label">学习时长</span>
              <span className="record-weekly-value">{formatDuration(state.minutes ?? 0)}</span>
            </div>
            <div className="record-weekly-row">
              <span className="record-weekly-label">做题数</span>
              <span className="record-weekly-value">{state.practice ?? 0} 道</span>
            </div>
            <div className="record-weekly-row">
              <span className="record-weekly-label">文件位置</span>
              <span className="record-weekly-value record-weekly-path" title={state.path}>
                {state.path}
              </span>
            </div>
          </div>
          <div className="record-hint">
            周报会同时统计便携记录里的学习时长与题库里的练习记录，并给出与上一周的对比。
            下次对同一周再生成会覆盖这份文件。
          </div>
        </>
      ) : (
        <>
          <div className="record-error">
            {state.reason === "empty"
              ? `本周（${range}）还没有任何学习记录或练习记录。先记上一点，再来生成吧。`
              : state.message || "未知错误"}
          </div>
          {state.reason === "empty" && (
            <div className="record-hint">
              便携记录的时间块、以及题库里的练习记录，任意一项有数据就能生成。
            </div>
          )}
        </>
      )}
    </RecordModal>
  );
}
