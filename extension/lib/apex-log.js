// Apex debug log parsing: splits a log into events and offers the filters the Debug Logs tool shows.

const EVENT_START = /^(\d{2}:\d{2}:\d{2}\.\d+) \((\d+)\)\|([A-Z_]+)(?:\|(.*))?$/;

export const LOG_FILTERS = [
  { id: 'debug', label: 'Debug only', events: ['USER_DEBUG'] },
  { id: 'errors', label: 'Errors', events: ['EXCEPTION_THROWN', 'FATAL_ERROR', 'VALIDATION_FAIL', 'FLOW_ELEMENT_ERROR', 'CALLOUT_RESPONSE_ERROR'] },
  { id: 'soql-dml', label: 'SOQL & DML', events: ['SOQL_EXECUTE_BEGIN', 'SOQL_EXECUTE_END', 'DML_BEGIN', 'SOSL_EXECUTE_BEGIN'] },
  { id: 'limits', label: 'Limits', events: ['LIMIT_USAGE_FOR_NS', 'CUMULATIVE_LIMIT_USAGE'] },
  { id: 'code', label: 'Code units & methods', events: ['CODE_UNIT_STARTED', 'CODE_UNIT_FINISHED', 'METHOD_ENTRY', 'METHOD_EXIT', 'CONSTRUCTOR_ENTRY'] },
  { id: 'all', label: 'Everything', events: null }
];

// Returns { header: string[], events: [{ time, nanos, event, detail, text, line }] }.
// Lines that do not start a new event (multi-line debug messages, limit tables) belong to the previous event.
export function parseApexLog(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const header = [];
  const events = [];
  let current = null;
  for (const raw of lines) {
    const match = raw.match(EVENT_START);
    if (match) {
      current = { time: match[1], nanos: Number(match[2]), event: match[3], detail: match[4] || '', text: raw, extra: [] };
      events.push(current);
    } else if (current) {
      current.extra.push(raw);
    } else if (raw.trim()) {
      header.push(raw);
    }
  }
  for (const entry of events) {
    while (entry.extra.length && !entry.extra[entry.extra.length - 1].trim()) entry.extra.pop();
    if (entry.extra.length) entry.text = `${entry.text}\n${entry.extra.join('\n')}`;
    const lineMatch = entry.detail.match(/^\[(\d+)\]/);
    entry.line = lineMatch ? Number(lineMatch[1]) : null;
    delete entry.extra;
  }
  return { header, events };
}

// Message part of a USER_DEBUG event: "[12]|DEBUG|hello" -> { line: 12, level: 'DEBUG', message: 'hello' }.
export function debugMessage(entry) {
  const parts = entry.text.split('|');
  return { line: entry.line, level: parts[3] || '', message: parts.slice(4).join('|') };
}

export function filterEvents(events, filterId, search = '') {
  const filter = LOG_FILTERS.find((entry) => entry.id === filterId) || LOG_FILTERS[LOG_FILTERS.length - 1];
  const needle = search.trim().toLowerCase();
  return events.filter((entry) => (!filter.events || filter.events.includes(entry.event)) && (!needle || entry.text.toLowerCase().includes(needle)));
}

export function summarizeLog(events) {
  const count = (names) => events.filter((entry) => names.includes(entry.event)).length;
  return {
    debug: count(['USER_DEBUG']),
    soql: count(['SOQL_EXECUTE_BEGIN']),
    dml: count(['DML_BEGIN']),
    errors: count(['EXCEPTION_THROWN', 'FATAL_ERROR', 'VALIDATION_FAIL', 'FLOW_ELEMENT_ERROR', 'CALLOUT_RESPONSE_ERROR']),
    events: events.length
  };
}

// Wraps anonymous Apex so all DML is rolled back at the end. Reported line numbers shift by ROLLBACK_LINE_OFFSET.
export const ROLLBACK_LINE_OFFSET = 2;
export function wrapWithRollback(code) {
  return `Savepoint sfdwSavepoint = Database.setSavepoint();\ntry {\n${code}\n} finally {\n  Database.rollback(sfdwSavepoint);\n}`;
}
