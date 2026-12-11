// @ts-nocheck
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 自动生成的桩：@/src/features/rbac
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
 * 引用方（11 个文件）：
 *   src/langfuse/vendor/web/src/features/traces/components/IOPreview/components/CorrectedOutputField.tsx
 *   src/langfuse/vendor/web/src/features/scores/components/AnnotateDrawerController.tsx
 *   src/langfuse/vendor/web/src/features/scores/ScoresTable.tsx
 *   src/langfuse/vendor/web/src/features/widgets/components/DashboardWidget.tsx
 *   src/langfuse/vendor/web/src/features/widgets/components/WidgetTable/ConnectedWidgetTable.tsx
 *   src/langfuse/vendor/web/src/features/widgets/components/PresetDashboardWidget.tsx
 *   …还有 5 个
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { callable, hookResult, denied } from "@udash/stub-runtime";

export const useHasProjectAccess: any = hookResult("useHasProjectAccess");
