<div align="right">

[简体中文](README.md) | English

</div>

<div align="center">

# CodeDash · UDash

**An AI-native desktop IDE — say one sentence, get a whole workflow done**

Self-built agent engine · deep code understanding · browser automation · computer control

[![Marketplace](https://img.shields.io/badge/Marketplace-ueuiuiuu.github.io-2563eb?style=flat-square)](https://ueuiuiuu.github.io/ueui/market/codedash/)
[![Docs](https://img.shields.io/badge/docs-read-0ea5e9?style=flat-square)](https://ueuiuiuu.github.io/ueui/market/codedash/docs.html)
[![Changelog](https://img.shields.io/badge/changelog-log-64748b?style=flat-square)](https://ueuiuiuu.github.io/ueui/market/codedash/log.html)
[![Releases](https://img.shields.io/badge/download-Releases-16a34a?style=flat-square)](https://github.com/ueuiuiuu/CodeDash/releases)
[![Platform](https://img.shields.io/badge/Windows%20%7C%20macOS-10%20%2F%2011%20%C2%B7%20Apple%20Silicon%20%2F%20Intel-111827?style=flat-square)](#download--install)
[![Version](https://img.shields.io/badge/repo%20version-0.3.0-f59e0b?style=flat-square)](#versions--releases)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue?style=flat-square)](LICENSE)

</div>

---

> **Start here — project guide**
>
> | What | Where |
> | --- | --- |
> | 🏠 **Marketplace / product intro / demo videos / downloads** | **<https://ueuiuiuu.github.io/ueui/market/codedash/>** |
> | 📘 Documentation | <https://ueuiuiuu.github.io/ueui/market/codedash/docs.html> |
> | 🧾 Changelog | <https://ueuiuiuu.github.io/ueui/market/codedash/log.html> |
> | 📦 Installers / all versions | <https://github.com/ueuiuiuu/CodeDash/releases> |
> | 🧩 Marketplace · tools & extensions | <https://ueuiuiuu.github.io/ueui/market/tools/> |
> | 💬 Demo videos (Bilibili, Chinese) | [Product demo](https://www.bilibili.com/video/BV1tjJp6bEvZ) · [Browser & desktop automation](https://www.bilibili.com/video/BV1CP3m6NEM9) · [Learning mode](https://www.bilibili.com/video/BV1NuH762E9k) |
>
> Just want to install it? Open the marketplace and hit "Download". Want to see how the code runs? Jump to [Run from source](#run-from-source).

---

## Contents

- [What it is](#what-it-is)
- [Core features](#core-features)
- [Two-process architecture](#two-process-architecture)
- [Three interaction modes](#three-interaction-modes)
- [Built-in tools](#built-in-tools)
- [Download & install](#download--install)
- [Run from source](#run-from-source)
- [Configuration](#configuration)
- [Environment variables](#environment-variables)
- [Repository layout](#repository-layout)
- [Documentation index](#documentation-index)
- [FAQ](#faq)
- [Versions & releases](#versions--releases)
- [License & attribution](#license--attribution)

---

## What it is

CodeDash (internal codename **UDash**) is an **AI-native desktop IDE** for Windows and macOS.

It is not "a chat box bolted onto an editor". Everything an agent needs lives in the same engine process: read code, edit code, run tests, drive a browser, move the mouse and type on the keyboard, look things up, write plans, and run sub-agents in parallel.

Give it a goal in one sentence; it plans the steps, edits files, runs commands, verifies itself, and hands the result back.

- **Desktop shell**: Electron 32 + React 18 + TypeScript + Vite 5, with Monaco editor and Xterm terminal built in.
- **CLI host**: `agent-core/src/cli.ts`, a readline terminal that drives the same engine without Electron.
- **Engine**: `agent-core`, a TypeScript implementation with no agent framework dependency, built around a `think → act → stream` loop.
- **Transport**: the desktop shell speaks JSON-RPC 2.0 over stdio — no local port, no network surface.

## Core features

| Capability | Description |
| --- | --- |
| 🧠 **Self-built agent engine** | `agent-core` depends on no framework such as LangChain or AutoGPT; Plan, Agent and Chain share one tool protocol and one context-layering scheme. |
| 🔍 **Deep code understanding** | tree-sitter parsing plus `bge-small-zh` semantic embeddings, two-stage recall over BM25 and vectors, fully offline indexing, incremental diff updates. |
| 🌐 **Browser automation** | Built-in Chromium controller with 12 actions — navigate, click, type, scroll, screenshot, upload and more. |
| 🖱️ **Computer control** | Mouse, keyboard and screen driven through `@nut-tree/nut-js`; desktop operations belong to the agent too. |
| 🧱 **Replaceable host** | Engine and UI are separated; a crash in one does not take down the other. Two hosts ship today (desktop shell and CLI) sharing one orchestration layer. |
| 🧩 **Three-tier memory** | Task summaries + per-turn vector index + RRF fusion recall keep long sessions coherent; context is compacted in hot / warm / cold tiers. |
| ⏰ **Scheduled automation** | One-off, daily, weekly and custom-interval triggers run AI tasks on a schedule. |
| 🎙️ **Offline speech** | Vosk runs speech-to-text locally; nothing is uploaded. |
| 🔀 **Workflow orchestration** | Parallel, sequential, pipeline and loop execution modes. |
| 📊 **Langfuse observability** | Traces, datasets, eval records, prompt versioning and per-case memory, against a self-hosted or cloud Langfuse. |
| 📚 **Learning mode** | Explanations, formulas and diagrams (KaTeX) generated next to the code. |
| 🌏 **Bilingual UI** | `zh-CN` / `en-US` message catalogs that follow the system language. |

## Two-process architecture

The UI is the UI; the engine is the engine. The desktop shell talks to it over a single JSON-RPC 2.0 pipe, and the CLI is another host of the same engine — one that skips the pipe entirely.

```mermaid
flowchart LR
    subgraph HOSTS["Host layer (replaceable · two built in)"]
        A["Electron Shell (desktop)<br/>React 18 · Vite 5<br/>Monaco / Xterm / browser panel"]
        G["CLI Agent (terminal)<br/>readline interaction<br/>cli.ts + cli/local-host.ts"]
    end

    subgraph PIPE["Desktop transport"]
        B["JSON-RPC 2.0 over stdio<br/>requests / streamed events<br/>no local port · no network surface"]
    end

    subgraph CORE["agent-core (engine process)"]
        C["think → act → stream loop"]
        D["Tool layer<br/>files / shell / browser / computer / web / sub-agents"]
        E["Context & memory<br/>summary + vector index + RRF recall"]
        F["Mode orchestration<br/>Plan / Agent / Chain / Workflow"]
    end

    A <--> B
    B <--> C
    G -->|"in-process host, no stdio"| C
    C --> D
    C --> E
    C --> F
```

```text
  Electron Shell  --JSON-RPC 2.0 over stdio-->  agent-core
  CLI Agent       --readline / in-process---->  agent-core

  agent-core = tools · memory · context · plan · chain · workflow · langfuse
```

Two hosts, one engine:

- **Electron Shell** keeps the UI process and the engine process apart and connects them with JSON-RPC 2.0 over stdio.
- **CLI Agent** swaps exactly two things — `readline` for the transport and a Node host in `cli/local-host.ts` for the Electron main process. Orchestration, tools, memory and context compaction are all reused.

What that buys you:

- **Crash isolation**: if the engine dies, the UI can still report the error; if the UI dies, the engine's session survives.
- **Replaceable hosts**: the same `agent-core` already runs under two hosts (Electron and CLI) and can be upgraded, debugged or embedded in another client on its own.
- **No ports**: the desktop shell listens on no TCP port, so there is one less surface to scan. The CLI does not even need a pipe.

## Three interaction modes

| Mode | Permissions | Good for | Output |
| --- | --- | --- | --- |
| **Plan** | Read-only | Requirements are still fuzzy; let the agent scout first | Conclusions written to `.plan.md` as a DAG-ordered step list |
| **Agent** | Full | The plan is settled and just needs executing | File edits, commands, browser control, streamed output |
| **Chain** | Full + queue | A batch of work handed over at once | Plan → Agent → Plan → Agent until the queue drains |

> These are **interaction modes**: they decide permissions and how a single task advances. The "workflow execution modes" (parallel / sequential / pipeline / loop) are a different concept, internal to the `workflow` tool.

## Built-in tools

About 40 tools under `agent-core/src/tools/builtins/`, grouped by domain:

| Group | Tools |
| --- | --- |
| **Files & editing** | `ReadFile` `CreateFile` `EditFile` `EditLine` `Glob` `Grep` |
| **Execution & search** | `Bash` `code_search` (tree-sitter + BM25/vector two-stage recall) `todo_write` `ask_user` |
| **Browser (12)** | `browser_navigate` `browser_click` `browser_click_text` `browser_type` `browser_press_key` `browser_scroll` `browser_hover` `browser_snapshot` `browser_screenshot` `browser_upload` `browser_wait` `browser_hide` |
| **Computer (10)** | `computer_mouse_move` `computer_mouse_click` `computer_mouse_double_click` `computer_mouse_drag` `computer_mouse_scroll` `computer_keyboard_type` `computer_keyboard_press` `computer_get_screen_size` `computer_screenshot` `computer_wait` |
| **Web** | `web_search` `web_read_page` `WebFetch` |
| **Collaboration & orchestration** | `subagent_explore` (sub-agent exploration) `workflow` (parallel / sequential / pipeline / loop) |
| **Memory & observability** | `langfuse_*` `record_write` |
| **Learning mode** | `learn_artifact` `learn_bank_read` `learn_bank_write` |

> Tool names match their implementations: file and terminal tools are PascalCase (`ReadFile`, `CreateFile`, `Bash`), search, web and domain tools are snake_case (`code_search`, `web_search`). The CLI registers only the subset that does not depend on Electron.

## Download & install

> Installers are distributed through GitHub Releases: the Windows build lives in this repository's Releases, while the macOS build is still published in the legacy repository's Releases.

**macOS** (Apple Silicon / Intel, **v0.2.1**)

- [Apple Silicon (M-series) .dmg](https://github.com/ueuiuiuu/ueui/releases/download/v0.2.1/CodeDash-0.2.1-arm64.dmg)
- [Intel .dmg](https://github.com/ueuiuiuu/ueui/releases/download/v0.2.1/CodeDash-0.2.1-x64.dmg)

The app is not signed with an Apple developer certificate, so Gatekeeper will block it on first launch. Clear it one of two ways:

```bash
# Option 1: System Settings → Privacy & Security → "Open Anyway"
# Option 2: strip the quarantine attribute
xattr -dr com.apple.quarantine /Applications/CodeDash.app
```

**Windows** (Windows 10 / 11, **v0.3.0**)

- [Installer .exe](https://github.com/ueuiuiuu/CodeDash/releases/download/v0.3.0/CodeDash.Setup.0.3.0.exe)
- [All versions and changelog](https://github.com/ueuiuiuu/CodeDash/releases)

The installer is unsigned; if SmartScreen blocks it, choose "More info → Run anyway". The installation directory is selectable.

**Prerequisites**

- **Windows**: the agent engine is launched with the system Node.js — make sure Node.js is installed (≥ 20 recommended; this project is developed and verified on Node 22).
- **macOS**: the engine runs on the bundled runtime; no Node.js needed.
- **Known limitation**: on Apple Silicon macOS, `ffi-napi` — which Vosk speech-to-text depends on — has no prebuilt binary, so that feature is unavailable automatically and nothing else is affected.

## Run from source

The repository holds two independent sub-projects with **no root `package.json`**; install their dependencies separately.

```bash
git clone https://github.com/ueuiuiuu/CodeDash.git
cd CodeDash

# 1) engine dependencies
cd agent-core && npm install && cd ..

# 2) desktop shell dependencies (postinstall fetches the Electron build of better-sqlite3)
cd electron-shell && npm install
```

### Common commands

| Goal | Command | Notes |
| --- | --- | --- |
| Engine dev (hot reload) | `cd agent-core && npm run dev` | `tsx --watch src/index.ts`, waits on stdio for the front end |
| Engine build | `cd agent-core && npm run build` | `tsc --outDir dist` |
| Engine tests | `cd agent-core && npm test` | `tsx --test test/*.test.ts` |
| CLI agent | `cd agent-core && npm run cli` | No Electron, talk to it in the terminal |
| Front end only (Vite) | `cd electron-shell && npm run dev` | Renderer preview only |
| Full dev run | `cd electron-shell && npm run electron:dev` | Build first, then `electron .` |
| Package (current platform) | `cd electron-shell && npm run build` | sqlite → agent-core tsc → shell tsc → Vite → electron-builder |
| Package (Windows) | `cd electron-shell && npm run package:win` | NSIS installer written to `release/` |

When packaging, `extraResources` bundles `agent-core/dist`, `agent-core/mcp` and `agent-core/package.json` into the installer, so **`agent-core` must be built first** (`npm run build` and `package:win` already do this).

### CLI agent

```bash
cd agent-core

# start a conversation in the current directory
npm run cli

# point it at a specific working directory
npx tsx src/cli.ts --workspace /path/to/project

# skip tool approval (yolo)
npx tsx src/cli.ts --yolo

# override the model configuration for one run
npx tsx src/cli.ts --base-url https://api.deepseek.com/v1 --api-key sk-xxx --model deepseek-chat
```

## Configuration

- **GUI**: enter Base URL / API Key / model name in the settings panel; saving pushes the config to the engine immediately (no restart since v0.2.1).
- **Config directory**: `~/.udash` by default (override with `UDASH_CONFIG_DIR`)
  - `config.json` — non-sensitive settings: skills, rules, MCP servers, context window, web tools switch, thinking effort, and so on.
  - `llm.json` — model credentials (`baseUrl` / `apiKey` / `model`), kept separate so you can tighten permissions and decide whether to back it up.
- **Precedence**: environment variables > `llm.json` > built-in defaults.
- **MCP plugins**: `agent-core/mcp/demo-server.cjs` ships as a sample; MCP servers (`command` / `args` / `env` / `autoStart`) can be added and removed in settings.

### Where data lives

| Data | Location |
| --- | --- |
| Config / skills / rules / MCP | `~/.udash/config.json` (override with `UDASH_CONFIG_DIR`) |
| Model credentials | `~/.udash/llm.json` |
| Session history / code index | Electron user data directory (outside the app bundle, so upgrades and reinstalls keep it) |
| Langfuse project data | `<user data dir>/langfuse/langfuse.db` (deleting the project directory removes its datasets, eval records and traces) |

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `UDASH_LLM_URL` | `https://api.openai.com/v1` | OpenAI-compatible base URL |
| `UDASH_LLM_KEY` | — | Model API key |
| `UDASH_LLM_MODEL` | `gpt-4o` | Model name |
| `UDASH_LLM_MAX_TOKENS` | `8192` | Max output tokens per reply |
| `UDASH_LLM_TEMP` | `0.3` | Sampling temperature |
| `UDASH_LLM_VISION` | auto-detected | Whether the model accepts image input (`true` / `false`) |
| `UDASH_REASONING_EFFORT` | `high` | Thinking effort: `off` / `low` / `high` / `max` |
| `UDASH_CTX_MAX_TOKENS` | `128000` | Context window ceiling |
| `UDASH_CTX_TARGET_TOKENS` | `80000` | Target size that triggers compaction |
| `UDASH_HOT_TURNS` | `8` | Turns kept verbatim in the hot window |
| `UDASH_WARM_TURNS` | `12` | Turns kept as summaries in the warm window |
| `UDASH_EMBEDDING_ENABLED` | `false` | Enable remote semantic-search embeddings |
| `UDASH_EMBEDDING_URL` / `_KEY` / `_MODEL` | — / — / `text-embedding-3-small` | Embedding service configuration |
| `UDASH_HF_MIRROR` | `https://hf-mirror.com` | Mirror for downloading local embedding models |
| `UDASH_TOOL_MODE` | `yolo` | Tool approval: `ask` to confirm each call, `yolo` to run directly |
| `UDASH_MAX_TOOL_LOOPS` | `50` | Tool-loop limit per turn |
| `UDASH_WEB_BASE_URL` | — | Gateway for the web tools (search / fetch) |
| `UDASH_SESSION_DIR` | `./sessions` | Session directory (CLI defaults to `~/.codedash/cli-sessions`) |
| `UDASH_CONFIG_DIR` | `~/.udash` | Config directory |

> Keep keys in environment variables or `llm.json`, never in the repository. `.gitignore` already excludes `.env*`, `*.local.json`, `*secret*.json` and `*credential*.json`.

## Repository layout

```text
CodeDash/
├─ agent-core/                  # engine (headless, reusable on its own)
│  ├─ src/
│  │  ├─ orchestrator/          # main-agent · indexer-agent · recall · task-detector
│  │  ├─ tools/builtins/        # ~40 built-in tools
│  │  ├─ code-search/           # tree-sitter + BM25 + vector two-stage recall
│  │  ├─ context/               # context layering and compaction
│  │  ├─ memory/                # three-tier memory and RRF fusion
│  │  ├─ plan/                  # Plan mode and DAG step scheduling
│  │  ├─ workflow/              # parallel / sequential / pipeline / loop
│  │  ├─ session/  ipc/         # session state · JSON-RPC transport
│  │  ├─ mcp/  skills/  learn/  # plugins · skills · learning mode
│  │  ├─ automation/            # scheduled task dispatch
│  │  ├─ langfuse/              # tracing / datasets / evals
│  │  ├─ llm/  deepseek/        # model client and vendor adapters
│  │  ├─ index.ts               # stdio engine entry (used by the desktop shell)
│  │  ├─ cli.ts                 # CLI entry
│  │  └─ cli/local-host.ts      # CLI host (replaces the Electron main process)
│  ├─ mcp/demo-server.cjs       # bundled MCP sample
│  └─ test/                     # node:test unit tests
├─ electron-shell/              # desktop shell (Electron + React)
│  ├─ electron/                 # main process: main · preload · agent-bridge · git / langfuse / learn services
│  ├─ src/components/           # ChatPanel · PlanPanel · ChainPanel · EditorPanel ·
│  │                            # TerminalPanel · BrowserPanel · DiffPanel · LearnLayout …
│  ├─ src/langfuse/vendor/      # vendored upstream Langfuse front end (trace tree / IO viewer / charts)
│  ├─ src/i18n/                 # zh-CN / en-US
│  ├─ src/store/  src/utils/    # front-end state and utilities
│  └─ scripts/fetch-sqlite-electron.cjs
├─ docs/                        # design and implementation notes (see below)
├─ tools/                       # diagnostic scripts
├─ ref-prompts.md               # prompt reference
└─ udash-icons.html             # icon preview page
```

> If `langfuse/` or `langfuse-js/` appear locally, they are upstream source copies kept for comparison and integration and are not tracked. What ships with the repository is `electron-shell/src/langfuse/vendor/`.

## Documentation index

`docs/` explains each subsystem; reading these first makes the code much quicker to follow:

| Document | Content |
| --- | --- |
| [plan-mode.md](docs/plan-mode.md) | Plan mode: read-only scouting, `.plan.md` output and the confirmation flow |
| [dag-scheduler.md](docs/dag-scheduler.md) | DAG scheduling algorithm for plan steps |
| [chain-mode.md](docs/chain-mode.md) | Chain mode: the automatic Plan ↔ Agent queue |
| [memory-system.md](docs/memory-system.md) | Three-tier memory architecture and recall fusion |
| [code-index-diff.md](docs/code-index-diff.md) | Incremental diff updates for the code index |
| [automation.md](docs/automation.md) | The scheduled automation system |
| [subagent-explore.md](docs/subagent-explore.md) | Sub-agent exploration mode |
| [unified-timeline-design.md](docs/unified-timeline-design.md) | Unified timeline output design |
| [comparison-with-commercial-tools.md](docs/comparison-with-commercial-tools.md) | Comparison with Cursor / Trae / Claude Code / Codex |

Online docs and changelog: <https://ueuiuiuu.github.io/ueui/market/codedash/docs.html>

## FAQ

**Q: Windows says "Unknown publisher" on first launch.**
The installer is unsigned. Click "More info → Run anyway" in the SmartScreen dialog.

**Q: macOS says CodeDash.app is damaged and cannot be opened.**
That is Gatekeeper's quarantine flag on an unsigned bundle. Run `xattr -dr com.apple.quarantine /Applications/CodeDash.app` and open it again.

**Q: The engine never starts and the UI keeps spinning.**
On Windows the engine is launched with the system Node.js, so check `node -v` first; on macOS it uses the bundled runtime, so check the version on the "About" page and the `llm.json` config. Then verify `baseUrl` / `apiKey` in `~/.udash/llm.json` — since v0.2.1 the settings panel applies changes immediately, no restart required.

**Q: `npm install` hangs on better-sqlite3.**
`electron-shell`'s `postinstall` runs `scripts/fetch-sqlite-electron.cjs` to fetch the Electron ABI build. On a restricted network, retry with `npm run prepare:sqlite` alone.

**Q: Semantic search is slow or memory-hungry.**
By default it uses the local `bge-small-zh` embedding model (downloaded from `UDASH_HF_MIRROR` on first use). To save resources, keep `UDASH_EMBEDDING_ENABLED` off and rely on BM25 keyword recall only.

**Q: How do I stop the agent from deleting files or running commands recklessly?**
Review the plan in Plan mode first, or set `UDASH_TOOL_MODE=ask` so every tool call needs confirmation. Working from a clean Git state and checking `git diff` afterwards is recommended.

**Q: Speech-to-text does nothing.**
On macOS (especially Apple Silicon) the Vosk dependency `ffi-napi` has no prebuilt binary, so the feature is disabled automatically; on Windows it works. Transcription is local-only and never uploaded.

**Q: How do I use my own model?**
Any OpenAI-compatible endpoint works: fill in Base URL and key in settings, or set `UDASH_LLM_URL` / `UDASH_LLM_KEY` / `UDASH_LLM_MODEL`.

## Versions & releases

| | Version | Notes |
| --- | --- | --- |
| Source in repository | `0.3.0` (package.json) | `agent-core` and `electron-shell` share the version |
| Windows release | `0.3.0` | NSIS installer — Langfuse eval workspace · web tools · thinking effort · image input · CLI agent |
| macOS release | `0.2.1` | Fix release, Apple Silicon / Intel |

What v0.3.0 brings (source and the Windows installer are both published):

- **Langfuse eval workspace**: a fifth project type where datasets, evaluators, eval rules, task queues, scores, traces and observations all live in one local SQLite file with no Docker required; includes rule-based and LLM-based evals, prompt versioning and per-case memory.
- **Web tools**: `web_search` and `web_read_page`, reusing the same API key, with a global switch in settings.
- **Thinking effort**: off / low / high / max, mapped to `thinking` and `reasoning_effort`; the output ceiling defaults to 8192 with automatic downgrade and retry on server-side 400s.
- **Image input**: Files API integration (upload / list / get / delete), file picking and Ctrl+V paste.
- **CLI agent**: same orchestration and tools, only the transport and host are swapped.

Full diff (v0.1.0 → v0.3.0) is in the [changelog](https://ueuiuiuu.github.io/ueui/market/codedash/log.html).

## License & attribution

Released under the **Apache License 2.0**: see [LICENSE](LICENSE) for the full text and [NOTICE](NOTICE) for third-party attribution.

- **Permitted**: commercial use, modification, distribution, private deployment, and inclusion in larger projects.
- **Required**: keep `LICENSE`, `NOTICE` and the copyright notices in the source; mark modified files as changed; keep the attribution in `NOTICE` when redistributing.
- **Not granted**: the right to use the author's trademarks or the project name (Apache-2.0 section 6), except for reasonable and customary reference to its origin.

### Attribution for redistribution and forks

Apache-2.0 already requires keeping copyright and license notices, which is a legal obligation. Beyond that, if you redistribute this project (not required, but much appreciated), please keep this line in your README:

```text
Based on CodeDash (https://github.com/ueuiuiuu/CodeDash) by ueuiuiuu
```

### Third-party components

- The front end depends on Electron, React, Vite, Monaco Editor, Xterm.js, Radix UI, Tailwind CSS and other open-source projects.
- The engine depends on tree-sitter, Xenova Transformers (`bge-small-zh`), MiniSearch, node-pty, simple-git, nut.js and Vosk.
- The Langfuse front end under `electron-shell/src/langfuse/vendor/` comes from [langfuse/langfuse](https://github.com/langfuse/langfuse) and is used under the MIT Expat license (Copyright (c) 2023-2026 ClickHouse, Inc.). The upstream `ee/` enterprise directory is **not** included; see [vendor/LICENSE-Langfuse.txt](electron-shell/src/langfuse/vendor/LICENSE-Langfuse.txt).

---

<div align="center">

**[← Marketplace](https://ueuiuiuu.github.io/ueui/market/codedash/)** · **[Download CodeDash](https://github.com/ueuiuiuu/CodeDash/releases)** · **[Documentation](https://ueuiuiuu.github.io/ueui/market/codedash/docs.html)**

<sub>CodeDash — hand it the next task, let it run once.</sub>

</div>
