// SOQL autocomplete: works out what is being typed at the caret (object, field, relationship,
// picklist value or keyword) and builds ranked suggestions. Describe calls are injected,
// so this module is pure and unit tested.

import { tokenizeSoql, DATE_LITERAL, escapeSoqlString } from './soql.js';

const CLAUSE_WORDS = [
  ['GROUP', 'BY'], ['ORDER', 'BY'], ['USING', 'SCOPE'],
  ['SELECT'], ['FROM'], ['WHERE'], ['HAVING'], ['LIMIT'], ['OFFSET'], ['WITH']
];
const FIELD_CLAUSES = new Set(['SELECT', 'WHERE', 'GROUP BY', 'ORDER BY', 'HAVING']);
const KEYWORDS_AFTER = {
  SELECT: ['FROM', 'COUNT()', 'FIELDS(ALL)', 'FIELDS(STANDARD)', 'FIELDS(CUSTOM)', 'TYPEOF'],
  FROM: ['WHERE', 'ORDER BY', 'GROUP BY', 'LIMIT', 'OFFSET', 'WITH SECURITY_ENFORCED', 'USING SCOPE'],
  WHERE: ['AND', 'OR', 'NOT', 'IN', 'NOT IN', 'LIKE', 'INCLUDES', 'EXCLUDES', 'NULL', 'TRUE', 'FALSE', 'ORDER BY', 'GROUP BY', 'LIMIT'],
  'GROUP BY': ['HAVING', 'ORDER BY', 'LIMIT', 'ROLLUP', 'CUBE'],
  'ORDER BY': ['ASC', 'DESC', 'NULLS FIRST', 'NULLS LAST', 'LIMIT', 'OFFSET'],
  HAVING: ['AND', 'OR', 'ORDER BY', 'LIMIT'],
  LIMIT: ['OFFSET'],
  OFFSET: [],
  WITH: ['SECURITY_ENFORCED', 'USER_MODE', 'SYSTEM_MODE']
};
export const DATE_LITERALS = ['TODAY', 'YESTERDAY', 'TOMORROW', 'LAST_WEEK', 'THIS_WEEK', 'NEXT_WEEK', 'LAST_MONTH', 'THIS_MONTH', 'NEXT_MONTH', 'LAST_90_DAYS', 'NEXT_90_DAYS', 'THIS_QUARTER', 'LAST_QUARTER', 'THIS_YEAR', 'LAST_YEAR', 'LAST_N_DAYS:7', 'NEXT_N_DAYS:7'];

function positioned(text) {
  let offset = 0;
  return tokenizeSoql(text).map((token) => {
    const entry = { ...token, start: offset, end: offset + token.value.length, upper: token.value.toUpperCase() };
    offset = entry.end;
    return entry;
  });
}

function clauseAt(tokens, index) {
  for (const words of CLAUSE_WORDS) {
    if (words.every((word, offset) => tokens[index + offset]?.type === 'word' && tokens[index + offset].upper === word)) return words;
  }
  return null;
}

const significant = (tokens) => tokens.filter((token) => token.type !== 'ws');

// Describes the scope (main query or sub-query) around position `at`.
function scopeInfo(sig, openIndex, at) {
  const startIndex = openIndex === null ? 0 : openIndex + 1;
  let depth = 0;
  let endIndex = sig.length;
  for (let i = startIndex; i < sig.length; i++) {
    const token = sig[i];
    if (token.value === '(') depth++;
    if (token.value === ')') {
      if (depth === 0) {
        endIndex = i;
        break;
      }
      depth--;
    }
  }
  let clause = null;
  let fromName = null;
  depth = 0;
  for (let i = startIndex; i < endIndex; i++) {
    const token = sig[i];
    if (token.value === '(') depth++;
    else if (token.value === ')') depth = Math.max(0, depth - 1);
    if (depth !== 0) continue;
    const words = clauseAt(sig, i);
    if (words) {
      if (token.start < at) clause = words.join(' ');
      if (words[0] === 'FROM' && sig[i + 1]?.type === 'word') fromName = sig[i + 1].value;
      i += words.length - 1;
    }
  }
  return { startIndex, endIndex, clause, fromName };
}

// Pure analysis of the text around the caret.
export function analyzeSoql(text, caret) {
  const source = String(text ?? '');
  const before = source.slice(0, caret);
  const quoteCount = (before.replace(/\\'/g, '').match(/'/g) || []).length;
  const inString = quoteCount % 2 === 1;
  const prefix = inString ? (before.match(/'([^']*)$/) || [, ''])[1] : (before.match(/[\w.]*$/) || [''])[0];
  const prefixStart = caret - prefix.length;
  const sig = significant(positioned(source));
  const beforeSig = sig.filter((token) => token.end <= prefixStart - (inString ? 1 : 0));

  // Open parentheses before the caret, innermost last.
  const stack = [];
  for (const token of beforeSig) {
    const index = sig.indexOf(token);
    if (token.value === '(') stack.push(index);
    else if (token.value === ')') stack.pop();
  }
  const scopes = [];
  for (const index of stack) {
    if (sig[index + 1]?.upper === 'SELECT') scopes.push(index);
  }
  const openIndex = scopes.length ? scopes[scopes.length - 1] : null;
  const scope = scopeInfo(sig, openIndex, prefixStart);
  let relationshipScope = false;
  let parentFrom = null;
  if (openIndex !== null) {
    const beforeParen = sig[openIndex - 1];
    relationshipScope = !(beforeParen && beforeParen.upper === 'IN');
    const parentOpen = scopes.length > 1 ? scopes[scopes.length - 2] : null;
    parentFrom = scopeInfo(sig, parentOpen, sig[openIndex].start).fromName;
  }
  const previous = beforeSig.slice(-3).map((token) => token.upper);
  const insideParenNotSubquery = stack.length && stack[stack.length - 1] !== openIndex;
  return {
    text: source,
    caret,
    prefix,
    prefixStart,
    inString,
    clause: scope.clause,
    fromName: scope.fromName,
    relationshipScope,
    parentFrom,
    previous,
    insideParenNotSubquery: Boolean(insideParenNotSubquery)
  };
}

// Finds the field a value is being typed for: `Industry = 'Te` or `Type IN ('A', 'B`.
export function valueField(analysis) {
  const before = analysis.text.slice(0, analysis.prefixStart);
  const match = before.match(/([A-Za-z_][\w.]*)\s*(?:=|!=|<>|<=|>=|<|>|\bIN\s*\(|\bNOT\s+IN\s*\(|\bINCLUDES\s*\(|\bEXCLUDES\s*\()\s*(?:'[^']*'\s*,\s*)*'?$/i);
  return match ? match[1] : null;
}

export function rank(items, prefix) {
  const needle = prefix.toLowerCase();
  const scored = [];
  for (const item of items) {
    const name = item.label.toLowerCase();
    const detail = (item.detail || '').toLowerCase();
    let score;
    if (!needle) score = item.priority ?? 5;
    else if (name.startsWith(needle)) score = 0;
    else if (detail.startsWith(needle)) score = 1;
    else if (name.includes(needle)) score = 2;
    else if (detail.includes(needle)) score = 3;
    else continue;
    scored.push({ item, score });
  }
  scored.sort((a, b) => a.score - b.score || (a.item.order ?? 0) - (b.item.order ?? 0) || a.item.label.localeCompare(b.item.label));
  return scored.map((entry) => entry.item);
}

const fieldPriority = (name) => (name === 'Id' ? 0 : name === 'Name' ? 1 : 5);

function fieldItems(describe, clause) {
  const items = [];
  for (const field of describe.fields || []) {
    items.push({ kind: 'field', label: field.name, detail: field.label, type: field.type, insert: field.name, priority: fieldPriority(field.name) });
    if (field.type === 'reference' && field.relationshipName) {
      items.push({
        kind: 'relationship',
        label: `${field.relationshipName}.`,
        detail: `→ ${(field.referenceTo || []).join(', ')}`,
        type: 'relationship',
        insert: `${field.relationshipName}.`,
        reopen: true,
        priority: 6
      });
    }
  }
  if (clause === 'SELECT') {
    for (const relationship of describe.childRelationships || []) {
      if (!relationship.relationshipName) continue;
      items.push({
        kind: 'subquery',
        label: `(SELECT … FROM ${relationship.relationshipName})`,
        detail: `child ${relationship.childSObject}`,
        type: 'sub-query',
        insert: `(SELECT Id FROM ${relationship.relationshipName})`,
        priority: 8,
        matchText: relationship.relationshipName
      });
    }
  }
  return items;
}

async function resolvePath(objectName, path, describe) {
  let current = await describe(objectName);
  for (const segment of path) {
    const field = (current.fields || []).find((entry) => entry.relationshipName && entry.relationshipName.toLowerCase() === segment.toLowerCase());
    if (!field || !field.referenceTo?.length) return null;
    current = await describe(field.referenceTo[0]);
  }
  return current;
}

async function scopeObject(analysis, describe) {
  if (!analysis.fromName) return null;
  if (!analysis.relationshipScope) return analysis.fromName;
  if (!analysis.parentFrom) return analysis.fromName;
  const parent = await describe(analysis.parentFrom);
  const child = (parent.childRelationships || []).find((entry) => entry.relationshipName && entry.relationshipName.toLowerCase() === analysis.fromName.toLowerCase());
  return child ? child.childSObject : analysis.fromName;
}

function keywordItems(clause, prefix) {
  const words = KEYWORDS_AFTER[clause] || ['SELECT'];
  return words.map((word) => ({ kind: 'keyword', label: word, detail: 'keyword', type: 'keyword', insert: `${word} ` }))
    .filter((item) => !prefix || item.label.toLowerCase().startsWith(prefix.toLowerCase()));
}

// Returns { items, from, to, context } for the caret. describe(name) and describeGlobal() are async.
export async function soqlSuggestions(text, caret, { describe, describeGlobal, maxItems = 60 }) {
  const analysis = analyzeSoql(text, caret);
  const lastDot = analysis.prefix.lastIndexOf('.');
  const segment = lastDot >= 0 ? analysis.prefix.slice(lastDot + 1) : analysis.prefix;
  const from = analysis.caret - segment.length;
  const wordEnd = analysis.caret + ((analysis.text.slice(analysis.caret).match(/^[\w]*/) || [''])[0].length);
  const result = (items, context) => ({ items: items.slice(0, maxItems), from, to: wordEnd, context });

  try {
    // Picklist / boolean / date values in WHERE and HAVING.
    if (['WHERE', 'HAVING'].includes(analysis.clause)) {
      const fieldPath = valueField(analysis);
      if (fieldPath && (analysis.inString || /(=|<|>|\(|,)$/.test(analysis.text.slice(0, analysis.prefixStart).trimEnd()))) {
        const objectName = await scopeObject(analysis, describe);
        const parts = fieldPath.split('.');
        const target = objectName ? await resolvePath(objectName, parts.slice(0, -1), describe) : null;
        const field = target?.fields?.find((entry) => entry.name.toLowerCase() === parts[parts.length - 1].toLowerCase());
        if (field) {
          let items = [];
          if (['picklist', 'multipicklist'].includes(field.type)) {
            items = (field.picklistValues || []).filter((value) => value.active !== false).map((value, index) => ({
              kind: 'value', label: value.value, detail: value.label, type: 'picklist value', order: index,
              insert: analysis.inString ? `${escapeSoqlString(value.value)}'` : `'${escapeSoqlString(value.value)}'`
            }));
          } else if (field.type === 'boolean') {
            items = ['TRUE', 'FALSE'].map((value) => ({ kind: 'value', label: value, detail: 'boolean', type: 'value', insert: `${value} ` }));
          } else if (['date', 'datetime'].includes(field.type)) {
            items = DATE_LITERALS.map((value) => ({ kind: 'value', label: value, detail: 'date literal', type: 'value', insert: `${value} ` }));
          }
          if (items.length) {
            const valueFrom = analysis.inString ? analysis.caret - analysis.prefix.length : from;
            return { ...result(rank(items, analysis.inString ? analysis.prefix : segment), 'value'), from: valueFrom };
          }
        }
      }
    }
    if (analysis.inString) return result([], 'string');

    // Object names right after FROM.
    if (analysis.previous[analysis.previous.length - 1] === 'FROM' && lastDot < 0) {
      if (analysis.relationshipScope && analysis.parentFrom) {
        const parent = await describe(analysis.parentFrom);
        const items = (parent.childRelationships || []).filter((entry) => entry.relationshipName).map((entry) => ({
          kind: 'object', label: entry.relationshipName, detail: `child ${entry.childSObject}`, type: 'relationship', insert: `${entry.relationshipName} `
        }));
        return result(rank(items, segment), 'child-relationship');
      }
      const global = await describeGlobal();
      const items = global.sobjects.filter((sobject) => sobject.queryable !== false).map((sobject) => ({
        kind: 'object', label: sobject.name, detail: sobject.label, type: sobject.custom ? 'custom object' : 'object', insert: `${sobject.name} `
      }));
      return result(rank(items, segment), 'object');
    }

    // Fields (with relationship paths) in SELECT, WHERE, GROUP BY, ORDER BY, HAVING.
    if (FIELD_CLAUSES.has(analysis.clause) && !(analysis.clause === 'SELECT' && analysis.previous.includes('TYPEOF'))) {
      const objectName = await scopeObject(analysis, describe);
      if (objectName) {
        const path = lastDot >= 0 ? analysis.prefix.slice(0, lastDot).split('.') : [];
        const target = await resolvePath(objectName, path, describe);
        if (target) {
          const items = fieldItems(target, analysis.clause);
          const keywords = lastDot < 0 ? keywordItems(analysis.clause, segment) : [];
          const ranked = rank(items, segment);
          return result(segment ? ranked.concat(keywords) : ranked, 'field');
        }
      }
      return result(keywordItems(analysis.clause, segment), 'keyword');
    }
    return result(keywordItems(analysis.clause, segment), 'keyword');
  } catch {
    return result([], 'error');
  }
}

export function isDateLiteral(value) {
  return DATE_LITERAL.test(value);
}
