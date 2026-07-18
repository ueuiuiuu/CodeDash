/**
 * Host Bridge — agent-core 反向调用主进程的通道
 *
 * 通过 JSON-RPC 双向通信，agent-core 可以向主进程发送请求。
 * 由 JsonRpcServer 在启动时初始化。
 */

let _sender: ((method: string, params?: unknown) => Promise<unknown>) | null = null;

/** 由 JsonRpcServer.start() 调用 */
export function initHostBridge(sender: (method: string, params?: unknown) => Promise<unknown>): void {
  _sender = sender;
}

/** agent-core 向主进程发送请求 */
export async function hostRequest(method: string, params?: unknown): Promise<unknown> {
  if (!_sender) throw new Error("Host bridge not initialized");
  return _sender(method, params);
}
