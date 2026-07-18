import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useState, useEffect, useRef, useCallback } from "react";
import { agent, getModels, saveModels } from "../store/agent";
const STORAGE_KEY = "udash_settings";
function loadSaved() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw)
            return JSON.parse(raw);
    }
    catch { }
    return getDefaultSettings();
}
// 纯默认设置（不读 localStorage），Info 项目无 project.json settings 时使用
function getDefaultSettings() {
    return {
        permissionMode: "ask",
        maxToolLoops: 50,
        infiniteLoops: false,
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
        maxTokens: 128000,
        targetTokens: 80000,
        skillsEnabled: false,
        skillsFolderPath: "",
        skillItems: [],
        rulesEnabled: false,
        ruleItems: [],
        theme: "dark",
        minimapOn: true,
    };
}
function saveConfig(cfg) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}
const NAV_ITEMS = [
    { key: "models", label: "Models" },
    { key: "agent", label: "Agent" },
    { key: "memory", label: "Memory" },
    { key: "context", label: "Context" },
    { key: "embedding", label: "Embedding" },
    { key: "skills", label: "Skills" },
    { key: "rules", label: "Rules" },
    { key: "theme", label: "Appearance" },
];
// ---- Scope 按钮组 ----
const SCOPE_OPTIONS = [
    { value: "off", label: "关闭" },
    { value: "project", label: "项目" },
    { value: "global", label: "全局" },
];
function ScopeToggle({ scope, onChange, }) {
    return (_jsx("div", { className: "scope-toggle", children: SCOPE_OPTIONS.map((opt) => (_jsx("button", { className: `scope-btn${scope === opt.value ? " active" : ""}`, onClick: () => onChange(opt.value), children: opt.label }, opt.value))) }));
}
// ---- Skills 文件夹列表项 ----
function SkillItemRow({ item, onScopeChange, }) {
    return (_jsxs("div", { className: "skill-item-row", children: [_jsxs("div", { className: "skill-item-info", children: [_jsx("span", { className: "skill-item-name", children: item.name }), _jsx("span", { className: "skill-item-folder", children: item.folderName }), item.desc && _jsx("span", { className: "skill-item-desc", children: item.desc })] }), _jsx(ScopeToggle, { scope: item.scope, onChange: (s) => onScopeChange(item.folderName, s) })] }));
}
// ---- Rule 表单项 ----
function RuleItemRow({ item, index, onChange, onDelete, onScopeChange, }) {
    return (_jsxs("div", { className: "rule-item-row", children: [_jsxs("div", { className: "rule-item-header", children: [_jsx("input", { type: "text", className: "rule-name-input", value: item.name, onChange: (e) => onChange(index, "name", e.target.value), placeholder: "Rule \u540D\u79F0" }), _jsx(ScopeToggle, { scope: item.scope, onChange: (s) => onScopeChange(index, s) }), _jsx("button", { className: "rule-item-del", onClick: () => onDelete(index), children: "\u5220\u9664" })] }), _jsx("textarea", { className: "rule-content-input", value: item.content, onChange: (e) => onChange(index, "content", e.target.value), placeholder: "Rule \u5185\u5BB9...", rows: 4 })] }));
}
export default function SettingsPanel({ onClose, projectType }) {
    // ---- 旧设置字段 ----
    const [permissionMode, setPermissionMode] = useState("ask");
    const [maxToolLoops, setMaxToolLoops] = useState(50);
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
    const [maxTokens, setMaxTokens] = useState(128000);
    const [targetTokens, setTargetTokens] = useState(80000);
    // 自定义模型列表
    const [modelConfigs, setModelConfigs] = useState([]);
    // Skills
    const [skillsEnabled, setSkillsEnabled] = useState(false);
    const [skillsFolderPath, setSkillsFolderPath] = useState("");
    const [skillItems, setSkillItems] = useState([]);
    const [scanning, setScanning] = useState(false);
    // Rules
    const [rulesEnabled, setRulesEnabled] = useState(false);
    const [ruleItems, setRuleItems] = useState([]);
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
    // 扫描 debounce timer
    const scanTimerRef = useRef(null);
    // 当前 workspaceRoot
    const getCurrentWorkspaceRoot = useCallback(() => {
        return agent.getWorkspace();
    }, []);
    useEffect(() => {
        async function loadSettings() {
            let saved;
            const isInfo = projectType === "info";
            if (isInfo) {
                // Info 项目：从 project.json 读取设置（不读 localStorage，避免跨项目污染）
                const wsRoot = agent.getWorkspace();
                if (wsRoot) {
                    try {
                        const config = await window.udash.projectReadConfig(wsRoot);
                        const projSettings = config?.settings;
                        if (projSettings && Object.keys(projSettings).length > 0) {
                            saved = { ...getDefaultSettings(), ...projSettings };
                        }
                        else {
                            saved = getDefaultSettings();
                        }
                    }
                    catch {
                        saved = getDefaultSettings();
                    }
                }
                else {
                    saved = getDefaultSettings();
                }
            }
            else {
                saved = loadSaved();
            }
            setPermissionMode(saved.permissionMode);
            setMaxToolLoops(saved.maxToolLoops ?? 50);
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
    // ---- Skills 扫描 ----
    const doScanSkills = useCallback(async (folderPath) => {
        if (!folderPath) {
            setSkillItems([]);
            return;
        }
        setScanning(true);
        try {
            const result = (await agent.request("skills/scan", { folderPath }));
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
        }
        catch (e) {
            setStatus("Skills scan error: " + (e instanceof Error ? e.message : String(e)));
        }
        finally {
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
        if (scanTimerRef.current)
            clearTimeout(scanTimerRef.current);
        if (!skillsFolderPath) {
            return;
        }
        scanTimerRef.current = setTimeout(() => {
            doScanSkills(skillsFolderPath);
        }, 500);
        return () => {
            if (scanTimerRef.current)
                clearTimeout(scanTimerRef.current);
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
        }
        catch (e) {
            setStatus("Browse failed: " + (e instanceof Error ? e.message : String(e)));
        }
    }
    // ---- Skills scope 变更 ----
    function handleSkillScopeChange(folderName, scope) {
        const wsRoot = getCurrentWorkspaceRoot();
        setSkillItems((prev) => prev.map((item) => item.folderName === folderName
            ? { ...item, scope, workspaceRoot: scope === "project" ? wsRoot : item.workspaceRoot }
            : item));
    }
    // ---- Rules 变更 ----
    function handleRuleFieldChange(index, field, value) {
        setRuleItems((prev) => {
            const next = [...prev];
            next[index] = { ...next[index], [field]: value };
            return next;
        });
    }
    function handleRuleScopeChange(index, scope) {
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
    function handleDeleteRule(index) {
        setRuleItems((prev) => prev.filter((_, i) => i !== index));
    }
    async function handleSave() {
        setSaving(true);
        setStatus("");
        const wsRoot = getCurrentWorkspaceRoot();
        const cfg = {
            permissionMode,
            maxToolLoops,
            infiniteLoops,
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
            skillItems,
            rulesEnabled,
            ruleItems,
            theme,
            minimapOn,
        };
        // 推送到 agent-core
        try {
            await agent.request("config/set", {
                permissionMode,
                maxToolLoops: infiniteLoops ? -1 : maxToolLoops,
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
            });
        }
        catch (e) {
            setStatus("agent-core config/set failed: " + (e instanceof Error ? e.message : String(e)));
            setSaving(false);
            return;
        }
        // 仅非 Info 项目写入 localStorage（Info 项目设置存 project.json）
        if (projectType !== "info") {
            saveConfig(cfg);
        }
        saveModels(modelConfigs);
        // Info 项目：将设置同步写入项目目录的 .udash/project.json
        if (projectType === "info" && wsRoot) {
            try {
                const existing = await window.udash.projectReadConfig(wsRoot);
                await window.udash.projectWriteConfig(wsRoot, {
                    type: existing?.type ?? "info",
                    metadata: existing?.metadata,
                    settings: cfg,
                });
            }
            catch {
                // 项目配置写入失败不影响主流程
            }
        }
        setStatus("Saved");
        setSaving(false);
    }
    // ESC 关闭（Monaco 编辑器内不拦截，让编辑器自己处理 Find Widget 等）
    useEffect(() => {
        const onKey = (e) => {
            if (e.key === "Escape") {
                const target = e.target;
                if (target?.closest?.(".monaco-editor"))
                    return;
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
                return (_jsxs("div", { className: "settings-content-section", children: [_jsx("h3", { children: "Models" }), _jsx("p", { className: "settings-note", children: "\u5728\u6B64\u7BA1\u7406\u53EF\u7528\u7684\u6A21\u578B\u5217\u8868\u3002Chat \u5E95\u90E8\u53EF\u5FEB\u901F\u5207\u6362\u3002\u6BCF\u6B21\u5207\u6362\u4F1A\u81EA\u52A8\u66F4\u65B0\u5BF9\u5E94\u7684 Base URL\u3001API Key \u548C\u6A21\u578B\u540D\u3002" }), modelConfigs.map((mc, i) => (_jsxs("div", { className: "model-config-row", children: [_jsxs("div", { className: "model-config-fields", children: [_jsx("input", { type: "text", value: mc.name, onChange: (e) => {
                                                const next = [...modelConfigs];
                                                next[i] = { ...next[i], name: e.target.value };
                                                setModelConfigs(next);
                                            }, placeholder: "\u6A21\u578B\u540D\u79F0\uFF08\u5982 gpt-4o\uFF09" }), _jsx("input", { type: "text", value: mc.baseUrl, onChange: (e) => {
                                                const next = [...modelConfigs];
                                                next[i] = { ...next[i], baseUrl: e.target.value };
                                                setModelConfigs(next);
                                            }, placeholder: "Base URL" }), _jsx("input", { type: "password", value: mc.apiKey, onChange: (e) => {
                                                const next = [...modelConfigs];
                                                next[i] = { ...next[i], apiKey: e.target.value };
                                                setModelConfigs(next);
                                            }, placeholder: "API Key" })] }), _jsx("button", { className: "model-config-del", onClick: () => setModelConfigs(modelConfigs.filter((_, idx) => idx !== i)), children: "\u5220\u9664" })] }, i))), _jsx("button", { className: "model-config-add", onClick: () => setModelConfigs([...modelConfigs, { name: "", baseUrl: "", apiKey: "" }]), children: "+ \u6DFB\u52A0\u6A21\u578B" })] }));
            case "agent":
                return (_jsxs("div", { className: "settings-content-section", children: [_jsx("h3", { children: "Agent" }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Tool Permission" }), _jsxs("select", { value: permissionMode, onChange: (e) => setPermissionMode(e.target.value), children: [_jsx("option", { value: "ask", children: "Ask (confirm each tool)" }), _jsx("option", { value: "yolo", children: "YOLO (auto-approve)" })] })] }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Max Tool Loops" }), _jsxs("div", { className: "settings-inline", children: [_jsxs("label", { className: "inline-check", children: [_jsx("input", { type: "checkbox", checked: infiniteLoops, onChange: (e) => setInfiniteLoops(e.target.checked) }), _jsx("span", { children: "Unlimited" })] }), !infiniteLoops && (_jsx("input", { type: "number", value: maxToolLoops, onChange: (e) => setMaxToolLoops(Math.max(1, parseInt(e.target.value) || 1)), min: 1, max: 9999, placeholder: "50" }))] }), _jsx("span", { className: "field-hint", children: infiniteLoops
                                        ? "无限制（勾选 Unlimited 后生效）"
                                        : "单轮对话中最多工具调用轮数。计划执行时步骤较多可适当调高（默认 50）" })] })] }));
            case "memory":
                return (_jsxs("div", { className: "settings-content-section", children: [_jsx("h3", { children: "Memory" }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "LLM Task Boundary Detection" }), _jsxs("label", { className: "inline-check", children: [_jsx("input", { type: "checkbox", checked: llmTaskDetectionEnabled, onChange: (e) => setLlmTaskDetectionEnabled(e.target.checked) }), _jsx("span", { children: "Enable" })] }), _jsx("span", { className: "field-hint", children: "\u5F53\u542F\u53D1\u5F0F\u89C4\u5219\u672A\u89E6\u53D1\u65F6\uFF0C\u8C03\u7528 LLM \u4E8C\u6B21\u786E\u8BA4\u4EFB\u52A1\u8FB9\u754C" })] }), llmTaskDetectionEnabled && (_jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Assistant Preview Length" }), _jsx("input", { type: "number", value: llmTaskDetectionAssistantChars, onChange: (e) => setLlmTaskDetectionAssistantChars(Math.max(0, parseInt(e.target.value) || 0)), min: 0, max: 10000, placeholder: "300" }), _jsx("span", { className: "field-hint", children: "\u53D1\u9001\u7ED9 LLM \u7684\u6BCF\u8F6E assistant \u6D88\u606F\u622A\u65AD\u5B57\u7B26\u6570\uFF080 = \u4E0D\u53D1\u9001\uFF09" })] }))] }));
            case "context":
                return (_jsxs("div", { className: "settings-content-section", children: [_jsx("h3", { children: "Context Window" }), _jsx("p", { className: "settings-note", children: "\u63A7\u5236\u6BCF\u6B21\u8BF7\u6C42\u643A\u5E26\u7684\u5386\u53F2\u4E0A\u4E0B\u6587\u8303\u56F4\u3002Hot \u7A97\u53E3\u4FDD\u7559\u5B8C\u6574\u6D88\u606F\uFF0CWarm \u7A97\u53E3\u4EC5\u4FDD\u7559\u7D22\u5F15\u6458\u8981\u3002" }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Hot Window (turns)" }), _jsx("input", { type: "number", min: 1, max: 50, value: hotWindowTurns, onChange: (e) => setHotWindowTurns(Number(e.target.value)) }), _jsx("span", { className: "field-hint", children: "\u5F53\u524D\u6D3B\u8DC3\u5BF9\u8BDD\u8F6E\u6570\uFF0C\u8D85\u51FA\u90E8\u5206\u8F6C\u5165 Warm \u7A97\u53E3" })] }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Warm Window (turns)" }), _jsx("input", { type: "number", min: 0, max: 100, value: warmWindowTurns, onChange: (e) => setWarmWindowTurns(Number(e.target.value)) }), _jsx("span", { className: "field-hint", children: "\u7D22\u5F15\u6458\u8981\u8F6E\u6570\uFF0C\u8D85\u51FA\u90E8\u5206\u4E22\u5F03" })] }), _jsx("div", { className: "settings-divider" }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Max Context (tokens)" }), _jsx("input", { type: "number", min: 1000, step: 1000, value: maxTokens, onChange: (e) => setMaxTokens(Number(e.target.value)) }), _jsx("span", { className: "field-hint", children: "\u53D1\u9001\u7ED9\u6A21\u578B\u7684\u6700\u5927 token \u6570\u4E0A\u9650" })] }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Target Context (tokens)" }), _jsx("input", { type: "number", min: 1000, step: 1000, value: targetTokens, onChange: (e) => setTargetTokens(Number(e.target.value)) }), _jsx("span", { className: "field-hint", children: "\u7D22\u5F15\u4EFB\u52A1\u7684\u76EE\u6807 token \u6570\uFF0C\u8D85\u8FC7\u65F6\u89E6\u53D1\u88C1\u526A" })] })] }));
            case "embedding":
                return (_jsxs("div", { className: "settings-content-section", children: [_jsx("h3", { children: "Embedding" }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "\u672C\u5730\u6A21\u578B (bge-small-zh-v1.5)" }), _jsxs("label", { className: "inline-check", children: [_jsx("input", { type: "checkbox", checked: localEmbeddingEnabled, onChange: (e) => {
                                                setLocalEmbeddingEnabled(e.target.checked);
                                                if (e.target.checked)
                                                    setEmbeddingEnabled(false);
                                            } }), _jsx("span", { children: "Enable" })] }), _jsx("span", { className: "field-hint", children: "\u4F7F\u7528\u672C\u5730\u5D4C\u5165\u6A21\u578B\uFF0C\u65E0\u9700\u8054\u7F51\uFF0C\u9996\u6B21\u52A0\u8F7D\u7EA6\u9700 120MB \u78C1\u76D8\u7A7A\u95F4" })] }), _jsx("div", { className: "settings-divider" }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "\u5916\u90E8 Embedding API" }), _jsxs("label", { className: "inline-check", children: [_jsx("input", { type: "checkbox", checked: embeddingEnabled, disabled: localEmbeddingEnabled, onChange: (e) => {
                                                setEmbeddingEnabled(e.target.checked);
                                                if (e.target.checked)
                                                    setLocalEmbeddingEnabled(false);
                                            } }), _jsx("span", { children: "Enable" })] }), _jsx("span", { className: "field-hint", children: "\u4F7F\u7528 OpenAI \u517C\u5BB9\u7684\u8FDC\u7A0B Embedding API" })] }), embeddingEnabled && !localEmbeddingEnabled && (_jsxs(_Fragment, { children: [_jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Base URL" }), _jsx("input", { type: "text", value: embeddingUrl, onChange: (e) => setEmbeddingUrl(e.target.value), placeholder: "\u7559\u7A7A\u5219\u590D\u7528 LLM Base URL" })] }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "API Key" }), _jsx("input", { type: "password", value: embeddingKey, onChange: (e) => setEmbeddingKey(e.target.value), placeholder: "\u7559\u7A7A\u5219\u590D\u7528 LLM API Key" })] }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Model" }), _jsx("input", { type: "text", value: embeddingModel, onChange: (e) => setEmbeddingModel(e.target.value), placeholder: "text-embedding-3-small" })] })] })), _jsx("div", { className: "settings-divider" }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "CodeSearch \u8BED\u4E49\u641C\u7D22" }), _jsxs("label", { className: "inline-check", children: [_jsx("input", { type: "checkbox", checked: codeSearchEnabled, disabled: !embeddingEnabled && !localEmbeddingEnabled, onChange: (e) => setCodeSearchEnabled(e.target.checked) }), _jsx("span", { children: "Enable" })] }), _jsx("span", { className: "field-hint", children: "\u542F\u7528\u540E\u5BF9\u9879\u76EE\u4EE3\u7801\u5EFA\u7ACB\u5411\u91CF\u7D22\u5F15\uFF0C\u652F\u6301 code_search \u5DE5\u5177\u8FDB\u884C\u8BED\u4E49\u641C\u7D22\u3002 \u9700\u8981\u5148\u542F\u7528\u4E0A\u65B9 Embedding (\u672C\u5730\u6216\u8FDC\u7A0B)\u3002" })] })] }));
            case "skills":
                return (_jsxs("div", { className: "settings-content-section", children: [_jsx("h3", { children: "Skills" }), _jsx("p", { className: "settings-note", children: "\u8BBE\u7F6E Skills \u6587\u4EF6\u5939\u8DEF\u5F84\u3002\u6BCF\u4E2A\u5B50\u6587\u4EF6\u5939\u5E94\u5305\u542B\u4E00\u4E2A Skill.md \u6587\u4EF6\uFF08YAML frontmatter \u5B9A\u4E49 name/desc/when\uFF09\u3002 \u9009\u62E9\"\u975E\u5173\u95ED\"\u4E14\u5F00\u5173\u5F00\u542F\u65F6\uFF0C\u7CFB\u7EDF\u4F1A\u5C06 Skill \u4FE1\u606F\u6CE8\u5165\u5927\u6A21\u578B\u4E0A\u4E0B\u6587\u4E2D\u3002" }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Enable Skills \u6CE8\u5165" }), _jsxs("label", { className: "inline-check", children: [_jsx("input", { type: "checkbox", checked: skillsEnabled, onChange: (e) => setSkillsEnabled(e.target.checked) }), _jsx("span", { children: "\u5F00\u542F" })] })] }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Skills \u6587\u4EF6\u5939\u8DEF\u5F84" }), _jsxs("div", { className: "folder-path-row", children: [_jsx("input", { type: "text", value: skillsFolderPath, onChange: (e) => setSkillsFolderPath(e.target.value), placeholder: "\u9009\u62E9\u6216\u8F93\u5165 Skills \u6240\u5728\u6587\u4EF6\u5939\u8DEF\u5F84" }), _jsx("button", { className: "browse-btn", onClick: handleBrowse, children: "\u6D4F\u89C8..." })] })] }), scanning && _jsx("span", { className: "field-hint", children: "\u626B\u63CF\u4E2D..." }), !scanning && skillItems.length > 0 && (_jsxs("div", { className: "skill-list", children: [_jsx("div", { className: "skill-list-header", children: _jsxs("span", { children: ["\u5DF2\u626B\u63CF\u5230 ", skillItems.length, " \u4E2A Skill \u6587\u4EF6\u5939"] }) }), skillItems.map((item) => (_jsx(SkillItemRow, { item: item, onScopeChange: handleSkillScopeChange }, item.folderName)))] })), !scanning && skillsFolderPath && skillItems.length === 0 && (_jsx("span", { className: "field-hint", children: "\u672A\u627E\u5230\u4EFB\u4F55 Skill \u6587\u4EF6\u5939\uFF08\u5B50\u76EE\u5F55\u4E2D\u9700\u5305\u542B Skill.md\uFF09" }))] }));
            case "rules":
                return (_jsxs("div", { className: "settings-content-section", children: [_jsx("h3", { children: "Rules" }), _jsx("p", { className: "settings-note", children: "\u81EA\u5B9A\u4E49\u89C4\u5219\u4F1A\u5728\u5BF9\u8BDD\u65F6\u6CE8\u5165\u5927\u6A21\u578B\u4E0A\u4E0B\u6587\u3002\u6BCF\u6761 Rule \u53EF\u72EC\u7ACB\u63A7\u5236\u4F5C\u7528\u8303\u56F4\uFF08\u5173\u95ED/\u9879\u76EE/\u5168\u5C40\uFF09\u3002" }), _jsxs("label", { className: "settings-field", children: [_jsx("span", { children: "Enable Rules \u6CE8\u5165" }), _jsxs("label", { className: "inline-check", children: [_jsx("input", { type: "checkbox", checked: rulesEnabled, onChange: (e) => setRulesEnabled(e.target.checked) }), _jsx("span", { children: "\u5F00\u542F" })] })] }), _jsx("div", { className: "rule-list", children: ruleItems.map((item, i) => (_jsx(RuleItemRow, { item: item, index: i, onChange: handleRuleFieldChange, onDelete: handleDeleteRule, onScopeChange: handleRuleScopeChange }, i))) }), _jsx("button", { className: "model-config-add", onClick: handleAddRule, children: "+ \u6DFB\u52A0 Rule" })] }));
            case "theme":
                return (_jsxs("div", { className: "settings-content-section", children: [_jsx("h3", { children: "\u4E3B\u9898" }), _jsx("p", { className: "settings-note", children: "\u9009\u62E9\u754C\u9762\u914D\u8272\u65B9\u6848\uFF0C\u5207\u6362\u5373\u65F6\u751F\u6548\u3002" }), _jsx("div", { className: "theme-options", children: [
                                { key: "dark", label: "暗黑", desc: "当前默认黑色主题" },
                                { key: "light", label: "白色", desc: "简洁明亮" },
                                { key: "yellow", label: "护眼黄", desc: "暖色调纸张感" },
                                { key: "green", label: "清新绿", desc: "柔绿色护眼" },
                            ].map((t) => (_jsxs("button", { className: `theme-option${theme === t.key ? " active" : ""}`, onClick: () => {
                                    setTheme(t.key);
                                    document.documentElement.setAttribute("data-theme", t.key);
                                    if (projectType !== "info") {
                                        localStorage.setItem("udash_theme", t.key);
                                    }
                                }, children: [_jsx("span", { className: "theme-option-swatch", "data-theme": t.key }), _jsx("span", { className: "theme-option-label", children: t.label }), _jsx("span", { className: "theme-option-desc", children: t.desc })] }, t.key))) }), _jsx("h3", { style: { marginTop: 16 }, children: "\u7F16\u8F91\u5668" }), _jsxs("label", { className: "inline-check", style: { display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }, children: [_jsx("input", { type: "checkbox", checked: minimapOn, onChange: (e) => {
                                        setMinimapOn(e.target.checked);
                                        if (projectType !== "info") {
                                            localStorage.setItem("udash_minimap", e.target.checked ? "on" : "off");
                                        }
                                        window.dispatchEvent(new CustomEvent("udash-minimap-change"));
                                    } }), _jsx("span", { children: "\u6EDA\u52A8\u6761\u65C1\u663E\u793A\u4EE3\u7801\u5C0F\u5730\u56FE\uFF08Minimap\uFF09" })] })] }));
            default:
                return null;
        }
    };
    return (_jsxs("div", { className: "settings-page-v2", children: [_jsxs("div", { className: "settings-nav", children: [_jsx("div", { className: "settings-nav-header", children: "Settings" }), NAV_ITEMS.map((item) => (_jsx("button", { className: `settings-nav-item${activeNav === item.key ? " active" : ""}`, onClick: () => setActiveNav(item.key), children: item.label }, item.key))), _jsx("div", { className: "settings-nav-spacer" })] }), _jsxs("div", { className: "settings-content", children: [_jsxs("div", { className: "settings-content-header", children: [_jsx("span", { className: "settings-content-title", children: NAV_ITEMS.find(n => n.key === activeNav)?.label ?? "Settings" }), _jsx("button", { className: "tb-btn", onClick: onClose, children: "Close" })] }), _jsx("div", { className: "settings-content-scroll", children: renderContent() }), _jsxs("div", { className: "settings-page-footer", children: [status && _jsx("span", { className: "settings-status", children: status }), _jsx("button", { className: "settings-save", onClick: handleSave, disabled: saving, children: saving ? "Saving..." : "Save" })] })] })] }));
}
