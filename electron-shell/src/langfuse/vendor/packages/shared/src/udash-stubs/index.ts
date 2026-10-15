/**
 * UDASH 侧补充的导出（上游没有从 barrel 暴露的东西）
 *
 * 目前只有一项：`MetricSchema`。
 *
 * 上游的 `MetricSchema` 定义在**服务端**文件
 * `server/services/DashboardService/types.ts` 里，从未从 `@langfuse/shared` 的
 * 入口导出过 —— 上游自己也没这个需求，因为用它的 `features/widgets/utils/import-export-utils.ts`
 * 走的是另一个内部路径。但渲染进程只认 barrel，而那个服务端文件会连带引入
 * ClickHouse 相关的服务端代码，不能放进来。
 *
 * 所以这里给一个"接受任意对象"的宽松 schema：它的用途是校验仪表盘小组件的
 * 导入导出格式（本控制台不使用该功能），宽松处理只会放过异常输入，
 * 不会误拒合法配置，也不会把服务端依赖拖进前端包。
 */

import { z } from "zod";

/** 小组件度量的宽松 schema。上游的调用形式是 `MetricSchema.extend({...})`，需为 ZodObject。 */
export const MetricSchema = z.object({}).passthrough();

/** 同上：上游定义在服务端 DashboardService 的类型文件里，未从入口导出 */
export const DimensionSchema = z.object({}).passthrough();

/** 同上 */
export const ChartConfigSchema = z.object({}).passthrough();
