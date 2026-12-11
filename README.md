<div align="right">

简体中文 | [English](README.en.md)

</div>

<div align="center">

# CodeDash · UDash

**AI 原生桌面 IDE —— 把「说一句」变成「跑通一整套」**

自研 Agent 引擎 · 深度代码理解 · 浏览器自动化 · 计算机控制

[![市场主页](https://img.shields.io/badge/%E5%B8%82%E5%9C%BA%E4%B8%BB%E9%A1%B5-ueuiuiuu.github.io-2563eb?style=flat-square)](https://ueuiuiuu.github.io/ueui/market/codedash/)
[![文档](https://img.shields.io/badge/%E6%96%87%E6%A1%A3-docs-0ea5e9?style=flat-square)](https://ueuiuiuu.github.io/ueui/market/codedash/docs.html)
[![更新日志](https://img.shields.io/badge/%E6%9B%B4%E6%96%B0%E6%97%A5%E5%BF%97-log-64748b?style=flat-square)](https://ueuiuiuu.github.io/ueui/market/codedash/log.html)
[![Releases](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-Releases-16a34a?style=flat-square)](https://github.com/ueuiuiuu/CodeDash/releases)
[![平台](https://img.shields.io/badge/Windows%20%7C%20macOS-10%20%2F%2011%20%C2%B7%20Apple%20Silicon%20%2F%20Intel-111827?style=flat-square)](#下载安装)
[![版本](https://img.shields.io/badge/%E4%BB%93%E5%BA%93%E7%89%88%E6%9C%AC-0.3.0-f59e0b?style=flat-square)](#版本与发布)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue?style=flat-square)](LICENSE)

</div>

---

> **先看这里 —— 项目指引**
>
> | 用途 | 地址 |
> | --- | --- |
> | 🏠 **市场主页 / 产品介绍 / 演示视频 / 下载入口** | **<https://ueuiuiuu.github.io/ueui/market/codedash/>** |
> | 📘 功能与使用文档 | <https://ueuiuiuu.github.io/ueui/market/codedash/docs.html> |
> | 🧾 更新日志 | <https://ueuiuiuu.github.io/ueui/market/codedash/log.html> |
> | 📦 安装包 / 全部版本 | <https://github.com/ueuiuiuu/CodeDash/releases> |
> | 🧩 集市 · 工具与扩展 | <https://ueuiuiuu.github.io/ueui/market/tools/> |
> | 💬 演示视频（B 站） | [产品演示](https://www.bilibili.com/video/BV1tjJp6bEvZ) · [浏览器与桌面自动化](https://www.bilibili.com/video/BV1CP3m6NEM9) · [学习模式](https://www.bilibili.com/video/BV1NuH762E9k) |
>
> 想直接装上用 → 打开市场主页点「下载」；想看代码怎么跑 → 跳到 [从源码运行](#从源码运行)。

---

## 目录

- [这是什么](#这是什么)
- [核心特性](#核心特性)
- [双进程架构](#双进程架构)
- [三种工作模式](#三种工作模式)
- [内置工具一览](#内置工具一览)
- [下载安装](#下载安装)
- [从源码运行](#从源码运行)
- [配置说明](#配置说明)
- [环境变量](#环境变量)
- [目录结构](#目录结构)
- [文档索引](#文档索引)
- [常见问题](#常见问题)
- [版本与发布](#版本与发布)
- [许可与署名](#许可与署名)

---

## 这是什么

CodeDash（仓库代号 **UDash**）是一款运行在 Windows / macOS 上的 **AI 原生桌面 IDE**。

它不是「编辑器里塞一个聊天框」，而是把 Agent 需要的能力都做进同一个引擎进程：读代码、改代码、跑测试、控浏览器、控鼠标键盘、查资料、写计划、并行开子 Agent。

只要一句话交代目标，它自己规划步骤、改文件、跑命令、自我校验，然后把结果交回来。

- **桌面壳**：Electron 32 + React 18 + TypeScript + Vite 5，内置 Monaco 编辑器与 Xterm 终端。
- **命令行宿主**：`agent-core/src/cli.ts`，readline 终端交互，同样驱动这台引擎，不需要 Electron。
- **引擎**：`agent-core`，零 Agent 框架依赖的 TypeScript 实现，`think → act → stream` 主循环。
- **通信**：桌面壳走 JSON-RPC 2.0 over stdio，没有本地端口，不暴露网络面。

## 核心特性

| 能力 | 说明 |
| --- | --- |
| 🧠 **自研 Agent 引擎** | `agent-core` 不依赖 LangChain / AutoGPT 之类框架；Plan、Agent、Chain 三种模式共用同一套工具协议与上下文分层。 |
| 🔍 **深度代码理解** | tree-sitter 解析 + `bge-small-zh` 语义嵌入，BM25 与向量双层召回，索引可完全离线；支持增量 diff 更新。 |
| 🌐 **浏览器自动化** | 内置 Chromium 控制器，导航、点击、输入、滚动、截图、上传等 12 项操作，AI 像人一样用网页。 |
| 🖱️ **计算机控制** | 基于 `@nut-tree/nut-js` 驱动鼠标、键盘与屏幕，桌面操作也归 Agent 管。 |
| 🧱 **宿主可替换** | 引擎与界面分离，一方崩溃不影响另一方；已内置桌面壳与 CLI 两个宿主，共用同一套编排与工具。 |
| 🧩 **三层记忆** | 任务摘要 + 轮次向量索引 + RRF 融合召回，长会话不丢上下文；上下文按热/温/冷分层压缩。 |
| ⏰ **自动化调度** | 一次性、每日、每周、自定义间隔四种触发，定时执行 AI 任务。 |
| 🎙️ **离线语音** | 集成 Vosk 引擎，语音转文字在本机完成，不上传云端。 |
| 🔀 **工作流编排** | 并行、串行、Pipeline、Loop 四种执行模式，复杂任务一键编排。 |
| 📊 **Langfuse 可观测** | 追踪、数据集、评测记录、提示词版本管理、用例级记忆，可接自建或云端 Langfuse。 |
| 📚 **学习模式** | 代码旁生成讲解、公式与图示（KaTeX 渲染），复习不用切窗口。 |
| 🌏 **中英双语界面** | `zh-CN` / `en-US` 两套 i18n 文案，随系统语言切换。 |

## 双进程架构

界面是界面，引擎是引擎。桌面壳只通过一条 JSON-RPC 2.0 管道说话；命令行版是同一台引擎的另一个宿主，连管道都省了。

```mermaid
flowchart LR
    subgraph HOSTS["宿主层（可替换 · 已内置两个）"]
        A["Electron Shell（桌面）<br/>React 18 · Vite 5<br/>Monaco / Xterm / 浏览器面板"]
        G["CLI Agent（终端）<br/>readline 交互<br/>cli.ts + cli/local-host.ts"]
    end

    subgraph PIPE["桌面壳的传输层"]
        B["JSON-RPC 2.0 over stdio<br/>请求 / 流式事件<br/>无本地端口 · 无网络面"]
    end

    subgraph CORE["agent-core（引擎进程）"]
        C["think → act → stream 主循环"]
        D["工具层<br/>文件 / Shell / 浏览器 / 计算机 / 联网 / 子 Agent"]
        E["上下文与记忆<br/>摘要 + 向量索引 + RRF 召回"]
        F["模式编排<br/>Plan / Agent / Chain / Workflow"]
    end

    A <--> B
    B <--> C
    G -->|"进程内宿主，不经 stdio"| C
    C --> D
    C --> E
    C --> F
```

```text
  Electron Shell  --JSON-RPC 2.0 over stdio-->  agent-core
  CLI Agent       --readline / in-process---->  agent-core

  agent-core = tools · memory · context · plan · chain · workflow · langfuse
```

两者是同一台引擎的两个宿主：

- **Electron Shell** 把界面进程与引擎进程拆开，靠 JSON-RPC 2.0 over stdio 通信。
- **CLI Agent** 只替换了两处 —— 传输层换成 `readline` 终端，宿主层换成 `cli/local-host.ts` 里的 Node 实现；编排、工具、记忆、上下文压缩全部复用。

好处很直接：

- **崩溃隔离**：引擎挂了桌面界面还能报错，界面崩了引擎的会话不丢。
- **宿主可替换**：同一套 `agent-core` 已带两个宿主（Electron 与 CLI），引擎可单独升级、单独调试，也能接别的客户端。
- **无端口**：桌面壳不监听 TCP，天然少一层被扫的风险；CLI 连管道都不用。

## 三种工作模式

| 模式 | 权限 | 适合场景 | 产物 |
| --- | --- | --- | --- |
| **Plan** | 只读 | 需求还没想清楚，先让 Agent 探路 | 结论写入 `.plan.md`，按 DAG 排序的步骤清单 |
| **Agent** | 全权 | 方案已定，只等落地 | 改文件、跑命令、控浏览器，实时流式输出 |
| **Chain** | 全权 + 队列 | 一次交代一串活儿 | Plan → Agent → Plan → Agent 自动循环直到队列清空 |

> 这三种是**交互模式**，决定权限与一轮任务的推进方式。另有一组「工作流执行模式」（并行 / 串行 / Pipeline / Loop），那是 `workflow` 工具内部的编排方式，与这里不是同一层概念。

## 内置工具一览

`agent-core/src/tools/builtins/` 下约 40 个工具，按域分组：

| 分组 | 工具 |
| --- | --- |
| **文件与编辑** | `ReadFile` `CreateFile` `EditFile` `EditLine` `Glob` `Grep` |
| **执行与检索** | `Bash` `code_search`（tree-sitter + BM25/向量双层召回）`todo_write` `ask_user` |
| **浏览器（12）** | `browser_navigate` `browser_click` `browser_click_text` `browser_type` `browser_press_key` `browser_scroll` `browser_hover` `browser_snapshot` `browser_screenshot` `browser_upload` `browser_wait` `browser_hide` |
| **计算机（10）** | `computer_mouse_move` `computer_mouse_click` `computer_mouse_double_click` `computer_mouse_drag` `computer_mouse_scroll` `computer_keyboard_type` `computer_keyboard_press` `computer_get_screen_size` `computer_screenshot` `computer_wait` |
| **联网** | `web_search` `web_read_page` `WebFetch` |
| **协作与编排** | `subagent_explore`（子 Agent 探索）`workflow`（并行/串行/Pipeline/Loop） |
| **记忆与观测** | `langfuse_*` `record_write` |
| **学习模式** | `learn_artifact` `learn_bank_read` `learn_bank_write` |

> 工具名与实现保持一致：文件 / 终端类为 PascalCase（`ReadFile`、`CreateFile`、`Bash`），检索、联网与业务类为 snake_case（`code_search`、`web_search`）。CLI 版只注册其中不依赖 Electron 的子集。

## 下载安装

> 安装包经 GitHub Releases 分发：Windows 版在本仓库 Releases，macOS 版仍在旧仓库 Releases。

**macOS**（Apple Silicon / Intel，**v0.2.1**）

- [Apple Silicon（M 系列）.dmg](https://github.com/ueuiuiuu/ueui/releases/download/v0.2.1/CodeDash-0.2.1-arm64.dmg)
- [Intel 芯片 .dmg](https://github.com/ueuiuiuu/ueui/releases/download/v0.2.1/CodeDash-0.2.1-x64.dmg)

首次打开会被系统拦截（未使用 Apple 开发者证书签名）。二选一放行：

```bash
# 方式一：系统设置 → 隐私与安全性 → 点「仍要打开」
# 方式二：移除隔离属性
xattr -dr com.apple.quarantine /Applications/CodeDash.app
```

**Windows**（Windows 10 / 11，**v0.3.0**）

- [安装程序 .exe](https://github.com/ueuiuiuu/CodeDash/releases/download/v0.3.0/CodeDash.Setup.0.3.0.exe)
- [全部版本与更新日志](https://github.com/ueuiuiuu/CodeDash/releases)

安装包未做代码签名，首次运行可能被 SmartScreen 拦截，选择「仍要运行」即可。安装过程可选安装目录。

**运行前提**

- **Windows**：Agent 引擎通过系统 Node.js 启动，请先确认机器上已装 Node.js（建议 ≥ 20，本项目在 Node 22 上开发验证）。
- **macOS**：引擎使用应用内置运行时启动，无需预装 Node.js。
- **已知限制**：macOS Apple Silicon 上 Vosk 语音转文字依赖的 `ffi-napi` 暂无预编译产物，该功能会自动不可用，不影响其余功能。

## 从源码运行

仓库是两个独立子项目，**没有根 `package.json`**，需要分别安装依赖。

```bash
git clone https://github.com/ueuiuiuu/CodeDash.git
cd CodeDash

# 1) 引擎依赖
cd agent-core && npm install && cd ..

# 2) 桌面壳依赖（postinstall 会拉取 Electron 版 better-sqlite3）
cd electron-shell && npm install
```

### 常用命令

| 目标 | 命令 | 说明 |
| --- | --- | --- |
| 引擎开发（热重载） | `cd agent-core && npm run dev` | `tsx --watch src/index.ts`，走 stdio 等前端连 |
| 引擎构建 | `cd agent-core && npm run build` | `tsc --outDir dist` |
| 引擎单测 | `cd agent-core && npm test` | `tsx --test test/*.test.ts` |
| 命令行版 Agent | `cd agent-core && npm run cli` | 不启 Electron，直接在终端对话 |
| 只跑前端 Vite | `cd electron-shell && npm run dev` | 仅渲染进程预览 |
| 完整开发运行 | `cd electron-shell && npm run electron:dev` | 先构建再 `electron .` |
| 打包（当前平台） | `cd electron-shell && npm run build` | sqlite → agent-core tsc → 壳 tsc → Vite → electron-builder |
| 打包（Windows） | `cd electron-shell && npm run package:win` | 产出 NSIS 安装包到 `release/` |

打包时 `extraResources` 会把 `agent-core/dist`、`agent-core/mcp`、`agent-core/package.json` 一并塞进安装包，所以**必须先构建 agent-core**（`npm run build` / `package:win` 已内置这一步）。

### 命令行版（CLI Agent）

```bash
cd agent-core

# 在当前目录开始对话
npm run cli

# 指定工作目录
npx tsx src/cli.ts --workspace /path/to/project

# 跳过工具审批（yolo）
npx tsx src/cli.ts --yolo

# 临时覆盖模型配置
npx tsx src/cli.ts --base-url https://api.deepseek.com/v1 --api-key sk-xxx --model deepseek-chat
```

## 配置说明

- **图形界面**：设置面板里填 Base URL / API Key / 模型名，保存后立即推送给引擎生效（v0.2.1 起不必重启）。
- **配置文件目录**：默认 `~/.udash`（可用 `UDASH_CONFIG_DIR` 改）
  - `config.json` —— 非敏感设置：Skills、Rules、MCP 服务、上下文窗口、联网开关、思考强度等。
  - `llm.json` —— 模型凭据（`baseUrl` / `apiKey` / `model`），单独存放便于收紧权限、也方便你决定要不要纳入备份同步。
- **优先级**：环境变量 > `llm.json` > 内置默认值。
- **MCP 插件**：随包携带示例服务 `agent-core/mcp/demo-server.cjs`，可在设置里增删 MCP 服务（`command` / `args` / `env` / `autoStart`）。

### 数据存放

| 数据 | 位置 |
| --- | --- |
| 配置 / 技能 / 规则 / MCP | `~/.udash/config.json`（`UDASH_CONFIG_DIR` 可改） |
| 模型凭据 | `~/.udash/llm.json` |
| 会话历史 / 代码索引 | Electron 用户数据目录（不在应用包内，升级重装不丢） |
| Langfuse 项目数据 | `<用户数据目录>/langfuse/langfuse.db`（删除项目目录会连同数据集、评测记录、追踪一起删除） |

## 环境变量

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `UDASH_LLM_URL` | `https://api.openai.com/v1` | OpenAI 兼容 Base URL |
| `UDASH_LLM_KEY` | — | 模型 API Key |
| `UDASH_LLM_MODEL` | `gpt-4o` | 模型名 |
| `UDASH_LLM_MAX_TOKENS` | `8192` | 单次回复最大输出 token |
| `UDASH_LLM_TEMP` | `0.3` | 采样温度 |
| `UDASH_LLM_VISION` | 自动探测 | 是否支持图片输入（`true` / `false`） |
| `UDASH_REASONING_EFFORT` | `high` | 思考强度：`off` / `low` / `high` / `max` |
| `UDASH_CTX_MAX_TOKENS` | `128000` | 上下文窗口上限 |
| `UDASH_CTX_TARGET_TOKENS` | `80000` | 压缩触发目标 |
| `UDASH_HOT_TURNS` | `8` | 热窗口保留轮次（原文不压缩） |
| `UDASH_WARM_TURNS` | `12` | 温窗口轮次（摘要保留） |
| `UDASH_EMBEDDING_ENABLED` | `false` | 是否启用远端语义检索嵌入 |
| `UDASH_EMBEDDING_URL` / `_KEY` / `_MODEL` | — / — / `text-embedding-3-small` | 嵌入服务配置 |
| `UDASH_HF_MIRROR` | `https://hf-mirror.com` | 本地嵌入模型下载镜像 |
| `UDASH_TOOL_MODE` | `yolo` | 工具审批：`ask` 逐次确认 / `yolo` 直接执行 |
| `UDASH_MAX_TOOL_LOOPS` | `50` | 单轮工具循环上限 |
| `UDASH_WEB_BASE_URL` | — | 联网工具（搜索/抓取）网关地址 |
| `UDASH_SESSION_DIR` | `./sessions` | 会话落盘目录（CLI 版默认 `~/.codedash/cli-sessions`） |
| `UDASH_CONFIG_DIR` | `~/.udash` | 配置目录 |

> 密钥只放环境变量或 `llm.json`，不要写进仓库。`.gitignore` 已屏蔽 `.env*`、`*.local.json`、`*secret*.json`、`*credential*.json`。

## 目录结构

```text
CodeDash/
├─ agent-core/                  # 引擎（无界面，可独立复用）
│  ├─ src/
│  │  ├─ orchestrator/          # main-agent · indexer-agent · recall · task-detector
│  │  ├─ tools/builtins/        # 约 40 个内置工具
│  │  ├─ code-search/           # tree-sitter + BM25 + 向量双层召回
│  │  ├─ context/               # 上下文分层与压缩
│  │  ├─ memory/                # 三层记忆与 RRF 融合
│  │  ├─ plan/                  # Plan 模式与步骤 DAG 调度
│  │  ├─ workflow/              # 并行 / 串行 / Pipeline / Loop
│  │  ├─ session/  ipc/         # 会话状态 · JSON-RPC 传输层
│  │  ├─ mcp/  skills/  learn/  # 插件 · 技能 · 学习模式
│  │  ├─ automation/            # 定时任务调度
│  │  ├─ langfuse/              # 追踪 / 数据集 / 评测
│  │  ├─ llm/  deepseek/        # 模型客户端与厂商适配
│  │  ├─ index.ts               # stdio 引擎入口（桌面壳用）
│  │  ├─ cli.ts                 # 命令行版入口
│  │  └─ cli/local-host.ts      # CLI 宿主实现（替代 Electron 主进程）
│  ├─ mcp/demo-server.cjs       # 随包 MCP 示例
│  └─ test/                     # node:test 单测
├─ electron-shell/              # 桌面壳（Electron + React）
│  ├─ electron/                 # 主进程：main · preload · agent-bridge · git / langfuse / learn 服务
│  ├─ src/components/           # ChatPanel · PlanPanel · ChainPanel · EditorPanel ·
│  │                            # TerminalPanel · BrowserPanel · DiffPanel · LearnLayout …
│  ├─ src/langfuse/vendor/      # vendored 上游 Langfuse 前端（追踪树 / IO 查看器 / 图表）
│  ├─ src/i18n/                 # zh-CN / en-US
│  ├─ src/store/  src/utils/    # 前端状态与工具函数
│  └─ scripts/fetch-sqlite-electron.cjs
├─ docs/                        # 设计与实现文档（见下）
├─ tools/                       # 诊断脚本
├─ ref-prompts.md               # 提示词参考
└─ udash-icons.html             # 图标预览页
```

> 本地若出现 `langfuse/`、`langfuse-js/` 目录，那是用于对照与集成的上游源码副本，不被本仓库跟踪；真正随仓库走的是 `electron-shell/src/langfuse/vendor/`。

## 文档索引

`docs/` 下是各子系统的实现说明，读代码前先看这几篇效率更高：

| 文档 | 内容 |
| --- | --- |
| [plan-mode.md](docs/plan-mode.md) | Plan 模式：只读探路、`.plan.md` 产物与确认流程 |
| [dag-scheduler.md](docs/dag-scheduler.md) | Plan 步骤的 DAG 调度算法 |
| [chain-mode.md](docs/chain-mode.md) | Chain 模式：Plan ↔ Agent 自动循环队列 |
| [memory-system.md](docs/memory-system.md) | 三层记忆架构与召回融合 |
| [code-index-diff.md](docs/code-index-diff.md) | 代码索引的增量差异更新机制 |
| [automation.md](docs/automation.md) | 自动化调度系统 |
| [subagent-explore.md](docs/subagent-explore.md) | SubAgent 探索模式 |
| [unified-timeline-design.md](docs/unified-timeline-design.md) | 统一时间线输出样式设计 |
| [comparison-with-commercial-tools.md](docs/comparison-with-commercial-tools.md) | 与 Cursor / Trae / Claude Code / Codex 的对比分析 |

线上文档与更新日志：<https://ueuiuiuu.github.io/ueui/market/codedash/docs.html>

## 常见问题

**Q：Windows 上首次运行提示「未知发布者」怎么办？**
安装包未签名，SmartScreen 的「更多信息 → 仍要运行」即可继续。

**Q：macOS 提示「CodeDash.app 已损坏，无法打开」？**
这是 Gatekeeper 对未签名包的隔离标记，执行 `xattr -dr com.apple.quarantine /Applications/CodeDash.app` 后重新打开。

**Q：启动后引擎起不来 / 一直转圈？**
Windows 版引擎由系统 Node.js 拉起，先 `node -v` 确认已安装；macOS 版用内置运行时，出问题优先看「关于」页版本与 `llm.json` 配置。再检查 `~/.udash/llm.json` 里的 `baseUrl` / `apiKey` 是否可用（v0.2.1 起设置面板保存后立即生效，无需重启）。

**Q：`npm install` 卡在 better-sqlite3？**
`electron-shell` 的 `postinstall` 会跑 `scripts/fetch-sqlite-electron.cjs` 拉取 Electron ABI 版本；网络受限时可先 `npm run prepare:sqlite` 单独重试。

**Q：语义检索很慢或占内存？**
默认走本地 `bge-small-zh` 嵌入模型（首次会从 `UDASH_HF_MIRROR` 下载）。想省资源就把 `UDASH_EMBEDDING_ENABLED` 保持关闭，只走 BM25 关键词召回。

**Q：Agent 乱删文件 / 乱跑命令怎么办？**
用 Plan 模式先审方案；或把 `UDASH_TOOL_MODE` 设为 `ask`，每个工具调用前人工确认。仓库自身建议在 Git 干净状态下作业，随时 `git diff` 复核。

**Q：语音转文字没反应？**
macOS（尤其 Apple Silicon）上 Vosk 依赖的 `ffi-napi` 无预编译产物，该功能会自动不可用；Windows 正常。语音只在本机转写，不上传云端。

**Q：怎么接自己的模型？**
任何 OpenAI 兼容端点都行：设置里填 Base URL 与 Key，或 `UDASH_LLM_URL` / `UDASH_LLM_KEY` / `UDASH_LLM_MODEL` 三件套。

## 版本与发布

| | 版本 | 说明 |
| --- | --- | --- |
| 仓库源码 | `0.3.0`（package.json） | `agent-core` 与 `electron-shell` 同步版本号 |
| Windows 发布版 | `0.3.0` | NSIS 安装程序，Langfuse 评测工作区 · 联网工具 · 思考强度 · 图片输入 · 命令行版 Agent |
| macOS 发布版 | `0.2.1` | 修复版，Apple Silicon / Intel |

v0.3.0 的能力（源码与 Windows 安装包均已发布）：

- **Langfuse 评测工作区**：第五种项目类型，数据集 / 评测器 / 评测规则 / 任务队列 / 分数 / 追踪与观测全部落在本机一个 SQLite 文件，运行时不需要 Docker；含规则型与 LLM 型评测、提示词版本管理、用例级记忆模式。
- **联网工具**：`web_search` 与 `web_read_page`，复用同一个 API Key，设置里有总开关。
- **思考强度**：关闭 / 低 / 高 / 最高，对应 `thinking` 与 `reasoning_effort`；输出上限默认 8192，服务端 400 时自动降级重试。
- **图片输入**：接入 Files API（upload / list / get / delete），支持选图与 Ctrl+V 粘贴。
- **命令行版 Agent**：复用同一套编排与工具，只替换传输层与宿主实现。

完整变更（v0.1.0 → v0.3.0）见 [更新日志](https://ueuiuiuu.github.io/ueui/market/codedash/log.html)。

## 许可与署名

本项目以 **Apache License 2.0** 发布：全文见 [LICENSE](LICENSE)，第三方归属见 [NOTICE](NOTICE)。

- **允许**：商用、修改、分发、私有化部署，也可以作为更大项目的一部分。
- **要求**：保留 `LICENSE`、`NOTICE` 与源码中的版权声明；修改过的文件需标注「已修改」；分发时需一并保留 `NOTICE` 里的归属信息。
- **不授予**：作者商标与项目名称的使用权（Apache-2.0 第 6 条），「合理且惯常地说明来源」除外。

### 转载与 fork 署名

Apache-2.0 本身已经要求保留版权与许可声明，这是法律层面的署名义务。在此之外，也希望你在二次分发时（不强制，但很欢迎）在 README 保留一行：

```text
Based on CodeDash (https://github.com/ueuiuiuu/CodeDash) by ueuiuiuu
```

### 第三方组件

- 前端依赖 Electron、React、Vite、Monaco Editor、Xterm.js、Radix UI、Tailwind CSS 等开源项目。
- 引擎依赖 tree-sitter、Xenova Transformers（`bge-small-zh`）、MiniSearch、node-pty、simple-git、nut.js、Vosk。
- `electron-shell/src/langfuse/vendor/` 内的 Langfuse 前端代码来自 [langfuse/langfuse](https://github.com/langfuse/langfuse)，按 MIT Expat 使用（Copyright (c) 2023-2026 ClickHouse, Inc.）。上游 `ee/` 企业版目录**未包含**在本仓库，许可原文见 [vendor/LICENSE-Langfuse.txt](electron-shell/src/langfuse/vendor/LICENSE-Langfuse.txt)。

---

<div align="center">

**[← 回到市场主页](https://ueuiuiuu.github.io/ueui/market/codedash/)** · **[下载 CodeDash](https://github.com/ueuiuiuu/CodeDash/releases)** · **[查看文档](https://ueuiuiuu.github.io/ueui/market/codedash/docs.html)**

<sub>CodeDash — 把下一个需求，交给它跑一遍。</sub>

</div>
