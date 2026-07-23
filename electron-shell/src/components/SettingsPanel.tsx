import { useState, useEffect, useRef, useCallback } from "react";
import { agent, type ModelConfig, getModels, saveModels } from "../store/agent";
import RBACSettings from "./RBACSettings";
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
  llmTaskDetectionAssistantChars: number;
  hotWindowTurns: number;
  warmWindowTurns: number;
  chatRenderWindowSize: number;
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
    llmTaskDetectionAssistantChars: 300,
    hotWindowTurns: 8,
    warmWindowTurns: 12,
    chatRenderWindowSize: 8,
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
  };
}

function saveConfig(cfg: SavedConfig) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

// ---- 导航项定义 ----
type NavItem = { key: string; label: string };

const NAV_ITEMS: NavItem[] = [
  { key: "models", label: "Models" },
  { key: "agent", label: "Agent" },
  { key: "memory", label: "Memory" },
  { key: "context", label: "Context" },
  { key: "embedding", label: "Embedding" },
  { key: "skills", label: "Skills" },
  { key: "rules", label: "Rules" },
  { key: "theme", label: "Appearance" },
  { key: "notification", label: "Notification" },
  { key: "prompt", label: "Prompt" },
  { key: "rbac", label: "RBAC" },
];

// ---- Scope 按钮组 ----
const SCOPE_OPTIONS: Array<{ value: SkillItem["scope"]; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "project", label: "项目" },
  { value: "global", label: "全局" },
];

function ScopeToggle({
  scope,
  onChange,
}: {
  scope: SkillItem["scope"];
  onChange: (s: SkillItem["scope"]) => void;
}) {
  return (
    <div className="scope-toggle">
      {SCOPE_OPTIONS.map((opt) => (
        <button
          key={opt.value}
          className={`scope-btn${scope === opt.value ? " active" : ""}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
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
  return (
    <div className="rule-item-row">
      <div className="rule-item-header">
        <input
          type="text"
          className="rule-name-input"
          value={item.name}
          onChange={(e) => onChange(index, "name", e.target.value)}
          placeholder="Rule 名称"
        />
        <ScopeToggle
          scope={item.scope}
          onChange={(s) => onScopeChange(index, s)}
        />
        <button className="rule-item-del" onClick={() => onDelete(index)}>
          删除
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
  const [llmTaskDetectionAssistantChars, setLlmTaskDetectionAssistantChars] = useState(300);

  // 上下文窗口
  const [hotWindowTurns, setHotWindowTurns] = useState(8);
  const [warmWindowTurns, setWarmWindowTurns] = useState(12);
  const [chatRenderWindowSize, setChatRenderWindowSize] = useState(8);
  const [maxTokens, setMaxTokens] = useState(128000);
  const [targetTokens, setTargetTokens] = useState(80000);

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
      setLlmTaskDetectionAssistantChars(saved.llmTaskDetectionAssistantChars ?? 300);
      setHotWindowTurns(saved.hotWindowTurns ?? 8);
      setWarmWindowTurns(saved.warmWindowTurns ?? 12);
      setChatRenderWindowSize(saved.chatRenderWindowSize ?? 8);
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
        skills?: Array<{ folderName: string; name: string; desc: string; when: string }>;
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
      llmTaskDetectionAssistantChars,
      hotWindowTurns,
      warmWindowTurns,
      chatRenderWindowSize,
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
            <h3>Models</h3>
            <p className="settings-note">
              在此管理可用的模型列表。Chat 底部可快速切换。每次切换会自动更新对应的 Base URL、API Key 和模型名。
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
                    placeholder="模型名称（如 gpt-4o）"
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
                  删除
                </button>
              </div>
            ))}
            <button
              className="model-config-add"
              onClick={() => setModelConfigs([...modelConfigs, { name: "", baseUrl: "", apiKey: "" }])}
            >
              + 添加模型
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
                  ? "无限制（勾选 Unlimited 后生效）"
                  : "单轮对话中最多工具调用轮数。计划执行时步骤较多可适当调高（默认 50）"}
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
                子Agent (Explore) 单次探索的最大轮数（默认 30）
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
                达到 Max Rounds 的此百分比时注入总结提示。
                当前：第 {Math.floor(subAgentMaxLoops * subAgentWarnAtPercent / 100)} 轮开始提醒（{subAgentMaxLoops} × {subAgentWarnAtPercent}%）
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
                距离 Max Rounds 还剩多少轮时强制不给工具、要求产出结论。
                当前：第 {subAgentMaxLoops - subAgentForceAtOffset} 轮开始强制（{subAgentMaxLoops} - {subAgentForceAtOffset}）
              </span>
            </label>
          </div>
        );

      case "memory":
        return (
          <div className="settings-content-section">
            <h3>Memory</h3>
            <label className="settings-field">
              <span>LLM Task Boundary Detection</span>
              <label className="inline-check">
                <input type="checkbox" checked={llmTaskDetectionEnabled} onChange={(e) => setLlmTaskDetectionEnabled(e.target.checked)} />
                <span>Enable</span>
              </label>
              <span className="field-hint">当启发式规则未触发时，调用 LLM 二次确认任务边界</span>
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
                <span className="field-hint">发送给 LLM 的每轮 assistant 消息截断字符数（0 = 不发送）</span>
              </label>
            )}
          </div>
        );

      case "context":
        return (
          <div className="settings-content-section">
            <h3>Context Window</h3>
            <p className="settings-note">控制每次请求携带的历史上下文范围。Hot 窗口保留完整消息，Warm 窗口仅保留索引摘要。</p>
            <label className="settings-field">
              <span>Hot Window (turns)</span>
              <input type="number" min={1} max={50} value={hotWindowTurns} onChange={(e) => setHotWindowTurns(Number(e.target.value))} />
              <span className="field-hint">当前活跃对话轮数，超出部分转入 Warm 窗口</span>
            </label>
            <label className="settings-field">
              <span>Warm Window (turns)</span>
              <input type="number" min={0} max={100} value={warmWindowTurns} onChange={(e) => setWarmWindowTurns(Number(e.target.value))} />
              <span className="field-hint">索引摘要轮数，超出部分丢弃</span>
            </label>
            <div className="settings-divider" />
            <label className="settings-field">
              <span>Render Window (QA pairs)</span>
              <input type="number" min={4} max={50} value={chatRenderWindowSize} onChange={(e) => setChatRenderWindowSize(Number(e.target.value))} />
              <span className="field-hint">前端完整渲染的最近 QA pair 数，更早的将被折叠为摘要卡片以节省内存</span>
            </label>
            <label className="settings-field">
              <span>Max Context (tokens)</span>
              <input type="number" min={1000} step={1000} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))} />
              <span className="field-hint">发送给模型的最大 token 数上限</span>
            </label>
            <label className="settings-field">
              <span>Target Context (tokens)</span>
              <input type="number" min={1000} step={1000} value={targetTokens} onChange={(e) => setTargetTokens(Number(e.target.value))} />
              <span className="field-hint">索引任务的目标 token 数，超过时触发裁剪</span>
            </label>
          </div>
        );

      case "embedding":
        return (
          <div className="settings-content-section">
            <h3>Embedding</h3>
            <label className="settings-field">
              <span>本地模型 (bge-small-zh-v1.5)</span>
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
                使用本地嵌入模型，无需联网，首次加载约需 120MB 磁盘空间
              </span>
            </label>

            <div className="settings-divider" />

            <label className="settings-field">
              <span>外部 Embedding API</span>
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
              <span className="field-hint">使用 OpenAI 兼容的远程 Embedding API</span>
            </label>
            {embeddingEnabled && !localEmbeddingEnabled && (
              <>
                <label className="settings-field">
                  <span>Base URL</span>
                  <input type="text" value={embeddingUrl} onChange={(e) => setEmbeddingUrl(e.target.value)} placeholder="留空则复用 LLM Base URL" />
                </label>
                <label className="settings-field">
                  <span>API Key</span>
                  <input type="password" value={embeddingKey} onChange={(e) => setEmbeddingKey(e.target.value)} placeholder="留空则复用 LLM API Key" />
                </label>
                <label className="settings-field">
                  <span>Model</span>
                  <input type="text" value={embeddingModel} onChange={(e) => setEmbeddingModel(e.target.value)} placeholder="text-embedding-3-small" />
                </label>
              </>
            )}

            <div className="settings-divider" />

            <label className="settings-field">
              <span>CodeSearch 语义搜索</span>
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
                启用后对项目代码建立向量索引，支持 code_search 工具进行语义搜索。
                需要先启用上方 Embedding (本地或远程)。
              </span>
            </label>
          </div>
        );

      case "skills":
        return (
          <div className="settings-content-section">
            <h3>Skills</h3>
            <p className="settings-note">
              设置 Skills 文件夹路径。每个子文件夹应包含一个 Skill.md 文件（YAML frontmatter 定义 name/desc/when）。
              选择"非关闭"且开关开启时，系统会将 Skill 信息注入大模型上下文中。
            </p>
            <label className="settings-field">
              <span>Enable Skills 注入</span>
              <label className="inline-check">
                <input type="checkbox" checked={skillsEnabled} onChange={(e) => setSkillsEnabled(e.target.checked)} />
                <span>开启</span>
              </label>
            </label>
            <label className="settings-field">
              <span>Skills 文件夹路径</span>
              <div className="folder-path-row">
                <input
                  type="text"
                  value={skillsFolderPath}
                  onChange={(e) => setSkillsFolderPath(e.target.value)}
                  placeholder="选择或输入 Skills 所在文件夹路径"
                />
                <button className="browse-btn" onClick={handleBrowse}>
                  浏览...
                </button>
              </div>
            </label>
            {scanning && <span className="field-hint">扫描中...</span>}
            {!scanning && skillItems.length > 0 && (
              <div className="skill-list">
                <div className="skill-list-header">
                  <span>已扫描到 {skillItems.length} 个 Skill 文件夹</span>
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
              <span className="field-hint">未找到任何 Skill 文件夹（子目录中需包含 Skill.md）</span>
            )}
          </div>
        );

      case "rules":
        return (
          <div className="settings-content-section">
            <h3>Rules</h3>
            <p className="settings-note">
              自定义规则会在对话时注入大模型上下文。每条 Rule 可独立控制作用范围（关闭/项目/全局）。
            </p>
            <label className="settings-field">
              <span>Enable Rules 注入</span>
              <label className="inline-check">
                <input type="checkbox" checked={rulesEnabled} onChange={(e) => setRulesEnabled(e.target.checked)} />
                <span>开启</span>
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
              + 添加 Rule
            </button>
          </div>
        );

      case "theme":
        return (
          <div className="settings-content-section">
            <h3>主题</h3>
            <p className="settings-note">选择界面配色方案，切换即时生效。</p>
            <div className="theme-options">
              {([
                { key: "dark", label: "暗黑", desc: "当前默认黑色主题" },
                { key: "light", label: "白色", desc: "简洁明亮" },
                { key: "yellow", label: "护眼黄", desc: "暖色调纸张感" },
                { key: "green", label: "清新绿", desc: "柔绿色护眼" },
              ] as const).map((t) => (
                <button
                  key={t.key}
                  className={`theme-option${theme === t.key ? " active" : ""}`}
                  onClick={() => {
                    setTheme(t.key);
                    document.documentElement.setAttribute("data-theme", t.key);
                    if (projectType !== "info") {
                      localStorage.setItem("udash_theme", t.key);
                    }
                  }}
                >
                  <span className="theme-option-swatch" data-theme={t.key} />
                  <span className="theme-option-label">{t.label}</span>
                  <span className="theme-option-desc">{t.desc}</span>
                </button>
              ))}
            </div>
            <h3 style={{marginTop: 16}}>编辑器</h3>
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
              <span>滚动条旁显示代码小地图（Minimap）</span>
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
              <span>工具调用结果默认展开</span>
            </label>
          </div>
        );

      case "notification":
        return (
          <div className="settings-content-section">
            <h3>Agent 完成通知</h3>
            <p className="settings-note">
              当 Agent 任务执行完成时触发。以下选项可自由组合，即时生效。
            </p>

            {/* 通知层开关 */}
            <div style={{ marginBottom: 20 }}>
              <label className="inline-check" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: 10 }}>
                <input type="checkbox" checked={toastEnabled} onChange={(e) => setToastEnabled(e.target.checked)} />
                <span>应用内弹窗（右下角滑入提示）</span>
              </label>
              <label className="inline-check" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: 10 }}>
                <input type="checkbox" checked={systemNotificationEnabled} onChange={(e) => setSystemNotificationEnabled(e.target.checked)} />
                <span>系统桌面通知（Electron 原生横幅）</span>
              </label>
              <label className="inline-check" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                <input type="checkbox" checked={soundEnabled} onChange={(e) => setSoundEnabled(e.target.checked)} />
                <span>声音提示</span>
              </label>
            </div>

            {/* 声音选择 + 逐项测试 */}
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 16, marginBottom: 20 }}>
              <p className="settings-note" style={{ marginBottom: 10, fontWeight: 600 }}>通知声音</p>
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
                  <span style={{ minWidth: 50 }}>{st.label}</span>
                  <span style={{ fontSize: 11, color: "var(--fg-dim)", flex: 1 }}>{st.desc}</span>
                  <button
                    className="tb-btn"
                    style={{ fontSize: 11, padding: "2px 10px" }}
                    onClick={(e) => { e.preventDefault(); testSound(st.id); }}
                  >
                    试听
                  </button>
                </label>
              ))}
            </div>

            {/* 一键测试 */}
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 16 }}>
              <p className="settings-note" style={{ marginBottom: 12 }}>
                测试按钮（忽略开关，直接触发）：
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="tb-btn" onClick={() => testToast()}>测试弹窗</button>
                <button className="tb-btn" onClick={() => testSystemNotification()}>测试系统通知</button>
                <button className="tb-btn" onClick={() => testAll()}>测试全部</button>
              </div>
            </div>

            {/* Vosk 语音识别设置 */}
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 16, marginTop: 16 }}>
              <p className="settings-note" style={{ marginBottom: 10, fontWeight: 600 }}>
                语音识别 (Vosk)
              </p>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
                <span style={{
                  display: "inline-block", width: 8, height: 8, borderRadius: "50%",
                  background: voskModelStatus === "found" ? "#22c55e" : voskModelStatus === "checking" ? "#f59e0b" : "#ef4444",
                }} />
                <span style={{ fontSize: 12, color: "var(--fg-dim)" }}>
                  {voskModelStatus === "checking" ? "检测中…" :
                   voskModelStatus === "found" ? "模型已就绪" :
                   voskModelStatus === "error" ? voskStatusMsg : "模型未检测到"}
                </span>
                {voskModelStatus === "found" && (
                  <span style={{ fontSize: 11, color: "var(--fg-dim)", marginLeft: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 200 }}>
                    ({voskModelPath})
                  </span>
                )}
              </div>
              <p className="settings-note" style={{ marginBottom: 8 }}>
                下载 vosk-model-small-cn-0.22（约 42MB）并解压，然后选择模型目录。
              </p>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  type="text"
                  value={voskModelPath}
                  onChange={(e) => setVoskModelPath(e.target.value)}
                  placeholder="例如 D:\models\vosk-model-small-cn-0.22"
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
                  浏览…
                </button>
                <button className="tb-btn" style={{ fontSize: 11 }} onClick={async () => {
                  setVoskStatusMsg("");
                  setVoskModelStatus("checking");
                  const r = await window.udash.sttSetModelPath(voskModelPath);
                  if (r.success) {
                    // 重新检测
                    const check = await window.udash.sttCheckModel();
                    setVoskModelPath(check.modelPath || voskModelPath);
                    setVoskModelStatus(check.available ? "found" : "not-found");
                  } else {
                    setVoskModelStatus("error");
                    setVoskStatusMsg(r.error || "保存失败");
                  }
                }}>
                  应用
                </button>
              </div>
              <p style={{ fontSize: 10, color: "var(--fg-dim)", marginTop: 8 }}>
                下载地址：
                <a href="https://alphacephei.com/vosk/models" target="_blank" style={{ color: "var(--accent)" }}>
                  alphacephei.com/vosk/models
                </a>
              </p>
              {/* 测试识别 */}
              <div style={{ marginTop: 12, borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                  {voiceTestRecording ? (
                    <button
                      className="tb-btn"
                      style={{ fontSize: 11, background: "#ef4444", color: "#fff" }}
                      onClick={stopTestRecording}
                    >
                      停止录音
                    </button>
                  ) : voiceTestLoading ? (
                    <span style={{ fontSize: 11, color: "var(--fg-dim)" }}>识别中…</span>
                  ) : (
                    <button className="tb-btn" style={{ fontSize: 11 }} onClick={startTestRecording}>
                      测试识别
                    </button>
                  )}
                  {voiceTestRecording && (
                    <span style={{ fontSize: 11, color: "#ef4444" }}>录音中…</span>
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
                      清除
                    </button>
                  </div>
                )}
                {voiceTestResult && (
                  <div style={{
                    fontSize: 12, color: "var(--fg)", padding: "4px 8px",
                    background: "var(--bg)", border: "1px solid var(--border)",
                    borderRadius: 4, marginBottom: 4,
                  }}>
                    识别结果：{voiceTestResult}
                  </div>
                )}
              </div>
            </div>
          </div>
        );

      case "prompt":
        return renderPromptSection();

      case "rbac":
        return <RBACSettings />;

      default:
        return null;
    }
  };

  // ── Prompt 编辑区 ──
  const renderPromptSection = () => {
    const categories: Array<{ key: PromptCategory | "all"; label: string }> = [
      { key: "all", label: "全部" },
      { key: "system", label: "System" },
      { key: "subagent", label: "SubAgent" },
      { key: "plan", label: "Plan" },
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
        <h3>Prompt 覆盖</h3>
        <p className="settings-note">
          查看和自定义注入到大模型的提示词。默认显示的是当前内置值（灰色，不可直接编辑）。
          点击 [编辑] 按钮后可以修改，修改内容将替代默认提示词注入。
          点击 [还原默认] 可恢复到内置原始值。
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
          placeholder="搜索提示词...（名称或 key）"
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

        {/* 列表 */}
        <div style={{ maxHeight: "calc(100vh - 320px)", overflow: "auto" }}>
          {filteredDefs.length === 0 ? (
            <span className="field-hint">没有匹配的提示词</span>
          ) : (
            filteredDefs.map((def) => {
              const override = promptOverrides[def.key];
              const isCustom = override?.customValue !== null;
              const isEditing = promptEditingKey === def.key;
              const displayText = isCustom ? override!.customValue! : def.defaultValue;

              return (
                <div
                  key={def.key}
                  style={{
                    marginBottom: 16,
                    border: isEditing
                      ? "1px solid var(--accent)"
                      : isCustom
                      ? "1px solid var(--accent-subtle)"
                      : "1px solid var(--border)",
                    borderRadius: 6,
                    overflow: "hidden",
                  }}
                >
                  {/* Header */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "6px 10px",
                      background: "var(--bg-hover)",
                      borderBottom: "1px solid var(--border)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        style={{
                          fontSize: 10,
                          padding: "1px 5px",
                          borderRadius: 3,
                          background: "var(--accent)",
                          color: "#fff",
                          textTransform: "uppercase",
                        }}
                      >
                        {def.category}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>{def.label}</span>
                      {def.toolSignature && (
                        <span style={{ fontSize: 10, color: "var(--fg-dim)", fontFamily: "monospace" }}>
                          {def.toolSignature}
                        </span>
                      )}
                      {isCustom && (
                        <span
                          style={{
                            fontSize: 9,
                            padding: "1px 5px",
                            borderRadius: 3,
                            background: "#f59e0b",
                            color: "#000",
                          }}
                        >
                          已覆盖
                        </span>
                      )}
                    </div>

                    <div style={{ display: "flex", gap: 4 }}>
                      {isEditing ? (
                        <>
                          <button
                            className="tb-btn"
                            style={{ fontSize: 11, padding: "2px 8px", background: "var(--accent)", color: "#fff" }}
                            onClick={handleSaveEdit}
                          >
                            保存
                          </button>
                          <button
                            className="tb-btn"
                            style={{ fontSize: 11, padding: "2px 8px" }}
                            onClick={handleResetEdit}
                          >
                            还原默认
                          </button>
                          <button
                            className="tb-btn"
                            style={{ fontSize: 11, padding: "2px 8px" }}
                            onClick={handleCancelEdit}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            className="tb-btn"
                            style={{ fontSize: 11, padding: "2px 8px" }}
                            onClick={() => handleStartEdit(def)}
                          >
                            编辑
                          </button>
                          {isCustom && (
                            <button
                              className="tb-btn"
                              style={{ fontSize: 11, padding: "2px 8px", color: "#ef4444" }}
                              onClick={() => {
                                setPromptOverrides((prev) => ({
                                  ...prev,
                                  [def.key]: { customValue: null },
                                }));
                              }}
                            >
                              还原默认
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Body */}
                  {isEditing ? (
                    <textarea
                      value={promptEditText}
                      onChange={(e) => setPromptEditText(e.target.value)}
                      style={{
                        width: "100%",
                        minHeight: 120,
                        padding: "8px 10px",
                        fontSize: 11,
                        fontFamily: "monospace",
                        background: "var(--bg)",
                        color: "var(--fg)",
                        border: "none",
                        resize: "vertical",
                        lineHeight: 1.5,
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        padding: "8px 10px",
                        fontSize: 11,
                        fontFamily: "monospace",
                        color: isCustom ? "var(--fg)" : "var(--fg-dim)",
                        background: isCustom ? "var(--bg)" : "var(--bg-hover)",
                        whiteSpace: "pre-wrap",
                        lineHeight: 1.5,
                        maxHeight: 150,
                        overflow: "auto",
                        opacity: isCustom ? 1 : 0.7,
                      }}
                    >
                      {displayText}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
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
            {item.label}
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
