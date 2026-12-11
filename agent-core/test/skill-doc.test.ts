/**
 * Skill 主文档定位与 frontmatter 解析测试
 *
 * 这一层全是"看不见的细节"：文件名大小写、CRLF、YAML 块标量、desc/description
 * 两种字段名。任何一处出错，表现都是"技能扫到了但描述是空/是乱码"，很难从现象
 * 反推原因，所以逐条钉住。
 *
 * 运行: npx tsx --test test/skill-doc.test.ts
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { findSkillDoc, parseSkillFrontmatter } from "../src/skills/skill-doc.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "udash-skill-doc-"));
}

describe("findSkillDoc 兼容各种大小写", () => {
  test("标准全大写 SKILL.md 能定位", () => {
    const dir = tempDir();
    const file = path.join(dir, "SKILL.md");
    fs.writeFileSync(file, "---\nname: a\n---\n", "utf-8");
    assert.equal(findSkillDoc(dir), file);
  });

  test("UDash 约定 Skill.md 能定位", () => {
    const dir = tempDir();
    const file = path.join(dir, "Skill.md");
    fs.writeFileSync(file, "---\nname: a\n---\n", "utf-8");
    assert.equal(findSkillDoc(dir), file);
  });

  test("全小写 skill.md 也能定位", () => {
    const dir = tempDir();
    const file = path.join(dir, "skill.md");
    fs.writeFileSync(file, "---\nname: a\n---\n", "utf-8");
    assert.equal(findSkillDoc(dir), file);
  });

  test("没有主文档时返回 null", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "README.md"), "x", "utf-8");
    assert.equal(findSkillDoc(dir), null);
  });

  test("目录不存在时返回 null 而不是抛错", () => {
    assert.equal(findSkillDoc(path.join(tempDir(), "nope")), null);
  });
});

describe("parseSkillFrontmatter", () => {
  test("单行 name / desc / when", () => {
    const fm = parseSkillFrontmatter(
      ["---", "name: code-review", "desc: 评审代码改动", "when: 用户要求评审时", "---", "", "# 正文"].join("\n"),
    );
    assert.deepEqual(fm, { name: "code-review", desc: "评审代码改动", when: "用户要求评审时" });
  });

  test("标准技能用的 description 字段名也能识别", () => {
    const fm = parseSkillFrontmatter(["---", "name: x", "description: 描述", "---"].join("\n"));
    assert.equal(fm?.desc, "描述");
  });

  test("块标量 >- 会折叠成一行（标准技能库最常见的写法）", () => {
    const fm = parseSkillFrontmatter(
      [
        "---",
        "name: create-skill",
        "description: >-",
        "  Guides users through creating effective Agent Skills.",
        "  Use when you want to create, write, or author a new skill.",
        "---",
        "# 标题",
      ].join("\n"),
    );
    assert.equal(fm?.name, "create-skill");
    assert.equal(
      fm?.desc,
      "Guides users through creating effective Agent Skills. Use when you want to create, write, or author a new skill.",
    );
  });

  test("块标量不会被解析成字面量 >-", () => {
    const fm = parseSkillFrontmatter(["---", "description: >-", "  真正的描述", "---"].join("\n"));
    assert.ok(fm?.desc && !fm.desc.includes(">-"), `实际得到: ${fm?.desc}`);
  });

  test("| 块标量同样折叠成一行", () => {
    const fm = parseSkillFrontmatter(["---", "desc: |", "  第一段", "  第二段", "---"].join("\n"));
    assert.equal(fm?.desc, "第一段 第二段");
  });

  test("CRLF 换行也能解析", () => {
    const fm = parseSkillFrontmatter(
      ["---", "name: win", "description: >-", "  两行", "  合并", "---"].join("\r\n"),
    );
    assert.equal(fm?.name, "win");
    assert.equal(fm?.desc, "两行 合并");
  });

  test("引号包裹的值会去掉引号", () => {
    const fm = parseSkillFrontmatter(['---', 'name: "quoted"', "---"].join("\n"));
    assert.equal(fm?.name, "quoted");
  });

  test("没有 frontmatter 时返回 null", () => {
    assert.equal(parseSkillFrontmatter("# 只有正文\n没有 frontmatter"), null);
  });

  test("frontmatter 为空时返回空对象而不是 null", () => {
    const fm = parseSkillFrontmatter(["---", "", "---"].join("\n"));
    assert.deepEqual(fm, {});
  });

  test("只给 name 时不虚构 desc/when", () => {
    const fm = parseSkillFrontmatter(["---", "name: only-name", "---"].join("\n"));
    assert.equal(fm?.name, "only-name");
    assert.equal(fm?.desc, undefined);
    assert.equal(fm?.when, undefined);
  });
});
