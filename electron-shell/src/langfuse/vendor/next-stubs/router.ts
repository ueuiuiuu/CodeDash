/**
 * `next/router` 桩
 *
 * 上游大量组件用 `useRouter()` 读 query 参数、做跳转、判断当前路径。
 * 控制台里没有页面路由，所以给一个稳定的空路由器：
 *   - query 恒为空对象（真正的选中状态由 SelectionContext 管）
 *   - push / replace 是 no-op（视图切换不靠 URL）
 *   - pathname / asPath 给固定值，让依赖它们的"是否在详情页"之类的判断稳定成立
 *
 * 这些都写成 no-op 而不是抛错：抛出会让整棵组件树挂掉，
 * 而路由在只读的分析界面里本来就只是装饰性依赖。
 */

import { useMemo } from "react";

export type NextRouter = {
  query: Record<string, string | string[] | undefined>;
  pathname: string;
  asPath: string;
  isReady: boolean;
  route: string;
  basePath: string;
  push: (url: string, as?: string, options?: unknown) => Promise<boolean>;
  replace: (url: string, as?: string, options?: unknown) => Promise<boolean>;
  back: () => void;
  forward: () => void;
  reload: () => void;
  prefetch: (url: string) => Promise<void>;
  beforePopState: (cb: (state: unknown) => boolean) => void;
  events: {
    on: (event: string, handler: (...args: unknown[]) => void) => void;
    off: (event: string, handler: (...args: unknown[]) => void) => void;
    emit: (event: string, ...args: unknown[]) => void;
  };
};

const noopAsync = async () => false;

export function useRouter(): NextRouter {
  // 保持引用稳定：很多组件把 router 放进 useEffect/useMemo 的依赖数组
  return useMemo(
    () => ({
      query: {},
      pathname: "/",
      asPath: "/",
      isReady: true,
      route: "/",
      basePath: "",
      push: noopAsync,
      replace: noopAsync,
      back: () => {},
      forward: () => {},
      reload: () => {},
      prefetch: async () => {},
      beforePopState: () => {},
      events: { on: () => {}, off: () => {}, emit: () => {} },
    }),
    [],
  );
}

/** 少数非 hook 场景会直接 import 默认导出的 router 单例 */
const routerSingleton: NextRouter = {
  query: {},
  pathname: "/",
  asPath: "/",
  isReady: true,
  route: "/",
  basePath: "",
  push: noopAsync,
  replace: noopAsync,
  back: () => {},
  forward: () => {},
  reload: () => {},
  prefetch: async () => {},
  beforePopState: () => {},
  events: { on: () => {}, off: () => {}, emit: () => {} },
};

export default routerSingleton;
