const fs = require("fs");
const path = "<project>/electron-shell/src/components/SettingsPanel.tsx";
let content = fs.readFileSync(path, "utf8");
const lines = content.split("\n");

// There's a duplicate closing section. Lines ~1747-1749 have the original 
// closing that should be removed (it was part of the original edit modal content)
// Lines ~1710-1711 have the newly inserted correct closing.

// The duplicate pattern is:
// line ~1747: `</div>` (closing plugin-modal)
// line ~1748: `</div>` (closing overlay)
// line ~1749: `)}` (closing editingIndex)
// line ~1750: `</div>` (closing section) - THIS should stay!
// line ~1751: `);` (closing return) - THIS should stay!

// Let me find where the second copy of the closing starts after the delete modal
// The pattern is: `)}` (closing deleteConfirmIndex) then `</div>` (closing section) then `);`

// Find `)}` that closes deleteConfirmIndex - this would be followed by the duplicate closing
let found = false;
for (let i = lines.length - 1; i >= 0; i--) {
  if (lines[i].trim().startsWith(")}") && lines[i].includes("deleteConfirmIndex")) {
    // Found the delete modal closing. The next lines should be duplicates.
    // But wait - the original closing might appear right after.
    // Actually the split is: there's also the original closing from the edit modal content
    // Let me look for the pattern `)}</div>\\n);` which should be the real end
    // The duplicate is before that
    console.log("Found deleteConfirmIndex close at line", i+1);
    found = true;
    break;
  }
}

// Alternative approach: find `)}` followed by `</div>` followed by `);`
// The real closing should be `)}` (editingIndex) -> `</div>` (section) -> `);` (return)
// Between my inserted `)}` (editingIndex close) and the real closing, there's a duplicate

// Let me just find and remove the duplicate closing lines
// The duplicate has: </div> (modal), </div> (overlay), )} (editingIndex)
// Then the real: </div> (section), ); (return)

// Look for `)}` then `</div>` then `);` pattern (3 lines)
let realClosingLine = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].trim() === ")}" && i+2 < lines.length && 
      lines[i+1].trim() === "</div>" && lines[i+2].trim() === ");") {
    realClosingLine = i;
    console.log("Real closing pattern at line", i+1);
    break;
  }
}

// If found, the 3 lines before (</div>, </div>, )}) are the edit modal's duplicate closing
if (realClosingLine > 0) {
  // Lines realClosingLine-3, -2, -1 should be the duplicate </div>, </div>, )}
  console.log("Lines before real close:");
  for (let i = realClosingLine-3; i <= realClosingLine+2; i++) {
    console.log(i+1 + ": " + JSON.stringify(lines[i]));
  }
  
  // Remove the 3 duplicate lines (lines realClosingLine-3 to realClosingLine-1)
  // These are: </div> (modal), </div> (overlay), )} (editingIndex)
  lines.splice(realClosingLine - 3, 3);
  console.log("Removed 3 duplicate closing lines");
}

fs.writeFileSync(path, lines.join("\n"), "utf8");
console.log("Done. Total lines:", lines.length);