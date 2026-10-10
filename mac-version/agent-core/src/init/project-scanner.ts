/**
 * Project Scanner — 首次进入项目时自动探索并生成项目上下文
 *
 * 扫描工作目录中的关键配置文件，生成结构化的项目概览。
 * 结果作为 system message 注入，帮助 LLM 快速了解项目。
 */

import * as fs from "node:fs";
import * as path from "node:path";

export type ProjectInfo = {
  /** 项目类型描述，如 "Node.js / TypeScript"、"Rust / Cargo" */
  type: string;
  /** 项目名 */
  name?: string;
  /** 构建工具 */
  buildTool?: string;
  /** 关键脚本/命令 */
  scripts?: string[];
  /** 主要依赖（最多 15 个） */
  dependencies?: string[];
  /** 项目结构快照 */
  structure: string;
  /** 完整的项目上下文文本，用于注入 system message */
  contextText: string;
};

const CONFIG_FILES = [
  "package.json", "Cargo.toml", "pyproject.toml", "go.mod",
  "CMakeLists.txt", "pom.xml", "build.gradle", "build.gradle.kts",
  "Gemfile", "Project.toml", "dune-project", "opam",
  "composer.json", "DESCRIPTION", "setup.py", "setup.cfg",
  "Makefile", "justfile", "Rakefile", "cargo.toml",
];

const README_FILES = ["README.md", "README", "Readme.md"];

/** 安全读文件，限制大小 */
function safeRead(filePath: string, maxBytes: number = 8192): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(Math.min(stat.size, maxBytes));
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    return buf.toString("utf-8").replace(/\0/g, "");
  } catch {
    return null;
  }
}

/** 解析依赖从 package.json */
function parsePackageJson(content: string): { name?: string; scripts: string[]; deps: string[] } {
  try {
    const json = JSON.parse(content);
    const name = json.name ?? json.productName;
    const scripts = json.scripts
      ? Object.entries(json.scripts).map(([k, v]) => `${k}: ${v}`)
      : [];
    const deps = [
      ...Object.keys(json.dependencies ?? {}),
      ...Object.keys(json.devDependencies ?? {}),
    ];
    return { name, scripts, deps };
  } catch {
    return { scripts: [], deps: [] };
  }
}

/** 解析 Cargo.toml 基础信息 */
function parseCargoToml(content: string): { name?: string; deps: string[] } {
  const nameMatch = content.match(/^name\s*=\s*["']([^"']+)["']/m);
  const deps: string[] = [];
  const inDeps = content.match(/\[dependencies\]([\s\S]*?)(?=\[|\z)/);
  if (inDeps) {
    for (const line of inDeps[1].split("\n")) {
      const m = line.match(/^\s*(\w[\w-]*)/);
      if (m) deps.push(m[1]);
    }
  }
  return { name: nameMatch?.[1], deps };
}

/** 获取目录结构快照（3 层深，过滤 node_modules/.git/target 等） */
function snapshotStructure(dir: string, depth: number = 2, prefix: string = ""): string[] {
  if (depth < 0) return [];
  const lines: string[] = [];
  const IGNORE_DIRS = new Set(["node_modules", ".git", "target", "dist", "build", ".next", "__pycache__", ".cache", ".claude"]);
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const items = entries
      .filter((e) => !e.name.startsWith(".") || e.name === ".gitignore" || e.name === ".editorconfig")
      .filter((e) => !IGNORE_DIRS.has(e.name));
    for (const entry of items.slice(0, 30)) {
      const marker = entry.isDirectory() ? "/" : "";
      lines.push(`${prefix}  ${entry.name}${marker}`);
      if (entry.isDirectory()) {
        lines.push(...snapshotStructure(path.join(dir, entry.name), depth - 1, prefix + "    "));
      }
    }
  } catch { /* permission denied etc */ }
  return lines;
}

/**
 * 扫描工作目录，生成项目信息
 */
export function scanProject(workspaceRoot: string): ProjectInfo {
  const readmeText = README_FILES
    .map((name) => safeRead(path.join(workspaceRoot, name), 4096))
    .find((t) => t !== null);

  // 读取关键配置文件
  let projectName: string | undefined;
  let scripts: string[] = [];
  let allDeps: string[] = [];
  let buildTool = "unknown";

  for (const cfg of CONFIG_FILES) {
    const content = safeRead(path.join(workspaceRoot, cfg));
    if (!content) continue;

    if (cfg === "package.json") {
      const pkg = parsePackageJson(content);
      projectName ??= pkg.name;
      scripts.push(...pkg.scripts);
      allDeps.push(...pkg.deps);
      buildTool = pkg.deps.length > 0 || scripts.length > 0 ? "npm/pnpm/yarn" : buildTool;
    } else if (cfg === "Cargo.toml") {
      const cargo = parseCargoToml(content);
      projectName ??= cargo.name;
      allDeps.push(...cargo.deps);
      buildTool = "cargo";
    } else if (cfg === "go.mod") {
      const moduleMatch = content.match(/^module\s+(\S+)/m);
      projectName ??= moduleMatch?.[1];
      buildTool = "go";
    } else if (cfg === "pyproject.toml") {
      const nameMatch = content.match(/^name\s*=\s*["']([^"']+)["']/m);
      projectName ??= nameMatch?.[1];
      buildTool = "python (pip/poetry)";
    } else if (cfg === "Makefile" && buildTool === "unknown") {
      buildTool = "make";
    } else if (cfg === "CMakeLists.txt" && buildTool === "unknown") {
      buildTool = "cmake";
    }
  }

  // 检测框架
  let framework = "";
  if (allDeps.some((d) => d.includes("react"))) framework = "React";
  else if (allDeps.some((d) => d.includes("vue"))) framework = "Vue";
  else if (allDeps.some((d) => d.includes("svelte"))) framework = "Svelte";
  else if (allDeps.some((d) => d.includes("next"))) framework = "Next.js";

  // 检测语言
  let lang = "unknown";
  const hasTs = fs.existsSync(path.join(workspaceRoot, "tsconfig.json"));
  const hasJs = fs.existsSync(path.join(workspaceRoot, "package.json"));
  const hasRust = fs.existsSync(path.join(workspaceRoot, "Cargo.toml"));
  const hasGo = fs.existsSync(path.join(workspaceRoot, "go.mod"));
  const hasPy = fs.existsSync(path.join(workspaceRoot, "pyproject.toml")) ||
    fs.existsSync(path.join(workspaceRoot, "setup.py"));

  if (hasTs) lang = "TypeScript";
  else if (hasRust) lang = "Rust";
  else if (hasGo) lang = "Go";
  else if (hasPy) lang = "Python";
  else if (hasJs) lang = "JavaScript";

  // 类型描述
  const typeParts = [lang];
  if (framework) typeParts.push(`/${framework}`);
  const type = typeParts.join("");

  // 目录结构快照
  const structureLines = snapshotStructure(workspaceRoot, 2);
  const structure = structureLines.join("\n");

  // 构建上下文文本
  const lines: string[] = [
    `[项目概览]`,
    `  类型: ${type}`,
    projectName ? `  名称: ${projectName}` : null,
    buildTool !== "unknown" ? `  构建: ${buildTool}` : null,
    framework ? `  框架: ${framework}` : null,
  ].filter(Boolean) as string[];

  if (scripts.length > 0) {
    lines.push(`  脚本: ${scripts.slice(0, 8).join(", ")}${scripts.length > 8 ? "..." : ""}`);
  }
  if (readmeText) {
    const firstLine = readmeText.split("\n").slice(0, 3).join("\n").slice(0, 200);
    lines.push(`  简介: ${firstLine}`);
  }
  if (allDeps.length > 0) {
    lines.push(`  主要依赖: ${allDeps.slice(0, 15).join(", ")}${allDeps.length > 15 ? "..." : ""}`);
  }

  lines.push("");
  lines.push("## 目录结构");
  lines.push(structure);

  const contextText = lines.join("\n");

  return {
    type,
    name: projectName,
    buildTool: buildTool !== "unknown" ? buildTool : undefined,
    scripts: scripts.slice(0, 8),
    dependencies: allDeps.slice(0, 15),
    structure,
    contextText,
  };
}
