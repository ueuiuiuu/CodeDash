/**
 * Preload 脚本 — 暴露安全的 IPC API 给渲染进程
 */
import { contextBridge, ipcRenderer } from "electron";
const api = {
    /** 向 agent-core 发送 JSON-RPC 请求 */
    agentRequest: (method, params) => {
        return ipcRenderer.invoke("agent:request", method, params);
    },
    /** 监听 agent-core 的通知 (如 stream events) */
    onAgentNotification: (callback) => {
        const handler = (_e, data) => {
            callback(data.method, data.params);
        };
        ipcRenderer.on("agent:notification", handler);
        return () => ipcRenderer.removeListener("agent:notification", handler);
    },
    /** 打开文件夹选择对话框 */
    openFolder: async () => {
        return ipcRenderer.invoke("dialog:openFolder");
    },
    /** 扫描目录返回文件树 */
    scanDir: async (dirPath) => {
        return ipcRenderer.invoke("dir:scan", dirPath);
    },
    /** 直接读取文件内容 */
    fileRead: async (filePath) => {
        return ipcRenderer.invoke("file:read", filePath);
    },
    /** 直接写入文件内容 */
    fileWrite: async (filePath, content) => {
        return ipcRenderer.invoke("file:write", filePath, content);
    },
    /** 创建空文件 */
    fileCreate: async (filePath) => {
        return ipcRenderer.invoke("file:create", filePath);
    },
    /** 创建文件夹 */
    dirCreate: async (dirPath) => {
        return ipcRenderer.invoke("dir:create", dirPath);
    },
    /** 删除文件或文件夹 */
    fileDelete: async (targetPath) => {
        return ipcRenderer.invoke("file:delete", targetPath);
    },
    /** 重命名文件或文件夹 */
    fileRename: async (oldPath, newPath) => {
        return ipcRenderer.invoke("file:rename", oldPath, newPath);
    },
    /** 在资源管理器中打开 */
    openExplorer: async (targetPath) => {
        return ipcRenderer.invoke("shell:openExplorer", targetPath);
    },
    // ---- 终端 API ----
    /** 创建终端 PTY */
    terminalCreate: async (winId, cwd) => {
        return ipcRenderer.invoke("terminal:create", winId, cwd);
    },
    /** 向终端写入数据 */
    terminalWrite(winId, data) {
        ipcRenderer.send("terminal:write", winId, data);
    },
    /** 调整终端大小 */
    terminalResize(winId, cols, rows) {
        ipcRenderer.send("terminal:resize", winId, cols, rows);
    },
    /** 销毁终端 */
    terminalKill(winId) {
        ipcRenderer.send("terminal:kill", winId);
    },
    /** 打开外部终端 (Powershell 优先) */
    openTerminal: async (cwd) => {
        return ipcRenderer.invoke("shell:openTerminal", cwd);
    },
    // ---- 窗口控制 ----
    windowMinimize: () => ipcRenderer.send("window:minimize"),
    windowMaximize: () => ipcRenderer.send("window:maximize"),
    windowClose: () => ipcRenderer.send("window:close"),
    windowIsMaximized: () => ipcRenderer.invoke("window:isMaximized"),
    onWindowStateChange: (callback) => {
        const handler = (_e, isMaximized) => callback(isMaximized);
        ipcRenderer.on("window:state-change", handler);
        return () => ipcRenderer.removeListener("window:state-change", handler);
    },
    /** 监听终端数据输出 */
    onTerminalData(callback) {
        const handler = (_e, payload) => {
            callback(payload.data);
        };
        ipcRenderer.on("terminal:data", handler);
        return () => ipcRenderer.removeListener("terminal:data", handler);
    },
    /** 监听终端退出 */
    onTerminalExit(callback) {
        const handler = () => callback();
        ipcRenderer.on("terminal:exit", handler);
        return () => ipcRenderer.removeListener("terminal:exit", handler);
    },
    // ---- 项目配置 ----
    /** 读取项目配置 (.udash/project.json) */
    projectReadConfig: async (dirPath) => {
        return ipcRenderer.invoke("project:readConfig", dirPath);
    },
    /** 写入项目配置 (.udash/project.json) */
    projectWriteConfig: async (dirPath, config) => {
        return ipcRenderer.invoke("project:writeConfig", dirPath, config);
    },
    /** 检查目录是否为空 */
    dirIsEmpty: async (dirPath) => {
        return ipcRenderer.invoke("dir:isEmpty", dirPath);
    },
    // ---- 浏览器新标签页 ----
    /** 监听主进程拦截到的新窗口请求 → 在渲染进程中转为浏览器新标签 */
    onBrowserOpenTab: (callback) => {
        const handler = (_e, url) => callback(url);
        ipcRenderer.on("browser:open-tab", handler);
        return () => ipcRenderer.removeListener("browser:open-tab", handler);
    },
};
contextBridge.exposeInMainWorld("udash", api);
