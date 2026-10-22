/**
 * Langfuse 助手的工具集
 *
 * 这些工具只在 **langfuse 模式**下暴露（见 main-agent.ts 的 LANGFUSE_ONLY_TOOLS）。
 * 它们全部把请求转成 host RPC —— agent-core 不直接碰磁盘与数据库，
 * 与 learn 模式的题库工具是同一套做法。真正干活的是 Electron 主进程
 * （它持有 langfuse.db 与评测引擎）。
 *
 * 设计原则：
 *   - **每个工具的输出都压成适合模型读的文本**，而不是原样返回 JSON 行。
 *     数据库行里有一堆内部字段（id、时间戳、json 文本），全塞给模型既费 token
 *     又会干扰它判断。所以这里挑出真正需要的信息，并给每个列表加条数上限。
 *   - **写操作返回可核对的摘要**（新建了什么、id 是多少、影响了几条），
 *     让模型能在下一轮引用，而不是靠猜。
 *   - 参数用嵌套对象而不是 JSON 字符串：模型对结构化参数的填写准确率明显更高，
 *     也省掉"我拼的 JSON 少了引号"这类失败。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

/** 所有 langfuse 工具的名字，主进程侧的 op 名与之一一对应（去掉前缀） */
export const LANGFUSE_TOOL_NAMES = [
  "langfuse_overview",
  "langfuse_list_datasets",
  "langfuse_create_dataset",
  "langfuse_add_dataset_items",
  "langfuse_list_dataset_items",
  "langfuse_set_item_mode",
  "langfuse_list_evaluators",
  "langfuse_create_evaluator",
  "langfuse_list_tasks",
  "langfuse_create_task",
  "langfuse_run_task",
  "langfuse_list_sessions",
  "langfuse_get_trace",
  "langfuse_get_observation",
  "langfuse_backfill_session",
  "langfuse_run_eval",
  "langfuse_score_summary",
  // 会话集（把数据集跑一遍的结果快照）
  "langfuse_list_session_sets",
  "langfuse_create_session_set",
  "langfuse_list_udash_sessions",
  "langfuse_import_sessions",
  "langfuse_get_session_set",
  "langfuse_run_session_set_eval",
  "langfuse_assign_runs",
  // 评测记录（每次评测一条，带名字）
  "langfuse_list_evaluations",
  "langfuse_get_evaluation",
] as const;

async function callOp(op: string, params: Record<string, unknown>): Promise<string> {
  const res = (await hostRequest("langfuse/agent/op", { op, params })) as {
    ok?: boolean;
    text?: string;
    error?: string;
  };
  if (res?.ok === false || res?.error) {
    // 抛出去会被 executor 包成失败的 tool_result，模型能看到原因并自行调整
    throw new Error(res?.error ?? "操作失败");
  }
  return res?.text ?? "（无输出）";
}

// ============================================================
// 只读：先让助手知道现状
// ============================================================

export const langfuseOverviewTool: ToolDef = {
  name: "langfuse_overview",
  description:
    "查看 Langfuse 控制台的全局现状：有多少数据集、评测器、评测规则、任务、有追踪数据的会话、评分条数，" +
    "以及当前评测用的模型。\n" +
    "**开始任何操作前先调它** —— 否则你不知道用户已经建过什么，容易重复创建或引用不存在的 id。",
  parameters: { type: "object", properties: {}, required: [] },
  requiresApproval: false,
  execute: async () => ({ success: true, output: await callOp("overview", {}) }),
};

export const langfuseListDatasetsTool: ToolDef = {
  name: "langfuse_list_datasets",
  description:
    "列出所有评测集（含各自条目数与 id）。需要往某个数据集加条目时，先用它拿到 datasetId。",
  parameters: { type: "object", properties: {}, required: [] },
  requiresApproval: false,
  execute: async () => ({ success: true, output: await callOp("list_datasets", {}) }),
};

export const langfuseListEvaluatorsTool: ToolDef = {
  name: "langfuse_list_evaluators",
  description:
    "列出所有评测器（含类型、最新版本号、是否可用）。跑评测前先用它拿到 evaluatorId。\n" +
    "注意：没有版本的评测器无法执行，列表里会标注。",
  parameters: { type: "object", properties: {}, required: [] },
  requiresApproval: false,
  execute: async () => ({ success: true, output: await callOp("list_evaluators", {}) }),
};

export const langfuseListTasksTool: ToolDef = {
  name: "langfuse_list_tasks",
  description:
    "列出会话（每个会话是一次对话，含状态、轮次、所属会话集、会话 id、结束原因）。\n" +
    "重跑某个会话用它的 id；要看它属于哪个集、整集什么情况，用 langfuse_list_session_sets + langfuse_get_session_set。",
  parameters: {
    type: "object",
    properties: {
      status: {
        type: "string",
        description: "可选筛选：PENDING / RUNNING / COMPLETED / FAILED",
      },
    },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { status } = args as { status?: string };
    return { success: true, output: await callOp("list_tasks", { status }) };
  },
};

export const langfuseListSessionsTool: ToolDef = {
  name: "langfuse_list_sessions",
  description:
    "列出**有追踪数据**的会话（每个会话是一次对话，含轮数与观测数、最近活跃时间）。" +
    "分析执行过程、或对某个会话跑评测时，先用它拿 sessionId。\n" +
    "如果用户提到的会话不在列表里，它可能还没有追踪数据 —— 用 langfuse_backfill_session 从会话记录重建。",
  parameters: {
    type: "object",
    properties: { limit: { type: "integer", description: "返回条数，默认 30" } },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { limit } = args as { limit?: number };
    return { success: true, output: await callOp("list_sessions", { limit }) };
  },
};

export const langfuseGetTraceTool: ToolDef = {
  name: "langfuse_get_trace",
  description:
    "查看一个会话里每一轮（turn）的执行树：每一轮做成了什么、用了哪些工具、耗时与 token 用量、" +
    "以及**观测清单（每条都带 observationId）**。这是'分析 tracing 结果'的主要入口。\n" +
    "要看某一轮模型**实际收到的 messages**（分层记忆注入的 system 摘要、召回结果、时间线都在里面），" +
    "把 includeModelInput 设为 true；要完整原文则拿观测清单里的 id 调 langfuse_get_observation。",
  parameters: {
    type: "object",
    properties: {
      sessionId: { type: "string", description: "会话 id（来自 langfuse_list_sessions）" },
      maxTurns: { type: "integer", description: "最多看几轮，默认 5，最近的优先" },
      includeIO: {
        type: "boolean",
        description: "是否包含每步的输入输出摘要（默认 true；只要结构时设 false 更省 token）",
      },
      includeModelInput: {
        type: "boolean",
        description:
          "是否展开「模型实际收到的 messages」（默认 false）。打开后会按顺序列出本轮最后一次模型调用收到的每条消息，" +
          "包括 role=system 的那些 —— 分层记忆注入的冷/热摘要、召回结果、时间线都在里面。" +
          "这是回答「这轮到底给模型看了什么」最直接的依据。输出较长，只在需要时打开。",
      },
    },
    required: ["sessionId"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { sessionId, maxTurns, includeIO, includeModelInput } = args as {
      sessionId?: string;
      maxTurns?: number;
      includeIO?: boolean;
      includeModelInput?: boolean;
    };
    if (!sessionId) return { success: false, output: "", error: "sessionId 必填" };
    return {
      success: true,
      output: await callOp("get_trace", { sessionId, maxTurns, includeIO, includeModelInput }),
    };
  },
};

export const langfuseGetObservationTool: ToolDef = {
  name: "langfuse_get_observation",
  description:
    "取单个观测（observation）的**完整输入/输出 JSON**。\n" +
    "用途：get_trace 为了省 token 只给结构与摘要，要看原文时用这个。典型场景是看某次模型调用" +
    "实际收到的 messages —— 尤其是 role=system 的那几条，分层记忆注入的热窗口原文、暖/冷摘要、" +
    "召回结果、时间线全在那里。\n" +
    "observationId 来自 langfuse_get_trace 的「观测清单」（每行都带 id），类型为 GENERATION 的就是模型调用。",
  parameters: {
    type: "object",
    properties: {
      observationId: {
        type: "string",
        description: "观测 id（来自 langfuse_get_trace 输出的观测清单）",
      },
    },
    required: ["observationId"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { observationId } = args as { observationId?: string };
    if (!observationId) return { success: false, output: "", error: "observationId 必填" };
    return { success: true, output: await callOp("get_observation", { observationId }) };
  },
};

export const langfuseScoreSummaryTool: ToolDef = {
  name: "langfuse_score_summary",
  description:
    "查看评测结果的汇总：每个分数名的条数、均值/极值（数值分）或命中率（布尔分）、分类分布。" +
    "可以按评测器或会话收窄。",
  parameters: {
    type: "object",
    properties: {
      evaluatorId: { type: "string", description: "可选，只看这个评测器产出的分" },
      sessionId: { type: "string", description: "可选，只看这个会话的分" },
    },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { evaluatorId, sessionId } = args as { evaluatorId?: string; sessionId?: string };
    return { success: true, output: await callOp("score_summary", { evaluatorId, sessionId }) };
  },
};

// ============================================================
// 写操作
// ============================================================

export const langfuseCreateDatasetTool: ToolDef = {
  name: "langfuse_create_dataset",
  description: "新建一个评测集（数据集）。建完用返回的 id 调 langfuse_add_dataset_items 加条目。",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "数据集名称，例如「代码生成回归集」" },
      description: { type: "string", description: "可选，说明这个数据集考察什么" },
    },
    required: ["name"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { name, description } = args as { name?: string; description?: string };
    if (!name?.trim()) return { success: false, output: "", error: "name 必填" };
    return { success: true, output: await callOp("create_dataset", { name, description }) };
  },
};

export const langfuseAddDatasetItemsTool: ToolDef = {
  name: "langfuse_add_dataset_items",
  description:
    "往数据集里批量添加条目。**一条条目 = 一次会话的输入**，会被跑成一次对话。\n" +
    "多轮输入用 turns 表达：turns: ['第一轮目标', '第二轮追问'] —— 会按顺序发给 Agent\n" +
    "（第一轮答完再发第二轮）。只有一句话就传 turns: ['...']。\n" +
    "也可以用 input 直接给（字符串或任意 JSON，按单轮处理）。\n" +
    "expectedOutput 是可选的期望输出，评测器可以拿它当参照；多数对话输入没有标准答案，留空即可。\n" +
    "compressionMode 可选：这条用例用同步还是异步记忆模式（默认异步）；要事后整批改，用 langfuse_set_item_mode。",
  parameters: {
    type: "object",
    properties: {
      datasetId: { type: "string", description: "目标数据集 id" },
      items: {
        type: "array",
        description: "要添加的条目",
        items: {
          type: "object",
          properties: {
            turns: {
              type: "array",
              description: "按轮次的输入（推荐）",
              items: { type: "string" },
            },
            input: { description: "或者直接给输入（字符串 / 任意 JSON，按单轮处理）" },
            expectedOutput: { description: "期望输出，任意 JSON，可省略" },
            metadata: { description: "可选元数据，任意 JSON" },
            compressionMode: {
              type: "string",
              description:
                "可选：这条用例的记忆模式。sync（同步，阻塞式全文压缩）或 async（异步，默认）",
            },
          },
          required: [],
        },
      },
    },
    required: ["datasetId", "items"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { datasetId, items } = args as { datasetId?: string; items?: unknown[] };
    if (!datasetId) return { success: false, output: "", error: "datasetId 必填" };
    if (!Array.isArray(items) || items.length === 0) {
      return { success: false, output: "", error: "items 至少要有一条" };
    }
    return { success: true, output: await callOp("add_dataset_items", { datasetId, items }) };
  },
};

export const langfuseListDatasetItemsTool: ToolDef = {
  name: "langfuse_list_dataset_items",
  description:
    "列出一个数据集里的条目（含 id、状态、记忆模式、轮数、第一轮输入）。\n" +
    "要批量改记忆模式、或核对某个数据集里到底有哪些用例时，先调它拿 itemId。\n" +
    "数据集用 datasetId 或 datasetName（支持部分匹配）指定。",
  parameters: {
    type: "object",
    properties: {
      datasetId: { type: "string", description: "数据集 id（来自 langfuse_list_datasets）" },
      datasetName: { type: "string", description: "或者用数据集名字（支持部分匹配）" },
      limit: { type: "integer", description: "最多列多少条，默认 50，上限 200" },
    },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => ({
    success: true,
    output: await callOp("list_dataset_items", args as Record<string, unknown>),
  }),
};

export const langfuseSetItemModeTool: ToolDef = {
  name: "langfuse_set_item_mode",
  description:
    "设置数据集条目的**记忆模式**（同步 / 异步）。它决定从数据集建会话集时，那些会话用什么上下文策略跑：\n" +
    "  sync（同步）= 全部轮次原文 + 阻塞式全文压缩；越过上下文阈值时本轮立即变短，延迟更高\n" +
    "  async（异步）= 分层注入（热窗口原文 + 冷/热摘要 + 召回）+ 后台压缩；不阻塞当前轮，效果延迟一轮生效\n" +
    "**两种模式只有在长对话（接近上下文上限，约 10 万 token 以上）才有区别**；短用例跑出来会完全一样，" +
    "别指望几条短用例能比出差异。\n" +
    "改法二选一：给 itemIds 精确指定若干条，或给 datasetId 把整个数据集一起改（助手最常用的形态）。\n" +
    "**只影响下一次从数据集建会话集**；已经跑过的会话不会因此改变，要按新模式重跑得重新建一个集。",
  parameters: {
    type: "object",
    properties: {
      mode: { type: "string", description: "sync（同步）或 async（异步）" },
      itemIds: {
        type: "array",
        description: "要改的条目 id（来自 langfuse_list_dataset_items）",
        items: { type: "string" },
      },
      datasetId: { type: "string", description: "或者：整个数据集的条目一起改" },
    },
    required: ["mode"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { mode, itemIds, datasetId } = args as {
      mode?: string;
      itemIds?: unknown;
      datasetId?: string;
    };
    if (mode !== "sync" && mode !== "async") {
      return { success: false, output: "", error: "mode 必须是 sync 或 async" };
    }
    const hasIds = Array.isArray(itemIds) && itemIds.length > 0;
    if (!hasIds && !datasetId) {
      return { success: false, output: "", error: "要么给 itemIds（指定条目），要么给 datasetId（整个数据集）" };
    }
    return { success: true, output: await callOp("set_item_mode", args as Record<string, unknown>) };
  },
};

export const langfuseCreateEvaluatorTool: ToolDef = {
  name: "langfuse_create_evaluator",
  description:
    "新建一个评测器并保存首个版本。两种类型，二选一：\n" +
    "1) type=RULE（**不需要模型，优先用它**）：用 ruleConfig 描述判定条件。\n" +
    "   例：{ field:'output', op:'contains', pattern:'已创建', scoreName:'是否动手做了', dataType:'BOOLEAN' }\n" +
    "   可用 op：contains / not_contains / regex / not_regex / equals / json_schema / is_json / length_lt / length_gt\n" +
    "2) type=LLM_AS_JUDGE（用模型当裁判，会消耗模型调用）：\n" +
    "   promptMessages 是 [{role:'system'|'user', content:'...'}]，用 {{变量}} 引用被评测对象字段；\n" +
    "   outputDefinition 说明要什么类型的分数（NUMERIC 带 minValue/maxValue、BOOLEAN、CATEGORICAL 带 categories）；\n" +
    "   variableMapping 把变量映射到字段（sourceField 取 input / output / metadata / toolCalls）。\n" +
    "   例：promptMessages=[{role:'user',content:'用户请求：{{input}}\\n模型输出：{{output}}\\n\\n请判断输出是否真正完成了请求。'}],\n" +
    "       outputDefinition={dataType:'BOOLEAN'}, variableMapping=[{templateVariable:'input',sourceField:'input'},{templateVariable:'output',sourceField:'output'}]",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "评测器名称，例如「是否真正完成任务」" },
      type: { type: "string", description: "RULE 或 LLM_AS_JUDGE" },
      description: { type: "string", description: "可选说明" },
      ruleConfig: { type: "object", description: "type=RULE 时必填，见上面的算子列表" },
      promptMessages: {
        type: "array",
        description: "type=LLM_AS_JUDGE 时必填",
        items: {
          type: "object",
          properties: { role: { type: "string" }, content: { type: "string" } },
          required: ["role", "content"],
        },
      },
      outputDefinition: { type: "object", description: "type=LLM_AS_JUDGE 时必填" },
      variableMapping: {
        type: "array",
        description: "type=LLM_AS_JUDGE 时按提示词里的变量逐个给出",
        items: {
          type: "object",
          properties: {
            templateVariable: { type: "string" },
            sourceField: { type: "string" },
            jsonSelector: { type: "string" },
          },
          required: ["templateVariable", "sourceField"],
        },
      },
    },
    required: ["name", "type"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const a = args as {
      name?: string;
      type?: string;
      description?: string;
      ruleConfig?: unknown;
      promptMessages?: unknown;
      outputDefinition?: unknown;
      variableMapping?: unknown;
    };
    if (!a.name?.trim()) return { success: false, output: "", error: "name 必填" };
    if (a.type !== "RULE" && a.type !== "LLM_AS_JUDGE") {
      return { success: false, output: "", error: "type 必须是 RULE 或 LLM_AS_JUDGE" };
    }
    if (a.type === "RULE" && !a.ruleConfig) {
      return { success: false, output: "", error: "type=RULE 时必须提供 ruleConfig" };
    }
    if (a.type === "LLM_AS_JUDGE" && (!a.promptMessages || !a.outputDefinition)) {
      return {
        success: false,
        output: "",
        error: "type=LLM_AS_JUDGE 时必须提供 promptMessages 与 outputDefinition",
      };
    }
    return { success: true, output: await callOp("create_evaluator", a as Record<string, unknown>) };
  },
};

export const langfuseCreateTaskTool: ToolDef = {
  name: "langfuse_create_task",
  description:
    "在会话集里新建一个**待执行**的会话（只是创建，不会开始执行 —— 要让用户确认后再用 langfuse_run_task）。\n" +
    "会话集是一组会话的容器（控制台左栏的「会话集」），一次对话是集里的一个会话。\n" +
    "prompt 是发给 Agent 的目标，要写成**可验证的产出**（裁判据此判断是否达成）。\n" +
    "autoContinue 控制自动推进：{ enabled:true, maxIterations:3, timeoutMinutes:15, criteria:'必须给出可运行代码' }。\n" +
    "workspaceRoot 是 Agent 干活的目标目录；留空则用 Langfuse 项目目录（通常你应该问用户要做哪个项目）。\n" +
    "sessionSetId / sessionSetName 指定放进哪个会话集；给名字而集不存在时会新建一个。不给就落在「未归类」。",
  parameters: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "目标，作为第一条用户消息发给 Agent" },
      workspaceRoot: { type: "string", description: "目标工作区绝对路径" },
      sessionSetId: { type: "string", description: "放进哪个会话集（id）" },
      sessionSetName: { type: "string", description: "放进哪个会话集（名字，不存在则新建）" },
      autoContinue: {
        type: "object",
        description: "自动推进配置；不传则只跑一轮",
        properties: {
          enabled: { type: "boolean" },
          maxIterations: { type: "integer" },
          timeoutMinutes: { type: "integer" },
          judgeModel: { type: "string" },
          criteria: { type: "string" },
        },
      },
      evaluatorId: {
        type: "string",
        description: "可选：跑完后自动用这个评测器评测一次",
      },
      scope: { type: "string", description: "可选：评测粒度 turn / generation / both" },
    },
    required: ["prompt"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { prompt } = args as { prompt?: string };
    if (!prompt?.trim()) return { success: false, output: "", error: "prompt 必填" };
    return { success: true, output: await callOp("create_task", args as Record<string, unknown>) };
  },
};

export const langfuseListSessionSetsTool: ToolDef = {
  name: "langfuse_list_session_sets",
  description:
    "列出所有会话集（含各自会话数、完成/失败/未跑的数量、是否评过）。\n" +
    "会话集是控制台的核心容器：一个集 = 一个任务，集里的每个「会话」= 一次对话。\n" +
    "要往某个集导入会话、或对某个集跑评测前，先用它拿到 id。",
  parameters: { type: "object", properties: {}, required: [] },
  requiresApproval: false,
  execute: async () => ({ success: true, output: await callOp("list_session_sets", {}) }),
};

export const langfuseCreateSessionSetTool: ToolDef = {
  name: "langfuse_create_session_set",
  description:
    "新建一个会话集（= 把某个数据集的输入跑一遍的结果）。\n" +
    "**给了 datasetId 或 datasetName 就是主用法**：数据集里每条条目的 input 变成一个会话，" +
    "创建后立刻在后台依次执行（自动推进）。同一个数据集可以跑多组（改了提示词/换了模型之后各跑一次），" +
    "所以集名最好带上版本或时间，不要只写数据集名。\n" +
    "不给数据集时只建一个空集（之后可以 import_sessions 导入已有会话，或 create_task 临时加一个）。",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "会话集名称，例如「登录重构回归 10-16 15:00」" },
      datasetId: { type: "string", description: "用哪个数据集的输入（id）—— 推荐用法" },
      datasetName: { type: "string", description: "或者用数据集名字（支持部分匹配）" },
      description: { type: "string", description: "可选说明" },
      workspaceRoot: { type: "string", description: "可选，整集里 Agent 干活的目标目录" },
      autoContinue: {
        type: "object",
        description: "自动推进配置（整集共用）：{ enabled, maxIterations, timeoutMinutes, criteria }",
      },
      limit: { type: "integer", description: "可选，只跑前 N 条（调试用）" },
    },
    required: ["name"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { name } = args as { name?: string };
    if (!name?.trim()) return { success: false, output: "", error: "name 必填" };
    return { success: true, output: await callOp("create_session_set", args as Record<string, unknown>) };
  },
};

export const langfuseListUdashSessionsTool: ToolDef = {
  name: "langfuse_list_udash_sessions",
  description:
    "列出**可以导入到会话集**的 UDash 会话（含各个项目的，不只是当前项目）。\n" +
    "导入之前先用它找到要导的会话，拿到 sessionId。默认只列还没导入过的；" +
    "想看全部把 onlyUnimported 设为 false。用 query 按标题/项目路径/会话 id 过滤。",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "可选，按标题、项目路径或会话 id 过滤" },
      limit: { type: "integer", description: "最多列多少个，默认 40" },
      onlyUnimported: { type: "boolean", description: "默认 true：只列还没进过任何会话集的" },
    },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => ({ success: true, output: await callOp("list_udash_sessions", args as Record<string, unknown>) }),
};

export const langfuseImportSessionsTool: ToolDef = {
  name: "langfuse_import_sessions",
  description:
    "把已有的 UDash 会话导入会话集（可以选择来自不同项目的会话）。\n" +
    "导入做的事：每个会话成为集里的一个「会话」，并且从会话记录**重建追踪数据**，" +
    "之后就能在追踪栏看它的执行过程、也能对它跑评测。导入的会话状态直接是「已完成」" +
    "（它是已经发生过的对话，不需要再执行），所以导入后一般下一步就是 langfuse_run_session_set_eval。\n" +
    "目标集用 sessionSetId 或 sessionSetName（名字不存在会新建一个）；两个都不给就新建一个集。",
  parameters: {
    type: "object",
    properties: {
      sessionIds: {
        type: "array",
        description: "要导入的 UDash 会话 id（来自 langfuse_list_udash_sessions）",
        items: { type: "string" },
      },
      sessionSetId: { type: "string", description: "导入到哪个会话集（id），可选" },
      sessionSetName: { type: "string", description: "导入到哪个会话集（名字），可选" },
      name: { type: "string", description: "新建会话集时的名字（没给 sessionSetId/Name 时用）" },
      description: { type: "string", description: "新建会话集时的说明" },
    },
    required: ["sessionIds"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { sessionIds } = args as { sessionIds?: unknown };
    if (!Array.isArray(sessionIds) || sessionIds.length === 0) {
      return { success: false, output: "", error: "sessionIds 至少要给一个" };
    }
    return { success: true, output: await callOp("import_sessions", args as Record<string, unknown>) };
  },
};

export const langfuseGetSessionSetTool: ToolDef = {
  name: "langfuse_get_session_set",
  description:
    "看一个会话集的详情：集里每个会话的名称、来源（执行/导入）、状态、轮次、是否评过分，" +
    "以及整集的评分汇总。\n" +
    "这是回答「这个集现在什么情况」「哪个会话有问题」的主要入口。" +
    "要下钻某个会话的执行过程，用它的 sessionId 调 langfuse_get_trace。",
  parameters: {
    type: "object",
    properties: {
      sessionSetId: { type: "string", description: "会话集 id" },
      sessionSetName: { type: "string", description: "或者用名字（支持部分匹配）" },
    },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => ({ success: true, output: await callOp("get_session_set", args as Record<string, unknown>) }),
};

export const langfuseRunSessionSetEvalTool: ToolDef = {
  name: "langfuse_run_session_set_eval",
  description:
    "对**一个会话集里的所有会话**跑一次评测 —— 这就是控制台「评测结果」栏里的「新建评测」。\n" +
    "**每次评测都会留下一条独立记录**（带名字），不会覆盖上一次；之后可以用 " +
    "langfuse_list_evaluations 找到它、用 langfuse_get_evaluation 再看结论。\n" +
    "name 建议写成能认出是哪一次的名字（比如「回归-v2-评测器调整后」）；不给会自动按时间生成一个。\n" +
    "**会真实调用模型**（规则型评测器不调用，LLM 型会），用之前先跟用户确认。\n" +
    "scope：turn（每个问答，最常用）/ generation（每个模型调用）/ session（整段对话一个对象，\n" +
    "适合「会话来自数据集、要跟期望输出比」的场景）/ both。\n" +
    "某个会话没有可评测内容时会跳过并在结果里说明，不会中断整批。",
  parameters: {
    type: "object",
    properties: {
      sessionSetId: { type: "string", description: "会话集 id" },
      sessionSetName: { type: "string", description: "或者用名字（支持部分匹配）" },
      name: { type: "string", description: "这次评测的名字（留在评测记录里）" },
      evaluatorIds: {
        type: "array",
        description: "用哪些评测器（来自 langfuse_list_evaluators）",
        items: { type: "string" },
      },
      scope: { type: "string", description: "turn / generation / session / both，默认 turn" },
    },
    required: ["evaluatorIds"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { evaluatorIds } = args as { evaluatorIds?: unknown };
    if (!Array.isArray(evaluatorIds) || evaluatorIds.length === 0) {
      return { success: false, output: "", error: "evaluatorIds 至少给一个" };
    }
    return { success: true, output: await callOp("run_session_set_eval", args as Record<string, unknown>) };
  },
};

export const langfuseListEvaluationsTool: ToolDef = {
  name: "langfuse_list_evaluations",
  description:
    "列出评测记录（每次评测一条，含名字、所属会话集、状态、分数条数、时间）。\n" +
    "想知道「这个会话集一共评过几次、最近那次叫什么」就用它；要再评一次用 langfuse_run_session_set_eval，" +
    "要看某次的结论用 langfuse_get_evaluation。",
  parameters: {
    type: "object",
    properties: {
      sessionSetId: { type: "string", description: "可选，只看这个会话集的评测" },
      sessionSetName: { type: "string", description: "可选，用名字指定会话集" },
    },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => ({ success: true, output: await callOp("list_evaluations", args as Record<string, unknown>) }),
};

export const langfuseGetEvaluationTool: ToolDef = {
  name: "langfuse_get_evaluation",
  description:
    "看某一次评测的结论：这次评测的整体结论（各分数名的均值/命中率）+ 每个会话各自的结果。\n" +
    "**注意与 langfuse_get_session_set 的区别**：get_session_set 看的是这个集「现在整体什么样」（含所有历史评测），" +
    "get_evaluation 只看指定的那一次 —— 回答「上次那次评测结果如何」应该用这个。",
  parameters: {
    type: "object",
    properties: {
      evaluationId: { type: "string", description: "评测记录 id（来自 langfuse_list_evaluations）" },
      name: { type: "string", description: "或者用评测名字（支持部分匹配）" },
      evaluatorId: { type: "string", description: "可选，只看某个评测器产出的分" },
    },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => ({ success: true, output: await callOp("get_evaluation", args as Record<string, unknown>) }),
};

export const langfuseAssignRunsTool: ToolDef = {
  name: "langfuse_assign_runs",
  description:
    "把已存在的会话（执行记录）归入某个会话集。主要用于收拾「未归类」——" +
    "会话集上线之前跑出来的那些执行，它们不属于任何集。\n" +
    "runIds 来自 langfuse_list_tasks 里标的 id；目标集可以用 id 或名字（名字不存在会新建）。",
  parameters: {
    type: "object",
    properties: {
      runIds: { type: "array", description: "要归入的会话（runId）", items: { type: "string" } },
      sessionSetId: { type: "string", description: "目标会话集 id" },
      sessionSetName: { type: "string", description: "目标会话集名字（不存在则新建）" },
    },
    required: ["runIds"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { runIds } = args as { runIds?: unknown };
    if (!Array.isArray(runIds) || runIds.length === 0) {
      return { success: false, output: "", error: "runIds 至少要给一个" };
    }
    return { success: true, output: await callOp("assign_runs", args as Record<string, unknown>) };
  },
};

export const langfuseRunTaskTool: ToolDef = {
  name: "langfuse_run_task",
  description:
    "开始执行一个已创建的任务。**这是异步的**：调用后会立即返回，任务在后台跑，" +
    "可能耗时几分钟。用它之前先跟用户确认，因为会真实调用模型、产生费用。\n" +
    "要跟进进度，之后用 langfuse_list_tasks 看状态，或 langfuse_get_trace 看执行过程。",
  parameters: {
    type: "object",
    properties: { runId: { type: "string", description: "任务 id（来自 langfuse_list_tasks）" } },
    required: ["runId"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { runId } = args as { runId?: string };
    if (!runId) return { success: false, output: "", error: "runId 必填" };
    return { success: true, output: await callOp("run_task", { runId }) };
  },
};

export const langfuseRunEvalTool: ToolDef = {
  name: "langfuse_run_eval",
  description:
    "对一个会话（已跑过的任务或任意历史对话）执行评测打分。\n" +
    "**会真实调用模型**（规则型评测器不调用，LLM 型会），用之前先跟用户确认。\n" +
    "会话没有追踪数据也能跑 —— 会自动回退到会话记录。\n" +
    "scope：turn（每个问答，最常用）/ generation（每个模型调用）/ both。",
  parameters: {
    type: "object",
    properties: {
      sessionId: { type: "string", description: "被评测的会话 id" },
      evaluatorIds: {
        type: "array",
        description: "用哪些评测器（来自 langfuse_list_evaluators）",
        items: { type: "string" },
      },
      scope: { type: "string", description: "turn / generation / both，默认 turn" },
    },
    required: ["sessionId", "evaluatorIds"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { sessionId, evaluatorIds } = args as { sessionId?: string; evaluatorIds?: string[] };
    if (!sessionId) return { success: false, output: "", error: "sessionId 必填" };
    if (!Array.isArray(evaluatorIds) || evaluatorIds.length === 0) {
      return { success: false, output: "", error: "evaluatorIds 至少给一个" };
    }
    return { success: true, output: await callOp("run_eval", args as Record<string, unknown>) };
  },
};

export const langfuseBackfillSessionTool: ToolDef = {
  name: "langfuse_backfill_session",
  description:
    "为没有追踪数据的会话从 agent-core 的会话记录**重建**追踪数据，之后就能看执行树与画布。\n" +
    "用于追踪采集上线之前就存在的历史对话。重建出来的记录不含真实耗时与 token 用量" +
    "（历史里没有记录，一律留空而不是填估算值），会带 synthesized 标记。",
  parameters: {
    type: "object",
    properties: {
      sessionId: { type: "string", description: "要重建的会话 id（UDash 会话，不是 Langfuse 会话）" },
    },
    required: ["sessionId"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { sessionId } = args as { sessionId?: string };
    if (!sessionId) return { success: false, output: "", error: "sessionId 必填" };
    return { success: true, output: await callOp("backfill_session", { sessionId }) };
  },
};

/** 全部 langfuse 工具，供 MainAgent 注册 */
export const langfuseTools: ToolDef[] = [
  langfuseOverviewTool,
  langfuseListDatasetsTool,
  langfuseCreateDatasetTool,
  langfuseAddDatasetItemsTool,
  // 条目级的记忆模式（同步 / 异步）：列条目、批量改模式
  langfuseListDatasetItemsTool,
  langfuseSetItemModeTool,
  langfuseListEvaluatorsTool,
  langfuseCreateEvaluatorTool,
  langfuseListTasksTool,
  langfuseCreateTaskTool,
  langfuseRunTaskTool,
  langfuseListSessionsTool,
  langfuseGetTraceTool,
  langfuseGetObservationTool,
  langfuseBackfillSessionTool,
  langfuseRunEvalTool,
  langfuseScoreSummaryTool,
  // 会话集（把数据集跑一遍的结果快照）—— 控制台里"任务"那个位置
  langfuseListSessionSetsTool,
  langfuseCreateSessionSetTool,
  langfuseListUdashSessionsTool,
  langfuseImportSessionsTool,
  langfuseGetSessionSetTool,
  langfuseRunSessionSetEvalTool,
  langfuseAssignRunsTool,
  // 评测记录（每次评测一条，带名字）
  langfuseListEvaluationsTool,
  langfuseGetEvaluationTool,
];
