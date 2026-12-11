/**
 * `@prisma/client` 类型桩
 *
 * 为什么需要：Langfuse 的前端代码大量用 `Prisma.JsonValue` 之类的类型标注输入输出，
 * 以及在少量地方引用 Prisma 生成的枚举（Role / EvalTemplateType …）。这些引用在
 * **上游**是纯类型或由 Prisma Client 提供的值，但 UDASH 的渲染进程根本没有 Prisma，
 * 也不能有 —— Prisma Client 会连带引入 Node 侧依赖与生成的运行时。
 *
 * 做法：用 vite/tsconfig 别名把 `@prisma/client` 指到这里。类型部分忠实复刻，
 * 枚举部分给出字面量常量（值也都对，便于运行时比较）。
 *
 * 注意：这里刻意**不导出 PrismaClient 的真实实现**。凡是需要真连数据库的代码路径
 * 都不该出现在渲染进程，这里给一个一调用就抛错的占位，让误用当场暴露而不是静默失败。
 */

// ============================================================
// JSON 类型（最常被引用的一项）
// ============================================================

export type JsonValue = string | number | boolean | null | JsonObject | JsonArray;

export interface JsonObject {
  [key: string]: JsonValue;
}

export interface JsonArray extends Array<JsonValue> {}

/** 写入方向允许 undefined 被忽略，Prisma 用它区分"不设置"和"设置为 null" */
export type InputJsonValue = JsonValue;
export type NullableJsonValue = JsonValue | null;

export namespace Prisma {
  export type JsonValue = string | number | boolean | null | JsonObject | JsonArray;
  export interface JsonObject {
    [key: string]: JsonValue;
  }
  export interface JsonArray extends Array<JsonValue> {}
  export type InputJsonValue = JsonValue;
  export type NullableJsonValue = JsonValue | null;
  export type JsonNull = null;

  /**
   * 查询聚合类型在上游是 Prisma 生成的复杂映射类型。
   * 追踪前端只在几个表格列定义里用到 `XxxGetPayload<...>`，这里统一放宽成
   * 一个宽松记录类型：既能让类型检查通过，也不需要复刻 Prisma 的类型推导。
   */
  export type XxxGetPayload<_T> = Record<string, any>;
  export type XxxSelectArg = Record<string, any>;
  export type XxxIncludeArg = Record<string, any>;
  export type XxxWhereInput = Record<string, any>;

  /** 兜底：允许 `Prisma.某个没枚举到的名字` 通过类型检查 */
  export type TransactionClient = any;
}

// ============================================================
// 枚举与占位值（值与原 schema.prisma 一致或按名回显）
// ============================================================

/**
 * 用一个"按访问的名字回显为同名成员"的对象来顶替 Prisma 生成的枚举。
 *
 * 为什么不给每个枚举手写成员：这些枚举只有监控 / 计费 / 标注队列等**未移植功能**
 * 在用；追踪视图完全不需要它们。手写成员既容易写漏，也要随着上游 schema 变更维护。
 * 回显式代理能同时满足三件事：
 *   - `MonitorSeverity.WARNING` 能取到值（字符串），可用于比较与展示
 *   - 被 `z.nativeEnum(...)` 包裹时不抛错
 *   - 不需要枚举清单，将来上游加枚举成员也不会漏
 */
function enumStub(name: string): Record<string, string> {
  return new Proxy({} as Record<string, string>, {
    get(_t, prop) {
      if (typeof prop === "symbol") return undefined;
      // 让 Object.prototype 上的方法（toString 等）保持原样，避免破坏类型判断
      if (prop === "toString" || prop === "valueOf") return () => `[prisma enum stub ${name}]`;
      return String(prop);
    },
    has() {
      return true;
    },
    ownKeys() {
      return [];
    },
    getOwnPropertyDescriptor() {
      return { configurable: true, enumerable: true, value: undefined };
    },
  });
}

export const Action = enumStub("Action");
export const AnalyticsIntegrationExportSource = enumStub("AnalyticsIntegrationExportSource");
export const ApiKeyScope = enumStub("ApiKeyScope");
export const DashboardWidgetChartType = enumStub("DashboardWidgetChartType");
export const DashboardWidgetViews = enumStub("DashboardWidgetViews");
export const DatasetStatus = enumStub("DatasetStatus");
export const EvalTemplateSourceCodeLanguage = enumStub("EvalTemplateSourceCodeLanguage");
export const EvalTemplateType = enumStub("EvalTemplateType");
export const EvaluatorBlockReason = enumStub("EvaluatorBlockReason");
export const JobConfigState = enumStub("JobConfigState");
export const JobExecutionStatus = enumStub("JobExecutionStatus");
export const MediaAssociationOrigin = enumStub("MediaAssociationOrigin");
export const MonitorSeverity = enumStub("MonitorSeverity");
export const MonitorStatus = enumStub("MonitorStatus");
export const MonitorThresholdOperator = enumStub("MonitorThresholdOperator");
export const MonitorView = enumStub("MonitorView");
export const Role = enumStub("Role");
export const SystemRole = enumStub("SystemRole");
export const Trigger = enumStub("Trigger");

/** 少数地方用 Prisma.JsonNull / DbNull 之类的哨兵值 */
export const DbNull = Symbol.for("prisma.DbNull");
export const JsonNull = Symbol.for("prisma.JsonNull");
export const AnyNull = Symbol.for("prisma.AnyNull");

// ============================================================
// 占位类型（仅用于满足 import 的类型位置）
// ============================================================

export type EvalTemplate = Record<string, any>;
export type LlmApiKeys = Record<string, any>;
export type MediaAssociationOriginType = string;
export type Model = Record<string, any>;
export type Monitor = Record<string, any>;
export type Organization = Record<string, any>;
export type Price = Record<string, any>;
export type Project = Record<string, any>;
export type Prompt = Record<string, any>;
export type RoleAssignment = Record<string, any>;
export type ScoreConfig = Record<string, any>;
export type TopicConfig = Record<string, any>;
export type User = Record<string, any>;

// ============================================================
// 运行时占位
// ============================================================

/**
 * 渲染进程不该有 Prisma Client。凡是走到这里说明有服务端代码被误引进前端包，
 * 直接抛错比返回一个半残对象更容易定位。
 */
export class PrismaClient {
  constructor() {
    throw new Error(
      "PrismaClient 不应出现在渲染进程：有服务端模块被误引入前端包，请检查 import 链",
    );
  }
}

/** 默认导出：命名空间不能作为值导出，所以只带运行时类 */
export default { PrismaClient };
