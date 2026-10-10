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
  /** 虚拟文档（learn://...）的标签标题；真实文件不记录，由路径推导 */
  tabTitles: Record<string, string>;
  workspaceRoot: string;
  fileTree: FileNode[];
};

let _state: EditorState = {
  openFiles: [],
  activeFile: null,
  fileContents: {},
  tabTitles: {},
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
    const newTitles = { ..._state.tabTitles };
    delete newTitles[filePath];
    _state.tabTitles = newTitles;

    if (_state.activeFile === filePath) {
      _state.activeFile = _state.openFiles[0] ?? null;
    }
    notify();
  },

  /**
   * 打开虚拟文档（learn://... 这类非磁盘路径）。
   * 不写入 fileContents，标题单独记录在 tabTitles。
   */
  openVirtualDoc(key: string, title?: string): void {
    if (!_state.openFiles.includes(key)) {
      _state.openFiles = [..._state.openFiles, key];
    }
    _state.activeFile = key;
    if (title) {
      _state.tabTitles = { ..._state.tabTitles, [key]: title };
    }
    notify();
  },

  /**
   * 用新的虚拟文档替换旧的虚拟文档，保持标签在标签栏中的位置。
   *
   * 用途：题目窗口里的「上一题 / 下一题」——在同一个窗口内换题，
   * 而不是每换一题就多开一个标签。
   * 若新文档已经在别的标签里打开，则关掉旧标签并激活已有的新标签。
   */
  replaceVirtualDoc(oldKey: string, newKey: string, title?: string): void {
    if (!oldKey || !newKey || oldKey === newKey) return;

    const titles = { ..._state.tabTitles };
    delete titles[oldKey];
    if (title) titles[newKey] = title;

    const idx = _state.openFiles.indexOf(oldKey);
    if (idx === -1) {
      // 旧标签已不存在（例如被手动关掉）：退化成普通打开
      if (!_state.openFiles.includes(newKey)) {
        _state.openFiles = [..._state.openFiles, newKey];
      }
      _state.tabTitles = titles;
      _state.activeFile = newKey;
      notify();
      return;
    }

    if (_state.openFiles.includes(newKey)) {
      // 新文档已在别处打开：移除旧标签，切到已存在的新标签
      _state.openFiles = _state.openFiles.filter((f) => f !== oldKey);
      _state.activeFile = newKey;
    } else {
      const openFiles = [..._state.openFiles];
      openFiles[idx] = newKey;
      _state.openFiles = openFiles;
      if (_state.activeFile === oldKey) _state.activeFile = newKey;
    }
    _state.tabTitles = titles;
    notify();
  },

  /** 更新虚拟文档的标签标题（例如题库文件夹加载出真实名字后） */
  setTabTitle(key: string, title: string): void {
    if (_state.tabTitles[key] === title) return;
    _state.tabTitles = { ..._state.tabTitles, [key]: title };
    notify();
  },

  /** 关闭所有虚拟文档（切换项目时调用） */
  closeAllVirtualDocs(): void {
    const virtual = _state.openFiles.filter((f) => f.startsWith("learn://"));
    if (virtual.length === 0) return;
    _state.openFiles = _state.openFiles.filter((f) => !f.startsWith("learn://"));
    const titles = { ..._state.tabTitles };
    for (const v of virtual) delete titles[v];
    _state.tabTitles = titles;
    if (_state.activeFile && _state.activeFile.startsWith("learn://")) {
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