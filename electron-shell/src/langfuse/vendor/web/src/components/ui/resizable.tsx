// @ts-nocheck
/**
 * 可拖拽分栏的包装（**已改写为适配 UDASH 的 react-resizable-panels v2**）
 *
 * 上游基于 react-resizable-panels v4，其 API 是 `Group` / `Panel` / `Separator`
 * 加上 `usePanelRef` / `useDefaultLayout` 两个 hook。而 UDASH 自己用的是 v2
 * （`PanelGroup` / `Panel` / `PanelResizeHandle`），v4 与 v2 的导出名不兼容。
 *
 * 两条路都不好走：升级到 v4 会改动 UDASH 所有布局（CleanLayout / LearnLayout /
 * App 的三栏都依赖 v2 的名字）；降级上游代码则要改十几个文件。
 * 所以这里保留**上游的导出名**，内部改用 v2 实现 —— 引用方完全不用动，
 * 项目里也只需要装一个版本。
 *
 * 语义差异说明（对本控制台无实际影响）：
 *   - v4 的 `orientation` 映射到 v2 的 `direction`
 *   - v4 的 `usePanelRef`（命令式操作面板）在 v2 没有对应物，返回空 ref
 *   - v4 的 `useDefaultLayout`（布局持久化）在 v2 由 `autoSaveId` 承担，这里返回空对象
 * 用到这三处的是 TraceLayoutDesktop 等外壳组件，它们不在本控制台的渲染路径上。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import type { ReactNode } from "react";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
  type ImperativePanelHandle,
} from "react-resizable-panels";

import { cn } from "@/src/utils/tailwind";

type Orientation = "horizontal" | "vertical";

function toDirection(orientation?: Orientation) {
  return orientation === "vertical" ? "vertical" : "horizontal";
}

function ResizablePanelGroup({
  className,
  orientation,
  children,
  ...props
}: {
  className?: string;
  orientation?: Orientation;
  children?: ReactNode;
  [key: string]: any;
}) {
  return (
    <PanelGroup
      data-slot="resizable-panel-group"
      className={cn("flex h-full w-full aria-[orientation=vertical]:flex-col", className)}
      direction={toDirection(orientation)}
      {...props}
    >
      {children}
    </PanelGroup>
  );
}

function ResizablePanel({ children, ...props }: { children?: ReactNode; [key: string]: any }) {
  return (
    <Panel data-slot="resizable-panel" {...props}>
      {children}
    </Panel>
  );
}

function ResizableHandle({
  withHandle,
  className,
  children,
  ...props
}: {
  withHandle?: boolean;
  className?: string;
  children?: ReactNode;
  [key: string]: any;
}) {
  return (
    <PanelResizeHandle
      data-slot="resizable-handle"
      className={cn(
        "bg-border ring-offset-background focus-visible:ring-ring relative flex w-px items-center justify-center",
        "focus-visible:ring-1 focus-visible:outline-hidden",
        className,
      )}
      {...props}
    >
      {withHandle && <div className="bg-border z-10 flex h-6 w-1 shrink-0 rounded-lg" />}
      {children}
    </PanelResizeHandle>
  );
}

/** v2 没有命令式面板引用；返回空 ref，调用方取 .current 时得到 null */
export function usePanelRef(): { current: ImperativePanelHandle | null } {
  return { current: null };
}

/** v2 的布局持久化是 PanelGroup 的 autoSaveId；这里返回空对象保持签名兼容 */
export function useDefaultLayout(_options?: unknown): Record<string, never> {
  return {};
}

export { ResizableHandle, ResizablePanel, ResizablePanelGroup };
