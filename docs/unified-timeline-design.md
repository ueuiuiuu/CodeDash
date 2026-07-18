# 统一时间线输出样式 — 设计原理

## 概述

ChatPanel 中 agent 的思考（Thought）、工具调用（Tool Call）、工具结果（Tool Result）、最终回答（Text）被渲染为**单条统一时间线**，按 `StreamBlock[]` 数组的原始顺序逐项展示，不再拆分为"探索区"和"回答区"两个独立区域。

## 数据流

```
agent.chat() 回调
  └─ 每批 stream 事件 → state.blocks: StreamBlock[]
       └─ setMessages() 将 blocks 浅拷贝写入 messages[N].blocks
            └─ 渲染时 assistantMsg.blocks.map() 按原始顺序逐项渲染
```

### StreamBlock 类型

```ts
type StreamBlock =
  | { type: "thinking"; content: string }    // 思考过程
  | { type: "tool"; call: ToolCallState }    // 工具调用
  | { type: "text"; content: string }        // 最终回答文本
```

## 三类 Block 的渲染行为

### 1. Thought（思考块）

```
Thought ▸ 先分析项目结构...          ← 旧 thought，自动收起，可点击展开
Thought ▼ 这里需要修改...           ← 最新 thought，自动展开
  [完整思考内容...]
```

**展开/收起的自动机制**：

- 在 `assistantMsg.blocks` 中查找所有 `type: "thinking"` 的索引，取最后一个作为 `lastThinkingIdx`
- 每条 `ThoughtBlock` 接收 `isLatest: boolean` prop：`streaming && 当前索引 === lastThinkingIdx`
- 组件内部用 `useEffect` 监听 `isLatest` 变化：
  - `isLatest` 变为 `true` → 自动展开（`setOpen(true)`），清除手动标记
  - `isLatest` 变为 `false` → 自动收起（`setOpen(false)`），清除手动标记
- 用户手动点击 header 时设置 `manualOverride = true`，打断自动同步
- 流式结束后所有 thought 的 `isLatest` 均为 `false`，全部自动收起

**关键代码**：

```tsx
function ThoughtBlock({ content, isLatest }: { content: string; isLatest: boolean }) {
  const [open, setOpen] = useState(isLatest);
  const [manualOverride, setManualOverride] = useState(false);

  useEffect(() => {
    setOpen(isLatest);
    setManualOverride(false);
  }, [isLatest]);

  const handleToggle = () => {
    setOpen((prev) => !prev);
    setManualOverride(true);
  };
  // ...
}
```

### 2. Tool Call（工具调用行）

```
✓ Read src/main.ts: 1-50           ← 完成状态，绿色 ✓，结果内联展示
  → [文件内容...]                   ← 结果直接显示，可点击收起
⟳ Grep "handleSend"               ← 运行中，旋转动画
○ Write new-file.ts               ← 等待中
✗ Delete missing.txt              ← 错误状态，红色 ✗
```

**展示规则**：

- `pending`：灰色 ○，不可点击
- `running`：蓝色 ⟳ 旋转动画
- `completed`：绿色 ✓，结果**默认内联展开**（不再隐藏在点击后面），点击 header 可收起/展开
- `error`：红色 ✗，错误信息内联展示

**与旧版区别**：旧版 `completed`/`error` 的结果默认隐藏，需要点击才能看到。新版改为**默认可见**，结果自然跟随在工具调用行下方。

### 3. Text（回答文本）

```
最终回答的 Markdown 文本...
第二段...
```

- 流式期间用 `<pre className="md-raw">` 展示原始文本
- 流式结束后用 `<MarkdownView>` 渲染富文本
- Plan 模式下流式期间如果检测到 plan 结构文本，暂时隐藏（由 `agentMode === "plan" && isPlan` 控制）

## 特殊逻辑

### Plan 模式下的文本隐藏

```tsx
if (b.type === "text" && streaming && agentMode === "plan" && isPlan) return null;
```

流式执行 Plan 时，agent 输出的 plan 结构文本（`<plan>...</plan>`）不展示在时间线中，而是由 `PlanTodos` 组件承接到计划卡片区域。流式结束后该限制解除，完整输出可见。

### 流式状态指示器

时间线末尾的 `StreamIndicator` 在以下情况显示脉冲动画：

- 无 text block 输出时："Thinking..." / "Executing..." / "Planning next moves..."
- 有 text block 输出且状态为 `executing` 或 `planning` 时继续显示

## 与旧架构的对比

| | 旧架构 | 新架构 |
|---|---|---|
| 区域划分 | ExploredSection（thinking+tool）+ answer-section（text） | 单条 unified-timeline |
| 区块顺序 | 按类型分组，不保留原始交叠顺序 | 严格按 `blocks[]` 原始顺序 |
| Thought 展开 | 手动控制 | 最新自动展开，变旧自动收起 |
| 工具结果 | 默认隐藏，点击展开 | 默认可见，可点击收起 |
| 组件依赖 | 依赖 `ExploredSection`（208行独立组件） | 全部内联在 `ChatPanel.tsx` 的 `map()` 中 |

## CSS 结构

```
.unified-timeline          → flex column, gap: 6px
  ├─ .thought-block        → bg-light 背景，可折叠内容
  │   ├─ .thought-header   → 点击切换展开/收起
  │   └─ .thought-body     → 白底内容区
  ├─ .tl-line              → 工具调用行
  │   ├─ .tl-header        → 图标 + 名称 + 参数摘要
  │   └─ .tl-result        → 内联结果（pre-wrap, max 500 chars）
  └─ .md-raw / MarkdownView → 文本块
```