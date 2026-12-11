# CodeDash Plan 模式实现

> 分析日期：2026-06-12 | 版本：v0.1.0

---

## 一、概述

Plan 模式是一种 **两阶段工作流**：先在只读环境下生成计划，共识后再切换到 Agent 模式执行。计划的唯一真相源是磁盘上的 `.plan.md` 文件，而非内存状态。

三种模式通过底部下拉菜单切换：

| 模式 | 工具权限 | 产出 | 典型场景 |
|------|---------|------|---------|
| **Agent** | 全权限（读写执行） | 代码变更 | 直接编码 |
| **Plan** | 只读工具 | `.plan.md` 计划文件 | 复杂需求先规划 |
| **Chain** | Plan → Agent 自动循环 | 多任务链式推进 | 批量任务自动化 |

---

## 二、核心组件

| 分层 | 文件 | 职责 |
|------|------|------|
| 类型定义 | `agent-core/src/plan/types.ts` | `PlanFile`、`PlanStep`、`TodoItem`、`PlanStreamEvent` |
| 文件解析 | `agent-core/src/plan/plan-file.ts` | 解析/写入 `.plan.md`，DAG 依赖调度 |
| System Prompt | `agent-core/src/plan/plan-prompt.ts` | Plan 模式和 Plan 执行两套专用 System Prompt |
| Todo 管理 | `agent-core/src/plan/todo-manager.ts` | 管理 `todos.json`，双向同步 `plan.md` |
| Chain 管理 | `agent-core/src/plan/chain-manager.ts` | 多任务链式队列，自动推进 |
| Orchestrator | `agent-core/src/orchestrator/main-agent.ts` | `runTurn()` 中的 mode 分支、Plan 生成检测、Plan 执行 |
| RPC 入口 | `agent-core/src/index.ts` | `agent/chat`(带 mode)、`plan/status`、`plan/execute` |
| 前端 Plan 卡片 | `electron-shell/src/components/PlanMessageCard.tsx` | 结构化计划展示（步骤、风险、进度条、"执行计划"按钮） |
| 前端 Todo 面板 | `electron-shell/src/components/PlanTodos.tsx` | Cursor 风格 Todo 列表（进度条、复选框、状态高亮） |
| 前端 Chat 面板 | `electron-shell/src/components/ChatPanel.tsx` | 模式切换 UI、Plan Bar 渲染、"执行计划"按钮 |

---

## 三、完整流程

### 3.1 Plan 创建阶段

```
用户选择 "Plan" 模式 → 输入需求 → agent/chat(mode="plan")
        │
        ▼
MainAgent.runTurn(mode="plan"):
  1. System Prompt 替换为 buildPlanSystemPrompt
     工具集限制为只读工具:
     [ReadFile, Grep, Glob, WebFetch, todo_write, code_search]
  2. LLM 只读探索代码库（最多 3 轮）
  3. LLM 输出 "# Plan: ..." 格式的 Markdown 计划文本
  4. 若无计划内容且未调用 todo_write → 注入提醒，重试
  5. turn 完成后:
     isPlanContent() 检测 → parsePlanFile() 解析 → savePlanFile() 写盘
  6. 发送 { type: "plan_generated", plan, rawContent } 到前端
        │
        ▼
前端 ChatPanel:
  1. onPlanGenerated 监听 → setPlanData({title, status})
  2. 在用户消息下方渲染 "Plan Bar"（标题 + 状态点 + "▶ 执行计划"按钮）
  3. 从 plan.steps 初始化 todos 数组 → 渲染 PlanTodos 组件
```

### 3.2 Plan 执行阶段

```
用户点击 "▶ 执行计划":
  1. 构造执行消息，包含:
     - 计划文件路径
     - 6 条执行规则（按步骤顺序、更新 plan.md 状态、处理依赖等）
  2. 调用 agent.chat(execMsg, ..., "agent") → 切换回 Agent 模式
        │
        ▼
MainAgent.runTurn(mode="agent"):
  1. System Prompt 切换为 Plan 执行专用 Prompt
  2. LLM 读取 plan.md → 按 deps 顺序执行步骤
  3. 每完成一步 → 用 EditFile 更新 plan.md 中对应步骤状态
  4. todo_write 调用 → 同步更新前端 Todo 面板
  5. turn 完成后 → 重新读 plan.md → 发送 plan_step_update
```

---

## 四、Plan 文件格式

`.plan.md` 是计划的核心数据结构，同时面向 LLM 生成和人类阅读：

```markdown
# Plan: 重构用户认证模块

## Overview
将分散的认证逻辑统一到 AuthService，支持 JWT + OAuth2。

## Steps

### Step 1: 创建 AuthService 基类
- Action: 新建 `src/auth/auth-service.ts`
- deps: []
- risk: low
- status: done

### Step 2: 实现 JWT 策略
- Action: 新建 `src/auth/jwt-strategy.ts`
- deps: [Step 1]
- risk: medium
- status: in_progress

### Step 3: 迁移现有登录逻辑
- Action: 修改 `src/routes/login.ts`，替换为 AuthService 调用
- deps: [Step 2]
- risk: high
- status: pending
```

### 关键字段

| 字段 | 说明 |
|------|------|
| `deps: [...]` | 前置步骤列表，用 Step N 引用，形成 DAG 依赖图 |
| `risk: low\|medium\|high` | 风险等级，前端渲染不同颜色 |
| `status: pending\|in_progress\|done\|failed` | 步骤执行状态 |

---

## 五、状态机与模式转换

### 5.1 模式切换

用户切换模式时，前端清除以下状态：
- `planData`（当前 Plan 信息）
- `todos`（当前 Todo 列表）
- `planMsgIndexRef`（Plan 消息的引用索引）
- `executingPlanRef`（是否正在执行计划）

切换到 Chain 模式时，额外从磁盘加载 chain 队列状态。

### 5.2 Plan 整体状态

从 `plan.md` 中各步骤状态推导：

| 条件 | Plan 状态 |
|------|----------|
| 所有步骤 `pending` | `draft` |
| 至少一个 `done`，非全完成/失败 | `executing` |
| 全部步骤 `done` | `completed` |
| 任意步骤 `failed` | `failed` |

### 5.3 步骤 DAG 调度

`getNextPendingStep()` 和 `getReadySteps()` 按 deps 依赖图计算可执行步骤：

- 步骤的 `deps` 中所有前置步骤均为 `done` → 该步骤就绪
- 支持并行调度：多个无依赖关系的步骤可同时标记为 `in_progress`

---

## 六、前端 ↔ Agent-Core 通信

### 6.1 RPC 方法

| 方法 | 方向 | 用途 |
|------|------|------|
| `agent/chat` (mode: "plan") | 前端→后端 | 启动 Plan 模式对话 |
| `agent/chat` (mode: "agent", 含 plan 路径) | 前端→后端 | 执行已有计划 |
| `plan/status` | 前端→后端 | 查询当前 plan 文件状态 |
| `plan/execute` | 前端→后端 | 执行计划（自动 Plan→Agent 两阶段） |
| `todo/status` | 前端→后端 | 查询 Todo 列表 |
| `chain/add` / `chain/status` / `chain/delete` / `chain/clear` | 前后端双向 | Chain 队列管理 |

### 6.2 流事件（后端 → 前端）

| 事件类型 | 数据 | 触发时机 |
|---------|------|---------|
| `plan_generated` | `{ plan, rawContent }` | Plan 模式 turn 完成后检测到计划内容 |
| `plan_step_update` | `{ plan }` | 执行阶段步骤状态变更 |
| `plan_complete` | `{ plan }` | 全部步骤完成 |
| `todo_update` | `{ todos }` | `todo_write` 工具被 LLM 调用 |
| `chain_next` / `chain_done` / `chain_continue` | chain 状态 | Chain 队列推进 |

---

## 七、核心设计决策

### 7.1 磁盘作为真相源

`.plan.md` 是 plan 的唯一权威，内存数据仅用于中转。即使上下文窗口压缩导致 LLM 丢失进度，也能通过 `ReadFile` 重新读取 `.plan.md` 恢复当前状态。

### 7.2 工具权限分离

Plan 模式下 LLM 仅持有只读工具集：

```
PLAN_READONLY_TOOLS = [
  ReadFile, Grep, Glob, WebFetch,
  expand_turn, todo_write, code_search
]
```

禁止 `EditFile`、`Shell` 等写操作，确保规划阶段不对代码库做任何修改。

### 7.3 Plan ↔ Todo 双向同步

- **下行同步**：LLM 调用 `todo_write` → `updateTodos()` → 自动 `syncPlanSteps()` 写回 `plan.md`
- **上行同步**：Agent 模式 turn 完成后 → `syncPlanToTodos()` → 从 `plan.md` 拉最新状态更新到前端 Todo 面板

这保证 `plan.md` 与前端 Todo 面板始终保持一致。

### 7.4 Chain 自动化

`plan/execute` 完成后自动检测 chain 队列：
- 若队列中还有下一个任务 → 自动以该任务的描述启动新的 Plan 阶段
- Plan → Agent → Plan → Agent 循环，无需用户干预

### 7.5 文件方案相比内存数组的两大收益

**崩溃恢复零成本。** Agent 进程 OOM、被 kill、异常退出——不管在任何时刻挂掉，重启后 LLM 读一次 `plan.md`，所有已完成步骤（`- [x]`）一目了然，从未完成步骤继续执行。用内存数组则挂掉即全部丢失。

**上下文压缩不丢进度。** 压缩将早期对话摘要掉后，LLM 上下文窗口里只剩模糊记忆。但 `plan.md` 在磁盘上未被压缩——`ReadFile` 返回的是完整、精确的 `- [x]` / `- [ ]` 状态。上下文压缩只能压缩对话，压缩不了文件。无需在每次压缩后从摘要重建进度信息。

---

## 八、补充：设计权衡与可选改进

### 8.1 Plan 模式的边界

- **仅限代码级规划**：Plan 模式不涉及架构决策、技术选型等高层次讨论，输出的是可执行的代码级步骤
- **最多 3 轮探索**：LLM 在 Plan 模式下最多进行 3 轮只读工具调用，防止过度探索消耗 token
- **无人工审批节点**：Plan 生成后直接展示在前端，用户自行判断是否执行，无强制审批流程

### 8.2 当前局限

- **Plan 格式强依赖 Markdown 正则**：若 LLM 输出的格式偏离预期正则，解析可能失败或遗漏字段
- **步骤间无数据传递约定**：当前 deps 仅表示执行顺序依赖，不支持「步骤 A 的输出作为步骤 B 的输入」这种数据依赖
- **计划不可编辑**：用户无法在前端直接修改已生成的 Plan 步骤，只能接受或重新生成
- **无回滚机制**：执行到一半失败时，已完成的步骤变更不会被自动撤销

### 8.3 可选改进方向

1. **结构化 Plan 输出**：从 Markdown 正则解析升级为 `function call` 输出 JSON Schema，消除格式解析脆弱性
2. **Plan 版本与 diff**：支持对 `.plan.md` 做版本管理，用户修改计划后自动 diff 展示变更
3. **执行回滚**：执行前自动 `git stash`，失败后提供一键回滚；或每个步骤自动创建 git commit
4. **人工审批节点**：在 Plan 中支持 `approval: required` 标记，高风险步骤需用户确认后才继续
5. **步骤级 LLM 调用**：每个 Plan 步骤独立调用一次 LLM，步骤间共享上一步的上下文摘要，降低单次上下文压力