/**
 * 虚拟文档（中间区域窗口）路由
 *
 * 中间区域复用 EditorPanel 已有的多标签机制。题库相关的视图不是真实文件，
 * 因此用 `learn://` 前缀的伪路径作为标签 key：
 *
 *   learn://bank/<folderId>        题库文件夹视图（folderId 为 0 表示题库根）
 *   learn://question/<id>          单题视图
 *   learn://collection/<level>     收藏视图（0/1/2/3）
 *   learn://artifact/<id>          提取产物视图
 *   learn://stats                  学习统计 / 热力图
 *   learn://record                 便携记录（QuickRecorder 移植）
 *
 * 注意：带该前缀的 key 不是磁盘路径，所有读写文件的地方都必须跳过。
 */

import { editorStore } from "./editor";

export const LEARN_SCHEME = "learn://";

export type LearnDocRoute =
  | { kind: "bank"; folderId: number }
  | { kind: "question"; questionId: number }
  | { kind: "collection"; level: number }
  | { kind: "artifact"; artifactId: number }
  | { kind: "stats" }
  | { kind: "record" };

export function isLearnDoc(key: string | null | undefined): boolean {
  return typeof key === "string" && key.startsWith(LEARN_SCHEME);
}

export function learnDocKey(route: LearnDocRoute): string {
  switch (route.kind) {
    case "bank":
      return `${LEARN_SCHEME}bank/${route.folderId}`;
    case "question":
      return `${LEARN_SCHEME}question/${route.questionId}`;
    case "collection":
      return `${LEARN_SCHEME}collection/${route.level}`;
    case "artifact":
      return `${LEARN_SCHEME}artifact/${route.artifactId}`;
    case "stats":
      return `${LEARN_SCHEME}stats`;
    case "record":
      return `${LEARN_SCHEME}record`;
  }
}

export function parseLearnDoc(key: string): LearnDocRoute | null {
  if (!isLearnDoc(key)) return null;
  const rest = key.slice(LEARN_SCHEME.length);
  const [head, tail] = rest.split("/");
  switch (head) {
    case "bank": {
      const folderId = Number(tail);
      return Number.isFinite(folderId) ? { kind: "bank", folderId } : null;
    }
    case "question": {
      const questionId = Number(tail);
      return Number.isFinite(questionId) ? { kind: "question", questionId } : null;
    }
    case "collection": {
      const level = Number(tail);
      return Number.isFinite(level) ? { kind: "collection", level } : null;
    }
    case "artifact": {
      const artifactId = Number(tail);
      return Number.isFinite(artifactId) ? { kind: "artifact", artifactId } : null;
    }
    case "stats":
      return { kind: "stats" };
    case "record":
      return { kind: "record" };
    default:
      return null;
  }
}

export const COLLECTION_TITLES: Record<number, string> = {
  0: "未收藏",
  1: "一级收藏",
  2: "二级收藏",
  3: "置顶收藏",
};

/** 标签的默认标题（真实标题可由调用方覆盖） */
export function defaultLearnDocTitle(route: LearnDocRoute): string {
  switch (route.kind) {
    case "bank":
      return route.folderId === 0 ? "题库" : "题库文件夹";
    case "question":
      return "题目";
    case "collection":
      return COLLECTION_TITLES[route.level] ?? "收藏";
    case "artifact":
      return "提取产物";
    case "stats":
      return "学习统计";
    case "record":
      return "便携记录";
  }
}

/**
 * 在中间区域打开一个 learn 虚拟文档。
 * 返回标签 key，便于调用方后续更新标题。
 */
export function openLearnDoc(route: LearnDocRoute, title?: string): string {
  const key = learnDocKey(route);
  editorStore.openVirtualDoc(key, title ?? defaultLearnDocTitle(route));
  return key;
}

/**
 * 用新的 learn 文档替换当前标签（保持标签位置不变）。
 *
 * 用于题目视图的「上一题 / 下一题」：同一个窗口里换题，
 * 不新增标签、也不改变标签顺序。
 */
export function replaceLearnDoc(oldKey: string, route: LearnDocRoute, title?: string): string {
  const key = learnDocKey(route);
  editorStore.replaceVirtualDoc(oldKey, key, title ?? defaultLearnDocTitle(route));
  return key;
}
