/**
 * `next/head` 桩
 *
 * 控制台是 UDASH 窗口里的一个面板，不拥有 <head>。把标题类内容渲染成无害的
 * 空片段即可 —— 上游用它在页面标题栏显示 trace 名称之类的信息，那部分
 * 信息由我们自己的顶栏承担。
 */

export default function Head(_props: { children?: unknown }) {
  return null;
}
