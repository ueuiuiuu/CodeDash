const fs = require("fs");
const path = "<project>/electron-shell/src/components/SettingsPanel.tsx";
let content = fs.readFileSync(path, "utf8");
const lines = content.split("\n");

// Find the DUPLICATE: a second `<div className="plugin-modal"` after the first one
// The first one is inserted at the header, the second is the original content.
// Find all occurrences
let modalCount = 0;
let removeStart = -1;
let removeEnd = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes("className=\"plugin-modal\"") && !lines[i].includes("plugin-delete-modal")) {
    modalCount++;
    if (modalCount === 2) {
      removeStart = i;
      console.log("Second plugin-modal at line:", i+1, ":", JSON.stringify(lines[i].trim()));
    }
    if (modalCount === 2) {
      // Find the corresponding closing of the second modal-header
      // It should be followed by `<div className="plugin-modal-header"`
      if (i+1 < lines.length && lines[i+1].includes("plugin-modal-header")) {
        removeEnd = i + 1;
        console.log("Second header at line:", i+2);
      }
      break;
    }
  }
}

if (removeStart > 0 && removeEnd > 0) {
  console.log("Removing lines", removeStart+1, "to", removeEnd+1, JSON.stringify(lines[removeStart].trim()), JSON.stringify(lines[removeEnd].trim()));
  
  // Also need to find the closing divs of the duplicate modal
  // After the second `</div>` closes the plugin-modal, we have `</div>` closing overlay - this is the original
  // We need to KEEP the original closing and instead close our own modal
  
  // Actually, the simplest fix: just remove the SECOND `</div>` (closing plugin-modal) and `</div>` (closing overlay)
  // from the original content, since our insert already has them.
  
  lines.splice(removeStart, removeEnd - removeStart + 1);
  console.log("Removed", removeEnd - removeStart + 1, "lines");
}

fs.writeFileSync(path, lines.join("\n"), "utf8");
console.log("Done. Lines:", lines.length);