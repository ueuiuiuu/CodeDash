/**
 * 便携记录的数据订阅
 *
 * 主进程是唯一数据源：任何写入（本页对话框、正文手改、study 模式的 Agent 工具）
 * 都会广播 learn:record-changed，这里转成版本号并重新拉取快照，
 * 所以「Agent 改完，页面自动刷新」不需要额外逻辑。
 */

import { useCallback, useEffect, useState } from "react";
import { learnStore } from "../../../store/learn";
import type { RecordSnapshot } from "../../../store/record-types";

export type RecordApi = {
  snap: RecordSnapshot | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
  /** 订阅变更版本号（用于组件里其他依赖数据的派生状态） */
  revision: number;
};

export function useRecord(): RecordApi {
  const [snap, setSnap] = useState<RecordSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(learnStore.recordRevision);

  const reload = useCallback(() => {
    setLoading(true);
    window.udash
      .recordLoad()
      .then((next) => {
        setSnap(next);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => learnStore.subscribeRecord(() => setRevision(learnStore.recordRevision)), []);

  useEffect(() => {
    reload();
  }, [reload, revision]);

  return { snap, error, loading, reload, revision };
}
