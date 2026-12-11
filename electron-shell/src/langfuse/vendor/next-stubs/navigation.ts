/**
 * `next/navigation` 桩（App Router 的 hook 集合）
 *
 * 上游少数组件用 App Router 的这几个 hook。控制台没有路由，给稳定的空实现。
 */

export function useRouter() {
  return {
    push: () => {},
    replace: () => {},
    back: () => {},
    forward: () => {},
    refresh: () => {},
    prefetch: () => {},
  };
}

/** 返回 null 而不是空 URLSearchParams：调用方多用它做"有没有参数"的判断 */
export function useSearchParams(): URLSearchParams | null {
  return null;
}

export function usePathname(): string {
  return "/";
}

export function useParams(): Record<string, string> {
  return {};
}

export function useSelectedLayoutSegment() {
  return null;
}

export function redirect() {
  /* no-op */
}

export function notFound(): never {
  throw new Error("notFound() 在本应用中不可用");
}
