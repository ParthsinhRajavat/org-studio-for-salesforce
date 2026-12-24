// Apex formatter: re-indents code, puts braces in the usual Apex style and tidies spacing.
// It keeps the author's own line breaks inside statements (long argument lists, method chains,
// SOQL), so the result stays close to the original. Pure functions, no DOM.

const MULTI_OPS = ['===', '!==', '>>>=', '<<=', '>>=', '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '|=', '&=', '^=', '=>', '++', '--', '?.', '??'];
// Operators that get one space on each side (not inside annotation parameters).
const SPACED_OPS = new Set(['=', '==', '===', '!=', '!==', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '|=', '&=', '^=', '<<=', '>>=', '>>>=', '=>', '?', '??', ':']);
const SPACE_BEFORE_PAREN = new Set(['if', 'for', 'while', 'catch', 'switch', 'return']);
const JOIN_AFTER_BRACE = new Set(['else', 'catch', 'finally', 'while']);
const ACCESSOR_WORDS = new Set(['get', 'set', 'public', 'private', 'protected', 'global', ';']);
const SOQL_START = /^\[\s*(SELECT|FIND)\b/i;

export function tokenizeApex(text) {
  const tokens = [];
  const src = String(text).replace(/\r\n?/g, '\n');
  let i = 0;
  let pendingNl = 0;
  let pendingSpace = false;
  const push = (type, value) => {
    tokens.push({ type, value, nl: pendingNl, space: pendingSpace || pendingNl > 0 });
    pendingNl = 0;
    pendingSpace = false;
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') { pendingNl++; i++; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\f') { pendingSpace = true; i++; continue; }
    if (ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? src.length : end;
      push('line-comment', src.slice(i, stop).replace(/\s+$/, ''));
      i = stop;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      push('block-comment', src.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== "'" && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      push('string', src.slice(i, Math.min(j + 1, src.length)));
      i = j + 1;
      continue;
    }
    if (ch === '[' && SOQL_START.test(src.slice(i, i + 200))) {
      let depth = 0;
      let j = i;
      for (; j < src.length; j++) {
        const c = src[j];
        if (c === "'") {
          j++;
          while (j < src.length && src[j] !== "'") j += src[j] === '\\' ? 2 : 1;
        } else if (c === '[') depth++;
        else if (c === ']' && --depth === 0) break;
      }
      push('soql', src.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    if (ch === '@' && /[A-Za-z_]/.test(src[i + 1] || '')) {
      const match = /^@[A-Za-z_][\w.]*/.exec(src.slice(i));
      push('annotation', match[0]);
      i += match[0].length;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const match = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
      push('word', match[0]);
      i += match[0].length;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const match = /^[0-9.]*[0-9]([eE][+-]?[0-9]+)?[A-Za-z]?/.exec(src.slice(i));
      push('number', match[0]);
      i += match[0].length;
      continue;
    }
    const op = MULTI_OPS.find((candidate) => src.startsWith(candidate, i));
    push('punct', op || ch);
    i += op ? op.length : 1;
  }
  return tokens;
}

// Index of the brace that closes the one at `open`, or -1.
function matchingBrace(tokens, open) {
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    if (tokens[k].value === '{') depth++;
    else if (tokens[k].value === '}' && --depth === 0) return k;
  }
  return -1;
}

// "{ get; set; }" style property accessors stay on one line.
function isAccessorBlock(tokens, open) {
  const close = matchingBrace(tokens, open);
  if (close < 0 || close - open > 12) return false;
  const inner = tokens.slice(open + 1, close);
  return inner.length > 0 && inner.some((t) => t.value === 'get' || t.value === 'set') && inner.every((t) => ACCESSOR_WORDS.has(t.value));
}

// Collection initializer: new List<String>{ ... }, new Set<Id>{ ... }, new String[]{ ... }.
function isInitializer(tokens, open, statementStart) {
  const prev = tokens[open - 1];
  if (!prev || (prev.value !== '>' && prev.value !== ']')) return false;
  for (let k = open - 1; k >= statementStart; k--) if (tokens[k].value === 'new') return true;
  return false;
}

export function formatApex(text, { indent = '    ' } = {}) {
  const tokens = tokenizeApex(text);
  const lines = [];
  const braceStack = []; // 'block' | 'inline'
  let level = 0;
  let line = null; // { indent, parts: [] }
  let pendingBreak = false;
  let statementOpen = false;
  let statementStart = 0;
  let parenDepth = 0;
  let annotationParen = -1; // paren depth at which annotation parameters started
  let prev = null;
  let statementOpenBeforeAnnotation = false;

  const inlineDepth = () => braceStack.filter((kind) => kind === 'inline').length;
  const inAccessor = () => braceStack[braceStack.length - 1] === 'accessor';
  const pad = (n) => indent.repeat(Math.max(0, n));

  function flush() {
    if (!line) return;
    const textLine = pad(line.indent) + line.parts.join('');
    lines.push(textLine.replace(/\s+$/, ''));
    line = null;
  }

  function startLine(token, blank) {
    flush();
    if (blank && lines.length && lines[lines.length - 1] !== '') lines.push('');
    let n = level + inlineDepth();
    const closer = token.value === '}' || token.value === ')' || token.value === ']';
    if ((statementOpen || annotationParen >= 0) && !closer && inlineDepth() === 0) n += 1;
    line = { indent: n, parts: [] };
  }

  // Block comments and SOQL keep their own line breaks; SOQL also keeps its inner indentation.
  function addMultiline(value, firstGlue, keepRelative) {
    const parts = value.split('\n');
    const leadOf = (text) => /^[ \t]*/.exec(text)[0].replace(/\t/g, '    ').length;
    const inner = parts.slice(1).filter((text) => text.trim() && !text.trim().startsWith(']'));
    const minLead = inner.length ? Math.min(...inner.map(leadOf)) : 0;
    line.parts.push(firstGlue + parts[0]);
    for (let k = 1; k < parts.length; k++) {
      const base = line.indent;
      flush();
      const trimmed = parts[k].trim();
      let lead = indent;
      if (trimmed.startsWith('*')) lead = ' ';
      else if (trimmed.startsWith(']')) lead = '';
      else if (keepRelative) lead = indent + ' '.repeat(Math.max(0, leadOf(parts[k]) - minLead));
      line = { indent: base, parts: [lead + trimmed] };
    }
  }


  function glue(token) {
    if (!line.parts.length) return '';
    const p = prev ? prev.value : '';
    const v = token.value;
    const inAnnotation = annotationParen >= 0;
    if (token.type === 'line-comment' || token.type === 'block-comment') return ' ';
    if (v === '}' && p === '{') return '';
    if (token.kind === 'accessor' || (inAccessor() && (p === '{' || p === ';' || v === '}'))) return ' ';
    if (p === ',') return ' ';
    if (p === '}' && JOIN_AFTER_BRACE.has(v)) return ' ';
    if (v === '{' && braceStack.length >= 0 && token.kind === 'block') return ' ';
    if (!inAnnotation && (SPACED_OPS.has(v) || SPACED_OPS.has(p))) {
      if (v === '?' && prev && prev.value === '(') return '';
      return ' ';
    }
    if ([')', ']', ';', ',', '.', '?.'].includes(v)) return '';
    if (['(', '[', '.', '?.', '!'].includes(p)) return '';
    if (v === '(' && prev && prev.type === 'word' && SPACE_BEFORE_PAREN.has(p.toLowerCase())) return ' ';
    return token.space ? ' ' : '';
  }

  for (let idx = 0; idx < tokens.length; idx++) {
    const token = tokens[idx];
    const v = token.value;

    if (v === '{') {
      const top = braceStack[braceStack.length - 1];
      if (top === 'inline' || isInitializer(tokens, idx, statementStart)) token.kind = 'inline';
      else token.kind = tokens[idx + 1]?.value === '}' || isAccessorBlock(tokens, idx) ? 'accessor' : 'block';
    }
    if (v === '}') token.kind = braceStack[braceStack.length - 1] || 'block';

    // A comment right after a statement on the same source line stays on that line.
    if (pendingBreak && token.type === 'line-comment' && token.nl === 0 && line) {
      line.parts.push(' ' + v);
      prev = token;
      continue;
    }

    let breakBefore = pendingBreak || (token.nl > 0 && line);
    if (token.kind === 'block' && v === '{' && !pendingBreak) breakBefore = false; // K&R: brace on the same line
    if (prev && prev.value === '}' && prev.kind === 'block' && JOIN_AFTER_BRACE.has(v.toLowerCase()) && token.type === 'word') breakBefore = false;
    if (v === '}' && token.kind === 'block') {
      level = Math.max(0, level - 1);
      breakBefore = true;
    }
    if (v === '}' && token.kind === 'accessor') {
      if (!line) startLine(token, false);
      line.parts.push(glue(token) + v);
      braceStack.pop();
      pendingBreak = true;
      statementOpen = false;
      statementStart = idx + 1;
      prev = token;
      continue;
    }
    if (v === '}' && token.kind === 'inline') braceStack.pop();
    if (v === '}' && token.kind === 'block') braceStack.pop();

    if (!line || breakBefore) startLine(token, token.nl >= 2 && v !== '}');
    else if (!line) startLine(token, false);

    const glueText = glue(token);
    if (token.type === 'block-comment' || token.type === 'soql') addMultiline(v, glueText, token.type === 'soql');
    else line.parts.push(glueText + v);
    pendingBreak = false;

    if (token.type === 'annotation' && tokens[idx + 1]?.value === '(') {
      annotationParen = parenDepth;
      statementOpenBeforeAnnotation = statementOpen;
    }
    if (v === '(') parenDepth++;
    if (v === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      if (annotationParen === parenDepth) {
        // Annotation parameters are a prefix, not the start of a statement.
        annotationParen = -1;
        statementOpen = statementOpenBeforeAnnotation;
        prev = token;
        continue;
      }
    }

    if (v === '{') {
      braceStack.push(token.kind);
      if (token.kind === 'block') {
        level++;
        pendingBreak = true;
        statementOpen = false;
        statementStart = idx + 1;
      }
    } else if (v === '}') {
      if (token.kind === 'block') {
        statementOpen = false;
        statementStart = idx + 1;
        const next = tokens[idx + 1];
        pendingBreak = !(next && (JOIN_AFTER_BRACE.has(next.value.toLowerCase()) || [';', ')', ','].includes(next.value)));
      }
    } else if (v === ';') {
      if (parenDepth === 0 && inlineDepth() === 0 && !inAccessor()) {
        pendingBreak = true;
        statementOpen = false;
        statementStart = idx + 1;
      }
    } else if (token.type === 'line-comment') {
      pendingBreak = true;
    } else if (token.type !== 'block-comment' && token.type !== 'annotation' && annotationParen < 0) {
      statementOpen = true;
    }
    prev = token;
  }
  flush();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n') + (lines.length ? '\n' : '');
}
