/**
 * `next/link` 桩
 *
 * 上游组件用 Next 的 Link 做客户端路由。UDASH 的 Langfuse 控制台没有路由体系
 * （视图切换由组件 state 驱动），所以把 Link 降级成一个普通 <a>：
 * 视觉与交互都保留，只是点击不再由路由器接管。
 *
 * 之所以要桩而不是删掉 Link：调用点分布在几十个组件里，删除会改动大量上游代码，
 * 后续同步上游时冲突面也大。
 */

import type { AnchorHTMLAttributes, ReactNode } from "react";

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string | { pathname?: string; query?: Record<string, unknown> };
  children?: ReactNode;
  /** Next 的旧用法标记，这里无意义，接收后丢弃 */
  legacyBehavior?: boolean;
  prefetch?: boolean;
  replace?: boolean;
  scroll?: boolean;
  shallow?: boolean;
  passHref?: boolean;
};

function hrefToString(href: LinkProps["href"]): string {
  if (typeof href === "string") return href;
  const pathname = href?.pathname ?? "";
  const query = href?.query ?? {};
  const qs = new URLSearchParams(
    Object.entries(query).map(([k, v]) => [k, String(v ?? "")]),
  ).toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export default function Link({ href, children, ...rest }: LinkProps) {
  // 剥掉 Next 专有属性，避免它们被透传成非法 DOM 属性
  const {
    legacyBehavior: _legacyBehavior,
    prefetch: _prefetch,
    replace: _replace,
    scroll: _scroll,
    shallow: _shallow,
    passHref: _passHref,
    ...anchorProps
  } = rest;

  return (
    <a href={hrefToString(href)} {...anchorProps}>
      {children}
    </a>
  );
}
