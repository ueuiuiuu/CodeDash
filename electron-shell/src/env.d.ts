/// <reference types="vite/client" />

interface UDashAPI {
  agentRequest(method: string, params?: unknown): Promise<unknown>;
  onAgentNotification(callback: (method: string, params: unknown) => void): () => void;
  openFolder(): Promise<string | null>;
  scanDir(dirPath: string): Promise<any[]>;
  fileRead(filePath: string): Promise<{ content?: string; error?: string }>;
  fileWrite(filePath: string, content: string): Promise<{ success: boolean; error?: string }>;
  fileCreate(filePath: string): Promise<{ success: boolean; error?: string }>;
  dirCreate(dirPath: string): Promise<{ success: boolean; error?: string }>;
  fileDelete(targetPath: string): Promise<{ success: boolean; error?: string }>;
  fileRename(oldPath: string, newPath: string): Promise<{ success: boolean; error?: string }>;
  openExplorer(targetPath: string): Promise<{ success: boolean; error?: string }>;
  terminalCreate(winId: string, cwd: string): Promise<boolean>;
  terminalWrite(winId: string, data: string): void;
  terminalResize(winId: string, cols: number, rows: number): void;
  terminalKill(winId: string): void;
  onTerminalData(callback: (data: string) => void): () => void;
  onTerminalExit(callback: () => void): () => void;
  openTerminal(cwd: string): Promise<{ success: boolean; error?: string }>;
  windowMinimize(): void;
  windowMaximize(): void;
  windowClose(): void;
  windowIsMaximized(): Promise<boolean>;
  onWindowStateChange(callback: (isMaximized: boolean) => void): () => void;
  /** 读取项目配置 (.udash/project.json) */
  projectReadConfig(dirPath: string): Promise<{ type?: string; metadata?: Record<string, unknown> } | null>;
  /** 写入项目配置 (.udash/project.json) */
  projectWriteConfig(dirPath: string, config: { type: string; metadata?: Record<string, unknown>; settings?: Record<string, unknown> }): Promise<{ success: boolean; error?: string }>;
  /** 监听浏览器新开标签页请求 */
  onBrowserOpenTab(callback: (url: string) => void): () => void;
  /** 隐藏 BrowserView（保留页面状态） */
  browserHide(): Promise<void>;
  /** 监听 BrowserView 可见性变化 */
  onBrowserStateChange(callback: (state: { visible: boolean; url?: string; title?: string }) => void): () => void;
  /** 系统桌面通知（通过 Electron 主进程 Notification 模块） */
  notificationShow(title: string, body: string): Promise<{ success: boolean; error?: string }>;
  /** Vosk STT — 检查模型是否可用 */
  sttCheckModel(): Promise<{ available: boolean; modelPath?: string | null }>;
  /** Vosk STT — 识别 PCM 音频（base64 编码的 Int16 PCM, 16kHz mono） */
  sttRecognize(pcmBase64: string): Promise<{ success: boolean; text?: string; error?: string }>;
  /** Vosk STT — 设置模型目录（持久化到 userData） */
  sttSetModelPath(dirPath: string): Promise<{ success: boolean; error?: string }>;
  /** Vosk STT — 打开文件夹选择对话框 */
  sttOpenModelFolder(): Promise<string | null>;
  /** Vosk STT — 启动流式会话（持续监听） */
  sttStartStreaming(): Promise<{ success: boolean; error?: string }>;
  /** Vosk STT — 发送 16kHz Int16 PCM chunk（base64）到流式 worker */
  sttSendAudio(pcmBase64: string): Promise<{ success: boolean; error?: string }>;
  /** Vosk STT — 停止流式会话 */
  sttStopStreaming(): Promise<{ success: boolean }>;
  /** Vosk STT — 监听识别结果，返回取消监听的函数 */
  onSttResult(callback: (result: { type: string; text?: string; error?: string }) => void): () => void;
  /** 检查目录是否为空 */
  dirIsEmpty(dirPath: string): Promise<boolean>;
}

interface Window {
  udash: UDashAPI;
}