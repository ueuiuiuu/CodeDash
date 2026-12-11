/**
 * `@sentry/nextjs` 桩
 *
 * 上游用 Sentry 的 ErrorBoundary 包住容易出错的 IO 视图，出错时上报并展示兜底 UI。
 * UDASH 没有接 Sentry，但**错误边界本身是有价值的**，所以这里保留捕获与兜底渲染，
 * 只把上报那一步去掉：出错的子树显示一条可读的提示，而不是整块白屏。
 */

import { Component, type ErrorInfo, type ReactNode } from "react";

type ErrorBoundaryProps = {
  children?: ReactNode;
  fallback?: ReactNode | ((props: { error: Error; resetError: () => void }) => ReactNode);
  showDialog?: boolean;
  onError?: (error: Error, info: ErrorInfo) => void;
};

type ErrorBoundaryState = { error: Error | null };

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
    console.error("[langfuse-vendor] 组件渲染出错:", error, info.componentStack);
  }

  resetError = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children ?? null;

    const { fallback } = this.props;
    if (typeof fallback === "function") {
      return fallback({ error, resetError: this.resetError });
    }
    if (fallback !== undefined) return fallback;

    return (
      <div className="m-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs">
        <p className="font-medium text-destructive">这块内容渲染失败</p>
        <p className="mt-1 break-all text-muted-foreground">{error.message}</p>
        <button
          type="button"
          onClick={this.resetError}
          className="mt-2 rounded border border-border px-2 py-0.5 text-[11px] hover:bg-accent"
        >
          重试
        </button>
      </div>
    );
  }
}

/** 上游少数地方直接调这两个上报函数 */
export function captureException(error: unknown) {
  console.error("[langfuse-vendor] captureException:", error);
}

export function captureMessage(message: string) {
  console.warn("[langfuse-vendor] captureMessage:", message);
}

export function withSentryConfig<T>(config: T): T {
  return config;
}

export function init() {
  /* 无 Sentry 后端 */
}

// ============================================================
// 其余常用 API 的 no-op 表面
// ============================================================
//
// 上游把 Sentry 当作横切能力用（打标签、量测、开 span）。UDASH 没有 Sentry，
// 但调用点散布在若干可达文件里。与其一个个撞构建错误，这里一次给全常用 API：
// 语义上都是"什么都不做"，返回值也是空 —— 不会因为返回假 span 而改变业务分支。

export function getActiveSpan(): undefined {
  return undefined;
}

export function getRootSpan(_span?: unknown): undefined {
  return undefined;
}

/** Sentry 的事件类型，用于类型位置 */
export type ErrorEvent = {
  type?: string;
  exception?: { values?: Array<{ value?: string; type?: string }> };
  contexts?: Record<string, unknown>;
  [key: string]: unknown;
};

export function startSpan<T>(_opts: unknown, fn: (span: undefined) => T): T {
  return fn(undefined);
}

export function startInactiveSpan(_opts: unknown): undefined {
  return undefined;
}

export function startSpanManual<T>(_opts: unknown, fn: (span: undefined, finish: () => void) => T): T {
  return fn(undefined, () => {});
}

export function getClient(): undefined {
  return undefined;
}

export function getCurrentScope() {
  return {
    setTag: () => {},
    setTags: () => {},
    setContext: () => {},
    setExtras: () => {},
    setUser: () => {},
    setLevel: () => {},
    addBreadcrumb: () => {},
  };
}

export function withScope<T>(cb: (scope: unknown) => T): T {
  return cb(getCurrentScope());
}

export function setTag() {}
export function setTags() {}
export function setContext() {}
export function setUser() {}
export function setExtra() {}
export function setExtras() {}
export function setMeasurement() {}
export function setLevel() {}
export function addBreadcrumb() {}
export function flush() {
  return Promise.resolve(true);
}
export function close() {
  return Promise.resolve(true);
}
export function isInitialized() {
  return false;
}

export const metrics = {
  count: () => {},
  distribution: () => {},
  gauge: () => {},
};

export const logger = {
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
};

/** Span 类型在类型位置被引用 */
export type Span = {
  setAttribute: (k: string, v: unknown) => void;
  setAttributes: (a: Record<string, unknown>) => void;
  end: () => void;
  spanContext: () => { traceId: string; spanId: string };
};

/** `import * as Sentry from "@sentry/nextjs"` 的用法 */
export const Sentry = {
  init,
  captureException,
  captureMessage,
  getActiveSpan,
  getRootSpan,
  startSpan,
  startInactiveSpan,
  startSpanManual,
  getClient,
  getCurrentScope,
  withScope,
  setTag,
  setTags,
  setContext,
  setUser,
  setExtra,
  setExtras,
  setMeasurement,
  setLevel,
  addBreadcrumb,
  flush,
  close,
  isInitialized,
  metrics,
  logger,
  ErrorBoundary,
};

export default Sentry;
