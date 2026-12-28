// Object Explorer + Field Explorer: list sObjects, then fields, relationships, record types and raw describe.

import { h, replace, button, spinner, errorBox, emptyState, dataTable, jsonTree, tabs, keyValueTable, openDialog, badge, debounce, download, timestampForFile } from '../../lib/dom.js';
import { toCsv } from '../../lib/records.js';
import { toolHeader, check, flag, latestOnlyView } from './common.js';

function fieldType(field) {
  if (['string', 'textarea', 'url', 'email', 'phone', 'encryptedstring'].includes(field.type)) return `${field.type}(${field.length})`;
  if (['double', 'currency', 'percent'].includes(field.type)) return `${field.type}(${field.precision}, ${field.scale})`;
  if (field.type === 'reference') return `reference → ${(field.referenceTo || []).join(', ')}`;
  return field.type;
}

function isRequired(field) {
  return !field.nillable && field.createable && !field.defaultedOnCreate;
}

export default {
  async create(ctx) {
    const { client } = ctx;
    const filterInput = h('input', { type: 'search', class: 'input input-sm', placeholder: 'Filter objects…', 'aria-label': 'Filter objects' });
    const customOnly = check('Custom only');
    const queryableOnly = check('Queryable', { checked: true });
    const list = h('div', { class: 'list', role: 'listbox', 'aria-label': 'Objects' });
    const count = h('div', { class: 'list-count' });
    const detail = h('div', { class: 'stack' }, emptyState('Select an object.'));
    const detailView = latestOnlyView(detail);
    let objects = [];
    let selected = null;

    const el = h('div', { class: 'stack' },
      toolHeader('Objects & Fields', 'Schema browser'),
      h('div', { class: 'split' },
        h('div', { class: 'stack' }, filterInput, h('div', { class: 'row' }, customOnly, queryableOnly), count, list),
        detail
      )
    );

    function renderList() {
      const needle = filterInput.value.trim().toLowerCase();
      const visible = objects.filter((sobject) => (!customOnly.input.checked || sobject.custom)
        && (!queryableOnly.input.checked || sobject.queryable)
        && (!needle || sobject.name.toLowerCase().includes(needle) || sobject.label.toLowerCase().includes(needle)));
      count.textContent = `${visible.length} of ${objects.length} objects`;
      replace(list, visible.slice(0, 1500).map((sobject) => h('button', {
        type: 'button',
        class: `list-item${sobject.name === selected ? ' active' : ''}`,
        role: 'option',
        'aria-selected': String(sobject.name === selected),
        onClick: () => openObject(sobject.name)
      }, sobject.label, h('span', { class: 'sub' }, sobject.name))));
    }

    filterInput.addEventListener('input', debounce(renderList, 120));
    customOnly.input.addEventListener('change', renderList);
    queryableOnly.input.addEventListener('change', renderList);

    async function openObject(name) {
      const draw = detailView.start();
      selected = name;
      renderList();
      draw(spinner(`Describing ${name}…`));
      try {
        const describe = await client.describe(name);
        if (!draw.isCurrent()) return;
        renderDetail(describe);
      } catch (error) {
        draw(errorBox(error));
      }
    }

    function showField(field) {
      const picklist = field.picklistValues?.length
        ? dataTable({
          columns: [
            { key: 'value', label: 'Value', render: (row) => h('span', { class: 'mono' }, row.value) },
            { key: 'label', label: 'Label' },
            { key: 'active', label: 'Active', render: (row) => flag(row.active) },
            { key: 'defaultValue', label: 'Default', render: (row) => flag(row.defaultValue) }
          ],
          rows: field.picklistValues
        })
        : null;
      openDialog({
        title: `${field.label} (${field.name})`,
        wide: true,
        body: h('div', { class: 'stack' },
          keyValueTable([
            ['Type', fieldType(field)],
            ['Required on create', isRequired(field) ? 'Yes' : 'No'],
            ['Unique / External Id', `${field.unique ? 'Unique' : '—'} / ${field.externalId ? 'External Id' : '—'}`],
            ['Formula', field.calculatedFormula ? h('pre', { class: 'code-view wrap' }, field.calculatedFormula) : null],
            ['Help text', field.inlineHelpText],
            ['Relationship', field.relationshipName],
            ['Controlling field', field.controllerName],
            ['Default value', field.defaultValueFormula ?? (field.defaultValue === null ? null : String(field.defaultValue))]
          ]),
          picklist ? h('h3', {}, 'Picklist values') : null,
          picklist,
          h('h3', {}, 'Full describe'),
          jsonTree(field, { expandDepth: 1 })
        )
      });
    }

    function renderDetail(describe) {
      const fieldsTable = dataTable({
        columns: [
          { key: 'label', label: 'Label' },
          { key: 'name', label: 'API Name', render: (field) => h('span', { class: 'mono' }, field.name) },
          { key: 'type', label: 'Type', render: (field) => fieldType(field), sortValue: (field) => fieldType(field) },
          { key: 'required', label: 'Req.', render: (field) => flag(isRequired(field)), sortValue: (field) => (isRequired(field) ? 1 : 0) },
          { key: 'custom', label: 'Custom', render: (field) => flag(field.custom), sortValue: (field) => (field.custom ? 1 : 0) },
          { key: 'unique', label: 'Unique', render: (field) => flag(field.unique), sortValue: (field) => (field.unique ? 1 : 0) },
          { key: 'externalId', label: 'Ext Id', render: (field) => flag(field.externalId), sortValue: (field) => (field.externalId ? 1 : 0) },
          { key: 'formula', label: 'Formula', render: (field) => flag(field.calculated), sortValue: (field) => (field.calculated ? 1 : 0) }
        ],
        rows: describe.fields,
        onRowClick: showField,
        filterPlaceholder: 'Filter fields…',
        toolbar: [button('Export CSV', () => download(`${describe.name}_fields_${timestampForFile()}.csv`, `\ufeff${toCsv(describe.fields.map((field) => ({
          Label: field.label, ApiName: field.name, Type: fieldType(field), Required: isRequired(field), Custom: field.custom,
          Unique: field.unique, ExternalId: field.externalId, Formula: field.calculatedFormula || '', HelpText: field.inlineHelpText || ''
        })))}`, 'text/csv'), { kind: 'ghost' })]
      });
      const relationships = dataTable({
        columns: [
          { key: 'childSObject', label: 'Child object' },
          { key: 'field', label: 'Field', render: (row) => h('span', { class: 'mono' }, row.field) },
          { key: 'relationshipName', label: 'Relationship name', render: (row) => h('span', { class: 'mono' }, row.relationshipName || '') },
          { key: 'cascadeDelete', label: 'Cascade delete', render: (row) => flag(row.cascadeDelete) }
        ],
        rows: describe.childRelationships || [],
        filterPlaceholder: 'Filter relationships…'
      });
      const parents = describe.fields.filter((field) => field.type === 'reference').map((field) => ({
        field: field.name,
        relationshipName: field.relationshipName,
        referenceTo: (field.referenceTo || []).join(', '),
        masterDetail: field.cascadeDelete
      }));
      const nameField = describe.fields.find((field) => field.nameField)?.name;
      replace(detail,
        h('div', { class: 'panel stack' },
          h('div', { class: 'row' },
            h('h2', {}, describe.label),
            h('span', { class: 'mono muted' }, describe.name),
            describe.custom ? badge('Custom', 'info') : badge('Standard', 'neutral'),
            describe.keyPrefix ? badge(`Prefix ${describe.keyPrefix}`, 'neutral') : null,
            h('span', { class: 'spacer' }),
            button('Query in SOQL', () => ctx.openTool('soql', { query: `SELECT Id${nameField && nameField !== 'Id' ? `, ${nameField}` : ''}\nFROM ${describe.name}\nLIMIT 100` })),
            button('Raw describe', () => ctx.openTool('describe', { sobject: describe.name }), { kind: 'ghost' }),
            button('Picklists', () => ctx.openTool('picklists', { sobject: describe.name }), { kind: 'ghost' })
          ),
          h('div', { class: 'row small muted' },
            ['createable', 'updateable', 'deletable', 'queryable', 'searchable', 'triggerable', 'feedEnabled'].map((key) => h('span', {}, `${key}: `, flag(describe[key]))))
        ),
        tabs([
          { id: 'fields', label: `Fields (${describe.fields.length})`, render: () => fieldsTable },
          { id: 'children', label: `Child relationships (${(describe.childRelationships || []).length})`, render: () => relationships },
          {
            id: 'parents',
            label: `Lookups (${parents.length})`,
            render: () => dataTable({
              columns: [
                { key: 'field', label: 'Field', render: (row) => h('span', { class: 'mono' }, row.field) },
                { key: 'relationshipName', label: 'Relationship name' },
                { key: 'referenceTo', label: 'References' },
                { key: 'masterDetail', label: 'Master-detail', render: (row) => flag(row.masterDetail) }
              ],
              rows: parents
            })
          },
          {
            id: 'recordtypes',
            label: `Record types (${(describe.recordTypeInfos || []).length})`,
            render: () => dataTable({
              columns: [
                { key: 'name', label: 'Name' },
                { key: 'developerName', label: 'Developer name', render: (row) => h('span', { class: 'mono' }, row.developerName || '') },
                { key: 'recordTypeId', label: 'Id', render: (row) => h('span', { class: 'mono' }, row.recordTypeId) },
                { key: 'active', label: 'Active', render: (row) => flag(row.active) },
                { key: 'defaultRecordTypeMapping', label: 'Default', render: (row) => flag(row.defaultRecordTypeMapping) },
                { key: 'master', label: 'Master', render: (row) => flag(row.master) }
              ],
              rows: describe.recordTypeInfos || []
            })
          },
          { id: 'raw', label: 'Raw JSON', render: () => jsonTree(describe, { expandDepth: 1 }) }
        ])
      );
    }

    replace(list, spinner('Loading objects…'));
    try {
      const global = await client.describeGlobal();
      objects = global.sobjects;
      renderList();
    } catch (error) {
      replace(list, errorBox(error));
    }

    return {
      el,
      show(params) {
        if (params?.sobject) openObject(params.sobject);
      }
    };
  }
};
