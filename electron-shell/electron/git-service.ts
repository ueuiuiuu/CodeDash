/**
 * GitService — 主进程 Git 操作封装
 *
 * 职责:
 *  1. 封装所有 git 命令 (基于 simple-git)
 *  2. 定时轮询 git status 自动刷新
 *  3. 向渲染进程推送状态更新
 */

import { simpleGit, SimpleGit } from "simple-git";
import path from "node:path";
import type { BrowserWindow } from "electron";

// ─── 类型定义 ────────────────────────────────────────────

export type GitChangeType = " " | "M" | "A" | "D" | "R" | "C" | "U" | "?";

export interface GitFileStatus {
  path: string;
  index: GitChangeType;       // 暂存区状态
  workingTree: GitChangeType; // 工作区状态
}

export interface GitStatusInfo {
  current: string;            // 当前分支名
  tracking: string | null;    // 上游分支
  files: GitFileStatus[];     // 变更文件列表
  ahead: number;
  behind: number;
  isRepo: boolean;
}

export interface GitDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];            // 每行以 ' ', '+', '-' 开头
}

export interface GitFileDiff {
  file: string;
  hunks: GitDiffHunk[];
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
  remote: boolean;
  tracking?: string;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  date: string;
  body?: string;
}

// ─── 解析工具 ────────────────────────────────────────────

/** 解析 git status --porcelain 输出 */
function parsePorcelain(raw: string): GitFileStatus[] {
  if (!raw.trim()) return [];
  return raw.split("\n").filter(Boolean).map((line) => {
    // 格式: XY path (重命名: X Y orig -> new)
    const index = (line[0] as GitChangeType) || " ";
    const tree = (line[1] as GitChangeType) || " ";
    let filePath = line.slice(3).trim();

    // 重命名格式: R  old -> new
    if (index === "R" || (index === "C" && filePath.includes(" -> "))) {
      filePath = filePath.split(" -> ").pop() || filePath;
    }

    // 去除引号
    filePath = filePath.replace(/^"/, "").replace(/"$/, "");

    return { path: filePath, index, workingTree: tree };
  });
}

/** 解析 unified diff 输出 */
function parseDiff(raw: string, file: string): GitFileDiff {
  const hunks: GitDiffHunk[] = [];
  const lines = raw.split("\n");

  for (const line of lines) {
    const hdr = line.match(/^@@ -(\d+),?(\d*) \+(\d+),?(\d*) @@/);
    if (hdr) {
      hunks.push({
        oldStart: Number(hdr[1]),
        oldLines: hdr[2] ? Number(hdr[2]) : 1,
        newStart: Number(hdr[3]),
        newLines: hdr[4] ? Number(hdr[4]) : 1,
        lines: [],
      });
    } else if (hunks.length > 0) {
      hunks[hunks.length - 1].lines.push(line);
    }
  }

  return { file, hunks };
}

// ─── GitService 类 ────────────────────────────────────────

export class GitService {
  private git: SimpleGit | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private repoRoot: string = "";
  private win: BrowserWindow | null = null;

  /** 打开仓库 */
  async open(repoPath: string, window: BrowserWindow): Promise<GitStatusInfo | null> {
    this.repoRoot = repoPath;
    this.win = window;

    // 关闭旧的轮询
    this.stopPolling();

    try {
      this.git = simpleGit(repoPath);
      const isRepo = await this.git.checkIsRepo();
      if (!isRepo) {
        this.git = null;
        return null;
      }
      const status = await this.refresh();
      this.startPolling();
      return status;
    } catch {
      this.git = null;
      return null;
    }
  }

  /** 关闭仓库 */
  close(): void {
    this.stopPolling();
    this.git = null;
    this.repoRoot = "";
    this.win = null;
  }

  /** 获取当前仓库状态，推送更新到渲染进程 */
  async refresh(): Promise<GitStatusInfo | null> {
    if (!this.git || !this.win) return null;

    try {
      const status = await this.git.status();
      const porcelainRaw = await this.git.raw("status", "--porcelain");

      const info: GitStatusInfo = {
        current: status.current || "",
        tracking: status.tracking || null,
        files: parsePorcelain(porcelainRaw),
        ahead: status.ahead || 0,
        behind: status.behind || 0,
        isRepo: true,
      };

      this.win.webContents.send("git:status-updated", info);
      return info;
    } catch {
      return null;
    }
  }

  /** 获取文件 diff（暂存区或工作区） */
  async getDiff(filePath: string, staged: boolean): Promise<GitFileDiff> {
    if (!this.git) throw new Error("Not a git repository");

    const args = ["diff"];
    if (staged) args.push("--cached");
    // 规范化路径
    const normPath = filePath.replace(/\\/g, "/");
    args.push("--", normPath);

    try {
      const raw = await this.git.raw(args);
      return parseDiff(raw, filePath);
    } catch (err: any) {
      throw new Error(`Failed to get diff: ${err.message}`);
    }
  }

  /** 获取指定文件相对于 HEAD 的完整 diff（用于编辑器 gutter） */
  async getFileDiffVsHead(filePath: string): Promise<string> {
    if (!this.git) throw new Error("Not a git repository");

    try {
      const normPath = filePath.replace(/\\/g, "/");
      // 先用 HEAD diff，如果文件是新文件（未跟踪/已暂存），再用 --cached
      let raw = await this.git.raw("diff", "HEAD", "--", normPath);
      // 补充暂存区未提交的 diff
      if (!raw.trim()) {
        raw = await this.git.raw("diff", "--cached", "--", normPath);
      }
      return raw;
    } catch {
      return "";
    }
  }

  /** 暂存文件 */
  async stageFile(filePath: string): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.add(filePath);
  }

  /** 暂存所有文件 */
  async stageAll(): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.add(".");
  }

  /** 取消暂存文件 */
  async unstageFile(filePath: string): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.raw("restore", "--staged", filePath);
  }

  /** 取消所有暂存 */
  async unstageAll(): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.raw("restore", "--staged", ".");
  }

  /** 丢弃工作区变更 */
  async discardFile(filePath: string): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.checkout(filePath);
  }

  /** 提交 */
  async commit(message: string): Promise<string> {
    if (!this.git) throw new Error("Not a git repository");
    const result = await this.git.commit(message);
    return result.commit || "";
  }

  /** 获取分支列表 */
  async getBranches(): Promise<GitBranchInfo[]> {
    if (!this.git) throw new Error("Not a git repository");

    const result = await this.git.branch();
    const branches: GitBranchInfo[] = [];

    // 本地分支
    for (const name of result.all) {
      branches.push({
        name,
        current: name === result.current,
        remote: name.startsWith("remotes/"),
        tracking: result.branches[name]?.tracking,
      });
    }

    return branches;
  }

  /** 切换分支 */
  async switchBranch(name: string): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.checkout(name);
  }

  /** 创建并切换分支 */
  async createBranch(name: string): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.checkoutLocalBranch(name);
  }

  /** 获取提交历史 */
  async getLog(maxCount: number = 50): Promise<GitCommitInfo[]> {
    if (!this.git) throw new Error("Not a git repository");

    const log = await this.git.log({ maxCount });
    return log.all.map((entry) => ({
      hash: entry.hash,
      shortHash: entry.hash.slice(0, 7),
      message: entry.message,
      author: entry.author_name,
      date: entry.date,
      body: entry.body,
    }));
  }

  /** Get diff summary between two commits for a file (or all files) */
  async getCommitDiff(commitHash: string): Promise<string> {
    if (!this.git) throw new Error("Not a git repository");
    try {
      return await this.git.raw("diff", `${commitHash}^!`);
    } catch {
      return "";
    }
  }

  /** Push */
  async push(): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.push();
  }

  /** Pull */
  async pull(): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.pull();
  }

  /** Fetch */
  async fetch(): Promise<void> {
    if (!this.git) throw new Error("Not a git repository");
    await this.git.fetch();
  }

  /** 获取提交图数据（结构化，用于前端渲染 Graph） */
  async getGraph(maxCount: number = 100): Promise<GitCommitInfo[]> {
    if (!this.git) throw new Error("Not a git repository");

    // 使用 %P 获取 parent hashes (空格分隔)
    const format = "%H|%h|%P|%s|%an|%ad";
    const raw = await this.git.raw([
      "log", "--all", `--max-count=${maxCount}`,
      `--format=${format}`, "--date=short",
    ]);

    return raw.split("\n").filter(Boolean).map((line) => {
      const [hash, shortHash, parentsRaw, message, author, date] = line.split("|");
      const parents = parentsRaw?.trim() ? parentsRaw.split(" ") : [];
      return {
        hash: hash || "",
        shortHash: shortHash || "",
        message: message || "",
        author: author || "",
        date: date || "",
        // @ts-expect-error 额外字段用于图渲染
        parents,
      } as any;
    }) as GitCommitInfo[];
  }

  /** 合并指定分支到当前分支 */
  async merge(branchName: string): Promise<string> {
    if (!this.git) throw new Error("Not a git repository");
    try {
      const result = await this.git.merge([branchName]);
      return result.summary || "merged";
    } catch (err: any) {
      // simple-git 在 merge conflict 时也会抛异常
      const msg = err?.git?.conflicts
        ? `Merge conflict in: ${err.git.conflicts.map((c: any) => c.file).join(", ")}`
        : (err.message || "Merge failed");
      throw new Error(msg);
    }
  }

  /** 执行原始 git 命令（仅限非破坏性查询，返回 stdout） */
  async raw(args: string[]): Promise<{ stdout: string; stderr: string }> {
    if (!this.git) throw new Error("Not a git repository");
    const result = await this.git.raw(args);
    return { stdout: result || "", stderr: "" };
  }

  /** 获取单个 commit 的详细信息 */
  async getCommitDetail(commitHash: string): Promise<{
    hash: string;
    shortHash: string;
    message: string;
    body: string;
    author: string;
    date: string;
    files: string[];
  }> {
    if (!this.git) throw new Error("Not a git repository");

    const format = "%H|%h|%s|%b|%an|%ad";
    const logRaw = await this.git.raw([
      "log", "-1", commitHash, `--format=${format}`, "--date=short",
    ]);
    const [hash, shortHash, message, body, author, date] = logRaw.split("|");

    // 获取变更文件列表
    const filesRaw = await this.git.raw([
      "diff-tree", "--no-commit-id", "--name-only", "-r", commitHash,
    ]);
    const files = filesRaw.trim().split("\n").filter(Boolean);

    return {
      hash: hash || commitHash,
      shortHash: shortHash || commitHash.slice(0, 7),
      message: message || "",
      body: body || "",
      author: author || "",
      date: date || "",
      files,
    };
  }

  /** 定时轮询 git status（2 秒间隔） */
  startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      this.refresh();
    }, 2000);
  }

  /** 停止轮询 */
  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

/** 全局单例 */
export const gitService = new GitService();