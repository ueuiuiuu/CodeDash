import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import electron from "vite-plugin-electron";
import renderer from "vite-plugin-electron-renderer";
import path from "node:path";

// `@tailwindcss/vite` 是纯 ESM 包，而本项目的 vite.config.ts 由 esbuild 以 CJS
// 加载，静态 import 会抛 "ESM file cannot be loaded by require"。
// 用 defineConfig 的异步工厂 + 动态 import 绕开这个限制（官方推荐的写法）。
export default defineConfig(async ({ mode }) => {
  const tailwindcss = (await import("@tailwindcss/vite")).default;
  const vendorRoot = path.resolve(__dirname, "src/langfuse/vendor");

  return {
    // 这里刻意不再用 `define` 去替换 process.env：
    // esbuild 的 define 值必须是合法 JSON 或标识符，写 `({})` 会被拒绝，
    // 而写成 `{}` 会让 `process.env.X` 变成 `{}.X`（表达式位置上的块语句）直接语法错误。
    // 改为在渲染入口最前面注入一个 process shim（src/langfuse/process-shim.ts），
    // 它既能覆盖所有键，也能兜住 process.platform 这类非 env 的访问。
    plugins: [
      react(),
      // Tailwind v4。只处理含 `@import "tailwindcss/..."` 的 CSS 入口
      // （即 src/langfuse/index.css），App.css 不含 Tailwind 指令故不受影响。
      tailwindcss(),
      electron([
        {
          entry: "electron/main.ts",
          vite: {
            build: {
              outDir: "dist-electron",
              rollupOptions: {
                external: [
                  "electron",
                  "node:child_process",
                  "node:path",
                  "node:fs",
                  "node-pty",
                  "@nut-tree/nut-js",
                  "screenshot-desktop",
                  "better-sqlite3",
                ],
              },
            },
          },
        },
        {
          entry: "electron/preload.ts",
          onstart(options) {
            options.reload();
          },
          vite: {
            build: {
              outDir: "dist-electron",
              rollupOptions: {
                external: ["electron"],
              },
            },
          },
        },
      ]),
      renderer(),
    ],
    resolve: {
      // 全部用正则形式的 find：字符串形式的 find 是前缀匹配，`@` 会连
      // `@langfuse/shared` 一并吃掉，光靠排序很容易被后来的改动破坏。
      //
      // 这里的关键手段是**用别名保住上游的 import 说明符**：
      //   `@/src/...`        → vendor 下按原目录结构镜像的 web/src
      //   `@langfuse/shared` → 镜像的 shared 包（要保留 src/ 子路径能解析）
      // 于是绝大多数移植过来的文件可以原样复制，不需要逐个改 import 路径。
      alias: [
        { find: /^@\/src\//, replacement: path.join(vendorRoot, "web/src") + "/" },
        // 上游的 `@langfuse/shared` 解析到包的 src/index.ts，而 `@langfuse/shared/src/...`
        // 这种子路径解析到包根。所以裸说明符要单独指到 src/index.ts，
        // 否则 220 个文件全部解析失败。
        {
          find: /^@langfuse\/shared$/,
          replacement: path.join(vendorRoot, "packages/shared/src/index.ts"),
        },
        {
          find: /^@langfuse\/shared\/query$/,
          replacement: path.join(vendorRoot, "packages/shared/src/features/query/index.ts"),
        },
        {
          find: /^@langfuse\/shared\//,
          replacement: path.join(vendorRoot, "packages/shared") + "/",
        },
        // 自动生成的桩依赖的运行时（解构安全的 hook 结果 + 宽松可调用值）
        {
          find: /^@udash\/stub-runtime$/,
          replacement: path.join(vendorRoot, "next-stubs/stub-runtime.ts"),
        },
        // tRPC 客户端桩。用别名而不是相对路径，便于 vendor 内任意位置引用
        {
          find: /^@udash\/trpc-stub$/,
          replacement: path.join(vendorRoot, "next-stubs/trpc-api.ts"),
        },
        // 客户端环境变量：全部返回 undefined，让云端特性一律关闭
        {
          find: /^@\/src\/env\.mjs$/,
          replacement: path.join(vendorRoot, "web/src/env.mjs.ts"),
        },
        // 渲染进程没有（也不能有）Prisma Client，用类型桩顶替，见桩文件顶部说明
        {
          find: /^@prisma\/client$/,
          replacement: path.join(vendorRoot, "prisma-client-stub/index.ts"),
        },
        // ---- Next.js 专有模块与其它服务端依赖的桩 ----
        // 移植过来的组件里有几十处 Next 专有 import。逐个删改上游代码既费工又会让
        // 将来同步上游变成难事，改为一律用桩顶替：组件逻辑保留，宿主能力降级。
        { find: /^next\/link$/, replacement: path.join(vendorRoot, "next-stubs/link.tsx") },
        { find: /^next\/router$/, replacement: path.join(vendorRoot, "next-stubs/router.ts") },
        {
          find: /^next\/navigation$/,
          replacement: path.join(vendorRoot, "next-stubs/navigation.ts"),
        },
        { find: /^next\/image$/, replacement: path.join(vendorRoot, "next-stubs/image.tsx") },
        { find: /^next\/head$/, replacement: path.join(vendorRoot, "next-stubs/head.tsx") },
        {
          find: /^next-auth\/react$/,
          replacement: path.join(vendorRoot, "next-stubs/next-auth-react.ts"),
        },
        {
          find: /^next-query-params$/,
          replacement: path.join(vendorRoot, "next-stubs/next-query-params.tsx"),
        },
        {
          find: /^@sentry\/nextjs$/,
          replacement: path.join(vendorRoot, "next-stubs/sentry-nextjs.tsx"),
        },
        { find: /^posthog-js$/, replacement: path.join(vendorRoot, "next-stubs/posthog-js.ts") },
        { find: /^posthog-node$/, replacement: path.join(vendorRoot, "next-stubs/posthog-js.ts") },
        { find: /^@\/src\/utils\/api$/, replacement: path.join(vendorRoot, "next-stubs/trpc-api.ts") },
        { find: /^@\//, replacement: path.resolve(__dirname, "src") + "/" },
      ],
    },
  };
});
