// Where Is This Used: pick a component (Apex class, trigger, custom field, custom object, flow, LWC,
// Aura, Visualforce, custom label, static resource) and see what uses it and what it uses.
// Source: the org's own Tooling API object MetadataComponentDependency (Salesforce's dependency list).
// Read-only. Code text that Salesforce does not track (dynamic SOQL, strings) is covered by Code Search.

import { h, replace, button, spinner, errorBox, emptyState, dataTable, badge, tabs } from '../../lib/dom.js';
import { parseApiName, parseFieldReference, isCustomName, quote, idList, dependencyQuery, dependencyRows, countByType, pickByNamespace, MAX_DEPENDENCIES } from '../../lib/dependencies.js';
import { toolHeader, select, latestOnlyView, recordUrl } from './common.js';

// Friendly names for the Salesforce type names in the answer; unknown types are shown as they come.
const TYPE_LABELS = {
  ApexClass: 'Apex Class', ApexTrigger: 'Apex Trigger', ApexPage: 'Visualforce Page', ApexComponent: 'Visualforce Component',
  LightningComponentBundle: 'Lightning Web Component', AuraDefinitionBundle: 'Aura Component', CustomField: 'Custom Field',
  CustomObject: 'Custom Object', ValidationRule: 'Validation Rule', Flow: 'Flow', FlexiPage: 'Lightning Page', Layout: 'Page Layout',
  CustomLabel: 'Custom Label', StaticResource: 'Static Resource', WorkflowRule: 'Workflow Rule', EmailTemplate: 'Email Template',
  QuickActionDefinition: 'Quick Action', WebLink: 'Button or Link', CustomTab: 'Tab', PermissionSet: 'Permission Set'
};
const typeLabel = (type) => TYPE_LABELS[type] || type;

const CODE_TYPES = new Set(['ApexClass', 'ApexTrigger', 'ApexPage', 'ApexComponent', 'LightningComponentBundle', 'AuraDefinitionBundle']);

// list: names for the suggestions; find(name): the Salesforce Ids of that component.
const KINDS = [
  { id: 'ApexClass', label: 'Apex Class', placeholder: 'InvoiceService', list: { soql: 'SELECT Name FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name', field: 'Name' },
    find: (client, name) => byName(client, 'ApexClass', 'Name', name) },
  { id: 'ApexTrigger', label: 'Apex Trigger', placeholder: 'CaseTrigger', list: { soql: 'SELECT Name FROM ApexTrigger WHERE NamespacePrefix = null ORDER BY Name', field: 'Name' },
    find: (client, name) => byName(client, 'ApexTrigger', 'Name', name) },
  { id: 'CustomField', label: 'Custom Field', placeholder: 'Account.Invoice_Status__c', fieldList: true,
    find: (client, name) => findCustomField(client, name) },
  { id: 'CustomObject', label: 'Custom Object', placeholder: 'Invoice__c', list: { describe: true },
    find: (client, name) => findCustomObject(client, name) },
  { id: 'Flow', label: 'Flow', placeholder: 'Case_Router', list: { soql: 'SELECT ApiName FROM FlowDefinitionView WHERE NamespacePrefix = null ORDER BY ApiName', field: 'ApiName' },
    find: (client, name) => findFlow(client, name) },
  { id: 'LightningComponentBundle', label: 'Lightning Web Component', placeholder: 'invoiceButton', list: { soql: 'SELECT DeveloperName FROM LightningComponentBundle WHERE NamespacePrefix = null ORDER BY DeveloperName', field: 'DeveloperName', tooling: true },
    find: (client, name) => byName(client, 'LightningComponentBundle', 'DeveloperName', name, { tooling: true }) },
  { id: 'AuraDefinitionBundle', label: 'Aura Component', placeholder: 'invoiceCard', list: { soql: 'SELECT DeveloperName FROM AuraDefinitionBundle WHERE NamespacePrefix = null ORDER BY DeveloperName', field: 'DeveloperName', tooling: true },
    find: (client, name) => byName(client, 'AuraDefinitionBundle', 'DeveloperName', name, { tooling: true }) },
  { id: 'ApexPage', label: 'Visualforce Page', placeholder: 'InvoicePdf', list: { soql: 'SELECT Name FROM ApexPage WHERE NamespacePrefix = null ORDER BY Name', field: 'Name' },
    find: (client, name) => byName(client, 'ApexPage', 'Name', name) },
  { id: 'ApexComponent', label: 'Visualforce Component', placeholder: 'invoiceHeader', list: { soql: 'SELECT Name FROM ApexComponent WHERE NamespacePrefix = null ORDER BY Name', field: 'Name' },
    find: (client, name) => byName(client, 'ApexComponent', 'Name', name) },
  { id: 'CustomLabel', label: 'Custom Label', placeholder: 'Invoice_Sent', list: { soql: 'SELECT Name FROM ExternalString WHERE NamespacePrefix = null ORDER BY Name', field: 'Name', tooling: true },
    find: (client, name) => byName(client, 'ExternalString', 'Name', name, { tooling: true }) },
  { id: 'StaticResource', label: 'Static Resource', placeholder: 'invoiceStyles', list: { soql: 'SELECT Name FROM StaticResource WHERE NamespacePrefix = null ORDER BY Name', field: 'Name' },
    find: (client, name) => byName(client, 'StaticResource', 'Name', name) }
];
const KIND_BY_ID = Object.fromEntries(KINDS.map((kind) => [kind.id, kind]));

class LookupError extends Error {}

// "ns__Name" typed for a namespaced component: Name = 'Name' AND NamespacePrefix = 'ns'.
function splitNamespace(name) {
  const match = String(name).match(/^([a-zA-Z][a-zA-Z0-9]*)__([a-zA-Z]\w*)$/);
  return match && !/__/.test(match[2]) ? { namespace: match[1], name: match[2] } : { namespace: null, name: String(name) };
}

async function byName(client, entity, field, typed, { tooling = false } = {}) {
  const { namespace, name } = splitNamespace(typed);
  const soql = `SELECT Id, ${field}, NamespacePrefix FROM ${entity} WHERE ${field} = ${quote(name)}`;
  const result = tooling ? await client.tooling(soql) : await client.query(soql);
  const records = pickByNamespace(result.records, namespace);
  if (!records.length) throw new LookupError(`No ${entity} named “${typed}” found in this org.`);
  return records.map((record) => record.Id);
}

async function customObjectIds(client, objectName) {
  const { namespace, developerName, suffix } = parseApiName(objectName);
  const result = await client.tooling(`SELECT Id, DeveloperName, NamespacePrefix FROM CustomObject WHERE DeveloperName = ${quote(developerName)}`);
  // Invoice__c and Invoice__mdt share the DeveloperName "Invoice"; the describe key prefix is not available
  // here, so all of them are looked up and the note says so.
  const records = pickByNamespace(result.records, namespace);
  return { ids: records.map((record) => record.Id), suffix };
}

async function findCustomObject(client, name) {
  if (!isCustomName(name)) {
    throw new LookupError(`“${name}” is a standard object. Salesforce's dependency list only tracks custom objects; use “Search code” below to find it in code.`);
  }
  const { ids } = await customObjectIds(client, name);
  if (!ids.length) throw new LookupError(`No custom object named “${name}” found in this org.`);
  return ids;
}

async function findCustomField(client, typed) {
  const reference = parseFieldReference(typed);
  if (!reference) throw new LookupError('Type the field as Object.Field, for example Account.Invoice_Status__c.');
  if (!isCustomName(reference.field)) {
    throw new LookupError(`“${reference.field}” is a standard field. Salesforce's dependency list only tracks custom fields; use “Search code” below to find it in code.`);
  }
  const field = parseApiName(reference.field);
  // TableEnumOrId is the object name for standard objects and the CustomObject Id for custom objects.
  const tables = isCustomName(reference.object) ? (await customObjectIds(client, reference.object)).ids : [reference.object];
  if (!tables.length) throw new LookupError(`No custom object named “${reference.object}” found in this org.`);
  const tableList = tables.map((table) => quote(table)).join(', ');
  const result = await client.tooling(`SELECT Id, DeveloperName, NamespacePrefix, TableEnumOrId FROM CustomField WHERE DeveloperName = ${quote(field.developerName)} AND TableEnumOrId IN (${tableList})`);
  const records = pickByNamespace(result.records, field.namespace);
  if (!records.length) throw new LookupError(`No custom field ${typed} found in this org.`);
  return records.map((record) => record.Id);
}

// Dependencies point at flow versions, so every version of the flow is looked up.
async function findFlow(client, typed) {
  const { namespace, name } = splitNamespace(typed);
  const definitions = pickByNamespace((await client.tooling(`SELECT Id, DeveloperName, NamespacePrefix FROM FlowDefinition WHERE DeveloperName = ${quote(name)}`)).records, namespace);
  if (!definitions.length) throw new LookupError(`No flow named “${typed}” found in this org.`);
  const versions = await client.queryAllPages(`SELECT Id FROM Flow WHERE DefinitionId IN (${idList(definitions.map((record) => record.Id))})`, { tooling: true, maxRecords: 2000 });
  return [...definitions.map((record) => record.Id), ...versions.records.map((record) => record.Id)];
}

export default {
  async create(ctx) {
    const { client, org } = ctx;
    let kind = KINDS[0];
    let lastName = '';
    const listCache = new Map();
    let fieldObject = '';

    const listId = `dep-names-${Math.random().toString(36).slice(2)}`;
    const datalist = h('datalist', { id: listId });
    const nameInput = h('input', { type: 'text', class: 'input input-mono', list: listId, placeholder: kind.placeholder, 'aria-label': 'Component name', autocomplete: 'off' });
    const kindSelect = select(KINDS.map((entry) => [entry.id, entry.label]), {
      value: kind.id,
      label: 'Component type',
      className: 'input',
      onChange: (value) => {
        kind = KIND_BY_ID[value];
        nameInput.placeholder = kind.placeholder;
        nameInput.value = '';
        fieldObject = '';
        fillSuggestions();
      }
    });
    const resultHost = h('div', { class: 'stack' }, emptyState('Pick a type, type a name and press Find usage.'));
    const view = latestOnlyView(resultHost);

    async function fillSuggestions() {
      const current = kind;
      replace(datalist);
      if (current.fieldList) return fillFieldSuggestions();
      try {
        if (!listCache.has(current.id)) {
          listCache.set(current.id, (async () => {
            if (current.list.describe) {
              const global = await client.describeGlobal();
              return global.sobjects.filter((sobject) => sobject.custom).map((sobject) => sobject.name);
            }
            const result = await client.queryAllPages(current.list.soql, { tooling: Boolean(current.list.tooling), maxRecords: 20000 });
            return result.records.map((record) => record[current.list.field]);
          })().catch((error) => {
            listCache.delete(current.id);
            throw error;
          }));
        }
        const names = await listCache.get(current.id);
        if (kind === current) replace(datalist, names.map((name) => h('option', { value: name })));
      } catch {
        // Suggestions are optional: typed names still work.
      }
    }

    // Custom fields: once "Object." is typed, suggest that object's custom fields.
    async function fillFieldSuggestions() {
      const objectName = nameInput.value.split('.')[0].trim();
      if (!nameInput.value.includes('.') || !objectName || objectName === fieldObject) return;
      fieldObject = objectName;
      try {
        const describe = await client.describe(objectName);
        if (kind.fieldList && fieldObject === objectName) {
          replace(datalist, describe.fields.filter((field) => field.custom).map((field) => h('option', { value: `${describe.name}.${field.name}` }, field.label)));
        }
      } catch {
        // Unknown object: no suggestions.
      }
    }
    nameInput.addEventListener('input', () => {
      if (kind.fieldList) fillFieldSuggestions();
    });
    nameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') run();
    });

    async function queryDependencies(ids, direction) {
      try {
        return (await client.tooling(dependencyQuery(ids, direction))).records;
      } catch (error) {
        // If IN is not accepted for this filter, ask one Id at a time (max 25).
        if (ids.length < 2 || error.errorCode !== 'MALFORMED_QUERY') throw error;
        const records = [];
        for (const id of ids.slice(0, 25)) records.push(...(await client.tooling(dependencyQuery([id], direction))).records);
        return records;
      }
    }

    async function run() {
      const typed = nameInput.value.trim();
      if (!typed) {
        nameInput.focus();
        return;
      }
      lastName = typed;
      const current = kind;
      const draw = view.start();
      draw(spinner(`Looking up ${current.label} ${typed}…`));
      try {
        const ids = await current.find(client, typed);
        const [usedByRecords, usesRecords] = await Promise.all([queryDependencies(ids, 'usedBy'), queryDependencies(ids, 'uses')]);
        draw(renderResult(current, typed, ids, dependencyRows(usedByRecords, 'usedBy', ids), dependencyRows(usesRecords, 'uses', ids),
          usedByRecords.length >= MAX_DEPENDENCIES || usesRecords.length >= MAX_DEPENDENCIES));
      } catch (error) {
        draw(h('div', { class: 'stack' },
          error instanceof LookupError ? h('div', { class: 'info-box' }, error.message) : errorBox(error),
          searchCodeBox(typed)));
      }
    }

    function codeSearchQuery(typed) {
      const field = parseFieldReference(typed);
      return field ? field.field : typed;
    }

    function searchCodeBox(typed) {
      return h('div', { class: 'row' },
        button(`Search code for “${codeSearchQuery(typed)}”`, () => ctx.openTool('code-search', { query: codeSearchQuery(typed), autoOpen: false }), { kind: 'ghost', title: 'Finds the name as text in Apex, triggers, LWC, Aura and Visualforce (also dynamic SOQL and strings)' }));
    }

    function table(rows, direction) {
      if (!rows.length) return emptyState(direction === 'uses' ? 'Salesforce lists nothing that this component uses.' : 'Salesforce lists nothing that uses this component.');
      return h('div', { class: 'stack' },
        h('div', { class: 'dep-types' }, countByType(rows).map(([type, count]) => badge(`${typeLabel(type)} ${count}`, 'neutral'))),
        dataTable({
          columns: [
            { key: 'type', label: 'Type', sortValue: (row) => typeLabel(row.type), render: (row) => typeLabel(row.type) },
            { key: 'name', label: 'Name', render: (row) => h('span', { class: 'mono' }, row.namespace ? `${row.namespace}__${row.name}` : row.name) },
            {
              key: 'open', label: '', sortValue: () => '',
              render: (row) => h('span', { class: 'row nowrap' },
                h('a', { href: recordUrl(org, row.id), target: '_blank', rel: 'noopener noreferrer', title: 'Open in Salesforce Setup' }, 'Open ↗'),
                CODE_TYPES.has(row.type) ? h('a', {
                  href: '#',
                  title: 'Open in Code Search',
                  onClick: (event) => {
                    event.preventDefault();
                    ctx.openTool('code-search', { query: row.name, autoOpen: true });
                  }
                }, 'Code') : null)
            }
          ],
          rows,
          filterPlaceholder: 'Filter…'
        }));
    }

    function renderResult(current, typed, ids, usedBy, uses, capped) {
      return h('div', { class: 'panel stack' },
        h('div', { class: 'row' },
          h('h2', { class: 'mono' }, typed),
          badge(current.label, 'neutral'),
          badge(usedBy.length ? `Used by ${usedBy.length}` : 'Not used by anything listed', usedBy.length ? 'info' : 'success'),
          h('span', { class: 'spacer' }),
          searchCodeBox(typed)),
        capped ? h('div', { class: 'warn-box' }, `Salesforce returned the maximum of ${MAX_DEPENDENCIES} rows; the list may be incomplete.`) : null,
        ids.length > 1 && current.id === 'CustomObject' ? h('div', { class: 'muted small' }, 'Several objects share this name (for example __c and __mdt); all are included.') : null,
        tabs([
          { id: 'usedBy', label: `Used by (${usedBy.length})`, render: () => table(usedBy, 'usedBy') },
          { id: 'uses', label: `Uses (${uses.length})`, render: () => table(uses, 'uses') }
        ]),
        h('div', { class: 'info-box small' },
          'From Salesforce\'s own dependency list. It does not show standard fields and objects, names built at run time (dynamic SOQL, strings), reports, or some other metadata types. Before deleting, also use “Search code”.'));
    }

    const el = h('div', { class: 'stack' },
      toolHeader('Where Is This Used', 'Read-only: what uses a component, and what it uses'),
      h('div', { class: 'row' }, kindSelect, nameInput, datalist, button('Find usage', () => run(), { kind: 'primary' })),
      resultHost);

    fillSuggestions();

    return {
      el,
      // Opened from another tool with { type, name }.
      show(params = {}) {
        if (params.type && KIND_BY_ID[params.type]) {
          kind = KIND_BY_ID[params.type];
          kindSelect.value = kind.id;
          nameInput.placeholder = kind.placeholder;
          fillSuggestions();
        }
        if (typeof params.name === 'string' && params.name && params.name !== lastName) {
          nameInput.value = params.name;
          run();
        }
      }
    };
  }
};
