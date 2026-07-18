import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * 创建项目对话框 - 选择项目类型后选择文件夹
 *
 * 流程:
 * 1. 选择项目类型 (Standard / Info / Clean)
 * 2. Info 类型额外配置向量化模型
 * 3. 选择文件夹
 * 4. Clean 类型验证目录为空
 * 5. 写入 .udash/project.json
 */
import { useState, useCallback } from "react";
const TYPE_OPTIONS = [
    {
        type: "standard",
        label: "Standard",
        desc: "标准开发项目，支持代码编辑、文件树、AST 代码索引等全功能。",
    },
    {
        type: "info",
        label: "Info",
        desc: "知识库项目，索引 .md/.txt 文件用于知识检索，可配置向量化模型。",
    },
    {
        type: "clean",
        label: "Clean",
        desc: "对话驱动项目，以 Agent 对话为中心，右侧只读文件查看，支持自动化定时任务。新建时必须选择空目录。",
    },
];
export default function CreateProjectDialog({ onCreated, onCancel }) {
    const [step, setStep] = useState("type");
    const [selectedType, setSelectedType] = useState(null);
    const [vectorModel, setVectorModel] = useState("none");
    const [error, setError] = useState(null);
    const handleSelectType = useCallback((type) => {
        setSelectedType(type);
        setError(null);
    }, []);
    const handleNext = useCallback(() => {
        if (!selectedType)
            return;
        setStep("folder");
    }, [selectedType]);
    const handleSelectFolder = useCallback(async () => {
        if (!selectedType)
            return;
        setError(null);
        const folderPath = await window.udash.openFolder();
        if (!folderPath)
            return; // 用户取消
        // Clean 项目验证空目录
        if (selectedType === "clean") {
            const isEmpty = await window.udash.dirIsEmpty(folderPath);
            if (!isEmpty) {
                setError("Clean 项目必须选择一个没有任何文件的空目录。");
                return;
            }
        }
        // 写入项目配置
        const metadata = selectedType === "info"
            ? { vectorizationModel: vectorModel }
            : undefined;
        await window.udash.projectWriteConfig(folderPath, {
            type: selectedType,
            metadata: metadata,
        });
        onCreated(folderPath, selectedType, metadata);
    }, [selectedType, vectorModel, onCreated]);
    return (_jsx("div", { className: "modal-overlay", onClick: onCancel, children: _jsxs("div", { className: "modal-dialog", style: { maxWidth: 520 }, onClick: (e) => e.stopPropagation(), children: [_jsxs("div", { className: "modal-header", children: [_jsx("span", { className: "modal-title", children: "\u521B\u5EFA\u9879\u76EE" }), _jsx("button", { className: "modal-close", onClick: onCancel, children: "\u00D7" })] }), step === "type" && (_jsxs(_Fragment, { children: [_jsxs("div", { className: "modal-body", children: [_jsx("div", { style: { marginBottom: 12, fontSize: 13, color: "var(--fg-muted)" }, children: "\u9009\u62E9\u9879\u76EE\u7C7B\u578B" }), TYPE_OPTIONS.map((opt) => (_jsxs("div", { className: `project-type-card${selectedType === opt.type ? " selected" : ""}`, onClick: () => handleSelectType(opt.type), style: {
                                        padding: "12px 14px",
                                        marginBottom: 8,
                                        border: `1px solid ${selectedType === opt.type ? "var(--accent)" : "var(--border)"}`,
                                        borderRadius: 6,
                                        cursor: "pointer",
                                        background: selectedType === opt.type ? "var(--bg-accent)" : "var(--bg-lighter)",
                                        transition: "border-color 0.15s, background 0.15s",
                                    }, children: [_jsx("div", { style: { fontWeight: 600, fontSize: 14, marginBottom: 4 }, children: opt.label }), _jsx("div", { style: { fontSize: 12, color: "var(--fg-muted)", lineHeight: 1.5 }, children: opt.desc })] }, opt.type))), selectedType === "info" && (_jsxs("div", { style: {
                                        marginTop: 12,
                                        padding: 12,
                                        background: "var(--bg)",
                                        borderRadius: 6,
                                        border: "1px solid var(--border)",
                                    }, children: [_jsx("div", { style: { fontSize: 13, fontWeight: 600, marginBottom: 8 }, children: "\u5411\u91CF\u5316\u6A21\u578B (\u53EF\u9009)" }), _jsx("div", { style: { display: "flex", gap: 8, flexWrap: "wrap" }, children: ([
                                                { value: "none", label: "不开启" },
                                                { value: "local", label: "本地模型 (bge-small-zh-v1.5)" },
                                                { value: "external", label: "外部 API (OpenAI 兼容)" },
                                            ]).map((opt) => (_jsx("button", { className: `tb-btn${vectorModel === opt.value ? " active" : ""}`, style: {
                                                    fontSize: 12,
                                                    padding: "4px 10px",
                                                    borderColor: vectorModel === opt.value ? "var(--accent)" : "var(--border)",
                                                    background: vectorModel === opt.value ? "var(--bg-accent)" : "transparent",
                                                }, onClick: () => setVectorModel(opt.value), children: opt.label }, opt.value))) }), _jsx("div", { style: { fontSize: 11, color: "var(--fg-muted)", marginTop: 8 }, children: "\u521B\u5EFA\u540E\u53EF\u5728\u8BBE\u7F6E\u4E2D\u968F\u65F6\u66F4\u6539\u3002" })] }))] }), _jsxs("div", { className: "modal-footer", children: [_jsx("button", { className: "tb-btn", onClick: onCancel, children: "\u53D6\u6D88" }), _jsx("button", { className: "tb-btn active", onClick: handleNext, disabled: !selectedType, style: { opacity: selectedType ? 1 : 0.5 }, children: "\u4E0B\u4E00\u6B65" })] })] })), step === "folder" && selectedType && (_jsxs(_Fragment, { children: [_jsxs("div", { className: "modal-body", children: [_jsxs("div", { style: { marginBottom: 12, fontSize: 13 }, children: ["\u9879\u76EE\u7C7B\u578B: ", _jsx("strong", { children: TYPE_OPTIONS.find((t) => t.type === selectedType)?.label }), selectedType === "clean" && (_jsx("span", { style: { fontSize: 11, color: "var(--fg-muted)", marginLeft: 8 }, children: "(\u9700\u8981\u7A7A\u76EE\u5F55)" }))] }), error && (_jsx("div", { style: {
                                        padding: "8px 12px",
                                        marginBottom: 12,
                                        background: "rgba(255,80,80,0.1)",
                                        border: "1px solid rgba(255,80,80,0.3)",
                                        borderRadius: 4,
                                        color: "#ff5050",
                                        fontSize: 12,
                                    }, children: error })), _jsxs("div", { style: {
                                        padding: "24px",
                                        background: "var(--bg)",
                                        border: "1px dashed var(--border)",
                                        borderRadius: 6,
                                        textAlign: "center",
                                        cursor: "pointer",
                                    }, onClick: handleSelectFolder, children: [_jsx("div", { style: { fontSize: 24, marginBottom: 8, opacity: 0.5 }, children: "\uD83D\uDCC1" }), _jsx("div", { style: { fontSize: 13, color: "var(--fg-muted)" }, children: "\u70B9\u51FB\u9009\u62E9\u6587\u4EF6\u5939" })] })] }), _jsxs("div", { className: "modal-footer", children: [_jsx("button", { className: "tb-btn", onClick: () => { setStep("type"); setError(null); }, children: "\u8FD4\u56DE" }), _jsx("button", { className: "tb-btn", onClick: onCancel, children: "\u53D6\u6D88" })] })] }))] }) }));
}
