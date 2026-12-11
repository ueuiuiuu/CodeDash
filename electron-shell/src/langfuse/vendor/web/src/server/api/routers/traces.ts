/**
 * 类型桩：替代 Langfuse 的 `src/server/api/routers/traces.ts`
 *
 * 上游这个文件是一个 tRPC router（几千行、依赖 Prisma / ClickHouse / 认证），
 * 但移植过来的追踪前端**只从它这里取两个纯类型**：
 *   ObservationReturnTypeWithMetadata / ObservationReturnType
 *
 * 所以这里只保留这两个类型定义（逐字保留上游写法），把整个 router 去掉。
 * 这样渲染进程既不需要 tRPC，也不会被拖进服务端依赖。
 */

import type { Observation } from "@langfuse/shared";

export type ObservationReturnTypeWithMetadata = Omit<
  Observation,
  "input" | "output" | "metadata"
> & {
  traceId: string;
  metadata: string | null;
  traceName?: string | null;
  traceTags?: string[];
  // optional, because in v4 an observation can have those properties
  userId?: string | null;
  sessionId?: string | null;
  release?: string | null;
};

export type ObservationReturnType = Omit<
  ObservationReturnTypeWithMetadata,
  "metadata"
>;
