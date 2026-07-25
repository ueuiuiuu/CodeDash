const fs = require("fs");
const path = "<project>/electron-shell/src/components/SettingsPanel.tsx";
let content = fs.readFileSync(path, "utf8");
const lines = content.split("\n");

// Find the PluginsSettings function boundaries
let funcStart = -1;
let funcEnd = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("function PluginsSettings()")) funcStart = i;
  // Find the end - look for "  // ── Prompt 编辑区 ──" after the function
  if (funcStart > 0 && lines[i].includes("// ── Prompt")) {
    funcEnd = i - 1;
    break;
  }
}
console.log("PluginsSettings from line", funcStart+1, "to", funcEnd+1);

// Extract just the function body
// We need to build a complete correct PluginsSettings function
// From the current file, extract the state declarations and hooks (before the return)
let stateLines = [];
let returnStart = -1;
let returnEnd = -1;
for (let i = funcStart; i <= funcEnd; i++) {
  if (lines[i].includes("if (loading) return")) {
    // This is the loading guard
    returnStart = i;
    break;
  }
  stateLines.push(lines[i]);
}
console.log("State section from", funcStart+1, "to", returnStart+1);

// Now find the actual return statement
// The return starts after "if (loading) return ..." 
// Find '  return (' or '    return ('
let retStart = -1;
for (let i = returnStart; i <= funcEnd; i++) {
  if (lines[i].trim().startsWith("return") && lines[i].includes("(")) {
    retStart = i;
    break;
  }
}
console.log("Return at line", retStart+1);

// Now I need to reconstruct the entire return JSX
// Let me extract the correct edit modal from the ORIGINAL (pre-corruption) state
// Actually, I'll reconstruct the entire PluginsSettings function properly

// The edit modal should be:
// {editingIndex !== null && (
//   <div className="plugin-modal-overlay" onClick={closeEdit}>
//     <div className="plugin-modal" onClick={(e) => e.stopPropagation()}>
//       <div className="plugin-modal-header">
//         <h3 className="plugin-modal-title">
//           {editingIndex === -1 ? (
//             <><span className="plugin-modal-title-icon">＋</span> 添加 MCP 插件</>
//           ) : (
//             <><span className="plugin-modal-title-icon">✎</span> 编辑插件</>
//           )}
//         </h3>
//         <button className="plugin-modal-close" onClick={closeEdit}>
//           <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
//         </button>
//       </div>
//       <div className="plugin-modal-body">
//         ... form fields ...
//       </div>
//       <div className="plugin-modal-footer">
//         <div className="plugin-modal-footer-left">
//           {editingIndex !== -1 && (
//             <button className="plugin-btn-delete" onClick={handleDelete}>
//               <svg ... />删除插件</button>
//           )}
//         </div>
//         <div className="plugin-modal-footer-right">
//           <button className="plugin-btn-cancel" onClick={closeEdit}>取消</button>
//           <button className="plugin-btn-save" onClick={saveEdit}>保存</button>
//         </div>
//       </div>
//     </div>
//   </div>
// )}
// {deleteConfirmIndex !== null && (
//   <div className="plugin-modal-overlay" onClick={cancelDelete}>
//     <div className="plugin-modal plugin-delete-modal" onClick={(e) => e.stopPropagation()}>
//       ... delete modal content ...
//     </div>
//   </div>
// )}

// Instead of trying to fix the existing content, let me just fix the problematic closing
// I know: the duplicate footer-right is at lines 1739-1747 (approx)
// After the delete modal closes with `)}`, there should be `</div>` and `);`

// Find: `)}` followed by `</div>` (section close) followed by `);`
// After the deleteConfirmIndex closing

// Actually, let me take yet another approach - just remove the orphaned content
// The orphan is lines 1737-1746 (from `</div>` at 16sp to `)` at 8sp)

// Let me find where these orphan lines start by looking for the pattern
// After deleteConfirmIndex's `)}`, there should be the section `</div>` and `);`
// But instead there are orphan lines

// Find the deleteConfirmIndex closing `)}`
let deleteCloseLine = -1;
for (let i = 1700; i < lines.length; i++) {
  // Find `)}` that closes deleteConfirmIndex
  if (lines[i].trim() === ")}" && i > 1700) {
    // Check if this is the deleteConfirmIndex close or the editingIndex close
    // The deleteConfirmIndex close is closer to the end
    // The line before should be `</div>` (closing the delete modal overlay)
    if (i+1 < lines.length && lines[i+1].trim() === "</div>") {
      continue; // This is editingIndex close with section close after it
    }
    deleteCloseLine = i;
    console.log("Found potential deleteConfirmIndex close at line", i+1, JSON.stringify(lines[i]));
    break;
  }
}

// Also find the real function closing
// After the funcEnd, the next line should be "function PluginsSettings()"
// Wait, funcEnd is already the last line before "// ── Prompt"
// Let me check what's truly after the function

// Actually, let me check what lines come right after the delete modal
// Line 1736 (from Select-String earlier): `        )}` 
// Line 1737: (empty)
// Line 1738: `                </div>` (16 spaces)
// Line 1739-1746: footer-right + closes
// Line 1747: `      </div>`
// Line 1748: `    );`
// Line 1749: `  }`
// Line 1750: (empty)
// Line 1751: `  // ── Prompt 编辑区 ──`

// The orphan is lines 1738-1746 (9 lines: from stray </div> to the duplicate )})
// Let me remove them

// Find line 1747 (`      </div>` closing section) and 1748 (`    );` closing return)
// Remove lines 1737-1746 (the orphan)

// But first let me double-check the lines
console.log("Lines around 1736-1748:");
for (let i = 1735; i < Math.min(1750, lines.length); i++) {
  console.log(i+1 + ": " + JSON.stringify(lines[i]));
}