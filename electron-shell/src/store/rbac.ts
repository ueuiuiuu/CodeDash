/**
 * RBAC Store — 基于角色的工具访问控制
 *
 * 职责:
 *  1. 管理工具角色（内置 + 自定义），每个角色包含一组允许的工具名
 *  2. 内置角色 standard/browser/computer/all 只读不可删
 *  3. localStorage 持久化，支持 CRUD
 *  4. 默认角色管理 — Agent 模式下自动选中
 *  5. 订阅模式，供 UI 响应式更新
 */

// ─── 类型 ────────────────────────────────────────────────

export interface ToolRole {
  id: string;          // unique id, e.g. "builtin:standard", "custom:my-role"
  name: string;        // display name
  isBuiltin: boolean;  // true = can't delete, can edit tools
  toolNames: string[]; // enabled tool name list
}

export interface RBACState {
  roles: ToolRole[];
  defaultRoleId: string;
}

// ─── 完整工具列表（按类别） ──────────────────────────────

/** 所有已注册工具名称的分类枚举 */
export const ALL_TOOL_NAMES = {
  file: ["ReadFile", "EditFile", "EditLine", "WriteFile", "CreateFile", "Grep", "Glob"] as const,
  system: ["Bash", "WebFetch"] as const,
  browser: [
    "BrowserNavigate", "BrowserSnapshot", "BrowserClick", "BrowserType",
    "BrowserScroll", "BrowserHide", "BrowserWait", "BrowserPressKey",
    "BrowserClickText", "BrowserHover", "BrowserScreenshot", "BrowserUpload",
  ] as const,
  computer: [
    "ComputerScreenshot", "ComputerMouseMove", "ComputerMouseClick",
    "ComputerMouseDoubleClick", "ComputerMouseDrag", "ComputerMouseScroll",
    "ComputerKeyboardType", "ComputerKeyboardPress", "ComputerWait",
    "ComputerGetScreenSize",
  ] as const,
  subAgent: ["subagent_explore", "workflow_run"] as const,
  internal: ["expand_turn", "todo_write", "code_search", "save_memory", "auto_memory"] as const,
} as const;

/** 扁平化的所有工具名列表 */
export const ALL_TOOLS_FLAT: string[] = [
  ...ALL_TOOL_NAMES.file,
  ...ALL_TOOL_NAMES.system,
  ...ALL_TOOL_NAMES.browser,
  ...ALL_TOOL_NAMES.computer,
  ...ALL_TOOL_NAMES.subAgent,
  ...ALL_TOOL_NAMES.internal,
];

/** 工具名 → 类别映射 */
export const TOOL_CATEGORY_MAP: Record<string, keyof typeof ALL_TOOL_NAMES> = {};
for (const [cat, names] of Object.entries(ALL_TOOL_NAMES)) {
  for (const name of names) {
    TOOL_CATEGORY_MAP[name] = cat as keyof typeof ALL_TOOL_NAMES;
  }
}

// ─── 内置角色定义 ────────────────────────────────────────

const BROWSER_SET = new Set(ALL_TOOL_NAMES.browser as readonly string[]);
const COMPUTER_SET = new Set(ALL_TOOL_NAMES.computer as readonly string[]);

/** 所有非 browser + 非 computer 的工具（standard 角色） */
const STANDARD_TOOLS = ALL_TOOLS_FLAT.filter(
  (t) => !BROWSER_SET.has(t) && !COMPUTER_SET.has(t),
);

/** browser 角色：所有工具 减去 ComputerUse */
const BROWSER_TOOLS = ALL_TOOLS_FLAT.filter((t) => !COMPUTER_SET.has(t));

/** computer 角色：所有工具 减去 Browser */
const COMPUTER_TOOLS = ALL_TOOLS_FLAT.filter((t) => !BROWSER_SET.has(t));

const BUILTIN_ROLES: ToolRole[] = [
  {
    id: "builtin:standard",
    name: "standard",
    isBuiltin: true,
    toolNames: [...STANDARD_TOOLS],
  },
  {
    id: "builtin:browser",
    name: "browser",
    isBuiltin: true,
    toolNames: [...BROWSER_TOOLS],
  },
  {
    id: "builtin:computer",
    name: "computer",
    isBuiltin: true,
    toolNames: [...COMPUTER_TOOLS],
  },
  {
    id: "builtin:all",
    name: "all",
    isBuiltin: true,
    toolNames: [...ALL_TOOLS_FLAT],
  },
];

// ─── 持久化 ──────────────────────────────────────────────

const STORAGE_KEY_ROLES = "udash_rbac_roles";
const STORAGE_KEY_DEFAULT = "udash_rbac_default_role";

function loadRoles(): ToolRole[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_ROLES);
    if (!raw) return [...BUILTIN_ROLES];
    const parsed = JSON.parse(raw) as ToolRole[];
    // 合并内置角色（确保内置角色永远存在，且以存储版本为准）
    const map = new Map<string, ToolRole>();
    for (const r of [...BUILTIN_ROLES, ...parsed]) {
      const existing = map.get(r.id);
      if (existing && r.isBuiltin && !existing.isBuiltin) continue; // 优先保留存储版本
      map.set(r.id, r);
    }
    return Array.from(map.values());
  } catch {
    return [...BUILTIN_ROLES];
  }
}

function saveRoles(roles: ToolRole[]): void {
  localStorage.setItem(STORAGE_KEY_ROLES, JSON.stringify(roles));
}

function loadDefaultRoleId(): string {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DEFAULT);
    if (raw) return raw;
  } catch { /* ignore */ }
  return "builtin:standard";
}

function saveDefaultRoleId(id: string): void {
  localStorage.setItem(STORAGE_KEY_DEFAULT, id);
}

// ─── 订阅 ────────────────────────────────────────────────

type Listener = (state: RBACState) => void;
const listeners = new Set<Listener>();

function notify(): void {
  const state = getState();
  for (const fn of listeners) fn(state);
}

// ─── 闭包内状态 ──────────────────────────────────────────

let state: RBACState = {
  roles: loadRoles(),
  defaultRoleId: loadDefaultRoleId(),
};

function getState(): RBACState {
  return { ...state, roles: state.roles.map((r) => ({ ...r, toolNames: [...r.toolNames] })) };
}

// ─── 公开 API ────────────────────────────────────────────

export const rbacStore = {
  /** 获取当前状态快照 */
  getState,

  /** 订阅状态变更 */
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },

  /** 获取所有角色 */
  getRoles(): ToolRole[] {
    return state.roles.map((r) => ({ ...r, toolNames: [...r.toolNames] }));
  },

  /** 获取默认角色 ID */
  getDefaultRoleId(): string {
    return state.defaultRoleId;
  },

  /** 获取默认角色 */
  getDefaultRole(): ToolRole | undefined {
    return state.roles.find((r) => r.id === state.defaultRoleId);
  },

  /** 按 ID 查找角色 */
  getRole(id: string): ToolRole | undefined {
    return state.roles.find((r) => r.id === id);
  },

  /** 设置默认角色 */
  setDefaultRole(id: string): void {
    state = { ...state, defaultRoleId: id };
    saveDefaultRoleId(id);
    notify();
  },

  /** 创建自定义角色 */
  createRole(name: string, toolNames: string[]): ToolRole {
    const id = `custom:${Date.now()}`;
    const role: ToolRole = { id, name, isBuiltin: false, toolNames: [...toolNames] };
    state = { ...state, roles: [...state.roles, role] };
    saveRoles(state.roles);
    notify();
    return role;
  },

  /** 更新角色的工具列表（内置和自定义都适用） */
  updateRole(id: string, updates: { name?: string; toolNames?: string[] }): void {
    state = {
      ...state,
      roles: state.roles.map((r) => {
        if (r.id !== id) return r;
        return {
          ...r,
          name: updates.name ?? r.name,
          toolNames: updates.toolNames ? [...updates.toolNames] : r.toolNames,
        };
      }),
    };
    saveRoles(state.roles);
    notify();
  },

  /** 删除自定义角色 */
  deleteRole(id: string): void {
    const role = state.roles.find((r) => r.id === id);
    if (!role || role.isBuiltin) return;

    const newRoles = state.roles.filter((r) => r.id !== id);
    // 如果删除的是默认角色，回退到 standard
    const newDefault = state.defaultRoleId === id ? "builtin:standard" : state.defaultRoleId;

    state = { roles: newRoles, defaultRoleId: newDefault };
    saveRoles(state.roles);
    if (newDefault !== state.defaultRoleId) saveDefaultRoleId(newDefault);
    notify();
  },

  /** 重置所有角色为初始值 */
  reset(): void {
    state = { roles: [...BUILTIN_ROLES], defaultRoleId: "builtin:standard" };
    saveRoles(state.roles);
    saveDefaultRoleId("builtin:standard");
    notify();
  },
};