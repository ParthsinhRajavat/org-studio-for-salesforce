// Org information: connection, Organization record, current user and API versions.

import { h, replace, spinner, errorBox, dataTable, keyValueTable, formatDateTime, badge, tabs, button } from '../../lib/dom.js';
import { toolHeader, valueNode, setupLink } from './common.js';

export default {
  async create(ctx) {
    const { client, org } = ctx;
    const body = h('div', { class: 'stack' }, spinner('Loading org information…'));
    const el = h('div', { class: 'stack' },
      toolHeader('Org Info', org.label, button('Refresh', () => load(), { kind: 'ghost' })),
      body
    );

    async function organizationRows() {
      const describe = await client.describe('Organization');
      const fields = describe.fields.filter((field) => field.type !== 'address' && field.type !== 'location').map((field) => field.name);
      const result = await client.query(`SELECT ${fields.join(', ')} FROM Organization LIMIT 1`);
      const record = result.records[0] || {};
      const labels = new Map(describe.fields.map((field) => [field.name, field.label]));
      return fields.map((name) => ({ label: labels.get(name), name, value: record[name] }));
    }

    async function currentUser() {
      const info = await client.get('/services/oauth2/userinfo');
      let user = null;
      try {
        const result = await client.query(`SELECT Id, Name, Username, Email, Profile.Name, UserRole.Name, LanguageLocaleKey, TimeZoneSidKey, UserType, LastLoginDate FROM User WHERE Id = '${info.user_id}'`);
        user = result.records[0];
      } catch {
        // userinfo alone is enough when the User query is not allowed.
      }
      return { info, user };
    }

    async function load() {
      replace(body, spinner('Loading org information…'));
      const [orgRows, userData, limitsData] = await Promise.allSettled([organizationRows(), currentUser(), client.limits()]);
      const latest = org.versions.slice().sort((a, b) => Number(b.version) - Number(a.version))[0];
      const connection = keyValueTable([
        ['Org type', badge(org.kind, org.isProduction ? 'danger' : 'success')],
        ['Organization name', org.organization?.Name],
        ['Org Id', h('span', { class: 'mono' }, org.orgId)],
        ['My Domain', org.myDomain],
        ['API host', h('span', { class: 'mono' }, org.host)],
        ['Instance', org.organization?.InstanceName],
        ['Edition', org.organization?.OrganizationType],
        ['Sandbox', org.organization ? String(org.organization.IsSandbox) : null],
        ['Namespace', org.organization?.NamespacePrefix],
        ['Trial expires', formatDateTime(org.organization?.TrialExpirationDate)],
        ['API version in use', `v${org.apiVersion}${latest ? ` (latest available: v${latest.version} ${latest.label})` : ''}`],
        ['Setup', setupLink(org, '/lightning/setup/SetupOneHome/home', 'Open Setup ↗')],
        ['API requests today', limitsData.status === 'fulfilled' && limitsData.value.DailyApiRequests
          ? `${limitsData.value.DailyApiRequests.Max - limitsData.value.DailyApiRequests.Remaining} used of ${limitsData.value.DailyApiRequests.Max}`
          : null]
      ]);
      const userPanel = () => {
        if (userData.status === 'rejected') return errorBox(userData.reason);
        const { info, user } = userData.value;
        return keyValueTable([
          ['Name', user?.Name || info.name],
          ['Username', info.preferred_username],
          ['Email', user?.Email || info.email],
          ['User Id', h('span', { class: 'mono' }, info.user_id)],
          ['Profile', user?.Profile?.Name],
          ['Role', user?.UserRole?.Name],
          ['User type', user?.UserType || info.user_type],
          ['Language / locale', `${user?.LanguageLocaleKey || info.language || ''} / ${info.locale || ''}`],
          ['Time zone', user?.TimeZoneSidKey || info.zoneinfo],
          ['Last login', formatDateTime(user?.LastLoginDate)]
        ]);
      };
      replace(body,
        h('div', { class: 'panel' }, connection),
        tabs([
          {
            id: 'organization',
            label: 'Organization record',
            render: () => (orgRows.status === 'fulfilled'
              ? dataTable({
                columns: [
                  { key: 'label', label: 'Field' },
                  { key: 'name', label: 'API name', render: (row) => h('span', { class: 'mono small' }, row.name) },
                  { key: 'value', label: 'Value', render: (row) => valueNode(row.value, ctx, { linkIds: false }), sortValue: (row) => String(row.value ?? '') }
                ],
                rows: orgRows.value,
                pageSize: 1000,
                filterPlaceholder: 'Filter fields…'
              })
              : errorBox(orgRows.reason))
          },
          { id: 'user', label: 'Current user', render: userPanel },
          {
            id: 'versions',
            label: `API versions (${org.versions.length})`,
            render: () => dataTable({
              columns: [
                { key: 'version', label: 'Version', sortValue: (row) => Number(row.version), render: (row) => (row.version === org.apiVersion ? h('strong', {}, `${row.version} (in use)`) : row.version) },
                { key: 'label', label: 'Release' },
                { key: 'url', label: 'URL', render: (row) => h('span', { class: 'mono small' }, row.url) }
              ],
              rows: org.versions.slice().sort((a, b) => Number(b.version) - Number(a.version))
            })
          }
        ])
      );
    }

    await load();
    return { el };
  }
};
