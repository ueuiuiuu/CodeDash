/**
 * `@/src/features/trace-graph-view` 的收窄实现
 *
 * 上游这个功能是「把 trace 画成 Agent 拓扑图」，依赖 elkjs 做图布局、另有独立的
 * worker 与一整条服务端取数链路（agentGraphData）。按计划它属于可选功能，
 * 而它被引用到的地方只有：视图偏好里的模式枚举（GRAPH_VIEW_MODES）、
 * 可用性判断（graphAvailability）、以及一个入口组件。
 *
 * 所以这里只保留**常量与类型**，并把入口组件换成一个说明性的占位。
 * 这样既不用引入 elkjs，也不会因为少一个模块而让整个追踪视图无法渲染。
 */

export const GRAPH_VIEW_MODES = ["aggregated", "expanded"] as const;
export type GraphViewMode = (typeof GRAPH_VIEW_MODES)[number];

export type GraphNodeData = {
  id: string;
  name?: string;
  type?: string;
  [key: string]: unknown;
};

export type GraphCanvasData = {
  nodes: GraphNodeData[];
  edges: { from: string; to: string }[];
};

export type AgentGraphDataResponse = {
  nodes: GraphNodeData[];
  edges: { from: string; to: string }[];
  [key: string]: unknown;
};

export const LANGGRAPH_START_NODE_NAME = "__start__";
export const LANGGRAPH_END_NODE_NAME = "__end__";

/** 图视图入口占位：保持导出名一致，渲染时给出明确说明而不是空白 */
export function TraceGraphView() {
  return (
    <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
      拓扑图视图未移植（上游依赖 elkjs 做图布局与独立的图谱取数接口）。执行树与时间轴不受影响。
    </div>
  );
}
