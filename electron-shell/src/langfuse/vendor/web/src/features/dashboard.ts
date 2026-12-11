// @ts-nocheck
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 自动生成的桩：@/src/features/dashboard
 *
 * 上游这个模块属于未移植的功能（权限 / 提示 / 多租户 / 开关 / 调度等），
 * 但被追踪视图间接引用。为了让渲染进程不被这些与展示无关的依赖卡住，
 * 这里按"实际被导入的名字"生成最小导出。
 *
 * 语义约定：
 *   - useXxx                 → 返回宽松结果对象（不抛错，属性访问都得得到东西）
 *   - is/has/can/shouldXxx   → false（默认关闭，避免暴露不该出现的入口）
 *   - 其它                   → 可调用、可属性访问的宽松代理
 *
 * 由 _vendor-stubgen.cjs 生成，请勿手工编辑；需要真实语义时改为手写实现并
 * 从生成器里排除。
 *
 * 引用方（6 个文件）：
 *   src/langfuse/vendor/web/src/features/scores/adapters/index.ts
 *   src/langfuse/vendor/web/src/features/widgets/utils.ts
 *   src/langfuse/vendor/web/src/features/widgets/utils/import-export-utils.ts
 *   src/langfuse/vendor/web/src/features/widgets/components/DashboardWidget.tsx
 *   src/langfuse/vendor/web/src/features/widgets/components/WidgetForm.tsx
 *   src/langfuse/vendor/web/src/features/widgets/components/widgetFormSchema.ts
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { callable, hookResult, denied } from "@udash/stub-runtime";

export const buildTableFilterHref: any = callable("buildTableFilterHref");
export const buildViewAsTableHint: any = callable("buildViewAsTableHint");
export const getWidgetImportFilterConfig: any = callable("getWidgetImportFilterConfig");
export const mapLegacyUiTableFilterToView: any = callable("mapLegacyUiTableFilterToView");
export const mapWidgetUiTableFilterToView: any = callable("mapWidgetUiTableFilterToView");
export const normalizeStoredWidgetFiltersForEditor: any = callable("normalizeStoredWidgetFiltersForEditor");
export const partitionStoredUiTableFiltersToView: any = callable("partitionStoredUiTableFiltersToView");
export const partitionWidgetUiTableFiltersToView: any = callable("partitionWidgetUiTableFiltersToView");
export const transformCategoricalScoresToChartData: any = callable("transformCategoricalScoresToChartData");
export const uniqueAndSort: any = callable("uniqueAndSort");
