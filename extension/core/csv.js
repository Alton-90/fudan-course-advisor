/**
 * 标准 RFC 4180 CSV 解析与序列化工具（支持引号内换行与转义，导出带 UTF-8 BOM）。
 */

/**
 * 将 CSV 文本解析为二维字符串数组。
 */
export function parseCsvMatrix(text) {
  const clean = (text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * 将带表头的 CSV 文本解析为对象数组（等价于 Python csv.DictReader）。
 */
export function parseCsvObjects(text) {
  const matrix = parseCsvMatrix(text);
  if (matrix.length === 0) return [];
  const headers = matrix[0].map((h) => h.trim());
  const out = [];
  for (let i = 1; i < matrix.length; i++) {
    const line = matrix[i];
    if (line.length === 1 && line[0] === "") continue;
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = line[j] ?? "";
    }
    out.push(obj);
  }
  return out;
}

function escapeCsvCell(val) {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

/**
 * 将对象数组序列化为带 UTF-8 BOM 的 CSV 字符串（Excel 双击不乱码）。
 */
export function toCsvString(rows, fieldnames = null) {
  if (!rows || rows.length === 0) return "\uFEFF";
  const cols = fieldnames || Object.keys(rows[0]);
  const lines = [cols.map(escapeCsvCell).join(",")];
  for (const r of rows) {
    lines.push(cols.map((k) => escapeCsvCell(r[k])).join(","));
  }
  return "\uFEFF" + lines.join("\r\n");
}
