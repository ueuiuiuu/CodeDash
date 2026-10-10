/**
 * 统计窗口：饼状图 / 年度热力图
 *
 * 对应 Java 的 showStatsPanel(false|true)，两个窗口分开打开。
 *
 * 饼图（800×600）：
 *   顶部下拉「按标签统计 / 按时间段统计」
 *   左侧竖排「总时间 / 日均时间」+ 饼图，右侧图例（色块 + `名称: 12.3h (45.6%)`）
 *   配色逐色照抄 Java 的 PieChartPanel.getColorForIndex
 * 年度热力图：
 *   年份选择 + 12 个月，每月「星期一~日」表头 + 6×7 日格子 + 底部 6 档图例
 *   （面板固定白底，与 Java 一致）
 *
 * 差异：Java 的饼图从 3 点钟方向逆时针起画，这里改成 12 点钟顺时针 —— 观感更常规，
 * 分片顺序与占比完全一致。
 */

import { useMemo, useState } from "react";
import { RecordModal } from "./RecordModal";
import {
  formatDuration,
  formatHours,
  heatmapLevel,
  pieColor,
  type RecordSnapshot,
} from "../../../store/record-types";

export default function RecordStatsDialog({
  mode,
  snap,
  onClose,
}: {
  mode: "summary" | "heatmap";
  snap: RecordSnapshot;
  onClose: () => void;
}) {
  return mode === "heatmap" ? (
    <RecordModal title="年度热力图" width={860} onClose={onClose}>
      <YearHeatmap snap={snap} />
    </RecordModal>
  ) : (
    <RecordModal title="统计分析" width={800} onClose={onClose}>
      <SummaryPanel snap={snap} />
    </RecordModal>
  );
}

// ============================================================
// 饼状图
// ============================================================

function SummaryPanel({ snap }: { snap: RecordSnapshot }) {
  const [dim, setDim] = useState<"label" | "timeOfDay">("label");

  const data = useMemo(() => {
    const source = dim === "label" ? snap.stats.byLabel : snap.stats.byTimeOfDay;
    const entries = Object.entries(source).filter(([, v]) => v > 0);
    // 按时段统计固定显示 早上/中午/晚上 的顺序
    if (dim === "timeOfDay") {
      return (["早上", "中午", "晚上"] as const)
        .filter((k) => (source[k] ?? 0) > 0)
        .map((k) => [k, source[k]] as [string, number]);
    }
    return entries.sort((a, b) => b[1] - a[1]);
  }, [dim, snap.stats]);

  const total = data.reduce((sum, [, v]) => sum + v, 0);
  const avg = snap.stats.dayCount > 0 ? snap.stats.totalMinutes / snap.stats.dayCount : 0;

  return (
    <>
      <div className="record-stats-top">
        <span>统计维度: </span>
        <select className="learn-input" value={dim} onChange={(e) => setDim(e.target.value as "label" | "timeOfDay")}>
          <option value="label">按标签统计</option>
          <option value="timeOfDay">按时间段统计</option>
        </select>
      </div>

      <div className="record-stats-body">
        <div className="record-stats-left">
          <div className="record-stats-totals">
            <div>总时间: {formatDuration(snap.stats.totalMinutes)}</div>
            <div>日均时间: {formatDuration(avg)}</div>
          </div>
          <PieChart data={data} colors={snap.pieColors} />
        </div>

        <div className="record-stats-legend">
          {data.length === 0 ? (
            <div className="record-dim">没有数据</div>
          ) : (
            data.map(([name, minutes], i) => (
              <div key={name} className="record-legend-row">
                <span className="record-legend-chip" style={{ background: pieColor(snap.pieColors, i) }} />
                <span className="record-legend-text">
                  {name}: {formatHours(minutes)} ({total > 0 ? ((minutes / total) * 100).toFixed(1) : "0.0"}%)
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
}

const SIZE = 300;
const RADIUS = (SIZE - 40) / 2;

function PieChart({ data, colors }: { data: Array<[string, number]>; colors: string[] }) {
  const total = data.reduce((s, [, v]) => s + v, 0);

  if (total <= 0) {
    return (
      <div className="record-pie record-pie-empty" style={{ width: SIZE, height: SIZE }}>
        没有数据可显示
      </div>
    );
  }

  const cx = SIZE / 2;
  const cy = SIZE / 2;

  if (data.length === 1) {
    return (
      <svg width={SIZE} height={SIZE} className="record-pie">
        <circle cx={cx} cy={cy} r={RADIUS} fill={pieColor(colors, 0)} />
      </svg>
    );
  }

  let angle = 0;
  const slices = data.map(([name, value], i) => {
    const sweep = (value / total) * 360;
    const start = angle;
    angle += sweep;
    return { name, path: arcPath(cx, cy, RADIUS, start, angle), color: pieColor(colors, i) };
  });

  return (
    <svg width={SIZE} height={SIZE} className="record-pie">
      {/* 分片之间用主题底色描边，浅色/深色主题下都能看清边界 */}
      {slices.map((s) => (
        <path key={s.name} d={s.path} fill={s.color} stroke="var(--bg)" strokeWidth={1.5} />
      ))}
    </svg>
  );
}

/** 从 12 点钟方向顺时针的扇形路径 */
function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const point = (deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
  };
  const [x1, y1] = point(startDeg);
  const [x2, y2] = point(endDeg);
  const large = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
}

// ============================================================
// 年度热力图
// ============================================================

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

function YearHeatmap({ snap }: { snap: RecordSnapshot }) {
  const years = useMemo(() => {
    const set = new Set<number>();
    for (let y = 2025; y <= 2030; y++) set.add(y);
    for (const y of Object.keys(snap.heatmap)) set.add(Number(y));
    return [...set].filter((y) => Number.isFinite(y)).sort((a, b) => a - b);
  }, [snap.heatmap]);

  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(years.includes(currentYear) ? currentYear : years[0]);

  const yearData = snap.heatmap[String(year)] ?? {};

  return (
    <>
      <div className="record-stats-top">
        <span>年份: </span>
        <select className="learn-input" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>

      <div className="record-heatmap-panel">
        <div className="record-heatmap-months">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((month) => (
            <MonthGrid key={month} year={year} month={month} data={yearData} colors={snap.heatmapColors} />
          ))}
        </div>
        <div className="record-heatmap-legend">
          <span>学习时长: </span>
          {snap.heatmapLegend.map((text, i) => (
            <span key={text} className="record-heatmap-legend-item">
              <span className="record-heatmap-chip" style={{ background: snap.heatmapColors[i] }} />
              {text}
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

function MonthGrid({
  year,
  month,
  data,
  colors,
}: {
  year: number;
  month: number;
  data: Record<string, number>;
  /** 6 档色阶，由主进程随快照下发（与 Java 的 HEATMAP_COLORS 一致） */
  colors: string[];
}) {
  const firstDow = (new Date(year, month - 1, 1).getDay() + 6) % 7; // 0 = 周一
  const maxDay = new Date(year, month, 0).getDate();

  const cells: Array<{ day: number; date: string } | null> = [];
  for (let i = 0; i < 42; i++) {
    const day = i - firstDow + 1;
    if (day < 1 || day > maxDay) {
      cells.push(null);
    } else {
      cells.push({ day, date: `${String(month).padStart(2, "0")}.${String(day).padStart(2, "0")}` });
    }
  }

  return (
    <div className="record-heatmap-month">
      <div className="record-heatmap-month-title">{month}月</div>
      <div className="record-heatmap-weekdays">
        {WEEKDAYS.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div className="record-heatmap-grid">
        {cells.map((cell, i) => {
          if (cell === null) return <span key={i} className="record-heatmap-cell blank" />;
          const minutes = data[cell.date] ?? 0;
          const level = heatmapLevel(minutes);
          return (
            <span
              key={i}
              // 0 档不涂色，交给 .empty 用主题浅底色 —— 深色主题下才不会发白
              className={`record-heatmap-cell${level === 0 ? " empty" : ""}`}
              style={level === 0 ? undefined : { background: colors[level] }}
              title={`${year}年${cell.date}\n学习时长: ${(minutes / 60).toFixed(1)}小时`}
            />
          );
        })}
      </div>
    </div>
  );
}
