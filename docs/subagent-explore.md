# CodeDash SubAgent 探索模式

> 分析日期：2026-07-15 | 版本：v0.1.0

---

## 一、概述

SubAgent（`subagent_explore`）是一个**只读探索工具**，允许父 Agent 派生子 Agent 执行独立的代码库探索任务。子 Agent 拥有独立的 LLM 循环和只读工具集，探索完成后仅将**结论文本**返回给父 Agent，探索过程的中间上下文（trace）不暴露给父 Agent。

### 设计目标


| 目标    | 实现方式                                                              |
| ----- | ----------------------------------------------------------------- |
| 只读探索  | 仅暴露 ReadFile / Grep / Glob / WebFetch / code_search / expand_turn |
| 不可递归  | `subagent_explore` 不在子 Agent 的工具列表中                               |
| 并行支持  | `Promise.all()` 并发执行，每个子 Agent 独立 messages 数组                     |
| 上下文隔离 | trace 仅发送给前端（ExploreModal），父 Agent 只看到结论                          |
| 不可写文件 | 无 EditFile / WriteFile / CreateFile / Bash / ComputerUse 工具       |


### 用户可见行为

- 父 Agent 调用 `subagent_explore` 时，聊天面板显示 **Explore: {提示词预览}** 卡片（蓝色标签），而非普通工具调用
- 卡片运行时显示旋转图标，完成后显示 ✓
- 点击卡片弹出居中弹窗，展示子 Agent 的完整探索过程（思考步骤 + 工具调用 + 工具结果 + 最终结论）

---

## 二、核心组件


| 分层       | 文件                                                  | 职责                                                        |
| -------- | --------------------------------------------------- | --------------------------------------------------------- |
| 工具定义     | `agent-core/src/tools/builtins/subagent-explore.ts` | 工具接口（name / description / parameters），execute 为占位         |
| 流事件      | `agent-core/src/types.ts:191-193`                   | `subagent_start` / `subagent_delta` / `subagent_end` 事件类型 |
| 执行引擎     | `agent-core/src/orchestrator/main-agent.ts`         | `#runSubAgent()` — 子 Agent 的完整 LLM 循环                     |
| 拦截调度     | `agent-core/src/orchestrator/main-agent.ts`         | `runTurn()` 中过滤 `subagent_explore` 调用，跳过 ToolExecutor     |
| 工具注册     | `agent-core/src/index.ts`                           | 注册到全局 tool registry，LLM 可看到                               |
| 前端 State | `electron-shell/src/store/agent.ts`                 | `SubAgentTraceEntry` 类型、事件处理、trace 累积                     |
| 前端卡片     | `electron-shell/src/components/ExploreCard.tsx`     | 替代 ToolCallLine 的探索卡片                                     |
| 前端弹窗     | `electron-shell/src/components/ExploreModal.tsx`    | trace + 结论居中弹窗                                            |
| 聊天面板     | `electron-shell/src/components/ChatPanel.tsx`       | 按工具名路由到 ExploreCard 或 ToolCallLine                        |


---

## 三、架构与数据流

### 3.1 完整调用链路

```
父 Agent LLM
  │  tool_call: { name: "subagent_explore", arguments: { prompt: "..." } }
  ▼
MainAgent.runTurn()
  │  过滤 toolCalls：
  │    subAgentCalls = calls.filter(name === "subagent_explore")
  │    normalCalls   = calls.filter(name !== "subagent_explore")
  │
  ├─ subAgentCalls → Promise.all(call => #runSubAgent(call, send))
  │   │
  │   ├─ send({ type: "subagent_start", callId, prompt })
  │   │
  │   ├─ while (maxLoops--):
  │   │   │  LLM chatStream(messages, readOnlyTools)
  │   │   │  收集 thinking → trace
  │   │   │  执行 tool_calls → trace
  │   │   │  send({ type: "subagent_delta", callId, trace })
  │   │   └─ 无 tool_calls → break
  │   │
  │   ├─ send({ type: "subagent_end", callId, conclusion })
  │   └─ return { success: true, output: conclusion, trace }
  │
  └─ normalCalls → executor.execute()  // 常规工具执行
```

### 3.2 Stream 事件时序

```
tool_call ──→ subagent_start ──→ subagent_delta × N ──→ subagent_end ──→ tool_result
 (pending)     (trace=[])        (trace 累积)           (结论记录)        (status→completed)
```

### 3.3 前端数据流

```
store/agent.ts: ensureGlobalListener()
  │  subagent_start → 查找 tool block，初始化 trace=[], subAgentPrompt
  │  subagent_delta → 追加 trace entry
  │  subagent_end   → 写入 result.output (结论)
  │  tool_result    → 标记 status="completed"
  ▼
ChatPanel.tsx
  │  b.type === "tool" && b.call.name === "subagent_explore"
  │    → <ExploreCard tc={b.call} />
  │    否则 → <ToolCallLine tc={b.call} />
  ▼
ExploreCard.tsx
  │  显示 "Explore: {prompt preview}" + 状态图标 + trace 步数
  │  点击 → setModalOpen(true)
  ▼
ExploreModal.tsx
  │  顶部：标题 + 关闭按钮
  │  中部：trace 列表（thinking / tool_call / tool_result 条目）
  │  底部：结论区域
```

---

## 四、实现细节

### 4.1 只读工具集

```typescript
// agent-core/src/orchestrator/main-agent.ts
const SUBAGENT_READONLY_TOOLS = new Set([
  "ReadFile", "Grep", "Glob", "WebFetch",
  "code_search", "expand_turn",
  "browser_navigate", "browser_snapshot",
]);
```

子 Agent 通过 `this.#registry.getAll().filter(t => SUBAGENT_READONLY_TOOLS.has(t.name))` 获取工具列表，并**显式排除** `subagent_explore` 自身防止递归。

### 4.2 子 Agent System Prompt

```
You are a read-only code exploration sub-agent. Your job is to thoroughly
investigate a codebase and return a STRUCTURED, SELF-CONTAINED conclusion
to the parent agent.

CRITICAL RULES:
- Your conclusion MUST be complete and self-contained. The parent agent
  CANNOT see your tool calls or trace. Never say "see trace above".
- If the task is too large, clearly state what was covered and what was NOT.
- Prioritize: cover the most important items first.

CONCLUSION FORMAT (required):
## Summary          — 2-3 sentence overview
## Files Found      — paths with descriptions
## Architecture     — patterns, data flows, module relationships
## Key Code Snippets — excerpts with file paths and line numbers
## Uncovered Areas  — any missed items with brief reason

EXPLORATION STRATEGY:
- Start broad: use Grep/Glob to map the landscape
- Then drill deep: use ReadFile on the most promising files
- After collecting enough data (typically 5-10 rounds), produce the conclusion
```

### 4.3 结论强制执行机制

为防止子 Agent 持续调用工具而不产出结论，loop 中内置了三层保护，
参数均可通过 Setting 调整：

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `subAgentMaxLoops` | 30 | 最大探索轮数 |
| `subAgentWarnAtPercent` | 80 | 达到此百分比时注入提醒 |
| `subAgentForceAtOffset` | 1 | 距上限 N 轮时不给工具 |

计算公式：

```
WARN_AT  = floor(maxLoops × warnAtPercent / 100)
FORCE_AT = maxLoops - forceAtOffset
```

以默认值（30 / 80% / 1）为例：

| 阶段 | loop 轮次 | 行为 |
|------|----------|------|
| 正常探索 | 0 ~ 23 | 标准 tool loop |
| 提前提醒 | 24 (WARN_AT) | 注入 `[SYSTEM]` 提示剩余轮数 |
| 强制产出 | 29 (FORCE_AT) | **不给工具**，强制 LLM 产出纯文本结论 |

末轮即使 LLM 返回 tool_calls，也不执行工具，直接取响应文本作为结论。

### 4.4 并行安全

每个 `#runSubAgent()` 调用创建独立的 `messages: Message[]` 数组，复用同一个 `LlmClient` 实例。`LlmClient.chatStream()` 每次请求创建独立的 `fetch()` 调用和 `AbortController`，天然支持并发。

### 4.5 循环限制与兜底

三个可配置参数（均在 **Settings → Agent** 中调整）：

| 配置 | 默认 | 范围 | 说明 |
|------|------|------|------|
| SubAgent Max Rounds | 30 | 5-500 | 最大探索轮数 |
| Warn At (%) | 80 | 10-95 | 达到此百分比时注入总结提示 |
| Force Offset | 1 | 1-10 | 距上限 N 轮时不给工具 |

达到上限后兜底输出提示拆分任务（理论上 FORCE_AT 机制已覆盖此路径）。

### 4.6 Plan 模式互斥

`subagent_explore` **不在** `PLAN_READONLY_TOOLS` 集合中，因此 Plan 模式下 LLM 看不到该工具，不会在 Plan 阶段调起子 Agent。

### 4.7 Trace 上下文隔离

```typescript
// 父 Agent 的 tool message 仅包含结论文本
const toolMsg: Message = {
  role: "tool",
  content: buildToolContent(result),  // 仅 output + image
  tool_call_id: calls[i].id,
};
```

- `buildToolContent()` 只提取 `result.output`（结论）和 `result.image`（截图），**不包含** `result.trace`
- 父 Agent LLM 收到的上下文中没有子 Agent 的探索过程
- 前端通过 `subagent_delta` 事件独立接收 trace，在 ExploreModal 中展示

---

## 五、Trace 数据结构

```typescript
// agent-core/src/types.ts
export type SubAgentTrace = {
  type: "thinking" | "tool_call" | "tool_result";
  content?: string;        // thinking 文本 或 tool 结果摘要
  toolName?: string;       // 工具名称 (tool_call / tool_result)
  toolArgs?: string;       // 工具参数摘要 (tool_call)
  toolStatus?: "completed" | "error";  // 工具执行结果 (tool_result)
};
```

前端对应类型 `SubAgentTraceEntry` 定义在 `electron-shell/src/store/agent.ts`，字段一致。

---

## 六、使用示例

### 父 Agent 的典型调用

当用户在 Agent 模式下提出探索类问题时，父 Agent LLM 可能调用：

```json
{
  "name": "subagent_explore",
  "arguments": {
    "prompt": "在 /project 中搜索所有认证相关代码：middleware、JWT、login handler、token 存储。返回文件路径、认证流程、关键代码片段。"
  }
}
```

### 并行探索

父 Agent 可以同时发起多个子 Agent：

```
subagent_explore({ prompt: "搜索后端 API 路由结构" })
subagent_explore({ prompt: "搜索前端组件目录结构" })
// 两者通过 Promise.all() 并行执行
```

### 大型任务拆分

单个 `subagent_explore` 最多 15 轮 tool loop。如果探索任务过于庞大（如同时探索 7 个子模块），应**拆分为多次调用**，每个聚焦 1-2 个主题：

```
// ❌ 不推荐：一个子Agent 探索太多主题
subagent_explore({ prompt: "1.项目结构 2.Skill A 3.Skill B ... 7.Minecraft" })

// ✅ 推荐：按主题拆分，并行或串行调用
subagent_explore({ prompt: "分析项目整体结构和技术栈" })
subagent_explore({ prompt: "搜索所有 Skill 定义及其触发条件" })
subagent_explore({ prompt: "搜索 Minecraft 相关代码（文件路径、核心逻辑）" })
```

---

## 七、配置影响

| 配置项 | 影响 |
|--------|------|
| `llm.baseUrl / apiKey / model` | 子 Agent 复用父 Agent 的 LLM 配置 |
| `tools.maxToolLoops` | 不影响子 Agent |
| `tools.subAgentMaxLoops` | 子 Agent 单次探索最大轮数（默认 30） |
| `tools.subAgentWarnAtPercent` | 提醒注入的百分比阈值（默认 80） |
| `tools.subAgentForceAtOffset` | 强制产出距上限的偏移量（默认 1） |
| `tools.permissionMode` | 不影响子 Agent（子 Agent 工具均 `requiresApproval: false`） |
| `codeSearch.enabled` | 影响子 Agent 是否可用 `code_search` 工具 |


