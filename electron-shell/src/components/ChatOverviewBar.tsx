import { useState, useRef, useEffect, useCallback } from "react";

type Props = {
  /** 所有 QA pair 的用户消息文本（用于预览） */
  items: Array<{ userText: string }>;
  /** 当前最靠近容器顶部的消息索引（只高亮这一个） */
  currentIdx: number | null;
  /** 滚动跳转到指定消息 */
  onJumpTo: (index: number) => void;
  /** 鼠标进入 */
  onHoverIn: () => void;
  /** 鼠标离开 */
  onHoverOut: () => void;
};

/**
 * 对话结构概览条 — 窄条部分（16px 圆点轨道）。
 * 展开的预览面板由父组件在 wrapper 外部渲染以防止 overflow:hidden 裁剪。
 */
export default function ChatOverviewBar({ items, currentIdx, onJumpTo, onHoverIn, onHoverOut }: Props) {
  if (items.length === 0) return null;

  return (
    <div
      className="chat-overview-bar"
      onMouseEnter={onHoverIn}
      onMouseLeave={onHoverOut}
    >
      <div className="chat-overview-bar__track">
        {items.map((_, idx) => (
          <div
            key={idx}
            className={`chat-overview-bar__dot${currentIdx === idx ? " chat-overview-bar__dot--active" : ""}`}
            onClick={() => onJumpTo(idx)}
            title={`跳到消息 ${idx + 1}`}
          />
        ))}
      </div>
    </div>
  );
}

// ---- 预览面板（独立组件，由 ChatPanel 在 wrapper 外部渲染） ----

type PreviewProps = {
  items: Array<{ userText: string }>;
  currentIdx: number | null;
  onJumpTo: (index: number) => void;
};

export function ChatOverviewPreview({ items, currentIdx, onJumpTo }: PreviewProps) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (activeIdx != null && scrollRef.current) {
      const children = scrollRef.current.children;
      const child = children[activeIdx] as HTMLElement | undefined;
      if (child) child.scrollIntoView({ block: "nearest", behavior: "auto" });
    }
  }, [activeIdx]);

  const getPreviewText = useCallback((text: string) => {
    const cleaned = text.replace(/\n+/g, " ").trim();
    return cleaned.length > 80 ? cleaned.slice(0, 80) + "\u2026" : cleaned;
  }, []);

  return (
    <div className="chat-overview-bar__preview" ref={scrollRef}>
      {items.map((item, idx) => (
        <div
          key={idx}
          className={`chat-overview-bar__preview-item${currentIdx === idx ? " chat-overview-bar__preview-item--active" : ""}${activeIdx === idx ? " chat-overview-bar__preview-item--focused" : ""}`}
          onMouseEnter={() => setActiveIdx(idx)}
          onClick={() => onJumpTo(idx)}
        >
          <span className="chat-overview-bar__preview-text">
            {getPreviewText(item.userText)}
          </span>
          <span className="chat-overview-bar__preview-num">#{idx + 1}</span>
        </div>
      ))}
    </div>
  );
}
