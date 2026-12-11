/**
 * Auto Memory — 自动记忆系统
 *
 * 类似 Claude Code 的 Auto Memory，自动保存项目级别的经验、构建命令、
 * 调试记录和架构决策到 ~/.udash/memory/<project-hash>/。
 * 每轮会话开始时自动加载，跨会话累积。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { createHash } from "node:crypto";

const MEMORY_ROOT = path.join(os.homedir(), ".udash", "memory");
const INDEX_MAX_LINES = 200;
const ENTRY_MAX_CHARS = 8000;
const TOTAL_LOAD_MAX_CHARS = 25000;

/** 获取项目记忆目录 */
function getProjectDir(workspaceRoot: string): string {
  const hash = createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 12);
  return path.join(MEMORY_ROOT, hash);
}

/** 获取 INDEX.md 路径 */
function indexPath(workspaceRoot: string): string {
  return path.join(getProjectDir(workspaceRoot), "INDEX.md");
}

/** 确保记忆目录存在 */
function ensureDir(workspaceRoot: string): void {
  const dir = getProjectDir(workspaceRoot);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/**
 * 保存一条自动记忆。
 * 由 LLM 通过 auto_memory 工具调用，记录有价值的经验。
 */
export function saveAutoMemory(
  workspaceRoot: string,
  topic: string,
  content: string,
): { success: boolean; output: string; error?: string } {
  try {
    ensureDir(workspaceRoot);
    const dir = getProjectDir(workspaceRoot);

    // 生成文件名：topic 的前 30 字符 + 日期
    const safeTopic = topic
      .toLowerCase()
      .replace(/[^a-z0-9一-鿿]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 30);
    const date = new Date().toISOString().split("T")[0];
    const fileName = `${safeTopic}-${date}.md`;
    const filePath = path.join(dir, fileName);

    // 如果同一 topic 同一天已有记录，追加而非覆盖
    let existing = "";
    try {
      if (fs.existsSync(filePath)) {
        existing = fs.readFileSync(filePath, "utf-8");
      }
    } catch {}

    const entry = existing
      ? existing + `\n---\n## ${date}\n${content}`
      : `# ${topic}\n\n**记录时间**: ${date}\n\n${content}`;

    // 截断到最大长度
    const trimmed = entry.length > ENTRY_MAX_CHARS
      ? entry.slice(0, ENTRY_MAX_CHARS) + "\n\n... (truncated)"
      : entry;

    fs.writeFileSync(filePath, trimmed, "utf-8");

    // 更新 INDEX.md
    updateIndex(dir, topic, fileName);

    return { success: true, output: `Auto memory saved: ${topic} (${trimmed.length} chars)` };
  } catch (err) {
    return {
      success: false,
      output: "",
      error: `Failed to save auto memory: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** 更新 INDEX.md */
function updateIndex(dir: string, topic: string, fileName: string): void {
  const indexPath = path.join(dir, "INDEX.md");
  let lines: string[] = [];
  try {
    if (fs.existsSync(indexPath)) {
      lines = fs.readFileSync(indexPath, "utf-8").split("\n").filter(Boolean);
    }
  } catch {}

  const date = new Date().toISOString().split("T")[0];
  const entryLine = `- [${topic}](${fileName}) — ${date}`;

  // 同 topic 替换旧行，否则追加
  const existingIdx = lines.findIndex((l) => l.includes(`](${fileName.split("-")[0]}`));
  if (existingIdx >= 0) {
    lines[existingIdx] = entryLine;
  } else {
    lines.push(entryLine);
  }

  // 截断到最大行数
  if (lines.length > INDEX_MAX_LINES) {
    lines = lines.slice(-INDEX_MAX_LINES);
  }

  // INDEX.md 头
  const header = `# Auto Memory Index\n\n> 自动记录的项目经验、构建命令、调试记录和架构决策。\n> 由 LLM 在对话中自动保存，下次会话自动加载。\n\n`;
  fs.writeFileSync(indexPath, header + lines.join("\n") + "\n", "utf-8");
}

/**
 * 加载项目的所有自动记忆。
 * 返回格式化文本，总长度不超过 TOTAL_LOAD_MAX_CHARS。
 */
export function loadAutoMemories(workspaceRoot: string): string {
  const dir = getProjectDir(workspaceRoot);
  if (!fs.existsSync(dir)) return "";

  const indexPath = path.join(dir, "INDEX.md");
  if (!fs.existsSync(indexPath)) return "";

  let result = "";
  let totalChars = 0;

  try {
    const indexContent = fs.readFileSync(indexPath, "utf-8");
    result += indexContent + "\n\n";
    totalChars += indexContent.length;

    // 解析 INDEX.md 获取条目文件
    const entryFiles: string[] = [];
    for (const line of indexContent.split("\n")) {
      const m = line.match(/\[([^\]]+)\]\(([^)]+)\)/);
      if (m && m[2]) entryFiles.push(m[2]);
    }

    // 从最新的开始加载
    for (const file of entryFiles.reverse()) {
      if (totalChars >= TOTAL_LOAD_MAX_CHARS) break;
      const filePath = path.join(dir, file);
      try {
        if (!fs.existsSync(filePath)) continue;
        const content = fs.readFileSync(filePath, "utf-8");
        const remaining = TOTAL_LOAD_MAX_CHARS - totalChars;
        const slice = content.length > remaining ? content.slice(0, remaining) + "\n... (truncated)" : content;
        result += slice + "\n\n---\n\n";
        totalChars += slice.length + 4;
      } catch {}
    }
  } catch {
    return "";
  }

  return result || "";
}

/**
 * 清除过期的记忆（保留最近 30 天内更新的条目）。
 * 由 auto_memory 工具定期触发。
 */
export function cleanAutoMemory(workspaceRoot: string): { removed: number } {
  const dir = getProjectDir(workspaceRoot);
  if (!fs.existsSync(dir)) return { removed: 0 };

  let removed = 0;
  const now = Date.now();
  const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

  try {
    for (const file of fs.readdirSync(dir)) {
      if (file === "INDEX.md") continue;
      const filePath = path.join(dir, file);
      try {
        const stat = fs.statSync(filePath);
        if (now - stat.mtimeMs > THIRTY_DAYS) {
          fs.unlinkSync(filePath);
          removed++;
        }
      } catch {}
    }
  } catch {}

  if (removed > 0) {
    // 重建 INDEX.md
    const indexPath = path.join(dir, "INDEX.md");
    try {
      const lines: string[] = [];
      for (const file of fs.readdirSync(dir)) {
        if (file === "INDEX.md") continue;
        const m = file.match(/^(.+?)-\d{4}-\d{2}-\d{2}\.md$/);
        if (m) {
          const topic = m[1].replace(/-/g, " ");
          const dateMatch = file.match(/(\d{4}-\d{2}-\d{2})/);
          const date = dateMatch ? dateMatch[1] : "unknown";
          lines.push(`- [${topic}](${file}) — ${date}`);
        }
      }
      const header = `# Auto Memory Index\n\n> 自动记录的项目经验、构建命令、调试记录和架构决策。\n> 由 LLM 在对话中自动保存，下次会话自动加载。\n\n`;
      fs.writeFileSync(indexPath, header + lines.sort().join("\n") + "\n", "utf-8");
    } catch {}
  }

  return { removed };
}
