/**
 * 把 release/ 里的 macOS 安装包发布到 GitHub Releases。
 *
 * 前置条件（二选一）：
 *   1. 安装并登录 gh CLI：brew install gh && gh auth login
 *   2. 设置环境变量 GH_TOKEN=<拥有 repo 权限的 Personal Access Token>
 *
 * 用法：
 *   node scripts/publish-release-mac.cjs              # 发布 v<package.json 里的版本>
 *   node scripts/publish-release-mac.cjs --dry-run    # 只打印将要执行的操作
 *
 * 行为：
 *   - 只发布 .dmg / .zip，不动已有的 Windows 资源（例如 v0.1.0 的 .exe）
 *   - 已存在的同名资源会用 --clobber 覆盖，可重复执行
 *   - release notes 里会带上每个文件的 SHA-256，方便下载者校验
 */

const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const OWNER_REPO = "ueuiuiuu/ueui";
const shellRoot = path.resolve(__dirname, "..");
const releaseDir = path.join(shellRoot, "release");

const DRY_RUN = process.argv.includes("--dry-run");

function log(msg) {
  console.log(`[publish] ${msg}`);
}

function fail(msg) {
  console.error(`[publish] ${msg}`);
  process.exit(1);
}

function hasGh() {
  try {
    execFileSync("gh", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function run(cmd, args, opts = {}) {
  if (DRY_RUN) {
    log(`(dry-run) ${cmd} ${args.join(" ")}`);
    return "";
  }
  return execFileSync(cmd, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"], ...opts });
}

function sha256(file) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

function main() {
  const version = JSON.parse(fs.readFileSync(path.join(shellRoot, "package.json"), "utf-8")).version;
  const tag = `v${version}`;

  if (!hasGh()) {
    fail(
      "找不到 gh CLI。请先执行 `brew install gh && gh auth login`，" +
        "或者设置 GH_TOKEN 环境变量后改用 GitHub REST API 上传。",
    );
  }

  // 收集产物
  const wanted = [`CodeDash-${version}-arm64.dmg`, `CodeDash-${version}-x64.dmg`];
  const assets = [];
  for (const name of wanted) {
    const file = path.join(releaseDir, name);
    if (!fs.existsSync(file)) fail(`缺少产物 ${file}，请先运行 npm run package:mac`);
    assets.push({ name, file, size: fs.statSync(file).size, sha: sha256(file) });
  }

  log(`目标仓库：${OWNER_REPO}    标签：${tag}`);
  for (const a of assets) {
    log(`  ${a.name}  ${(a.size / 1024 / 1024).toFixed(0)} MB  sha256=${a.sha}`);
  }

  const shaBlock = assets.map((a) => `${a.sha}  ${a.name}`).join("\n");

  const notes = `# CodeDash ${tag} — 新增 macOS 版本

- 应用官网：[点击前往](https://ueuiuiuu.github.io/ueui/codedash/)
- 使用文档：[点击前往](https://ueuiuiuu.github.io/ueui/codedash/docs.html)

---

## 下载哪个？

| 你的机型 | 下载文件 |
| --- | --- |
| Apple Silicon（M1 / M2 / M3 / M4） | \`CodeDash-${version}-arm64.dmg\` |
| Intel 芯片 Mac | \`CodeDash-${version}-x64.dmg\` |

不确定的话：点左上角苹果菜单 →「关于本机」，看「芯片」一栏。
写着 Apple M 系列就选 arm64，写着 Intel 就选 x64。

---

## ⚠️ 首次打开需要手动放行一次

本版本**没有**使用 Apple 开发者证书签名与公证（该证书需要 Apple 开发者账号，99 美元/年）。
所以 macOS 第一次打开时会拦截，这是预期行为，不是文件损坏。

放行方法（任选其一）：

1. **图形界面**：打开「系统设置 → 隐私与安全性」，向下滚动到「安全性」一栏，
   会看到「已阻止使用 CodeDash」，点右侧的「仍要打开」，输入开机密码确认。
   之后即可正常双击打开，只需做一次。
2. **终端命令**：
   \`\`\`bash
   xattr -dr com.apple.quarantine /Applications/CodeDash.app
   \`\`\`

> macOS 15 (Sequoia) 之后 Apple 已移除「右键 → 打开」这一绕过方式，只能用上面两种方法。
> 安装包内附带的 \`安装说明.txt\` 也写了同样的步骤。

---

## 本次更新

### 主要更新

1. **macOS 版本发布** — 正式支持 Apple Silicon 与 Intel 芯片，提供 \`.dmg\` 安装包，与 Windows 版功能完全一致
2. **不再依赖系统 Node.js** — Agent 引擎改用应用内置运行时启动，用户机器上无需预装 Node.js
3. **Agent 引擎随包分发** — agent-core 及其全部原生依赖（代码解析、向量检索、嵌入式数据库、终端）一起打包，装完即用
4. **安装包体积优化** — 剔除与当前平台无关的预编译产物，体积减少约 40%

### 说明

- Windows 版本次未改动，仍为 v0.1.0，可从该版本继续下载
- macOS 版语音转文字依赖的 \`ffi-napi\` 在 Apple Silicon 上暂无预编译产物，该功能会自动不可用，不影响其余功能
- 启动日志中若出现 \`Cannot find module '@nut-tree/node-mac-permissions'\` 或 \`EGL Driver message\` 警告，均为无害提示

---

## 文件校验（SHA-256）

\`\`\`
${shaBlock}
\`\`\`

---

## English

CodeDash is an **AI-native desktop IDE** with a self-developed Agent engine, deep code understanding,
browser automation, and computer control.

**Which file to download?**

| Your Mac | File |
| --- | --- |
| Apple Silicon (M1/M2/M3/M4) | \`CodeDash-${version}-arm64.dmg\` |
| Intel Mac | \`CodeDash-${version}-x64.dmg\` |

**First launch will be blocked by Gatekeeper.** The app is not signed with an Apple Developer ID
certificate, so macOS will refuse to open it the first time. To allow it:

1. Open **System Settings → Privacy & Security**, scroll to **Security**, click **Open Anyway**
   next to the CodeDash message, then confirm with your password. This is a one-time step.
2. Or run in Terminal:
   \`\`\`bash
   xattr -dr com.apple.quarantine /Applications/CodeDash.app
   \`\`\`

**What's new**

1. **macOS release** — native support for Apple Silicon and Intel Macs, feature-complete with the Windows build
2. **No system Node.js required** — the Agent engine now runs on the app's bundled runtime
3. **Agent engine ships with the app** — agent-core and all its native dependencies are bundled
4. **Smaller installer** — platform-irrelevant prebuilt binaries removed (~40% smaller)
`;

  const notesFile = path.join(releaseDir, `RELEASE-NOTES-${tag}.md`);
  if (!DRY_RUN) fs.writeFileSync(notesFile, notes, "utf-8");
  log(`release notes 已写入 ${path.basename(notesFile)}`);

  // 判断 release 是否已存在
  let exists = false;
  try {
    execFileSync("gh", ["release", "view", tag, "--repo", OWNER_REPO], { stdio: "ignore" });
    exists = true;
  } catch {
    exists = false;
  }

  if (exists) {
    log(`release ${tag} 已存在，改为上传/覆盖资源`);
    run("gh", ["release", "upload", tag, ...assets.map((a) => a.file), "--clobber", "--repo", OWNER_REPO]);
  } else {
    log(`创建 release ${tag}`);
    run("gh", [
      "release",
      "create",
      tag,
      ...assets.map((a) => a.file),
      "--repo",
      OWNER_REPO,
      "--title",
      `CodeDash ${tag} — 新增 macOS 版本`,
      "--notes-file",
      notesFile,
      "--target",
      "main",
    ]);
  }

  log(DRY_RUN ? "dry-run 结束，未做任何改动" : `完成！查看：https://github.com/${OWNER_REPO}/releases/tag/${tag}`);
}

main();
