// JSON formatting, minifying, validation with line/column. Pure functions.

export function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort((a, b) => a.localeCompare(b)).reduce((sorted, key) => {
      sorted[key] = sortKeysDeep(value[key]);
      return sorted;
    }, {});
  }
  return value;
}

export function positionToLineColumn(text, position) {
  const before = String(text).slice(0, position);
  const lines = before.split('\n');
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

// Returns { ok: true, value } or { ok: false, message, line, column }.
export function parseJson(text) {
  const source = String(text ?? '');
  if (!source.trim()) {
    return { ok: false, message: 'Input is empty.', line: 1, column: 1 };
  }
  try {
    return { ok: true, value: JSON.parse(source) };
  } catch (error) {
    const lineColumn = error.message.match(/line (\d+) column (\d+)/);
    if (lineColumn) {
      return { ok: false, message: error.message, line: Number(lineColumn[1]), column: Number(lineColumn[2]) };
    }
    const position = error.message.match(/position (\d+)/);
    const where = position ? positionToLineColumn(source, Number(position[1])) : { line: null, column: null };
    return { ok: false, message: error.message, ...where };
  }
}

export function formatJson(text, { indent = 2, sortKeys = false } = {}) {
  const parsed = parseJson(text);
  if (!parsed.ok) return parsed;
  const value = sortKeys ? sortKeysDeep(parsed.value) : parsed.value;
  return { ok: true, text: JSON.stringify(value, null, indent === 'tab' ? '\t' : Number(indent)) };
}

export function minifyJson(text) {
  const parsed = parseJson(text);
  if (!parsed.ok) return parsed;
  return { ok: true, text: JSON.stringify(parsed.value) };
}

export function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
