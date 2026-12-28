// Flow Explorer: flow definitions, versions and version metadata (read-only).

import { h, replace, spinner, errorBox, emptyState, dataTable, keyValueTable, formatDateTime, badge, jsonTree, tabs } from '../../lib/dom.js';
import { toolHeader, check, select, setupLink, latestOnlyView } from './common.js';

const ELEMENT_KEYS = [
  'screens', 'decisions', 'assignments', 'loops', 'recordLookups', 'recordCreates', 'recordUpdates',
  'recordDeletes', 'actionCalls', 'subflows', 'waits', 'collectionProcessors', 'customErrors',
  'transforms', 'orchestratedStages', 'variables', 'formulas', 'constants', 'textTemplates', 'choices'
];

export default {
  async create(ctx) {
    const { client, org } = ctx;
    const tableHost = h('div', { class: 'stack' }, spinner('Loading flows…'));
    const detail = h('div', { class: 'stack' }, emptyState('Select a flow to see its versions.'));
    const detailView = latestOnlyView(detail);
    const typeHost = h('span');
    let flows = [];
    let typeFilter = '';
    let activeOnly = false;

    const table = dataTable({
      columns: [
        { key: 'Label', label: 'Label' },
        { key: 'ApiName', label: 'API name', render: (row) => h('span', { class: 'mono' }, row.ApiName) },
        { key: 'ProcessType', label: 'Type' },
        { key: 'TriggerType', label: 'Trigger' },
        { key: 'IsActive', label: 'Active', render: (row) => (row.IsActive ? badge('Active', 'success') : badge('Inactive', 'neutral')), sortValue: (row) => (row.IsActive ? 1 : 0) },
        { key: 'LastModifiedDate', label: 'Last modified', render: (row) => formatDateTime(row.LastModifiedDate) }
      ],
      rows: [],
      onRowClick: (row) => openFlow(row),
      filterPlaceholder: 'Filter flows…'
    });

    const el = h('div', { class: 'stack' },
      toolHeader('Flows', 'Definitions, versions and metadata'),
      h('div', { class: 'row' }, typeHost, check('Active only', { onChange: (checked) => { activeOnly = checked; renderTable(); } })),
      h('div', { class: 'split-list' }, tableHost, detail)
    );

    function renderTable() {
      table.setRows(flows.filter((flow) => (!typeFilter || flow.ProcessType === typeFilter) && (!activeOnly || flow.IsActive)));
    }

    function summarize(metadata) {
      const counts = ELEMENT_KEYS.map((key) => [key, Array.isArray(metadata[key]) ? metadata[key].length : 0]).filter(([, count]) => count);
      const start = metadata.start || {};
      return keyValueTable([
        ['Label', metadata.label],
        ['Process type', metadata.processType],
        ['Status', metadata.status],
        ['API version', metadata.apiVersion],
        ['Start object', start.object],
        ['Trigger', [start.triggerType, start.recordTriggerType].filter(Boolean).join(' · ')],
        ['Entry filter', start.filterFormula || (start.filters || []).map((filter) => `${filter.field} ${filter.operator} ${JSON.stringify(filter.value || {})}`).join(' AND ')],
        ['Elements', counts.map(([key, count]) => `${key}: ${count}`).join(', ') || 'none']
      ]);
    }

    // versionView: latestOnlyView of the version panel, so a slow version never replaces the one clicked last.
    async function openVersion(version, versionView) {
      const draw = versionView.start();
      draw(spinner(`Loading version ${version.VersionNumber}…`));
      try {
        const result = await client.tooling(`SELECT Id, Metadata FROM Flow WHERE Id = '${version.Id}'`);
        const metadata = result.records[0]?.Metadata || {};
        draw(h('div', { class: 'stack' },
          h('div', { class: 'row' },
            h('strong', {}, `Version ${version.VersionNumber}`), badge(version.Status, version.Status === 'Active' ? 'success' : 'neutral'),
            h('span', { class: 'spacer' }),
            setupLink(org, `/builder_platform_interaction/flowBuilder.app?flowId=${version.Id}`, 'Open in Flow Builder ↗')),
          summarize(metadata),
          jsonTree(metadata, { expandDepth: 1 })
        ));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    async function openFlow(flow) {
      const draw = detailView.start();
      draw(spinner(`Loading ${flow.Label}…`));
      try {
        const result = await client.tooling(`SELECT Id, VersionNumber, Status, ProcessType, MasterLabel, Description, LastModifiedDate FROM Flow WHERE DefinitionId = '${flow.DefinitionId}' ORDER BY VersionNumber DESC`);
        const versionHost = h('div', { class: 'stack' }, emptyState('Select a version.'));
        const versionView = latestOnlyView(versionHost);
        draw(h('div', { class: 'panel stack' },
          h('div', { class: 'row' }, h('h2', {}, flow.Label), flow.IsActive ? badge('Active', 'success') : badge('Inactive', 'neutral')),
          keyValueTable([
            ['API name', flow.ApiName],
            ['Type', flow.ProcessType],
            ['Trigger', flow.TriggerType],
            ['Namespace', flow.NamespacePrefix],
            ['Active version', flow.ActiveVersionId],
            ['Latest version', flow.LatestVersionId],
            ['Description', flow.Description]
          ]),
          tabs([
            {
              id: 'versions',
              label: `Versions (${result.records.length})`,
              render: () => h('div', { class: 'stack' }, dataTable({
                columns: [
                  { key: 'VersionNumber', label: '#', sortValue: (row) => row.VersionNumber },
                  { key: 'Status', label: 'Status' },
                  { key: 'MasterLabel', label: 'Label' },
                  { key: 'LastModifiedDate', label: 'Last modified', render: (row) => formatDateTime(row.LastModifiedDate) }
                ],
                rows: result.records,
                onRowClick: (row) => openVersion(row, versionView)
              }), versionHost)
            }
          ])
        ));
        const preferred = result.records.find((version) => version.Id === (flow.ActiveVersionId || flow.LatestVersionId)) || result.records[0];
        if (preferred) openVersion(preferred, versionView);
      } catch (error) {
        draw(errorBox(error));
      }
    }

    async function loadFlows() {
      try {
        const result = await client.queryAllPages('SELECT Id, DurableId, ApiName, Label, ProcessType, TriggerType, IsActive, ActiveVersionId, LatestVersionId, NamespacePrefix, Description, LastModifiedDate FROM FlowDefinitionView ORDER BY Label', { maxRecords: 20000 });
        return result.records.map((record) => ({ ...record, DefinitionId: record.DurableId }));
      } catch {
        // Older orgs or limited users: fall back to the Tooling FlowDefinition object.
        const result = await client.queryAllPages('SELECT Id, DeveloperName, MasterLabel, ActiveVersionId, LatestVersionId, NamespacePrefix, Description, LastModifiedDate FROM FlowDefinition ORDER BY DeveloperName', { tooling: true, maxRecords: 20000 });
        return result.records.map((record) => ({
          ...record,
          DefinitionId: record.Id,
          ApiName: record.DeveloperName,
          Label: record.MasterLabel || record.DeveloperName,
          ProcessType: '',
          TriggerType: '',
          IsActive: Boolean(record.ActiveVersionId)
        }));
      }
    }

    try {
      flows = await loadFlows();
      const types = [...new Set(flows.map((flow) => flow.ProcessType).filter(Boolean))].sort();
      replace(typeHost, select([['', `All types (${flows.length})`], ...types.map((type) => [type, `${type} (${flows.filter((flow) => flow.ProcessType === type).length})`])], {
        label: 'Flow type',
        onChange: (value) => {
          typeFilter = value;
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
