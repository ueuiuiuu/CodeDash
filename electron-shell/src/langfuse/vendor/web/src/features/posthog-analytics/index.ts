/**
 * PostHog 埋点桩
 *
 * 上游的追踪组件普遍会调 `usePostHogClientCapture()` 上报交互事件。UDASH 没有接
 * PostHog，也不需要接；把所有调用点变成空函数即可，组件逻辑本身不依赖返回值。
 *
 * 用桩而不是去逐个删除调用点：一是改动面小得多（几十处），二是将来真要接埋点时
 * 只需把这里换成真实现，而不是回头再翻一遍组件。
 */

type CaptureFn = (event: string, properties?: Record<string, unknown>) => void;

const noop: CaptureFn = () => {
  /* 无埋点后端，静默丢弃 */
};

/** 组件里的用法：const capture = usePostHogClientCapture(); capture("x", {...}) */
export function usePostHogClientCapture(): CaptureFn {
  return noop;
}

/** 少数非 hook 场景直接用同名导出 */
export const posthogCapture: CaptureFn = noop;

/** 上游有时会读这个开关来决定是否显示某些提示 */
export const isPostHogEnabled = false;

/**
 * 上游把这个字符串当作事件属性名，附在埋点事件上标记"v4 beta 通道是否开启"。
 * 我们不上报事件，但常量本身会被当作对象的 key 使用，所以给出同名字符串而不是 undefined。
 */
export const V4_BETA_ENABLED_POSTHOG_PROPERTY = "v4BetaEnabled" as const;
