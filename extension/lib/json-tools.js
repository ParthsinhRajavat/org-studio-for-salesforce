// JSON formatting, minifying, validation with line/column. Pure functions.

// JavaScript numbers keep about 15-17 digits: 12345678901234567890 would silently become
// 12345678901234567000. Such numbers are kept exactly: as their own text in the formatter
// (JSON.rawJSON) and as a string in API answers. Only text with a long digit run takes this slower path.
const LONG_DIGITS = /[\d.]{17,}|\d[eE][+-]?\d{3}/;

export function isLossyNumber(source) {
  const digits = String(source).replace(/^-/, '').replace(/[eE].*$/, '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '');
  return digits.length > 15 || !Number.isFinite(Number(source)); // 1e400 would become Infinity, shown as null
}

const canKeepRaw = typeof JSON.rawJSON === 'function';
const keepRaw = (key, value, context) => (typeof value === 'number' && context?.source && isLossyNumber(context.source) ? JSON.rawJSON(context.source) : value);
const keepAsText = (key, value, context) => (typeof value === 'number' && context?.source && isLossyNumber(context.source) ? context.source : value);

export function sortKeysDeep(value) {
  if (JSON.isRawJSON?.(value)) return value;
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    // fromEntries defines own properties, so a "__proto__" key is kept as data (plain assignment would drop it).
    return Object.fromEntries(Object.keys(value).sort((a, b) => a.localeCompare(b)).map((key) => [key, sortKeysDeep(value[key])]));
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
    return { ok: true, value: canKeepRaw && LONG_DIGITS.test(source) ? JSON.parse(source, keepRaw) : JSON.parse(source) };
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

// Very deep nesting (thousands of levels) runs out of call stack: a clear message instead of a crash.
function tooDeep(error) {
  if (error instanceof RangeError) return { ok: false, message: 'The JSON is nested too deeply to process here.', line: null, column: null };
  throw error;
}

export function formatJson(text, { indent = 2, sortKeys = false } = {}) {
  const parsed = parseJson(text);
  if (!parsed.ok) return parsed;
  try {
    const value = sortKeys ? sortKeysDeep(parsed.value) : parsed.value;
    return { ok: true, text: JSON.stringify(value, null, indent === 'tab' ? '\t' : Number(indent)) };
  } catch (error) {
    return tooDeep(error);
  }
}

export function minifyJson(text) {
  const parsed = parseJson(text);
  if (!parsed.ok) return parsed;
  try {
    return { ok: true, text: JSON.stringify(parsed.value) };
  } catch (error) {
    return tooDeep(error);
  }
}

// For API answers: a number that would lose digits comes back as its exact text (a string).
export function tryParseJson(text) {
  try {
    return LONG_DIGITS.test(text) ? JSON.parse(text, keepAsText) : JSON.parse(text);
  } catch {
    return undefined;
  }
}
