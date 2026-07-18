/**
 * Chunker — 基于 tree-sitter 的语义代码分块
 *
 * 按函数 / 类 / 方法 / 顶层逻辑块切分，
 * 保证每个 chunk 是一个完整语义单元。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import Parser from "tree-sitter";
import JavaScript from "tree-sitter-javascript";
import TypeScript from "tree-sitter-typescript";
import Python from "tree-sitter-python";
import type { CodeChunk } from "./types.js";

// ---- 语言解析器 ----

type LangParser = {
  language: Parser.Language;
  /** 语义节点类型 (按优先级) */
  nodeTypes: string[];
};

let _parsers: Map<string, LangParser> | null = null;

function getParsers(): Map<string, LangParser> {
  if (_parsers) return _parsers;

  _parsers = new Map();

  // JavaScript
  _parsers.set(".js", {
    language: JavaScript as unknown as Parser.Language,
    nodeTypes: ["function_declaration", "class_declaration", "method_definition", "arrow_function", "function_expression"],
  });
  _parsers.set(".mjs", _parsers.get(".js")!);
  _parsers.set(".cjs", _parsers.get(".js")!);
  _parsers.set(".jsx", _parsers.get(".js")!);

  // TypeScript
  _parsers.set(".ts", {
    language: TypeScript.tsx as unknown as Parser.Language,
    nodeTypes: ["function_declaration", "class_declaration", "method_definition", "arrow_function", "function_expression", "interface_declaration", "type_alias_declaration", "enum_declaration"],
  });
  _parsers.set(".tsx", _parsers.get(".ts")!);
  _parsers.set(".mts", _parsers.get(".ts")!);
  _parsers.set(".cts", _parsers.get(".ts")!);

  // Python
  _parsers.set(".py", {
    language: Python as unknown as Parser.Language,
    nodeTypes: ["function_definition", "class_definition"],
  });
  _parsers.set(".pyi", _parsers.get(".py")!);

  return _parsers;
}

// ---- 主入口 ----

interface ChunkResult {
  chunks: CodeChunk[];
  errors: string[];
}

/**
 * 对一个文件做语法分块。
 * 返回 CodeChunk 列表，id 格式为 "file_path:start_line"。
 */
export function chunkFile(filePath: string, root: string): ChunkResult {
  const ext = path.extname(filePath).toLowerCase();
  const parsers = getParsers();
  const langParser = parsers.get(ext);

  if (!langParser) {
    return { chunks: [], errors: [`Unsupported extension: ${ext}`] };
  }

  const fullPath = path.join(root, filePath);
  const relPath = filePath.replace(/\\/g, "/");

  let source: string;
  try {
    source = fs.readFileSync(fullPath, "utf-8");
  } catch (err) {
    return { chunks: [], errors: [`Read error: ${(err as Error).message}`] };
  }

  if (source.length === 0) return { chunks: [], errors: [] };

  const parser = new Parser();
  parser.setLanguage(langParser.language);

  const tree = parser.parse(source);
  const errors: string[] = [];

  const chunks: CodeChunk[] = [];
  const chunksByLine = new Set<number>(); // 去重：一个行号最多属于一个 chunk

  // 从 AST 根节点递归提取语义节点
  function collectNodes(node: Parser.SyntaxNode): void {
    if (langParser!.nodeTypes.includes(node.type)) {
      // 检查是否有名字
      const nameNode = node.childForFieldName?.("name") ?? node.namedChildren.find((c) => c.type === "identifier" || c.type === "property_identifier");
      const name = nameNode ? source.slice(nameNode.startIndex, nameNode.endIndex) : "anonymous";

      const startLine = node.startPosition.row + 1; // tree-sitter 0-based
      const endLine = node.endPosition.row + 1;

      // 去重检查
      const lineKey = startLine;
      if (!chunksByLine.has(lineKey)) {
        chunksByLine.add(lineKey);
        chunks.push({
          id: `${relPath}:${startLine}`,
          filePath: relPath,
          startLine,
          endLine,
          kind: normalizeKind(node.type),
          name,
          content: source.slice(node.startIndex, node.endIndex),
        });
      }
      return; // 不递归进子节点
    }

    // 递归处理子节点
    for (const child of node.namedChildren) {
      collectNodes(child);
    }
  }

  collectNodes(tree.rootNode);

  // 如果没有提取到任何 chunk，回退到按行分块 (每 30 行一块)
  if (chunks.length === 0 && source.trim().length > 0) {
    const lines = source.split("\n");
    const blockSize = 30;
    for (let i = 0; i < lines.length; i += blockSize) {
      const startLine = i + 1;
      const endLine = Math.min(i + blockSize, lines.length);
      const content = lines.slice(i, endLine).join("\n");
      chunks.push({
        id: `${relPath}:${startLine}`,
        filePath: relPath,
        startLine,
        endLine,
        kind: "block",
        name: `block_${startLine}`,
        content,
      });
    }
  }

  return { chunks, errors };
}

function normalizeKind(tsType: string): CodeChunk["kind"] {
  if (tsType.includes("function") || tsType.includes("arrow")) return "function";
  if (tsType.includes("method")) return "method";
  if (tsType.includes("class")) return "class";
  return "block";
}

/**
 * 批量分块，返回所有 chunk 和错误信息。
 */
export function chunkFiles(
  filePaths: string[],
  root: string,
): { chunks: CodeChunk[]; errors: string[] } {
  const allChunks: CodeChunk[] = [];
  const allErrors: string[] = [];

  for (const fp of filePaths) {
    const result = chunkFile(fp, root);
    allChunks.push(...result.chunks);
    allErrors.push(...result.errors);
  }

  return { chunks: allChunks, errors: allErrors };
}

// ============================================================
// Info 项目专用：Markdown / Text 文件分块
// ============================================================

/**
 * 对 Markdown 文件做语义分块。
 * 小段：按 ##/### 标题分段
 * 大段：按 # 一级标题分段，无标题时按 60 行分段
 */
export function chunkMarkdownFile(
  filePath: string,
  root: string,
): ChunkResult {
  const fullPath = path.join(root, filePath);
  const relPath = filePath.replace(/\\/g, "/");

  let source: string;
  try {
    source = fs.readFileSync(fullPath, "utf-8");
  } catch (err) {
    return { chunks: [], errors: [`Read error: ${(err as Error).message}`] };
  }

  if (source.length === 0) return { chunks: [], errors: [] };

  const chunks: CodeChunk[] = [];
  const lines = source.split("\n");

  // 找出所有标题行
  const headings: { line: number; level: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+(.+)/);
    if (m) {
      headings.push({ line: i, level: m[1].length, text: m[2] });
    }
  }

  if (headings.length === 0) {
    // 无标题，按 60 行大段 / 20 行小段分块
    chunkByFixedLines(lines, relPath, chunks, 60, "md_section");
  } else {
    // 按 ##/### 标题分小段
    for (let i = 0; i < headings.length; i++) {
      const h = headings[i];
      if (h.level > 3) continue; // 跳过低级标题作为独立段，合并到父段

      const startLine = h.line;
      const endLine = i + 1 < headings.length
        ? headings[i + 1].line
        : lines.length;

      const content = lines.slice(startLine, endLine).join("\n");
      if (content.trim().length === 0) continue;

      chunks.push({
        id: `${relPath}:${startLine + 1}`,
        filePath: relPath,
        startLine: startLine + 1,
        endLine,
        kind: "md_section",
        name: h.text.slice(0, 60),
        content,
      });
    }
  }

  return { chunks, errors: [] };
}

/**
 * 对普通文本文件做定长分块。
 * 小段：20 行 / 大段：60 行
 */
export function chunkTextFile(
  filePath: string,
  root: string,
): ChunkResult {
  const fullPath = path.join(root, filePath);
  const relPath = filePath.replace(/\\/g, "/");

  let source: string;
  try {
    source = fs.readFileSync(fullPath, "utf-8");
  } catch (err) {
    return { chunks: [], errors: [`Read error: ${(err as Error).message}`] };
  }

  if (source.length === 0) return { chunks: [], errors: [] };

  const chunks: CodeChunk[] = [];
  const lines = source.split("\n");
  chunkByFixedLines(lines, relPath, chunks, 60, "text_block");

  return { chunks, errors: [] };
}

function chunkByFixedLines(
  lines: string[],
  relPath: string,
  chunks: CodeChunk[],
  blockSize: number,
  kind: CodeChunk["kind"],
): void {
  for (let i = 0; i < lines.length; i += blockSize) {
    const startLine = i + 1;
    const endLine = Math.min(i + blockSize, lines.length);
    const content = lines.slice(i, endLine).join("\n");
    if (content.trim().length === 0) continue;
    chunks.push({
      id: `${relPath}:${startLine}`,
      filePath: relPath,
      startLine,
      endLine,
      kind,
      name: `${kind}_${startLine}`,
      content,
    });
  }
}

/**
 * Info 项目批量分块 — 处理 Info 项目支持的各类文本文件。
 */
export function chunkInfoFiles(
  filePaths: string[],
  root: string,
): { chunks: CodeChunk[]; errors: string[] } {
  const allChunks: CodeChunk[] = [];
  const allErrors: string[] = [];

  for (const fp of filePaths) {
    const ext = path.extname(fp).toLowerCase();
    let result: ChunkResult;
    if (ext === ".md" || ext === ".markdown") {
      result = chunkMarkdownFile(fp, root);
    } else {
      result = chunkTextFile(fp, root);
    }
    allChunks.push(...result.chunks);
    allErrors.push(...result.errors);
  }

  return { chunks: allChunks, errors: allErrors };
}