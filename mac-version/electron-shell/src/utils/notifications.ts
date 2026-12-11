/**
 * 通知管理器 — 声音提示 + 弹窗通知 + 系统桌面通知
 *
 * 设计：
 *   - 纯前端模块，不依赖 agent-core
 *   - 设置从 localStorage "udash_settings" 读取
 *   - 通知声使用 Web Audio API 合成（4 种可选）
 *   - 应用内弹窗通过 custom event 驱动 React 组件
 *   - 系统桌面通知通过 IPC → Electron 主进程 Notification 模块
 *
 * 设置模型（4 个独立开关，均可自由组合）:
 *   toastEnabled           — 应用内右下角弹窗
 *   systemNotificationEnabled — 系统桌面横幅
 *   soundEnabled           — 是否播放声音
 *   soundType              — 声音类型: "ding" | "chime" | "bell" | "alert"
 */

// ==========================================================
// 类型与常量
// ==========================================================

const SETTINGS_KEY = "udash_settings";

export const SOUND_TYPES = [
  { id: "ding",  label: "叮",   desc: "短促高音，温和提醒" },
  { id: "chime", label: "叮咚", desc: "双音上行，轻柔悦耳" },
  { id: "bell",  label: "铃铛", desc: "颤音铃响，清晰明快" },
  { id: "alert", label: "警报", desc: "短促警铃，强提醒" },
] as const;

export type SoundType = (typeof SOUND_TYPES)[number]["id"];

export interface NotificationSettings {
  toastEnabled: boolean;
  systemNotificationEnabled: boolean;
  soundEnabled: boolean;
  soundType: SoundType;
}

const DEFAULTS: NotificationSettings = {
  toastEnabled: true,
  systemNotificationEnabled: true,
  soundEnabled: true,
  soundType: "ding",
};

// ==========================================================
// 设置读取（兼容旧键名）
// ==========================================================

function getSettings(): NotificationSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw);
    return {
      // 新键名优先，回退到旧键名 notificationPopupEnabled / popupEnabled
      toastEnabled:
        parsed.toastEnabled ??
        parsed.notificationPopupEnabled ??
        parsed.popupEnabled ??
        DEFAULTS.toastEnabled,
      systemNotificationEnabled:
        parsed.systemNotificationEnabled ?? DEFAULTS.systemNotificationEnabled,
      soundEnabled: parsed.soundEnabled ?? DEFAULTS.soundEnabled,
      soundType: parsed.soundType ?? DEFAULTS.soundType,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

// ==========================================================
// Web Audio 基础设施
// ==========================================================

let audioCtx: AudioContext | null = null;

function ctx(): AudioContext {
  if (!audioCtx) audioCtx = new AudioContext();
  return audioCtx;
}

/** 辅助：创建一个 oscillator → gain → destination 的链路，自动启停 */
function playTone(
  freqStart: number,
  freqEnd: number,
  duration: number,
  volume: number = 0.3,
  type: OscillatorType = "sine",
): void {
  try {
    const c = ctx();
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, c.currentTime);
    osc.frequency.linearRampToValueAtTime(freqEnd, c.currentTime + duration);
    gain.gain.setValueAtTime(volume, c.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, c.currentTime + duration);
    osc.connect(gain).connect(c.destination);
    osc.start(c.currentTime);
    osc.stop(c.currentTime + duration + 0.01);
  } catch { /* 浏览器限制 AudioContext，忽略 */ }
}

// ==========================================================
// 4 种通知声
// ==========================================================

/** 叮 — 800→1200Hz 短促高音，150ms */
function playDing(): void {
  playTone(800, 1200, 0.15, 0.3, "sine");
}

/** 叮咚 — C5(523Hz)→E5(659Hz) 双音上行，每音 120ms */
function playChime(): void {
  try {
    const c = ctx();
    const t = c.currentTime;
    // 第一音
    const o1 = c.createOscillator();
    const g1 = c.createGain();
    o1.type = "sine";
    o1.frequency.setValueAtTime(523, t);
    g1.gain.setValueAtTime(0.25, t);
    g1.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    o1.connect(g1).connect(c.destination);
    o1.start(t);
    o1.stop(t + 0.14);
    // 第二音（延迟 120ms 启动）
    const o2 = c.createOscillator();
    const g2 = c.createGain();
    o2.type = "sine";
    o2.frequency.setValueAtTime(659, t + 0.12);
    g2.gain.setValueAtTime(0.25, t + 0.12);
    g2.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    o2.connect(g2).connect(c.destination);
    o2.start(t + 0.12);
    o2.stop(t + 0.28);
  } catch { /* ignore */ }
}

/** 铃铛 — 1000Hz + 8Hz 颤音（gain 振荡），400ms */
function playBell(): void {
  try {
    const c = ctx();
    const osc = c.createOscillator();
    const lfo = c.createOscillator();  // 低频振荡器调制音量
    const lfoGain = c.createGain();
    const mainGain = c.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(1000, c.currentTime);
    osc.frequency.linearRampToValueAtTime(900, c.currentTime + 0.4);

    lfo.type = "sine";
    lfo.frequency.setValueAtTime(8, c.currentTime);
    lfoGain.gain.setValueAtTime(0.15, c.currentTime);

    lfo.connect(lfoGain);
    mainGain.gain.setValueAtTime(0.3, c.currentTime);
    lfoGain.connect(mainGain.gain);  // LFO 调制主增益

    mainGain.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.45);
    osc.connect(mainGain).connect(c.destination);
    osc.start(c.currentTime);
    lfo.start(c.currentTime);
    osc.stop(c.currentTime + 0.45);
    lfo.stop(c.currentTime + 0.45);
  } catch { /* ignore */ }
}

/** 警报 — 交替 800Hz↔1000Hz，每段 80ms，共 480ms */
function playAlert(): void {
  try {
    const c = ctx();
    const t = c.currentTime;
    for (let i = 0; i < 3; i++) {
      const start = t + i * 0.16;
      const freq = i % 2 === 0 ? 800 : 1000;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.15, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.1);
      osc.connect(gain).connect(c.destination);
      osc.start(start);
      osc.stop(start + 0.1);
    }
  } catch { /* ignore */ }
}

const SOUND_PLAYERS: Record<SoundType, () => void> = {
  ding: playDing,
  chime: playChime,
  bell: playBell,
  alert: playAlert,
};

function playSound(type: SoundType): void {
  SOUND_PLAYERS[type]?.();
}

// ==========================================================
// 弹窗通知（custom event 驱动）
// ==========================================================

export type PopupNotification = {
  title: string;
  body: string;
  id: number;
  level?: "info" | "success" | "error";
};

const POPUP_EVENT = "udash:notification-popup";

function showPopup(title: string, body: string, level?: PopupNotification["level"]): void {
  const ev = new CustomEvent<PopupNotification>(POPUP_EVENT, {
    detail: { title, body, id: Date.now(), level },
  });
  document.dispatchEvent(ev);
}

// ==========================================================
// 系统桌面通知（通过 IPC → Electron 主进程）
// ==========================================================

function showSystemNotification(title: string, body: string): void {
  window.udash.notificationShow(title, body).catch(() => {});
}

// ==========================================================
// 公共 API
// ==========================================================

/** 订阅弹窗通知事件（React 组件用） */
export function onPopup(cb: (n: PopupNotification) => void): () => void {
  const handler = (e: Event) => {
    const ce = e as CustomEvent<PopupNotification>;
    cb(ce.detail);
  };
  document.addEventListener(POPUP_EVENT, handler);
  return () => document.removeEventListener(POPUP_EVENT, handler);
}

/** Agent 任务完成时调用 — 根据设置决定触发哪些通知 */
export function notifyTaskComplete(): void {
  const s = getSettings();

  if (s.soundEnabled) playSound(s.soundType);
  if (s.toastEnabled) showPopup("CodeDash", "Agent 任务已完成", "success");
  if (s.systemNotificationEnabled) showSystemNotification("CodeDash", "Agent 任务已完成");
}

/** 通用通知（供外部调用） */
export function notify(title: string, body: string, level?: PopupNotification["level"]): void {
  const s = getSettings();
  if (s.soundEnabled) playSound(s.soundType);
  if (s.toastEnabled) showPopup(title, body, level);
  if (s.systemNotificationEnabled) showSystemNotification(title, body);
}

// ==========================================================
// 测试 API（Settings 面板用 — 忽略设置开关）
// ==========================================================

/** 测试指定类型的通知声 */
export function testSound(type: SoundType): void {
  playSound(type);
}

/** 测试应用内弹窗 */
export function testToast(): void {
  showPopup("CodeDash 测试", "如果你看到这条消息，应用内弹窗正常！");
}

/** 测试系统桌面通知 */
export function testSystemNotification(): void {
  showSystemNotification("CodeDash 测试", "如果你看到这条消息，系统桌面通知正常！");
}

/** 一键测试全部 */
export function testAll(): void {
  const s = getSettings();
  if (s.soundEnabled) playSound(s.soundType);
  showPopup("CodeDash 测试", "弹窗 + 系统通知 + 声音 — 如果你同时感知到三者，一切正常！");
  showSystemNotification("CodeDash 测试", "系统桌面通知正常！");
}