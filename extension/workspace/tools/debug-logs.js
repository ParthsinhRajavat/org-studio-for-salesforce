// Debug Logs: turn debug logging on/off for yourself, list Apex logs, read them with filters, delete them.

import { h, replace, button, spinner, errorBox, emptyState, toast, formatDateTime, formatBytes, dataTable } from '../../lib/dom.js';
import { toolHeader, check, select } from './common.js';
import { logViewer } from './log-viewer.js';
import { currentUser, userTraceFlag, traceFlagPlan, enableTraceFlag, disableTraceFlag, listLogs, logBody, deleteLogs } from './debug-common.js';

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
    let timer = null;
    let selectedId = null;

    const el = h('div', { class: 'stack' },
      toolHeader('Debug Logs', 'Apex debug logs for this org'),
      traceHost,
      h('div', { class: 'split-list' },
        h('section', { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', {}, 'Logs'), h('span', { class: 'spacer' }), onlyMine, autoRefresh,
            button('Refresh', () => loadLogs(), { kind: 'secondary', icon: '↻' })),
          listHost),
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Log')), viewerHost)
      )
    );

    async function renderTrace() {
      try {
        user = user || await currentUser(client);
        const flag = await userTraceFlag(client, user.id);
        const on = flag?.active;
        replace(traceHost,
          h('span', { class: `trace-dot${on ? ' on' : ''}`, 'aria-hidden': 'true' }),
          h('div', { class: 'stack trace-text' },
            h('strong', {}, on ? `Debug logging is ON for ${user.name}` : `Debug logging is OFF for ${user.name}`),
            h('span', { class: 'muted small' }, on
              ? `Until ${formatDateTime(flag.expires.toISOString())} · level ${flag.level || '—'}. Your actions in this org now create logs.`
              : 'Turn it on, then do the action in Salesforce (or run Anonymous Apex). Logs appear below.')),
          h('span', { class: 'spacer' }),
          duration,
          button(on ? 'Extend' : 'Turn on', () => turnOn(flag), { kind: 'primary' }),
          on ? button('Turn off', () => turnOff(flag)) : null);
      } catch (error) {
        replace(traceHost, errorBox(error));
      }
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
      try {
        user = user || await currentUser(client);
        logs = await listLogs(client, { userId: onlyMine.input.checked ? user.id : null });
      } catch (error) {
        replace(listHost, errorBox(error));
        return;
      }
      const table = dataTable({
        columns: [
          { key: 'StartTime', label: 'Time', render: (row) => formatDateTime(row.StartTime) },
          { key: 'Operation', label: 'Operation' },
          { key: 'Status', label: 'Status', render: (row) => h('span', { class: row.Status === 'Success' ? 'bool-true' : 'http-err' }, row.Status) },
          { key: 'LogLength', label: 'Size', render: (row) => formatBytes(row.LogLength), sortValue: (row) => row.LogLength },
          { key: 'DurationMilliseconds', label: 'ms' },
          { key: 'User', label: 'User', sortValue: (row) => row.LogUser?.Name, render: (row) => row.LogUser?.Name || '' }
        ],
        rows: logs,
        onRowClick: (row) => openLog(row),
        filterPlaceholder: 'Filter logs…',
        emptyText: 'No logs yet. Turn on debug logging and do something in the org.',
        toolbar: [button(`Delete ${logs.length} shown`, () => removeLogs(), { kind: 'danger', disabled: !logs.length })]
      });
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
          logViewer(text, { fileName: `${row.Id}.log`, onFindInCode: (line) => ctx.openTool('code-search', { query: line, mode: 'code' }) }));
      } catch (error) {
        replace(viewerHost, errorBox(error));
      }
    }

    async function removeLogs() {
      const ids = logs.map((row) => row.Id);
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
      timer = on ? setInterval(() => { if (el.isConnected && el.offsetParent) loadLogs(); }, 10000) : null;
    }

    renderTrace();
    loadLogs();
    return { el, show: () => { renderTrace(); loadLogs(); }, dispose: () => clearInterval(timer) };
  }
};
