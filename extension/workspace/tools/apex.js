// Apex Class Explorer and Apex Trigger Explorer (same module, mode 'class' or 'trigger').

import { h, replace, button, spinner, errorBox, emptyState, dataTable, keyValueTable, formatDateTime, badge, codeBlock, copyText, download, openDialog } from '../../lib/dom.js';
import { highlightApex } from '../../lib/highlight.js';
import { toolHeader, check, latestOnlyView } from './common.js';

const TRIGGER_EVENTS = [
  ['UsageBeforeInsert', 'before insert'], ['UsageAfterInsert', 'after insert'],
  ['UsageBeforeUpdate', 'before update'], ['UsageAfterUpdate', 'after update'],
  ['UsageBeforeDelete', 'before delete'], ['UsageAfterDelete', 'after delete'],
  ['UsageAfterUndelete', 'after undelete']
];

export default {
  async create(ctx, { mode = 'class' } = {}) {
    const { client } = ctx;
    const isTrigger = mode === 'trigger';
    const entity = isTrigger ? 'ApexTrigger' : 'ApexClass';
    const listSoql = isTrigger
      ? `SELECT Id, Name, TableEnumOrId, NamespacePrefix, ApiVersion, Status, IsValid, LengthWithoutComments, ${TRIGGER_EVENTS.map(([field]) => field).join(', ')}, LastModifiedDate, LastModifiedBy.Name FROM ApexTrigger ORDER BY Name`
      : 'SELECT Id, Name, NamespacePrefix, ApiVersion, Status, IsValid, LengthWithoutComments, LastModifiedDate, LastModifiedBy.Name FROM ApexClass ORDER BY Name';
    const tableHost = h('div', { class: 'stack' }, spinner(`Loading ${isTrigger ? 'triggers' : 'classes'}…`));
    const detail = h('div', { class: 'stack' }, emptyState(`Select a ${isTrigger ? 'trigger' : 'class'} to view its code.`));
    const detailView = latestOnlyView(detail);
    let items = [];
    let hideManaged = true;

    const columns = [
      { key: 'Name', label: 'Name', render: (row) => h('span', { class: 'mono' }, row.Name) },
      ...(isTrigger ? [{ key: 'TableEnumOrId', label: 'Object' }, { key: 'events', label: 'Events', render: (row) => h('span', { class: 'small' }, row.events) }] : []),
      { key: 'NamespacePrefix', label: 'Namespace' },
      { key: 'ApiVersion', label: 'API' },
      { key: 'Status', label: 'Status' },
      { key: 'LengthWithoutComments', label: 'Size', sortValue: (row) => row.LengthWithoutComments },
      { key: 'LastModifiedDate', label: 'Last modified', render: (row) => formatDateTime(row.LastModifiedDate) }
    ];
    const table = dataTable({ columns, rows: [], onRowClick: (row) => openItem(row), filterPlaceholder: `Filter ${isTrigger ? 'triggers' : 'classes'}…` });

    const el = h('div', { class: 'stack' },
      toolHeader(isTrigger ? 'Apex Triggers' : 'Apex Classes', 'Read-only code browser'),
      h('div', { class: 'row' },
        check('Include installed packages', { checked: false, title: 'Installed packages = apps from AppExchange or other teams (names start with a prefix like abc__). Their code is usually locked, so it is left out by default.', onChange: (checked) => { hideManaged = !checked; renderTable(); } }),
        button('Search in code…', () => searchCode(), { title: 'Loads all code bodies and searches them' })),
      h('div', { class: 'split-list' }, tableHost, detail)
    );

    function renderTable() {
      table.setRows(hideManaged ? items.filter((item) => !item.NamespacePrefix) : items);
    }

    async function coverage(id) {
      try {
        const result = await client.tooling(`SELECT NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId = '${id}'`);
        const row = result.records[0];
        if (!row) return 'No coverage data (run tests first)';
        const total = row.NumLinesCovered + row.NumLinesUncovered;
        return total ? `${Math.round((row.NumLinesCovered / total) * 100)}% (${row.NumLinesCovered}/${total} lines)` : '0 lines';
      } catch {
        return 'Not available';
      }
    }

    async function openItem(item) {
      const draw = detailView.start();
      draw(spinner(`Loading ${item.Name}…`));
      try {
        const [result, coverageText] = await Promise.all([
          client.query(`SELECT Id, Body FROM ${entity} WHERE Id = '${item.Id}'`),
          coverage(item.Id)
        ]);
        const body = result.records[0]?.Body || '';
        const hidden = body === '(hidden)';
        draw(h('div', { class: 'panel stack' },
          h('div', { class: 'row' },
            h('h2', { class: 'mono' }, item.Name),
            item.IsValid === false ? badge('Invalid', 'danger') : badge('Valid', 'success'),
            item.ApiVersion ? badge(`v${item.ApiVersion}`, 'neutral') : null,
            h('span', { class: 'spacer' }),
            button('Where is this used', () => ctx.openTool('dependencies', { type: entity, name: item.Name }), { kind: 'ghost', title: 'What uses this code, and what it uses' }),
            button('Copy', () => copyText(body), { kind: 'ghost', disabled: hidden }),
            button('Download', () => download(`${item.Name}.${isTrigger ? 'trigger' : 'cls'}`, body), { kind: 'ghost', disabled: hidden })
          ),
          keyValueTable([
            ...(isTrigger ? [['Object', item.TableEnumOrId], ['Events', item.events]] : []),
            ['Namespace', item.NamespacePrefix],
            ['Status', item.Status],
            ['Code coverage', coverageText],
            ['Last modified', `${formatDateTime(item.LastModifiedDate)}${item.LastModifiedBy?.Name ? ` by ${item.LastModifiedBy.Name}` : ''}`],
            ['Id', h('span', { class: 'mono' }, item.Id)]
          ]),
          hidden ? h('div', { class: 'info-box' }, 'Code is hidden (managed package).') : codeBlock(highlightApex(body))
        ));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    async function searchCode() {
      const draw = detailView.start();
      const input = h('input', { type: 'text', class: 'input input-mono', placeholder: 'Text to find (case-insensitive)', 'aria-label': 'Search text' });
      const text = await openDialog({
        title: `Search in ${isTrigger ? 'trigger' : 'class'} code`,
        body: h('label', { class: 'field' }, 'Find text', input),
        actions: [{ label: 'Cancel', value: null }, { label: 'Search', kind: 'primary', value: () => input.value }],
        onOpen: () => input.focus()
      });
      if (!text || !text.trim()) return;
      const needle = text.trim().toLowerCase();
      draw(spinner('Loading code bodies…'));
      try {
        const result = await client.queryAllPages(`SELECT Id, Name, Body FROM ${entity}${hideManaged ? ' WHERE NamespacePrefix = null' : ''} ORDER BY Name`, { maxRecords: 20000 });
        const hits = [];
        for (const record of result.records) {
          const lines = (record.Body || '').split('\n');
          lines.forEach((line, index) => {
            if (line.toLowerCase().includes(needle)) hits.push({ Name: record.Name, Id: record.Id, line: index + 1, text: line.trim().slice(0, 200) });
          });
        }
        draw(h('div', { class: 'panel stack' },
          h('h2', {}, `“${text.trim()}”: ${hits.length} line${hits.length === 1 ? '' : 's'} in ${new Set(hits.map((hit) => hit.Id)).size} file(s)`),
          dataTable({
            columns: [
              { key: 'Name', label: 'Name', render: (row) => h('span', { class: 'mono' }, row.Name) },
              { key: 'line', label: 'Line', sortValue: (row) => row.line },
              { key: 'text', label: 'Code', render: (row) => h('span', { class: 'mono small' }, row.text) }
            ],
            rows: hits,
            onRowClick: (row) => openItem(items.find((item) => item.Id === row.Id) || row)
          })));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    try {
      const result = await client.queryAllPages(listSoql, { maxRecords: 50000 });
      items = result.records.map((record) => ({
        ...record,
        events: isTrigger ? TRIGGER_EVENTS.filter(([field]) => record[field]).map(([, label]) => label).join(', ') : undefined
      }));
      replace(tableHost, table);
      renderTable();
    } catch (error) {
      replace(tableHost, errorBox(error));
    }

    return { el };
  }
};
