// Record Viewer (by Id) and Record Lookup (search an object by its name field).

import { h, replace, button, spinner, errorBox, emptyState, dataTable, jsonTree, tabs, copyText, badge } from '../../lib/dom.js';
import { isValidId } from '../../lib/salesforce-hosts.js';
import { escapeSoqlLike, isSafeApiName } from '../../lib/soql.js';
import { stripAttributes } from '../../lib/records.js';
import { toolHeader, check, valueNode, objectPicker, recordUrl, latestOnlyView } from './common.js';

export default {
  async create(ctx) {
    const { client, org } = ctx;
    const idInput = h('input', { type: 'text', class: 'input input-mono', placeholder: '15 or 18 character record Id', 'aria-label': 'Record Id', size: 24 });
    const searchInput = h('input', { type: 'text', class: 'input', placeholder: 'Name contains…', 'aria-label': 'Search text' });
    const output = h('div', { class: 'stack' }, emptyState('Enter a record Id, or search an object by name.'));
    // Only the newest view/search may draw (two quick clicks must not show the older answer).
    const outputView = latestOnlyView(output);
    let lookupObject = '';
    const picker = await objectPicker(client, {
      placeholder: 'Object, e.g. Account',
      onPick: (name) => {
        lookupObject = name;
        search();
      }
    });
    picker.querySelector('.btn').textContent = 'Search';
    picker.insertBefore(searchInput, picker.querySelector('.btn'));
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        lookupObject = picker.input.value.trim();
        search();
      }
    });
    idInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') view(idInput.value.trim());
    });

    const el = h('div', { class: 'stack' },
      toolHeader('Record Viewer', 'View any record by Id or find it by name'),
      h('div', { class: 'panel stack' },
        h('div', { class: 'row' }, h('strong', {}, 'Record Id'), idInput, button('View', () => view(idInput.value.trim()), { kind: 'primary' })),
        h('div', { class: 'row' }, h('strong', {}, 'Lookup'), picker)
      ),
      output
    );

    let shownId = '';
    async function view(id) {
      shownId = isValidId(id) ? id : '';
      const draw = outputView.start();
      if (!isValidId(id)) {
        draw(errorBox(new Error('Not a valid 15 or 18 character Salesforce Id.')));
        return;
      }
      idInput.value = id;
      draw(spinner('Loading record…'));
      try {
        const sobject = await client.objectForId(id);
        if (!sobject) {
          throw new Error(`No object with key prefix ${id.slice(0, 3)} is available to you (it may be a Tooling or setup entity).`);
        }
        const [record, describe] = await Promise.all([
          client.get(`${client.base}/sobjects/${sobject.name}/${id}`),
          client.describe(sobject.name)
        ]);
        if (!draw.isCurrent()) return;
        renderRecord(record, describe);
      } catch (error) {
        draw(errorBox(error));
      }
    }

    function renderRecord(record, describe) {
      const fieldsByName = new Map(describe.fields.map((field) => [field.name, field]));
      const nameField = describe.fields.find((field) => field.nameField)?.name;
      const rows = Object.entries(record)
        .filter(([name]) => name !== 'attributes')
        .map(([name, value]) => {
          const field = fieldsByName.get(name);
          return {
            label: field?.label || name,
            name,
            type: field ? `${field.type}${field.referenceTo?.length ? ` → ${field.referenceTo.join(', ')}` : ''}` : '',
            value,
            text: value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
          };
        });
      let hideEmpty = false;
      const table = dataTable({
        columns: [
          { key: 'label', label: 'Label' },
          { key: 'name', label: 'API Name', render: (row) => h('span', { class: 'mono' }, row.name) },
          { key: 'type', label: 'Type', render: (row) => h('span', { class: 'muted small' }, row.type) },
          { key: 'text', label: 'Value', render: (row) => valueNode(row.value, ctx) }
        ],
        rows,
        filterPlaceholder: 'Filter fields or values…',
        pageSize: 1000,
        toolbar: [check('Hide empty', {
          onChange: (checked) => {
            hideEmpty = checked;
            table.setRows(hideEmpty ? rows.filter((row) => row.text !== '') : rows);
          }
        })]
      });
      replace(output,
        h('div', { class: 'panel' },
          h('div', { class: 'row' },
            badge(describe.label, 'info'),
            h('strong', {}, nameField ? String(record[nameField] ?? '') : ''),
            h('span', { class: 'mono muted' }, record.Id),
            h('span', { class: 'spacer' }),
            h('a', { class: 'btn btn-secondary', href: recordUrl(org, record.Id, describe.name), title: 'Open this record in Lightning Experience', target: '_blank', rel: 'noopener noreferrer' }, 'Open in Salesforce ↗'),
            button('Copy JSON', () => copyText(JSON.stringify(stripAttributes(record), null, 2)), { kind: 'ghost' }),
            button('Query in SOQL', () => ctx.openTool('soql', { query: `SELECT FIELDS(ALL) FROM ${describe.name} WHERE Id = '${record.Id}' LIMIT 1` }), { kind: 'ghost' }),
            button('Refresh', () => view(record.Id), { kind: 'ghost' })
          )
        ),
        tabs([
          { id: 'fields', label: `Fields (${rows.length})`, render: () => table },
          { id: 'json', label: 'JSON', render: () => jsonTree(stripAttributes(record), { expandDepth: 1 }) }
        ])
      );
    }

    async function search() {
      const draw = outputView.start();
      const objectName = lookupObject || picker.input.value.trim();
      const text = searchInput.value.trim();
      // A 15-character word (e.g. "Internationally") also passes the Id format check, so treat the text
      // as an Id only when it is a checked 18-character Id or its key prefix belongs to a known object.
      if (isValidId(text) && /\d/.test(text) && (text.length === 18 || await client.objectForId(text).catch(() => null))) {
        view(text);
        return;
      }
      if (!isSafeApiName(objectName)) {
        draw(errorBox(new Error('Enter a valid object API name.')));
        return;
      }
      draw(spinner('Searching…'));
      try {
        const describe = await client.describe(objectName);
        const nameField = describe.fields.find((field) => field.nameField);
        if (!nameField) throw new Error(`${objectName} has no name field to search on.`);
        const where = text ? ` WHERE ${nameField.name} LIKE '%${escapeSoqlLike(text)}%'` : '';
        const soql = `SELECT Id, ${nameField.name}, CreatedDate, LastModifiedDate FROM ${describe.name}${where} ORDER BY ${nameField.sortable ? nameField.name : 'Id'} LIMIT 200`;
        const result = await client.query(soql);
        if (!result.records.length) {
          draw(emptyState('No records found.'));
          return;
        }
        draw(h('div', { class: 'panel stack' },
          h('div', { class: 'muted small mono' }, soql),
          dataTable({
            columns: [
              { key: 'Id', label: 'Id', render: (row) => valueNode(row.Id, ctx) },
              { key: nameField.name, label: nameField.label },
              { key: 'CreatedDate', label: 'Created' },
              { key: 'LastModifiedDate', label: 'Last modified' }
            ],
            rows: result.records,
            onRowClick: (row) => view(row.Id)
          })));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    // Reopened tab: shows the record that was open last time (read again from Salesforce).
    if (typeof ctx.savedState?.recordId === 'string' && isValidId(ctx.savedState.recordId)) view(ctx.savedState.recordId);

    return {
      el,
      getState: () => (shownId ? { recordId: shownId } : null),
      show(params) {
        if (params?.recordId) view(params.recordId);
      }
    };
  }
};
