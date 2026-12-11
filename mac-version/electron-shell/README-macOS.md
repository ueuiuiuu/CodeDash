# CodeDash — macOS 打包与分发说明

本文档说明如何把项目打成 macOS 安装包（`.dmg`），以及**为什么它没有 Apple 正式签名**、
下载者第一次打开需要做什么。

---

## 1. 一句话结论

当前产物是 **ad-hoc 签名**（`codesign --sign -`），不是 Apple Developer ID 签名，
也**没有经过公证（notarization）**。

- 这样做的好处：不需要每年 99 美元的 Apple 开发者账号，Apple Silicon 上也能正常启动
  （完全未签名的 App 在 arm64 上根本无法运行）。
- 代价：下载者第一次打开时 Gatekeeper 会拦截，需要手动放行一次。
  具体步骤已经写进随 DMG 分发的 `安装说明.txt`，也可以参考下面第 5 节。

如果你想做成「双击就能打开、零提示」的安装包，见第 6 节。

---

## 2. 产物

`npm run package:mac` 会在 `electron-shell/release/` 生成四个文件：

| 文件 | 适用机型 | 大小 |
| --- | --- | --- |
| `CodeDash-0.1.0-arm64.dmg` | Apple Silicon（M1/M2/M3/M4） | ≈ 171 MB |
| `CodeDash-0.1.0-x64.dmg` | Intel 芯片 Mac（也可在 Apple Silicon 上通过 Rosetta 运行） | ≈ 178 MB |
| `CodeDash-0.1.0-arm64.zip` | 给自动更新 / 免试挂载分发用 | ≈ 166 MB |
| `CodeDash-0.1.0-x64.zip` | 同上 | ≈ 173 MB |

**给下载者的时候要说明用哪个**：M 系列芯片选 `arm64`，Intel Mac 选 `x64`。

---

## 3. 从零构建

```bash
cd electron-shell
npm install --legacy-peer-deps          # 依赖树有向上游 tree-sitter 的 peer 冲突，必须加这个参数
node node_modules/electron/install.js   # 下载 Electron 运行时（npm install 时被 --ignore-scripts 跳过了）

# 同时产出 arm64 和 x64 两个 dmg
npm run package:mac

# 只出其中一个
npm run package:mac:arm64
npm run package:mac:x64

# 构建后自检（会挂载 dmg，逐项校验签名与原生模块架构）
npm run verify:mac
```

### 构建流程做了什么

`package:mac:arm64` / `package:mac:x64` 依次执行：

1. `build:agent-core` — 用 `tsc` 把 `../agent-core/src` 编译成 `dist/`（ESM）。
2. `build:renderer` — `tsc` + `vite build`，产出 `dist/`（界面）和 `dist-electron/`（主进程）。
3. `natives:mac:<arch>` — `scripts/prepare-natives-mac.cjs`，准备该架构的原生模块（见第 4 节）。
4. `stage:agent-core` — `scripts/stage-agent-core.cjs`，把 agent-core 组装成运行时目录
   （只挑生产依赖、去掉非 macOS 平台产物，255MB → 约 156MB）。
5. `electron-builder --mac --<arch>` — 打包，并在 `afterPack` 里做 ad-hoc 签名。

---

## 4. 原生模块是怎么处理的

这是我们踩过的坑，改动前请先看完这一节。

| 模块 | 处理方式 | 原因 |
| --- | --- | --- |
| `better-sqlite3` | 按 Electron ABI 下载预编译产物 | 它不是 N-API 模块，产物必须匹配 Electron 的 ABI（本项目 Electron 32 = ABI 128），用 Node 的产物会直接崩 |
| `tree-sitter` | 本地编译，且强制 `-std=c++20` | 上游没有发布 prebuilds；而且它的 `binding.gyp` 写死 `-std=c++17`，与 Electron 32 的 V8 头文件冲突（会报 `#error "C++20 or later required."`） |
| `node-pty`、`@nut-tree/libnut-darwin`、`onnxruntime-node`、各 tree-sitter 语法包 | 直接用包内自带的 `prebuilds/darwin-*` | 它们都是 N-API，无需重编 |

**架构必须和要打的目标一致。** `prepare-natives-mac.cjs` 会在构建后调用 `lipo -archs`
逐个断言，架构不对直接报错退出，避免产出「在别人机器上一启动就崩」的包。

注意：`node_modules` 里同一时刻只能放一个架构的原生产物。所以
`package:mac` 是**先 arm64 再 x64**，中间会替换产物——不要并行执行两个架构的构建。

`electron-builder` 配置里 `npmRebuild: false` 是刻意保留的：原生模块全部由我们显式
准备，不让 electron-builder 再自作主张重编。

### 网络问题

GitHub 在国内经常超时。相关脚本都做了兜底：

- `prepare-natives-mac.cjs` 下载 better-sqlite3 产物时，先用 npmmirror 镜像，失败再回落 GitHub。
  也可以用环境变量指定镜像：`BETTER_SQLITE3_MIRROR=https://your-mirror/... `。
- 下载 Electron 运行时如果卡住，加镜像环境变量：
  ```bash
  ELECTRON_MIRROR="https://registry.npmmirror.com/-/binary/electron/" npm run package:mac:arm64
  ```

---

## 5. 签名是怎么做的（及为什么这样做）

`mac.identity` 设为 `null`，让 electron-builder **跳过**签名；随后由
`scripts/after-pack-mac.cjs`（`afterPack` 钩子）接管：

1. 递归遍历整个 `.app`；
2. 按路径深度**从内向外**给每个 Mach-O 文件和每个 `.app` / `.framework` 子包签 ad-hoc 签名
   （不用已废弃的 `codesign --deep`，因为它不会覆盖 `app.asar.unpacked` 里的原生模块）；
3. 最后签外层 bundle，并跑一次 `codesign --verify --deep --strict` 自检。

同时 `hardenedRuntime` 关掉了。原因是：在没有正式证书 + 公证的前提下，
Hardened Runtime 只会带来库校验方面的额外麻烦，没有任何实际收益。

> 换正式证书时：把 `package.json` 里 `mac.identity` 改成证书名、`hardenedRuntime` 改成 `true`，
> `afterPack` 脚本会自动跳过（见脚本开头的 `identity` 判断），改由 electron-builder
> 走标准的签名 + 公证流程。

---

## 6. 想做「零提示」的正式签名，需要什么

1. 加入 Apple Developer Program（99 美元/年）。
2. 在 Apple 后台创建 **Developer ID Application** 证书，导入本机钥匙串。
3. 在 `package.json` 里设 `"identity": "Developer ID Application: <你的名字> (<TEAMID>)"`、
   `"hardenedRuntime": true`。
4. 准备公证凭据（任选其一）：
   - App Store Connect API Key：`APPLE_API_KEY` / `APPLE_API_KEY_ID` / `APPLE_API_ISSUER`
   - 或 Apple ID 专用密码：`APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`
5. 加一个 `afterSign` 钩子调用 `@electron/notarize`，或直接用
   `xcrun notarytool submit <dmg> --wait` + `xcrun stapler staple <dmg>`。

做完这一步，下载者双击就能打开，不会再有任何拦截提示。

---

## 7. 已知限制

| 功能 | 状态 | 说明 |
| --- | --- | --- |
| 主界面 / 对话 / 终端 / 代码检索 | ✅ 正常 | 已在 arm64 与 x64（Rosetta）实机验证启动与 agent-core 拉起 |
| 语音转文字（Vosk） | ⚠️ 需额外配置 | 需要自行下载 `vosk-model-cn-0.22` 模型；另外 `ffi-napi` 在 darwin-arm64 上没有预编译产物，arm64 上该功能大概率不可用（会自动降级，不影响其它功能） |
| 电脑操作（模拟键鼠） | ⚠️ 需授权 | 需要「辅助功能」+「屏幕录制」权限。启动日志里会有一条 `Cannot find module '@nut-tree/node-mac-permissions'` 的警告，这是可选依赖缺失，程序已捕获并继续运行，不影响功能 |
| 代码语义索引 | ✅ 正常 | 依赖的 tree-sitter 已随包分发 |
| 本地向量模型 | ✅ 正常 | 依赖的 onnxruntime 只保留了 darwin x64/arm64 产物 |

启动日志里如果看到 `EGL Driver message (Error) eglQueryDeviceAttribEXT: Bad attribute`
或 `Encountered error establishing macOS permission checks`，都属于**无害警告**，可以忽略。

---

## 8. 相关文件

```
electron-shell/
├── build/
│   ├── icon.icns                  # 由 public/icon-codedash.svg 用 Electron 渲染 1024px 后 iconutil 生成
│   ├── icon.png
│   ├── entitlements.mac.plist     # JIT / 可执行内存 / 关闭库校验
│   └── 安装说明.txt                # 随 DMG 一起分发，给下载者看
├── scripts/
│   ├── prepare-natives-mac.cjs    # 按架构准备原生模块 + lipo 架构断言
│   ├── stage-agent-core.cjs       # 组装 agent-core 运行时（只保留生产依赖 + darwin 产物）
│   ├── after-pack-mac.cjs         # afterPack：由内向外 ad-hoc 签名
│   └── verify-mac-build.cjs       # 发布前自检
└── release/                       # 构建产物（已 gitignore）
```
