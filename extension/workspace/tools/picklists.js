// Record Types and Picklist Inspector: record types of an object and picklist values per record type.

import { h, replace, button, spinner, errorBox, emptyState, dataTable, badge, download, timestampForFile } from '../../lib/dom.js';
import { toCsv } from '../../lib/records.js';
import { toolHeader, flag, select, objectPicker, latestOnlyView } from './common.js';

export default {
  async create(ctx) {
    const { client } = ctx;
    const output = h('div', { class: 'stack' }, emptyState('Pick an object to inspect its record types and picklists.'));
    const outputView = latestOnlyView(output);
    const picker = await objectPicker(client, { onPick: (name) => inspect(name) });

    const el = h('div', { class: 'stack' },
      toolHeader('Record Types & Picklists', 'Picklist values per record type (UI API)'),
      h('div', { class: 'panel' }, picker),
      output
    );

    async function inspect(name) {
      const draw = outputView.start();
      picker.setValue(name);
      draw(spinner(`Loading ${name}…`));
      try {
        const describe = await client.describe(name);
        if (!draw.isCurrent()) return;
        render(describe);
      } catch (error) {
        draw(errorBox(error));
      }
    }

    function render(describe) {
      const recordTypes = describe.recordTypeInfos || [];
      const picklistFields = describe.fields.filter((field) => ['picklist', 'multipicklist'].includes(field.type));
      const valuesHost = h('div', { class: 'stack' });
      const valuesView = latestOnlyView(valuesHost);
      const rtSelect = select(
        [['', 'All values (object describe)'], ...recordTypes.filter((rt) => rt.available !== false).map((rt) => [rt.recordTypeId, `${rt.name}${rt.master ? ' (Master)' : ''}`])],
        { label: 'Record type', onChange: (value) => showValues(value), className: 'input' }
      );

      const rtTable = dataTable({
        columns: [
          { key: 'name', label: 'Record type' },
          { key: 'developerName', label: 'Developer name', render: (row) => h('span', { class: 'mono' }, row.developerName || '') },
          { key: 'recordTypeId', label: 'Id', render: (row) => h('span', { class: 'mono' }, row.recordTypeId) },
          { key: 'active', label: 'Active', render: (row) => flag(row.active) },
          { key: 'available', label: 'Available to me', render: (row) => flag(row.available) },
          { key: 'defaultRecordTypeMapping', label: 'My default', render: (row) => flag(row.defaultRecordTypeMapping) },
          { key: 'master', label: 'Master', render: (row) => flag(row.master) }
        ],
        rows: recordTypes,
        onRowClick: (row) => {
          rtSelect.value = row.recordTypeId;
          showValues(row.recordTypeId);
        }
      });

      replace(output,
        h('div', { class: 'panel stack' }, h('h2', {}, `${describe.label} · record types (${recordTypes.length})`), rtTable),
        h('div', { class: 'panel stack' },
          h('div', { class: 'row' }, h('h2', {}, `Picklist fields (${picklistFields.length})`), h('span', { class: 'spacer' }), rtSelect,
            button('Export CSV', () => exportCsv(describe, picklistFields), { kind: 'ghost' })),
          valuesHost)
      );

      function fieldCard(field, values, note) {
        return h('div', { class: 'panel stack' },
          h('div', { class: 'row' },
            h('strong', {}, field.label),
            h('span', { class: 'mono muted small' }, field.name),
            badge(field.type, 'neutral'),
            field.dependentPicklist ? badge(`Depends on ${field.controllerName}`, 'warn') : null,
            note ? h('span', { class: 'muted small' }, note) : null),
          values.length
            ? dataTable({
              columns: [
                { key: 'value', label: 'Value', render: (row) => h('span', { class: 'mono' }, row.value) },
                { key: 'label', label: 'Label' },
                { key: 'active', label: 'Active', render: (row) => (row.active === undefined ? '—' : flag(row.active)) },
                { key: 'defaultValue', label: 'Default', render: (row) => flag(row.defaultValue) }
              ],
              rows: values,
              pageSize: 200
            })
            : emptyState('No values available.'));
      }

      async function showValues(recordTypeId) {
        const draw = valuesView.start();
        if (!picklistFields.length) {
          draw(emptyState('This object has no picklist fields.'));
          return;
        }
        if (!recordTypeId) {
          draw(h('div', { class: 'grid-2' }, picklistFields.map((field) => fieldCard(field, field.picklistValues || []))));
          return;
        }
        draw(spinner('Loading picklist values for the record type…'));
        try {
          const data = await client.get(`${client.base}/ui-api/object-info/${describe.name}/picklist-values/${recordTypeId}`);
          const byField = data.picklistFieldValues || {};
          draw(h('div', { class: 'grid-2' }, picklistFields.map((field) => {
            const info = byField[field.name];
            if (!info) return fieldCard(field, [], 'not in UI API response');
            const values = (info.values || []).map((value) => ({
              value: value.value,
              label: value.label,
              defaultValue: info.defaultValue?.value === value.value
            }));
            const total = (field.picklistValues || []).filter((value) => value.active).length;
            return fieldCard(field, values, `${values.length} of ${total} active values for this record type`);
          })));
        } catch (error) {
          draw(errorBox(error));
        }
      }

      showValues('');
    }

    function exportCsv(describe, fields) {
      const rows = [];
      for (const field of fields) {
        for (const value of field.picklistValues || []) {
          rows.push({ Field: field.name, FieldLabel: field.label, Value: value.value, Label: value.label, Active: value.active, Default: value.defaultValue });
        }
      }
      download(`${describe.name}_picklists_${timestampForFile()}.csv`, `\ufeff${toCsv(rows)}`, 'text/csv');
    }

    return {
      el,
      show(params) {
        if (params?.sobject) inspect(params.sobject);
      }
    };
  }
};
