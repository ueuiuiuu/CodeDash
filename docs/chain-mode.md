# CodeDash Chain 模式实现

> 分析日期：2026-06-13 | 版本：v0.1.0

---

## 一、概述

Chain 模式是 Plan 模式的上一层编排——它将多个任务组成队列，自动执行 Plan → Agent → Plan → Agent 两阶段循环，直到队列清空。本质上是 **Plan 模式的批量化 + 自动化**。

Chain 与 Plan 的关系：

```
Agent 模式：      用户消息 → 直接执行
Plan 模式：       用户消息 → Plan 阶段（只读探索）→ 用户同意 → Agent 阶段（执行）
Chain 模式：      队列[任务1, 任务2, 任务3]
                    │
                    ├─ 任务1: Plan → Agent
                    ├─ 任务2: Plan → Agent
                    └─ 任务3: Plan → Agent
```

---

## 二、核心组件

| 文件 | 职责 |
|------|------|
| `agent-core/src/plan/chain-manager.ts` | Chain 队列的 CRUD、推进、持久化 |
| `agent-core/src/index.ts` | `plan/execute` 和 `automation/start` 中的 Chain 推进逻辑 |
| `electron-shell/src/components/ChainPanel.tsx` | Chain 任务编辑面板、"开始链式执行"按钮 |
| `electron-shell/src/components/ChatPanel.tsx` | `handleStartChain()` 和 `executeChainTask()` 手动触发路径 |
| `electron-shell/src/store/agent.ts` | RPC 封装（`chainAdd` / `chainStatus` 等）和事件监听 |
| `electron-shell/src/components/CleanLeftPanel.tsx` | 侧栏会话列表中的 Chain 蓝点指示 |

---

## 三、Chain 队列数据结构

### 3.1 任务定义

```typescript
type ChainTask = {
  id: string;
  name: string;           // 短标题
  description: string;    // 发给 LLM 的任务描述
  supplement?: string;    // 补充信息（Plan 阶段前注入）
  status: "pending" | "in_progress" | "completed" | "failed";
};
```

### 3.2 队列状态

```typescript
type ChainState = {
  tasks: ChainTask[];
  currentIndex: number;   // -1 表示未开始
};
```

持久化在 `{sessionDir}/{sessionId}.chain.json`。

---

## 四、chain-manager.ts 核心操作

| 函数 | 作用 |
|------|------|
| `loadChain(sessionId)` | 从 `.chain.json` 读取，含字段校验 |
| `saveChain(sessionId, state)` | 持久化写入 |
| `addTasks(sessionId, tasks)` | 批量添加任务（全部 pending），自动设 `currentIndex = 0` |
| `deleteTask(sessionId, taskId)` | 按 ID 删除，自动修正 `currentIndex` 防越界 |
| `clearChain(sessionId)` | 重置为 `{tasks:[], currentIndex:-1}` |

### advance — 核心推进函数

```
advance(sessionId):
  1. 标记 currentIndex 对应的任务为 "completed"
  2. 从 currentIndex+1 开始找下一个 "pending" 或 "in_progress" 任务
  3. 找到 → 设为 "in_progress"，返回该任务
  4. 找不到 → 返回 null（队列已完成）
```

### 辅助查询

- `currentTask(sessionId)` — 返回 `currentIndex` 指向的任务
- `hasPending(sessionId)` — 是否存在未完成任务
- `chainSummary(sessionId)` — 生成 `[✓]` / `[▶]` / `[✗]` / `[ ]` 格式的人类可读摘要

---

## 五、两条执行路径

### 5.1 路径 A：前端手动触发（ChatPanel）

用户切换到 Chain 模式 → 在 ChainPanel 中编辑任务列表 → 点击"开始链式执行"：

```
handleStartChain(tasks):
  1. setExecutingChain(true)
  2. 清空 chat 消息栈
  3. 读取 localStorage 中 Yolo 模式标记
  4. agent.chainAdd(sessionId, tasks)  → 写入 .chain.json
  5. 取第一个任务 → 构造 Plan 模式消息:
     "[补充信息]\n请为以下任务制定执行计划:\n\n任务名: {name}\n{描述}\n注意: 这是链式队列中的第 1/N 个任务。"
  6. 显示用户消息: "[Chain] {name}: {description}"
  7. agent.chat(planMsg, ..., "plan")  → Plan 模式生成计划
        │
        ├── 非 Yolo 模式: 停止，等待用户交互
        │
        └── Yolo 模式:
              executeChainTask(0, tasks)  → Agent 模式执行
              然后 for i=1..N-1:
                → 补充信息注入 planMsg
                → agent.chat(planMsg, ..., "plan")
                → executeChainTask(i, tasks)
              全部完成 → setChainState 全标记 completed → setExecutingChain(false)
```

### 5.2 路径 B：后端自动化调度（automation/start）

由自动化调度器驱动，是完整的 Chain 执行循环：

```
while (curTask) {
  Plan 阶段: agent.chat(planMsg, ..., "plan")
  Agent 阶段: agent.chat(execMsg, ..., "agent")
  advance(sessionId)  → 取下一个任务
  if (hasPending) → 继续
  else → break
}
clearChain(sessionId)  // 全部完成后清理
send({ type: "chain_done", allCompleted: true })
```

### 5.3 路径 C：plan/execute 中的单步推进

用户点击"▶ 执行计划"后，从 Plan → Agent 的闭环末尾检测 Chain 队列，自动推进到下一个任务并执行一轮 Plan → Agent。但只推进一个后续任务，不会像 automation/start 那样全量循环。

---

## 六、Plan → Agent 两阶段消息构造

### Plan 阶段消息

```
[补充信息]
上一个任务已完成，chain 队列自动推进。

当前任务: {name}
{description}

请先探索项目结构，然后生成执行计划。
```

采用与常规 Plan 模式相同的只读工具集（`PLAN_READONLY_TOOLS`），LLM 探索代码库后输出 `# Plan: ...` 格式。

### Agent 执行阶段消息

与常规 Plan 模式一致，使用 `buildPlanExecutionPrompt(planPath)` 生成的 6 条执行规则：

1. 使用 ReadFile 读取计划文件
2. 找到所有 `- [ ]` 未完成步骤
3. 优先执行 deps 满足的步骤
4. 每步完成后用 EditFile 更新 `- [x]`
5. 一次执行一个步骤
6. 失败标记 `- [!]` 并继续

---

## 七、RPC 方法

| 方法 | 方向 | 参数 | 返回 |
|------|------|------|------|
| `chain/add` | 前端→后端 | `{sessionId, tasks[]}` | `{chain: ChainState}` |
| `chain/status` | 前端→后端 | `{sessionId}` | `{chain: ChainState}` |
| `chain/delete` | 前端→后端 | `{sessionId, taskId}` | `{chain: ChainState}` |
| `chain/clear` | 前端→后端 | `{sessionId}` | `{cleared: true}` |

---

## 八、流事件

| 事件 | 触发时机 | 前端响应 |
|------|---------|---------|
| `chain_next` | 推进到下一个任务 | 更新 `chainState.tasks[].status` → `in_progress` |
| `chain_continue` | 队列还有更多任务 | 保持 `executingChain = true` |
| `chain_done` | 全部任务完成 | `setExecutingChain(false)`，所有 in_progress → completed |

---

## 九、与常规 Plan 模式的关键差异

| 维度 | 常规 Plan | Chain |
|------|----------|-------|
| Plan 消息来源 | 用户手动输入 | 程序自动构造，含任务名和队列位置 |
| Agent 触发方式 | 用户点击"执行计划"按钮 | 程序自动调用 `executeChainTask()` |
| 循环机制 | 单次 Plan → Agent → 结束 | Plan → Agent → Plan → Agent 循环 |
| Yolo 全自动 | 不适用 | Yolo 下无人值守执行全部任务 |
| 前端 UI | 底部输入框 | ChainPanel 任务编辑器 + "开始链式执行"按钮 |
| 会话指示 | 无 | 侧栏蓝色圆点（有 pending 任务时） |
| 持久化 | `{sessionId}.plan.md` | `{sessionId}.chain.json` |
| 模式标记 | `agentMode = "plan"` | `agentMode = "chain"` |

---

## 十、补充：设计权衡与可选改进

### 10.1 Chain 模式的设计边界

- **不持久化执行进度到 chain.json**：chain.json 只记录任务级别状态（pending/in_progress/completed/failed），每个任务内部的步骤进度仍由 `plan.md` 管理
- **无失败重试**：任务失败后不会自动重试，队列直接推进到下一个
- **Plan 阶段不共享上下文**：每个任务的 Plan 阶段独立探索代码库，不继承上一个任务的探索结果

### 10.2 可选改进方向

1. **任务间上下文传递**：上一个任务的 Plan 探索结论（关键文件、模块关系）以摘要形式注入下一个任务的 Plan 阶段 Prompt，减少重复探索
2. **失败分支策略**：支持失败后重试 N 次、失败后跳过、失败后暂停等待人工干预三种策略
3. **执行进度可视化**：在 ChainPanel 中实时展示每个任务的 Plan 步骤执行进度，而非仅在任务级别展示状态
4. **前置条件检查**：支持任务间的数据依赖（如任务 B 依赖任务 A 的输出），在 advance 前检查前置条件是否满足