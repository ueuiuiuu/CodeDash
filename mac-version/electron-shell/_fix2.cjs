const fs = require("fs");
const path = "<project>/electron-shell/src/components/SettingsPanel.tsx";
let content = fs.readFileSync(path, "utf8");
const lines = content.split("\n");

// Current structure is broken. Lines 1642-1681 have the wrongly inserted delete modal.
// Lines 1682-1747 have the edit modal content (originally meant to be inside editingIndex).
// Fix: Remove lines 1642-1681, then add delete modal after editingIndex closes.

// Step 1: Extract the wrongly placed delete modal (lines 1642-1681, 0-indexed 1641-1680)
const deleteModalLines = lines.slice(1641, 1681);
// Step 2: Keep edit modal content (lines 1682+, 0-indexed 1681+)
const editModalContent = lines.slice(1681);

// Step 3: Reconstruct
const newLines = [
  ...lines.slice(0, 1641),  // lines up to <div onClick={closeEdit}>
  ...editModalContent,       // the edit modal content
];

// After reconstruction, find where editingIndex closes
// It was originally line 1745, now at 1745 - (1681-1641) = 1745 - 40 = 1705
// 0-indexed: 1704
// The closing is: "        )}"
const closeIdx = newLines.findIndex((l, i) => i > 1640 && l.trim().startsWith(")}") && i < 1710);
console.log("editingIndex close found at:", closeIdx, "line:", JSON.stringify(newLines[closeIdx]));

if (closeIdx > 0) {
  // Insert delete modal AFTER the editingIndex closing
  const deleteModalJSX = [
    '        {deleteConfirmIndex !== null && (',
    '          <div className="plugin-modal-overlay" onClick={cancelDelete}>',
    '            <div className="plugin-modal plugin-delete-modal" onClick={(e) => e.stopPropagation()}>',
    '              <div className="plugin-modal-header">',
    '                <h3 className="plugin-modal-title">',
    '                  <span className="plugin-modal-title-icon" style={{color:"#E06C75"}}>!</span> 确认删除',
    '                </h3>',
    '              </div>',
    '              <div className="plugin-modal-body">',
    '                <p className="plugin-delete-text">',
    '                  确定要删除插件 <strong>「{mcpServers[deleteConfirmIndex]?.name || "此插件"}」</strong> 吗？',
    '                </p>',
    '                <p className="plugin-delete-hint">此操作不可撤销。</p>',
    '              </div>',
    '              <div className="plugin-modal-footer">',
    '                <div className="plugin-modal-footer-left"></div>',
    '                <div className="plugin-modal-footer-right">',
    '                  <button className="plugin-btn-cancel" onClick={cancelDelete}>取消</button>',
    '                  <button className="plugin-btn-delete-confirm" onClick={confirmDelete}>',
    '                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">',
    '                      <polyline points="3 6 5 6 21 6"/>',
    '                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    '                    </svg>',
    '                    确认删除',
    '                  </button>',
    '                </div>',
    '              </div>',
    '            </div>',
    '          </div>',
    '        )}',
  ];
  newLines.splice(closeIdx + 1, 0, ...deleteModalJSX);
  console.log("Added delete modal after line", closeIdx+1);
}

fs.writeFileSync(path, newLines.join("\n"), "utf8");
console.log("Done. Total lines:", newLines.length);