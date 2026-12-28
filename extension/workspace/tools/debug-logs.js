// Debug Logs: turn debug logging on/off for yourself, list Apex logs, read them with filters, delete them.

import { h, replace, button, spinner, errorBox, emptyState, toast, formatDateTime, formatBytes, dataTable, download, timestampForFile } from '../../lib/dom.js';
import { toolHeader, check, select } from './common.js';
import { logViewer } from './log-viewer.js';
import { currentUser, debugLoggingState, traceFlagPlan, enableTraceFlag, disableTraceFlag, listLogs, logBody, deleteLogs, logFileName } from './debug-common.js';

// "Download N shown" puts at most this many logs in one file (each log can be several MB).
const MAX_LOGS_PER_DOWNLOAD = 50;
const DOWNLOAD_PARALLEL = 4;

const DURATIONS = [['15', '15 minutes'], ['30', '30 minutes'], ['60', '1 hour'], ['240', '4 hours'], ['1440', '24 hours']];

export default {
  create(ctx) {
    const { client } = ctx;
    const traceHost = h('div', { class: 'trace-card' }, spinner('Checking debug logging…'));
    const listHost = h('div', { class: 'stack' }, spinner('Loading logs…'));
    const viewerHost = h('div', { class: 'stack' }, emptyState('Select a log to read it.'));
    const onlyMine = check('Only my logs', { checked: true, onChange: () => loadLogs() });
    const autoRefresh = check('Auto refresh (10 s)', { onChange: (on) => setAuto(on) });
    const duration = select(DURATIONS, { value: '30', label: 'Debug logging duration' });
    let user = null;
    let logs = [];
    let logTable = null;
    let timer = null;
    let selectedId = null;
    // What is on screen now; refreshes redraw only when it changed (keeps the list filter and layout).
    let shownTraceKey = null;
    let shownLogsKey = null;

    const el = h('div', { class: 'stack' },
      toolHeader('Debug Logs', 'Apex debug logs for this org'),
      traceHost,
      h('div', { class: 'split-list' },
        h('section', { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', {}, 'Logs'), h('span', { class: 'spacer' }), onlyMine, autoRefresh,
            button('Refresh', () => refreshAll(), { kind: 'secondary', icon: '↻' })),
          listHost),
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Log')), viewerHost)
      )
    );

    // Each status check and list load has a number; a slower, older answer never replaces a newer one.
    let traceSeq = 0;
    let logsSeq = 0;

    async function renderTrace() {
      const seq = ++traceSeq;
      try {
        user = user || await currentUser(client);
        const { flag, consoleFlag } = await debugLoggingState(client, user.id);
        if (seq !== traceSeq) return;
        const own = flag?.active ? flag : null;
        const on = Boolean(own || consoleFlag);
        const until = [own, consoleFlag].filter(Boolean).map((entry) => entry.expires).sort((a, b) => b - a)[0];
        const source = own ? `level ${own.level || '—'}` : 'started by the Developer Console';
        const traceKey = [user.name, on, until?.getTime(), source, flag?.id].join('|');
        if (traceKey === shownTraceKey) return;
        shownTraceKey = traceKey;
        replace(traceHost,
          h('span', { class: `trace-dot${on ? ' on' : ''}`, 'aria-hidden': 'true' }),
          h('div', { class: 'stack trace-text' },
            h('strong', {}, on ? `Debug logging is ON for ${user.name}` : `Debug logging is OFF for ${user.name}`),
            h('span', { class: 'muted small' }, on
              ? `Until ${formatDateTime(until.toISOString())} · ${source}. Your actions in this org now create logs.`
              : 'Turn it on, then do the action in Salesforce (or run Anonymous Apex). Logs appear below.')),
          h('span', { class: 'spacer' }),
          duration,
          // Extend / Turn off only change this tool's USER_DEBUG flag; a Developer Console flag is left alone.
          button(own ? 'Extend' : 'Turn on', () => turnOn(flag), { kind: 'primary' }),
          own ? button('Turn off', () => turnOff(flag)) : null);
      } catch (error) {
        if (seq !== traceSeq) return;
        shownTraceKey = null;
        replace(traceHost, errorBox(error));
      }
    }

    // Re-checks logging status and reloads the list (Refresh button, and every time the tab is shown again).
    function refreshAll() {
      renderTrace();
      loadLogs();
    }

    async function turnOn(flag) {
      const minutes = Number(duration.value);
      if (!(await ctx.confirmWrite(traceFlagPlan(flag, minutes).text, 'Turn on debug logging'))) return;
      try {
        await enableTraceFlag(client, user.id, flag, minutes);
        toast('Debug logging is on.', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
      renderTrace();
    }

    async function turnOff(flag) {
      if (!(await ctx.confirmWrite(`Update TraceFlag ${flag.id}\n  ExpirationDate = now`, 'Turn off debug logging'))) return;
      try {
        await disableTraceFlag(client, flag);
        toast('Debug logging is off.', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
      renderTrace();
    }

    async function loadLogs() {
      const seq = ++logsSeq;
      let answer;
      try {
        user = user || await currentUser(client);
        answer = await listLogs(client, { userId: onlyMine.input.checked ? user.id : null });
      } catch (error) {
        if (seq !== logsSeq) return;
        shownLogsKey = null;
        logs = [];
        logTable = null;
        replace(listHost, errorBox(error));
        return;
      }
      if (seq !== logsSeq) return;
      logs = answer;
      const logsKey = logs.map((row) => `${row.Id}:${row.Status}`).join(',');
      if (logsKey === shownLogsKey) return;
      shownLogsKey = logsKey;
      // "Shown" means the rows the filter leaves visible: downloads and deletes never touch hidden rows.
      const downloadBtn = button('Download shown', (event) => downloadShown(event.currentTarget), { kind: 'secondary', title: `The logs shown in the list, in one file (max ${MAX_LOGS_PER_DOWNLOAD})` });
      const deleteBtn = button('Delete shown', () => removeLogs(), { kind: 'danger' });
      const table = dataTable({
        columns: [
          { key: 'StartTime', label: 'Time', render: (row) => formatDateTime(row.StartTime) },
          { key: 'Operation', label: 'Operation' },
          { key: 'Status', label: 'Status', render: (row) => h('span', { class: row.Status === 'Success' ? 'bool-true' : 'http-err' }, row.Status) },
          { key: 'LogLength', label: 'Size', render: (row) => formatBytes(row.LogLength), sortValue: (row) => row.LogLength },
          { key: 'DurationMilliseconds', label: 'ms' },
          { key: 'User', label: 'User', sortValue: (row) => row.LogUser?.Name, render: (row) => row.LogUser?.Name || '' },
          { key: 'Download', label: '', render: (row) => downloadButton(row) }
        ],
        rows: logs,
        onRowClick: (row) => openLog(row),
        filterPlaceholder: 'Filter logs…',
        emptyText: 'No logs yet. Turn on debug logging and do something in the org.',
        toolbar: [downloadBtn, deleteBtn],
        onRender: (visible) => {
          downloadBtn.textContent = `Download ${visible.length} shown`;
          deleteBtn.textContent = `Delete ${visible.length} shown`;
          downloadBtn.disabled = !visible.length;
          deleteBtn.disabled = !visible.length;
        }
      });
      logTable = table;
      replace(listHost, table);
    }

    async function openLog(row) {
      selectedId = row.Id;
      replace(viewerHost, spinner('Loading log…'));
      try {
        const text = await logBody(client, row.Id);
        if (selectedId !== row.Id) return;
        replace(viewerHost,
          h('div', { class: 'muted small' }, `${row.Operation} · ${formatDateTime(row.StartTime)} · ${row.LogUser?.Name || ''}`),
          logViewer(text, { fileName: logFileName(row), onFindInCode: (line) => ctx.openTool('code-search', { query: line, mode: 'code' }) }));
      } catch (error) {
        if (selectedId !== row.Id) return;
        replace(viewerHost, errorBox(error));
      }
    }

    function downloadButton(row) {
      const el = button('⬇', () => downloadOne(row), { kind: 'ghost', title: 'Download this log' });
      el.setAttribute('aria-label', 'Download this log');
      return el;
    }

    // Downloads are read-only (GET), so they need no confirmation.
    async function downloadOne(row) {
      try {
        download(logFileName(row), await logBody(client, row.Id), 'text/plain');
      } catch (error) {
        toast(error.message, 'error');
      }
    }

    // All logs in the list in one text file, each one after a header line with its time, operation and Id.
    const shownLogs = () => logTable?.getVisibleRows() || [];

    async function downloadShown(trigger) {
      const shown = shownLogs();
      const rows = shown.slice(0, MAX_LOGS_PER_DOWNLOAD);
      if (!rows.length) return;
      if (trigger) trigger.disabled = true;
      try {
        const bodies = new Array(rows.length);
        let next = 0;
        const worker = async () => {
          while (next < rows.length) {
            const index = next++;
            bodies[index] = await logBody(client, rows[index].Id);
          }
        };
        await Promise.all(Array.from({ length: Math.min(DOWNLOAD_PARALLEL, rows.length) }, worker));
        const text = rows.map((row, index) => [
          '='.repeat(100),
          `${formatDateTime(row.StartTime)} | ${row.Operation} | ${row.Status} | ${row.LogUser?.Name || ''} | ${row.Id}`,
          '='.repeat(100),
          bodies[index]
        ].join('\n')).join('\n\n');
        download(`apex-logs_${timestampForFile()}_${rows.length}.log`, text, 'text/plain');
        if (shown.length > rows.length) toast(`Downloaded the first ${rows.length} of ${shown.length} logs (max ${MAX_LOGS_PER_DOWNLOAD} per file).`, 'warn');
      } catch (error) {
        toast(`Download failed: ${error.message}`, 'error');
      } finally {
        if (trigger?.isConnected) trigger.disabled = false;
      }
    }

    async function removeLogs() {
      const ids = shownLogs().map((row) => row.Id);
      if (!ids.length) return;
      if (!(await ctx.confirmWrite(`Delete ${ids.length} ApexLog record(s)\n${ids.slice(0, 10).join('\n')}${ids.length > 10 ? '\n…' : ''}`, 'Delete debug logs'))) return;
      try {
        const deleted = await deleteLogs(client, ids);
        toast(`Deleted ${deleted} log(s).`, 'success');
        replace(viewerHost, emptyState('Select a log to read it.'));
      } catch (error) {
        toast(error.message, 'error');
      }
      loadLogs();
    }

    function setAuto(on) {
      clearInterval(timer);
      // No calls while the tool or the browser tab is hidden (each call counts against the org's API limit).
      timer = on ? setInterval(() => { if (el.isConnected && el.offsetParent && !document.hidden) loadLogs(); }, 10000) : null;
    }

    // No load here: the workspace calls show/onShow right after create (loading here too sent everything twice).
    // The tab stays mounted when hidden, so status and logs are refreshed whenever it comes back into view.
    return { el, show: refreshAll, onShow: refreshAll, dispose: () => clearInterval(timer) };
  }
};
