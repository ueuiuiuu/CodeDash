// @ts-nocheck
/**
 * `@langfuse/shared` 的入口（**已裁剪的前端子集**）
 *
 * 与上游的差异说明：
 *
 * 上游这个 index.ts 是一个"什么都有"的桶文件 —— 既导出前端要的领域类型与工具，
 * 也导出服务端要的仓储、ingestion、队列、邮件模板等。对 Langfuse 自己的 Next.js
 * 应用没什么问题（服务端代码走 server 入口）；但搬到渲染进程会出事：
 *
 *   `import { ObservationLevel } from "@langfuse/shared"`
 *     → index.ts
 *     → ./interfaces/rate-limits.ts
 *     → ./server/index.ts        ← 服务端总 barrel
 *     → server/redis/redis.ts → bullmq
 *     → server/clickhouse/* → @clickhouse/client
 *     → …… 最终拖进 40+ 个纯服务端依赖
 *
 * 实测结果是引入 108 个缺失的 npm 包，且其中绝大多数在浏览器里根本无法运行。
 *
 * 所以这里只保留**追踪前端真正消费**的导出，逐条都是可达性验证过的。
 * 需要新增导出时请先用 `node _vendor-why.cjs <包名>` 确认它不会把服务端链条带进来。
 */

// ---- 基础工具 ----
export * from "./constants";
export { decodeUnicodeEscapesOnly } from "./utils/unicode";
export { stringify, stringifyForCsv } from "./utils/stringify";
export * from "./utils/zod";
export * from "./utils/json";
export * from "./utils/stringChecks";
export * from "./utils/objects";
export * from "./utils/typeChecks";
export * from "./utils/prompts";
export * from "./utils/productUrl";
export * from "./utils/jsonSchemaValidation";
export * from "./utils/chatml";
export * from "./utils/math";
export * from "./utils/dateRanges";
export * from "./utils/environment";
export * from "./utils/IORepresentation";
export * from "./utils/mediaReferences";
export * from "./utils/s3Uri";

// ---- 接口 / 类型 ----
export * from "./interfaces/filters";
export * from "./interfaces/orderBy";
export * from "./interfaces/cloudConfigSchema";
export * from "./interfaces/billingProvider";
export * from "./interfaces/parseDbOrg";
export * from "./interfaces/customLLMProviderConfigSchemas";
export * from "./interfaces/search";
export * from "./types";
export * from "./tableDefinitions";
export * from "./tableDefinitions/tracesTable";
export * from "./tableDefinitions/typeHelpers";
export * from "./observationsTable";
export * from "./eventsTable";
export * from "./domain";
export * from "./domain/webhooks";
export * from "./domain/dataset-run-items";
export * from "./domain/dataset-items";
export * from "./domain/score-configs";
export * from "./domain/home-dashboard";

// ---- 领域特性（纯 TS / zod，无服务端依赖）----
export * from "./features/scores";
export * from "./features/scoreConfigs";
export * from "./features/comments/types";
export * from "./features/evals/types";
export * from "./features/evals/evalExecutionMetadata";
export * from "./features/evals/outputDefinition";
export * from "./features/evals/observationForEval";
export * from "./features/evals/evalConfigBlocking";
export * from "./features/evals/decisionModel";
export * from "./features/evals/codeEvalConstants";
export * from "./features/evals/validateEvaluatorFilters";
export * from "./features/evals/experimentRuleNormalization";
export * from "./features/filters/filterQueryEncoding";
export * from "./features/filters/sessionPositionInTrace";
export * from "./features/filters/internalEnvironments";
export * from "./features/datasets/validation";
export * from "./features/query/types";
export * from "./features/query/dataModel";
export * from "./features/query/validateQuery";
export * from "./features/batchExport/types";
export * from "./features/batchAction/types";
export * from "./features/batchAction/addToDatasetTypes";
export * from "./features/batchAction/applyFieldMapping";
export * from "./features/inAppAgent/types";
export * from "./features/annotation/types";
export * from "./features/rbac/projectAccessRights";
export * from "./features/entitlements/plans";
export * from "./features/experiments/utils";
export * from "./features/model-pricing/";
export * from "./features/skills/types";
export * from "./features/skills/constants";
export * from "./features/analytics-integrations";

// 提示词相关：纯 TS（正则常量与类型），被 UI 的 PromptReferences 等引用
export * from "./features/prompts/parsePromptDependencyTags";
export * from "./features/prompts/types";
export * from "./features/prompts/constants";
export * from "./features/prompts/validation";

// ---- 错误类型 ----
export * from "./errors/index";

// ---- 表格名枚举（BatchExportTableButton 等引用）----
export { BatchTableNames } from "./interfaces/tableNames";

// ---- UDASH 侧补充（上游未从入口导出、且只存在于服务端文件里的符号）----
export * from "./udash-stubs";
