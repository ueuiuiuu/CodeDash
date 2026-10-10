/**
 * CodeSearch 类型定义
 *
 * CodeChunk: 一个语义完整的代码块（一个函数/类/方法）
 * IndexMeta: 索引用持久化元数据（文件哈希 + 模型锁定）
 */

/** 代码块 — 一个语义完整的代码片段 */
export type CodeChunk = {
  /** 唯一标识: file_path:start_line */
  id: string;
  /** 文件相对路径 */
  filePath: string;
  /** 起始行号 (1-based) */
  startLine: number;
  /** 结束行号 (1-based) */
  endLine: number;
  /** chunk 类型 */
  kind: "function" | "class" | "method" | "block" | "md_section" | "text_block";
  /** chunk 名称 (函数名/类名) */
  name: string;
  /** 代码文本内容 */
  content: string;
  /** 512 维向量 (运行时填充) */
  vector?: Float32Array;
};

/** 文件哈希项 (Merkle 树叶子) */
export type FileHash = {
  /** 文件相对路径 */
  path: string;
  /** SHA-256 内容哈希 (hex) */
  hash: string;
};

/** 目录哈希项 (Merkle 树内部节点) */
export type DirHash = {
  /** 目录相对路径 */
  path: string;
  /** 聚合哈希 (hex) */
  hash: string;
  /** 子项哈希 */
  children: FileHash[];
};

/** 索引持久化元数据 */
export type IndexMeta = {
  /** 工作区路径 */
  workspaceRoot: string;
  /** 已索引的模型列表（支持多模型共存） */
  models: Array<{
    source: "local" | "remote";
    name: string;
    dimension: number;
  }>;
  /** 上次全量索引时间 */
  lastFullIndex: number;
  /** 文件 → SHA-256 哈希映射 (增量检测，所有模型共享) */
  fileHashes: Record<string, string>;
};

/** 向量存储持久化格式 */
export type VectorStoreData = {
  /** 已存储的维度列表（兼容旧格式: 若为 number 则单维度） */
  dimensions: number[];
  /** chunk id → 向量 */
  vectors: Record<string, number[]>;
  /** chunk id → CodeChunk (不含 vector) */
  chunks: Record<string, Omit<CodeChunk, "vector">>;
};

/** 搜索结果 */
export type CodeSearchResult = {
  /** chunk 信息 */
  chunk: Omit<CodeChunk, "vector">;
  /** 余弦相似度得分 */
  score: number;
};

/** 索引进度回调 */
export type IndexProgress = {
  phase: "scanning" | "chunking" | "embedding" | "storing" | "done";
  /** 0-100 */
  percent: number;
  /** 当前处理文件 */
  currentFile?: string;
  /** 正在构建的模型（多模型共存时区分本地/远程） */
  model?: { source: "local" | "remote"; name: string };
};