// Debug log viewer shared by Debug Logs and Anonymous Apex: summary, filter buttons, search, download.

import { h, replace, button, emptyState, download, copyText } from '../../lib/dom.js';
import { parseApexLog, filterEvents, summarizeLog, debugMessage, LOG_FILTERS } from '../../lib/apex-log.js';

const MAX_ROWS = 3000;

// onFindInCode(message, line): when given, debug lines get a "Find in code" button.
export function logViewer(text, { filter = 'debug', fileName = 'apex-debug.log', lineOffset = 0, onFindInCode } = {}) {
  const { events } = parseApexLog(text);
  const summary = summarizeLog(events);
  let active = filter;
  const search = h('input', { type: 'search', class: 'input input-sm', placeholder: 'Search in log…', 'aria-label': 'Search in log' });
  const output = h('div', { class: 'log-output', role: 'log' });
  const filterGroup = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Log filter' });

  const chip = (label, value, tone) => h('span', { class: `stat-chip${value && tone ? ` stat-${tone}` : ''}` }, h('strong', {}, String(value)), ` ${label}`);

  function paintFilters() {
    replace(filterGroup, LOG_FILTERS.map((entry) => h('button', {
      type: 'button',
      class: entry.id === active ? 'active' : '',
      role: 'radio',
      'aria-checked': String(entry.id === active),
      onClick: () => {
        active = entry.id;
        paintFilters();
        paint();
      }
    }, entry.label)));
  }

  function paint() {
    const shown = filterEvents(events, active, search.value);
    if (!shown.length) {
      replace(output, emptyState(active === 'debug'
        ? 'No System.debug() output in this log. Try “Everything”, or check the debug level (Apex Code = DEBUG or finer).'
        : 'Nothing matches this filter.'));
      return;
    }
    const rows = shown.slice(0, MAX_ROWS).map((entry) => {
      if (entry.event === 'USER_DEBUG') {
        const message = debugMessage(entry);
        return h('div', { class: 'log-row log-debug' },
          h('span', { class: 'log-line', title: 'Line in your code' }, message.line ? `L${Math.max(1, message.line - lineOffset)}` : ''),
          h('span', { class: 'log-level' }, message.level),
          h('span', { class: 'log-message' }, message.message),
          onFindInCode ? h('button', {
            // Compact icon (shown on row hover); the accessible name keeps it clear for screen readers and tests.
            type: 'button', class: 'log-find', title: 'Find in code: the code that printed this message', 'aria-label': 'Find in code',
            onClick: () => onFindInCode(entry.text)
          }, '⌕') : null);
      }
      const isError = /EXCEPTION|FATAL|FAIL|ERROR/.test(entry.event);
      return h('div', { class: `log-row${isError ? ' log-error' : ''}` },
        h('span', { class: 'log-time' }, entry.time),
        h('span', { class: 'log-event' }, entry.event),
        h('span', { class: 'log-message' }, entry.text.slice(entry.text.indexOf(entry.event) + entry.event.length + 1)));
    });
    if (shown.length > MAX_ROWS) rows.push(h('div', { class: 'muted small' }, `Showing first ${MAX_ROWS} of ${shown.length}. Download the log to see everything.`));
    replace(output, rows);
  }

  search.addEventListener('input', paint);
  paintFilters();
  paint();

  return h('div', { class: 'log-viewer stack' },
    h('div', { class: 'row' },
      chip('debug', summary.debug, 'info'),
      chip('SOQL', summary.soql),
      chip('DML', summary.dml),
      chip('errors', summary.errors, 'danger'),
      chip('events', summary.events),
      h('span', { class: 'spacer' }),
      button('Copy', () => copyText(text), { kind: 'ghost' }),
      button('Download', () => download(fileName, text, 'text/plain'), { kind: 'ghost' })
    ),
    h('div', { class: 'row' }, filterGroup, search),
    output);
}
