// API Explorer: browse REST resources by following links, and test endpoints (read-only GETs).

import { h, replace, button, spinner, errorBox, jsonTree, dataTable, copyText, tabs } from '../../lib/dom.js';
import { isSafeLinkPath } from '../../lib/request-guard.js';
import { toolHeader, latestOnlyView } from './common.js';

export default {
  create(ctx) {
    const { client, org } = ctx;
    const trail = [];
    const crumbs = h('div', { class: 'row small' });
    const view = h('div', { class: 'stack' });
    const viewPanel = latestOnlyView(view);
    const tester = h('div', { class: 'stack' });

    const el = h('div', { class: 'stack' },
      toolHeader('API Explorer', 'Follow resource links; test endpoints with read-only GET calls'),
      tabs([
        { id: 'browse', label: 'Browse resources', render: () => h('div', { class: 'stack' }, crumbs, view) },
        { id: 'test', label: 'Endpoint tests', render: () => tester }
      ])
    );

    async function open(path, { push = true } = {}) {
      const draw = viewPanel.start();
      if (push) trail.push(path);
      renderCrumbs();
      // Read-only browser: links from answers are only followed when they are plain REST reads.
      if (!isSafeLinkPath(path)) {
        draw(errorBox(new Error(`Not opened: ${path} is not a standard REST read (for example custom Apex REST or Anonymous Apex). Use the REST Explorer to send it on purpose.`)));
        return;
      }
      draw(spinner(`GET ${path}`));
      try {
        const response = await client.raw('GET', path, { headers: { Accept: 'application/json' } });
        let data;
        try {
          data = JSON.parse(response.body);
        } catch {
          data = response.body;
        }
        const resourceRows = data && typeof data === 'object' && !Array.isArray(data)
          ? Object.entries(data).filter(([, value]) => typeof value === 'string' && value.startsWith('/services/')).map(([name, url]) => ({ name, url }))
          : [];
        draw(
          h('div', { class: 'panel stack' },
            h('div', { class: 'status-line' },
              h('span', { class: `http-status ${response.status < 400 ? 'http-ok' : 'http-err'}` }, String(response.status)),
              h('span', { class: 'mono' }, path),
              h('span', {}, `${response.durationMs} ms`),
              h('span', { class: 'spacer' }),
              button('Open in REST Explorer', () => ctx.openTool('rest', { path, method: 'GET' }), { kind: 'ghost' }),
              button('Copy JSON', () => copyText(typeof data === 'string' ? data : JSON.stringify(data, null, 2)), { kind: 'ghost' })),
            resourceRows.length ? dataTable({
              columns: [
                { key: 'name', label: 'Resource' },
                { key: 'url', label: 'URL', render: (row) => h('span', { class: 'mono' }, row.url) }
              ],
              rows: resourceRows,
              onRowClick: (row) => open(row.url),
              filterPlaceholder: 'Filter resources…'
            }) : null,
            typeof data === 'object' && data !== null ? jsonTree(data, { onLink: (link) => open(link), expandDepth: resourceRows.length ? 0 : 2 }) : h('pre', { class: 'code-view wrap' }, String(data))
          ));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    function renderCrumbs() {
      replace(crumbs, trail.map((path, index) => [
        index ? h('span', { class: 'muted' }, ' › ') : null,
        index === trail.length - 1
          ? h('strong', { class: 'mono' }, path)
          : h('a', {
            href: '#',
            class: 'mono',
            onClick: (event) => {
              event.preventDefault();
              trail.length = index + 1;
              open(path, { push: false });
            }
          }, path)
      ]));
    }

    async function runTests() {
      replace(tester, spinner('Calling every root resource with GET…'));
      try {
        const root = await client.get(`${client.base}/`);
        const endpoints = [
          '/services/data/',
          ...Object.values(root).filter((value) => typeof value === 'string' && value.startsWith('/services/')),
          '/services/oauth2/userinfo'
        ];
        const rows = endpoints.map((path) => ({ path, status: '…', ms: '', size: '', note: '' }));
        const table = dataTable({
          columns: [
            { key: 'path', label: 'Endpoint', render: (row) => h('span', { class: 'mono' }, row.path) },
            { key: 'status', label: 'Status', render: (row) => h('span', { class: `http-status ${row.status === '…' ? '' : row.status < 400 ? 'http-ok' : 'http-err'}` }, String(row.status)) },
            { key: 'ms', label: 'Time (ms)' },
            { key: 'size', label: 'Bytes' },
            { key: 'note', label: 'Note' }
          ],
          rows,
          onRowClick: (row) => {
            el.querySelector('.tab[data-id="browse"]').click();
            open(row.path);
          }
        });
        const summary = h('div', { class: 'status-line' });
        replace(tester, h('div', { class: 'panel stack' }, h('div', { class: 'row' }, button('Run again', runTests), summary), table));
        let passed = 0;
        for (const row of rows) {
          if (!isSafeLinkPath(row.path)) {
            row.status = 'SKIP';
            row.note = 'Not a standard REST read; not called.';
            table.setRows(rows);
            continue;
          }
          try {
            const response = await client.raw('GET', row.path, { headers: { Accept: 'application/json' } });
            row.status = response.status;
            row.ms = response.durationMs;
            row.size = response.size;
            if (response.status < 400) passed++;
            else row.note = (JSON.parse(response.body || '[]')[0]?.message || '').slice(0, 160);
          } catch (error) {
            row.status = 'ERR';
            row.note = error.message;
          }
          table.setRows(rows);
          summary.textContent = `${passed} of ${rows.length} endpoints OK`;
        }
      } catch (error) {
        replace(tester, errorBox(error));
      }
    }

    replace(tester, h('div', { class: 'panel stack' },
      h('p', {}, 'Runs a read-only GET on every resource listed at the API version root and reports status and time. Nothing is changed in the org.'),
      h('div', {}, button('Run endpoint tests', runTests, { kind: 'primary' }))));
    open(`${client.base}/`);

    return {
      el,
      show(params) {
        if (params?.path) open(params.path);
      }
    };
  }
};
