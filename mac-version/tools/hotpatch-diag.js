// 临时热修补脚本：在 comp/mouseMove 和 comp/mouseClick handler 加入诊断日志
const fs = require("fs");
const path = require("path");

const mainJs = path.join(__dirname, "..", "electron-shell", "dist-electron", "main.js");
let content = fs.readFileSync(mainJs, "utf-8");

// 补丁 1: mouseMove handler 入口加日志
content = content.replace(
  `bridge.onHostRequest("comp/mouseMove", async (params) => {`,
  `bridge.onHostRequest("comp/mouseMove", async (params) => { process.stderr.write("[COMP-DIAG] mouseMove called: x=" + params.x + " y=" + params.y + "\\n");`
);

// 补丁 2: mouseMove setPosition 后加成功日志
content = content.replace(
  `await nutJs.mouse.setPosition({ x: Math.round(x), y: Math.round(y) });
      return { success: true, position: { x: Math.round(x), y: Math.round(y) } };`,
  `await nutJs.mouse.setPosition({ x: Math.round(x), y: Math.round(y) });
      process.stderr.write("[COMP-DIAG] mouseMove OK\\n");
      return { success: true, position: { x: Math.round(x), y: Math.round(y) } };`
);

// 补丁 3: mouseMove catch 加日志 (在 click handler 之前的那个)
content = content.replace(
  `return { success: false, error: "Mouse move failed: " + (err.message || String(err)) };
    }`,
  `process.stderr.write("[COMP-DIAG] mouseMove ERROR: " + (err.message || String(err)) + "\\n");
      return { success: false, error: "Mouse move failed: " + (err.message || String(err)) };
    }`
);

// 补丁 4: mouseClick handler 入口加日志
content = content.replace(
  `bridge.onHostRequest("comp/mouseClick", async (params) => {`,
  `bridge.onHostRequest("comp/mouseClick", async (params) => { process.stderr.write("[COMP-DIAG] mouseClick called: button=" + (params.button || "left") + "\\n");`
);

// 补丁 5: nut-js require 行加诊断
content = content.replace(
  `const nutJs = require("@nut-tree/nut-js");`,
  `const nutJs = require("@nut-tree/nut-js"); process.stderr.write("[COMP-DIAG] nut-js loaded, mouse=" + (typeof nutJs.mouse) + " keyboard=" + (typeof nutJs.keyboard) + "\\n");`
);

fs.writeFileSync(mainJs, content, "utf-8");
console.log("Hotpatch applied successfully.");