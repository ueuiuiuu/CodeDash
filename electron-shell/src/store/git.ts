/**
 * Git 状态管理 (遵循现有 store/ 的自定义订阅模式)
 *
 * 职责:
 *  1. 持有 git status / branches / log 等状态
 *  2. 通过 IPC 与主进程 GitService 通信
 *  3. 提供 React Hook 风格的 subscribe 接口
 */

// ─── 类型 ────────────────────────────────────────────────

export type GitChangeType = " " | "M" | "A" | "D" | "R" | "C" | "U" | "?";

export interface GitFileStatus {
  path: string;
  index: GitChangeType;
  workingTree: GitChangeType;
}

export interface GitStatusInfo {
  current: string;
  tracking: string | null;
  files: GitFileStatus[];
  ahead: number;
  behind: number;
  isRepo: boolean;
}

export interface GitDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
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

export interface GitState {
  status: GitStatusInfo | null;
  diff: GitFileDiff | null;
  diffFile: string | null;
  branches: GitBranchInfo[];
  log: GitCommitInfo[];
  loading: boolean;
}

// ─── 状态 ────────────────────────────────────────────────

let _state: GitState = {
  status: null,
  diff: null,
  diffFile: null,
  branches: [],
  log: [],
  loading: false,
};

const _listeners = new Set<() => void>();

function notify(): void {
  for (const fn of _listeners) fn();
}

// ─── 文件状态索引 (快速查询) ────────────────────────────

/** 构建文件路径 → 变更状态的快速索引 */
function buildFileIndex(): Map<string, GitChangeType> {
  const map = new Map<string, GitChangeType>();
  if (!_state.status?.files) return map;
  for (const f of _state.status.files) {
    // workingTree 优先（排除 untracked），再取 index
    const type = f.workingTree !== "?" && f.workingTree !== " " ? f.workingTree
      : f.index !== "?" && f.index !== " " ? f.index
      : "U";  // untracked
    map.set(f.path, type);
  }
  return map;
}

// ─── IPC 桥接函数 ────────────────────────────────────────

/** channel → preload method 映射 */
const CHANNEL_MAP: Record<string, string> = {
  "git:open": "gitOpen",
  "git:close": "gitClose",
  "git:refresh": "gitRefresh",
  "git:diff": "gitDiff",
  "git:diff-vs-head": "gitDiffVsHead",
  "git:stage-file": "gitStageFile",
  "git:stage-all": "gitStageAll",
  "git:unstage-file": "gitUnstageFile",
  "git:unstage-all": "gitUnstageAll",
  "git:discard-file": "gitDiscardFile",
  "git:commit": "gitCommit",
  "git:branches": "gitBranches",
  "git:switch-branch": "gitSwitchBranch",
  "git:create-branch": "gitCreateBranch",
  "git:log": "gitLog",
  "git:commit-diff": "gitCommitDiff",
  "git:push": "gitPush",
  "git:pull": "gitPull",
  "git:fetch": "gitFetch",
  "git:graph": "gitGraph",
  "git:merge": "gitMerge",
  "git:raw": "gitRaw",
  "git:commit-detail": "gitCommitDetail",
};

async function ipcInvoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const udash = (window as any).udash;
  const method = CHANNEL_MAP[channel];
  if (udash && method && typeof udash[method] === "function") {
    return udash[method](...args);
  }
  return Promise.reject(new Error(`IPC not available: ${channel}`));
}

// ─── Store API ────────────────────────────────────────────

export const gitStore = {
  get state(): Readonly<GitState> {
    return _state;
  },

  subscribe(fn: () => void): () => void {
    _listeners.add(fn);
    return () => { _listeners.delete(fn); };
  },

  /** 获取文件状态索引 */
  getFileIndex(): Map<string, GitChangeType> {
    return buildFileIndex();
  },

  /** 获取单个文件变更类型 */
  getFileStatus(filePath: string): GitChangeType | null {
    const idx = buildFileIndex();
    return idx.get(filePath) || null;
  },

  /** 初始化 Git 仓库监听（在主进程打开仓库） */
  async open(repoPath: string): Promise<boolean> {
    _state.loading = true;
    notify();
    try {
      const info = await ipcInvoke<GitStatusInfo>("git:open", repoPath);
      if (info?.isRepo) {
        _state.status = info;
        // 同时拉取分支列表
        const branches = await ipcInvoke<GitBranchInfo[]>("git:branches");
        _state.branches = branches;
        _state.loading = false;
        notify();
        return true;
      }
      _state.status = { isRepo: false, current: "", tracking: null, files: [], ahead: 0, behind: 0 };
      _state.loading = false;
      notify();
      return false;
    } catch {
      _state.status = { isRepo: false, current: "", tracking: null, files: [], ahead: 0, behind: 0 };
      _state.loading = false;
      notify();
      return false;
    }
  },

  /** 关闭 Git */
  async close(): Promise<void> {
    await ipcInvoke("git:close");
    _state = { status: null, diff: null, diffFile: null, branches: [], log: [], loading: false };
    notify();
  },

  /** 刷新状态 */
  async refresh(): Promise<void> {
    _state.loading = true;
    notify();
    try {
      const info = await ipcInvoke<GitStatusInfo>("git:refresh");
      if (info) _state.status = info;
    } catch { /* ignore */ }
    _state.loading = false;
    notify();
  },

  /** 获取文件 diff */
  async getDiff(filePath: string, staged: boolean = false): Promise<GitFileDiff> {
    const diff = await ipcInvoke<GitFileDiff>("git:diff", filePath, staged);
    _state.diff = diff;
    _state.diffFile = filePath;
    notify();
    return diff;
  },

  /** 获取文件 vs HEAD diff（用于编辑器 gutter） */
  async getFileDiffVsHead(filePath: string): Promise<string> {
    return ipcInvoke<string>("git:diff-vs-head", filePath);
  },

  /** 暂存 */
  async stageFile(filePath: string): Promise<void> {
    await ipcInvoke("git:stage-file", filePath);
    await this.refresh();
  },

  /** 暂存全部 */
  async stageAll(): Promise<void> {
    await ipcInvoke("git:stage-all");
    await this.refresh();
  },

  /** 取消暂存 */
  async unstageFile(filePath: string): Promise<void> {
    await ipcInvoke("git:unstage-file", filePath);
    await this.refresh();
  },

  /** 取消全部暂存 */
  async unstageAll(): Promise<void> {
    await ipcInvoke("git:unstage-all");
    await this.refresh();
  },

  /** 丢弃变更 */
  async discardFile(filePath: string): Promise<void> {
    await ipcInvoke("git:discard-file", filePath);
    await this.refresh();
  },

  /** 提交 */
  async commit(message: string): Promise<void> {
    await ipcInvoke("git:commit", message);
    await this.refresh();
  },

  /** 获取分支列表 */
  async getBranches(): Promise<GitBranchInfo[]> {
    const branches = await ipcInvoke<GitBranchInfo[]>("git:branches");
    _state.branches = branches;
    notify();
    return branches;
  },

  /** 切换分支 */
  async switchBranch(name: string): Promise<void> {
    await ipcInvoke("git:switch-branch", name);
    await this.refresh();
    await this.getBranches();
  },

  /** 创建分支 */
  async createBranch(name: string): Promise<void> {
    await ipcInvoke("git:create-branch", name);
    await this.refresh();
    await this.getBranches();
  },

  /** 获取提交日志 */
  async getLog(maxCount: number = 50): Promise<GitCommitInfo[]> {
    const log = await ipcInvoke<GitCommitInfo[]>("git:log", maxCount);
    _state.log = log;
    notify();
    return log;
  },

  /** Push */
  async push(): Promise<void> {
    await ipcInvoke("git:push");
    await this.refresh();
  },

  /** Pull */
  async pull(): Promise<void> {
    await ipcInvoke("git:pull");
    await this.refresh();
  },

  /** Fetch */
  async fetch(): Promise<void> {
    await ipcInvoke("git:fetch");
    await this.refresh();
  },

  /** 获取某个 commit 的 diff */
  async getCommitDiff(commitHash: string): Promise<string> {
    return ipcInvoke<string>("git:commit-diff", commitHash);
  },

  /** 获取提交图数据 */
  async getGraph(maxCount: number = 100): Promise<any[]> {
    return ipcInvoke<any[]>("git:graph", maxCount);
  },

  /** 合并分支 */
  async mergeBranch(branchName: string): Promise<{ summary: string }> {
    return ipcInvoke<{ summary: string }>("git:merge", branchName);
  },

  /** 执行原始 git 命令 */
  async raw(args: string[]): Promise<{ stdout: string; stderr: string }> {
    return ipcInvoke<{ stdout: string; stderr: string }>("git:raw", args);
  },

  /** 获取 commit 详情 */
  async getCommitDetail(commitHash: string): Promise<any> {
    return ipcInvoke<any>("git:commit-detail", commitHash);
  },
};

// ─── 注册主进程推送监听 ──────────────────────────────────

export function initGitListener(): () => void {
  const udash = (window as any).udash;

  if (udash?.onGitStatusUpdated) {
    return udash.onGitStatusUpdated((info: GitStatusInfo) => {
      _state.status = info;
      _state.loading = false;
      notify();
    });
  }

  // 非 Electron 环境或无 preload 时返回空函数
  return () => {};
}