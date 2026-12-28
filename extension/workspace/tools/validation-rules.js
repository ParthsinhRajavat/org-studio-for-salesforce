// Validation Rules Explorer (Tooling API ValidationRule), with formula details.

import { h, replace, spinner, errorBox, emptyState, dataTable, keyValueTable, formatDateTime, badge, jsonTree } from '../../lib/dom.js';
import { toolHeader, flag, check, select, setupLink, latestOnlyView } from './common.js';

export default {
  async create(ctx) {
    const { client, org } = ctx;
    const tableHost = h('div', { class: 'stack' }, spinner('Loading validation rules…'));
    const detail = h('div', { class: 'stack' }, emptyState('Select a rule to see its formula.'));
    const detailView = latestOnlyView(detail);
    let rules = [];
    let objectFilter = '';
    let activeOnly = false;
    const objectSelectHost = h('span');

    const el = h('div', { class: 'stack' },
      toolHeader('Validation Rules', 'All objects, Tooling API'),
      h('div', { class: 'row' }, objectSelectHost, check('Active only', { onChange: (checked) => { activeOnly = checked; renderTable(); } })),
      h('div', { class: 'split-list' }, tableHost, detail)
    );

    const table = dataTable({
      columns: [
        { key: 'object', label: 'Object', render: (row) => h('span', { class: 'mono' }, row.object) },
        { key: 'ValidationName', label: 'Rule' },
        { key: 'Active', label: 'Active', render: (row) => flag(row.Active), sortValue: (row) => (row.Active ? 1 : 0) },
        { key: 'ErrorMessage', label: 'Error message' },
        { key: 'ErrorDisplayField', label: 'Shown at' }
      ],
      rows: [],
      onRowClick: (row) => openRule(row),
      filterPlaceholder: 'Filter rules or messages…'
    });

    function renderTable() {
      table.setRows(rules.filter((rule) => (!objectFilter || rule.object === objectFilter) && (!activeOnly || rule.Active)));
    }

    async function openRule(rule) {
      const draw = detailView.start();
      draw(spinner('Loading formula…'));
      try {
        const result = await client.tooling(`SELECT Id, Metadata FROM ValidationRule WHERE Id = '${rule.Id}'`);
        const metadata = result.records[0]?.Metadata || {};
        draw(h('div', { class: 'panel stack' },
          h('div', { class: 'row' }, h('h2', {}, rule.ValidationName), rule.Active ? badge('Active', 'success') : badge('Inactive', 'neutral')),
          keyValueTable([
            ['Object', rule.object],
            ['Error message', rule.ErrorMessage],
            ['Shown at', rule.ErrorDisplayField || 'Top of page'],
            ['Description', rule.Description],
            ['Namespace', rule.NamespacePrefix],
            ['Last modified', formatDateTime(rule.LastModifiedDate)],
            ['Setup', setupLink(org, `/lightning/setup/ObjectManager/${encodeURIComponent(rule.object)}/ValidationRules/${rule.Id}/view`, 'Open in Setup ↗')]
          ]),
          h('h3', {}, 'Error condition formula'),
          h('pre', { class: 'code-view wrap' }, metadata.errorConditionFormula || '(not available)'),
          h('details', {}, h('summary', {}, 'Full metadata'), jsonTree(metadata, { expandDepth: 1 }))
        ));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    try {
      const result = await client.queryAllPages(
        'SELECT Id, ValidationName, Active, Description, ErrorDisplayField, ErrorMessage, NamespacePrefix, LastModifiedDate, EntityDefinition.QualifiedApiName FROM ValidationRule',
        { tooling: true, maxRecords: 20000 }
      );
      rules = result.records.map((rule) => ({ ...rule, object: rule.EntityDefinition?.QualifiedApiName || '' }))
        .sort((a, b) => a.object.localeCompare(b.object) || a.ValidationName.localeCompare(b.ValidationName));
      const objectsWithRules = [...new Set(rules.map((rule) => rule.object))].sort();
      replace(objectSelectHost, select([['', `All objects (${rules.length} rules)`], ...objectsWithRules.map((name) => [name, `${name} (${rules.filter((rule) => rule.object === name).length})`])], {
        label: 'Object',
        onChange: (value) => {
          objectFilter = value;
          renderTable();
        }
      }));
      replace(tableHost, table);
      renderTable();
    } catch (error) {
      replace(tableHost, errorBox(error));
    }

    return { el };
  }
};
