/**
 * `@/src/env.mjs` 桩：客户端环境变量
 *
 * 上游用 `@t3-oss/env-nextjs` 做环境变量校验，里面既有 NEXT_PUBLIC_*（打进前端）
 * 也有服务端密钥。UDASH 的控制台不需要任何 Langfuse 环境变量：项目是本地单例，
 * 没有云端区域、没有注册开关、没有公开 API 基址。
 *
 * 实现要点：任何键都返回 undefined，而不是"宽松代理"。
 * 因为调用点普遍是 `env.NEXT_PUBLIC_X === "EU"` 或 `if (env.NEXT_PUBLIC_Y)`，
 * 返回一个真值代理会让这些判断意外成立，从而走进未移植的云端分支。
 * 返回 undefined 则让所有默认值生效、所有云端特性关闭。
 */

/**
 * 任意键都返回 undefined 的对象。
 * 同时满足 `env.X`（属性访问）与 `env["X"]`，并且展开、in 判断都不会抛错。
 */
const undefinedEnv: Record<string, undefined> = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop === "symbol") return undefined;
      return undefined;
    },
    has() {
      return false;
    },
    ownKeys() {
      return [];
    },
    getOwnPropertyDescriptor() {
      return { configurable: true, enumerable: true, value: undefined };
    },
  },
) as Record<string, undefined>;

export const env = undefinedEnv;

export default env;
