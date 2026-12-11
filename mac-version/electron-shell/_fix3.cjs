const fs = require("fs");
const path = "<project>/electron-shell/src/components/SettingsPanel.tsx";
let content = fs.readFileSync(path, "utf8");
const lines = content.split("\n");

// The edit modal is missing its opening overlay wrapper and header.
// After `{editingIndex !== null && (`, we need to add:
//   <div className="plugin-modal-overlay" onClick={closeEdit}>
//     <div className="plugin-modal" onClick={(e) => e.stopPropagation()}>
//       <div className="plugin-modal-header">
//         <h3 className="plugin-modal-title">
//           {editingIndex === -1 ? (...) : (...)}
//         </h3>

// Find the line with `{editingIndex !== null && (`
let editIdx = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("{editingIndex !== null && (") && !lines[i].includes("deleteConfirmIndex")) {
    editIdx = i;
    break;
  }
}
console.log("editingIndex opening at line:", editIdx+1);

// After this line, we need to insert the missing opening wrapper
const editModalOpening = [
  '          <div className="plugin-modal-overlay" onClick={closeEdit}>',
  '            <div className="plugin-modal" onClick={(e) => e.stopPropagation()}>',
  '              <div className="plugin-modal-header">',
  '                <h3 className="plugin-modal-title">',
  '                  {editingIndex === -1 ? (',
  '                    <><span className="plugin-modal-title-icon">\uff0b</span> \u6dfb\u52a0 MCP \u63d2\u4ef6</>',
  '                  ) : (',
  '                    <><span className="plugin-modal-title-icon">\u270e</span> \u7f16\u8f91\u63d2\u4ef6</>',
  '                  )}',
  '                </h3>',
];

if (editIdx >= 0) {
  lines.splice(editIdx + 1, 0, ...editModalOpening);
  
  // Now also find where the edit modal closes (before deleteConfirmIndex block)
  // and add the closing divs
  let deleteIdx = -1;
  for (let i = editIdx; i < lines.length; i++) {
    if (lines[i].includes('deleteConfirmIndex !== null &&')) {
      deleteIdx = i;
      break;
    }
  }
  console.log("deleteConfirmIndex opening at line:", deleteIdx+1);
  
  if (deleteIdx > 0) {
    // Before the deleteConfirmIndex block, add the closing divs for edit modal
    const editModalClosing = [
      '            </div>',
      '          </div>',
      '        )}',
    ];
    lines.splice(deleteIdx, 0, ...editModalClosing);
  }
  
  // The delete modal at line ~1720 has `)}` that closes editingIndex - 
  // but that's no longer needed since we added the closing before deleteConfirmIndex
  // Actually wait - the deleteConfirmIndex block at deleteIdx+len(editModalClosing) 
  // has its own `)}` at the end which is correct.
}

fs.writeFileSync(path, lines.join("\n"), "utf8");
console.log("Done. Total lines:", lines.length);