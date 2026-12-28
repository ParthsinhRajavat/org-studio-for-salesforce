// Record flattening and CSV export. Pure functions.

// Turns nested relationship fields into dotted columns (Account.Name).
// Sub-query results stay as one cell: { subquery: true, totalSize, records }.
export function flattenRecord(record, prefix = '', out = {}) {
  for (const [key, value] of Object.entries(record || {})) {
    if (key === 'attributes') continue;
    const name = prefix + key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (Array.isArray(value.records)) {
        out[name] = { subquery: true, totalSize: value.totalSize ?? value.records.length, records: value.records };
      } else if (value.attributes) {
        flattenRecord(value, `${name}.`, out);
      } else {
        out[name] = value;
      }
    } else {
      out[name] = value;
    }
  }
  return out;
}

export function collectColumns(rows) {
  const columns = [];
  const seen = new Set();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  return columns;
}

export function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if (value.subquery) return `[${value.totalSize} record${value.totalSize === 1 ? '' : 's'}]`;
    return JSON.stringify(value);
  }
  return String(value);
}

// Stops spreadsheets from running a cell as a formula; numbers like -5 stay as they are.
// Also catches leading spaces / line breaks before the sign and full-width signs (＝＋－＠).
export function guardFormula(text) {
  if (/^[\s\u3000]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) {
    return `'${text}`;
  }
  return text;
}

function csvCell(value) {
  const text = guardFormula(value && typeof value === 'object' && value.subquery
    ? JSON.stringify(value.records.map((record) => flattenRecord(record)))
    : cellText(value));
  return /[",\n\r]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows, columns = collectColumns(rows)) {
  const lines = [columns.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => csvCell(row[column])).join(','));
  }
  return lines.join('\r\n');
}

// Tab-separated text: pastes straight into Excel / Google Sheets cells. Same formula guard as CSV.
export function toTsv(rows, columns = collectColumns(rows)) {
  const cell = (value) => {
    const text = value && typeof value === 'object' && value.subquery
      ? JSON.stringify(value.records.map((record) => flattenRecord(record)))
      : cellText(value);
    return guardFormula(text.replace(/[\t\r\n]+/g, ' '));
  };
  return [columns.join('\t'), ...rows.map((row) => columns.map((column) => cell(row[column])).join('\t'))].join('\n');
}

// True when any cell of the row contains the text (case-insensitive).
export function rowMatches(row, needle) {
  if (!needle) return true;
  const lower = needle.toLowerCase();
  return Object.values(row).some((value) => {
    const text = value && typeof value === 'object' && value.subquery
      ? JSON.stringify(value.records)
      : cellText(value);
    return text.toLowerCase().includes(lower);
  });
}

export function stripAttributes(value) {
  if (Array.isArray(value)) return value.map(stripAttributes);
  if (value && typeof value === 'object') {
    const copy = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key !== 'attributes') copy[key] = stripAttributes(inner);
    }
    return copy;
  }
  return value;
}
