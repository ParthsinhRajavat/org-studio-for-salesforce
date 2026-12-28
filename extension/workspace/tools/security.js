// Profiles and Permission Sets Explorer: system, object and field permissions, and assignments.

import { h, replace, spinner, errorBox, emptyState, dataTable, keyValueTable, formatDateTime, badge, tabs } from '../../lib/dom.js';
import { isSafeApiName } from '../../lib/soql.js';
import { toolHeader, flag, select, objectPicker, latestOnlyView } from './common.js';

export default {
  async create(ctx) {
    const { client } = ctx;
    const tableHost = h('div', { class: 'stack' }, spinner('Loading profiles and permission sets…'));
    const detail = h('div', { class: 'stack' }, emptyState('Select a profile or permission set.'));
    const detailView = latestOnlyView(detail);
    let items = [];
    let kindFilter = 'all';
    let systemPermissionFields = null;

    const table = dataTable({
      columns: [
        { key: 'display', label: 'Name' },
        { key: 'kind', label: 'Kind', render: (row) => badge(row.kind, row.kind === 'Profile' ? 'info' : row.kind === 'Permission Set Group' ? 'warn' : 'neutral') },
        { key: 'license', label: 'License' },
        { key: 'NamespacePrefix', label: 'Namespace' }
      ],
      rows: [],
      onRowClick: (row) => openItem(row),
      filterPlaceholder: 'Filter by name…'
    });

    const el = h('div', { class: 'stack' },
      toolHeader('Profiles & Permission Sets', 'Read-only permission browser'),
      h('div', { class: 'row' }, select([['all', 'Profiles and permission sets'], ['Profile', 'Profiles only'], ['Permission Set', 'Permission sets only'], ['Permission Set Group', 'Permission set groups only']], {
        label: 'Kind',
        onChange: (value) => {
          kindFilter = value;
          renderTable();
        }
      })),
      h('div', { class: 'split-list' }, tableHost, detail)
    );

    function renderTable() {
      table.setRows(kindFilter === 'all' ? items : items.filter((item) => item.kind === kindFilter));
    }

    async function systemPermissions(id) {
      if (!systemPermissionFields) {
        const describe = await client.describe('PermissionSet');
        systemPermissionFields = describe.fields.filter((field) => field.name.startsWith('Permissions') && field.type === 'boolean').map((field) => ({ name: field.name, label: field.label }));
      }
      // Read the whole record instead of SELECT-ing every Permissions* field: recent API versions have
      // several hundred of them, which can push a SOQL GET over the URL length limit.
      const record = await client.get(`${client.base}/sobjects/PermissionSet/${encodeURIComponent(id)}`) || {};
      return systemPermissionFields.map((field) => ({ ...field, enabled: Boolean(record[field.name]) }));
    }

    async function openItem(item) {
      const draw = detailView.start();
      draw(spinner(`Loading ${item.display}…`));
      try {
        const [permissions, objectPerms, assignments] = await Promise.all([
          systemPermissions(item.Id),
          client.queryAllPages(`SELECT SobjectType, PermissionsRead, PermissionsCreate, PermissionsEdit, PermissionsDelete, PermissionsViewAllRecords, PermissionsModifyAllRecords FROM ObjectPermissions WHERE ParentId = '${item.Id}' ORDER BY SobjectType`, { maxRecords: 10000 }),
          client.query(`SELECT Id, Assignee.Name, Assignee.Username, Assignee.IsActive FROM PermissionSetAssignment WHERE PermissionSetId = '${item.Id}' ORDER BY Assignee.Name LIMIT 2000`)
        ]);
        const enabled = permissions.filter((permission) => permission.enabled);
        const fieldHost = h('div', { class: 'stack' }, emptyState('Pick an object to see field permissions.'));
        const fieldPicker = await objectPicker(client, { onPick: (name) => fieldPermissions(item.Id, name, fieldHost) });
        draw(h('div', { class: 'panel stack' },
          h('div', { class: 'row' }, h('h2', {}, item.display), badge(item.kind, 'info')),
          keyValueTable([
            ['API name', item.Name],
            ['License', item.license],
            ['Description', item.Description],
            ['Custom', item.IsCustom ? 'Yes' : 'No'],
            ['Last modified', formatDateTime(item.LastModifiedDate)],
            ['Id', h('span', { class: 'mono' }, item.Id)]
          ]),
          tabs([
            {
              id: 'system',
              label: `System permissions (${enabled.length} on)`,
              render: () => dataTable({
                columns: [
                  { key: 'label', label: 'Permission' },
                  { key: 'name', label: 'API name', render: (row) => h('span', { class: 'mono small' }, row.name) },
                  { key: 'enabled', label: 'Enabled', render: (row) => flag(row.enabled), sortValue: (row) => (row.enabled ? 1 : 0) }
                ],
                rows: enabled.concat(permissions.filter((permission) => !permission.enabled)),
                filterPlaceholder: 'Filter permissions…'
              })
            },
            {
              id: 'objects',
              label: `Object permissions (${objectPerms.records.length})`,
              render: () => dataTable({
                columns: [
                  { key: 'SobjectType', label: 'Object', render: (row) => h('span', { class: 'mono' }, row.SobjectType) },
                  ...[['PermissionsRead', 'Read'], ['PermissionsCreate', 'Create'], ['PermissionsEdit', 'Edit'], ['PermissionsDelete', 'Delete'], ['PermissionsViewAllRecords', 'View all'], ['PermissionsModifyAllRecords', 'Modify all']]
                    .map(([key, label]) => ({ key, label, render: (row) => flag(row[key]), sortValue: (row) => (row[key] ? 1 : 0) }))
                ],
                rows: objectPerms.records,
                filterPlaceholder: 'Filter objects…'
              })
            },
            { id: 'fields', label: 'Field permissions', render: () => h('div', { class: 'stack' }, fieldPicker, fieldHost) },
            {
              id: 'assignments',
              label: `Assigned users (${assignments.totalSize > assignments.records.length ? `first ${assignments.records.length} of ${assignments.totalSize}` : assignments.totalSize})`,
              render: () => dataTable({
                columns: [
                  { key: 'name', label: 'User', sortValue: (row) => row.Assignee?.Name, render: (row) => row.Assignee?.Name || '' },
                  { key: 'username', label: 'Username', sortValue: (row) => row.Assignee?.Username, render: (row) => h('span', { class: 'mono small' }, row.Assignee?.Username || '') },
                  { key: 'active', label: 'Active', render: (row) => flag(row.Assignee?.IsActive) }
                ],
                rows: assignments.records,
                filterPlaceholder: 'Filter users…'
              })
            }
          ])
        ));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    async function fieldPermissions(parentId, objectName, host) {
      if (!isSafeApiName(objectName)) {
        replace(host, errorBox(new Error('Enter a valid object API name.')));
        return;
      }
      replace(host, spinner(`Field permissions on ${objectName}…`));
      try {
        const result = await client.queryAllPages(`SELECT Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId = '${parentId}' AND SobjectType = '${objectName}' ORDER BY Field`, { maxRecords: 5000 });
        replace(host, result.records.length ? dataTable({
          columns: [
            { key: 'Field', label: 'Field', render: (row) => h('span', { class: 'mono' }, row.Field) },
            { key: 'PermissionsRead', label: 'Read', render: (row) => flag(row.PermissionsRead), sortValue: (row) => (row.PermissionsRead ? 1 : 0) },
            { key: 'PermissionsEdit', label: 'Edit', render: (row) => flag(row.PermissionsEdit), sortValue: (row) => (row.PermissionsEdit ? 1 : 0) }
          ],
          rows: result.records,
          filterPlaceholder: 'Filter fields…'
        }) : emptyState(`No field permissions on ${objectName} (fields not granted, or not permissionable).`));
      } catch (error) {
        replace(host, errorBox(error));
      }
    }

    function kindOf(record) {
      if (record.IsOwnedByProfile) return 'Profile';
      if (record.Type === 'Group') return 'Permission Set Group';
      return 'Permission Set';
    }

    async function loadItems() {
      try {
        return await client.queryAllPages('SELECT Id, Name, Label, Type, IsOwnedByProfile, IsCustom, Profile.Name, License.Name, NamespacePrefix, Description, LastModifiedDate FROM PermissionSet ORDER BY IsOwnedByProfile DESC, Label', { maxRecords: 20000 });
      } catch {
        // The Type field is missing in older API versions.
        return client.queryAllPages('SELECT Id, Name, Label, IsOwnedByProfile, IsCustom, Profile.Name, License.Name, NamespacePrefix, Description, LastModifiedDate FROM PermissionSet ORDER BY IsOwnedByProfile DESC, Label', { maxRecords: 20000 });
      }
    }

    try {
      const result = await loadItems();
      items = result.records.map((record) => ({
        ...record,
        kind: kindOf(record),
        display: record.IsOwnedByProfile ? (record.Profile?.Name || record.Label) : record.Label,
        license: record.License?.Name || ''
      }));
      replace(tableHost, table);
      renderTable();
    } catch (error) {
      replace(tableHost, errorBox(error));
    }

    return { el };
  }
};
