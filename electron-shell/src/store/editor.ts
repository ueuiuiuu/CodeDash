/**
 * 编辑器状态管理 (简易 React Hook 风格)
 */

export type FileNode = {
  name: string;
  path: string;
  isDir: boolean;
  children?: FileNode[];
};

export type EditorState = {
  openFiles: string[];
  activeFile: string | null;
  fileContents: Record<string, string>;
  workspaceRoot: string;
  fileTree: FileNode[];
};

let _state: EditorState = {
  openFiles: [],
  activeFile: null,
  fileContents: {},
  workspaceRoot: "",
  fileTree: [],
};

const _listeners = new Set<() => void>();

function notify(): void {
  for (const fn of _listeners) fn();
}

export const editorStore = {
  get state(): Readonly<EditorState> {
    return _state;
  },

  subscribe(fn: () => void): () => void {
    _listeners.add(fn);
    return () => _listeners.delete(fn);
  },

  /** 设置工作区根目录 */
  setWorkspaceRoot(root: string): void {
    _state.workspaceRoot = root;
    notify();
  },

  /** 更新文件树 */
  setFileTree(tree: FileNode[]): void {
    _state.fileTree = tree;
    notify();
  },

  /** 打开文件 */
  openFile(filePath: string, content: string): void {
    if (!_state.openFiles.includes(filePath)) {
      _state.openFiles = [..._state.openFiles, filePath];
    }
    _state.activeFile = filePath;
    _state.fileContents = { ..._state.fileContents, [filePath]: content };
    notify();
  },

  /** 关闭文件 */
  closeFile(filePath: string): void {
    const idx = _state.openFiles.indexOf(filePath);
    if (idx === -1) return;

    _state.openFiles = _state.openFiles.filter((f) => f !== filePath);
    const newContents = { ..._state.fileContents };
    delete newContents[filePath];
    _state.fileContents = newContents;

    if (_state.activeFile === filePath) {
      _state.activeFile = _state.openFiles[0] ?? null;
    }
    notify();
  },

  /** 切换活动文件 */
  setActiveFile(filePath: string): void {
    _state.activeFile = filePath;
    notify();
  },

  /** 更新已打开文件的内容 */
  updateFileContent(filePath: string, content: string): void {
    _state.fileContents = { ..._state.fileContents, [filePath]: content };
    notify();
  },
};