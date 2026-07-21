/**
 * RBAC Settings — 工具角色权限配置界面
 *
 * 职责:
 *  1. 展示所有角色（内置 + 自定义）
 *  2. 创建/编辑/删除角色
 *  3. 按类别勾选工具
 *  4. 设置默认角色
 */

import { useState, useCallback, useEffect } from "react";
import {
  rbacStore,
  type ToolRole,
  ALL_TOOL_NAMES,
  TOOL_CATEGORY_MAP,
} from "../store/rbac";

// ─── 工具分类中文名 ──────────────────────────────────────

const CATEGORY_LABELS: Record<keyof typeof ALL_TOOL_NAMES, string> = {
  file: "文件操作",
  system: "系统/网络",
  browser: "浏览器控制",
  computer: "桌面控制 (ComputerUse)",
  subAgent: "子代理",
  internal: "内置",
};

const CATEGORY_ORDER: Array<keyof typeof ALL_TOOL_NAMES> = [
  "file",
  "system",
  "browser",
  "computer",
  "subAgent",
  "internal",
];

// ─── 角色编辑弹窗 ──────────────────────────────────────

function RoleEditDialog({
  role,
  onSave,
  onCancel,
}: {
  role: ToolRole | null; // null = 新建
  onSave: (name: string, toolNames: string[]) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(role?.name ?? "");
  const [selectedTools, setSelectedTools] = useState<Set<string>>(
    () => new Set(role?.toolNames ?? []),
  );

  const isBuiltin = role?.isBuiltin ?? false;

  const toggleTool = (toolName: string) => {
    setSelectedTools((prev) => {
      const next = new Set(prev);
      if (next.has(toolName)) {
        next.delete(toolName);
      } else {
        next.add(toolName);
      }
      return next;
    });
  };

  const toggleCategory = (cat: keyof typeof ALL_TOOL_NAMES) => {
    const catTools = ALL_TOOL_NAMES[cat] as readonly string[];
    const allSelected = catTools.every((t) => selectedTools.has(t));
    setSelectedTools((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const t of catTools) next.delete(t);
      } else {
        for (const t of catTools) next.add(t);
      }
      return next;
    });
  };

  const isCatAllSelected = (cat: keyof typeof ALL_TOOL_NAMES) => {
    const catTools = ALL_TOOL_NAMES[cat] as readonly string[];
    return catTools.every((t) => selectedTools.has(t));
  };

  const isCatPartialSelected = (cat: keyof typeof ALL_TOOL_NAMES) => {
    const catTools = ALL_TOOL_NAMES[cat] as readonly string[];
    const count = catTools.filter((t) => selectedTools.has(t)).length;
    return count > 0 && count < catTools.length;
  };

  const handleSave = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onSave(trimmed, Array.from(selectedTools));
  };

  return (
    <div className="rbac-dialog-overlay">
      <div className="rbac-dialog">
        <div className="rbac-dialog-header">
          <span>{role ? (isBuiltin ? "编辑内置角色" : "编辑角色") : "新建角色"}</span>
          <button className="tb-btn" onClick={onCancel}>关闭</button>
        </div>

        {/* 角色名称 */}
        <label className="settings-field" style={{ marginTop: 0 }}>
          <span>角色名称</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：my-role"
            disabled={isBuiltin}
            style={isBuiltin ? { opacity: 0.6 } : undefined}
          />
        </label>

        {/* 快捷操作 */}
        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
          <button
            className="tb-btn"
            style={{ fontSize: 11 }}
            onClick={() => setSelectedTools(new Set())}
          >
            全部取消
          </button>
          {CATEGORY_ORDER.map((cat) => (
            <button
              key={cat}
              className="tb-btn"
              style={{ fontSize: 11 }}
              onClick={() => toggleCategory(cat)}
            >
              {isCatAllSelected(cat) ? "取消" : "全选"}{CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>

        {/* 工具分类列表 */}
        <div className="rbac-tools-list">
          {CATEGORY_ORDER.map((cat) => {
            const catTools = ALL_TOOL_NAMES[cat] as readonly string[];
            return (
              <div key={cat} className="rbac-category">
                <label
                  className="rbac-category-header"
                  style={{ cursor: "pointer" }}
                  onClick={() => toggleCategory(cat)}
                >
                  <input
                    type="checkbox"
                    checked={isCatAllSelected(cat)}
                    ref={(el) => {
                      if (el && isCatPartialSelected(cat)) {
                        el.indeterminate = true;
                      }
                    }}
                    readOnly
                  />
                  <span>{CATEGORY_LABELS[cat]}</span>
                  <span className="rbac-category-count">
                    ({catTools.filter((t) => selectedTools.has(t)).length}/{catTools.length})
                  </span>
                </label>
                <div className="rbac-tool-checkboxes">
                  {catTools.map((toolName) => (
                    <label key={toolName} className="rbac-tool-checkbox">
                      <input
                        type="checkbox"
                        checked={selectedTools.has(toolName)}
                        onChange={() => toggleTool(toolName)}
                      />
                      <span>{toolName}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="rbac-dialog-footer">
          <button className="tb-btn" onClick={onCancel}>
            取消
          </button>
          <button
            className="tb-btn"
            style={{ background: "var(--accent)", color: "#fff" }}
            onClick={handleSave}
            disabled={!name.trim()}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── 主组件 ──────────────────────────────────────────────

export default function RBACSettings() {
  const [roles, setRoles] = useState<ToolRole[]>(() => rbacStore.getRoles());
  const [defaultRoleId, setDefaultRoleId] = useState<string>(() =>
    rbacStore.getDefaultRoleId(),
  );
  const [editingRole, setEditingRole] = useState<ToolRole | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    return rbacStore.subscribe((state) => {
      setRoles(state.roles);
      setDefaultRoleId(state.defaultRoleId);
    });
  }, []);

  const handleCreate = useCallback((name: string, toolNames: string[]) => {
    rbacStore.createRole(name, toolNames);
    setCreating(false);
  }, []);

  const handleEdit = useCallback(
    (roleId: string, name: string, toolNames: string[]) => {
      rbacStore.updateRole(roleId, { name, toolNames });
      setEditingRole(null);
    },
    [],
  );

  const handleDelete = useCallback((role: ToolRole) => {
    if (!confirm(`确定删除角色 "${role.name}"？`)) return;
    rbacStore.deleteRole(role.id);
  }, []);

  const handleSetDefault = useCallback((roleId: string) => {
    rbacStore.setDefaultRole(roleId);
  }, []);

  const handleReset = useCallback(() => {
    if (!confirm("将重置所有角色为内置默认值，确定继续？")) return;
    rbacStore.reset();
  }, []);

  // 统计工具类别
  const catCounts = (role: ToolRole, cat: keyof typeof ALL_TOOL_NAMES) => {
    const catTools = ALL_TOOL_NAMES[cat] as readonly string[];
    return catTools.filter((t) => role.toolNames.includes(t)).length;
  };

  return (
    <div className="settings-content-section">
      <h3>工具权限 (RBAC)</h3>
      <p className="settings-note">
        为 Agent 模式配置不同角色的工具权限。内置角色不可删除但可修改工具列表。
        创建自定义角色后可在 Chat 面板底部切换。
      </p>

      {/* 角色列表 */}
      <div className="rbac-roles-list">
        {roles.map((role) => {
          const isDefault = role.id === defaultRoleId;
          return (
            <div
              key={role.id}
              className={`rbac-role-card${isDefault ? " rbac-role-default" : ""}`}
            >
              <div className="rbac-role-header">
                <div className="rbac-role-name-section">
                  <span className="rbac-role-name">{role.name}</span>
                  {role.isBuiltin && (
                    <span className="rbac-role-badge">内置</span>
                  )}
                  {isDefault && (
                    <span className="rbac-role-badge rbac-role-badge-default">默认</span>
                  )}
                </div>
                <div className="rbac-role-actions">
                  {!isDefault && (
                    <button
                      className="tb-btn"
                      style={{ fontSize: 10 }}
                      onClick={() => handleSetDefault(role.id)}
                    >
                      设为默认
                    </button>
                  )}
                  <button
                    className="tb-btn"
                    style={{ fontSize: 10 }}
                    onClick={() => setEditingRole(role)}
                  >
                    编辑工具
                  </button>
                  {!role.isBuiltin && (
                    <button
                      className="tb-btn"
                      style={{ fontSize: 10, color: "#ef4444" }}
                      onClick={() => handleDelete(role)}
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>

              {/* 工具摘要 */}
              <div className="rbac-role-summary">
                {CATEGORY_ORDER.map((cat) => {
                  const count = catCounts(role, cat);
                  const total = (ALL_TOOL_NAMES[cat] as readonly string[]).length;
                  return (
                    <span key={cat} className="rbac-role-cat-summary">
                      {CATEGORY_LABELS[cat]}: {count}/{total}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* 操作按钮 */}
      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <button
          className="tb-btn"
          onClick={() => setCreating(true)}
        >
          + 新建角色
        </button>
        <button
          className="tb-btn"
          onClick={handleReset}
          style={{ color: "#f59e0b" }}
        >
          重置为默认
        </button>
      </div>

      {/* 编辑弹窗 */}
      {editingRole && (
        <RoleEditDialog
          role={editingRole}
          onSave={(name, tools) => handleEdit(editingRole.id, name, tools)}
          onCancel={() => setEditingRole(null)}
        />
      )}

      {/* 新建弹窗 */}
      {creating && (
        <RoleEditDialog
          role={null}
          onSave={handleCreate}
          onCancel={() => setCreating(false)}
        />
      )}
    </div>
  );
}