// SOQL tokenizer, formatter, minifier and helpers. Pure functions (unit tested in Node).

export const SOQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'LIKE', 'INCLUDES', 'EXCLUDES', 'GROUP', 'BY',
  'ORDER', 'ASC', 'DESC', 'NULLS', 'FIRST', 'LAST', 'LIMIT', 'OFFSET', 'HAVING', 'WITH', 'TYPEOF',
  'WHEN', 'THEN', 'ELSE', 'END', 'USING', 'SCOPE', 'FOR', 'VIEW', 'REFERENCE', 'UPDATE', 'TRACKING',
  'VIEWSTAT', 'ROLLUP', 'CUBE', 'SECURITY_ENFORCED', 'USER_MODE', 'SYSTEM_MODE', 'DATA', 'CATEGORY',
  'AT', 'ABOVE', 'BELOW', 'ABOVE_OR_BELOW', 'TRUE', 'FALSE', 'NULL'
]);

export const SOQL_FUNCTIONS = new Set([
  'COUNT', 'COUNT_DISTINCT', 'SUM', 'AVG', 'MIN', 'MAX', 'FIELDS', 'TOLABEL', 'FORMAT',
  'CONVERTCURRENCY', 'CONVERTTIMEZONE', 'DISTANCE', 'GEOLOCATION', 'GROUPING', 'CALENDAR_MONTH',
  'CALENDAR_QUARTER', 'CALENDAR_YEAR', 'DAY_IN_MONTH', 'DAY_IN_WEEK', 'DAY_IN_YEAR', 'DAY_ONLY',
  'FISCAL_MONTH', 'FISCAL_QUARTER', 'FISCAL_YEAR', 'HOUR_IN_DAY', 'WEEK_IN_MONTH', 'WEEK_IN_YEAR'
]);

export const DATE_LITERAL = /^(TODAY|YESTERDAY|TOMORROW|(LAST|THIS|NEXT)_(WEEK|MONTH|QUARTER|YEAR|FISCAL_QUARTER|FISCAL_YEAR|90_DAYS)|(LAST|NEXT)_N_(DAYS|WEEKS|MONTHS|QUARTERS|YEARS|FISCAL_QUARTERS|FISCAL_YEARS)(:\d+)?|N_(DAYS|WEEKS|MONTHS|QUARTERS|YEARS|FISCAL_QUARTERS|FISCAL_YEARS)_AGO(:\d+)?)$/i;

const CLAUSE_STARTS = [
  ['GROUP', 'BY'], ['ORDER', 'BY'], ['USING', 'SCOPE'], ['FOR', 'VIEW'], ['FOR', 'REFERENCE'],
  ['FOR', 'UPDATE'], ['UPDATE', 'TRACKING'], ['UPDATE', 'VIEWSTAT'],
  ['SELECT'], ['FROM'], ['WHERE'], ['WITH'], ['HAVING'], ['LIMIT'], ['OFFSET']
];
const LIST_CLAUSES = new Set(['SELECT', 'GROUP BY', 'ORDER BY']);
const CONDITION_CLAUSES = new Set(['WHERE', 'HAVING']);
const SPACE_BEFORE_PAREN = new Set(['IN', 'INCLUDES', 'EXCLUDES', 'AND', 'OR', 'NOT', 'WHERE', 'HAVING', 'FROM', 'SELECT', 'BY', 'ROLLUP', 'CUBE']);

// "-", "+" or "." starts a number when a digit follows (".5", "-5", "-.5") and the token before it is not a
// value (so it is a sign after an operator, "(" or ",", never something like "a-1").
function startsSignedNumber(source, i, tokens) {
  const ch = source[i];
  const rest = source.slice(i + 1, i + 3);
  const digitFollows = ch === '.' ? /^\d/.test(rest) : (ch === '-' || ch === '+') && /^(\d|\.\d)/.test(rest);
  if (!digitFollows) return false;
  let previous = null;
  for (let k = tokens.length - 1; k >= 0; k--) {
    if (tokens[k].type !== 'ws') { previous = tokens[k]; break; }
  }
  if (!previous) return true;
  if (previous.type === 'op') return true;
  if (previous.type === 'punct') return previous.value === '(' || previous.value === ',';
  return previous.type === 'word' && SOQL_KEYWORDS.has(previous.value.toUpperCase());
}

// Token types: ws, string, word, number, bind, op, punct, other.
export function tokenizeSoql(text) {
  const source = String(text ?? '');
  const tokens = [];
  let i = 0;
  const push = (type, end) => {
    tokens.push({ type, value: source.slice(i, end) });
    i = end;
  };
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1] || '';
    if (/\s/.test(ch)) {
      let j = i;
      while (j < source.length && /\s/.test(source[j])) j++;
      push('ws', j);
    } else if (ch === "'") {
      let j = i + 1;
      while (j < source.length && source[j] !== "'") {
        if (source[j] === '\\') j++;
        j++;
      }
      push('string', Math.min(j + 1, source.length));
    } else if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < source.length && /[\w.]/.test(source[j])) j++;
      if (source[j] === ':' && /\d/.test(source[j + 1] || '')) {
        j++;
        while (j < source.length && /\d/.test(source[j])) j++;
      }
      push('word', j);
    } else if (/\d/.test(ch) || startsSignedNumber(source, i, tokens)) {
      // A number keeps its sign and leading dot ("-5", "+2", ".5", "-.5"): Format must not turn "> -5" into "> - 5".
      let j = /\d/.test(ch) ? i : i + 1;
      while (j < source.length && /[0-9A-Za-z:.+\-]/.test(source[j])) j++;
      push('number', j);
    } else if (ch === ':' && /[A-Za-z_]/.test(next)) {
      let j = i + 1;
      while (j < source.length && /[\w.]/.test(source[j])) j++;
      push('bind', j);
    } else if ((ch === '!' && next === '=') || (ch === '<' && (next === '=' || next === '>')) || (ch === '>' && next === '=')) {
      push('op', i + 2);
    } else if (ch === '=' || ch === '<' || ch === '>') {
      push('op', i + 1);
    } else if (ch === ',' || ch === '(' || ch === ')') {
      push('punct', i + 1);
    } else {
      push('other', i + 1);
    }
  }
  return tokens;
}

const upper = (token) => (token.type === 'word' ? token.value.toUpperCase() : null);

function depthChange(token) {
  if (token.type === 'punct') {
    if (token.value === '(') return 1;
    if (token.value === ')') return -1;
  }
  if (token.type === 'word') {
    if (upper(token) === 'TYPEOF') return 1;
    if (upper(token) === 'END') return -1;
  }
  return 0;
}

function clauseAt(tokens, index) {
  for (const words of CLAUSE_STARTS) {
    if (words.every((word, offset) => upper(tokens[index + offset] || {}) === word)) {
      return words;
    }
  }
  return null;
}

function splitClauses(tokens) {
  const clauses = [];
  let current = { keyword: null, tokens: [] };
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    // A word right after a comma is a list item, not a clause: "SELECT Id, Offset FROM ..." has a field named Offset.
    const afterComma = tokens[i - 1]?.type === 'punct' && tokens[i - 1].value === ',';
    const words = depth === 0 && !afterComma ? clauseAt(tokens, i) : null;
    if (words) {
      if (current.keyword || current.tokens.length) clauses.push(current);
      current = { keyword: words.join(' '), tokens: [] };
      i += words.length - 1;
      continue;
    }
    depth = Math.max(0, depth + depthChange(tokens[i]));
    current.tokens.push(tokens[i]);
  }
  clauses.push(current);
  return clauses;
}

function splitAtDepthZero(tokens, isSeparator) {
  const parts = [[]];
  const separators = [];
  let depth = 0;
  for (const token of tokens) {
    if (depth === 0 && isSeparator(token)) {
      separators.push(token);
      parts.push([]);
      continue;
    }
    depth = Math.max(0, depth + depthChange(token));
    parts[parts.length - 1].push(token);
  }
  // Empty parts are kept: dropping them also dropped the comma / AND before them ("Id, Offset FROM").
  return { parts, separators };
}

function tokenText(token, options) {
  if (token.type !== 'word') return token.value;
  const value = token.value.toUpperCase();
  if (options.uppercase && (SOQL_KEYWORDS.has(value) || SOQL_FUNCTIONS.has(value) || DATE_LITERAL.test(token.value))) {
    return value;
  }
  return token.value;
}

function needsSpace(previous, token) {
  if (!previous) return false;
  if (token.type === 'punct' && (token.value === ',' || token.value === ')')) return false;
  if (previous.type === 'punct' && previous.value === '(') return false;
  if (token.type === 'punct' && token.value === '(' && previous.type === 'word') {
    return SPACE_BEFORE_PAREN.has(upper(previous));
  }
  return true;
}

function matchingParen(tokens, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < tokens.length; i++) {
    if (tokens[i].type === 'punct' && tokens[i].value === '(') depth++;
    if (tokens[i].type === 'punct' && tokens[i].value === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

// Renders tokens on one line; nested sub-queries are formatted on their own lines.
function renderInline(tokens, level, options, multiline) {
  let out = '';
  let previous = null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const isSubquery = multiline && token.type === 'punct' && token.value === '(' && upper(tokens[i + 1] || {}) === 'SELECT';
    if (isSubquery) {
      const close = matchingParen(tokens, i);
      const inner = tokens.slice(i + 1, close);
      if (needsSpace(previous, token)) out += ' ';
      out += `(\n${formatTokens(inner, level + 1, options)}\n${options.indent.repeat(level)})`;
      previous = tokens[close];
      i = close;
      continue;
    }
    if (needsSpace(previous, token)) out += ' ';
    out += tokenText(token, options);
    previous = token;
  }
  return out;
}

function formatTokens(tokens, level, options) {
  const pad = options.indent.repeat(level);
  const innerPad = options.indent.repeat(level + 1);
  const lines = [];
  for (const clause of splitClauses(tokens)) {
    const keyword = clause.keyword ? (options.uppercase ? clause.keyword : clause.keyword.toLowerCase()) : '';
    if (!clause.keyword) {
      if (clause.tokens.length) lines.push(pad + renderInline(clause.tokens, level, options, true));
      continue;
    }
    if (LIST_CLAUSES.has(clause.keyword)) {
      const items = splitAtDepthZero(clause.tokens, (t) => t.type === 'punct' && t.value === ',').parts
        .map((part) => renderInline(part, level + 1, options, true));
      // A comma at the end of the list (before the next clause) stays after the last item.
      const trailingComma = items.length > 1 && items[items.length - 1] === '';
      if (trailingComma) items.pop();
      const inline = items.join(', ') + (trailingComma ? ',' : '');
      if (items.length > 1 && (items.length > 4 || inline.length > 70 || inline.includes('\n'))) {
        lines.push(pad + keyword);
        items.forEach((item, index) => lines.push(innerPad + item + (index < items.length - 1 || trailingComma ? ',' : '')));
      } else {
        lines.push(`${pad}${keyword} ${inline}`.trimEnd());
      }
    } else if (CONDITION_CLAUSES.has(clause.keyword)) {
      const { parts, separators } = splitAtDepthZero(clause.tokens, (t) => ['AND', 'OR'].includes(upper(t)));
      const conditions = parts.map((part) => renderInline(part, level + 1, options, true));
      if (conditions.length > 1) {
        lines.push(pad + keyword);
        conditions.forEach((condition, index) => {
          const joiner = index === 0 ? '' : `${tokenText(separators[index - 1], options)} `;
          lines.push((innerPad + joiner + condition).trimEnd());
        });
      } else {
        lines.push(`${pad}${keyword} ${conditions[0] || ''}`.trimEnd());
      }
    } else {
      lines.push(`${pad}${keyword} ${renderInline(clause.tokens, level, options, true)}`.trimEnd());
    }
  }
  return lines.join('\n');
}

export function formatSoql(text, { uppercase = true, indent = '  ' } = {}) {
  const tokens = tokenizeSoql(text).filter((token) => token.type !== 'ws');
  if (!tokens.length) return '';
  return formatTokens(tokens, 0, { uppercase, indent });
}

export function minifySoql(text, { uppercase = false } = {}) {
  const tokens = tokenizeSoql(text).filter((token) => token.type !== 'ws');
  return renderInline(tokens, 0, { uppercase, indent: '' }, false);
}

// Escapes a value for use inside single quotes in SOQL.
export function escapeSoqlString(value) {
  return String(value ?? '').replace(/[\\'"\n\r\t\b\f]/g, (ch) => ({
    '\\': '\\\\', "'": "\\'", '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f'
  }[ch]));
}

// Escapes LIKE wildcards in addition to quotes.
export function escapeSoqlLike(value) {
  return escapeSoqlString(value).replace(/[%_]/g, (ch) => `\\${ch}`);
}

// Main object of a query (first FROM at depth 0), for links and exports.
export function mainObjectOf(text) {
  const tokens = tokenizeSoql(text).filter((token) => token.type !== 'ws');
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (depth === 0 && upper(tokens[i]) === 'FROM' && tokens[i + 1]?.type === 'word') {
      return tokens[i + 1].value;
    }
    depth = Math.max(0, depth + depthChange(tokens[i]));
  }
  return null;
}

// True when the API name is a safe identifier (used before putting it into a query).
export function isSafeApiName(name) {
  return /^[A-Za-z][A-Za-z0-9_]*(?:__[A-Za-z0-9_]+)*$/.test(String(name || '')) && String(name).length <= 120;
}
