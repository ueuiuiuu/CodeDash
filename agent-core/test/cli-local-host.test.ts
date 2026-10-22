/**
 * CLI 本地宿主测试
 *
 * 桌面端这些能力由 Electron 主进程实现，命令行版换成了 Node 原生实现，
 * 契约必须完全一致（字段名、缺省行为），否则工具会拿到 undefined 之后
 * 抛一个和真实原因无关的 TypeError。这里按工具的实际调用点逐条钉住。
 *
 * 运行: npx tsx --test test/cli-local-host.test.ts
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createLocalHost } from "../src/cli/local-host.js";

const host = createLocalHost();

function tempTree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "udash-cli-host-"));
  fs.mkdirSync(path.join(root, "src", "nested"), { recursive: true });
  fs.writeFileSync(path.join(root, "a.ts"), "export const A = 1;\n", "utf-8");
  fs.writeFileSync(path.join(root, "src", "b.ts"), "export const B = 2;\n", "utf-8");
  fs.writeFileSync(path.join(root, "src", "nested", "c.md"), "# hello\nneedle here\n", "utf-8");
  // node_modules 必须被跳过，否则 glob/grep 会被依赖树淹没
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "d.ts"), "needle in deps\n", "utf-8");
  return root;
}

describe("文件读写契约", () => {
  test("file/exists 区分文件与目录", async () => {
    const root = tempTree();
    const file = await host("file/exists", { path: path.join(root, "a.ts") }) as any;
    assert.equal(file.exists, true);
    assert.equal(file.isDirectory, false);

    const dir = await host("file/exists", { path: path.join(root, "src") }) as any;
    assert.equal(dir.exists, true);
    assert.equal(dir.isDirectory, true);
  });

  test("file/exists 对不存在的路径返回 exists:false（不是抛错）", async () => {
    const missing = await host("file/exists", { path: path.join(os.tmpdir(), "nope-xyz") }) as any;
    assert.equal(missing.exists, false);
  });

  test("file/read 读回 UTF-8 原文", async () => {
    const root = tempTree();
    const res = await host("file/read", { path: path.join(root, "a.ts") }) as any;
    assert.equal(res.content, "export const A = 1;\n");
  });

  test("file/write 自动建目录并回报字节数", async () => {
    const root = tempTree();
    const target = path.join(root, "deep", "dir", "new.txt");
    const res = await host("file/write", { path: target, content: "你好" }) as any;
    assert.equal(fs.readFileSync(target, "utf-8"), "你好");
    assert.equal(res.bytes, Buffer.byteLength("你好", "utf-8"));
  });
});

describe("glob 搜索", () => {
  test("不含目录分隔符的模式按文件名匹配任意层级", async () => {
    const root = tempTree();
    const res = await host("glob/search", { pattern: "*.ts", dir: root }) as any;
    const files = res.files as string[];
    assert.ok(files.some((f) => f.endsWith("a.ts")));
    assert.ok(files.some((f) => f.endsWith(`${path.sep}b.ts`) || f.endsWith("/b.ts")));
  });

  test("** 模式匹配子目录", async () => {
    const root = tempTree();
    const res = await host("glob/search", { pattern: "**/*.md", dir: root }) as any;
    assert.ok((res.files as string[]).some((f) => f.endsWith("c.md")));
  });

  test("跳过 node_modules", async () => {
    const root = tempTree();
    const res = await host("glob/search", { pattern: "*.ts", dir: root }) as any;
    assert.ok(!(res.files as string[]).some((f) => f.includes("node_modules")));
  });

  test("花括号模式展开成多个候选", async () => {
    const root = tempTree();
    const res = await host("glob/search", { pattern: "*.{ts,md}", dir: root }) as any;
    const files = res.files as string[];
    assert.ok(files.some((f) => f.endsWith("a.ts")));
    assert.ok(files.some((f) => f.endsWith("c.md")));
  });
});

describe("grep 搜索", () => {
  test("能找到命中的行并带上文件与行号", async () => {
    const root = tempTree();
    const res = await host("grep/search", {
      pattern: "needle",
      searchPath: root,
    }) as any;
    assert.match(String(res.output), /c\.md/);
    assert.match(String(res.output), /needle/);
  });

  test("跳过 node_modules（只应在 c.md 命中一次）", async () => {
    const root = tempTree();
    const res = await host("grep/search", {
      pattern: "needle",
      searchPath: root,
    }) as any;
    assert.ok(!String(res.output).includes("node_modules"));
  });

  test("没有命中时返回 (no matches)", async () => {
    const root = tempTree();
    const res = await host("grep/search", {
      pattern: "这个字符串肯定不存在_zzz",
      searchPath: root,
    }) as any;
    assert.equal(String(res.output).trim(), "(no matches)");
  });
});

describe("bash 执行契约", () => {
  test("成功命令返回 stdout 与 exitCode 0", async () => {
    const root = tempTree();
    const res = await host("bash/exec", { command: "echo hello-cli", cwd: root, timeout: 10000 }) as any;
    assert.equal(res.exitCode, 0);
    assert.match(String(res.stdout), /hello-cli/);
  });

  test("失败命令返回非零 exitCode（工具据此判定失败）", async () => {
    const root = tempTree();
    const res = await host("bash/exec", {
      command: "node -e \"process.exit(3)\"",
      cwd: root,
      timeout: 10000,
    }) as any;
    assert.equal(res.exitCode, 3);
  });
});

describe("未实现的方法", () => {
  test("明确报出方法名，而不是返回 undefined", async () => {
    await assert.rejects(
      () => host("browser/navigate", {}),
      /CLI 宿主未实现的方法: browser\/navigate/,
    );
  });
});
