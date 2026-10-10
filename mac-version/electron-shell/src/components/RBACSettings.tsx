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
import { useT } from "../i18n";

// ─── 工具分类 key ──────────────────────────────────────

const CATEGORY_KEYS: Record<keyof typeof ALL_TOOL_NAMES, string> = {
  file: "rbac.category.file",
  system: "rbac.category.system",
  browser: "rbac.category.browser",
  computer: "rbac.category.computer",
  subAgent: "rbac.category.subAgent",
  internal: "rbac.category.internal",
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
  role: ToolRole | null; // null = create new
  onSave: (name: string, toolNames: string[]) => void;
  onCancel: () => void;
}) {
  const t = useT();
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
          <span>{role ? (isBuiltin ? t("rbac.editBuiltinRole") : t("rbac.editRole")) : t("rbac.newRole")}</span>
          <button className="tb-btn" onClick={onCancel}>{t("common.cancel")}</button>
        </div>

        {/* Role name */}
        <label className="settings-field" style={{ marginTop: 0 }}>
          <span>{t("rbac.roleName")}</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("rbac.roleNamePlaceholder")}
            disabled={isBuiltin}
            style={isBuiltin ? { opacity: 0.6 } : undefined}
          />
        </label>

        {/* Quick actions */}
        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
          <button
            className="tb-btn"
            style={{ fontSize: 11 }}
            onClick={() => setSelectedTools(new Set())}
          >
            {t("rbac.deselectAll")}
          </button>
          {CATEGORY_ORDER.map((cat) => (
            <button
              key={cat}
              className="tb-btn"
              style={{ fontSize: 11 }}
              onClick={() => toggleCategory(cat)}
            >
              {isCatAllSelected(cat) ? t("rbac.deselect") : t("rbac.selectAll")}{t(CATEGORY_KEYS[cat])}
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
                  <span>{t(CATEGORY_KEYS[cat])}</span>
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
            {t("common.cancel")}
          </button>
          <button
            className="tb-btn"
            style={{ background: "var(--accent)", color: "#fff" }}
            onClick={handleSave}
            disabled={!name.trim()}
          >
            {t("common.save")}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── 主组件 ──────────────────────────────────────────────

export default function RBACSettings() {
  const t = useT();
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
    if (!confirm(t("rbac.confirmDelete", { name: role.name }))) return;
    rbacStore.deleteRole(role.id);
  }, []);

  const handleSetDefault = useCallback((roleId: string) => {
    rbacStore.setDefaultRole(roleId);
  }, []);

  const handleReset = useCallback(() => {
    if (!confirm(t("rbac.confirmReset"))) return;
    rbacStore.reset();
  }, []);

  // 统计工具类别
  const catCounts = (role: ToolRole, cat: keyof typeof ALL_TOOL_NAMES) => {
    const catTools = ALL_TOOL_NAMES[cat] as readonly string[];
    return catTools.filter((t) => role.toolNames.includes(t)).length;
  };

  return (
    <div className="settings-content-section">
      <h3>{t("rbac.title")}</h3>
      <p className="settings-note">
        {t("rbac.desc")}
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
                    <span className="rbac-role-badge">{t("rbac.builtin")}</span>
                  )}
                  {isDefault && (
                    <span className="rbac-role-badge rbac-role-badge-default">{t("rbac.default")}</span>
                  )}
                </div>
                <div className="rbac-role-actions">
                  {!isDefault && (
                    <button
                      className="tb-btn"
                      style={{ fontSize: 10 }}
                      onClick={() => handleSetDefault(role.id)}
                    >
                      {t("rbac.setDefault")}
                    </button>
                  )}
                  <button
                    className="tb-btn"
                    style={{ fontSize: 10 }}
                    onClick={() => setEditingRole(role)}
                  >
                    {t("rbac.editTools")}
                  </button>
                  {!role.isBuiltin && (
                    <button
                      className="tb-btn"
                      style={{ fontSize: 10, color: "#ef4444" }}
                      onClick={() => handleDelete(role)}
                    >
                      {t("common.delete")}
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
                      {t(CATEGORY_KEYS[cat])}: {count}/{total}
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
          {t("rbac.newRoleBtn")}
        </button>
        <button
          className="tb-btn"
          onClick={handleReset}
          style={{ color: "#f59e0b" }}
        >
          {t("rbac.resetDefault")}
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