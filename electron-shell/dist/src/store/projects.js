/**
 * 项目持久化
 *
 * 使用 localStorage 存储：
 *   udash_recent_projects — 最近打开的项目列表 (RecentProject[])
 *   udash_last_project     — 上一次关闭时的项目路径 (string)
 */
const RECENT_KEY = "udash_recent_projects";
const LAST_KEY = "udash_last_project";
const MAX_RECENT = 10;
function normalize(p) {
    return {
        path: p.path,
        name: p.name || p.path.split(/[/\\]/).pop() || p.path,
        type: p.type || "standard",
        metadata: p.metadata,
    };
}
// ---- 最近项目 ----
export function getRecentProjects() {
    try {
        const raw = localStorage.getItem(RECENT_KEY);
        if (!raw)
            return [];
        const parsed = JSON.parse(raw);
        // 兼容旧格式: string[]
        if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "string") {
            return parsed.map((p) => ({
                path: p,
                name: p.split(/[/\\]/).pop() ?? p,
                type: "standard",
            }));
        }
        // 新格式: StoredRecentProject[]
        return parsed.map(normalize);
    }
    catch {
        return [];
    }
}
export function addRecentProject(folderPath, type = "standard", metadata) {
    const list = getRecentProjects();
    // 去重
    const idx = list.findIndex((p) => p.path === folderPath);
    if (idx >= 0)
        list.splice(idx, 1);
    // 更新/插入
    const name = folderPath.split(/[/\\]/).pop() ?? folderPath;
    list.unshift({ path: folderPath, name, type, metadata });
    if (list.length > MAX_RECENT)
        list.length = MAX_RECENT;
    const stored = list.map((p) => ({
        path: p.path,
        name: p.name,
        type: p.type,
        metadata: p.metadata,
    }));
    localStorage.setItem(RECENT_KEY, JSON.stringify(stored));
}
export function updateRecentProjectType(folderPath, type, metadata) {
    const list = getRecentProjects();
    const found = list.find((p) => p.path === folderPath);
    if (found) {
        found.type = type;
        if (metadata !== undefined)
            found.metadata = metadata;
        const stored = list.map((p) => ({
            path: p.path,
            name: p.name,
            type: p.type,
            metadata: p.metadata,
        }));
        localStorage.setItem(RECENT_KEY, JSON.stringify(stored));
    }
}
export function removeRecentProject(folderPath) {
    const list = getRecentProjects().filter((p) => p.path !== folderPath);
    const stored = list.map((p) => ({
        path: p.path,
        name: p.name,
        type: p.type,
        metadata: p.metadata,
    }));
    localStorage.setItem(RECENT_KEY, JSON.stringify(stored));
}
export function getRecentProjectByPath(folderPath) {
    return getRecentProjects().find((p) => p.path === folderPath);
}
// ---- 上次项目 ----
export function getLastProject() {
    try {
        return localStorage.getItem(LAST_KEY);
    }
    catch {
        return null;
    }
}
export function setLastProject(folderPath) {
    localStorage.setItem(LAST_KEY, folderPath);
}
export function clearLastProject() {
    localStorage.removeItem(LAST_KEY);
}
