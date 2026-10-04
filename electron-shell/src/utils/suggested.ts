/**
 * 推荐问答解析
 *
 * study 模式的提示词要求模型在回复末尾输出一个 ```suggested 围栏，每行一个后续动作：
 *
 *   ```suggested
 *   写回覆盖解析
 *   再出两道同类题
 *   ```
 *
 * 渲染时要把这段从正文里剥掉，改成可点击的 chips。与 PlanMessageCard 的
 * parsePlanFromText / stripCodeFences 是同一路数：正则解析 + 从正文剔除。
 *
 * 容错要求与 plan 一致 —— 模型可能写成 ```suggested 或 ```Suggested，
 * 也可能忘记闭合围栏（流式渲染中途就是未闭合状态），这两种都要能处理。
 */

/**
 * 匹配完整围栏：```suggested ... ``` 
 * 容错：大小写不敏感；标签也接受 suggestion / suggestions / follow-up(s) /
 * next-step(s) / recommendation(s)（模型偶尔会换个词写这段）；
 * 标签与内容写在同一行（```suggested 再出两道题）同样能识别；
 * 围栏后允许残留空白。
 */
const FENCE = "```";
const SUGGESTED_LABEL =
  "suggest(?:ed|ions?)?|follow[-_ ]?ups?|next[-_ ]?steps?|recommendations?";
const SUGGESTED_BLOCK_RE = new RegExp(
  `${FENCE}[ \\t]*(?:${SUGGESTED_LABEL})[ \\t]*\\r?\\n?([\\s\\S]*?)${FENCE}`,
  "i",
);

/** 匹配未闭合围栏（流式输出到一半）：```suggested ... 到文本结尾 */
const SUGGESTED_OPEN_RE = new RegExp(
  `${FENCE}[ \\t]*(?:${SUGGESTED_LABEL})[ \\t]*\\r?\\n?([\\s\\S]*)$`,
  "i",
);

/**
 * 解析推荐问答列表。
 * 没有 ```suggested 围栏时返回空数组 —— 提示词明确允许模型省略这段。
 */
export function parseSuggested(text: string): string[] {
  if (!text) return [];
  const match = text.match(SUGGESTED_BLOCK_RE) ?? text.match(SUGGESTED_OPEN_RE);
  if (!match) return [];
  return match[1]
    .split("\n")
    .map((line) => line.replace(/^\s*[-*\d.、)]+\s*/, "").trim())
    .filter((line) => line.length > 0)
    .slice(0, 6);
}

/**
 * 从正文中剥掉推荐问答块，返回给 Markdown 渲染的内容。
 * 只剥最后一个 —— 提示词要求该块位于回复结尾，避免误删正文里的同名代码块。
 */
export function stripSuggested(text: string): string {
  if (!text) return text;
  const matches = [...text.matchAll(new RegExp(SUGGESTED_BLOCK_RE.source, "gi"))];
  if (matches.length > 0) {
    const last = matches[matches.length - 1];
    const start = last.index ?? 0;
    return (text.slice(0, start) + text.slice(start + last[0].length)).trimEnd();
  }
  // 未闭合围栏：连同其后的内容一起剥掉（那部分本来就是建议行）
  const open = text.match(SUGGESTED_OPEN_RE);
  if (open && open.index != null) {
    return text.slice(0, open.index).trimEnd();
  }
  return text;
}
