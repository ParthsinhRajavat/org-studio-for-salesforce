// Code search engine (pure, no DOM): name matching for the metadata tree and
// text search inside code bodies, including "where did this debug message come from".

const LOG_LINE = /\|USER_DEBUG\|\[(\d+)\]\|[A-Z]+\|([\s\S]*)$/;
const LOG_PREFIX = /^\s*\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\s*\(\d+\)\|/;
const MIN_TOKEN = 2;

// Reads what the user typed or pasted. A pasted debug log line is reduced to its
// message, and its [line] is kept as a hint ("the code is on line 45").
export function parseSearchInput(raw) {
  let text = String(raw ?? '').trim();
  let logLine = null;
  let fromLog = false;
  const match = text.match(LOG_LINE);
  if (match) {
    logLine = Number(match[1]);
    text = match[2].trim();
    fromLog = true;
  } else if (LOG_PREFIX.test(text)) {
    text = text.replace(LOG_PREFIX, '').split('|').pop().trim();
    fromLog = true;
  }
  // Pasted straight from code: System.debug('...') or a quoted string.
  const call = text.match(/^System\.debug\s*\(\s*(?:LoggingLevel\.\w+\s*,\s*)?([\s\S]*?)\)\s*;?$/i);
  if (call) text = call[1].trim();
  const quoted = text.match(/^(['"`])([\s\S]*)\1$/);
  if (quoted) text = quoted[2];
  return { needle: text.trim(), logLine, fromLog };
}

const MAX_FUZZY_TOKENS = 16;

export function searchTokens(needle) {
  const seen = new Set();
  return (String(needle).toLowerCase().match(/[a-z0-9_]+/g) || [])
    .filter((token) => token.length >= MIN_TOKEN && !seen.has(token) && seen.add(token));
}

// Searches every line of every file. A line is a hit when it holds the whole text,
// or (for messages built from pieces, e.g. 'User ' + name + ' clicked') most of its words.
// files: [{ key, type, name, path, text }]
export function searchCode(files, input, { maxHits = 2000 } = {}) {
  const { needle, logLine, fromLog } = typeof input === 'string' ? parseSearchInput(input) : input;
  const lower = needle.toLowerCase();
  // Word matching uses at most the 16 longest words (the most telling ones): a message with a printed record
  // can have hundreds of words, and checking each against every line of code froze the page.
  const allTokens = searchTokens(needle);
  const tokens = allTokens.length > MAX_FUZZY_TOKENS ? [...allTokens].sort((a, b) => b.length - a.length).slice(0, MAX_FUZZY_TOKENS) : allTokens;
  const fuzzy = tokens.length >= 2;
  const needed = Math.max(2, Math.ceil(tokens.length * 0.6));
  const hits = [];
  let total = 0;
  if (!lower) return { hits, total, needle, logLine, fromLog, truncated: false };

  for (const file of files) {
    const lines = String(file.text || '').split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const lineLower = line.toLowerCase();
      let score = 0;
      let exact = false;
      if (lineLower.includes(lower)) {
        score = 100;
        exact = true;
      } else if (fuzzy) {
        // Stops as soon as the line can no longer reach 60 % of the words (most lines hold none).
        let found = 0;
        for (let t = 0; t < tokens.length && found + (tokens.length - t) >= needed; t += 1) {
          if (lineLower.includes(tokens[t])) found += 1;
        }
        const coverage = found / tokens.length;
        if (found >= needed) score = Math.round(40 + 40 * coverage);
      }
      if (!score) continue;
      if (fromLog && /\bdebug\b/i.test(line)) score += 8;
      if (logLine && index + 1 === logLine) score += 12;
      total += 1;
      hits.push({ key: file.key, type: file.type, name: file.name, path: file.path, line: index + 1, text: line.trim().slice(0, 240), score, exact });
    }
  }
  if (!hits.length) total = prefixFallback(files, needle, fromLog, hits);
  hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.line - b.line);
  return { hits: hits.slice(0, maxHits), total, needle, logLine, fromLog, truncated: hits.length > maxHits };
}

// Nothing found: the message probably starts with a fixed label and ends with a runtime
// value (e.g. 'Account: ' + acc). Try the longest leading part of the message, word by word.
// Every cut starts the same way, so a line can only match if it holds the shortest cut: the code is read
// once to find those lines, and only they are tried against the longer cuts. (Reading every file again
// for every cut froze the page for many seconds on messages with many separators, like a printed record.)
function prefixFallback(files, needle, fromLog, hits) {
  const cuts = [];
  const pattern = /[\s:=,({\[\-]+/g;
  let match;
  while ((match = pattern.exec(needle))) if (match.index >= 6) cuts.push(needle.slice(0, match.index));
  if (!cuts.length) return 0;
  const shortest = cuts[0].toLowerCase();
  const candidates = [];
  for (const file of files) {
    String(file.text || '').split('\n').forEach((line, index) => {
      const lineLower = line.toLowerCase();
      if (!lineLower.includes(shortest)) return;
      if (fromLog && !/debug|log|print/i.test(line)) return;
      candidates.push({ file, line, index, lineLower });
    });
  }
  if (!candidates.length) return 0;
  for (const prefix of cuts.reverse()) {
    const lower = prefix.toLowerCase();
    for (const { file, line, index, lineLower } of candidates) {
      if (!lineLower.includes(lower)) continue;
      hits.push({ key: file.key, type: file.type, name: file.name, path: file.path, line: index + 1, text: line.trim().slice(0, 240), score: 30 + Math.min(20, prefix.length), exact: false, prefix });
    }
    if (hits.length) return hits.length;
  }
  return 0;
}

// Groups hits by file, best file first.
export function groupHits(hits) {
  const groups = new Map();
  for (const hit of hits) {
    const group = groups.get(hit.key) || { key: hit.key, type: hit.type, name: hit.name, best: 0, exact: false, hits: [] };
    group.hits.push(hit);
    group.best = Math.max(group.best, hit.score);
    group.exact = group.exact || hit.exact;
    groups.set(hit.key, group);
  }
  for (const group of groups.values()) group.hits.sort((a, b) => (a.path || '').localeCompare(b.path || '') || a.line - b.line);
  return [...groups.values()].sort((a, b) => b.best - a.best || a.name.localeCompare(b.name));
}

// Name filter for the tree: every word must appear; names starting with the query rank first.
export function matchName(name, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const lower = String(name || '').toLowerCase();
  if (!words.every((word) => lower.includes(word))) return 0;
  if (lower === words.join(' ')) return 4;
  if (lower.startsWith(words[0])) return 3;
  return lower.includes(words.join('')) ? 2 : 1;
}
