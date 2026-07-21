/**
 * Automation 类型定义
 */

export type ScheduleMode = "once" | "daily" | "weekly" | "interval";

export type OnceSchedule = { mode: "once"; datetime: string };
export type DailySchedule = { mode: "daily"; times: string[] };
export type WeeklySchedule = { mode: "weekly"; days: Array<{ dayOfWeek: number; time: string }> };
export type IntervalSchedule = { mode: "interval"; minutes: number };

export type Schedule = OnceSchedule | DailySchedule | WeeklySchedule | IntervalSchedule;

export type ChainTaskDraft = {
  name: string;
  description: string;
  supplement?: string;
};

export type AutomationTask = {
  id: string;
  name: string;
  schedule: Schedule;
  chainTasks: ChainTaskDraft[];
  enabled: boolean;
  projectPath: string;
  lastRun: string | null;
  nextRun: string | null;
  lastStatus?: "success" | "failed";
  /** 会话模式: "new"=每次新建 "bind"=绑定已有会话 */
  sessionMode?: "new" | "bind";
  /** bind 模式下的目标会话 ID */
  sessionId?: string;
  /** 新建会话的标题（为空则使用任务名） */
  sessionTitle?: string;
  /** 压缩模式: "async"=异步(默认) "sync"=同步 "manual"=手动(滑动窗口+compact+项目记忆) */
  compressionMode?: "async" | "sync" | "manual";
};

/** 调度器全局配置 */
export type SchedulerConfig = {
  /** 检查间隔（秒），默认 30 */
  checkIntervalSec: number;
};

export type AutomationStore = {
  tasks: AutomationTask[];
};