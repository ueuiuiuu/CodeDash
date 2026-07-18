import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import React from "react";
export class ErrorBoundary extends React.Component {
    state = { error: null };
    static getDerivedStateFromError(error) {
        return { error };
    }
    componentDidCatch(error, info) {
        console.error("[ErrorBoundary] caught:", error.message, error.stack, info.componentStack);
    }
    render() {
        if (this.state.error) {
            if (this.props.fallback)
                return this.props.fallback;
            return (_jsxs("div", { style: {
                    padding: 16,
                    color: "#f44747",
                    background: "#1e1e1e",
                    height: "100%",
                    overflow: "auto",
                    fontFamily: "monospace",
                    fontSize: 12,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                }, children: [_jsx("div", { style: { fontSize: 14, fontWeight: 600, marginBottom: 8 }, children: "Component Error" }), _jsx("div", { children: this.state.error.message }), _jsx("div", { style: { marginTop: 8, color: "#858585" }, children: this.state.error.stack })] }));
        }
        return this.props.children;
    }
}
