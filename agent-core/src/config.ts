/**
 * UDash Agent Core 配置
 * 可通过环境变量覆盖默认值
 */

import * as path from "node:path";
import * as os from "node:os";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

// ---- 持久化配置（仅 Skills / Rules） ----

/** 配置持久化目录 */
const CONFIG_DIR = process.env.UDASH_CONFIG_DIR ?? path.join(os.homedir(), ".udash");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");
/**
 * 模型凭据单独存一个文件。
 *
 * 为什么不全塞进 config.json：config.json 里都是非敏感设置（Skills/Rules/上下文），
 * 而这里含 API Key。分开存放既能单独收紧权限，也方便用户决定要不要纳入备份/同步。
 */
const LLM_FILE = path.join(CONFIG_DIR, "llm.json");

/** MCP 插件配置项（运行时配置与持久化配置共用同一形状） */
export type McpServerConfigEntry = {
  name: string;
  description: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  autoStart?: boolean;
  enabled?: boolean;
  systemPrompt?: string;
};

/**
 * agent-core 随包携带的 MCP 示例插件目录。
 *
 * 开发态 __dirname 是 agent-core/src、打包态是 resources/agent-core/dist，
 * 两者的上一级都是 agent-core 根目录，所以同一个 `../mcp` 在两种情况下都成立。
 */
const BUNDLED_MCP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "mcp");
const DEMO_SERVER_FILE = path.join(BUNDLED_MCP_DIR, "demo-server.cjs");

/** 仅持久化 Skills、Rules、Debug 等持久化配置（LLM 配置仍由前端 config/set 推送） */
type PersistedConfig = {
  skillsEnabled?: boolean;
  skillsFolderPath?: string;
  skillItems?: Array<{
    folderName: string;
    name: string;
    desc: string;
    when: string;
    scope: "off" | "project" | "global";
    workspaceRoot?: string;
  }>;
  rulesEnabled?: boolean;
  ruleItems?: Array<{
    name: string;
    content: string;
    scope: "off" | "project" | "global";
    workspaceRoot?: string;
  }>;
  mcpServers?: McpServerConfigEntry[];
  contextMaxTokens?: number;
  contextHotWindowTurns?: number;
  /** 联网工具（网页搜索 / 抓取）总开关，默认开启 */
  webEnabled?: boolean;
  /** 思考强度：命令行版与重启后的 agent-core 都要沿用同一个档位 */
  reasoningEffort?: "off" | "low" | "high" | "max";
  /** 单次回复最大输出 token */
  llmMaxTokens?: number;
  /** Debug 配置持久化 */
  debugShowModal?: boolean;
  debugWriteToFile?: boolean;
  debugOutputDir?: string;
};

/**
 * 从 llm.json 载入模型凭据。
 *
 * 优先级：环境变量 > llm.json > 内置默认值。
 * 环境变量排前面，是为了让 CI / 临时切换不被磁盘上的旧值压住。
 */
function loadLlmConfig(): void {
  let saved: { baseUrl?: string; apiKey?: string; model?: string } = {};
  try {
    if (fs.existsSync(LLM_FILE)) {
      // 去掉 BOM：用记事本/PowerShell 写过的 JSON 常带它，JSON.parse 会直接失败
      const raw = fs.readFileSync(LLM_FILE, "utf-8").replace(/^\uFEFF/, "");
      saved = JSON.parse(raw) ?? {};
    }
  } catch {
    // 文件损坏就当没有，继续用环境变量/当前值
    saved = {};
  }

  // 优先级集中在这里定义：环境变量 > llm.json > 当前值（模块加载时来自默认值）
  const baseUrl = process.env.UDASH_LLM_URL ?? saved.baseUrl;
  const apiKey = process.env.UDASH_LLM_KEY ?? saved.apiKey;
  const model = process.env.UDASH_LLM_MODEL ?? saved.model;
  if (baseUrl) config.llm.baseUrl = baseUrl;
  if (apiKey) config.llm.apiKey = apiKey;
  if (model) config.llm.model = model;
}

/**
 * 把当前模型凭据写回 llm.json。
 *
 * 桌面端每次切换模型都会经 config/set 调到这里，于是命令行版启动时读到的
 * 就是用户在 CodeDash 里配好的那一份，不需要再填一遍；agent-core 重启后
 * 也不会退回"默认 baseUrl + 空 key"。
 */
export function saveLlmConfig(): void {
  try {
    if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(
      LLM_FILE,
      JSON.stringify(
        { baseUrl: config.llm.baseUrl, apiKey: config.llm.apiKey, model: config.llm.model },
        null,
        2,
      ),
      "utf-8",
    );
    // 含 API Key：尽量收紧到仅本人可读（POSIX 生效；Windows 上是 no-op）
    try {
      fs.chmodSync(LLM_FILE, 0o600);
    } catch {
      /* 忽略 */
    }
  } catch {
    // 写失败不影响运行
  }
}

/** 从磁盘加载 Skills/Rules 配置 */
export function loadConfig(): void {
  // 模型凭据单独加载：即使没有 config.json 也要生效（命令行版就靠它）
  loadLlmConfig();
  try {
    if (!fs.existsSync(CONFIG_FILE)) return;
    const raw = fs.readFileSync(CONFIG_FILE, "utf-8").replace(/^\uFEFF/, "");
    const saved: PersistedConfig = JSON.parse(raw);
    if (saved.skillsEnabled !== undefined) config.skills.enabled = saved.skillsEnabled;
    if (saved.skillsFolderPath !== undefined) config.skills.folderPath = saved.skillsFolderPath;
    if (saved.skillItems !== undefined && Array.isArray(saved.skillItems)) config.skills.items = saved.skillItems;
    if (saved.rulesEnabled !== undefined) config.rules.enabled = saved.rulesEnabled;
    if (saved.ruleItems !== undefined && Array.isArray(saved.ruleItems)) config.rules.items = saved.ruleItems;
    if (saved.mcpServers !== undefined && Array.isArray(saved.mcpServers)) config.mcp.servers = saved.mcpServers;
    if (saved.contextMaxTokens !== undefined) config.context.maxTokens = saved.contextMaxTokens;
    if (saved.contextHotWindowTurns !== undefined) config.context.hotWindowTurns = saved.contextHotWindowTurns;
    if (saved.webEnabled !== undefined) config.web.enabled = saved.webEnabled;
    if (saved.reasoningEffort !== undefined) config.llm.reasoningEffort = saved.reasoningEffort;
    if (saved.llmMaxTokens !== undefined && Number(saved.llmMaxTokens) > 0) {
      config.llm.maxTokens = Math.floor(Number(saved.llmMaxTokens));
    }
    if (saved.debugShowModal !== undefined) config.debug.showModal = saved.debugShowModal;
    if (saved.debugWriteToFile !== undefined) config.debug.writeToFile = saved.debugWriteToFile;
    if (saved.debugOutputDir !== undefined) config.debug.outputDir = saved.debugOutputDir;
  } catch {
    // 文件损坏或不存在，使用默认值
  }
  // 确保 mcp-admin 始终存在（可被用户禁用，但不可被删除）
  ensureAdminPlugin();
}

/**
 * 确保 mcp-admin 插件始终在配置列表中。
 *
 * 启动时会调用一次；`mcp/config/set` 写回配置之后也会再调一次 —— 否则用户在
 * 设置面板里删掉它就直接消失了，「内置且不可删」的约定并不成立。
 */
export function ensureAdminPlugin(): void {
  const exists = config.mcp.servers.some((s) => s.name === "mcp-admin");
  if (!exists) {
    config.mcp.servers.unshift({
      name: "mcp-admin",
      description: "管理 MCP 插件配置（增删改查）",
      command: "",
      args: [],
      autoStart: false,
      enabled: true,
      systemPrompt: "插件管理工具（mcp-admin），支持列出/添加/更新/删除 MCP 插件配置。使用 mcp_admin_list_servers 查看现有配置，mcp_admin_add_server 添加新插件，mcp_admin_update_server 更新配置，mcp_admin_remove_server 删除插件。",
    });
    // 回写磁盘，使持久化配置保持同步
    saveConfig();
  }
}

/**
 * 构造内置示例 MCP 插件（demo）的默认配置项。
 *
 * 脚本文件不存在时返回 null（比如用户把它删了），此时不注入该插件 —— 免得设置
 * 面板里留下一个永远起不来的条目。
 *
 * command 用 process.execPath：agent-core 开发态跑在 tsx/node 下、打包态由主进程
 * 用 node 启动，两种情况都是 node 本身，所以不需要 ELECTRON_RUN_AS_NODE。
 */
function buildDemoPlugin(): McpServerConfigEntry | null {
  if (!fs.existsSync(DEMO_SERVER_FILE)) return null;
  return {
    name: "demo",
    description: "内置示例插件（echo / now），用于验证 MCP 链路",
    command: process.execPath,
    args: [DEMO_SERVER_FILE],
    autoStart: false,
    enabled: true,
    systemPrompt: "示例插件（demo）。提供 mcp_demo_echo（原样回显传入的 text）与 mcp_demo_now（返回当前时间）两个工具，用来确认 MCP 插件链路可用。",
  };
}

/** 将当前 Skills/Rules 配置持久化到磁盘 */
export function saveConfig(): void {
  try {
    if (!fs.existsSync(CONFIG_DIR)) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }
    const data: PersistedConfig = {
      skillsEnabled: config.skills.enabled,
      skillsFolderPath: config.skills.folderPath,
      skillItems: config.skills.items,
      rulesEnabled: config.rules.enabled,
      ruleItems: config.rules.items,
      mcpServers: config.mcp.servers,
      contextMaxTokens: config.context.maxTokens,
      contextHotWindowTurns: config.context.hotWindowTurns,
      webEnabled: config.web.enabled,
      reasoningEffort: config.llm.reasoningEffort,
      llmMaxTokens: config.llm.maxTokens,
      debugShowModal: config.debug.showModal,
      debugWriteToFile: config.debug.writeToFile,
      debugOutputDir: config.debug.outputDir,
    };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2), "utf-8");
  } catch {
    // 写入失败不影响运行
  }
}

/**
 * 根据模型名称自动检测是否支持视觉多模态。
 * 不匹配任何已知模式时默认视为不支持（安全回退）。
 */
function isVisionModel(model: string): boolean {
  const m = model.toLowerCase();
  const VISION_PATTERNS = [
    /gpt-4o/, /gpt-4-turbo/, /gpt-4-vision/, /gpt-4v/,
    /claude-3/, /claude-3\.5/, /claude-4/,
    /gemini/, /gemma/,
    /qwen-vl/, /qwen2-vl/, /qwen2\.5-vl/,
    /llava/, /cogvlm/, /cogagent/,
    /pixtral/, /llama-3\.2.*vision/, /llama-4/,
    /deepseek-vl/, /deepseek-ocr/,
    /minicpm-v/, /internvl/, /internlm-xcomposer/,
    /glm-4v/, /yi-vision/,
  ];
  return VISION_PATTERNS.some((re) => re.test(m));
}

/** 内置示例插件：脚本缺失时为 null，此时不注入配置项 */
const demoPluginEntry = buildDemoPlugin();

/**
 * 思考强度档位。
 *
 * 取值与 DeepSeek 的 `reasoning_effort` 对齐（low / high / max），
 * 外加 `off` 表示关闭思考模式。官方的 minimal/medium/xhigh 等会映射到这三档，
 * 这里只暴露实际有区别的三档，避免下拉里出现两个行为相同的选项。
 */
export type ReasoningEffort = "off" | "low" | "high" | "max";

export const config = {
  // LLM API 配置 (OpenAI 兼容接口)
  llm: {
    baseUrl: process.env.UDASH_LLM_URL ?? "https://api.openai.com/v1",
    apiKey: process.env.UDASH_LLM_KEY ?? "",
    model: process.env.UDASH_LLM_MODEL ?? "gpt-4o",
    /**
     * 单次回复的最大输出 token。
     *
     * 之前默认 4096，长回答（尤其开了思考模式的）很容易被截断；8192 能覆盖绝大多数情况。
     * 运行时可经 config/set 的 maxTokens 调整，不必重启。
     */
    maxTokens: parseInt(process.env.UDASH_LLM_MAX_TOKENS ?? "8192", 10),
    temperature: parseFloat(process.env.UDASH_LLM_TEMP ?? "0.3"),
    /**
     * 思考强度（DeepSeek 思考模式）。
     *
     *   off              → {"thinking":{"type":"disabled"}}
     *   low / high / max → 开启思考，并带 reasoning_effort
     *
     * 默认 high：与 DeepSeek 服务端默认值一致，不显式设置也不会行为突变。
     * 非 DeepSeek 的服务端若不认这两个字段，client.ts 会去掉它们重试一次。
     */
    reasoningEffort: (process.env.UDASH_REASONING_EFFORT ?? "high") as ReasoningEffort,
    /**
     * 是否支持视觉多模态输入。
     * 优先读取环境变量 UDASH_LLM_VISION=true/false；
     * 未设置时，根据 model 名称自动检测（含 gpt-4o / claude-3 / gemini / qwen-vl 等）。
     * Agent 端可在 config/set 时通过 vision 字段显式覆盖。
     */
    get supportsVision(): boolean {
      const env = process.env.UDASH_LLM_VISION;
      if (env === "true") return true;
      if (env === "false") return false;
      return isVisionModel(this.model);
    },
  },

  // 上下文窗口配置
  context: {
    maxTokens: parseInt(process.env.UDASH_CTX_MAX_TOKENS ?? "128000", 10),
    targetTokens: parseInt(process.env.UDASH_CTX_TARGET_TOKENS ?? "80000", 10),
    hotWindowTurns: parseInt(process.env.UDASH_HOT_TURNS ?? "8", 10),
    warmWindowTurns: parseInt(process.env.UDASH_WARM_TURNS ?? "12", 10),
  },

  // 上下文压缩兜底级联 (异步模式)
  compression: {
    /** 级联触发阈值：80% 开始压缩 Cold，90% 更激进 */
    cascadeWarn: 0.8,
    cascadeAggressive: 0.9,
    /** 各层级压缩目标比例 */
    coldWarnRatio: 0.2,    // 80% 时 Cold → 原大小的 20%
    coldAggressiveRatio: 0.1,  // 90% 时 Cold → 原大小的 10%
    warmFallbackRatio: 0.2,    // Cold 压缩后仍超 → Warm → 20%
    fullFallbackRatio: 0.1,    // 仍然超 → 全文 → 10%
    /** 同步模式：全 Hot 模式下触发阻塞压缩的阈值 */
    syncHotThreshold: 0.9,
    /** 任何压缩都保留最近 N 个 turn */
    preserveLastTurns: 3,
  },

  // 记忆索引配置
  memory: {
    recallTopK: 10,      // recall 返回的最大条目数
    taskCoarseTopK: 5,   // 粗搜返回的任务数
    turnFineTopK: 5,     // 精搜返回的 turn 数
    rrfK: 60,            // RRF 融合常数 k
  },

  // 向量嵌入配置 (用于语义搜索召回)
  embedding: {
    enabled: process.env.UDASH_EMBEDDING_ENABLED === "true",
    baseUrl: process.env.UDASH_EMBEDDING_URL ?? "",
    apiKey: process.env.UDASH_EMBEDDING_KEY ?? "",
    model: process.env.UDASH_EMBEDDING_MODEL ?? "text-embedding-3-small",
  },

  // 本地嵌入模型 (与 embedding.enabled 互斥)
  localEmbedding: {
    enabled: true,
    model: "Xenova/bge-small-zh-v1.5",
    /** HuggingFace 镜像地址，留空则直连 huggingface.co */
    hfMirrorUrl: process.env.UDASH_HF_MIRROR ?? "https://hf-mirror.com",
  },

  // CodeSearch 代码语义搜索
  codeSearch: {
    enabled: true,
    autoIndex: true, // 当 embedding 可用时自动开始索引
  },

  // LLM 任务边界检测 (替代纯启发式规则；默认启用，作为启发式的兜底)
  llmTaskDetection: {
    enabled: true,
    assistantChars: 300,   // 喂给 LLM 的每轮 assistant 消息截断字符数
  },

  // 工具执行配置
  tools: {
    permissionMode: (process.env.UDASH_TOOL_MODE ?? "yolo") as "ask" | "yolo",
    bashTimeoutMs: 30000,
    maxParallelTools: 10,
    maxToolLoops: parseInt(process.env.UDASH_MAX_TOOL_LOOPS ?? "50", 10),
    /** 子Agent 探索最大轮数（可在设置中调整，默认 30） */
    subAgentMaxLoops: 30,
    /** 子Agent 提醒阈值：达到此百分比（×maxLoops）时注入总结提示（默认 80，范围 10-95） */
    subAgentWarnAtPercent: 80,
    /** 子Agent 强制产出偏移：maxLoops - 此值 = 开始不给工具的轮次（默认 1，范围 1-10） */
    subAgentForceAtOffset: 1,
    workspaceRoot: process.cwd(), // 运行时由 index.ts 更新
    // 当 workspaceRoot 只读时（如 Docker 只读挂载），回退到此路径写入文件
    writableRoot: path.join(os.tmpdir(), "udash-writable"),
  },

  /**
   * 联网工具（DeepSeek 网页搜索 / 网页抓取）。
   *
   * 用的是**同一个 DeepSeek API Key**，端点在同一 host 的 /v1/tools/* 下，
   * 所以不需要用户再配一把 key。关掉 enabled 后这些工具不会出现在工具面里，
   * 模型看不到也就不会去调。
   */
  web: {
    /** 默认开启；设置面板可关。关掉后 web_search / web_read_page 整体下架 */
    enabled: true,
    /**
     * 工具接口的根地址。留空时从 llm.baseUrl 推导（去掉结尾的 /v1 再拼 /v1/tools），
     * 这样换了 DeepSeek 代理地址也不用单独再配一次。
     */
    baseUrl: process.env.UDASH_WEB_BASE_URL ?? "",
    /** 搜索默认返回条数（接口允许 1-50） */
    defaultCount: 10,
    /** 单次请求超时 */
    timeoutMs: 20_000,
  },

  // 调试配置
  debug: {
    /** 发送 LLM 请求前，将完整 messages 弹出 Modal */
    showModal: false,
    /** 将完整 messages 写入磁盘文件 */
    writeToFile: false,
    /** 持久化输出目录：非空时，每个会话的 LLM 请求体将写入 {outputDir}/{sessionId}.md */
    outputDir: "",
  },

  // 会话存储
  session: {
    dir: process.env.UDASH_SESSION_DIR ?? "./sessions",
  },

  // 技能 (Skills) 注入
  skills: {
    enabled: false,
    /** Skills 文件夹路径 */
    folderPath: "",
    /** 解析后的技能定义列表 */
    items: [] as Array<{
      folderName: string;
      name: string;
      desc: string;
      when: string;
      /** 主文档文件名（Skill.md / SKILL.md …）；老配置没有时按 Skill.md 处理 */
      docName?: string;
      scope: "off" | "project" | "global";
      /** project scope 时记录所属项目路径 */
      workspaceRoot?: string;
    }>,
  },

  // 规则 (Rules) 注入
  rules: {
    enabled: false,
    items: [] as Array<{
      name: string;
      content: string;
      scope: "off" | "project" | "global";
      /** project scope 时记录所属项目路径 */
      workspaceRoot?: string;
    }>,
  },

  // 提示词覆盖 (前端 Settings → Prompt 面板设置)
  promptOverrides: {} as Record<string, { customValue: string | null }>,

  // MCP 插件
  mcp: {
    servers: [
      {
        name: "mcp-admin",
        description: "管理 MCP 插件配置（增删改查）",
        command: "",  // 内置插件，无需外部进程
        args: [],
        autoStart: false,
        enabled: true,
        systemPrompt: "插件管理工具（mcp-admin），支持列出/添加/更新/删除 MCP 插件配置。使用 mcp_admin_list_servers 查看现有配置，mcp_admin_add_server 添加新插件，mcp_admin_update_server 更新配置，mcp_admin_remove_server 删除插件。",
      },
      // 内置示例插件，让用户开箱就能验证「插件 → 工具 → 模型」是通的
      ...(demoPluginEntry ? [demoPluginEntry] : []),
    ] as McpServerConfigEntry[],
  },
};

/** 判断是否启用了任何 embedding 后端（本地模型 或 远程 API） */
export function isEmbeddingEnabled(): boolean {
  return config.localEmbedding.enabled || config.embedding.enabled;
}

/** 解析文件路径：相对路径基于 workspace 根目录，返回标准化后的绝对路径 */
export function resolvePath(filePath: string): string {
  const normalized = path.normalize(filePath);
  if (path.isAbsolute(normalized)) return normalized;
  return path.normalize(path.resolve(config.tools.workspaceRoot, normalized));
}

/** 将任意路径映射到可写回退根目录下的对应路径，保持相对目录结构 */
export function toWritablePath(originalPath: string): string {
  const absolute = path.isAbsolute(originalPath)
    ? originalPath
    : path.resolve(config.tools.workspaceRoot, originalPath);
  const rel = path.relative(config.tools.workspaceRoot, absolute);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return path.join(config.tools.writableRoot, path.basename(originalPath));
  }
  return path.join(config.tools.writableRoot, rel);
}

/**
 * 检查给定路径是否属于被禁用/关闭的 Skill 目录。
 * 用于阻止 LLM 在 Skill 关闭后仍然尝试读取其文件内容。
 *
 * @returns 若应阻止访问则返回错误消息，否则返回 null 表示放行。
 */
export function checkSkillPathAccess(filePath: string): string | null {
  const skillsRoot = config.skills.folderPath;
  if (!skillsRoot) return null;

  const normalized = path.normalize(filePath);
  const normalizedRoot = path.normalize(skillsRoot);

  // 若非 skills 目录下的路径，直接放行
  if (!normalized.startsWith(normalizedRoot + path.sep) && normalized !== normalizedRoot) {
    return null;
  }

  // Skills 功能全局关闭 → 阻止所有 Skill 文件访问
  if (!config.skills.enabled) {
    return `Skills 功能已全局关闭，无法访问 Skill 文件: ${filePath}`;
  }

  // 提取第一级子目录名，匹配具体 Skill 的 folderName
  const rel = normalized.slice(normalizedRoot.length).replace(/^[\\/]+/, "");
  const folderName = rel.split(path.sep)[0];

  const skill = config.skills.items.find((i) => i.folderName === folderName);
  if (!skill) return null; // 不在已知 Skills 列表中，放行

  // 该 Skill 被设置为"关闭"
  if (skill.scope === "off") {
    return `Skill "${skill.name || folderName}" 已被关闭（scope: off），无法访问其文件`;
  }

  // 该 Skill 仅对特定项目开放，但当前工作目录不匹配
  if (skill.scope === "project" && skill.workspaceRoot) {
    const skillWs = path.normalize(skill.workspaceRoot);
    const currentWs = path.normalize(config.tools.workspaceRoot);
    if (skillWs !== currentWs) {
      return `Skill "${skill.name || folderName}" 仅对项目 ${skill.workspaceRoot} 开放，当前工作目录不匹配`;
    }
  }

  return null; // 放行
}