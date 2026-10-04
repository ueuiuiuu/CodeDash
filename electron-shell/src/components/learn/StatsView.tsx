/**
 * learn://stats —— 学习统计与刷题热力图
 *
 * 热力图数据来自 daily_stats 表（每次「会了 / 不会」记一次）。
 */

import { useEffect, useMemo, useState } from "react";
import { useT } from "../../i18n";
import type { LearnStatsSummary } from "../../store/learn-types";
import { StatCard, useBankRevision } from "./common";

const DAYS = 371; // 53 周

function localDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function levelOf(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

export default function StatsView() {
  const t = useT();
  const rev = useBankRevision();

  const [summary, setSummary] = useState<LearnStatsSummary | null>(null);
  const [heatmap, setHeatmap] = useState<Record<string, number>>({});

  useEffect(() => {
    let cancelled = false;
    Promise.all([window.udash.learnStatsSummary(), window.udash.learnStatsHeatmap(DAYS)])
      .then(([s, h]) => {
        if (cancelled) return;
        setSummary(s);
        setHeatmap(h ?? {});
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [rev]);

  /** 按周分列：每列 7 天（周一起） */
  const weeks = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(today);
    start.setDate(start.getDate() - (DAYS - 1));
    // 回退到该周的周一
    const dow = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - dow);

    const columns: Array<Array<{ date: string; count: number }>> = [];
    const cursor = new Date(start);
    while (cursor <= today) {
      const col: Array<{ date: string; count: number }> = [];
      for (let i = 0; i < 7; i++) {
        const dateStr = localDateStr(cursor);
        col.push({
          date: dateStr,
          count: cursor <= today ? (heatmap[dateStr] ?? 0) : -1,
        });
        cursor.setDate(cursor.getDate() + 1);
      }
      columns.push(col);
    }
    return columns;
  }, [heatmap]);

  return (
    <div className="learn-doc">
      <div className="learn-doc-header">
        <span className="learn-doc-title">{t("learn.stats.title")}</span>
      </div>

      <div className="learn-doc-body">
        <div className="learn-stat-grid">
          <StatCard label={t("learn.stats.total")} value={summary?.total_questions ?? 0} />
          <StatCard label={t("learn.stats.practiced")} value={summary?.total_practiced ?? 0} />
          <StatCard label={t("learn.stats.today")} value={summary?.today_count ?? 0} />
          <StatCard label={t("learn.stats.mastered")} value={summary?.mastered_count ?? 0} />
          <StatCard label={t("learn.stats.collection")} value={summary?.collection_count ?? 0} />
        </div>

        <div className="learn-section">
          <div className="learn-section-title">{t("learn.stats.heatmap")}</div>
          <div className="learn-heatmap">
            {weeks.map((col, ci) => (
              <div key={ci} className="learn-heatmap-col">
                {col.map((cell) =>
                  cell.count < 0 ? (
                    <span key={cell.date} className="learn-heatmap-cell blank" />
                  ) : (
                    <span
                      key={cell.date}
                      className={`learn-heatmap-cell level-${levelOf(cell.count)}`}
                      title={`${cell.date} · ${cell.count} 次`}
                    />
                  ),
                )}
              </div>
            ))}
          </div>
          <div className="learn-heatmap-legend">
            <span>少</span>
            {[0, 1, 2, 3, 4].map((lv) => (
              <span key={lv} className={`learn-heatmap-cell level-${lv}`} />
            ))}
            <span>多</span>
          </div>
        </div>
      </div>
    </div>
  );
}
