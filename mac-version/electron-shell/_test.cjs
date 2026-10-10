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

console.log("navItemIdx:", navItemIdx, "navItemsStart:", navItemsStart, "navItemsEnd:", navItemsEnd);

// Report success without writing for now
console.log("Read OK. Lines:", lines.length);