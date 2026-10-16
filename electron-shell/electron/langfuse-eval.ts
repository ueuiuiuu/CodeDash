/**
 * 评测引擎（运行在 Electron 主进程）
 *
 * 支持两类评测器，与 Langfuse 的领域模型对齐：
 *
 *   1. 规则型（RULE）——纯函数判定。算子集合是封闭的
 *      （包含/不包含/正则/精确匹配/JSON Schema/长度/是否合法 JSON），
 *      不启动沙箱、不执行用户代码。这是刻意的取舍：规则型的需求本质是
 *      "按固定条件判一段文本"，引入 JS/Python 沙箱会把复杂度提高一个数量级，
 *      而收益只是多几种判定方式。
 *
 *   2. LLM 型（LLM_AS_JUDGE）——提示词模板 + 变量映射 + 结构化输出定义，
 *      让模型当裁判。输出的 dataType 支持 NUMERIC / BOOLEAN / CATEGORICAL。
 *
 * 落分沿用 Langfuse 的两个关键约定：
 *   - scoreId 用「runId + 分数名 + 序号」确定性派生（uuid v5），所以重跑同一任务
 *     会命中主键冲突并走 UPDATE —— 幂等，不会产生重复分。
 *   - 模型可见的输出字段叫 `scoreExplanation` 而不是 `reasoning`：思考型模型会把
 *     名为 reasoning 的字段当作自己的草稿通道，常常只填它、把分数丢掉。
 */

import { createHash } from "node:crypto";

import type {
  EvaluatorVersionRow,
  LangfuseDb,
  OutputDefinition,
  PromptMessage,
  RuleConfig,
  ScoreDataType,
  VariableMapping,
} from "./langfuse-db";
import * as repo from "./langfuse-db";
import { chatCompletion, extractJson, withJsonInstruction, type ChatMessage, type LlmConnection } from "./langfuse-llm";

// ============================================================
// 被评测对象
// ============================================================

/** 一次评测的输入：字段名与规则型评测器的 field 取值一一对应 */
/** 评测粒度。turn/generation 是"按步评"，session 是"整段对话评"。 */
export type EvalScope = "turn" | "generation" | "session" | "both";

export type EvalTarget = {
  input: unknown;
  output: unknown;
  metadata: unknown;
  toolCalls: string[] | null;
  name: string | null;
  /**
   * 期望输出。只有"会话来自数据集条目"时才有值 —— 会话集就是从数据集的输入生成的，
   * 所以这层对应是精确的（见 runs.dataset_item_id）。
   *
   * 注意解读方式：挂在 turn 粒度上时，它表示"这一段相对最终期望"，早期轮次被判成
   * 没达成是正常的。要判断"这次对话整体达标了吗"，用 scope="session"。
   */
  expectedOutput?: unknown;
  /** 溯源信息，落分时写入 */
  traceId?: string | null;
  observationId?: string | null;
};

/** 评测产出的一条分数（落库前的形态） */
export type ScoreDraft = {
  name: string;
  dataType: ScoreDataType;
  value?: number | null;
  stringValue?: string | null;
  comment?: string | null;
  metadata?: unknown;
};

/** 一条评测失败记录。批量评测里失败是常态（限流、模型抽风），必须逐条记录而不是中断 */
export type EvalFailure = {
  scoreName: string;
  evaluatorId: string;
  traceId?: string | null;
  observationId?: string | null;
  error: string;
};

// ============================================================
// 确定性 ID（uuid v5）
// ============================================================

/** 固定命名空间。换掉它会让所有历史分数"迁移"成新 ID，等同于全部重算，谨慎修改。 */
const SCORE_NAMESPACE = "6f5a1c2e-6c1e-4a7f-9c2b-1a2f3d4e5f60";

/**
 * uuid v5（SHA-1 派生）。
 *
 * 为什么自己实现而不是装 uuid 包：这个引擎在主进程里跑，为了一个 10 行的函数
 * 往主进程包里塞一个依赖不划算；而且这是唯一需要它的地方。
 */
export function uuidV5(name: string, namespace = SCORE_NAMESPACE): string {
  const nsBytes = Buffer.from(namespace.replace(/-/g, ""), "hex");
  const hash = createHash("sha1").update(nsBytes).update(Buffer.from(name, "utf8")).digest();

  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant

  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 由「本次执行 + 分数名 + 序号」派生分数主键，保证重跑幂等 */
export function deterministicScoreId(runId: string, scoreName: string, index: number): string {
  return uuidV5(`${runId}|${scoreName}|${index}`);
}

// ============================================================
// 取值与格式化
// ============================================================

/** 把任意值转成用于字符串匹配的文本 */
function toMatchText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 取被评测对象的某个字段 */
function fieldValue(target: EvalTarget, field: RuleConfig["field"]): unknown {
  switch (field) {
    case "input":
      return target.input;
    case "output":
      return target.output;
    case "metadata":
      return target.metadata;
    case "toolCalls":
      return target.toolCalls;
    case "name":
      return target.name;
    default:
      return undefined;
  }
}

/** 可迭代的长度（字符串按字符数，数组按元素数，对象按键数） */
function lengthOf(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.length;
  if (typeof value === "object") return Object.keys(value as object).length;
  return String(value).length;
}

/** 解析 JSON 文本；已经是对象就直接返回 */
function asJson(value: unknown): { ok: true; value: unknown } | { ok: false } {
  if (typeof value !== "string") return { ok: true, value };
  try {
    return { ok: true, value: JSON.parse(value) };
  } catch {
    return { ok: false };
  }
}

// ============================================================
// 精简 JSON Schema 校验
// ============================================================

/**
 * 极小的 JSON Schema 子集校验器。
 *
 * 为什么不引 ajv：主进程包里多一个几百 KB 的依赖，只为支持
 * "输出是不是符合这个形状"这一件事。这里覆盖实际会用到的关键字：
 * type / required / properties / items / enum / const / minimum / maximum
 * / minLength / maxLength / minItems / maxItems / additionalProperties。
 *
 * 返回 null 表示通过，否则返回第一条错误信息。
 */
export function validateJsonSchema(value: unknown, schema: unknown, path = "$"): string | null {
  if (!schema || typeof schema !== "object") return null;
  const s = schema as Record<string, unknown>;

  if (typeof s.type === "string") {
    const t = s.type as string;
    const actual = Array.isArray(value)
      ? "array"
      : value === null
        ? "null"
        : typeof value === "number"
          ? Number.isInteger(value)
            ? "integer"
            : "number"
          : typeof value;
    const ok =
      t === actual ||
      (t === "number" && actual === "integer") ||
      (t === "integer" && actual === "integer");
    if (!ok) return `${path} 期望 ${t}，实际是 ${actual}`;
  }

  if (Array.isArray(s.enum) && !s.enum.some((v) => v === value)) {
    return `${path} 不在允许的取值里（${s.enum.map((v) => JSON.stringify(v)).join(", ")}）`;
  }
  if ("const" in s && s.const !== value) {
    return `${path} 必须等于 ${JSON.stringify(s.const)}`;
  }

  if (typeof value === "number") {
    if (typeof s.minimum === "number" && value < s.minimum) return `${path} 小于最小值 ${s.minimum}`;
    if (typeof s.maximum === "number" && value > s.maximum) return `${path} 大于最大值 ${s.maximum}`;
  }

  if (typeof value === "string") {
    if (typeof s.minLength === "number" && value.length < s.minLength) {
      return `${path} 长度小于 ${s.minLength}`;
    }
    if (typeof s.maxLength === "number" && value.length > s.maxLength) {
      return `${path} 长度大于 ${s.maxLength}`;
    }
    if (typeof s.pattern === "string") {
      try {
        if (!new RegExp(s.pattern).test(value)) return `${path} 不匹配模式 ${s.pattern}`;
      } catch {
        return null; // 模式本身写错不算数据错
      }
    }
  }

  if (Array.isArray(value)) {
    if (typeof s.minItems === "number" && value.length < s.minItems) return `${path} 元素少于 ${s.minItems}`;
    if (typeof s.maxItems === "number" && value.length > s.maxItems) return `${path} 元素多于 ${s.maxItems}`;
    if (s.items) {
      for (let i = 0; i < value.length; i++) {
        const err = validateJsonSchema(value[i], s.items, `${path}[${i}]`);
        if (err) return err;
      }
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(s.required)) {
      for (const key of s.required) {
        if (typeof key === "string" && !(key in obj)) return `${path} 缺少必填字段 ${key}`;
      }
    }
    if (s.properties && typeof s.properties === "object") {
      for (const [key, sub] of Object.entries(s.properties as Record<string, unknown>)) {
        if (key in obj) {
          const err = validateJsonSchema(obj[key], sub, `${path}.${key}`);
          if (err) return err;
        }
      }
    }
  }

  return null;
}

// ============================================================
// 规则型评测器
// ============================================================

/**
 * 执行规则型评测器。
 *
 * 命中/未命中的取值语义：BOOLEAN 按 1/0；NUMERIC 用配置的 hitValue/missValue
 * （默认 1/0），这样"关键词出现次数"之类的需求也能表达。
 */
export function evaluateRule(config: RuleConfig, target: EvalTarget): ScoreDraft[] {
  const raw = fieldValue(target, config.field);
  const text = toMatchText(raw);
  const cmp = config.ignoreCase ? text.toLowerCase() : text;
  const pattern = config.ignoreCase ? (config.pattern ?? "").toLowerCase() : (config.pattern ?? "");

  let hit = false;
  let detail = "";

  switch (config.op) {
    case "contains":
      hit = pattern.length > 0 && cmp.includes(pattern);
      detail = hit ? `包含「${config.pattern}」` : `未包含「${config.pattern}」`;
      break;

    case "not_contains":
      hit = pattern.length > 0 && !cmp.includes(pattern);
      detail = hit ? `未包含「${config.pattern}」` : `包含「${config.pattern}」（应避免）`;
      break;

    case "regex":
    case "not_regex": {
      let re: RegExp | null = null;
      try {
        re = new RegExp(config.pattern ?? "", config.ignoreCase ? "i" : "");
      } catch (e) {
        // 正则写错是配置错误，直接抛出，让面板上显示出来而不是静默判成未命中
        throw new Error(`正则表达式不合法：${e instanceof Error ? e.message : String(e)}`);
      }
      const matched = re.test(text);
      hit = config.op === "regex" ? matched : !matched;
      detail = `正则 /${config.pattern}/ ${matched ? "匹配" : "不匹配"}`;
      break;
    }

    case "equals": {
      const left = asJson(raw);
      const right = asJson(config.pattern ?? "");
      if (left.ok && right.ok) {
        // 双方都是 JSON 时按结构化比较，避免键顺序不同导致误判未命中
        hit = stableStringify(left.value) === stableStringify(right.value);
      } else {
        hit = cmp === pattern;
      }
      detail = hit ? "相等" : "不相等";
      break;
    }

    case "json_schema": {
      const parsed = asJson(raw);
      if (!parsed.ok) {
        hit = false;
        detail = "目标不是合法 JSON，无法做 schema 校验";
      } else {
        const err = validateJsonSchema(parsed.value, config.schema ?? {});
        hit = err === null;
        detail = err ?? "符合 schema";
      }
      break;
    }

    case "is_json": {
      hit = asJson(raw).ok;
      detail = hit ? "是合法 JSON" : "不是合法 JSON";
      break;
    }

    case "length_lt":
    case "length_gt": {
      const len = lengthOf(raw);
      const threshold = config.threshold ?? 0;
      if (len === null) {
        hit = false;
        detail = "目标为空，无法比较长度";
      } else {
        hit = config.op === "length_lt" ? len < threshold : len > threshold;
        detail = `长度 ${len} ${config.op === "length_lt" ? "<" : ">"} ${threshold} → ${hit ? "成立" : "不成立"}`;
      }
      break;
    }

    default:
      throw new Error(`未知的规则算子：${String(config.op)}`);
  }

  const comment = [config.comment, detail].filter(Boolean).join(" | ") || null;

  if (config.dataType === "BOOLEAN") {
    return [
      {
        name: config.scoreName,
        dataType: "BOOLEAN",
        value: hit ? 1 : 0,
        comment,
      },
    ];
  }

  if (config.dataType === "NUMERIC") {
    return [
      {
        name: config.scoreName,
        dataType: "NUMERIC",
        value: hit ? (config.hitValue ?? 1) : (config.missValue ?? 0),
        comment,
      },
    ];
  }

  if (config.dataType === "CATEGORICAL") {
    // 规则型只有命中/未命中两种结果，分类分就用"命中"或"未命中"作为类别
    return [
      {
        name: config.scoreName,
        dataType: "CATEGORICAL",
        stringValue: hit ? "命中" : "未命中",
        comment,
      },
    ];
  }

  return [
    {
      name: config.scoreName,
      dataType: "TEXT",
      stringValue: detail,
      comment,
    },
  ];
}

/** 稳定的 JSON 序列化（对象键排序），用于结构化相等比较 */
function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (v: unknown): unknown => {
    if (v === null || typeof v !== "object") return v;
    if (seen.has(v as object)) return "[循环引用]";
    seen.add(v as object);
    if (Array.isArray(v)) return v.map(walk);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(v as object).sort()) {
      out[key] = walk((v as Record<string, unknown>)[key]);
    }
    return out;
  };
  try {
    return JSON.stringify(walk(value));
  } catch {
    return String(value);
  }
}

// ============================================================
// LLM 型评测器
// ============================================================

/** 把 {{变量}} 替换成实际值 */
export function compilePrompt(messages: PromptMessage[], variables: Record<string, string>): ChatMessage[] {
  return messages.map((m) => ({
    role: m.role,
    content: m.content.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_full, name: string) => {
      const v = variables[name];
      return v === undefined ? "" : v;
    }),
  }));
}

/** 模板里声明的变量名 */
export function promptVariableNames(messages: PromptMessage[]): string[] {
  const names = new Set<string>();
  for (const m of messages) {
    for (const match of m.content.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) names.add(match[1]);
  }
  return [...names];
}

/** 按 jsonSelector 取嵌套值（用 . 分隔，支持数组下标） */
function pickBySelector(value: unknown, selector: string | null | undefined): unknown {
  if (!selector) return value;
  const parts = selector.split(".").filter(Boolean);
  let cur: unknown = value;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    const arrayMatch = /^(.*)\[(\d+)\]$/.exec(part);
    if (arrayMatch) {
      const key = arrayMatch[1];
      const idx = Number(arrayMatch[2]);
      const container = key ? (cur as Record<string, unknown>)[key] : cur;
      cur = Array.isArray(container) ? container[idx] : undefined;
      continue;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** 按 variableMapping 从被评测对象抽出模板变量 */
export function extractVariables(
  mapping: VariableMapping[] | null | undefined,
  target: EvalTarget,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of mapping ?? []) {
    const source = (() => {
      switch (m.sourceField) {
        case "input":
          return target.input;
        case "output":
          return target.output;
        case "metadata":
          return target.metadata;
        case "toolCalls":
          return target.toolCalls;
        case "name":
          return target.name;
        case "expectedOutput":
          return target.expectedOutput;
        default:
          return undefined;
      }
    })();
    out[m.templateVariable] = toMatchText(pickBySelector(source, m.jsonSelector));
  }
  return out;
}

/**
 * 由输出定义构造给模型的 JSON Schema。
 *
 * 关键点：模型可见的字段名是 `scoreExplanation` 而不是 `reasoning`。
 * 思考型模型（DeepSeek-R1 / o 系列 / QwQ 等）把 `reasoning` 当成自己的草稿通道，
 * 被要求填 reasoning 时常只填它而把 score 丢掉或填成占位值。
 * 换一个名字就能绕开这个行为，返回后再映射回 { score, reasoning }。
 */
export function buildModelFacingSchema(def: OutputDefinition): {
  schema: Record<string, unknown>;
  hint: string;
} {
  if (def.dataType === "NUMERIC") {
    const min = def.minValue ?? 0;
    const max = def.maxValue ?? 1;
    return {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["score", "scoreExplanation"],
        properties: {
          score: {
            type: "number",
            minimum: min,
            maximum: max,
            description: `评分，取值 ${min} 到 ${max} 之间的数字`,
          },
          scoreExplanation: { type: "string", description: "给出该评分的简要理由" },
        },
      },
      hint: `score 是 ${min} 到 ${max} 之间的数字；scoreExplanation 是理由。`,
    };
  }

  if (def.dataType === "BOOLEAN") {
    return {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["score", "scoreExplanation"],
        properties: {
          score: { type: "boolean", description: "是否满足评测要求" },
          scoreExplanation: { type: "string", description: "给出该判定的简要理由" },
        },
      },
      hint: "score 是 true 或 false；scoreExplanation 是理由。",
    };
  }

  // CATEGORICAL
  const categories = def.categories ?? [];
  const scoreSchema = def.allowMultiple
    ? {
        type: "array",
        items: { type: "string", enum: categories },
        minItems: 0,
        description: "命中的类别（可多选）",
      }
    : { type: "string", enum: categories, description: "命中的类别（单选）" };

  return {
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["score", "scoreExplanation"],
      properties: {
        score: scoreSchema,
        scoreExplanation: { type: "string", description: "给出该分类的简要理由" },
      },
    },
    hint: def.allowMultiple
      ? `score 是从 [${categories.join(", ")}] 中选出的数组（可多选）；scoreExplanation 是理由。`
      : `score 是 [${categories.join(", ")}] 中的一个；scoreExplanation 是理由。`,
  };
}

/** 模型输出 → 分数。BOOLEAN 归一成 1/0；CATEGORICAL 一题可多分。 */
export function normalizeLlmOutput(
  raw: unknown,
  def: OutputDefinition,
  scoreName: string,
): ScoreDraft[] {
  if (!raw || typeof raw !== "object") {
    throw new Error("模型返回的不是对象，无法解析评测结果");
  }
  const obj = raw as Record<string, unknown>;
  const reasoning = typeof obj.scoreExplanation === "string" ? obj.scoreExplanation : null;

  if (def.dataType === "NUMERIC") {
    const n = typeof obj.score === "number" ? obj.score : Number(obj.score);
    if (!Number.isFinite(n)) throw new Error(`模型返回的 score 不是数字：${JSON.stringify(obj.score)}`);
    return [{ name: scoreName, dataType: "NUMERIC", value: n, comment: reasoning }];
  }

  if (def.dataType === "BOOLEAN") {
    const v = obj.score;
    const b = typeof v === "boolean" ? v : v === 1 || v === "1" || v === "true";
    return [{ name: scoreName, dataType: "BOOLEAN", value: b ? 1 : 0, comment: reasoning }];
  }

  // CATEGORICAL
  const categories = new Set(def.categories ?? []);
  const matches = (() => {
    if (Array.isArray(obj.score)) return obj.score.map(String);
    if (typeof obj.score === "string") return [obj.score];
    return [];
  })().filter((c) => categories.size === 0 || categories.has(c));

  if (matches.length === 0) {
    throw new Error(
      `模型返回的分类不在允许的取值里：${JSON.stringify(obj.score)}；允许值 ${[...categories].join(", ")}`,
    );
  }

  return matches.map((value) => ({
    name: scoreName,
    dataType: "CATEGORICAL" as const,
    stringValue: value,
    comment: reasoning,
  }));
}

/** 执行 LLM 型评测器 */
export async function evaluateLlm(
  def: OutputDefinition,
  promptMessages: PromptMessage[],
  variableMapping: VariableMapping[] | null | undefined,
  scoreName: string,
  target: EvalTarget,
  conn: LlmConnection,
  opts: { temperature?: number; maxTokens?: number } = {},
): Promise<ScoreDraft[]> {
  const variables = extractVariables(variableMapping, target);
  const messages = compilePrompt(promptMessages, variables);
  const { schema, hint } = buildModelFacingSchema(def);

  const result = await chatCompletion(
    conn,
    // 加上一句解析失败的兜底要求：部分网关会直接忽略 response_format，
    // 提示词里再讲一遍能显著提高一次成功率。
    withJsonInstruction(messages, hint),
    {
      jsonSchema: { name: "eval_result", schema, description: "评测结论" },
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
    },
  );

  // 走到这里 result.json 已经由 chatCompletion 抠出来了；若服务端忽略了
  // response_format，还可能从纯文本里再抠一次作为兜底。
  let parsed = result.json;
  if (parsed === undefined) parsed = extractJson(result.text);

  return normalizeLlmOutput(parsed, def, scoreName);
}

// ============================================================
// 评测器版本 → 可执行形态
// ============================================================

export type ResolvedEvaluator = {
  evaluatorId: string;
  evaluatorName: string;
  type: "RULE" | "LLM_AS_JUDGE";
  versionId: string;
  version: number;
  ruleConfig: RuleConfig | null;
  promptMessages: PromptMessage[] | null;
  outputDefinition: OutputDefinition | null;
  variableMapping: VariableMapping[] | null;
  /** LLM 型可单独指定模型，为空则用全局评测模型 */
  model: string | null;
};

/**
 * 把评测器的**最新版本**解析成可执行形态。
 * 与 Langfuse 一致：执行时总取最新版本，不做版本回退。
 */
export function resolveEvaluator(db: LangfuseDb, evaluatorId: string): ResolvedEvaluator {
  const evaluator = repo.getEvaluator(db, evaluatorId);
  if (!evaluator) throw new Error(`评测器不存在：${evaluatorId}`);

  const version = repo.getLatestEvaluatorVersion(db, evaluatorId);
  if (!version) throw new Error(`评测器「${evaluator.name}」还没有任何版本，无法执行`);

  const v: EvaluatorVersionRow = version;
  return {
    evaluatorId,
    evaluatorName: evaluator.name,
    type: evaluator.type,
    versionId: v.id,
    version: v.version,
    ruleConfig: repo.json.parse<RuleConfig | null>(v.rule_config, null),
    promptMessages: repo.json.parse<PromptMessage[] | null>(v.prompt_messages, null),
    outputDefinition: repo.json.parse<OutputDefinition | null>(v.output_definition, null),
    variableMapping: repo.json.parse<VariableMapping[] | null>(v.variable_mapping, null),
    model: v.model,
  };
}

/** 校验一个已解析的评测器配置是否完整；返回 null 表示可用 */
export function validateResolvedEvaluator(ev: ResolvedEvaluator): string | null {
  if (ev.type === "RULE") {
    if (!ev.ruleConfig) return "规则型评测器缺少 rule_config";
    if (!ev.ruleConfig.scoreName) return "规则型评测器缺少分数名";
    return null;
  }
  if (!ev.promptMessages || ev.promptMessages.length === 0) {
    return "LLM 型评测器缺少提示词";
  }
  if (!ev.outputDefinition) return "LLM 型评测器缺少输出定义";
  const missing = promptVariableNames(ev.promptMessages).filter(
    (name) => !(ev.variableMapping ?? []).some((m) => m.templateVariable === name),
  );
  if (missing.length > 0) {
    return `提示词里的变量没有映射来源：${missing.join(", ")}`;
  }
  return null;
}

/** 评测器产出的分数名（用于幂等 ID 与聚合展示） */
export function scoreNamesOf(ev: ResolvedEvaluator): string[] {
  if (ev.type === "RULE") return ev.ruleConfig ? [ev.ruleConfig.scoreName] : [];
  if (ev.outputDefinition?.dataType === "CATEGORICAL" && ev.outputDefinition.allowMultiple) {
    // 分类多选会产出多条分数，名称为「分类_类别」的前缀不好预知，统一用评测器名
    return [ev.evaluatorName];
  }
  return [ev.evaluatorName];
}

// ============================================================
// 执行与落分
// ============================================================

export type RunEvaluatorOptions = {
  db: LangfuseDb;
  evaluator: ResolvedEvaluator;
  target: EvalTarget;
  /** 归属的执行记录；用于幂等 ID 与追溯 */
  runId: string;
  sessionId?: string | null;
  connection: LlmConnection;
  /** 数据集条目 id（数据集评测时用） */
  datasetItemId?: string | null;
  temperature?: number;
  maxTokens?: number;
};

/**
 * 在单个被评测对象上跑一个评测器，并把结果写入 scores 表。
 *
 * 返回写入的分数条数。同一次执行重复调用不会产生重复分（确定性 ID）。
 */
export async function runEvaluatorOnTarget(opts: RunEvaluatorOptions): Promise<number> {
  const { db, evaluator: ev, target, runId, connection } = opts;

  const drafts: ScoreDraft[] =
    ev.type === "RULE"
      ? evaluateRule(ev.ruleConfig!, target)
      : await evaluateLlm(
          ev.outputDefinition!,
          ev.promptMessages!,
          ev.variableMapping,
          // LLM 型的分数名用评测器名：一个评测器产出一个语义明确的分数
          ev.evaluatorName,
          target,
          { ...connection, ...(ev.model ? { model: ev.model } : {}) },
          { temperature: opts.temperature, maxTokens: opts.maxTokens },
        );

  drafts.forEach((draft, index) => {
    repo.upsertScore(db, {
      id: deterministicScoreId(runId, `${ev.evaluatorId}:${draft.name}`, index),
      runId,
      sessionId: opts.sessionId ?? null,
      traceId: target.traceId ?? null,
      observationId: target.observationId ?? null,
      datasetItemId: opts.datasetItemId ?? null,
      name: draft.name,
      value: draft.value ?? null,
      stringValue: draft.stringValue ?? null,
      dataType: draft.dataType,
      source: "EVAL",
      comment: draft.comment ?? null,
      metadata: draft.metadata ?? { evaluatorVersion: ev.version },
      evaluatorId: ev.evaluatorId,
      evaluationRuleId: null,
      timestamp: Date.now(),
    });
  });

  return drafts.length;
}

/**
 * 从会话构造被评测对象列表。
 *
 * scope 的语义：
 *   - turn      每个 Turn（= 一条 trace）一个对象：输入是用户消息，输出是该轮的最终回答。
 *               这是"评测 Agent 表现"最自然的粒度。
 *   - generation 每个模型调用一个对象：适合评测"单次生成质量"（比如格式是否规范）。
 *   - both      两者都跑。同一条 trace 会产生两组分数，便于对比。
 */
export function buildTargetsFromSession(
  db: LangfuseDb,
  sessionId: string,
  scope: EvalScope,
): EvalTarget[] {
  const traces = repo.listTraces(db, { sessionId, limit: 1000 });
  const targets: EvalTarget[] = [];

  // 整段对话一个对象：回答"这次对话整体达标了吗"。
  // 输入取最早那轮的输入、输出取最晚那轮 —— 开了自动推进之后，
  // 中间轮次是过程，最终产出才是要判的东西。
  if (scope === "session") {
    if (traces.length === 0) return [];
    const sorted = [...traces].sort((a, b) => a.timestamp - b.timestamp);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    return [
      {
        input: repo.json.parse<unknown>(first.input, null),
        output: repo.json.parse<unknown>(last.output, null),
        metadata: { source: "session-traces", turns: traces.length, sessionId },
        toolCalls: null,
        name: `整段对话（${traces.length} 轮）`,
        traceId: last.id,
      },
    ];
  }

  for (const trace of traces) {
    if (scope === "turn" || scope === "both") {
      targets.push({
        input: repo.json.parse<unknown>(trace.input, null),
        output: repo.json.parse<unknown>(trace.output, null),
        metadata: repo.json.parse<unknown>(trace.metadata, null),
        toolCalls: null,
        name: trace.name,
        traceId: trace.id,
      });
    }

    if (scope === "generation" || scope === "both") {
      const observations = repo.listObservations(db, trace.id);
      for (const obs of observations) {
        // 只评"有输出"的模型调用：没有输出（如纯工具调用）无从判断质量
        if (obs.type !== "GENERATION") continue;
        if (!obs.output) continue;
        targets.push({
          input: repo.json.parse<unknown>(obs.input, null),
          output: repo.json.parse<unknown>(obs.output, null),
          metadata: repo.json.parse<unknown>(obs.metadata, null),
          toolCalls: repo.json.parse<string[] | null>(obs.tool_call_names, null),
          name: obs.name,
          traceId: trace.id,
          observationId: obs.id,
        });
      }
    }
  }

  return targets;
}

export type EvaluateSessionResult = {
  runId: string;
  targetCount: number;
  scoreCount: number;
  failures: EvalFailure[];
};

/**
 * 从 agent-core 的会话历史（`session/history` 返回的 turns）构造被评测对象。
 *
 * 为什么需要这条路径：`buildTargetsFromSession` 依赖 traces 表，而追踪采集是后加的
 * 能力 —— UDASH 里已经存在的大量历史对话没有追踪数据，如果只能评"有 trace 的会话"，
 * 用户会以为评测功能坏了。这条回退路径让**任意历史对话都能立刻被评测**。
 *
 * 与 trace 路径的对应关系（历史里没有 span 结构，只能取近似）：
 *   - 一轮 turn 的第一个 user 消息      → input
 *   - 该轮所有 assistant 文本拼接        → output
 *   - scope=generation 时，每条有内容的 assistant 消息各算一个对象
 */
export function buildTargetsFromHistory(
  history: unknown,
  scope: EvalScope,
): EvalTarget[] {
  if (!Array.isArray(history)) return [];
  const targets: EvalTarget[] = [];

  // 整段对话一个对象（与 trace 路径同义）：输入取首条用户消息、输出取最后一条助手回复。
  // 只有用户消息或只有助手回复的残会话也照样给一个对象 —— 有内容就该能评。
  if (scope === "session") {
    const textsOf = (role: string) =>
      history
        .flatMap((t) =>
          Array.isArray((t as { messages?: unknown })?.messages)
            ? ((t as { messages: Array<Record<string, unknown>> }).messages)
            : [],
        )
        .filter((m) => m?.role === role)
        .map((m) => (typeof m.content === "string" ? m.content : ""))
        .filter(Boolean);
    const firstUser = textsOf("user")[0] ?? null;
    const assistants = textsOf("assistant");
    const lastAssistant = assistants[assistants.length - 1] ?? null;
    if (!firstUser && !lastAssistant) return [];
    return [
      {
        input: firstUser,
        output: lastAssistant,
        metadata: { source: "session-history", turns: history.length },
        toolCalls: null,
        name: `整段对话（${history.length} 轮）`,
        traceId: null,
        observationId: null,
      },
    ];
  }

  history.forEach((rawTurn, turnIndex) => {
    const messages = Array.isArray((rawTurn as { messages?: unknown })?.messages)
      ? ((rawTurn as { messages: Array<Record<string, unknown>> }).messages)
      : [];

    const textOf = (m: Record<string, unknown>): string =>
      typeof m.content === "string" ? m.content : "";

    const userMessages = messages.filter((m) => m?.role === "user").map(textOf).filter(Boolean);
    const assistantMessages = messages
      .filter((m) => m?.role === "assistant")
      .map(textOf)
      .filter(Boolean);

    const input = userMessages[0] ?? null;
    const output = assistantMessages.join("\n\n");

    // 一轮里既没有输入也没有输出（例如只有工具调用的中间态）就没有评测价值
    if (!input && !output) return;

    const metadata = { source: "session-history", turnIndex };

    if (scope === "turn" || scope === "both") {
      targets.push({
        input,
        output,
        metadata,
        toolCalls: null,
        name: `第 ${turnIndex + 1} 轮`,
        // 历史路径没有 traceId；用会话内的稳定标识占位，便于失败定位
        traceId: null,
        observationId: null,
      });
    }

    if (scope === "generation" || scope === "both") {
      const lastUser = userMessages[userMessages.length - 1] ?? input;
      assistantMessages.forEach((text, idx) => {
        targets.push({
          input: lastUser,
          output: text,
          metadata: { ...metadata, assistantIndex: idx },
          toolCalls: null,
          name: `第 ${turnIndex + 1} 轮 · 回复 ${idx + 1}`,
          traceId: null,
          observationId: null,
        });
      });
    }
  });

  return targets;
}

/**
 * 对一次执行批量跑多个评测器。
 *
 * 失败处理：单个"目标 × 评测器"失败只记录在 failures 里继续往下跑。
 * 批量评测里限流、模型抽风是常态，因为一条失败就中断整批会让用户很难用。
 */
export async function evaluateTargets(opts: {
  db: LangfuseDb;
  runId: string;
  sessionId?: string | null;
  datasetItemId?: string | null;
  evaluators: ResolvedEvaluator[];
  targets: EvalTarget[];
  connection: LlmConnection;
  temperature?: number;
  maxTokens?: number;
}): Promise<{ scoreCount: number; failures: EvalFailure[] }> {
  const { db, runId, evaluators, targets, connection } = opts;
  let scoreCount = 0;
  const failures: EvalFailure[] = [];

  for (const target of targets) {
    for (const ev of evaluators) {
      try {
        scoreCount += await runEvaluatorOnTarget({
          db,
          evaluator: ev,
          target,
          runId,
          sessionId: opts.sessionId ?? null,
          datasetItemId: opts.datasetItemId ?? null,
          connection,
          temperature: opts.temperature,
          maxTokens: opts.maxTokens,
        });
      } catch (e) {
        failures.push({
          scoreName: ev.evaluatorName,
          evaluatorId: ev.evaluatorId,
          traceId: target.traceId ?? null,
          observationId: target.observationId ?? null,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }

  return { scoreCount, failures };
}
