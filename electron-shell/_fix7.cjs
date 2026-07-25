const fs = require("fs");
const path = "<project>/electron-shell/src/components/SettingsPanel.tsx";
let content = fs.readFileSync(path, "utf8");
const lines = content.split("\n");

// Remove duplicates: 
// - Keep lines 0-1734 (before stray content)  
// - Keep line 1735 (          </div> - overlay close)
// - Keep line 1737 (        )} - deleteConfirmIndex close)
// - Keep lines 1746+ (section close, return close, function end)
// Remove lines 1736 (duplicate overlay close) and 1738-1745 (stray + orphan footer-right)

const newLines = [
  ...lines.slice(0, 1735),
  lines[1735],  // overlay close
  lines[1737],  // deleteConfirmIndex close
  ...lines.slice(1746),  // section close and everything after
];

console.log("Old lines:", lines.length);
console.log("New lines:", newLines.length);
console.log("Removed", lines.length - newLines.length, "lines");

fs.writeFileSync(path, newLines.join("\n"), "utf8");
console.log("Done.");