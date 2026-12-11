// 必须最先导入：注册全局 CSS 层序（详见 layers.css 顶部注释）。
// 放在最前面才能保证它先于 Tailwind 的层序声明生效。
import "./layers.css";
// 也必须最先导入：注入 process shim。移植过来的 Langfuse 前端有文件在模块作用域
// 读 process.env，浏览器里没有 process 会让整张模块图加载失败（白屏）。
// 详见 src/langfuse/process-shim.ts。
import "./langfuse/process-shim";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./App.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);