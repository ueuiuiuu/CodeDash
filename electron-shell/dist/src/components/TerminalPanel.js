import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useCallback } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
let termIdCounter = 0;
export default function TerminalPanel({ workspaceRoot }) {
    const containerRef = useRef(null);
    const termRef = useRef(null);
    const fitRef = useRef(null);
    const termId = useRef(`term-${++termIdCounter}`).current;
    const initTerminal = useCallback(() => {
        if (!containerRef.current || termRef.current)
            return;
        const term = new Terminal({
            cursorBlink: true,
            fontSize: 13,
            fontFamily: "'Cascadia Code', 'Fira Code', monospace",
            theme: {
                background: "#000000",
                foreground: "#cccccc",
                cursor: "#ffffff",
            },
        });
        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        term.open(containerRef.current);
        term.focus();
        fitAddon.fit();
        termRef.current = term;
        fitRef.current = fitAddon;
        const cwd = workspaceRoot || (process.cwd?.() ?? ".");
        // 尝试创建 PTY
        window.udash.terminalCreate(termId, cwd).then((ok) => {
            if (!ok) {
                // PTY 失败 — 显示原因并启用 fallback 本地终端
                term.write("[PTY backend unavailable — using local terminal mode]\r\n");
                term.write("(Run 'electron-rebuild' to fix node-pty native modules)\r\n$ ");
                setupFallback(term);
            }
        });
        const unsubData = window.udash.onTerminalData((data) => {
            term.write(data);
        });
        const unsubExit = window.udash.onTerminalExit(() => {
            term.write("\r\n[Process exited]\r\n");
        });
        term.onData((data) => {
            window.udash.terminalWrite(termId, data);
        });
        const handleResize = () => {
            fitAddon.fit();
            window.udash.terminalResize(termId, term.cols, term.rows);
        };
        window.addEventListener("resize", handleResize);
        return () => {
            window.removeEventListener("resize", handleResize);
            unsubData();
            unsubExit();
            window.udash.terminalKill(termId);
            term.dispose();
            termRef.current = null;
            fitRef.current = null;
        };
    }, [workspaceRoot, termId]);
    useEffect(() => {
        const cleanup = initTerminal();
        return () => cleanup?.();
    }, [initTerminal]);
    // workspaceRoot 变化时重启终端
    useEffect(() => {
        if (!termRef.current)
            return;
        window.udash.terminalKill(termId);
        const cwd = workspaceRoot || (process.cwd?.() ?? ".");
        window.udash.terminalCreate(termId, cwd);
    }, [workspaceRoot, termId]);
    return (_jsxs("div", { className: "panel", style: { display: "flex", flexDirection: "column" }, children: [_jsx("div", { className: "panel-header", children: "Terminal" }), _jsx("div", { ref: containerRef, className: "terminal-container" })] }));
}
/** PTY 不可用时的 fallback 简单本地终端 */
function setupFallback(term) {
    let line = "";
    term.onData((data) => {
        for (const ch of data) {
            if (ch === "\r") {
                // Enter — 逐字符 echo 回退
                term.write("\r\n");
                if (line.trim()) {
                    tryEchoCommand(term, line.trim());
                }
                term.write("$ ");
                line = "";
            }
            else if (ch === "\x7f" || ch === "\b") {
                // Backspace
                if (line.length > 0) {
                    line = line.slice(0, -1);
                    term.write("\b \b");
                }
            }
            else if (ch >= " ") {
                line += ch;
                term.write(ch);
            }
        }
    });
}
function tryEchoCommand(term, cmd) {
    const parts = cmd.split(/\s+/);
    const name = parts[0].toLowerCase();
    if (name === "echo") {
        term.write(parts.slice(1).join(" ") + "\r\n");
    }
    else if (name === "pwd") {
        term.write((process.cwd?.() ?? "/") + "\r\n");
    }
    else if (name === "clear" || name === "cls") {
        term.clear();
    }
    else if (name === "help") {
        term.write("Local fallback terminal. Supported: echo, pwd, clear, help\r\n");
    }
    else {
        term.write(`Unknown command: ${name}\r\n`);
    }
}
