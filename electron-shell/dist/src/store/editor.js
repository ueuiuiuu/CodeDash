/**
 * 编辑器状态管理 (简易 React Hook 风格)
 */
let _state = {
    openFiles: [],
    activeFile: null,
    fileContents: {},
    workspaceRoot: "",
    fileTree: [],
};
const _listeners = new Set();
function notify() {
    for (const fn of _listeners)
        fn();
}
export const editorStore = {
    get state() {
        return _state;
    },
    subscribe(fn) {
        _listeners.add(fn);
        return () => _listeners.delete(fn);
    },
    /** 设置工作区根目录 */
    setWorkspaceRoot(root) {
        _state.workspaceRoot = root;
        notify();
    },
    /** 更新文件树 */
    setFileTree(tree) {
        _state.fileTree = tree;
        notify();
    },
    /** 打开文件 */
    openFile(filePath, content) {
        if (!_state.openFiles.includes(filePath)) {
            _state.openFiles = [..._state.openFiles, filePath];
        }
        _state.activeFile = filePath;
        _state.fileContents = { ..._state.fileContents, [filePath]: content };
        notify();
    },
    /** 关闭文件 */
    closeFile(filePath) {
        const idx = _state.openFiles.indexOf(filePath);
        if (idx === -1)
            return;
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
    setActiveFile(filePath) {
        _state.activeFile = filePath;
        notify();
    },
    /** 更新已打开文件的内容 */
    updateFileContent(filePath, content) {
        _state.fileContents = { ..._state.fileContents, [filePath]: content };
        notify();
    },
};
