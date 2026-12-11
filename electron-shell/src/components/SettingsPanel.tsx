import { useState, useEffect, useRef, useCallback } from "react";
import { agent, type ModelConfig, getModels, saveModels } from "../store/agent";
import RBACSettings from "./RBACSettings";
import { setLocale, registerPack, getCurrentLocale, useT } from "../i18n";
import enUS from "../i18n/en-US";
import {
  testSound,
  testToast,
  testSystemNotification,
  testAll,
  SOUND_TYPES,
  type SoundType,
} from "../utils/notifications";
import {
  PROMPT_DEFS,
  getDefaultOverrides,
  loadPromptOverrides,
  savePromptOverrides,
  type PromptDef,
  type PromptOverride,
  type PromptOverrides,
  type PromptCategory,
} from "../store/prompts";

// ---- 类型定义 ----

type SkillItem = {
  folderName: string;
  name: string;
  desc: string;
  when: string;
  /** 主文档文件名（Skill.md / SKILL.md …）；老配置没有时按 Skill.md 处理 */
  docName?: string;
  scope: "off" | "project" | "global";
  workspaceRoot?: string;
};

type RuleItem = {
  name: string;
  content: string;
  scope: "off" | "project" | "global";
  workspaceRoot?: string;
};

type SavedConfig = {
  permissionMode: "ask" | "yolo";
  maxToolLoops: number;
  infiniteLoops: boolean;
  subAgentMaxLoops: number;
  subAgentWarnAtPercent: number;
  subAgentForceAtOffset: number;
  embeddingEnabled: boolean;
  embeddingUrl: string;
  embeddingKey: string;
  embeddingModel: string;
  localEmbeddingEnabled: boolean;
  codeSearchEnabled: boolean;
  llmTaskDetectionEnabled: boolean;
  /** 联网工具（网页搜索 / 抓取）总开关，默认开启 */
  webEnabled: boolean;
  /** 单次回复的最大输出 token；回答被截断时调大 */
  llmMaxTokens: number;
  llmTaskDetectionAssistantChars: number;
  hotWindowTurns: number;
  warmWindowTurns: number;
  chatRenderWindowSize: number;
  maxMessagesMemory: number;
  maxTokens: number;
  targetTokens: number;
  skillsEnabled: boolean;
  skillsFolderPath: string;
  skillItems: SkillItem[];
  rulesEnabled: boolean;
  ruleItems: RuleItem[];
  theme: string;
  minimapOn: boolean;
  /** 通知：Agent 完成时播放声音提示 */
  soundEnabled: boolean;
  /** 通知：应用内弹窗（右下角滑入） */
  toastEnabled: boolean;
  /** 通知：系统桌面横幅 */
  systemNotificationEnabled: boolean;
  /** 通知：声音类型 */
  soundType: SoundType;
  /** @deprecated 旧键名，兼容用 */
  notificationPopupEnabled?: boolean;
  /** 工具调用输出默认展开 */
  toolOutputExpanded: boolean;
  /** 外观：模式选择器只显示图标（简洁） */
  chatCompactModeSelect: boolean;
  /** 外观：左右分栏气泡布局（用户靠右、助手靠左） */
  chatBubbleLayout: boolean;
  /** 语音识别 (Vosk) 启用 */
  voskEnabled: boolean;
  /** Debug 配置 */
  debugShowModal: boolean;
  debugWriteToFile: boolean;
  debugOutputDir: string;
};

const STORAGE_KEY = "udash_settings";

function loadSaved(): SavedConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return getDefaultSettings();
}

// 纯默认设置（不读 localStorage），Info 项目无 project.json settings 时使用
function getDefaultSettings(): SavedConfig {
  return {
    permissionMode: "ask",
    maxToolLoops: 50,
    infiniteLoops: false,
    subAgentMaxLoops: 30,
    subAgentWarnAtPercent: 80,
    subAgentForceAtOffset: 1,
    embeddingEnabled: false,
    embeddingUrl: "",
    embeddingKey: "",
    embeddingModel: "text-embedding-3-small",
    localEmbeddingEnabled: true,
    codeSearchEnabled: true,
    llmTaskDetectionEnabled: false,
    webEnabled: true,
    llmMaxTokens: 8192,
    llmTaskDetectionAssistantChars: 300,
    hotWindowTurns: 8,
    warmWindowTurns: 12,
    chatRenderWindowSize: 8,
    maxMessagesMemory: 200,
    maxTokens: 128000,
    targetTokens: 80000,
    skillsEnabled: false,
    skillsFolderPath: "",
    skillItems: [],
    rulesEnabled: false,
    ruleItems: [],
    theme: "dark",
    minimapOn: true,
    soundEnabled: true,
    toastEnabled: true,
    systemNotificationEnabled: true,
    soundType: "ding" as SoundType,
    toolOutputExpanded: true,
    chatCompactModeSelect: false,
    chatBubbleLayout: false,
    voskEnabled: false,
    debugShowModal: false,
    debugWriteToFile: false,
    debugOutputDir: "",
  };
}

function saveConfig(cfg: SavedConfig) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

type NavItem = { key: string; label: string; icon: string };

const NAV_ITEMS: NavItem[] = [
  { key: "models",   icon: "⚙", label: "Models" },
  { key: "agent",    icon: "◈", label: "Agent" },
  { key: "memory",   icon: "□", label: "Memory" },
  { key: "context",  icon: "⊞", label: "Context" },
  { key: "embedding",icon: "⊕", label: "Embedding" },
  { key: "skills",   icon: "⚡", label: "Skills" },
  { key: "rules",    icon: "○", label: "Rules" },
  { key: "theme",    icon: "◉", label: "Appearance" },
  { key: "notification", icon: "♫", label: "Notification" },
  { key: "prompt",   icon: "✎", label: "Prompt" },
  { key: "language", icon: "☰", label: "Language" },
  { key: "rbac",     icon: "⚖", label: "RBAC" },
  { key: "plugins",  icon: "⊗", label: "Plugins" },
  { key: "about",    icon: "ⓘ", label: "About" },
];

// ---- Scope 按钮组 ----
const SCOPE_OPTIONS: Array<{ value: SkillItem["scope"]; key: string }> = [
  { value: "off", key: "settings.scope.off" },
  { value: "project", key: "settings.scope.project" },
  { value: "global", key: "settings.scope.global" },
];

function ScopeToggle({
  scope,
  onChange,
}: {
  scope: SkillItem["scope"];
  onChange: (s: SkillItem["scope"]) => void;
}) {
  const t = useT();
  return (
    <div className="scope-toggle">
      {SCOPE_OPTIONS.map((opt) => (
        <button
          key={opt.value}
          className={`scope-btn${scope === opt.value ? " active" : ""}`}
          onClick={() => onChange(opt.value)}
        >
          {t(opt.key)}
        </button>
      ))}
    </div>
  );
}

// ---- Skills 文件夹列表项 ----
function SkillItemRow({
  item,
  onScopeChange,
}: {
  item: SkillItem;
  onScopeChange: (folderName: string, scope: SkillItem["scope"]) => void;
}) {
  return (
    <div className="skill-item-row">
      <div className="skill-item-info">
        <span className="skill-item-name">{item.name}</span>
        <span className="skill-item-folder">{item.folderName}</span>
        {item.desc && <span className="skill-item-desc">{item.desc}</span>}
      </div>
      <ScopeToggle
        scope={item.scope}
        onChange={(s) => onScopeChange(item.folderName, s)}
      />
    </div>
  );
}

// ---- Rule 表单项 ----
function RuleItemRow({
  item,
  index,
  onChange,
  onDelete,
  onScopeChange,
}: {
  item: RuleItem;
  index: number;
  onChange: (index: number, field: "name" | "content", value: string) => void;
  onDelete: (index: number) => void;
  onScopeChange: (index: number, scope: RuleItem["scope"]) => void;
}) {
  const t = useT();
  return (
    <div className="rule-item-row">
      <div className="rule-item-header">
        <input
          type="text"
          className="rule-name-input"
          value={item.name}
          onChange={(e) => onChange(index, "name", e.target.value)}
          placeholder={t("rule.name.placeholder")}
        />
        <ScopeToggle
          scope={item.scope}
          onChange={(s) => onScopeChange(index, s)}
        />
        <button className="rule-item-del" onClick={() => onDelete(index)}>
          {t("common.delete")}
        </button>
      </div>
      <textarea
        className="rule-content-input"
        value={item.content}
        onChange={(e) => onChange(index, "content", e.target.value)}
        placeholder="Rule 内容..."
        rows={4}
      />
    </div>
  );
}

export default function SettingsPanel({ onClose, projectType }: { onClose: () => void; projectType?: string }) {
  const t = useT();
  // ---- 旧设置字段 ----
  const [permissionMode, setPermissionMode] = useState<"ask" | "yolo">("ask");
  const [maxToolLoops, setMaxToolLoops] = useState(50);
  const [subAgentMaxLoops, setSubAgentMaxLoops] = useState(30);
  const [subAgentWarnAtPercent, setSubAgentWarnAtPercent] = useState(80);
  const [subAgentForceAtOffset, setSubAgentForceAtOffset] = useState(1);
  const [infiniteLoops, setInfiniteLoops] = useState(false);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  // Embedding
  const [embeddingEnabled, setEmbeddingEnabled] = useState(false);
  const [embeddingUrl, setEmbeddingUrl] = useState("");
  const [embeddingKey, setEmbeddingKey] = useState("");
  const [embeddingModel, setEmbeddingModel] = useState("");
  const [localEmbeddingEnabled, setLocalEmbeddingEnabled] = useState(false);
  const [codeSearchEnabled, setCodeSearchEnabled] = useState(false);

  // LLM Task Detection
  const [llmTaskDetectionEnabled, setLlmTaskDetectionEnabled] = useState(false);
  /** 联网工具总开关：关掉后 web_search / web_read_page 从工具面整体下架 */
  const [webEnabled, setWebEnabled] = useState(true);
  /** 单次回复的最大输出 token（与上下文窗口 maxTokens 不是一回事） */
  const [llmMaxTokens, setLlmMaxTokens] = useState(8192);
  const [llmTaskDetectionAssistantChars, setLlmTaskDetectionAssistantChars] = useState(300);

  // 上下文窗口
  const [hotWindowTurns, setHotWindowTurns] = useState(8);
  const [warmWindowTurns, setWarmWindowTurns] = useState(12);
  const [chatRenderWindowSize, setChatRenderWindowSize] = useState(8);
  const [maxMessagesMemory, setMaxMessagesMemory] = useState(200);
  const [maxTokens, setMaxTokens] = useState(128000);
  const [targetTokens, setTargetTokens] = useState(80000);

  // 调试
  const [debugShowModal, setDebugShowModal] = useState(false);
  const [debugWriteToFile, setDebugWriteToFile] = useState(false);
  const [debugOutputDir, setDebugOutputDir] = useState("");

  // 自定义模型列表
  const [modelConfigs, setModelConfigs] = useState<ModelConfig[]>([]);

  // Skills
  const [skillsEnabled, setSkillsEnabled] = useState(false);
  const [skillsFolderPath, setSkillsFolderPath] = useState("");
  const [skillItems, setSkillItems] = useState<SkillItem[]>([]);
  const [scanning, setScanning] = useState(false);

  // Rules
  const [rulesEnabled, setRulesEnabled] = useState(false);
  const [ruleItems, setRuleItems] = useState<RuleItem[]>([]);

  // Prompts
  const [promptOverrides, setPromptOverrides] = useState<PromptOverrides>(getDefaultOverrides);
  const [promptEditingKey, setPromptEditingKey] = useState<string | null>(null);
  const [promptEditText, setPromptEditText] = useState("");
  const [promptFilter, setPromptFilter] = useState("");
  const [promptCategory, setPromptCategory] = useState<PromptCategory | "all">("all");

  // 导航
  const [activeNav, setActiveNav] = useState("models");

  // 主题
  const [theme, setTheme] = useState(() => {
    return localStorage.getItem("udash_theme") || "dark";
  });

  // 语言
  const [locale, setLocaleState] = useState(() => {
    return getCurrentLocale();
  });

  // 监听外部语言切换（如其他组件调用 setLocale）
  useEffect(() => {
    const handler = () => setLocaleState(getCurrentLocale());
    window.addEventListener("localechange", handler);
    return () => window.removeEventListener("localechange", handler);
  }, []);

  // 小地图
  const [minimapOn, setMinimapOn] = useState(() => {
    return localStorage.getItem("udash_minimap") !== "off";
  });

  // 通知
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [toastEnabled, setToastEnabled] = useState(true);
  const [systemNotificationEnabled, setSystemNotificationEnabled] = useState(true);
  const [soundType, setSoundType] = useState<SoundType>("ding");
  const [toolOutputExpanded, setToolOutputExpanded] = useState(true);
  /** 外观：模式选择器只显示图标 */
  const [chatCompactModeSelect, setChatCompactModeSelect] = useState(false);
  /** 外观：左右分栏气泡布局 */
  const [chatBubbleLayout, setChatBubbleLayout] = useState(false);
  const [voskEnabled, setVoskEnabled] = useState(false);

  // Vosk 语音识别
  const [voskModelPath, setVoskModelPath] = useState("");
  const [voskModelStatus, setVoskModelStatus] = useState<"checking" | "found" | "not-found" | "error">("checking");
  const [voskStatusMsg, setVoskStatusMsg] = useState("");

  // Vosk 测试录音
  const [voiceTestRecording, setVoiceTestRecording] = useState(false);
  const [voiceTestLoading, setVoiceTestLoading] = useState(false);
  const [voiceTestResult, setVoiceTestResult] = useState("");
  const [voiceTestError, setVoiceTestError] = useState("");
  const voiceTestStreamRef = useRef<MediaStream | null>(null);
  const voiceTestCtxRef = useRef<AudioContext | null>(null);
  const voiceTestRateRef = useRef(0);
  const voiceTestChunksRef = useRef<Float32Array[]>([]);

  // 扫描 debounce timer
  const scanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 当前 workspaceRoot
  const getCurrentWorkspaceRoot = useCallback(() => {
    return agent.getWorkspace();
  }, []);

  useEffect(() => {
    async function loadSettings() {
      let saved: SavedConfig;
      const isInfo = projectType === "info";

      if (isInfo) {
        // Info 项目：从 project.json 读取设置（不读 localStorage，避免跨项目污染）
        const wsRoot = agent.getWorkspace();
        if (wsRoot) {
          try {
            const config = await window.udash.projectReadConfig(wsRoot);
            const projSettings = (config as any)?.settings as Record<string, unknown> | undefined;
            if (projSettings && Object.keys(projSettings).length > 0) {
              saved = { ...getDefaultSettings(), ...projSettings };
            } else {
              saved = getDefaultSettings();
            }
          } catch {
            saved = getDefaultSettings();
          }
        } else {
          saved = getDefaultSettings();
        }
      } else {
        saved = loadSaved();
      }

      setPermissionMode(saved.permissionMode);
      setMaxToolLoops(saved.maxToolLoops ?? 50);
      setSubAgentMaxLoops(saved.subAgentMaxLoops ?? 30);
      setSubAgentWarnAtPercent(saved.subAgentWarnAtPercent ?? 80);
      setSubAgentForceAtOffset(saved.subAgentForceAtOffset ?? 1);
      setInfiniteLoops(saved.infiniteLoops ?? false);
      setEmbeddingEnabled(saved.embeddingEnabled ?? false);
      setEmbeddingUrl(saved.embeddingUrl ?? "");
      setEmbeddingKey(saved.embeddingKey ?? "");
      setEmbeddingModel(saved.embeddingModel ?? "text-embedding-3-small");
      setLocalEmbeddingEnabled(saved.localEmbeddingEnabled ?? false);
      setCodeSearchEnabled(saved.codeSearchEnabled ?? false);
      setLlmTaskDetectionEnabled(saved.llmTaskDetectionEnabled ?? false);
      // 默认开启：老设置里没有这个键时按开处理
      setWebEnabled(saved.webEnabled ?? true);
      setLlmMaxTokens(saved.llmMaxTokens ?? 8192);
      setLlmTaskDetectionAssistantChars(saved.llmTaskDetectionAssistantChars ?? 300);
      setHotWindowTurns(saved.hotWindowTurns ?? 8);
      setWarmWindowTurns(saved.warmWindowTurns ?? 12);
      setChatRenderWindowSize(saved.chatRenderWindowSize ?? 8);
      setMaxMessagesMemory(saved.maxMessagesMemory ?? 200);
      setMaxTokens(saved.maxTokens ?? 128000);
      setTargetTokens(saved.targetTokens ?? 80000);
      setModelConfigs(getModels());
      setSkillsEnabled(saved.skillsEnabled ?? false);
      setSkillsFolderPath(saved.skillsFolderPath ?? "");
      setSkillItems(saved.skillItems ?? []);
      setRulesEnabled(saved.rulesEnabled ?? false);
      setRuleItems(saved.ruleItems ?? []);
      setTheme(saved.theme ?? "dark");
      setMinimapOn(saved.minimapOn ?? true);
      setSoundEnabled(saved.soundEnabled ?? true);
      setToastEnabled(saved.toastEnabled ?? saved.notificationPopupEnabled ?? true);
      setSystemNotificationEnabled(saved.systemNotificationEnabled ?? true);
      setSoundType(saved.soundType ?? "ding");
      setToolOutputExpanded(saved.toolOutputExpanded !== false);
      // 外观开关同时回写 localStorage：聊天面板直接读它，避免 project.json 与 localStorage 不一致
      setChatCompactModeSelect(saved.chatCompactModeSelect === true);
      setChatBubbleLayout(saved.chatBubbleLayout === true);
      try {
        localStorage.setItem("udash_chat_compact_mode", saved.chatCompactModeSelect === true ? "1" : "0");
        localStorage.setItem("udash_chat_bubble_layout", saved.chatBubbleLayout === true ? "1" : "0");
      } catch {
        /* localStorage 不可用时忽略 */
      }
      setVoskEnabled(saved.voskEnabled === true);
      setDebugShowModal(saved.debugShowModal ?? false);
      setDebugWriteToFile(saved.debugWriteToFile ?? false);
      setDebugOutputDir(saved.debugOutputDir ?? "");
      setPromptOverrides(loadPromptOverrides());

      // 非 Info 项目：把 localStorage 的 theme/minimap 同步到 DOM
      if (!isInfo) {
        document.documentElement.setAttribute("data-theme", saved.theme || "dark");
        localStorage.setItem("udash_theme", saved.theme || "dark");
        localStorage.setItem("udash_minimap", saved.minimapOn !== false ? "on" : "off");
        window.dispatchEvent(new CustomEvent("udash-minimap-change"));
      }
    }
    loadSettings();
  }, []);

  // Vosk 模型检测
  useEffect(() => {
    setVoskModelStatus("checking");
    window.udash.sttCheckModel().then((r) => {
      setVoskModelPath(r.modelPath || "");
      setVoskModelStatus(r.available ? "found" : "not-found");
    }).catch(() => {
      setVoskModelStatus("error");
      setVoskStatusMsg("无法检测模型状态");
    });
  }, []);

  // ---- Vosk 测试录音工具函数 ——————————————————————————————

  function bufferToBase64(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  /** Float32Array → 16kHz Int16 PCM → base64 */
  function pcmToBase64(samples: Float32Array, srcRate: number): string {
    if (srcRate === 16000) {
      const i16 = new Int16Array(samples.length);
      for (let i = 0; i < samples.length; i++) {
        i16[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)));
      }
      return bufferToBase64(i16.buffer);
    }
    const ratio = srcRate / 16000;
    const outLen = Math.floor(samples.length / ratio);
    const i16 = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const srcIdx = i * ratio;
      const i0 = Math.floor(srcIdx);
      const i1 = Math.min(i0 + 1, samples.length - 1);
      const frac = srcIdx - i0;
      const val = samples[i0] * (1 - frac) + samples[i1] * frac;
      i16[i] = Math.max(-32768, Math.min(32767, Math.round(val * 32768)));
    }
    return bufferToBase64(i16.buffer);
  }

  const startTestRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceTestStreamRef.current = stream;
      const ctx = new AudioContext();
      voiceTestCtxRef.current = ctx;
      voiceTestRateRef.current = ctx.sampleRate;
      voiceTestChunksRef.current = [];
      setVoiceTestResult("");
      setVoiceTestError("");

      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (e) => {
        voiceTestChunksRef.current.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      source.connect(processor);
      processor.connect(ctx.destination);

      setVoiceTestRecording(true);
    } catch (e: any) {
      setVoiceTestError("无法访问麦克风: " + e.message);
    }
  }, []);

  const stopTestRecording = useCallback(async () => {
    const chunks = voiceTestChunksRef.current;
    const rate = voiceTestRateRef.current;

    voiceTestStreamRef.current?.getTracks().forEach((t) => t.stop());
    voiceTestCtxRef.current?.close();
    voiceTestStreamRef.current = null;
    voiceTestCtxRef.current = null;
    setVoiceTestRecording(false);

    if (chunks.length === 0) {
      setVoiceTestError("未捕获到音频数据，请确认麦克风权限已授予");
      return;
    }

    let totalLen = 0;
    for (const c of chunks) totalLen += c.length;
    const merged = new Float32Array(totalLen);
    let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.length; }

    setVoiceTestLoading(true);
    try {
      const b64 = pcmToBase64(merged, rate);
      const result = await window.udash.sttRecognize(b64);
      if (result.success && result.text) {
        setVoiceTestResult(result.text);
      } else {
        setVoiceTestError(result.error || "识别失败（无结果）");
      }
    } catch (e: any) {
      setVoiceTestError("STT 错误: " + (e.message || String(e)));
    } finally {
      setVoiceTestLoading(false);
    }
  }, []);

  // ---- Skills 扫描 ----
  const doScanSkills = useCallback(async (folderPath: string) => {
    if (!folderPath) {
      setSkillItems([]);
      return;
    }
    setScanning(true);
    try {
      const result = (await agent.request("skills/scan", { folderPath })) as {
        error?: string;
        skills?: Array<{
          folderName: string;
          name: string;
          desc: string;
          when: string;
          docName: string;
        }>;
      };
      if (result.error) {
        setStatus("Skills scan failed: " + result.error);
        return;
      }
      const scanned = result.skills ?? [];
      // 合并已有 scope：保留之前设置过的 scope，新扫描到的默认 "off"
      setSkillItems((prev) => {
        const prevMap = new Map(prev.map((p) => [p.folderName, p.scope]));
        const wsRoot = getCurrentWorkspaceRoot();
        return scanned.map((s) => ({
          folderName: s.folderName,
          name: s.name,
          desc: s.desc,
          when: s.when,
          // 记住真实文件名：注入给模型的路径要用它，不能假定是 Skill.md
          docName: s.docName,
          scope: prevMap.get(s.folderName) ?? "off",
          workspaceRoot: prevMap.get(s.folderName) ? (prev.find((p) => p.folderName === s.folderName)?.workspaceRoot) : undefined,
        }));
      });
    } catch (e) {
      setStatus("Skills scan error: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setScanning(false);
    }
  }, [getCurrentWorkspaceRoot]);

  // 当 skillsFolderPath 变化时，debounce 扫描（跳过首次挂载，由初始加载触发）
  const isFirstMount = useRef(true);
  useEffect(() => {
    if (isFirstMount.current) {
      isFirstMount.current = false;
      return;
    }
    if (scanTimerRef.current) clearTimeout(scanTimerRef.current);
    if (!skillsFolderPath) {
      return;
    }
    scanTimerRef.current = setTimeout(() => {
      doScanSkills(skillsFolderPath);
    }, 500);
    return () => {
      if (scanTimerRef.current) clearTimeout(scanTimerRef.current);
    };
  }, [skillsFolderPath, doScanSkills]);

  // 初始加载后扫描（如果已有路径）
  useEffect(() => {
    if (skillsFolderPath && skillItems.length > 0) {
      // 已有保存的扫描结果，不重复扫描
      return;
    }
    if (skillsFolderPath) {
      doScanSkills(skillsFolderPath);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleBrowse() {
    try {
      const folder = await window.udash.openFolder();
      if (folder) {
        setSkillsFolderPath(folder);
      }
    } catch (e) {
      setStatus("Browse failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  // ---- Skills scope 变更 ----
  function handleSkillScopeChange(folderName: string, scope: SkillItem["scope"]) {
    const wsRoot = getCurrentWorkspaceRoot();
    setSkillItems((prev) =>
      prev.map((item) =>
        item.folderName === folderName
          ? { ...item, scope, workspaceRoot: scope === "project" ? wsRoot : item.workspaceRoot }
          : item,
      ),
    );
  }

  // ---- Rules 变更 ----
  function handleRuleFieldChange(index: number, field: "name" | "content", value: string) {
    setRuleItems((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  }

  function handleRuleScopeChange(index: number, scope: RuleItem["scope"]) {
    const wsRoot = getCurrentWorkspaceRoot();
    setRuleItems((prev) => {
      const next = [...prev];
      next[index] = {
        ...next[index],
        scope,
        workspaceRoot: scope === "project" ? wsRoot : next[index].workspaceRoot,
      };
      return next;
    });
  }

  function handleAddRule() {
    const wsRoot = getCurrentWorkspaceRoot();
    setRuleItems((prev) => [
      ...prev,
      { name: "", content: "", scope: "off", workspaceRoot: wsRoot },
    ]);
  }

  function handleDeleteRule(index: number) {
    setRuleItems((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSave() {
    setSaving(true);
    setStatus("");

    const wsRoot = getCurrentWorkspaceRoot();

    const cfg: SavedConfig = {
      permissionMode,
      maxToolLoops,
      infiniteLoops,
      subAgentMaxLoops,
      subAgentWarnAtPercent,
      subAgentForceAtOffset,
      embeddingEnabled,
      embeddingUrl,
      embeddingKey,
      embeddingModel,
      localEmbeddingEnabled,
      codeSearchEnabled,
      llmTaskDetectionEnabled,
      webEnabled,
      llmMaxTokens,
      llmTaskDetectionAssistantChars,
      hotWindowTurns,
      warmWindowTurns,
      chatRenderWindowSize,
      maxMessagesMemory,
      maxTokens,
      targetTokens,
      skillsEnabled,
      skillsFolderPath,
      skillItems,
      rulesEnabled,
      ruleItems,
      theme,
      minimapOn,
      soundEnabled,
      toastEnabled,
      systemNotificationEnabled,
      soundType,
      toolOutputExpanded,
      chatCompactModeSelect,
      chatBubbleLayout,
      voskEnabled,
      debugShowModal,
      debugWriteToFile,
      debugOutputDir,
    };

    // 推送到 agent-core
    try {
      await agent.request("config/set", {
        permissionMode,
        maxToolLoops: infiniteLoops ? -1 : maxToolLoops,
        subAgentMaxLoops,
        subAgentWarnAtPercent,
        subAgentForceAtOffset,
        embeddingEnabled,
        embeddingUrl,
        embeddingKey,
        embeddingModel,
        localEmbeddingEnabled,
        codeSearchEnabled,
        llmTaskDetectionEnabled,
        webEnabled,
        llmMaxTokens,
        llmTaskDetectionAssistantChars,
        hotWindowTurns,
        warmWindowTurns,
        maxTokens,
        targetTokens,
        skillsEnabled,
        skillsFolderPath,
        skillItems: skillItems.map((item) => ({
          ...item,
          // 确保 project scope 的 item 记录当前 workspaceRoot
          workspaceRoot: item.scope === "project" ? wsRoot : item.workspaceRoot,
        })),
        rulesEnabled,
        ruleItems: ruleItems.map((item) => ({
          ...item,
          workspaceRoot: item.scope === "project" ? wsRoot : item.workspaceRoot,
        })),
        promptOverrides,
        debugShowModal,
        debugWriteToFile,
        debugOutputDir,
      });
    } catch (e) {
      setStatus("agent-core config/set failed: " + (e instanceof Error ? e.message : String(e)));
      setSaving(false);
      return;
    }

    // 仅非 Info 项目写入 localStorage（Info 项目设置存 project.json）
    if (projectType !== "info") {
      saveConfig(cfg);
    }
    saveModels(modelConfigs);
    savePromptOverrides(promptOverrides);

    // Info 项目：将设置同步写入项目目录的 .udash/project.json
    if (projectType === "info" && wsRoot) {
      try {
        const existing = await window.udash.projectReadConfig(wsRoot);
        await window.udash.projectWriteConfig(wsRoot, {
          type: (existing?.type as string) ?? "info",
          metadata: existing?.metadata as Record<string, unknown> | undefined,
          settings: cfg as unknown as Record<string, unknown>,
        });
      } catch {
        // 项目配置写入失败不影响主流程
      }
    }

    setStatus("Saved");
    // 通知 ChatPanel 重新读取纯前端设置（如 chatRenderWindowSize）
    window.dispatchEvent(new CustomEvent("udash-settings-saved"));
    setSaving(false);
  }

  // ESC 关闭（Monaco 编辑器内不拦截，让编辑器自己处理 Find Widget 等）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const target = e.target as HTMLElement;
        if (target?.closest?.(".monaco-editor")) return;
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // ---- 右侧内容区 ----
  const renderContent = () => {
    switch (activeNav) {
      case "models":
        return (
          <div className="settings-content-section">
            <h3>{t("models.title")}</h3>
            <p className="settings-note">
              {t("models.desc")}
            </p>
            {modelConfigs.map((mc, i) => (
              <div key={i} className="model-config-row">
                <div className="model-config-fields">
                  <input
                    type="text"
                    value={mc.name}
                    onChange={(e) => {
                      const next = [...modelConfigs];
                      next[i] = { ...next[i], name: e.target.value };
                      setModelConfigs(next);
                    }}
                    placeholder={t("models.name.placeholder")}
                  />
                  <input
                    type="text"
                    value={mc.baseUrl}
                    onChange={(e) => {
                      const next = [...modelConfigs];
                      next[i] = { ...next[i], baseUrl: e.target.value };
                      setModelConfigs(next);
                    }}
                    placeholder="Base URL"
                  />
                  <input
                    type="password"
                    value={mc.apiKey}
                    onChange={(e) => {
                      const next = [...modelConfigs];
                      next[i] = { ...next[i], apiKey: e.target.value };
                      setModelConfigs(next);
                    }}
                    placeholder="API Key"
                  />
                </div>
                <button
                  className="model-config-del"
                  onClick={() => setModelConfigs(modelConfigs.filter((_, idx) => idx !== i))}
                >
                  {t("common.delete")}
                </button>
              </div>
            ))}
            <button
              className="model-config-add"
              onClick={() => setModelConfigs([...modelConfigs, { name: "", baseUrl: "", apiKey: "" }])}
            >
              {t("models.add")}
            </button>
          </div>
        );

      case "agent":
        return (
          <div className="settings-content-section">
            <h3>Agent</h3>
            <label className="settings-field">
              <span>Tool Permission</span>
              <select value={permissionMode} onChange={(e) => setPermissionMode(e.target.value as "ask" | "yolo")}>
                <option value="ask">Ask (confirm each tool)</option>
                <option value="yolo">YOLO (auto-approve)</option>
              </select>
            </label>
            <label className="settings-field">
              <span>Max Tool Loops</span>
              <div className="settings-inline">
                <label className="inline-check">
                  <input
                    type="checkbox"
                    checked={infiniteLoops}
                    onChange={(e) => setInfiniteLoops(e.target.checked)}
                  />
                  <span>Unlimited</span>
                </label>
                {!infiniteLoops && (
                  <input
                    type="number"
                    value={maxToolLoops}
                    onChange={(e) => setMaxToolLoops(Math.max(1, parseInt(e.target.value) || 1))}
                    min={1}
                    max={9999}
                    placeholder="50"
                  />
                )}
              </div>
              <span className="field-hint">
                {infiniteLoops
                  ? t("agent.hint.unlimited")
                  : t("agent.hint.limited")}
              </span>
            </label>

            <label className="settings-field">
              <span>SubAgent Max Rounds</span>
              <input
                type="number"
                value={subAgentMaxLoops}
                onChange={(e) => setSubAgentMaxLoops(Math.max(5, parseInt(e.target.value) || 5))}
                min={5}
                max={500}
                placeholder="30"
              />
              <span className="field-hint">
                {t("agent.hint.subAgentMaxLoops")}
              </span>
            </label>

            <label className="settings-field">
              <span>Warn At (%)</span>
              <input
                type="number"
                value={subAgentWarnAtPercent}
                onChange={(e) => setSubAgentWarnAtPercent(Math.max(10, Math.min(95, parseInt(e.target.value) || 80)))}
                min={10}
                max={95}
                placeholder="80"
              />
              <span className="field-hint">
                {t("agent.hint.warnAt", {
                  n: Math.floor(subAgentMaxLoops * subAgentWarnAtPercent / 100),
                  max: subAgentMaxLoops,
                  pct: subAgentWarnAtPercent,
                })}
              </span>
            </label>

            <label className="settings-field">
              <span>Force Offset (rounds)</span>
              <input
                type="number"
                value={subAgentForceAtOffset}
                onChange={(e) => setSubAgentForceAtOffset(Math.max(1, Math.min(10, parseInt(e.target.value) || 1)))}
                min={1}
                max={10}
                placeholder="1"
              />
              <span className="field-hint">
                {t("agent.hint.forceOffset", {
                  n: subAgentMaxLoops - subAgentForceAtOffset,
                  max: subAgentMaxLoops,
                  offset: subAgentForceAtOffset,
                })}
              </span>
            </label>

            <div className="settings-divider" />

            <label className="settings-field">
              <span>{t("agent.webAccess")}</span>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={webEnabled}
                  onChange={(e) => setWebEnabled(e.target.checked)}
                />
                <span>{t("common.enable")}</span>
              </label>
              <span className="field-hint">{t("agent.hint.webAccess")}</span>
            </label>

            <label className="settings-field">
              <span>{t("agent.llmMaxTokens")}</span>
              <input
                type="number"
                value={llmMaxTokens}
                onChange={(e) => setLlmMaxTokens(Math.max(256, parseInt(e.target.value) || 8192))}
                min={256}
                max={131072}
                step={256}
                placeholder="8192"
              />
              <span className="field-hint">{t("agent.hint.llmMaxTokens")}</span>
            </label>
          </div>
        );

      case "memory":
        return (
          <div className="settings-content-section">
            <h3>{t("memory.title")}</h3>
            <label className="settings-field">
              <span>LLM Task Boundary Detection</span>
              <label className="inline-check">
                <input type="checkbox" checked={llmTaskDetectionEnabled} onChange={(e) => setLlmTaskDetectionEnabled(e.target.checked)} />
                <span>Enable</span>
              </label>
              <span className="field-hint">{t("memory.hint.taskDetection")}</span>
            </label>
            {llmTaskDetectionEnabled && (
              <label className="settings-field">
                <span>Assistant Preview Length</span>
                <input
                  type="number"
                  value={llmTaskDetectionAssistantChars}
                  onChange={(e) => setLlmTaskDetectionAssistantChars(Math.max(0, parseInt(e.target.value) || 0))}
                  min={0}
                  max={10000}
                  placeholder="300"
                  />
                </label>
            )}
          </div>
        );

      case "context":
        return (
          <div className="settings-content-section">
            <h3>{t("context.title")}</h3>
            <p className="settings-note">{t("context.desc")}</p>
            <label className="settings-field">
              <span>{t("context.hotWindow")}</span>
              <input type="number" min={1} max={50} value={hotWindowTurns} onChange={(e) => setHotWindowTurns(Number(e.target.value))} />
              <span className="field-hint">{t("context.hint.hotWindow")}</span>
            </label>
            <label className="settings-field">
              <span>{t("context.warmWindow")}</span>
              <input type="number" min={0} max={100} value={warmWindowTurns} onChange={(e) => setWarmWindowTurns(Number(e.target.value))} />
              <span className="field-hint">{t("context.hint.warmWindow")}</span>
            </label>
            <div className="settings-divider" />
            <label className="settings-field">
              <span>{t("context.renderWindow")}</span>
              <input type="number" min={4} max={50} value={chatRenderWindowSize} onChange={(e) => setChatRenderWindowSize(Number(e.target.value))} />
              <span className="field-hint">{t("context.hint.renderWindow")}</span>
            </label>
            <div className="settings-divider" />
            <label className="settings-field">
              <span>{t("context.maxMessagesMemory")}</span>
              <input type="number" min={50} max={2000} step={50} value={maxMessagesMemory} onChange={(e) => setMaxMessagesMemory(Number(e.target.value))} />
              <span className="field-hint">{t("context.hint.maxMessagesMemory")}</span>
            </label>
            <div className="settings-divider" />
            <label className="settings-field">
              <span>{t("context.debugShowModal")}</span>
              <input type="checkbox" checked={debugShowModal} onChange={(e) => setDebugShowModal(e.target.checked)} />
              <span className="field-hint">{t("context.hint.debugShowModal")}</span>
            </label>
            <label className="settings-field">
              <span>{t("context.debugWriteToFile")}</span>
              <input type="checkbox" checked={debugWriteToFile} onChange={(e) => setDebugWriteToFile(e.target.checked)} />
              <span className="field-hint">{t("context.hint.debugWriteToFile")}</span>
            </label>
            <label className="settings-field">
              <span>{t("context.debugOutputDir")}</span>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="text" value={debugOutputDir} onChange={(e) => setDebugOutputDir(e.target.value)} placeholder="C:\path\to\output" style={{ flex: 1 }} />
                <button type="button" onClick={async () => {
                  const result = await window.udash.openFolder?.();
                  if (result) setDebugOutputDir(result);
                }}>...</button>
              </div>
              <span className="field-hint">{t("context.hint.debugOutputDir")}</span>
            </label>
            <label className="settings-field">
              <span>{t("context.maxTokens")}</span>
              <input type="number" min={1000} step={1000} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))} />
              <span className="field-hint">{t("context.hint.maxTokens")}</span>
            </label>
            <label className="settings-field">
              <span>{t("context.targetTokens")}</span>
              <input type="number" min={1000} step={1000} value={targetTokens} onChange={(e) => setTargetTokens(Number(e.target.value))} />
              <span className="field-hint">{t("context.hint.targetTokens")}</span>
            </label>
          </div>
        );

      case "embedding":
        return (
          <div className="settings-content-section">
            <h3>Embedding</h3>
            <label className="settings-field">
              <span>{t("embedding.local")}</span>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={localEmbeddingEnabled}
                  onChange={(e) => {
                    setLocalEmbeddingEnabled(e.target.checked);
                    if (e.target.checked) setEmbeddingEnabled(false);
                  }}
                />
                <span>Enable</span>
              </label>
              <span className="field-hint">
                {t("embedding.hint.local")}
              </span>
            </label>

            <div className="settings-divider" />

            <label className="settings-field">
              <span>{t("embedding.remote")}</span>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={embeddingEnabled}
                  disabled={localEmbeddingEnabled}
                  onChange={(e) => {
                    setEmbeddingEnabled(e.target.checked);
                    if (e.target.checked) setLocalEmbeddingEnabled(false);
                  }}
                />
                <span>Enable</span>
              </label>
              <span className="field-hint">{t("embedding.hint.remote")}</span>
            </label>
            {embeddingEnabled && !localEmbeddingEnabled && (
              <>
                <label className="settings-field">
                  <span>Base URL</span>
                  <input type="text" value={embeddingUrl} onChange={(e) => setEmbeddingUrl(e.target.value)} placeholder={t("embedding.baseUrl.placeholder")} />
                </label>
                <label className="settings-field">
                  <span>API Key</span>
                  <input type="password" value={embeddingKey} onChange={(e) => setEmbeddingKey(e.target.value)} placeholder={t("embedding.apiKey.placeholder")} />
                </label>
                <label className="settings-field">
                  <span>Model</span>
                  <input type="text" value={embeddingModel} onChange={(e) => setEmbeddingModel(e.target.value)} placeholder="text-embedding-3-small" />
                </label>
              </>
            )}

            <div className="settings-divider" />

            <label className="settings-field">
              <span>{t("embedding.codeSearch")}</span>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={codeSearchEnabled}
                  disabled={!embeddingEnabled && !localEmbeddingEnabled}
                  onChange={(e) => setCodeSearchEnabled(e.target.checked)}
                />
                <span>Enable</span>
              </label>
              <span className="field-hint">
                {t("embedding.hint.codeSearch")}
              </span>
            </label>
          </div>
        );

      case "skills":
        return (
          <div className="settings-content-section">
            <h3>{t("skills.title")}</h3>
            <p className="settings-note">
              {t("skills.desc")}
            </p>
            <label className="settings-field">
              <span>{t("skills.enable")}</span>
              <label className="inline-check">
                <input type="checkbox" checked={skillsEnabled} onChange={(e) => setSkillsEnabled(e.target.checked)} />
                <span>{t("common.enable")}</span>
              </label>
            </label>
            <label className="settings-field">
              <span>{t("skills.folderPath")}</span>
              <div className="folder-path-row">
                <input
                  type="text"
                  value={skillsFolderPath}
                  onChange={(e) => setSkillsFolderPath(e.target.value)}
                  placeholder={t("skills.folderPath.placeholder")}
                />
                <button className="browse-btn" onClick={handleBrowse}>
                  {t("common.browse")}
                </button>
              </div>
            </label>
            {scanning && <span className="field-hint">{t("common.scanning")}</span>}
            {!scanning && skillItems.length > 0 && (
              <div className="skill-list">
                <div className="skill-list-header">
                  <span>{t("skills.scanned", { n: skillItems.length })}</span>
                </div>
                {skillItems.map((item) => (
                  <SkillItemRow
                    key={item.folderName}
                    item={item}
                    onScopeChange={handleSkillScopeChange}
                  />
                ))}
              </div>
            )}
            {!scanning && skillsFolderPath && skillItems.length === 0 && (
              <span className="field-hint">{t("skills.notFound")}</span>
            )}
          </div>
        );

      case "rules":
        return (
          <div className="settings-content-section">
            <h3>{t("rules.title")}</h3>
            <p className="settings-note">
              {t("rules.desc")}
            </p>
            <label className="settings-field">
              <span>{t("rules.enable")}</span>
              <label className="inline-check">
                <input type="checkbox" checked={rulesEnabled} onChange={(e) => setRulesEnabled(e.target.checked)} />
                <span>{t("common.enable")}</span>
              </label>
            </label>
            <div className="rule-list">
              {ruleItems.map((item, i) => (
                <RuleItemRow
                  key={i}
                  item={item}
                  index={i}
                  onChange={handleRuleFieldChange}
                  onDelete={handleDeleteRule}
                  onScopeChange={handleRuleScopeChange}
                />
              ))}
            </div>
            <button className="model-config-add" onClick={handleAddRule}>
              {t("rules.add")}
            </button>
          </div>
        );

      case "theme":
        return (
          <div className="settings-content-section">
            <h3>{t("theme.title")}</h3>
            <p className="settings-note">{t("theme.desc")}</p>
            <div className="theme-options">
              {([
                { key: "dark", labelKey: "theme.dark", descKey: "theme.dark.desc" },
                { key: "light", labelKey: "theme.light", descKey: "theme.light.desc" },
                { key: "yellow", labelKey: "theme.yellow", descKey: "theme.yellow.desc" },
                { key: "green", labelKey: "theme.green", descKey: "theme.green.desc" },
              ] as const).map((th) => (
                <button
                  key={th.key}
                  className={`theme-option${theme === th.key ? " active" : ""}`}
                  onClick={() => {
                    setTheme(th.key);
                    document.documentElement.setAttribute("data-theme", th.key);
                    if (projectType !== "info") {
                      localStorage.setItem("udash_theme", th.key);
                    }
                  }}
                >
                  <span className="theme-option-swatch" data-theme={th.key} />
                  <span className="theme-option-label">{t(th.labelKey)}</span>
                  <span className="theme-option-desc">{t(th.descKey)}</span>
                </button>
              ))}
            </div>
            <h3 style={{marginTop: 16}}>{t("theme.editor")}</h3>
            <label className="inline-check" style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer"}}>
              <input
                type="checkbox"
                checked={minimapOn}
                onChange={(e) => {
                  setMinimapOn(e.target.checked);
                  if (projectType !== "info") {
                    localStorage.setItem("udash_minimap", e.target.checked ? "on" : "off");
                  }
                  window.dispatchEvent(new CustomEvent("udash-minimap-change"));
                }}
              />
              <span>{t("theme.minimap")}</span>
            </label>
            <label className="inline-check" style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer", marginTop: 8}}>
              <input
                type="checkbox"
                checked={toolOutputExpanded}
                onChange={(e) => {
                  setToolOutputExpanded(e.target.checked);
                  localStorage.setItem("udash_tool_output_expanded", e.target.checked ? "1" : "0");
                  window.dispatchEvent(new CustomEvent("udash-setting-change"));
                }}
              />
              <span>{t("theme.toolOutputExpanded")}</span>
            </label>

            <label className="inline-check" style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer", marginTop: 8}}>
              <input
                type="checkbox"
                checked={chatCompactModeSelect}
                onChange={(e) => {
                  setChatCompactModeSelect(e.target.checked);
                  localStorage.setItem("udash_chat_compact_mode", e.target.checked ? "1" : "0");
                  window.dispatchEvent(new CustomEvent("udash-setting-change"));
                }}
              />
              <span>{t("theme.chatCompactModeSelect")}</span>
            </label>
            <label className="inline-check" style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer", marginTop: 8}}>
              <input
                type="checkbox"
                checked={chatBubbleLayout}
                onChange={(e) => {
                  setChatBubbleLayout(e.target.checked);
                  localStorage.setItem("udash_chat_bubble_layout", e.target.checked ? "1" : "0");
                  window.dispatchEvent(new CustomEvent("udash-setting-change"));
                }}
              />
              <span>{t("theme.chatBubbleLayout")}</span>
            </label>
            <p className="settings-note" style={{ marginTop: 8 }}>
              {t("theme.chatAppearanceHint")}
            </p>
          </div>
        );

      case "notification":
        return (
          <div className="settings-content-section">
            <h3>{t("notification.title")}</h3>
            <p className="settings-note">
              {t("notification.desc")}
            </p>

            {/* Notification layer toggles */}
            <div style={{ marginBottom: 20 }}>
              <label className="inline-check" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: 10 }}>
                <input type="checkbox" checked={toastEnabled} onChange={(e) => setToastEnabled(e.target.checked)} />
                <span>{t("notification.toast")}</span>
              </label>
              <label className="inline-check" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: 10 }}>
                <input type="checkbox" checked={systemNotificationEnabled} onChange={(e) => setSystemNotificationEnabled(e.target.checked)} />
                <span>{t("notification.system")}</span>
              </label>
              <label className="inline-check" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                <input type="checkbox" checked={soundEnabled} onChange={(e) => setSoundEnabled(e.target.checked)} />
                <span>{t("notification.sound")}</span>
              </label>
            </div>

            {/* Sound selection + test */}
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 16, marginBottom: 20 }}>
              <p className="settings-note" style={{ marginBottom: 10, fontWeight: 600 }}>{t("notification.soundType")}</p>
              {SOUND_TYPES.map((st) => (
                <label
                  key={st.id}
                  className="inline-check"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    cursor: "pointer",
                    marginBottom: 8,
                    opacity: soundEnabled ? 1 : 0.4,
                    pointerEvents: soundEnabled ? "auto" : "none",
                  }}
                >
                  <input
                    type="radio"
                    name="soundType"
                    checked={soundType === st.id}
                    onChange={() => setSoundType(st.id)}
                  />
                  <span style={{ minWidth: 50 }}>{t(`notification.sound.${st.id}`)}</span>
                  <span style={{ fontSize: 11, color: "var(--fg-dim)", flex: 1 }}>{t(`notification.sound.${st.id}.desc`)}</span>
                  <button
                    className="tb-btn"
                    style={{ fontSize: 11, padding: "2px 10px" }}
                    onClick={(e) => { e.preventDefault(); testSound(st.id); }}
                  >
                    {t("common.test")}
                  </button>
                </label>
              ))}
            </div>

            {/* Test buttons */}
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 16 }}>
              <p className="settings-note" style={{ marginBottom: 12 }}>
                {t("notification.test.desc")}
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="tb-btn" onClick={() => testToast()}>{t("notification.test.toast")}</button>
                <button className="tb-btn" onClick={() => testSystemNotification()}>{t("notification.test.system")}</button>
                <button className="tb-btn" onClick={() => testAll()}>{t("notification.test.all")}</button>
              </div>
            </div>

            {/* Vosk 语音识别设置 */}
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 16, marginTop: 16 }}>
              <label className="inline-check" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: 10 }}>
                <input
                  type="checkbox"
                  checked={voskEnabled}
                  onChange={(e) => setVoskEnabled(e.target.checked)}
                />
                <span style={{ fontWeight: 600 }}>{t("vosk.title")}</span>
              </label>
              {voskEnabled && (<>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
                <span style={{
                  display: "inline-block", width: 8, height: 8, borderRadius: "50%",
                  background: voskModelStatus === "found" ? "#22c55e" : voskModelStatus === "checking" ? "#f59e0b" : "#ef4444",
                }} />
                <span style={{ fontSize: 12, color: "var(--fg-dim)" }}>
                  {voskModelStatus === "checking" ? t("vosk.checking") :
                   voskModelStatus === "found" ? t("vosk.found") :
                   voskModelStatus === "error" ? voskStatusMsg : t("vosk.notFound")}
                </span>
                {voskModelStatus === "found" && (
                  <span style={{ fontSize: 11, color: "var(--fg-dim)", marginLeft: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 200 }}>
                    ({voskModelPath})
                  </span>
                )}
              </div>
              <p className="settings-note" style={{ marginBottom: 8 }}>
                {t("vosk.downloadHint")}
              </p>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  type="text"
                  value={voskModelPath}
                  onChange={(e) => setVoskModelPath(e.target.value)}
                  placeholder="vosk-model-small-cn-0.22"
                  style={{
                    flex: 1, padding: "4px 8px", fontSize: 12,
                    background: "var(--bg)", color: "var(--fg)",
                    border: "1px solid var(--border)", borderRadius: 4,
                  }}
                />
                <button className="tb-btn" style={{ fontSize: 11 }} onClick={async () => {
                  const dir = await window.udash.sttOpenModelFolder();
                  if (dir) setVoskModelPath(dir);
                }}>
                  {t("common.browse")}
                </button>
                <button className="tb-btn" style={{ fontSize: 11 }} onClick={async () => {
                  setVoskStatusMsg("");
                  setVoskModelStatus("checking");
                  const r = await window.udash.sttSetModelPath(voskModelPath);
                  if (r.success) {
                    const check = await window.udash.sttCheckModel();
                    setVoskModelPath(check.modelPath || voskModelPath);
                    setVoskModelStatus(check.available ? "found" : "not-found");
                  } else {
                    setVoskModelStatus("error");
                    setVoskStatusMsg(r.error || "Failed");
                  }
                }}>
                  {t("common.apply")}
                </button>
              </div>
              <p style={{ fontSize: 10, color: "var(--fg-dim)", marginTop: 8 }}>
                {t("vosk.downloadUrl")}
                <a href="https://alphacephei.com/vosk/models" target="_blank" style={{ color: "var(--accent)" }}>
                  alphacephei.com/vosk/models
                </a>
              </p>
              {/* Test recognition */}
              <div style={{ marginTop: 12, borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                  {voiceTestRecording ? (
                    <button
                      className="tb-btn"
                      style={{ fontSize: 11, background: "#ef4444", color: "#fff" }}
                      onClick={stopTestRecording}
                    >
                      {t("vosk.stopRecording")}
                    </button>
                  ) : voiceTestLoading ? (
                    <span style={{ fontSize: 11, color: "var(--fg-dim)" }}>{t("vosk.recognizing")}</span>
                  ) : (
                    <button className="tb-btn" style={{ fontSize: 11 }} onClick={startTestRecording}>
                      {t("vosk.test")}
                    </button>
                  )}
                  {voiceTestRecording && (
                    <span style={{ fontSize: 11, color: "#ef4444" }}>{t("vosk.recording")}</span>
                  )}
                </div>
                {voiceTestError && (
                  <div style={{ fontSize: 11, color: "#ef4444", marginBottom: 4 }}>
                    {voiceTestError}
                    <button
                      className="tb-btn"
                      style={{ fontSize: 10, marginLeft: 6 }}
                      onClick={() => setVoiceTestError("")}
                    >
                       {t("common.clear")}
                    </button>
                  </div>
                )}
                {voiceTestResult && (
                  <div style={{
                    fontSize: 12, color: "var(--fg)", padding: "4px 8px",
                    background: "var(--bg)", border: "1px solid var(--border)",
                    borderRadius: 4, marginBottom: 4,
                  }}>
                    {t("vosk.result", { text: voiceTestResult })}
                  </div>
                )}
              </div>
            </>)}
            </div>
          </div>
        );

      case "prompt":
        return renderPromptSection();

      case "rbac":
        return <RBACSettings />;

      case "language":
        return (
          <div className="settings-content-section">
            <h3>{t("language.title")}</h3>
            <p className="settings-note">{t("language.desc")}</p>
            <div className="theme-options">
              {([
                { key: "zh-CN", labelKey: "language.zh-CN", descKey: "language.zh-CN.desc" },
                { key: "en-US", labelKey: "language.en-US", descKey: "language.en-US.desc" },
              ] as const).map((lang) => (
                <button
                  key={lang.key}
                  className={`theme-option${locale === lang.key ? " active" : ""}`}
                  onClick={() => {
                    setLocaleState(lang.key);
                    if (lang.key === "en-US") {
                      registerPack(enUS);
                    }
                    setLocale(lang.key);
                  }}
                >
                  <span className="theme-option-label">{t(lang.labelKey)}</span>
                  <span className="theme-option-desc">{t(lang.descKey)}</span>
                </button>
              ))}
            </div>
          </div>
        );

      case "plugins":
        return <PluginsSettings />;

      case "about":
        return (
          <div className="settings-content-section">
            <h3>{t("about.title")}</h3>
            <p className="settings-note">{t("about.desc")}</p>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 16 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span style={{ fontWeight: 600, minWidth: 80 }}>{t("about.version")}</span>
                <span>0.2.0</span>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span style={{ fontWeight: 600, minWidth: 80 }}>GitHub</span>
                <a href="https://github.com/ueuiuiuu" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>
                  github.com/ueuiuiuu
                </a>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span style={{ fontWeight: 600, minWidth: 80 }}>{t("about.website")}</span>
                <a href="https://ueuiuiuu.github.io/ueui/codedash/" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>
                  ueuiuiuu.github.io/ueui/codedash
                </a>
              </div>
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  function PluginsSettings() {
    const t2 = useT();
    const [runningPlugins, setRunningPlugins] = useState<Array<{ name: string; description: string; toolCount: number }>>([]);
    const [mcpServers, setMcpServers] = useState<Array<{ name: string; description: string; command: string; args: string[]; autoStart?: boolean; enabled?: boolean; systemPrompt?: string }>>([]);
    const [timeoutMs, setTimeoutMs] = useState(900000);
    const [loading, setLoading] = useState(true);
    const [status, setStatus] = useState("");
    const [editingIndex, setEditingIndex] = useState<number | null>(null);
    const [editForm, setEditForm] = useState<{ name: string; description: string; command: string; args: string; systemPrompt: string; autoStart: boolean; enabled: boolean }>({
      name: "", description: "", command: "", args: "", systemPrompt: "", autoStart: false, enabled: true,
    });

    const PLUGIN_COLORS = [
      "#4A90D9","#E06C75","#56B6C2","#C678DD","#E5C07B",
      "#98C379","#D19A66","#61AFEF","#7EC8E3","#BE5046",
      "#5B8DEF","#F78C6C","#82AAFF","#C3E88D","#FF5370",
      "#89DDFF","#A9B0B7","#F07178","#FFCB6B","#B2CCD6",
    ];

    const getPluginColor = useCallback((name: string): string => {
      if (!name) return "#666";
      let hash = 0;
      for (let i = 0; i < name.length; i++) { hash = ((hash << 5) - hash) + name.charCodeAt(i); hash |= 0; }
      return PLUGIN_COLORS[Math.abs(hash) % PLUGIN_COLORS.length];
    }, []);

    const isPluginRunning = useCallback((name: string): boolean => {
      return runningPlugins.some(p => p.name === name);
    }, [runningPlugins]);

    const getPluginToolCount = useCallback((name: string): number => {
      const plugin = runningPlugins.find(p => p.name === name);
      return plugin?.toolCount ?? 0;
    }, [runningPlugins]);

    useEffect(() => {
      async function load() {
        try {
          const [runningRes, timeoutRes, pluginsRes] = await Promise.all([
            agent.request("mcp/running", {}),
            agent.request("mcp/timeout/get", {}),
            agent.request("mcp/plugins", {}),
          ]);
          setRunningPlugins((runningRes as any)?.plugins ?? []);
          setTimeoutMs((timeoutRes as any)?.timeoutMs ?? 900000);
          setMcpServers((pluginsRes as any)?.plugins ?? []);
        } catch { /* agent-core not ready */ }
        setLoading(false);
      }
      load();
    }, []);

    const handleStopPlugin = async (name: string) => {
      try {
        await agent.request("mcp/stop", { name });
        setRunningPlugins((prev) => prev.filter((p) => p.name !== name));
        setStatus(t2("plugins.status.stopped", { name }));
      } catch (e: any) {
        setStatus(t2("plugins.status.stopFailed", { msg: e.message || String(e) }));
      }
    };

    const handleTimeoutChange = async (val: string) => {
      let ms: number;
      switch (val) {
        case "0": ms = 0; break;
        case "300000": ms = 300000; break;
        case "900000": ms = 900000; break;
        case "1800000": ms = 1800000; break;
        case "3600000": ms = 3600000; break;
        default: ms = 900000;
      }
      setTimeoutMs(ms);
      try { await agent.request("mcp/timeout/set", { timeoutMs: ms }); } catch {}
    };

    const handleSaveServers = async () => {
      try {
        // 后端会把内置的 mcp-admin 补回来，所以用响应里的列表回写本地状态
        const res = (await agent.request("mcp/config/set", { servers: mcpServers })) as any;
        if (Array.isArray(res?.plugins)) setMcpServers(res.plugins);
        setStatus(t2("plugins.status.saved"));
      } catch (e: any) {
        setStatus(t2("plugins.status.saveFailed", { msg: e.message || String(e) }));
      }
    };

    const openEdit = (i: number) => {
      const srv = mcpServers[i];
      setEditForm({
        name: srv.name, description: srv.description, command: srv.command,
        args: srv.args.join(" "), systemPrompt: srv.systemPrompt || "",
        autoStart: srv.autoStart ?? false, enabled: srv.enabled ?? true,
      });
      setEditingIndex(i);
    };

    const openAdd = () => {
      setEditForm({ name: "", description: "", command: "", args: "", systemPrompt: "", autoStart: false, enabled: true });
      setEditingIndex(-1);
    };

    const saveEdit = () => {
      const argsArr = editForm.args ? editForm.args.split(/\s+/).filter(Boolean) : [];
      const plugin = { name: editForm.name, description: editForm.description, command: editForm.command, args: argsArr, autoStart: editForm.autoStart, enabled: editForm.enabled, systemPrompt: editForm.systemPrompt || undefined };
      if (editingIndex === -1) {
        setMcpServers((prev) => [...prev, plugin]);
      } else if (editingIndex !== null) {
        setMcpServers((prev) => { const next = [...prev]; next[editingIndex] = plugin; return next; });
      }
      setEditingIndex(null);
    };

    const [deleteConfirmIndex, setDeleteConfirmIndex] = useState<number | null>(null);
    const handleDelete = () => {
      if (editingIndex === null || editingIndex === -1) return;
      setDeleteConfirmIndex(editingIndex);
    };

    const confirmDelete = () => {
      if (deleteConfirmIndex === null || deleteConfirmIndex === -1) { setDeleteConfirmIndex(null); return; }
      setMcpServers((prev) => prev.filter((_, idx) => idx !== deleteConfirmIndex));
      setDeleteConfirmIndex(null);
      setEditingIndex(null);
    };

    const cancelDelete = () => setDeleteConfirmIndex(null);
    const closeEdit = () => setEditingIndex(null);

    if (loading) return <div className="settings-content-section"><span className="field-hint">Loading...</span></div>;

    return (
      <div className="settings-content-section">
        <div className="plugins-top-info">
          <span className="plugins-info-icon">&#x1F9E9;</span>
          <span className="plugins-info-text">
            {runningPlugins.length > 0
              ? t2("plugins.running", { count: runningPlugins.length })
              : t2("plugins.noRunning")}
          </span>
        </div>
        <div className="plugin-icon-grid">
          {mcpServers.map((srv, i) => {
            const running = isPluginRunning(srv.name);
            const color = getPluginColor(srv.name);
            const firstLetter = srv.name ? srv.name[0].toUpperCase() : "?";
            return (
              <button key={i} className={`plugin-icon-card${running ? " running" : ""}`} onClick={() => openEdit(i)} title={srv.description || srv.name}>
                <div className="plugin-icon-avatar" style={{ background: color }}>
                  <span className="plugin-icon-letter">{firstLetter}</span>
                  {running && <span className="plugin-icon-dot" />}
                  {running && <span className="plugin-icon-badge">{getPluginToolCount(srv.name)}</span>}
                </div>
                <span className="plugin-icon-name">{srv.name || t2("plugins.unnamed")}</span>
                {srv.description && <span className="plugin-icon-desc">{srv.description}</span>}
              </button>
            );
          })}
          <button className="plugin-icon-card plugin-icon-add" onClick={openAdd}>
            <div className="plugin-icon-avatar plugin-icon-add-avatar">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            </div>
            <span className="plugin-icon-name">添加插件</span>
            <span className="plugin-icon-desc">配置新 MCP 插件</span>
          </button>
        </div>
        <div className="plugins-controls-bar">
          <div className="plugins-timeout-group">
            <label className="plugins-timeout-label">空闲超时</label>
            <select value={String(timeoutMs)} onChange={(e) => handleTimeoutChange(e.target.value)} className="plugins-timeout-select">
              <option value="300000">{t2("plugins.idle5min")}</option>
              <option value="900000">{t2("plugins.idle15min")}</option>
              <option value="1800000">{t2("plugins.idle30min")}</option>
              <option value="3600000">{t2("plugins.idle1hour")}</option>
              <option value="0">{t2("plugins.idleNever")}</option>
            </select>
          </div>
          <div className="plugins-action-group">
            <button className="plugins-save-btn" onClick={handleSaveServers}>{t2("plugins.saveConfig")}</button>
            <button className="plugins-stop-all-btn" onClick={async () => {
              for (const p of runningPlugins) { await handleStopPlugin(p.name); }
            }} title={t2("plugins.stopAll")}>{t2("plugins.stopAll")}</button>
            {status && <span className="plugins-status-text">{status}</span>}
          </div>
        </div>
        {editingIndex !== null && (
          <div className="plugin-modal-overlay" onClick={closeEdit}>
            <div className="plugin-modal" onClick={(e) => e.stopPropagation()}>
              <div className="plugin-modal-header">
                <h3 className="plugin-modal-title">
                  {editingIndex === -1 ? (
                    <><span className="plugin-modal-title-icon">＋</span> {t2("plugins.addTitle")}</>
                  ) : (
                    <><span className="plugin-modal-title-icon">✎</span> {t2("plugins.editTitle")}</>
                  )}
                </h3>
                <button className="plugin-modal-close" onClick={closeEdit}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
              <div className="plugin-modal-body">
                <div className="plugin-form-row">
                  <div className="plugin-form-field" style={{ flex: 1 }}>
                    <label>{t2("plugins.field.name")}</label>
                    <input type="text" value={editForm.name} onChange={(e) => setEditForm(f => ({...f, name: e.target.value}))} placeholder={t2("plugins.field.namePlaceholder")} autoFocus />
                    <span className="field-hint">{t2("plugins.field.nameHint")}</span>
                  </div>
                  <div className="plugin-form-field" style={{ flexShrink: 0 }}>
                    <label>{t2("plugins.field.enabled")}</label>
                    <label className="plugin-switch">
                      <input type="checkbox" checked={editForm.enabled} onChange={(e) => setEditForm(f => ({...f, enabled: e.target.checked}))} />
                      <span className="plugin-switch-slider" />
                    </label>
                  </div>
                </div>
                <div className="plugin-form-field">
                  <label>{t2("plugins.field.description")}</label>
                  <input type="text" value={editForm.description} onChange={(e) => setEditForm(f => ({...f, description: e.target.value}))} placeholder={t2("plugins.field.descriptionPlaceholder")} />
                </div>
                <div className="plugin-form-row">
                  <div className="plugin-form-field" style={{ flex: 1 }}>
                    <label>{t2("plugins.field.command")}</label>
                    <input type="text" value={editForm.command} onChange={(e) => setEditForm(f => ({...f, command: e.target.value}))} placeholder={t2("plugins.field.commandPlaceholder")} />
                  </div>
                  <div className="plugin-form-field" style={{ flex: 2 }}>
                    <label>{t2("plugins.field.args")}</label>
                    <input type="text" value={editForm.args} onChange={(e) => setEditForm(f => ({...f, args: e.target.value}))} placeholder={t2("plugins.field.argsPlaceholder")} />
                  </div>
                </div>
                <div className="plugin-form-field">
                  <label>{t2("plugins.field.autoStart")}</label>
                  <div className="plugin-form-switch-row">
                    <label className="plugin-switch">
                      <input type="checkbox" checked={editForm.autoStart} onChange={(e) => setEditForm(f => ({...f, autoStart: e.target.checked}))} />
                      <span className="plugin-switch-slider" />
                    </label>
                    <span className="field-hint">{t2("plugins.field.autoStartHint")}</span>
                  </div>
                </div>
                <div className="plugin-form-field">
                  <label>{t2("plugins.field.systemPrompt")}</label>
                  <textarea value={editForm.systemPrompt} onChange={(e) => setEditForm(f => ({...f, systemPrompt: e.target.value}))} placeholder={t2("plugins.field.systemPromptPlaceholder")} rows={3} />
                </div>
              </div>
              <div className="plugin-modal-footer">
                <div className="plugin-modal-footer-left">
                 {editingIndex !== -1 && (
                   <button className="plugin-btn-delete" onClick={handleDelete}>
                     <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                     {t2("plugins.delete")}
                   </button>
                 )}
                </div>
                <div className="plugin-modal-footer-right">
                  {isPluginRunning(editForm.name) ? (
                    <button
                      className="plugin-btn-stop"
                      onClick={async () => {
                        await handleStopPlugin(editForm.name);
                        setEditingIndex(null);
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>
                      {t2("plugins.stop")}
                    </button>
                  ) : (
                    <button
                      className="plugin-btn-start"
                      onClick={async () => {
                        try {
                          const res = (await agent.request("mcp/start", { name: editForm.name })) as any;
                          if (res?.success === false) {
                            // mcp/start 用 { success:false, error } 表达失败，而不是 reject
                            setStatus(t2("plugins.status.startFailed", { msg: res.error || "unknown" }));
                            return;
                          }
                          // 用后端实际注册的工具数，而不是硬编码 0 ——
                          // 否则启动成功后徽标一直显示 0，看不出插件到底加载了几个工具
                          const count = Array.isArray(res?.tools) ? res.tools.length : 0;
                          setRunningPlugins((prev) => [
                            ...prev.filter((p) => p.name !== editForm.name),
                            { name: editForm.name, description: editForm.description, toolCount: count },
                          ]);
                          setStatus(t2("plugins.status.started", { name: editForm.name }));
                        } catch (e: any) {
                          setStatus(t2("plugins.status.startFailed", { msg: e.message || String(e) }));
                        }
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5,3 19,12 5,21"/></svg>
                      {t2("plugins.start")}
                    </button>
                  )}
                  <button
                    className="plugin-btn-save"
                    onClick={async () => {
                      const argsArr = editForm.args ? editForm.args.split(/\s+/).filter(Boolean) : [];
                      const plugin = { name: editForm.name, description: editForm.description, command: editForm.command, args: argsArr, autoStart: editForm.autoStart, enabled: editForm.enabled, systemPrompt: editForm.systemPrompt || undefined };
                      const updated = editingIndex === -1
                        ? [...mcpServers, plugin]
                        : mcpServers.map((s, i) => i === editingIndex ? plugin : s);
                      setMcpServers(updated);
                      try {
                        // 后端会把内置的 mcp-admin 补回来，用响应回写本地状态
                        const res = (await agent.request("mcp/config/set", { servers: updated })) as any;
                        if (Array.isArray(res?.plugins)) setMcpServers(res.plugins);
                        setStatus(t2("plugins.status.saved"));
                      } catch (e: any) {
                        setStatus(t2("plugins.status.saveFailed", { msg: e.message || String(e) }));
                      }
                      setEditingIndex(null);
                    }}
                  >{t2("plugins.save")}</button>
                </div>
              </div>
      </div>
    </div>
     )}
     {deleteConfirmIndex !== null && (
        <div className="plugin-modal-overlay" onClick={cancelDelete}>
          <div className="plugin-modal plugin-delete-modal" onClick={(e) => e.stopPropagation()}>
           <div className="plugin-modal-header">
             <h3 className="plugin-modal-title">
               <span className="plugin-modal-title-icon" style={{color:"#E06C75"}}>!</span> {t2("plugins.deleteConfirmBtn")}
             </h3>
           </div>
           <div className="plugin-modal-body">
             <p className="plugin-delete-text">
               确定要删除插件 <strong>「{mcpServers[deleteConfirmIndex]?.name || "此插件"}」</strong> 吗？
             </p>
             <p className="plugin-delete-hint">此操作不可撤销。</p>
           </div>
           <div className="plugin-modal-footer">
             <div className="plugin-modal-footer-left"></div>
             <div className="plugin-modal-footer-right">
               <button className="plugin-btn-cancel" onClick={cancelDelete}>{t2("plugins.cancel")}</button>
               <button className="plugin-btn-delete-confirm" onClick={confirmDelete}>
                 <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                   <polyline points="3 6 5 6 21 6"/>
                   <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                 </svg>
                  确认删除
               </button>
             </div>
           </div>
         </div>
       </div>
 )}
      </div>
    );
  }
 
 

  // ── Prompt 编辑区 ──
  const renderPromptSection = () => {
    const categories: Array<{ key: PromptCategory | "all"; label: string }> = [
      { key: "all", label: t("prompt.category.all") },
      { key: "system", label: "System" },
      { key: "subagent", label: "SubAgent" },
      { key: "plan", label: "Plan" },
      { key: "study", label: "Study" },
      { key: "tool", label: "Tool" },
    ];

    const filteredDefs = PROMPT_DEFS.filter((d) => {
      if (promptCategory !== "all" && d.category !== promptCategory) return false;
      if (promptFilter) {
        const q = promptFilter.toLowerCase();
        return d.label.toLowerCase().includes(q) || d.key.toLowerCase().includes(q);
      }
      return true;
    });

    // 统计各分类中有自定义值的数量
    const getCustomCount = (cat: PromptCategory) =>
      PROMPT_DEFS.filter((d) => d.category === cat && promptOverrides[d.key]?.customValue !== null).length;

    const getCategoryColor = (cat: PromptCategory) => {
      const colors: Record<PromptCategory, string> = {
        system: "#6366f1", subagent: "#8b5cf6", plan: "#06b6d4", study: "#10b981", tool: "#f59e0b",
      };
      return colors[cat] || "var(--accent)";
    };

    const handleStartEdit = (def: PromptDef) => {
      const current = promptOverrides[def.key]?.customValue ?? def.defaultValue;
      setPromptEditText(current);
      setPromptEditingKey(def.key);
    };

    const handleSaveEdit = () => {
      if (!promptEditingKey) return;
      const def = PROMPT_DEFS.find((d) => d.key === promptEditingKey);
      if (!def) return;
      const trimmed = promptEditText.trim();
      const isCustom = trimmed !== def.defaultValue;
      setPromptOverrides((prev) => ({
        ...prev,
        [promptEditingKey]: { customValue: isCustom ? trimmed : null },
      }));
      setPromptEditingKey(null);
      setPromptEditText("");
    };

    const handleResetEdit = () => {
      if (!promptEditingKey) return;
      const def = PROMPT_DEFS.find((d) => d.key === promptEditingKey);
      if (!def) return;
      setPromptOverrides((prev) => ({
        ...prev,
        [promptEditingKey]: { customValue: null },
      }));
      setPromptEditingKey(null);
      setPromptEditText("");
    };

    const handleCancelEdit = () => {
      setPromptEditingKey(null);
      setPromptEditText("");
    };

    return (
      <div className="settings-content-section">
        <h3>{t("prompt.title")}</h3>
        <p className="settings-note">
          {t("prompt.desc")}
        </p>

        {/* 分类切换 */}
        <div style={{ display: "flex", gap: 6, marginBottom: 12, flexWrap: "wrap" }}>
          {categories.map((cat) => (
            <button
              key={cat.key}
              className={`tb-btn${promptCategory === cat.key ? " active" : ""}`}
              style={{
                fontSize: 11,
                padding: "3px 10px",
                background: promptCategory === cat.key ? "var(--accent)" : "var(--bg-hover)",
                color: promptCategory === cat.key ? "#fff" : "var(--fg)",
                border: "1px solid var(--border)",
              }}
              onClick={() => setPromptCategory(cat.key)}
            >
              {cat.label}
              {cat.key !== "all" && (
                <span style={{ marginLeft: 4, opacity: 0.7 }}>
                  ({getCustomCount(cat.key as PromptCategory)})
                </span>
              )}
            </button>
          ))}
        </div>

        {/* 搜索 */}
        <input
          type="text"
          placeholder={t("prompt.search")}
          value={promptFilter}
          onChange={(e) => setPromptFilter(e.target.value)}
          style={{
            width: "100%",
            padding: "6px 10px",
            fontSize: 12,
            background: "var(--bg)",
            color: "var(--fg)",
            border: "1px solid var(--border)",
            borderRadius: 4,
            marginBottom: 12,
          }}
        />

        {/* 工具卡片网格 */}
        <div style={{ maxHeight: "calc(100vh - 320px)", overflow: "auto" }}>
          {filteredDefs.length === 0 ? (
            <span className="field-hint">{t("prompt.noMatch")}</span>
          ) : (
            <div className="plugin-icon-grid">
              {filteredDefs.map((def) => {
                const override = promptOverrides[def.key];
                const isCustom = override?.customValue !== null;
                return (
                  <button
                    key={def.key}
                    className="plugin-icon-card"
                    onClick={() => handleStartEdit(def)}
                    title={def.toolSignature ? `${def.label} ${def.toolSignature}` : def.label}
                    style={{ borderColor: isCustom ? "var(--accent-subtle)" : undefined }}
                  >
                    <div
                      className="plugin-icon-avatar"
                      style={{
                        background: isCustom ? "var(--accent)" : getCategoryColor(def.category),
                        borderRadius: 12,
                      }}
                    >
                      <span className="plugin-icon-letter" style={{ fontSize: 18 }}>
                        {def.label.slice(0, 2).toUpperCase()}
                      </span>
                      {isCustom && <span className="plugin-icon-dot" style={{ background: "#f59e0b" }} />}
                    </div>
                    <span className="plugin-icon-name" style={{ fontSize: 10, lineHeight: 1.3 }}>
                      {def.label}
                    </span>
                    {def.toolSignature && (
                      <span className="plugin-icon-desc" style={{ fontSize: 8, opacity: 0.7 }}>
                        {def.toolSignature}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 编辑弹窗 */}
        {promptEditingKey && (() => {
          const def = PROMPT_DEFS.find((d) => d.key === promptEditingKey)!;
          const override = promptOverrides[promptEditingKey];
          const isCustom = override?.customValue !== null;
          return (
            <div className="plugin-modal-overlay" onClick={handleCancelEdit}>
              <div className="plugin-modal" onClick={(e) => e.stopPropagation()}>
                <div className="plugin-modal-header">
                  <h3 className="plugin-modal-title">
                    <span className="plugin-modal-title-icon">✎</span> {t("prompt.edit")}: {def.label}
                  </h3>
                  <button className="plugin-modal-close" onClick={handleCancelEdit}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  </button>
                </div>
                <div className="plugin-modal-body">
                  <div className="plugin-form-row">
                    <div className="plugin-form-field" style={{ flex: 1 }}>
                      <label>{t("prompt.tool")}</label>
                      <input type="text" value={def.label} disabled style={{ opacity: 0.7, cursor: "not-allowed" }} />
                    </div>
                    <div className="plugin-form-field" style={{ flexShrink: 0 }}>
                      <label>{t("prompt.category")}</label>
                      <input type="text" value={def.category} disabled style={{ opacity: 0.7, cursor: "not-allowed", textTransform: "uppercase", width: 100 }} />
                    </div>
                  </div>
                  {def.toolSignature && (
                    <div className="plugin-form-field">
                      <label>Signature</label>
                      <input type="text" value={def.toolSignature} disabled style={{ opacity: 0.7, cursor: "not-allowed", fontFamily: "monospace", fontSize: 11 }} />
                    </div>
                  )}
                  <div className="plugin-form-field">
                    <label>{t("prompt.defaultValue")}</label>
                    <textarea
                      value={def.defaultValue}
                      disabled
                      rows={4}
                      style={{
                        width: "100%", padding: "6px 8px", fontSize: 11,
                        fontFamily: "monospace", background: "var(--bg-hover)",
                        color: "var(--fg-dim)", border: "1px solid var(--border)",
                        borderRadius: 6, resize: "vertical", opacity: 0.7, cursor: "not-allowed",
                      }}
                    />
                  </div>
                  <div className="plugin-form-field">
                    <label>{t("prompt.customValue")}</label>
                    <textarea
                      value={promptEditText}
                      onChange={(e) => setPromptEditText(e.target.value)}
                      rows={6}
                      autoFocus
                      style={{
                        width: "100%", padding: "8px 10px", fontSize: 11,
                        fontFamily: "monospace", background: "var(--bg)",
                        color: "var(--fg)", border: "1px solid var(--border)",
                        borderRadius: 6, resize: "vertical", lineHeight: 1.5,
                      }}
                    />
                  </div>
                </div>
                <div className="plugin-modal-footer">
                  <div className="plugin-modal-footer-left">
                    {isCustom && (
                      <button className="plugin-btn-delete" onClick={handleResetEdit}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
                        {t("prompt.restore")}
                      </button>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button className="tb-btn" style={{ fontSize: 12, padding: "6px 14px" }} onClick={handleCancelEdit}>
                      {t("common.cancel")}
                    </button>
                    <button className="tb-btn" style={{ fontSize: 12, padding: "6px 14px", background: "var(--accent)", color: "#fff" }} onClick={handleSaveEdit}>
                      {t("common.save")}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    );
  };

  return (
    <div className="settings-page-v2">
      {/* 左侧导航 */}
      <div className="settings-nav">
        <div className="settings-nav-header">Settings</div>
        {NAV_ITEMS.map((item) => (
          <button
            key={item.key}
            className={`settings-nav-item${activeNav === item.key ? " active" : ""}`}
            onClick={() => setActiveNav(item.key)}
          >
            <span className="nav-item-icon">{item.icon}</span><span className="nav-item-label">{item.label}</span>
          </button>
        ))}
        <div className="settings-nav-spacer" />
      </div>

      {/* 右侧内容 */}
      <div className="settings-content">
        <div className="settings-content-header">
          <span className="settings-content-title">{NAV_ITEMS.find(n => n.key === activeNav)?.label ?? "Settings"}</span>
          <button className="tb-btn" onClick={onClose}>Close</button>
        </div>
        <div className="settings-content-scroll">
          {renderContent()}
        </div>
        <div className="settings-page-footer">
          {status && <span className="settings-status">{status}</span>}
          <button className="settings-save" onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
