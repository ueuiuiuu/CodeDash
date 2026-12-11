import { useRef, useState, useCallback, useEffect } from "react";

type Props = {
  items: Array<{ userText: string }>;
  currentIdx: number | null;
  onJumpTo: (index: number) => void;
};

const ITEM_H = 24;
const CONTAINER_H = 228;

export default function ChatOverviewBar({ items, currentIdx, onJumpTo }: Props) {
  const [hovered, setHovered] = useState(false);
  const marksRef = useRef<HTMLDivElement>(null);
  const [, forceUpdate] = useState(0);

  // 将 labels 面板上的滚轮事件转发到 marks 容器
  const handleLabelsWheel = useCallback((e: React.WheelEvent) => {
    if (!marksRef.current || !hovered) return;
    const { scrollTop, scrollHeight, clientHeight } = marksRef.current;
    const atTop = scrollTop <= 0 && e.deltaY < 0;
    const atBottom = scrollTop + clientHeight >= scrollHeight && e.deltaY > 0;
    if (atTop || atBottom) return;
    e.preventDefault();
    marksRef.current.scrollTop += e.deltaY;
  }, [hovered]);

  const handleScroll = useCallback(() => forceUpdate((n) => n + 1), []);

  const getPreview = useCallback((text: string) => {
    const cleaned = text.replace(/\n+/g, " ").trim();
    return cleaned.length > 80 ? cleaned.slice(0, 80) + "\u2026" : cleaned;
  }, []);

  // 不在悬停状态时，自动将 marks 滚动到当前对话位置，悬停时让用户自由滚动
  useEffect(() => {
    if (!marksRef.current || currentIdx == null) return;
    if (hovered) return;

    const maxScroll = Math.max(0, items.length * ITEM_H - CONTAINER_H);
    const targetScrollTop = Math.max(0, Math.min(
      currentIdx * ITEM_H - (CONTAINER_H - ITEM_H) / 2,
      maxScroll
    ));

    if (Math.abs(marksRef.current.scrollTop - targetScrollTop) > 1) {
      marksRef.current.scrollTop = targetScrollTop;
    }
  }, [currentIdx, items.length, hovered]);

  if (items.length === 0) return null;

  const scrollTop = marksRef.current?.scrollTop ?? 0;

  return (
    <div
      className="chat-overview-bar"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* 文字标签 */}
      <div
        onWheel={handleLabelsWheel}
        className={"chat-overview-bar__labels" + (hovered ? " chat-overview-bar__labels--visible" : "")}
      >
        {hovered &&
          items.map((item, idx) => {
            const labelTop = idx * ITEM_H - scrollTop;
            if (labelTop < -ITEM_H || labelTop > CONTAINER_H + ITEM_H) return null;
            return (
              <div
                key={idx}
                className={
                  "chat-overview-bar__label" +
                  (currentIdx === idx ? " chat-overview-bar__label--active" : "")
                }
                style={{ top: labelTop }}
                onClick={() => onJumpTo(idx)}
              >
                <span className="chat-overview-bar__label-dash">-</span>
                <span className="chat-overview-bar__label-text">
                  {getPreview(item.userText)}
                </span>
                <span className="chat-overview-bar__label-idx">#{idx + 1}</span>
              </div>
            );
          })}
      </div>

      {/* 右侧「-」标记 */}
      <div
        className="chat-overview-bar__marks"
        ref={marksRef}
        onScroll={handleScroll}
      >
        {items.map((_, idx) => (
          <div
            key={idx}
            className={
              "chat-overview-bar__mark" +
              (currentIdx === idx ? " chat-overview-bar__mark--active" : "")
            }
            onClick={() => onJumpTo(idx)}
          >
            -
          </div>
        ))}
      </div>
    </div>
  );
}
