const fs = require("fs");
const path = "<project>/electron-shell/src/components/SettingsPanel.tsx";
let content = fs.readFileSync(path, "utf8");
const lines = content.split("\n");

// === Change 1: NavItem type + NAV_ITEMS with icons ===
let navItemIdx = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("type NavItem =")) { navItemIdx = i; break; }
}
let navItemsStart = -1, navItemsEnd = -1;
for (let i = navItemIdx; i < lines.length; i++) {
  if (lines[i].includes("const NAV_ITEMS:")) navItemsStart = i;
  if (navItemsStart > 0 && lines[i].trim() === "];") { navItemsEnd = i; break; }
}
console.log("NavItem type line:", navItemIdx, "NAV_ITEMS from:", navItemsStart, "to:", navItemsEnd);

// Update type
lines[navItemIdx] = "type NavItem = { key: string; label: string; icon: string };";

// Update NAV_ITEMS entries
const navItemsReplacement = [
  "const NAV_ITEMS: NavItem[] = [",
  '  { key: "models",   icon: "\u2699", label: "Models" },',
  '  { key: "agent",    icon: "\u25C8", label: "Agent" },',
  '  { key: "memory",   icon: "\u25A1", label: "Memory" },',
  '  { key: "context",  icon: "\u229E", label: "Context" },',
  '  { key: "embedding",icon: "\u2295", label: "Embedding" },',
  '  { key: "skills",   icon: "\u26A1", label: "Skills" },',
  '  { key: "rules",    icon: "\u25CB", label: "Rules" },',
  '  { key: "theme",    icon: "\u25C9", label: "Appearance" },',
  '  { key: "notification", icon: "\u266B", label: "Notification" },',
  '  { key: "prompt",   icon: "\u270E", label: "Prompt" },',
  '  { key: "language", icon: "\u2630", label: "Language" },',
  '  { key: "rbac",     icon: "\u2696", label: "RBAC" },',
  '  { key: "plugins",  icon: "\u2297", label: "Plugins" },',
  "];",
];
lines.splice(navItemsStart, navItemsEnd - navItemsStart + 1, ...navItemsReplacement);

// === Change 2: Nav rendering - add icon + label ===
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("{item.label}") && i > 1990) {
    lines[i] = '            <span className="nav-item-icon">{item.icon}</span><span className="nav-item-label">{item.label}</span>';
    console.log("Updated nav rendering at line:", i+1);
    break;
  }
}

// === Change 3: Add deleteConfirm state to PluginsSettings ===
let insertedState = false;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("const handleDelete =") && !insertedState) {
    lines.splice(i, 0, "    const [deleteConfirmIndex, setDeleteConfirmIndex] = useState<number | null>(null);");
    insertedState = true;
    console.log("Added deleteConfirmIndex state at line:", i+1);
    break;
  }
}

// === Change 4: Replace window.confirm with state setter ===
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("if (!window.confirm")) {
    lines[i] = '      setDeleteConfirmIndex(editingIndex);';
    console.log("Replaced window.confirm at line:", i+1);
    break;
  }
}

// === Change 5: Add confirmDelete and cancelDelete after handleDelete ===
// Find closeEdit
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("const closeEdit = () => setEditingIndex(null);")) {
    lines.splice(i, 0,
      "    const confirmDelete = () => {",
      "      if (deleteConfirmIndex === null || deleteConfirmIndex === -1) { setDeleteConfirmIndex(null); return; }",
      "      setMcpServers((prev) => prev.filter((_, idx) => idx !== deleteConfirmIndex));",
      "      setDeleteConfirmIndex(null);",
      "      setEditingIndex(null);",
      "    };",
      "",
      "    const cancelDelete = () => setDeleteConfirmIndex(null);",
    );
    console.log("Added confirmDelete/cancelDelete");
    break;
  }
}

// === Change 6: Find the edit modal overlay closing and add delete confirmation modal ===
let overlayOpen = -1, overlayClose = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("editingIndex !== null && (")) {
    overlayOpen = i;
    let depth = 0;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      const opens = (line.match(/\{/g) || []).length;
      const closes = (line.match(/\}/g) || []).length;
      depth += opens - closes;
      if (depth <= 0) { overlayClose = j; break; }
    }
    break;
  }
}
console.log("Overlay open:", overlayOpen, "close:", overlayClose);

if (overlayClose > 0) {
  const deleteModal = [
    "        {deleteConfirmIndex !== null && (",
    '          <div className="plugin-modal-overlay" onClick={cancelDelete}>',
    '            <div className="plugin-modal plugin-delete-modal" onClick={(e) => e.stopPropagation()}>',
    '              <div className="plugin-modal-header">',
    "                <h3 className=\"plugin-modal-title\">",
    '                  <span className="plugin-modal-title-icon" style={{color:"#E06C75"}}>!</span> 确认删除',
    "                </h3>",
    "              </div>",
    "              <div className=\"plugin-modal-body\">",
    "                <p className=\"plugin-delete-text\">",
    '                  确定要删除插件 <strong>「{mcpServers[deleteConfirmIndex]?.name || "此插件"}」</strong> 吗？',
    "                </p>",
    "                <p className=\"plugin-delete-hint\">此操作不可撤销。</p>",
    "              </div>",
    '              <div className="plugin-modal-footer">',
    "                <div className=\"plugin-modal-footer-left\"></div>",
    "                <div className=\"plugin-modal-footer-right\">",
    '                  <button className="plugin-btn-cancel" onClick={cancelDelete}>取消</button>',
    '                  <button className="plugin-btn-delete-confirm" onClick={confirmDelete}>',
    '                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">',
    '                      <polyline points="3 6 5 6 21 6"/>',
    '                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    "                    </svg>",
    "                    确认删除",
    "                  </button>",
    "                </div>",
    "              </div>",
    "            </div>",
    "          </div>",
    "        )}",
  ];
  lines.splice(overlayClose + 1, 0, ...deleteModal);
  console.log("Added delete confirmation modal");
}

fs.writeFileSync(path, lines.join("\n"), "utf8");
console.log("Done. Total lines:", lines.length);