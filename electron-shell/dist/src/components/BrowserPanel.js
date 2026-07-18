import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useState, useCallback, useRef, useEffect } from "react";
function loadBookmarks() {
    try {
        const raw = localStorage.getItem("udash_browser_bookmarks");
        return raw ? JSON.parse(raw) : [];
    }
    catch {
        return [];
    }
}
function saveBookmarks(bookmarks) {
    localStorage.setItem("udash_browser_bookmarks", JSON.stringify(bookmarks));
}
export default function BrowserPanel({ onTitleChange, onOpenTab, initialUrl, }) {
    const iframeRef = useRef(null);
    const [url, setUrl] = useState("");
    const [inputValue, setInputValue] = useState("");
    const [history, setHistory] = useState([""]);
    const [historyIndex, setHistoryIndex] = useState(0);
    const [bookmarks, setBookmarks] = useState(loadBookmarks);
    const [showBookmarks, setShowBookmarks] = useState(true);
    const [showMenu, setShowMenu] = useState(false);
    const [zoom, setZoom] = useState(0.7);
    const canGoBack = historyIndex > 0;
    const canGoForward = historyIndex < history.length - 1;
    const isBookmarked = bookmarks.some((b) => b.url === url);
    const navigateTo = useCallback((target) => {
        let final = target.trim();
        if (!final)
            return;
        if (!final.startsWith("http://") &&
            !final.startsWith("https://") &&
            !final.startsWith("file://")) {
            final = "https://" + final;
        }
        setUrl(final);
        setInputValue(final);
        const newHistory = history.slice(0, historyIndex + 1);
        newHistory.push(final);
        setHistory(newHistory);
        setHistoryIndex(newHistory.length - 1);
    }, [history, historyIndex]);
    const handleKeyDown = useCallback((e) => {
        if (e.key === "Enter")
            navigateTo(inputValue);
    }, [navigateTo, inputValue]);
    const goBack = useCallback(() => {
        if (!canGoBack)
            return;
        const newIndex = historyIndex - 1;
        setHistoryIndex(newIndex);
        setUrl(history[newIndex]);
        setInputValue(history[newIndex]);
    }, [canGoBack, history, historyIndex]);
    const goForward = useCallback(() => {
        if (!canGoForward)
            return;
        const newIndex = historyIndex + 1;
        setHistoryIndex(newIndex);
        setUrl(history[newIndex]);
        setInputValue(history[newIndex]);
    }, [canGoForward, history, historyIndex]);
    const reload = useCallback(() => {
        if (iframeRef.current) {
            iframeRef.current.src = url;
        }
    }, [url]);
    // Shared bookmark sync — must be defined before toggleBookmark / removeBookmark
    const syncBookmarks = useCallback((next) => {
        setBookmarks(next);
        saveBookmarks(next);
        window.dispatchEvent(new Event("udash-bookmarks-changed"));
    }, []);
    const toggleBookmark = useCallback(() => {
        if (isBookmarked) {
            const next = bookmarks.filter((b) => b.url !== url);
            syncBookmarks(next);
        }
        else {
            const title = url.replace(/^https?:\/\//, "").split("/")[0];
            const next = [...bookmarks, { url, title }];
            syncBookmarks(next);
        }
    }, [isBookmarked, bookmarks, url, syncBookmarks]);
    const navigateToBookmark = useCallback((bookmarkUrl) => {
        navigateTo(bookmarkUrl);
        setShowBookmarks(false);
    }, [navigateTo]);
    const removeBookmark = useCallback((bookmarkUrl) => {
        const next = bookmarks.filter((b) => b.url !== bookmarkUrl);
        syncBookmarks(next);
    }, [bookmarks, syncBookmarks]);
    const clearHistory = useCallback(() => {
        setHistory([url]);
        setHistoryIndex(0);
        setShowMenu(false);
    }, [url]);
    const clearCookies = useCallback(() => {
        // Reload with cache-bust to simulate clearing session
        if (iframeRef.current) {
            const sep = url.includes("?") ? "&" : "?";
            iframeRef.current.src = url + sep + "_nocache=" + Date.now();
        }
        setShowMenu(false);
    }, [url]);
    const clearCache = useCallback(() => {
        if (iframeRef.current) {
            const sep = url.includes("?") ? "&" : "?";
            iframeRef.current.src = url + sep + "_nocache=" + Date.now();
        }
        setShowMenu(false);
    }, [url]);
    const zoomIn = useCallback(() => {
        setZoom((z) => Math.min(z + 0.1, 2));
        setShowMenu(false);
    }, []);
    const zoomOut = useCallback(() => {
        setZoom((z) => Math.max(z - 0.1, 0.3));
        setShowMenu(false);
    }, []);
    const zoomReset = useCallback(() => {
        setZoom(0.7);
        setShowMenu(false);
    }, []);
    // Sync bookmarks across browser tabs via custom event (storage event
    // doesn't fire within the same document)
    useEffect(() => {
        const handler = () => setBookmarks(loadBookmarks());
        window.addEventListener("udash-bookmarks-changed", handler);
        return () => window.removeEventListener("udash-bookmarks-changed", handler);
    }, []);
    // 监听 Electron 主进程拦截到的新窗口请求 → 转为浏览器新标签页
    useEffect(() => {
        const unsub = window.udash.onBrowserOpenTab((url) => {
            onOpenTab?.(url);
        });
        return unsub;
    }, [onOpenTab]);
    // 如果有 initialUrl，在挂载时自动导航到该 URL
    useEffect(() => {
        if (initialUrl)
            navigateTo(initialUrl);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const handleIframeLoad = useCallback(() => {
        // Intercept window.open to redirect popups to new browser tabs
        try {
            const win = iframeRef.current?.contentWindow;
            if (win && onOpenTab) {
                // Override window.open in the iframe to capture popups
                // as new browser tabs instead of spawning separate windows
                win.open = (u, _target, _features) => {
                    const urlStr = typeof u === "string" ? u : u?.toString() || "";
                    if (urlStr)
                        onOpenTab(urlStr);
                    return null; // suppress actual popup
                };
            }
        }
        catch {
            // cross-origin iframe, can't intercept — fall back to
            // electron main process windowOpenHandler if configured
        }
        try {
            const doc = iframeRef.current?.contentDocument;
            if (doc?.title && doc.title.trim()) {
                onTitleChange?.(doc.title);
                return;
            }
        }
        catch {
            // cross-origin, fall through to hostname
        }
        // fallback: use hostname
        if (url) {
            try {
                const host = new URL(url).hostname;
                onTitleChange?.(host || url);
            }
            catch {
                onTitleChange?.(url);
            }
        }
    }, [url, onTitleChange, onOpenTab]);
    // Update title on URL change (fallback before iframe loads)
    useEffect(() => {
        try {
            const host = new URL(url).hostname;
            onTitleChange?.(host);
        }
        catch {
            // ignore
        }
    }, [url]); // eslint-disable-line react-hooks/exhaustive-deps
    return (_jsxs("div", { className: "browser-panel", children: [_jsxs("div", { className: "browser-toolbar", children: [_jsx("button", { className: "browser-nav-btn", onClick: goBack, disabled: !canGoBack, title: "Back", children: _jsx("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: _jsx("polyline", { points: "15 18 9 12 15 6" }) }) }), _jsx("button", { className: "browser-nav-btn", onClick: goForward, disabled: !canGoForward, title: "Forward", children: _jsx("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: _jsx("polyline", { points: "9 18 15 12 9 6" }) }) }), _jsx("button", { className: "browser-nav-btn", onClick: reload, title: "Reload", children: _jsxs("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: [_jsx("polyline", { points: "23 4 23 10 17 10" }), _jsx("path", { d: "M20.49 15a9 9 0 1 1-2.12-9.36L23 10" })] }) }), _jsx("button", { className: `browser-nav-btn${isBookmarked ? " bookmarked" : ""}`, onClick: toggleBookmark, title: isBookmarked ? "Remove Bookmark" : "Add Bookmark", children: _jsx("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: isBookmarked ? "currentColor" : "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: _jsx("polygon", { points: "12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" }) }) }), _jsx("input", { className: "browser-url-input", value: inputValue, onChange: (e) => setInputValue(e.target.value), onKeyDown: handleKeyDown, placeholder: "Search or enter URL..." }), _jsxs("div", { className: "browser-menu-wrap", children: [_jsx("button", { className: "browser-nav-btn", onClick: () => setShowMenu(!showMenu), title: "More", children: _jsxs("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: [_jsx("circle", { cx: "12", cy: "5", r: "1" }), _jsx("circle", { cx: "12", cy: "12", r: "1" }), _jsx("circle", { cx: "12", cy: "19", r: "1" })] }) }), showMenu && (_jsxs("div", { className: "browser-menu", children: [_jsx("button", { className: "browser-menu-item", onClick: clearHistory, children: "Clear Browsing History" }), _jsx("button", { className: "browser-menu-item", onClick: clearCookies, children: "Clear Cookies" }), _jsx("button", { className: "browser-menu-item", onClick: clearCache, children: "Clear Cache" }), _jsx("div", { className: "browser-menu-sep" }), _jsxs("div", { className: "browser-zoom-row", children: [_jsx("button", { className: "browser-nav-btn browser-zoom-btn", onClick: zoomOut, title: "Zoom Out", children: "-" }), _jsxs("span", { className: "browser-zoom-label", children: [Math.round(zoom * 100), "%"] }), _jsx("button", { className: "browser-nav-btn browser-zoom-btn", onClick: zoomIn, title: "Zoom In", children: "+" }), _jsx("button", { className: "browser-menu-item browser-zoom-reset", onClick: zoomReset, children: "Reset" })] }), bookmarks.length > 0 && (_jsxs(_Fragment, { children: [_jsx("div", { className: "browser-menu-sep" }), _jsx("div", { className: "browser-menu-label", children: "Bookmarks" }), bookmarks.map((b) => (_jsx("button", { className: "browser-menu-item", onClick: () => navigateToBookmark(b.url), title: b.url, children: b.title }, b.url)))] }))] }))] })] }), showBookmarks && bookmarks.length > 0 && (_jsx("div", { className: "browser-bookmarks", children: bookmarks.map((b) => (_jsxs("div", { className: "browser-bookmark-item", children: [_jsx("button", { className: "browser-bookmark-link", onClick: () => navigateToBookmark(b.url), title: b.url, children: b.title }), _jsx("button", { className: "browser-bookmark-remove", onClick: () => removeBookmark(b.url), title: "Remove", children: "x" })] }, b.url))) })), _jsx("div", { className: "browser-content", children: _jsx("div", { className: "browser-iframe-wrap", style: { transform: `scale(${zoom})`, transformOrigin: "0 0" }, children: _jsx("iframe", { ref: iframeRef, className: "browser-iframe", src: url, sandbox: "allow-scripts allow-same-origin allow-forms allow-popups", title: "Browser", onLoad: handleIframeLoad, style: {
                            width: `${100 / zoom}%`,
                            height: `${100 / zoom}%`,
                        } }) }) })] }));
}
