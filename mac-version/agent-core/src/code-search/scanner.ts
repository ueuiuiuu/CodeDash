/**
 * Scanner — 文件扫描 + .gitignore + Merkle 树
 *
 * 遍历目录树，根据 .gitignore 过滤，
 * 构建 Merkle 树计算每层哈希，快速识别变更。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import ignore from "ignore";
import type { FileHash, DirHash } from "./types.js";

/** 需要解析的文件扩展名 */
const CODE_EXTENSIONS = new Set([
  ".js", ".mjs", ".cjs",
  ".ts", ".tsx", ".mts", ".cts",
  ".py", ".pyi",
  ".jsx",
]);

/** Info 项目索引的文件扩展名 */
export const INFO_EXTENSIONS = new Set([
  // Markdown / 纯文本
  ".md", ".markdown", ".txt", ".text",
  // 文档
  ".rst", ".org",
  // 数据格式
  ".json", ".yaml", ".yml", ".xml", ".toml",
  // 配置文件
  ".ini", ".cfg", ".conf",
  // Web
  ".html", ".htm", ".css", ".svg",
  // 数据 / 日志
  ".csv", ".log",
  // 学术
  ".tex",
]);

/**
 * 检测目录是否为 UDash 自身源码目录。
 * 判断依据: 同时存在 agent-core/package.json 和 electron-shell/package.json，
 * 且两者的 name 字段都包含 "udash"。
 */
export function isUdashSourceDir(root: string): boolean {
  try {
    const ac = path.join(root, "agent-core", "package.json");
    const es = path.join(root, "electron-shell", "package.json");
    if (!fs.existsSync(ac) || !fs.existsSync(es)) return false;
    const acJson = JSON.parse(fs.readFileSync(ac, "utf-8"));
    const esJson = JSON.parse(fs.readFileSync(es, "utf-8"));
    return (
      typeof acJson.name === "string" &&
      acJson.name.toLowerCase().includes("udash") &&
      typeof esJson.name === "string" &&
      esJson.name.toLowerCase().includes("udash")
    );
  } catch {
    return false;
  }
}

/** 默认忽略目录 (即使 .gitignore 未列) */
const DEFAULT_IGNORE = [
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
  "coverage",
  ".code-index",
];

/** 计算文件 SHA-256 */
function sha256(content: string | Buffer): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

/** 从根目录加载 .gitignore 规则 */
function loadGitignore(root: string): ignore.Ignore {
  const ig = ignore().add(DEFAULT_IGNORE);
  const gitignorePath = path.join(root, ".gitignore");
  try {
    const content = fs.readFileSync(gitignorePath, "utf-8");
    ig.add(content);
  } catch {
    // 无 .gitignore 文件，使用默认忽略
  }
  return ig;
}

/**
 * 扫描目录，返回符合过滤条件的文件路径列表 (相对路径)。
 */
export function scanFiles(root: string): string[] {
  const ig = loadGitignore(root);
  const files: string[] = [];

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(root, fullPath).replace(/\\/g, "/");

      if (ig.ignores(relPath)) continue;

      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (CODE_EXTENSIONS.has(ext)) {
          files.push(relPath);
        }
      }
    }
  }

  walk(root);
  return files.sort();
}

/**
 * 扫描目录，仅返回 Info 项目支持的文件（文本/文档/数据格式等）。
 */
export function scanInfoFiles(root: string): string[] {
  const ig = loadGitignore(root);
  const files: string[] = [];

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(root, fullPath).replace(/\\/g, "/");

      if (ig.ignores(relPath)) continue;

      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (INFO_EXTENSIONS.has(ext)) {
          files.push(relPath);
        }
      }
    }
  }

  walk(root);
  return files.sort();
}

/**
 * 构建 Merkle 树文件哈希。
 * 返回 { fileHashes: Record<path, sha256>, rootHash: string }
 * 每个文件的哈希 = SHA-256(file_content)
 * 父目录的哈希 = SHA-256(children_hashes_concat)
 */
export function buildMerkleTree(
  root: string,
  files: string[],
): { fileHashes: Record<string, string>; rootHash: string } {
  const fileHashes: Record<string, string> = {};

  // 叶子层: 计算每个文件的哈希
  for (const relPath of files) {
    const fullPath = path.join(root, relPath);
    try {
      const content = fs.readFileSync(fullPath);
      fileHashes[relPath] = sha256(content);
    } catch {
      // 文件读取失败 (权限等), 跳过
    }
  }

  // 构建目录树结构
  interface TreeNode {
    type: "file" | "dir";
    name: string;
    hash: string;
    children?: TreeNode[];
  }

  const dirMap = new Map<string, TreeNode>();
  dirMap.set("", { type: "dir", name: "", hash: "", children: [] });

  // 确保所有父目录存在
  for (const relPath of files) {
    const parts = relPath.split("/");
    for (let i = 0; i < parts.length - 1; i++) {
      const dirPath = parts.slice(0, i + 1).join("/");
      if (!dirMap.has(dirPath)) {
        dirMap.set(dirPath, { type: "dir", name: parts[i], hash: "", children: [] });
      }
    }
  }

  // 挂载文件叶子
  for (const relPath of files) {
    const hash = fileHashes[relPath];
    if (!hash) continue;

    const parentDir = relPath.includes("/") ? relPath.substring(0, relPath.lastIndexOf("/")) : "";
    const parent = dirMap.get(parentDir);
    if (parent?.children) {
      const fileName = relPath.split("/").pop()!;
      parent.children.push({ type: "file", name: fileName, hash });
    }
  }

  // 挂载子目录到父目录
  for (const [dirPath, node] of dirMap) {
    if (dirPath === "") continue;
    const parentDir = dirPath.includes("/") ? dirPath.substring(0, dirPath.lastIndexOf("/")) : "";
    const parent = dirMap.get(parentDir);
    if (parent?.children && !parent.children.some((c) => c.name === node.name)) {
      parent.children.push(node);
    }
  }

  // 自底向上计算目录哈希
  function computeHash(node: TreeNode): string {
    if (node.type === "file") return node.hash;
    if (!node.children || node.children.length === 0) return sha256("");
    const sorted = [...node.children].sort((a, b) => a.name.localeCompare(b.name));
    const concat = sorted.map((c) => computeHash(c)).join("");
    node.hash = sha256(concat);
    return node.hash;
  }

  const rootHash = computeHash(dirMap.get("")!);

  return { fileHashes, rootHash };
}

/**
 * 对比新旧 Merkle 树，返回变更文件列表。
 * @param oldHashes 上次索引的文件哈希映射
 * @param newFiles 当前文件列表
 * @param root 工作区根目录
 * @returns { changed: string[], deleted: string[] }
 */
export function diffMerkle(
  oldHashes: Record<string, string>,
  newFiles: string[],
  root: string,
): { changed: string[]; deleted: string[] } {
  const changed: string[] = [];
  const newSet = new Set(newFiles);

  // 新增或修改的文件
  for (const relPath of newFiles) {
    const oldHash = oldHashes[relPath];
    if (!oldHash) {
      changed.push(relPath); // 新增
    } else {
      // 检查内容是否变更
      const fullPath = path.join(root, relPath);
      try {
        const content = fs.readFileSync(fullPath);
        const newHash = sha256(content);
        if (newHash !== oldHash) {
          changed.push(relPath);
        }
      } catch {
        // 读取失败视为未变更
      }
    }
  }

  // 删除的文件
  const deleted = Object.keys(oldHashes).filter((p) => !newSet.has(p));

  return { changed, deleted };
}