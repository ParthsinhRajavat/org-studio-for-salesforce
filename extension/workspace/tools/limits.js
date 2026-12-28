// Limits viewer: /limits with usage bars, sorting and auto refresh.

import { h, replace, button, spinner, errorBox, dataTable } from '../../lib/dom.js';
import { toolHeader, check } from './common.js';

function rowsFrom(data) {
  const rows = [];
  const add = (name, entry) => {
    if (!entry || typeof entry.Max !== 'number') return;
    const used = entry.Max - entry.Remaining;
    rows.push({ name, max: entry.Max, remaining: entry.Remaining, used, percent: entry.Max ? (used / entry.Max) * 100 : 0 });
  };
  for (const [name, entry] of Object.entries(data)) {
    add(name, entry);
    for (const [childName, child] of Object.entries(entry || {})) {
      if (child && typeof child === 'object') add(`${name} › ${childName}`, child);
    }
  }
  return rows;
}

function meter(percent) {
  const level = percent >= 80 ? ' high' : percent >= 50 ? ' mid' : '';
  return h('div', { class: 'row nowrap' },
    h('div', { class: `meter${level}`, role: 'progressbar', 'aria-valuenow': String(Math.round(percent)), 'aria-valuemin': '0', 'aria-valuemax': '100' },
      h('span', { style: { width: `${Math.min(100, percent).toFixed(1)}%` } })),
    h('span', { class: 'small' }, `${percent.toFixed(percent < 1 && percent > 0 ? 2 : 0)}%`));
}

export default {
  create(ctx) {
    const { client } = ctx;
    const body = h('div', { class: 'stack' });
    const updated = h('span', { class: 'muted small' });
    let timer = null;
    let hideUnused = false;
    let rows = [];

    const table = dataTable({
      columns: [
        { key: 'name', label: 'Limit', render: (row) => h('span', { class: 'mono small' }, row.name) },
        { key: 'percent', label: 'Used %', render: (row) => meter(row.percent), sortValue: (row) => row.percent },
        { key: 'used', label: 'Used', sortValue: (row) => row.used, render: (row) => row.used.toLocaleString() },
        { key: 'remaining', label: 'Remaining', sortValue: (row) => row.remaining, render: (row) => row.remaining.toLocaleString() },
        { key: 'max', label: 'Max', sortValue: (row) => row.max, render: (row) => row.max.toLocaleString() }
      ],
      rows: [],
      pageSize: 1000,
      filterPlaceholder: 'Filter limits…'
    });

    const el = h('div', { class: 'stack' },
      toolHeader('Limits', 'Org limits from the REST /limits resource',
        updated,
        check('Hide unused', { onChange: (checked) => { hideUnused = checked; show(); } }),
        check('Auto refresh (30 s)', {
          onChange: (checked) => {
            clearInterval(timer);
            // Polls only while the tab is visible (every call counts against the org's daily API requests).
            timer = checked ? setInterval(() => { if (el.isConnected && el.offsetParent && !document.hidden) load(); }, 30000) : null; // not while the browser tab is hidden
          }
        }),
        button('Refresh', () => load(), { kind: 'primary' })),
      body
    );

    function show() {
      const sorted = rows.slice().sort((a, b) => b.percent - a.percent);
      table.setRows(hideUnused ? sorted.filter((row) => row.used > 0) : sorted);
    }

    async function load() {
      if (!rows.length) replace(body, spinner('Loading limits…'));
      try {
        rows = rowsFrom(await client.limits());
        show();
        const high = rows.filter((row) => row.percent >= 80);
        replace(body,
          high.length ? h('div', { class: 'warn-box' }, `${high.length} limit(s) at 80% or more: ${high.map((row) => row.name).join(', ')}`) : null,
          table);
        updated.textContent = `Updated ${new Date().toLocaleTimeString()}`;
      } catch (error) {
        replace(body, errorBox(error));
      }
    }

    load();
    return { el, onShow: () => (rows.length ? null : load()), dispose: () => clearInterval(timer) };
  }
};
