/**
 * `posthog-js` / `posthog-node` 桩
 *
 * 上游在少数非 hook 场景直接调用 posthog 单例做埋点。UDASH 不接 PostHog，
 * 所有方法都是 no-op；保留同名导出是为了不改动调用点。
 */

const noop = () => {};

const posthog = {
  init: noop,
  capture: noop,
  identify: noop,
  reset: noop,
  register: noop,
  unregister: noop,
  opt_out_capturing: noop,
  opt_in_capturing: noop,
  has_opted_out_capturing: () => true,
  isFeatureEnabled: () => false,
  getFeatureFlag: () => undefined,
  onFeatureFlags: noop,
  group: noop,
  alias: noop,
  set_config: noop,
  debug: noop,
  people: { set: noop },
};

export default posthog;
export { posthog };

/** posthog-node 的用法：new PostHog(key) → .capture(...) */
export class PostHog {
  capture = noop;
  identify = noop;
  shutdown = async () => {};
  flush = async () => {};
}
