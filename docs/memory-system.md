# CodeDash 记忆系统架构

> 分析日期：2026-06-12 | 版本：v0.1.0

---

## 一、整体架构

```
┌─────────────────────────────────────────────────────┐
│                    MainAgent                         │
│  runTurn() → buildMessages() → LLM stream           │
│       ↓                    ↓                         │
│  ContextManager      IndexerAgent (后台)              │
│       ↓                    ↓                         │
│  TaskLayer (摘要)     TurnLayer (向量)                │
│       ↓                    ↓                         │
│  compressCold/Warm   recall (BM25+向量→RRF)          │
│       ↓                    ↓                         │
│  LLM 摘要压缩        system prompt 注入               │
└─────────────────────────────────────────────────────┘
```

记忆系统分三个子系统：

| 系统 | 负责 | 触发方式 |
|------|------|---------|
| **IndexerAgent** | 从对话中识别 Task 边界，生成初始摘要，向量化 | 每 turn 结束异步触发 |
| **ContextManager** | 四层分层上下文 + 级联压缩 | 每 turn 的 `buildMessages()` 中同步 |
| **Recall 召回** | BM25 + 可选向量搜索，检索相关历史 | 回合数 > 8 或 regex 匹配召回意图 |

---

## 二、三层记忆结构

### TaskLayer（任务层）

每个 Task 包含：

```
{
  taskId: "abc123",
  turnRange: { start: 1, end: 5 },
  summary: "修复用户登录模块的 JWT 过期问题",
  keyFiles: ["src/auth/login.ts", "src/utils/jwt.ts"],
  keyDecisions: ["将过期时间从1h改为24h", "新增refresh token"],
  completionSignal: "completed"
}
```

- 由 `IndexerAgent` 从连续 turn 中启发式检测任务边界生成
- 可选 LLM 二次确认任务边界
- `expand_turn(taskId)` 工具可拉取原始 turn 文本

### TurnLayer（回合层）

每个 Turn 的 embedding 向量（384 维），用于语义搜索。首次对话结束后由 IndexerAgent 异步生成。

### Session Store（磁盘持久化）

```
sessions/<uuid>.json            — 全部 turn、消息、task（完整原文）
sessions/<uuid>.tasklayer.json  — BM25 索引
sessions/<uuid>.turnlayer.json  — BM25 索引
```

**BM25 索引重启可恢复，向量 embedding 丢失（Float32Array 不可序列化为 JSON），需重新嵌入。**

---

## 三、四层上下文系统

### 配置参数

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `maxTokens` | 128,000 | 模型最大上下文窗口 |
| `targetTokens` | 80,000 | buildMessages 裁剪目标 |
| `hotWindowTurns` | 8 | 完整原文保留的 turn 数 |
| `warmWindowTurns` | 12 | 结构化摘要的 turn 数 |

### 分层注入

```
System Prompt
Recall 结果          ← BM25/向量检索到的历史
Timeline             ← 所有 Task 的时间线列表
Cold 层 (recall hint) ← 一行提示 + expand_turn 入口
Warm 层 (compressed) ← 结构化摘要（文件/决策/状态）
Hot 层 (原文)         ← 最近 8 turn 的完整消息
```

**Cold/Warm 层以 `role: "system"` 注入，`#trimToTarget` 永不丢弃 system 消息。**

### 各层内容格式

**Cold 层 (`buildRecallHint`)：**
```
（此前的"JWT过期修复"任务详情已归档。
如果需要该任务的详细上下文，调用 expand_turn(taskId="abc123") 获取原文。
摘要: 修复用户登录模块的 JWT 过期问题...）
```

**Warm 层 (`buildCompressedContext`)：**
```
[历史任务摘要 #abc123] 修复用户登录模块的 JWT 过期问题
涉及文件: src/auth/login.ts, src/utils/jwt.ts
关键决策: 将过期时间从1h改为24h; 新增refresh token机制
完成状态: completed
提示: 当用户询问此任务的具体内容时，必须调用 expand_turn(taskId="abc123")...
```

---

## 四、级联压缩系统

> 这一节说的是**异步模式**。同步模式的机制不同，见下面「同步模式（sync）的阻塞压缩」。

### 触发阈值

| 级别 | 阈值 | 动作 | 比例 |
|------|------|------|------|
| 1 | >= 80% tokens | 压缩 Cold 层 task 摘要 | → 20% |
| 2 | >= 90% tokens | 压缩 Cold 层 task 摘要 | → 10% |
| 3 | 仍超 + Warm 层有内容 | 压缩 Warm 层 task 摘要 | → 20% |
| 4 | 仍超 | 全文压缩（所有 task） | → 10%，保留最近 3 轮 |

### 异步 vs 同步模式

| | 异步模式 (async) | 同步模式 (sync) |
|--|-----------------|-----------------|
| 注入内容 | 热窗口原文 + 暖/冷摘要 + 召回 | 全部轮次原文 |
| 触发方式 | `runBackgroundCompression().catch()` | `await runBlockingCompression()` |
| 触发阈值 | 级联 `cascadeWarn` 0.8 起 | `syncHotThreshold` 0.9 |
| 阻塞当前 turn？ | 否 | 是 |
| 压缩产物写在哪 | `TaskLayer` 的 task.summary（持久化） | `Session.ctxSummary` + `ctxSummaryTurns`（持久化） |
| 效果延迟 | 1 turn 后才生效 | 立即生效（本轮就用压缩后的上下文） |

### 同步模式（sync）的阻塞压缩

同步模式不做分层注入，消息就是 `[system] [轮次原文] [user]`，所以**只有全文压缩**
能让上下文真正变短：cold / warm 两级改的是 task 摘要，而同步模式根本不注入 task 摘要。

- 触发：token 越过 `maxTokens × syncHotThreshold`（默认 90%），且可压缩轮次多于
  `preserveLastTurns`（保留最后 3 轮的原文），且这 3 轮自己没顶到阈值。
- 动作：`compressFull` 把"上一段摘要 + 未被摘要覆盖的轮次"合并成一段新摘要，写回
  `session.ctxSummary`，并记录它覆盖了前 `ctxSummaryTurns` 轮；随后用
  `[system] [摘要] [未被覆盖的轮次] [user]` 重新装一遍消息，本轮立刻生效。
- 为什么必须写回会话：不写回的话下一轮又会拿到同一份全量轮次，每轮都要重压一次，
  而且消息数组的形状每轮都变，前缀缓存彻底失效。写回之后，摘要成为新的稳定前缀，
  直到下一次越过阈值。
- 为什么只压"未覆盖的轮次"并带上旧摘要：这样压缩的输入规模不随会话长度增长，
  同时更早的信息通过旧摘要合并保留下来。

### 压缩是永久性的

压缩直接覆写 `TaskLayer` 中 Task 的 `summary` 字段：

```
压缩前: Task.summary = 200 字
  ↓ LLM 压缩
压缩后: Task.summary = 40 字（原文永远丢失）
```

只能通过 `expand_turn` 工具从原始 turn 消息中还原。

### 压缩提示词

**Cold 压缩：**
```
请将以下任务摘要极度压缩，只保留最关键的实体词和文件名。
目标长度：约 X 个字符。
保留：taskId、涉及的关键文件路径、核心 API 名称、重要决策结论。
丢弃：过程性描述、修饰性语言、完成状态。
```

**Warm 压缩（更激进）：**
```
只保留：任务目标一句话、关键文件列表、最重要的 1-2 个决策。
丢弃：完成状态、expand_turn 提示、次要决策。
```

**全文压缩（兜底）：**
```
规则：
1. 目标长度约 X 字符
2. 必须保留：每个子任务的目标、涉及的文件路径
3. 可以丢弃：工具的中间输出、调试信息
4. 使用简洁的分点格式
5. 保留原文中的具体实体词
```

### 并发控制

`#compressing` 标志作为互斥锁，同一时间只有一个压缩任务：

```
Turn N:   触发压缩 → #compressing = true → await LLM（异步）
Turn N+1: 检测到 #compressing = true → 跳过压缩（不阻塞 stream）
          LLM 返回 → 写入新 summary → #compressing = false
Turn N+2: 读到新 summary
```

**效果延迟 1 turn。** JS 单线程保证字符串赋值原子性。

### 重复压缩问题

`#detectCascade` 按距离分类，不检查是否已被压缩。之前压过的 task 会被反复收集、反复调 LLM。LLM prompt 的目标长度约束可以防止无意义压缩（太短的 text 被原样返回），但仍有 LLM 调用的浪费。

---

## 五、Recall 召回系统

### 触发条件

1. **自动触发**：`allTurns.length > hotWindowTurns`（对话超过 8 轮）
2. **意图检测**：正则匹配中文关键词（"最早"、"最初"、"开头"、"之前.*说"、"还记得.*吗" 等）

### 检索流程

```
用户消息 → query embedding
    ↓
Phase 1: BM25(TaskLayer.summary) + vector(TaskLayer)
         → RRF 融合 → top-5 tasks
    ↓
Phase 2: BM25(TurnLayer) + vector(TurnLayer)
         (仅搜索 Phase 1 命中的 task 的 turn)
         → RRF 融合 → top-10 turns
    ↓
注入 system prompt
```

### 向量模型

| 来源 | 模型 | 维度 | 说明 |
|------|------|------|------|
| 本地 | `Xenova/bge-small-zh-v1.5` | 384 | ~120MB，完全离线 |
| 远程 | 任意 OpenAI 兼容 API | 可配 | 需联网 |

### 局限

- 召回意图检测仅用 regex，无法识别隐式回顾需求
- 跨 Session 无记忆——每个 Session 完全独立
- 向量嵌入重启后丢失，需重新嵌入

---

## 六、`#trimToTarget` — Hard Drop

消息注入时，每超过 `targetTokens`（80K）就从最老的非 system 消息开始丢弃：

```
遍历消息：
  system 消息 → 保留（永不丢弃）
  assistant(tool_calls) → 丢弃 + 记录 callIds
  tool（引用已丢弃的 callId）→ 丢弃（防止 API 配对错误）
  其他 → 超过阈值则丢弃
```

**此操作在 LLM 调用前完成，毫秒级，不可逆。** 压缩只能缓解后续 turn 的 load，对已丢弃的消息无能为力。

---

## 七、`expand_turn` 工具

LLM 可主动调用的工具，拉取被压缩的 task 的原始 turn 文本：

```
参数: taskId = "abc123"
返回: 该 task 所有 turn 的完整消息原文
```

这是**唯一**还原压缩后丢失内容的路径。

---

## 八、时序总结

```
Turn N 结束:
  IndexerAgent → 检测任务边界 → 可选 LLM 确认 → 生成摘要 → fire-and-forget
  → 不影响 Turn N 的响应速度

Turn N+1 开始:
  buildMessages() → 使用 TaskLayer 中已有的摘要
  → 如果 Task N 的摘要还没完成 → 旧版或空摘要
  → 如果 token > 80K → trim 硬丢 Hot 消息
  → detectCascade → 可能触发压缩(fire-and-forget)
  → LLM stream 运行中…
  → 压缩在后台完成 → 写入 TaskLayer

Turn N+2:
  buildMessages() → 读到新压缩的摘要
```

---

*本文档由 Agent 基于代码库分析生成。*







**一次压一个。** 虽然 `compressCold` 接收的是全部 task 数组，但内部逐个串行调 LLM：

```539:556:agent-core/src/orchestrator/main-agent.ts
      compressCold: async (tasks, ratio) => {
        const result = new Map<string, string>();
        for (const task of tasks) {
          try {
            const prompt = buildColdCondensePrompt(task, ratio);
            const resp = await this.#llm.chat([{ role: "user", content: prompt }]);
            const text = resp.content || "";
            try {
              const parsed = JSON.parse(text);
              result.set(task.taskId, parsed.summary || text.slice(0, 200));
            } catch {
              result.set(task.taskId, text.slice(0, 200));
            }
          } catch {
            result.set(task.taskId, task.summary.slice(0, Math.floor(task.summary.length * ratio)));
          }
        }
        return result;
      },
```

三个压缩方法对比：

| 方法 | 输入 | LLM 调用次数 | 并行？ |
|------|------|------------|--------|
| `compressCold` | Task[] | 每个 task 一次，串行 | 否 |
| `compressWarm` | Task[] | 每个 task 一次，串行 | 否 |
| `compressFull` | Turn[] | **一次**，所有 turn 拼成一篇 | — |

所以如果有 10 个 Cold task，`compressCold` 会串行调 10 次 LLM，每次等上一个返回后才调下一个。Warm 同理。只有全文压缩是一次 LLM 调用搞定全部。




---


你说的"漏"是指什么？列几个可能的含义，逐一分析。

## 可能性 1：某个 task 的 LLM 调用失败，被跳过了？

**不会漏。** 每个 task 的 `try/catch` 有降级兜底：

```559:562:agent-core/src/orchestrator/main-agent.ts
          } catch {
            // 压缩失败，保留原始摘要的截断版
            result.set(task.taskId, task.summary.slice(0, Math.floor(task.summary.length * ratio)));
          }
```

即使 LLM 挂了也会写入一个字符串截断版，`result.set` 不会被跳过。

## 可能性 2：JSON 解析失败，task 没写入？

**不会漏。** JSON 解析失败走第二层兜底：

```549:552:agent-core/src/orchestrator/main-agent.ts
            try {
              const parsed = JSON.parse(text);
              result.set(task.taskId, parsed.summary || text.slice(0, 200));
            } catch {
              result.set(task.taskId, text.slice(0, 200));
            }
```

解析失败就用 LLM 原始输出的前 200 字符。

## 可能性 3：`#detectCascade` 的收集逻辑有漏？

**有漏。** 但漏的不是已有的 task，而是**同时创建的新 task**：

```
Turn N:
  detectCascade → 收集 coldTasks = [TaskA, TaskB] → 触发压缩

后台压缩串行执行中...
  IndexerAgent 完成了 TaskC 的摘要 ← 此时压缩还在跑

压缩结束 → TaskA、TaskB 被压了，TaskC 没压
```

因为压缩执行时锁住了 `#compressing`，下次 `detectCascade` 仍然会跳过。TaskC 的完整摘要可能要在 2+ 个 turn 后才被压缩。

## 可能性 4：sync 模式的 full 压缩失败？

**会漏。** 唯一真正可能导致空上下文的情况：

```578:582:agent-core/src/orchestrator/main-agent.ts
      compressFull: async (turns, ratio, preserveLast) => {
        try {
          const prompt = buildFullCondensePrompt(turns, ratio, preserveLast);
          const resp = await this.#llm.chat([{ role: "user", content: prompt }]);
          return resp.content || "";
        } catch {
          return "";
        }
      },
```

失败返回空字符串 `""`。MainAgent 会检查：

```typescript
if (summary) { /* 用摘要重建 messages */ }
```

如果 `summary` 为空，什么也不做——LLM 收到的上下文里没有折叠后的内容，只有保留的最后 3 轮原文。这不算"遗漏内容"，但算"压缩失败、兜底用原文"。

## 可能性 5：session 切换时背景压缩写到旧 Layer？

**几乎不会漏。** `switchSession()` 创建新的 `ContextManager` 实例，旧实例的压缩任务写旧 TaskLayer，但旧 Layer 已不被任何新 turn 引用。唯一风险是**旧数据被永久修改**——如果用户切回旧 session，读到的 summary 是被压过的。

---

## 一句话总结

没有 "丢 task" 的问题——每个 task 都有多次兜底。最接近"漏"的是**时序差**：IndexerAgent 在压缩 running 期间新建的 task 会延迟 1-2 个 turn 才被压。