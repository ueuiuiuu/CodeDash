import { useState, useEffect } from "react";

/**
 * BrowserOverlay — 当 Electron BrowserView 覆盖中间面板时，
 * 在右上角显示一个浮动关闭按钮，允许用户手动隐藏浏览器。
 */
export default function BrowserOverlay() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const unsub = window.udash.onBrowserStateChange((state) => {
      setVisible(!!state.visible);
    });
    return unsub;
  }, []);

  if (!visible) return null;

  return (
    <div className="browser-overlay">
      <button
        className="browser-overlay-close"
        onClick={() => window.udash.browserHide()}
        title="关闭浏览器预览"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
          <line x1="3" y1="3" x2="13" y2="13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <line x1="13" y1="3" x2="3" y2="13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}