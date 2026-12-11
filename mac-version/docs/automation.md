# CodeDash 自动化调度系统实现

> 分析日期：2026-06-13 | 版本：v0.1.0

---

## 一、概述

自动化调度系统是 Chain 模式的定时触发版本——用户预设任务和调度策略，系统在指定时间自动创建会话、注入链任务、按 Plan → Agent 两阶段无人值守执行。

核心关系：

```
自动化调度 ──定时触发──→ Chain 队列 ──两阶段执行──→ Plan → Agent
(automation)             (chain)                  (plan mode)
```

调度器用 `setInterval` 轮询 + 自定义日期计算，不依赖 cron 库。

---

## 二、核心组件

| 文件 | 职责 |
|------|------|
| `agent-core/src/automation/types.ts` | 调度模式、任务、配置的类型定义 |
| `agent-core/src/automation/store.ts` | 持久化 CRUD、`calcNextRun` 调度计算、`setInterval` 调度器 |
| `agent-core/src/index.ts` | 6 个 RPC 方法 + `onTaskDue` 回调（核心执行流） |
| `agent-core/src/plan/chain-manager.ts` | Chain 队列管理（自动化复用其 API） |
| `electron-shell/src/components/AutoPanel.tsx` | 前端任务 CRUD、调度器启停 UI |
| `electron-shell/src/components/CleanRightPanel.tsx` | 右侧 SchedulerPanel 监控面板 |
| `electron-shell/src/components/CleanLeftPanel.tsx` | 响应自动化事件自动跳转会话来监控执行 |

---

## 三、类型体系

### 3.1 四种调度模式

无 cron 库，纯手工日期计算：

| 模式 | 字段 | 示例 |
|------|------|------|
| `once` | `datetime: ISO string` | 2026-06-15T09:00:00Z，执行一次后自动禁用 |
| `daily` | `times: string[]` | `["09:00", "14:00", "18:00"]`，每天多个时间点 |
| `weekly` | `days: [{dayOfWeek, time}]` | 每周一 09:00 + 每周三 14:00（0=周日） |
| `interval` | `minutes: number` | 每 30 分钟执行一次 |

### 3.2 自动化任务定义

```
AutomationTask:
  id, name                      // 任务标识
  schedule: {mode, ...}         // 调度策略
  chainTasks: [                 // 要执行的子任务队列
    {name, description, supplement?}
  ]
  enabled: boolean              // 启用状态
  projectPath: string           // 目标项目路径
  lastRun / nextRun: ISO|null   // 上次/下次执行时间
  lastStatus: string            // 最后执行状态
  sessionMode: "new"|"bind"     // 会话模式
  sessionId?: string            // bind 模式下的目标会话
  compressionMode: "async"|"sync"  // 会话压缩策略
```

### 3.3 调度器配置

```
SchedulerConfig:
  checkIntervalSec: number  // 轮询间隔，默认 30 秒
```

---

## 四、持久化结构

### automations.json

存储在 `{projectPath}/.udash/automations.json`：

```json
{
  "tasks": [
    {
      "id": "task-1",
      "name": "每日代码审查",
      "schedule": { "mode": "daily", "times": ["09:00", "18:00"] },
      "chainTasks": [
        { "name": "检查 TODO", "description": "扫描代码库中所有 TODO 注释并生成报告" },
        { "name": "运行测试", "description": "执行 npm test 并修复失败的测试" }
      ],
      "enabled": true,
      "projectPath": "/path/to/project",
      "lastRun": "2026-06-13T09:00:00.000Z",
      "nextRun": "2026-06-13T18:00:00.000Z",
      "sessionMode": "new",
      "compressionMode": "async"
    }
  ]
}
```

调度器是内存中的 `setInterval`，进程重启后需重新调用 `automation/start`。`lastRun` / `nextRun` 写入 JSON 文件，重启可恢复时间基准。

---

## 五、调度器引擎（store.ts）

### 5.1 启动

```
automation/start(projectPath, checkIntervalSec):
  1. stopScheduler()  // 若已有则先停，保证单例
  2. 读取 automations.json
  3. schedulerInterval = setInterval(async () => { ... }, checkIntervalMs)
```

### 5.2 每轮检查

```
setInterval 回调:
  1. 读取 automations.json
  2. 遍历所有 enabled=true 的任务
  3. 若 now >= nextRun → 该任务到期
  4. 更新 lastRun = now
  5. 重新计算 nextRun = calcNextRun(schedule)
  6. 若 mode === "once" → enabled = false, nextRun = null
  7. 写回 automations.json
  8. 调用 onTaskDue(task)
  9. schedulerBusy = true  // 防重入，期间跳过后续检查
```

### 5.3 calcNextRun 算法

| 模式 | 逻辑 |
|------|------|
| `once` | 比较 `schedule.datetime` 与 now，将来返回 ISO，过去返回 null |
| `daily` | 取 `times[]` 中今天剩下的最近未来时间；全过了则取明天的第一个 |
| `weekly` | 取 `days[]` 中本周剩余；无则取下周第一个 |
| `interval` | `now + minutes * 60000`，minutes 防御性默认 30 |

### 5.4 安全机制

- `schedulerBusy` 防重入：上一个 `onTaskDue` 未完成期间，调度器跳过新检查
- `schedulerInterval` 单例：`startScheduler` 前先 `stopScheduler`
- 日志输出：写入 `debug-automation.log`

---

## 六、任务执行流程（onTaskDue 回调）

这是整个自动化系统的核心，在 `automation/start` 中注册：

```
onTaskDue(task):
  │
  ├─ 1. 确定 sessionId
  │     "bind" + 已有 sessionId → 复用
  │     "new" → agent.createNewSession(projectPath, compressionMode)
  │     设置会话标题
  │
  ├─ 2. 注入链任务
  │     clearChain(sessionId)
  │     addTasks(sessionId, task.chainTasks)
  │     → 写入 {sessionId}.chain.json
  │
  ├─ 3. 通知前端
  │     server.notify("agent/stream", {type:"automation_started", taskId, ...})
  │     → LeftPanel 自动跳转到该会话
  │
  ├─ 4. 循环执行链任务
  │     while (curTask = advance(sessionId)) {
  │       // 阶段1: Plan 模式 — 只读探索，生成 plan.md
  │       agent.chat(planMsg, send, sessionId, projectPath, undefined, "plan")
  │
  │       // 阶段2: Agent 模式 — 读取 plan.md 并执行
  │       agent.chat(execMsg, send, sessionId, projectPath, undefined, "agent")
  │     }
  │
  ├─ 5. 全部完成
  │     send({type:"chain_done"})
  │     clearChain(sessionId)
  │     server.notify("agent/stream", {type:"automation_completed", taskId, ...})
  │
  └─ 6. 异常处理
        clearChain(sessionId)
        server.notify("agent/stream", {type:"automation_failed", taskId, error})
```

### 两阶段消息构造

**Plan 阶段消息：**

```
[补充信息]
{task.supplement}

自动化链式任务推进。

当前任务: {name}
{description}

请先探索项目结构，然后生成执行计划。
```

**Agent 执行阶段：** 使用 `buildPlanExecutionPrompt(planPath)` 生成的标准 6 条执行规则。

---

## 七、RPC 方法

| 方法 | 参数 | 返回 | 说明 |
|------|------|------|------|
| `automation/list` | `{projectPath}` | `{tasks: AutomationTask[]}` | 列出项目所有任务 |
| `automation/save` | `{projectPath, task}` | `{tasks: AutomationTask[]}` | 新建或更新任务 |
| `automation/delete` | `{projectPath, taskId}` | `{tasks: AutomationTask[]}` | 删除任务 |
| `automation/toggle` | `{projectPath, taskId, enabled}` | `{tasks: AutomationTask[]}` | 启用/禁用 |
| `automation/start` | `{projectPath, checkIntervalSec?}` | `{running: true}` | 启动调度器 |
| `automation/stop` | — | `{running: false}` | 停止调度器 |
| `automation/status` | — | `{running: boolean}` | 查询调度器运行状态 |

---

## 八、流事件

通过 `agent/stream` 推送到前端：

| 事件 | 触发时机 | 前端响应 |
|------|---------|---------|
| `automation_started` | `onTaskDue` 开始时 | LeftPanel 自动跳转到执行会话 |
| `automation_completed` | 所有链任务完成后 | 更新任务列表状态 |
| `automation_failed` | 执行出错时 | 显示错误提示，清理链队列 |

---

## 九、前端 UI

### 9.1 AutoPanel（任务管理）

中栏全屏视图，通过左侧导航按钮进入：

- 任务列表（名称、调度标签、链任务数、下次执行时间）
- 启用/禁用/编辑/删除操作
- 新建/编辑表单：任务名称、4 种调度模式选择、链任务草稿编辑器、会话模式（new/bind）、压缩模式（async/sync）、检查间隔滑块（5-120s）
- 启动/停止调度器按钮

### 9.2 SchedulerPanel（运行监控）

右侧栏底部：

- 任务列表精简显示（任务名、下次执行时间）
- 调度器运行状态指示
- 自动化会话的 todos 实时显示（每 5 秒轮询，30 分钟后停止）

---

## 十、与手动 Chain/Plan 的关键差异

| 维度 | 手动 Chain | 自动化 |
|------|-----------|--------|
| 触发方式 | 用户点击"开始链式执行" | 调度器定时间隔检查 `nextRun` |
| 会话创建 | 用户手动或跟随当前 | 程序调用 `createNewSession()` 或 bind 已有 |
| Chain 注入 | 用户通过 UI 添加 | 从 `AutomationTask.chainTasks` 自动注入 |
| Plan→Agent 执行 | 手动控制节奏 | 硬编码两阶段循环，不可跳过 |
| 用户交互 | 可暂停/steer/审批 | 完全自主（bind 模式下可后介入） |
| 错误恢复 | 用户手动重试 | 发 `automation_failed` 事件，等待下次调度 |

---

## 十一、补充：设计权衡与可选改进

### 11.1 当前设计取舍

- **无 cron 库依赖**：四种模式的 `calcNextRun` 纯手写日期计算，覆盖日常场景的同时保持零外部依赖
- **调度器内存态**：`setInterval` 和 `onTaskDue` 回调不持久化，进程重启后需重新调用 `automation/start`。`lastRun`/`nextRun` 写入 JSON 文件保证时间基准不丢失
- **一次只执行一个触发**：`schedulerBusy` 防重入 + `agent.chat()` 队列 FIFO，避免同一任务并发执行
- **调度与 Chain 解耦**：自动化通过 `chain-manager.ts` 的公开 API 操作队列，不直接操作 `.chain.json` 文件

### 11.2 可选改进方向

1. **调度器自动恢复**：监听项目切换事件，若项目有 `automations.json` 且调度器未运行，自动 `automation/start`
2. **任务依赖链**：支持 AutomationTask 之间的依赖（任务 B 需在任务 A 完成后执行），在调度器检查时验证前置条件
3. **执行超时与重试**：为 `onTaskDue` 设置超时时间，超时后自动标记失败；支持失败重试 N 次
4. **通知集成**：`automation_completed` / `automation_failed` 时推送系统通知，即使 CodeDash 在后台也能感知
5. **cron 表达式支持**：作为 `daily`/`weekly` 的补充，为高级用户提供 `cron: "0 9 * * 1-5"` 这种表达方式