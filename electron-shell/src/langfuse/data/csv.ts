/**
 * 极简 CSV 读写
 *
 * 为什么自己写而不是引 papaparse：数据集条目只有三列（input / expected_output /
 * metadata），且这三列的值本身是 JSON 文本 —— 需求就是"把 JSON 塞进一个单元格、
 * 再原样取回来"。一个约 100 行的 RFC 4180 兼容实现足够，且行为完全可控。
 *
 * 支持：
 *   - 引号包裹的字段（含分隔符、换行、双写引号转义）
 *   - CRLF / LF 混用
 *   - BOM 自动剥离（Excel 导出的 CSV 常带 BOM）
 *   - TSV（分隔符可配），便于直接粘贴自 Excel
 */

/** 解析 CSV 文本为二维数组 */
export function parseCsv(text: string, delimiter = ","): string[][] {
  let src = text;
  // Excel 的 UTF-8 BOM 会让第一列表头变成 "\uFEFFname"，不剥掉表头就匹配不上
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };

  while (i < src.length) {
    const ch = src[i];

    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          // 双写引号 = 一个字面引号
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === '"' && field === "") {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === delimiter) {
      pushField();
      i++;
      continue;
    }
    if (ch === "\r") {
      // CRLF 与裸 CR 都当作一个换行
      if (src[i + 1] === "\n") i++;
      pushRow();
      i++;
      continue;
    }
    if (ch === "\n") {
      pushRow();
      i++;
      continue;
    }
    field += ch;
    i++;
  }

  // 收尾：最后一个字段/行没有以换行结束时补上；整份文本为空时不要产出空行
  if (field !== "" || row.length > 0) pushRow();

  // 丢掉完全空白的行（尾部换行、空行）
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

/** 把二维数组序列化为 CSV 文本 */
export function toCsv(rows: Array<Array<string | number | null | undefined>>, delimiter = ","): string {
  const escape = (v: string | number | null | undefined): string => {
    const s = v === null || v === undefined ? "" : String(v);
    // 只有必要时才加引号，让导出的文件在文本编辑器里也易读
    if (s.includes('"') || s.includes(delimiter) || s.includes("\n") || s.includes("\r")) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  };
  return rows.map((r) => r.map(escape).join(delimiter)).join("\r\n");
}

/** 把二维数组按表头转成对象数组（缺列补空串，多列忽略） */
export function rowsToObjects(rows: string[][]): Array<Record<string, string>> {
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    header.forEach((key, idx) => {
      obj[key] = r[idx] ?? "";
    });
    return obj;
  });
}

/**
 * 宽松解析一个可能是 JSON 的单元格。
 * 空字符串 → undefined（表示"这一列没填"），而不是 null 或报错。
 * 非法 JSON 时原样返回字符串，让调用方决定是否拒绝 —— 直接把用户的输入丢掉更糟。
 */
export function parseCell(raw: string): { ok: true; value: unknown } | { ok: false; value: string } {
  const s = (raw ?? "").trim();
  if (s === "") return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch {
    return { ok: false, value: raw };
  }
}
