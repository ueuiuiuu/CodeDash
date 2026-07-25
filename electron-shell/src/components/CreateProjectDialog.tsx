import { useT } from "../i18n";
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
import type { ProjectType, ProjectMetadata } from "../store/projects";

type Props = {
  onCreated: (folderPath: string, type: ProjectType, metadata?: ProjectMetadata) => void;
  onCancel: () => void;
};

type VectorizationModel = "local" | "external" | "none";

const TYPE_OPTIONS: {
  type: ProjectType;
  label: string;
  desc: string;
}[] = [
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

export default function CreateProjectDialog({ onCreated, onCancel }: Props) {
  const t = useT();
  const [step, setStep] = useState<"type" | "folder">("type");
  const [selectedType, setSelectedType] = useState<ProjectType | null>(null);
  const [vectorModel, setVectorModel] = useState<VectorizationModel>("none");
  const [error, setError] = useState<string | null>(null);

  const handleSelectType = useCallback((type: ProjectType) => {
    setSelectedType(type);
    setError(null);
  }, []);

  const handleNext = useCallback(() => {
    if (!selectedType) return;
    setStep("folder");
  }, [selectedType]);

  const handleSelectFolder = useCallback(async () => {
    if (!selectedType) return;
    setError(null);

    const folderPath = await window.udash.openFolder();
    if (!folderPath) return; // 用户取消

    // Clean 项目验证空目录
    if (selectedType === "clean") {
      const isEmpty = await window.udash.dirIsEmpty(folderPath);
      if (!isEmpty) {
        setError("Clean 项目必须选择一个没有任何文件的空目录。");
        return;
      }
    }

    // 写入项目配置
    const metadata: ProjectMetadata | undefined =
      selectedType === "info"
        ? { vectorizationModel: vectorModel }
        : undefined;

    await window.udash.projectWriteConfig(folderPath, {
      type: selectedType,
      metadata: metadata as Record<string, unknown> | undefined,
    });

    onCreated(folderPath, selectedType, metadata);
  }, [selectedType, vectorModel, onCreated]);

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal-dialog" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="modal-title">{t("createProject.title")}</span>
          <button className="modal-close" onClick={onCancel}>&times;</button>
        </div>

        {step === "type" && (
          <>
            <div className="modal-body">
              <div style={{ marginBottom: 12, fontSize: 13, color: "var(--fg-muted)" }}>
                选择项目类型
              </div>
              {TYPE_OPTIONS.map((opt) => (
                <div
                  key={opt.type}
                  className={`project-type-card${selectedType === opt.type ? " selected" : ""}`}
                  onClick={() => handleSelectType(opt.type)}
                  style={{
                    padding: "12px 14px",
                    marginBottom: 8,
                    border: `1px solid ${selectedType === opt.type ? "var(--accent)" : "var(--border)"}`,
                    borderRadius: 6,
                    cursor: "pointer",
                    background: selectedType === opt.type ? "var(--bg-accent)" : "var(--bg-lighter)",
                    transition: "border-color 0.15s, background 0.15s",
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 4 }}>
                    {opt.label}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--fg-muted)", lineHeight: 1.5 }}>
                    {opt.desc}
                  </div>
                </div>
              ))}

              {/* Info 项目的向量化模型配置 */}
              {selectedType === "info" && (
                <div style={{
                  marginTop: 12,
                  padding: 12,
                  background: "var(--bg)",
                  borderRadius: 6,
                  border: "1px solid var(--border)",
                }}>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                    向量化模型 (可选)
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {([
                      { value: "none" as const, label: "不开启" },
                      { value: "local" as const, label: "本地模型 (bge-small-zh-v1.5)" },
                      { value: "external" as const, label: "外部 API (OpenAI 兼容)" },
                    ]).map((opt) => (
                      <button
                        key={opt.value}
                        className={`tb-btn${vectorModel === opt.value ? " active" : ""}`}
                        style={{
                          fontSize: 12,
                          padding: "4px 10px",
                          borderColor: vectorModel === opt.value ? "var(--accent)" : "var(--border)",
                          background: vectorModel === opt.value ? "var(--bg-accent)" : "transparent",
                        }}
                        onClick={() => setVectorModel(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--fg-muted)", marginTop: 8 }}>
                    创建后可在设置中随时更改。
                  </div>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="tb-btn" onClick={onCancel}>取消</button>
              <button
                className="tb-btn active"
                onClick={handleNext}
                disabled={!selectedType}
                style={{ opacity: selectedType ? 1 : 0.5 }}
              >
                下一步
              </button>
            </div>
          </>
        )}

        {step === "folder" && selectedType && (
          <>
            <div className="modal-body">
              <div style={{ marginBottom: 12, fontSize: 13 }}>
                项目类型: <strong>{TYPE_OPTIONS.find((t) => t.type === selectedType)?.label}</strong>
                {selectedType === "clean" && (
                  <span style={{ fontSize: 11, color: "var(--fg-muted)", marginLeft: 8 }}>
                    (需要空目录)
                  </span>
                )}
              </div>

              {error && (
                <div style={{
                  padding: "8px 12px",
                  marginBottom: 12,
                  background: "rgba(255,80,80,0.1)",
                  border: "1px solid rgba(255,80,80,0.3)",
                  borderRadius: 4,
                  color: "#ff5050",
                  fontSize: 12,
                }}>
                  {error}
                </div>
              )}

              <div style={{
                padding: "24px",
                background: "var(--bg)",
                border: "1px dashed var(--border)",
                borderRadius: 6,
                textAlign: "center",
                cursor: "pointer",
              }}
                onClick={handleSelectFolder}
              >
                <div style={{ fontSize: 24, marginBottom: 8, opacity: 0.5 }}>&#128193;</div>
                <div style={{ fontSize: 13, color: "var(--fg-muted)" }}>
                  点击选择文件夹
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="tb-btn" onClick={() => { setStep("type"); setError(null); }}>
                返回
              </button>
              <button className="tb-btn" onClick={onCancel}>取消</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}