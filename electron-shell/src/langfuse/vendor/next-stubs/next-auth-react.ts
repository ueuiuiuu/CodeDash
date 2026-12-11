/**
 * `next-auth/react` 桩
 *
 * 上游组件用 `useSession()` 判断登录态与权限（决定是否显示某些操作入口）。
 * UDASH 是本地单用户应用，没有账号体系，所以恒返回"无会话"：
 * 于是所有依赖登录态的操作入口自然隐藏，只读分析视图不受影响。
 *
 * 注意必须返回**稳定的对象引用**，否则会引发无限重渲染
 * （上游有把 session 放进依赖数组的地方）。
 */

const EMPTY_SESSION = null;

const RESULT = {
  data: EMPTY_SESSION,
  status: "unauthenticated" as const,
  update: async () => EMPTY_SESSION,
};

export function useSession() {
  return RESULT;
}

/** 服务端预取用的包装，客户端下直接执行回调 */
export function getSession() {
  return Promise.resolve(EMPTY_SESSION);
}

export function signIn() {
  return Promise.resolve({ ok: false, error: "本地应用无登录功能" });
}

export function signOut() {
  return Promise.resolve({ ok: true });
}

export function SessionProvider({ children }: { children?: unknown }) {
  return children as any;
}

export default { useSession, getSession, signIn, signOut, SessionProvider };
