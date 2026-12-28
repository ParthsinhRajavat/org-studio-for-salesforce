// Code browser for Lightning Web Components, Aura Components, Visualforce Pages and
// Visualforce Components (one module, mode = code type id: 'lwc', 'aura', 'page', 'component').
// Read-only: only SOQL / Tooling queries, nothing is written to the org.

import { h, replace, button, spinner, errorBox, emptyState, dataTable, badge, formatDateTime, copyText, download } from '../../lib/dom.js';
import { isValidId } from '../../lib/salesforce-hosts.js';
import { TYPE_BY_ID, nameOf, languageFor, numberedCode, fileRank } from './code-types.js';
import { toolHeader, check, salesforceUrl } from './common.js';

// Setup page for each type. LWC and Aura bundles have no detail page of their own in Setup.
const SETUP_PATH = {
  lwc: '/lightning/setup/LightningComponentBundles/home',
  aura: '/lightning/setup/LightningComponentBundles/home'
};

export default {
  async create(ctx, { mode = 'lwc' } = {}) {
    const { client } = ctx;
    const type = TYPE_BY_ID[mode];
    const isBundle = Boolean(type.bundle);
    const singular = type.label.replace(/s$/, '');
    const tableHost = h('div', { class: 'stack' }, spinner(`Loading ${type.label.toLowerCase()}…`));
    const detail = h('div', { class: 'stack' }, emptyState(`Select a ${singular.toLowerCase()} to view its code.`));
    let items = [];
    let hideManaged = true;
    let selectedId = null;

    const columns = [
      { key: 'name', label: 'Name', sortValue: (row) => nameOf(type, row), render: (row) => h('span', { class: 'mono' }, nameOf(type, row)) },
      { key: 'MasterLabel', label: 'Label', render: (row) => (row.MasterLabel && row.MasterLabel !== nameOf(type, row) ? row.MasterLabel : '') },
      ...(isBundle ? [{ key: 'Description', label: 'Description', render: (row) => h('span', { class: 'small' }, row.Description || '') }] : []),
      { key: 'NamespacePrefix', label: 'Namespace' },
      { key: 'ApiVersion', label: 'API' },
      { key: 'LastModifiedDate', label: 'Last modified', render: (row) => formatDateTime(row.LastModifiedDate) }
    ];
    const table = dataTable({ columns, rows: [], onRowClick: (row) => openItem(row), filterPlaceholder: `Filter ${type.label.toLowerCase()}…` });

    const el = h('div', { class: 'stack' },
      toolHeader(type.label, 'Read-only code browser'),
      h('div', { class: 'row' },
        check('Include installed packages', { checked: false, title: 'Installed packages = apps from AppExchange or other teams (names start with a prefix like abc__). Their code is usually locked, so it is left out by default.', onChange: (checked) => { hideManaged = !checked; renderTable(); } }),
        h('span', { class: 'muted small' }, 'To search inside the code, use the search bar at the top.')),
      h('div', { class: 'split-list' }, tableHost, detail)
    );

    function renderTable() {
      table.setRows(hideManaged ? items.filter((item) => !item.NamespacePrefix) : items);
    }

    async function loadFiles(item) {
      if (!isBundle) {
        const object = type.list.match(/FROM (\w+)/)[1];
        const result = await client.query(`SELECT Id, Name, NamespacePrefix, ${type.bodyField} FROM ${object} WHERE Id = '${item.Id}'`);
        return [{ path: `${nameOf(type, item)}.${type.ext}`, text: result.records[0]?.[type.bodyField] || '' }];
      }
      const result = await client.queryAllPages(`${type.files} WHERE ${type.bundle} = '${item.Id}'`, { tooling: true, maxRecords: 5000 });
      return result.records
        .map((record) => ({ path: type.filePath(record, item), text: record.Source || '' }))
        .sort((a, b) => fileRank(a.path) - fileRank(b.path) || a.path.localeCompare(b.path));
    }

    async function openItem(item) {
      if (!isValidId(item.Id)) return;
      selectedId = item.Id;
      const name = nameOf(type, item);
      replace(detail, spinner(`Loading ${name}…`));
      const setupUrl = SETUP_PATH[type.id] ? `https://${client.host}${SETUP_PATH[type.id]}` : salesforceUrl({ host: client.host }, item.Id);
      const head = h('div', { class: 'detail-head' },
        h('span', { class: `nav-icon tree-icon type-${type.id}`, 'aria-hidden': 'true' }, type.icon),
        h('h2', { class: 'mono' }, name),
        item.ApiVersion ? badge(`v${item.ApiVersion}`, 'neutral') : null,
        item.NamespacePrefix ? badge(item.NamespacePrefix, 'warn') : null,
        h('span', { class: 'spacer' }),
        h('a', { class: 'btn btn-ghost', href: setupUrl, target: '_blank', rel: 'noopener noreferrer', title: 'Open in Salesforce Setup' }, 'Open in Setup ↗'));
      const meta = h('div', { class: 'muted small' }, [
        item.MasterLabel && item.MasterLabel !== name ? item.MasterLabel : null,
        item.LastModifiedDate ? `Last modified ${formatDateTime(item.LastModifiedDate)}${item.LastModifiedBy?.Name ? ` by ${item.LastModifiedBy.Name}` : ''}` : null,
        item.Description || null
      ].filter(Boolean).join('  ·  '));
      try {
        const files = await loadFiles(item);
        if (selectedId !== item.Id) return; // another item was clicked meanwhile
        let current = files[0];
        const pills = h('div', { class: 'file-pills', role: 'tablist', 'aria-label': 'Files' });
        const actions = h('div', { class: 'row code-file-head' });
        const codeHost = h('div');
        const paint = () => {
          replace(pills, files.length > 1 ? files.map((file) => h('button', {
            type: 'button', role: 'tab', class: `file-pill${file === current ? ' active' : ''}`, 'aria-selected': String(file === current),
            onClick: () => { current = file; paint(); }
          }, file.path.split('/').pop())) : []);
          const hidden = current?.text === '(hidden)';
          replace(actions,
            h('span', { class: 'mono small muted' }, current ? current.path : ''),
            h('span', { class: 'spacer' }),
            button('Copy', () => copyText(current.text), { kind: 'ghost', disabled: !current || hidden }),
            button('Download', () => download(current.path.split('/').pop(), current.text), { kind: 'ghost', disabled: !current || hidden }));
          if (!current) replace(codeHost, emptyState(isBundle ? 'No files in this bundle.' : 'No markup.'));
          else if (hidden) replace(codeHost, h('div', { class: 'info-box' }, 'Code is hidden (managed package).'));
          else replace(codeHost, numberedCode(current.text, languageFor(current.path, type)));
        };
        paint();
        replace(detail, h('div', { class: 'panel stack' }, head, meta, pills, actions, codeHost));
      } catch (error) {
        replace(detail, h('div', { class: 'panel stack' }, head, errorBox(error)));
      }
    }

    try {
      const result = await client.queryAllPages(type.list, { tooling: Boolean(type.tooling), maxRecords: 50000 });
      items = result.records;
      replace(tableHost, table);
      renderTable();
    } catch (error) {
      replace(tableHost, errorBox(error));
    }

    return { el };
  }
};
