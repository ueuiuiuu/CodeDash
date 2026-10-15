/**
 * `@/src/utils/api`（tRPC 客户端）桩
 *
 * 上游所有取数都走 `api.<router>.<procedure>.useQuery(...)`。控制台的取数已经
 * 换成 IPC + SQLite，所以这个模块里的**每一个**成员都不该被真正调用。
 *
 * 设计取舍：桩要有两种性质
 *   1. 任何属性链都拿得到东西（`api.comments.getCount.useQuery(...)`），
 *      否则 import 阶段就报 undefined is not a function；
 *   2. 一旦被真正调用，必须**大声报错**而不是静默返回假数据 —— 静默会让
 *      "数据没显示"变成难查的谜题，而报错会直接把出问题的组件指出来。
 *
 * 实现上用一个递归 Proxy：遇属性返回新 Proxy（可调用），调用时抛错。
 * 但 `useQuery` / `useMutation` 这类 React hook 例外：它们会在渲染期被无条件调用，
 * 抛错会让整个面板白屏。对它们返回"加载中且无数据"的安全值，并打印一次告警，
 * 让组件渲染出骨架/空态而不是崩掉。
 */

const warned = new Set<string>();

function warnOnce(key: string, message: string) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[langfuse-vendor] ${message}`);
}

/** 让一个值看起来像 tRPC 查询结果，组件读 isLoading/data 都不会炸 */
function safeQueryResult(path: string) {
  warnOnce(`query:${path}`, `tRPC 查询 ${path} 未被移植的数据层替换，返回空结果`);
  return {
    data: undefined,
    error: null,
    isLoading: false,
    isPending: false,
    isError: false,
    isSuccess: false,
    isFetched: true,
    status: "success" as const,
    refetch: async () => ({ data: undefined }),
  };
}

function safeInfiniteQueryResult(path: string) {
  warnOnce(`infinite:${path}`, `tRPC 无限查询 ${path} 未被替换，返回空结果`);
  return {
    data: undefined,
    pages: undefined,
    error: null,
    isLoading: false,
    isFetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: async () => undefined,
    refetch: async () => ({ data: undefined }),
  };
}

function safeMutationResult(path: string) {
  warnOnce(`mutation:${path}`, `tRPC 变更 ${path} 未被替换，调用会被忽略`);
  const mutate = () => {
    warnOnce(`mutation-call:${path}`, `忽略了对 ${path} 的写入调用（本地模式无对应接口）`);
    return undefined;
  };
  const mutateAsync = async () => {
    warnOnce(`mutation-call:${path}`, `忽略了对 ${path} 的写入调用（本地模式无对应接口）`);
    return undefined;
  };
  return { mutate, mutateAsync, isLoading: false, isPending: false, error: null, reset: () => {} };
}

const HOOKS: Record<string, (path: string) => unknown> = {
  useQuery: safeQueryResult,
  useSuspenseQuery: safeQueryResult,
  useInfiniteQuery: safeInfiniteQueryResult,
  useQueries: () => [],
  useMutation: safeMutationResult,
  useSuspenseInfiniteQuery: safeInfiniteQueryResult,
};

function makeProxy(path: string, callable: boolean): any {
  const target = function tRpcStub() {
    // 直接调用（非 hook 场景，例如 api.client.xxx.query()）
    throw new Error(
      `[langfuse-vendor] 调用了未移植的 tRPC 接口 ${path}。` +
        `该调用应由面板的 IPC 取数替换；看到这个错误说明有组件仍在依赖服务端数据。`,
    );
  };

  Object.setPrototypeOf(target, null);

  return new Proxy(target, {
    get(_t, prop: string | symbol) {
      if (typeof prop === "symbol") return undefined;
      if (prop === "then") return undefined; // 避免被当作 thenable await
      if (prop === "toString") return () => `[tRPC stub ${path}]`;
      if (prop === "inspect" || prop === "constructor") return undefined;

      const childPath = path ? `${path}.${prop}` : prop;
      const hook = HOOKS[prop];
      if (hook) {
        return (...args: unknown[]) => hook(childPath);
      }
      // useUtils：返回一个所有方法都是 no-op 的工具对象（invalidate/refetch 等）
      if (prop === "useUtils") {
        return () => new Proxy({}, {
          get() {
            return () => {};
          },
        });
      }
      return makeProxy(childPath, true);
    },
    apply() {
      throw new Error(
        `[langfuse-vendor] 调用了未移植的 tRPC 接口 ${path}。该调用应由面板的 IPC 取数替换。`,
      );
    },
  });
}

export const api = makeProxy("api", false);

/** 少数地方会引用这两个 */
export const apiV2 = api;
export const trpc = api;

// ---- 上游这个模块同时导出的工具函数与类型 ----
//
// `utils/api.ts` 在上游既创建了 tRPC 客户端，也顺手导出了几个配套工具。
// 这些名字被若干可达文件引用，因此桩必须同样导出，否则 rollup 在绑定阶段报错。
// 语义上它们都是"上报/判断"类辅助：本地模式下没有上报后端，返回安全默认值。

/** 非 tRPC 错误的统一上报入口 —— 本地无上报后端，仅打印到控制台便于排查 */
export function reportNonTrpcError(error: unknown, _context?: unknown): void {
  console.error("[langfuse-vendor] reportNonTrpcError:", error);
}

/** 上游用它决定某个资源查询是否值得重试；本地数据源无瞬时故障，一律不重试 */
export function shouldRetryResourceQuery(): boolean {
  return false;
}

/** 去掉 Next 的 basePath；本地没有 basePath，原样返回 */
export function getPathnameWithoutBasePath(pathname: string): string {
  return pathname;
}

/** 按 post 选项发送请求 —— 本地无服务端，直接拒绝 */
export function sendAsPostOption(): Promise<never> {
  return Promise.reject(
    new Error("[langfuse-vendor] sendAsPostOption 无对应后端：该功能未移植到本地模式"),
  );
}

/** tRPC 类型推导用的占位类型（仅类型位置使用） */
export type RouterInputs = Record<string, any>;
export type RouterOutputs = Record<string, any>;

export default api;
