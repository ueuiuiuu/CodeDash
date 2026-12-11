// @ts-nocheck
/**
 * 上游这个文件是 tRPC 客户端（`createTRPCNext` + superjson + 认证 header + 重试），
 * 并顺手导出了几个配套工具与类型。UDASH 的取数已经全部换成 IPC + SQLite，
 * 所以这里**整体替换为桩**。
 *
 * 为什么改文件内容而不是只用 vite 别名：别名只能拦 `@/src/utils/api` 这种绝对
 * 说明符，而 vendor 内部有若干地方用相对路径 `./api` 引用它，别名拦不到，
 * 于是 tRPC 客户端（以及它背后的 superjson / 认证逻辑）仍会被打进包。
 * 直接替换文件内容可以让所有引用方式都拿到桩。
 *
 * 用 `export *` 而不是逐个转出：上游这个模块的导出面比我们预想的大
 * （api / apiV2 / trpc / RouterInputs / RouterOutputs / reportNonTrpcError /
 * sendAsPostOption / shouldRetryResourceQuery / getPathnameWithoutBasePath …），
 * 逐个列举会导致每漏一个就在 rollup 绑定阶段报错。全量转出 + 桩里给全，一次解决。
 *
 * 桩的语义见 next-stubs/trpc-api.ts：任何属性链都能取到东西，真正调用时抛错
 * 并指出组件位置 —— 不静默返回假数据，避免"数据没显示"变成难查的谜题。
 */

export * from "@udash/trpc-stub";
export { default } from "@udash/trpc-stub";
