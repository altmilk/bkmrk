import { IMPORT_LIMITS, tooMany } from "./import-model.ts";

const CSV_FIELDS = 256;

/**
 * Splits CSV text into rows as RFC 4180 describes, and as spreadsheet programs
 * write it: rows can end in `\n`, `\r\n`, or `\r`, a quote inside an unquoted
 * field is text, and text after a closing quote joins the field. Skips empty
 * lines, drops fields past `limits.fields`, and throws past `limits.rows`.
 */
export function parseCsv(text: string, limits: { rows: number; fields: number } = { rows: Infinity, fields: Infinity }): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let fieldStarted = false;
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const endField = () => {
    if (row.length < limits.fields) row.push(field);
    field = "";
    fieldStarted = false;
  };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0] !== "") {
      if (rows.length === limits.rows) throw tooMany("items");
      rows.push(row);
    }
    row = [];
  };

  for (let i = start; i < text.length; i++) {
    const char = text[i] as string;
    if (quoted) {
      if (char !== '"') {
        const next = text.indexOf('"', i);
        const end = next === -1 ? text.length : next;
        field += text.slice(i, end);
        i = end - 1;
      } else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
      }
      continue;
    }
    if (char === '"' && !fieldStarted) {
      quoted = true;
      fieldStarted = true;
    } else if (char === ",") {
      endField();
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      field += char;
      fieldStarted = true;
    }
  }
  if (fieldStarted || field !== "" || row.length > 0) endRow();
  return rows;
}

export function readCsvRecords(text: string): { columns: string[]; records: Map<string, string>[] } {
  const [header, ...rows] = parseCsv(text, { rows: IMPORT_LIMITS.items + 1, fields: CSV_FIELDS });
  const columns = (header ?? []).map((name) => name.trim().toLowerCase());
  const records = rows.map((row) => {
    const record = new Map<string, string>();
    columns.forEach((column, i) => {
      const value = row[i];
      if (value !== undefined && !record.has(column)) record.set(column, value);
    });
    return record;
  });
  return { columns, records };
}
