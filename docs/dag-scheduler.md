# CodeDash Plan 步骤 DAG 调度算法

> 分析日期：2026-06-13 | 版本：v0.1.0

---

## 一、是什么

Plan 中每个步骤通过 `deps` 字段声明对前置步骤的依赖，这些依赖关系形成一张**有向无环图**（Directed Acyclic Graph）。调度算法按图拓扑顺序决定：哪些步骤当前可以执行，哪些必须等待。

与线性"步骤 1 → 步骤 2 → 步骤 3"不同，DAG 允许分支与汇合——无相互依赖的步骤可并行推进。

---

## 二、数据结构

```typescript
type PlanStep = {
  index: number;                              // 序号，从 1 开始
  description: string;                        // 步骤描述
  status: "pending" | "done" | "failed";      // 当前状态
  deps: string[];                             // 依赖项的 description 列表
  risk: "low" | "medium" | "high";            // 风险等级
};
```

依赖匹配用 **description（文本）而非 index（序号）**。Step 3 写 `deps: ["创建 AuthService 基类"]`，调度器在已完成的步骤中按描述文本查找"创建 AuthService 基类"是否存在且为 done。

### plan.md 对应格式

```markdown
## Steps
- [ ] 创建 AuthService 基类 | deps: none | risk: low
- [ ] 实现 JWT 策略 | deps: [创建 AuthService 基类] | risk: medium
- [ ] 实现 OAuth2 策略 | deps: [创建 AuthService 基类] | risk: medium
- [ ] 写集成测试 | deps: [实现 JWT 策略, 实现 OAuth2 策略] | risk: high
```

---

## 三、依赖图

以上面为例：

```
        创建 AuthService 基类 (Step 1)
              /            \
    实现 JWT 策略 (Step 2)   实现 OAuth2 策略 (Step 3)
              \            /
           写集成测试 (Step 4)
```

- Step 2 和 Step 3 **不互相依赖** → 可并行执行
- Step 4 依赖 Step 2 **和** Step 3 → 必须等两者都 done 才能开始

---

## 四、两个调度函数

### 4.1 getNextPendingStep — 取下一个可执行步骤

```190:200:agent-core/src/plan/plan-file.ts
export function getNextPendingStep(plan: PlanFile): PlanStep | null {
  const doneDescriptions = new Set(
    plan.steps.filter((s) => s.status === "done").map((s) => s.description),
  );
  const pending = plan.steps.filter((s) => s.status === "pending");
  for (const step of pending) {
    if (step.deps.every((d) => doneDescriptions.has(d))) {
      return step;
    }
  }
  return null;
}
```

逻辑：
1. 收集所有已完成的步骤描述，放入 `Set`
2. 遍历所有 `pending` 步骤
3. 若某步骤的每个 `deps` 项都在已完成 `Set` 中找到 → 返回该步骤
4. 遍历顺序即 plan.md 中的声明顺序，返回**第一个**就绪的

### 4.2 getReadySteps — 取所有可并行执行的步骤

```203:211:agent-core/src/plan/plan-file.ts
export function getReadySteps(plan: PlanFile): PlanStep[] {
  const doneDescriptions = new Set(
    plan.steps.filter((s) => s.status === "done").map((s) => s.description),
  );
  return plan.steps.filter(
    (s) =>
      s.status === "pending" &&
      s.deps.every((d) => doneDescriptions.has(d)),
  );
}
```

同一算法，但返回**所有**就绪步骤的数组，供并行调度使用。

---

## 五、执行流程

```
初始状态：Step1 pending, Step2 pending, Step3 pending, Step4 pending

turn 开始:
  LLM 调用 ReadFile(plan.md) → 看到所有步骤

  getNextPendingStep():
    doneDescriptions = {}（空）
    Step1.deps = [] → every() = true → 返回 Step1

  LLM 执行 Step1 → todo_write(step-1 → completed) → 更新 plan.md (- [x])

  getNextPendingStep():
    doneDescriptions = {"创建 AuthService 基类"}
    Step2.deps = ["创建 AuthService 基类"] → has ✓ → 返回 Step2
    （Step3 也满足，但 getNextPendingStep 按顺序返回第一个）

  LLM 执行 Step2 → todo_write(step-2 → completed)

  getNextPendingStep():
    doneDescriptions = {"创建 AuthService 基类", "实现 JWT 策略"}
    Step3.deps = ["创建 AuthService 基类"] → has ✓ → 返回 Step3

  LLM 执行 Step3 → todo_write(step-3 → completed)

  getNextPendingStep():
    doneDescriptions = {"创建 AuthService 基类", "实现 JWT 策略", "实现 OAuth2 策略"}
    Step4.deps = ["实现 JWT 策略", "实现 OAuth2 策略"] → both has ✓ → 返回 Step4

  LLM 执行 Step4 → todo_write(step-4 → completed)

  getNextPendingStep():
    无 pending 步骤 → 返回 null
    → plan 整体状态 → completed
```

---

## 六、依赖匹配机制

依赖用**描述文本**而非序号匹配：

```
Step 1 description: "创建 AuthService 基类"
Step 2 deps: ["创建 AuthService 基类"]
Step 3 deps: ["创建 AuthService 基类"]
Step 4 deps: ["实现 JWT 策略", "实现 OAuth2 策略"]
```

匹配时 `doneDescriptions.has("创建 AuthService 基类")` 用精确字符串比较。这意味着：
- LLM 必须确保 `deps` 中的文本与目标步骤的 `description` 完全一致
- 好处：LLM 生成计划时写描述性引用比写序号更自然
- 风险：LLM 若在一处写"创建 AuthService"，另一处写"创建 AuthService 基类"，匹配失败

---

## 七、与 todo_write 的联动

LLM 通过 `todo_write` 工具更新步骤状态时，`syncPlanSteps()` 自动将 `todos.json` 中的状态同步回 `plan.md` 的 `- [x]` / `- [ ]` 标记。步骤状态流转：

```
pending  →  执行中  →  done
  │                      │
  └── 失败  →  failed    │
                         │
          deps 含此步骤的其他步骤 → 变为就绪
```

---

## 八、边界条件

| 场景 | 行为 |
|------|------|
| `deps: []` 或 `deps: none` | 解析后 deps 为空数组，`every()` 立即返回 true，该步骤立即可执行 |
| 依赖的步骤 failed | failed ≠ done → 不会被加入 `doneDescriptions` → 后继步骤永久阻塞 |
| 循环依赖 | 无检测。LLM 应保证不出环；若出环，步骤互相等待，无人就绪 |
| 引用不存在的步骤 | `doneDescriptions` 中永远没有该文本 → `every()` 返回 false → 永久等待 |
| 所有步骤 already done | `getNextPendingStep()` 返回 null |

---

## 九、设计权衡

**文本匹配 vs 序号匹配。** 序号匹配（`deps: [1, 2]`）更精确但要求 LLM 计数字；文本匹配更自然但依赖 LLM 精确复制描述文本。当前选择文本匹配，偏重 LLM 的自然输出能力。

**顺序优先 vs 全量返回。** `getNextPendingStep` 返回第一个就绪步骤，`getReadySteps` 返回所有就绪步骤。前者用于串行执行（Agent 执行 Prompt 的规则要求一次一步），后者为并行调度预留接口。

**无依赖图显式构建。** 不额外构造邻接表或拓扑排序——每次查询时动态计算。步骤数通常 3-8 个，O(n²) 的每轮检查足够，无需更复杂的数据结构。

---

## 十、简历要点参考

> 设计并实现了基于有向无环图的步骤依赖调度算法，以文本匹配取代序号索引，支持分支汇合式任务编排与无依赖步骤的并行就绪判断，将 Plan 执行从线性流水线升级为拓扑驱动的自适应调度。