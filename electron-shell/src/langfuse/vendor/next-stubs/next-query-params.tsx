/**
 * `next-query-params` 桩
 *
 * 上游用它在 Next.js 页面里同步 URL 查询参数。这个包里除了 Provider 之外的内容
 * 与 `use-query-params` 等价，所以直接转发：Provider 换成不写 URL 的内存版本，
 * 其余 hook 原样透传。
 *
 * 为什么不用真实实现：next-query-params 的 Provider 依赖 Next 的路由器事件，
 * 在我们这里没有可同步的目标。而调用点（SelectionContext 等）只需要
 * "有个 Provider 包着、读到的值能工作"，不关心它是否真的落到 URL。
 */

import type { ReactNode } from "react";
import { QueryParamProvider } from "use-query-params";
import { WindowHistoryAdapter } from "use-query-params/adapters/window";

export {
  useQueryParam,
  useQueryParams,
  withQueryParams,
  StringParam,
  NumberParam,
  BooleanParam,
  ObjectParam,
  ArrayParam,
  JsonParam,
  DateParam,
  DelimitedArrayParam,
  NumericArrayParam,
  encodeQueryParams,
  decodeQueryParams,
  updateLocation,
} from "use-query-params";

/**
 * 不接路由器：use-query-params 的默认适配器会走 window.location + history，
 * 在 Electron 的 file:// 下可用，且不会与 UDASH 的其它状态冲突
 * （控制台自身的选中状态由 SelectionContext 的 state 承载）。
 */
export function NextQueryParamProvider({ children }: { children?: ReactNode }) {
  return <QueryParamProvider adapter={WindowHistoryAdapter}>{children}</QueryParamProvider>;
}
