// Syntax highlighters. Every token is HTML-escaped before it is wrapped in a span,
// so the returned string is safe for innerHTML.

import { tokenizeSoql, SOQL_KEYWORDS, SOQL_FUNCTIONS, DATE_LITERAL } from './soql.js';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

const span = (cls, text) => `<span class="tok-${cls}">${escapeHtml(text)}</span>`;

export function highlightSoql(text) {
  const tokens = tokenizeSoql(text);
  let html = '';
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const upper = token.value.toUpperCase();
    switch (token.type) {
      case 'ws':
        html += escapeHtml(token.value);
        break;
      case 'string':
        html += span('str', token.value);
        break;
      case 'number':
        html += span('num', token.value);
        break;
      case 'bind':
        html += span('bind', token.value);
        break;
      case 'op':
        html += span('op', token.value);
        break;
      case 'word': {
        const nextSignificant = tokens.slice(i + 1).find((t) => t.type !== 'ws');
        if (['TRUE', 'FALSE', 'NULL'].includes(upper) || DATE_LITERAL.test(token.value)) html += span('lit', token.value);
        else if (SOQL_KEYWORDS.has(upper)) html += span('kw', token.value);
        else if (SOQL_FUNCTIONS.has(upper) && nextSignificant?.value === '(') html += span('fn', token.value);
        else html += span('id', token.value);
        break;
      }
      default:
        html += span('punct', token.value);
    }
  }
  return html;
}

const APEX_KEYWORDS = new Set([
  'abstract', 'after', 'before', 'break', 'catch', 'class', 'continue', 'delete', 'do', 'else', 'enum',
  'extends', 'false', 'final', 'finally', 'for', 'global', 'if', 'implements', 'insert', 'instanceof',
  'interface', 'merge', 'new', 'null', 'on', 'override', 'private', 'protected', 'public', 'return',
  'static', 'super', 'switch', 'testmethod', 'this', 'throw', 'transient', 'trigger', 'true', 'try',
  'undelete', 'update', 'upsert', 'virtual', 'void', 'webservice', 'when', 'while', 'with', 'without',
  'sharing', 'inherited', 'get', 'set'
]);
const APEX_TYPES = new Set([
  'blob', 'boolean', 'date', 'datetime', 'decimal', 'double', 'id', 'integer', 'list', 'long', 'map',
  'object', 'set', 'sobject', 'string', 'time'
]);

export function highlightApex(text) {
  const source = String(text ?? '');
  const pattern = /(\/\*[\s\S]*?(?:\*\/|$))|(\/\/[^\n]*)|('(?:\\.|[^'\\])*'?)|(\[\s*select[\s\S]*?\])|(@[A-Za-z_]\w*)|(\b\d+(?:\.\d+)?[lLdD]?\b)|([A-Za-z_]\w*)|(\s+)|([\s\S])/gi;
  let html = '';
  let match;
  while ((match = pattern.exec(source))) {
    const [token, blockComment, lineComment, string, inlineSoql, annotation, number, word] = match;
    if (blockComment || lineComment) html += span('comment', token);
    else if (string) html += span('str', token);
    else if (inlineSoql) html += `${escapeHtml('[')}${highlightSoql(token.slice(1, -1))}${escapeHtml(']')}`;
    else if (annotation) html += span('anno', token);
    else if (number) html += span('num', token);
    else if (word) {
      const lower = word.toLowerCase();
      if (APEX_KEYWORDS.has(lower)) html += span('kw', token);
      else if (APEX_TYPES.has(lower)) html += span('type', token);
      else html += escapeHtml(token);
    } else html += escapeHtml(token);
  }
  return html;
}

export function highlightJson(text) {
  const source = String(text ?? '');
  const pattern = /("(?:\\.|[^"\\])*"?)(\s*:)?|(\btrue\b|\bfalse\b|\bnull\b)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(\s+)|([\s\S])/g;
  let html = '';
  let match;
  while ((match = pattern.exec(source))) {
    const [token, string, colon, literal, number] = match;
    if (string) html += span(colon ? 'key' : 'str', string) + escapeHtml(colon || '');
    else if (literal) html += span('lit', token);
    else if (number) html += span('num', token);
    else html += escapeHtml(token);
  }
  return html;
}

export function highlightXml(text) {
  const source = String(text ?? '');
  const pattern = /(<!--[\s\S]*?-->)|(<\/?[\w:.-]+)|(\s[\w:.-]+=)("[^"]*")|(\/?>)|([^<]+)|([\s\S])/g;
  let html = '';
  let match;
  while ((match = pattern.exec(source))) {
    const [token, comment, tag, attr, attrValue, close] = match;
    if (comment) html += span('comment', token);
    else if (tag) html += span('kw', token);
    else if (attr) html += span('key', attr) + span('str', attrValue);
    else if (close) html += span('kw', token);
    else html += escapeHtml(token);
  }
  return html;
}

export function highlight(language, text) {
  switch (language) {
    case 'soql':
      return highlightSoql(text);
    case 'apex':
      return highlightApex(text);
    case 'json':
      return highlightJson(text);
    case 'xml':
      return highlightXml(text);
    default:
      return escapeHtml(text);
  }
}
