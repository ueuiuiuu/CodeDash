/**
 * CodeSearch — 语义代码搜索工具
 *
 * 使用与 Recall 相同的嵌入模型，搜索代码库中语义匹配的代码块。
 * 索引在 MainAgent 初始化时后台构建，工具调用时直接查询。
 */

import type { ToolDef } from "../../types.js";
import type { CodeIndexer } from "../../code-search/indexer.js";
import { config, isEmbeddingEnabled } from "../../config.js";

type Args = {
  query: string;
  topK?: number;
};

/** 获取 CodeIndexer 实例的回调 (由 MainAgent 注入) */
let _indexer: CodeIndexer | null = null;

export function setCodeIndexer(indexer: CodeIndexer | null): void {
  _indexer = indexer;
}

/** 构建失败诊断信息，输出给 LLM 以帮助它向用户解释原因 */
function buildFailureDiagnosis(errorMsg: string): string {
  const lines: string[] = [
    "code_search 工具执行失败。以下是诊断信息和替代建议：",
    "",
    `**失败原因**: ${errorMsg}`,
    "",
    "**当前配置状态**:",
    `  - 本地向量模型: ${config.localEmbedding.enabled ? "已启用 (" + config.localEmbedding.model + ")" : "未启用"}`,
    `  - 远程向量 API: ${config.embedding.enabled ? "已启用 (" + config.embedding.model + ")" : "未启用"}`,
    `  - 任一后端可用: ${isEmbeddingEnabled() ? "是" : "否"}`,
  ];

  if (!isEmbeddingEnabled()) {
    lines.push("");
    lines.push("**根本原因**: 未启用任何向量后端（本地模型和远程 API 均关闭），语义搜索无法工作。");
    lines.push("**建议向用户说明**: 需要在设置 → Embedding 中启用本地模型或配置远程 API。");
  } else if (errorMsg.toLowerCase().includes("fetch")) {
    lines.push("");
    lines.push("**可能原因**: 本地模型在编码时失败后，尝试了远程 API 降级但远程地址不可达。");
    lines.push("**建议向用户说明**: 如果是 Info 项目使用本地模型，可尝试重新打开项目以重建索引；如果使用远程 API，请检查 Embedding URL 配置。");
  } else if (errorMsg.toLowerCase().includes("not built") || errorMsg.toLowerCase().includes("index")) {
    lines.push("");
    lines.push("**可能原因**: 索引尚未构建完成。可能正在后台索引中，或索引因模型下载/配置问题未能启动。");
    lines.push("**建议向用户说明**: 请等待代码索引完成（工具栏会显示进度），完成后重试。");
  } else {
    lines.push("");
    lines.push("**建议**: 请向用户说明以上错误信息，并建议检查 Embedding 配置、确认索引是否已完成。");
    lines.push("在此期间，可建议用户使用 Grep 工具进行关键词搜索作为替代方案。");
  }

  return lines.join("\n");
}

export const codeSearchTool: ToolDef = {
  name: "code_search",
  description:
    "语义搜索代码库。输入自然语言描述，返回语义匹配的函数/类/方法。\n" +
    "与 Grep（关键词精确匹配）不同，这个工具理解语义——即使查询词与代码中的标识符不一致也能匹配。\n" +
    "适用场景: '找到处理用户认证的代码'（即使代码中用 login/authorize/session 也能命中）、\n" +
    "'哪个函数负责数据库连接'、'找出项目中所有数据库查询操作'。\n" +
    "不适用: 需要精确关键词匹配或正则搜索（用 Grep）、搜索文件名（用 Glob）。\n" +
    "返回结果包含文件路径、行号、代码片段和相似度得分。\n" +
    "注意：如果该工具返回失败诊断信息，请将其中的配置状态和错误原因翻译给用户，不要自行推测原因。",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "自然语言搜索查询，如 '用户登录验证逻辑'",
      },
      topK: {
        type: "number",
        description: "返回结果数，默认 10，最多 20",
      },
    },
    required: ["query"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { query, topK } = args as Args;

    if (!_indexer || !_indexer.ready) {
      const diagnosis = buildFailureDiagnosis("代码索引尚未构建/未就绪");
      return {
        success: false,
        output: diagnosis,
        error: "INDEX_NOT_READY: 代码索引尚未构建",
      };
    }

    try {
      const results = await _indexer.search(query, Math.min(topK ?? 10, 20));

      if (results.length === 0) {
        return {
          success: true,
          output: "(未找到匹配的代码块。可尝试更换查询关键词或使用 Grep 进行精确匹配。)",
        };
      }

      const output = results
        .map((r, i) => {
          const c = r.chunk;
          const header = `## ${i + 1}. ${c.kind}: ${c.name} (score: ${r.score.toFixed(3)})`;
          const location = `   文件: ${c.filePath}:${c.startLine}-${c.endLine}`;
          const code = `   代码:\n${c.content
            .split("\n")
            .map((line: string) => `   ${line}`)
            .join("\n")}`;
          return [header, location, code].join("\n");
        })
        .join("\n\n---\n\n");

      return { success: true, output };
    } catch (err) {
      const errMsg = (err as Error).message || String(err);
      const diagnosis = buildFailureDiagnosis(errMsg);
      return {
        success: false,
        output: diagnosis,
        error: `SEARCH_FAILED: ${errMsg}`,
      };
    }
  },
};