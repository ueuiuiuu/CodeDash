import { useState, useEffect, useCallback } from "react";
import { onPopup, type PopupNotification } from "../utils/notifications";

type ToastItem = PopupNotification & { fading: boolean };

/**
 * 通知弹窗组件。
 * 监听 udash:notification-popup 事件，在右下角渲染滑入式弹窗。
 * 每个弹窗 5 秒后自动淡出消失。
 */
export default function NotificationToast() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) =>
      prev.map((t) => (t.id === id ? { ...t, fading: true } : t)),
    );
    // 淡出动画结束后移除
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 400);
  }, []);

  useEffect(() => {
    const unsub = onPopup((n) => {
      const item: ToastItem = { ...n, fading: false };
      setToasts((prev) => [...prev, item]);
      // 5 秒后自动消失
      setTimeout(() => dismiss(n.id), 5000);
    });
    return unsub;
  }, [dismiss]);

  if (toasts.length === 0) return null;

  return (
    <div className="notification-toast-container">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`notification-toast${t.fading ? " fading" : ""}${t.level ? " level-" + t.level : ""}`}
          onClick={() => dismiss(t.id)}
        >
          <div className="notification-toast-title">{t.title}</div>
          <div className="notification-toast-body">{t.body}</div>
        </div>
      ))}
    </div>
  );
}