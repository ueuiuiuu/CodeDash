/**
 * Skill 主文档的定位与 frontmatter 解析
 *
 * 从 index.ts 里抽出来是为了可测试：这段逻辑全是字符串与文件名的细节
 * （大小写、CRLF、YAML 块标量），靠读代码很难确认，必须有用例兜住。
 *
 * 不引入 YAML 依赖：技能 frontmatter 只会用到 name / description / when
 * 三个字段，为它拉一个解析器不划算；但**必须**支持块标量，因为标准技能库的
 * description 几乎都写成 `description: >-` 加多行。
 */

import * as fs from "node:fs";
import * as path from "node:path";

/**
 * 在技能目录里找主文档，兼容 `Skill.md` / `SKILL.md` / `skill.md`。
 *
 * 标准 Agent Skills 用全大写 `SKILL.md`，UDash 早期约定是 `Skill.md`。
 * Windows / macOS 默认大小写不敏感，两种都能直接读到；但 Linux 上必须精确匹配，
 * 所以这里读目录按小写比较，并把真实文件名带回去，注入给模型的路径才准确。
 */
export function findSkillDoc(dir: string): string | null {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const hit = entries.find((e) => e.isFile() && e.name.toLowerCase() === "skill.md");
    return hit ? path.join(dir, hit.name) : null;
  } catch {
    return null;
  }
}

export type SkillFrontmatter = {
  name?: string;
  desc?: string;
  when?: string;
};

/**
 * 解析 Skill.md 的 YAML frontmatter (---...---)。
 *
 * 支持的子集：
 *   key: 单行值
 *   key: >- / > / | / |-   后跟缩进续行
 *
 * 折叠后统一用空格连接 —— 技能描述都是散文，`|` 的换行语义在这里没有价值，
 * 统一成一行还能避免注入提示词时把多行描述撑成好几屏。
 */
export function parseSkillFrontmatter(content: string): SkillFrontmatter | null {
  const match = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;

  const fields: Record<string, string> = {};
  let blockKey: string | null = null;
  let blockLines: string[] = [];

  const flushBlock = () => {
    if (blockKey) {
      const joined = blockLines.join(" ").replace(/\s+/g, " ").trim();
      if (joined) fields[blockKey] = joined;
    }
    blockKey = null;
    blockLines = [];
  };

  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w\s-]*?):\s*(.*)$/);
    if (kv) {
      flushBlock();
      const key = kv[1].trim().toLowerCase();
      const value = kv[2].trim();
      // 空值或块标量标记（>- / | / >+ …）：后面的缩进续行都属于它
      if (value === "" || /^[>|][-+]?$/.test(value)) {
        blockKey = key;
      } else {
        fields[key] = value.replace(/^["']|["']$/g, "");
      }
      continue;
    }
    // 缩进续行属于上一个块标量；其它行忽略
    if (blockKey && /^\s+\S/.test(line)) {
      blockLines.push(line.trim());
    }
  }
  flushBlock();

  const result: SkillFrontmatter = {};
  if (fields.name) result.name = fields.name;
  // 标准字段叫 description，UDash 早期写法是 desc，两个都收
  const desc = fields.desc || fields.description;
  if (desc) result.desc = desc;
  if (fields.when) result.when = fields.when;
  return result;
}
