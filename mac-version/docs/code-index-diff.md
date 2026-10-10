# CodeDash 代码索引差异更新机制

> 分析日期：2026-06-12 | 版本：v0.1.0

---

## 一、概述

CodeDash 的代码索引采用 **定时轮询 + SHA-256 Merkle 树对比** 方案来检测文件变更，而非依赖文件系统事件（`fs.watch` / chokidar）。

选择轮询方案的原因：
- 避免跨平台文件系统事件的兼容性问题（Windows/macOS/Linux 行为差异）
- 轮询间隔（5 分钟）在代码索引场景下足够及时
- 哈希对比天然可靠，不会遗漏 rename、批量保存等复杂场景

---

## 二、核心组件

| 文件 | 职责 |
|---|---|
| `agent-core/src/code-search/scanner.ts` | 文件扫描、SHA-256 计算、Merkle 树构建、diff 对比 |
| `agent-core/src/code-search/indexer.ts` | 编排全量构建 `buildIndex()` 和增量更新 `incrementalUpdate()` |
| `agent-core/src/code-search/types.ts` | 类型定义，含 `FileHash`（SHA-256）、`IndexMeta`（含 `fileHashes`） |
| `agent-core/src/code-search/model-lock.ts` | `meta.json` 的读写，管理多模型共存的哈希映射 |
| `agent-core/src/orchestrator/main-agent.ts` | 索引生命周期管理：初始化、5 分钟定时器、手动触发 |

---

## 三、文件哈希与 Merkle 树

### 3.1 单文件哈希

对每个文件内容计算 SHA-256：

```typescript
function sha256(content: string | Buffer): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}
```

### 3.2 Merkle 树构建

`buildMerkleTree()` 遍历所有文件，生成两层结构：

- **叶子层**：每个文件的 SHA-256
- **目录聚合层**：自底向上对每个目录计算聚合哈希（子文件哈希拼接后再 SHA-256）

最终产出：
- `fileHashes: Record<string, string>` — 文件路径 → SHA-256 映射
- `rootHash: string` — 根目录聚合哈希

### 3.3 持久化

`fileHashes` 被写入 `meta.json`，格式如下：

```json
{
  "workspaceRoot": "/path/to/project",
  "dim": 384,
  "model": "bge-small-zh",
  "fileHashes": {
    "src/index.ts": "abc123...",
    "src/utils.ts": "def456...",
    "...": "..."
  }
}
```

---

## 四、diffMerkle — 核心差异检测算法

```260:289:agent-core/src/code-search/scanner.ts
export function diffMerkle(oldHashes, newFiles, root) {
  const changed: string[] = [];
  const newSet = new Set(newFiles);
  // 新增或修改
  for (const relPath of newFiles) {
    const oldHash = oldHashes[relPath];
    if (!oldHash) {
      changed.push(relPath); // 新增
    } else {
      const newHash = sha256(fs.readFileSync(path.join(root, relPath)));
      if (newHash !== oldHash) changed.push(relPath);
    }
  }
  // 删除
  const deleted = Object.keys(oldHashes).filter(p => !newSet.has(p));
  return { changed, deleted };
}
```

### 三类变更识别

| 变更类型 | 判断逻辑 | 标记 |
|---|---|---|
| **新增文件** | 当前文件列表中出现了 `oldHashes` 不存在的路径 | `changed[]` |
| **修改文件** | 路径存在于 `oldHashes`，但重新读取后的 SHA-256 与旧值不同 | `changed[]` |
| **删除文件** | `oldHashes` 中有该路径，但当前文件列表中已消失 | `deleted[]` |

### 算法复杂度

- 时间：\(O(n)\)，\(n\) 为当前文件数量
- 空间：\(O(n)\)，HashSet + 输出数组
- 不依赖 Merkle 树的根哈希来加速（`rootHash` 仅用于目录级别的完整性校验，不参与 diff）

---

## 五、增量更新流程

```
incrementalUpdate() 被触发
        │
        ▼
loadMeta(root)
  读取 meta.json 中的 fileHashes（上次索引时保存的快照）
        │
        ▼
scanFiles(root)
  递归遍历工作区，按扩展名 + .gitignore 过滤，得到当前文件列表
        │
        ▼
diffMerkle(oldHashes, currentFiles, root)
  输出 { changed: [...], deleted: [...] }
        │
        ├── deleted 路径
        │   ├── store.deleteByFile(file)
        │   └── 从 meta.fileHashes 中移除
        │
        └── changed 路径
            ├── chunkFile(file)          → tree-sitter 语义分块
            ├── getEmbedding(chunk)      → 向量化（本地 384 维 / 远程 1536 维）
            ├── store.set(chunk, vector) → 写入 VectorStore
            └── 更新 meta.fileHashes
        │
        ▼
persist() + saveMeta()
  写回 vectors.json + meta.json
```

关键设计：**只对变更文件重新分块和向量化**，未变更的文件原封不动保留。

---

## 六、触发时机

```typescript
// main-agent.ts — 5 分钟定时器
this.#codeIndexTimer = setInterval(() => {
  if (this.#codeIndexer && config.codeSearch.enabled) {
    this.#codeIndexer.incrementalUpdate().catch(...)
  }
}, 5 * 60 * 1000);
```

| 触发源 | 机制 | 触发函数 |
|---|---|---|
| 定时轮询 | 每 5 分钟 | `incrementalUpdate()` |
| 项目切换 | 前端发 `workspace/change` RPC | `initCodeIndexer()` → 重新全量构建 |
| 手动触发 | 前端发 `code-index/update` RPC | `incrementalUpdate()` |
| 手动重建 | 前端发 `code-index/rebuild` RPC | `buildIndex()` |

---

## 七、补充：设计权衡与可选改进

### 7.1 为什么不用 fs.watch

`fs.watch` / chokidar 在以下场景有缺陷：
- **VCS 操作**（git checkout / merge / rebase）会瞬间替换大量文件，事件风暴难以处理
- **短暂文件**（编辑器 swap/temp 文件）需要额外去噪逻辑
- Windows 上 `fs.watch` 行为不稳定，某些编辑器的原子写入（rename → write）只产生一个事件

轮询方案虽然延迟 5 分钟，但省去了大量边界 case 处理，**可靠性优先于实时性**。

### 7.2 当前局限

- **5 分钟延迟**：代码刚保存后，新代码暂不可搜索
- **全量扫描 I/O**：每次 `incrementalUpdate()` 都要 `scanFiles()` 遍历整个目录树，大型仓库（10 万+ 文件）可能有性能压力
- **未利用 Merkle 根哈希加速**：`rootHash` 可用来快速判断「项目是否完全没变」，跳过扫描
- **无文件大小/修改时间预检**：在计算 SHA-256 前未用 `mtime` / `size` 做廉价过滤

### 7.3 可选改进方向

1. **混合策略**：用 `fs.watch` 做「脏标记」，轮询时检查脏标记再执行 diff，兼顾实时性与可靠性
2. **mtime 快速预检**：在 `diffMerkle` 中先对比 `mtimeMs`，未变文件跳过 SHA-256 计算（`meta.json` 内记录 `mtime`）
3. **根哈希快速路径**：如果当前扫描文件的 Merkle `rootHash` 与上次一致，直接跳过所有 diff
4. **Git 集成**：直接用 `git diff --name-only HEAD` 替代文件系统扫描，天然获取变更文件列表，且与 VCS 操作一致