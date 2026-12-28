// Settings and local data management (history, saved items, backup/restore, clearing).

import { h, replace, button, toast, download, timestampForFile, formatBytes, keyValueTable, openDialog, errorBox } from '../../lib/dom.js';
import { getSettings, saveSettings, storageSummary, exportAll, importAll, clearKeys, clearQueryTabs, STORAGE_KEYS, DEFAULT_SETTINGS } from '../../lib/storage.js';
import { toolHeader } from './common.js';

async function confirmClear(what) {
  return (await openDialog({
    title: 'Delete local data',
    body: h('p', {}, `Delete ${what}? This only affects data stored by this extension in this browser.`),
    actions: [{ label: 'Cancel', value: false }, { label: 'Delete', kind: 'danger', value: true }]
  })) === true;
}

export default {
  async create(ctx) {
    const form = h('div', { class: 'panel stack' });
    const data = h('div', { class: 'panel stack' });

    const el = h('div', { class: 'stack' },
      toolHeader('Settings & Data', 'Stored only in this browser profile'),
      h('div', { class: 'grid-2' }, form, data),
      h('div', { class: 'panel stack' },
        h('h2', {}, 'Security'),
        h('ul', {},
          h('li', {}, 'Uses your existing Salesforce browser login. No passwords, no Connected App, no OAuth tokens are stored.'),
          h('li', {}, 'The Salesforce session is read by the background worker only when a request is made, kept in memory for that request, and sent only to the same org’s API host.'),
          h('li', {}, 'No backend, no analytics, no third-party services. Everything runs inside this extension.'),
          h('li', {}, 'Stored locally: these settings, query/request history (can be switched off), saved items, and your open tabs per org: SOQL query tabs and work tabs with the text typed in them (can be switched off; never results).'),
          h('li', {}, 'Every non-GET REST call asks for confirmation; production-like orgs require typing PRODUCTION.')))
    );

    async function renderForm() {
      const settings = await getSettings();
      const apiVersion = h('input', { type: 'text', class: 'input input-mono', value: settings.apiVersion, 'aria-label': 'Default API version', placeholder: 'latest or e.g. 62.0' });
      const pageSize = h('input', { type: 'number', class: 'input', min: 10, max: 2000, value: String(settings.pageSize), 'aria-label': 'SOQL rows per page' });
      const historyLimit = h('input', { type: 'number', class: 'input', min: 0, max: 500, value: String(settings.historyLimit), 'aria-label': 'History entries kept' });
      const maxExport = h('input', { type: 'number', class: 'input', min: 100, max: 500000, value: String(settings.maxExportRecords), 'aria-label': 'Maximum records per export' });
      const saveHistory = h('input', { type: 'checkbox', checked: settings.saveHistory });
      const rememberTabs = h('input', { type: 'checkbox', checked: settings.rememberQueryTabs });
      const theme = h('select', { class: 'input', 'aria-label': 'Theme' }, ['system', 'light', 'dark'].map((value) => h('option', { value, selected: value === settings.theme }, value)));
      replace(form,
        h('h2', {}, 'Settings'),
        h('label', { class: 'field' }, 'Default API version (“latest” = newest the org supports)', apiVersion),
        h('label', { class: 'field' }, 'SOQL rows per page', pageSize),
        h('label', { class: 'field' }, 'Maximum records per export', maxExport),
        h('label', { class: 'check' }, saveHistory, 'Save query and request history'),
        h('label', { class: 'field' }, 'History entries kept per type', historyLimit),
        h('label', { class: 'check', title: 'Work tabs, SOQL query tabs and the text typed in them (Anonymous Apex, REST, JSON). Never results. Each org has its own tabs.' }, rememberTabs, 'Reopen my tabs (per org) after closing the workspace'),
        h('label', { class: 'field' }, 'Theme', theme),
        h('div', { class: 'row' },
          button('Save settings', async () => {
            await saveSettings({
              apiVersion: apiVersion.value.trim() || 'latest',
              pageSize: pageSize.value,
              historyLimit: historyLimit.value,
              maxExportRecords: maxExport.value,
              saveHistory: saveHistory.checked,
              rememberQueryTabs: rememberTabs.checked,
              theme: theme.value
            });
            // Load the new settings first, so open tools stop saving tabs before the stores are cleared.
            await ctx.reloadSettings?.();
            // Switched off: forget the remembered tabs right away.
            if (!rememberTabs.checked) await clearQueryTabs();
            toast('Settings saved. API version changes apply to newly opened org tabs.', 'success');
            renderForm();
          }, { kind: 'primary' }),
          button('Reset to defaults', async () => {
            await saveSettings({ ...DEFAULT_SETTINGS });
            await ctx.reloadSettings?.();
            toast('Settings reset.', 'success');
            renderForm();
          }, { kind: 'ghost' }))
      );
    }

    async function renderData() {
      const summary = await storageSummary();
      const fileInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files[0];
        if (!file) return;
        try {
          const backup = JSON.parse(await file.text());
          const confirmed = await openDialog({
            title: 'Import backup',
            body: h('p', {}, 'Each part in the backup (settings, SOQL/REST history, saved queries/requests) replaces the current one. Parts the backup does not contain stay as they are. Continue?'),
            actions: [{ label: 'Cancel', value: false }, { label: 'Import', kind: 'primary', value: true }]
          });
          if (!confirmed) return;
          await importAll(backup);
          await ctx.reloadSettings?.();
          toast('Backup imported.', 'success');
          renderForm();
          renderData();
        } catch (error) {
          toast(`Import failed: ${error.message}`, 'error', 6000);
        } finally {
          fileInput.value = '';
        }
      });
      const clearButton = (label, keys, what) => button(label, async () => {
        if (!(await confirmClear(what))) return;
        await clearKeys(keys);
        toast(`Deleted ${what}.`, 'success');
        renderData();
      }, { kind: 'secondary' });
      replace(data,
        h('h2', {}, 'Local data'),
        keyValueTable([
          ['SOQL history', String(summary.soqlHistory)],
          ['Saved queries', String(summary.soqlSaved)],
          ['REST history', String(summary.restHistory)],
          ['Saved requests', String(summary.restSaved)],
          ['Remembered open tabs', `${summary.queryTabOrgs} org${summary.queryTabOrgs === 1 ? '' : 's'}`],
          ['Org aliases', String(summary.orgAliases)],
          ['Storage used', formatBytes(summary.bytes)]
        ]),
        h('div', { class: 'row' },
          button('Export backup', async () => {
            download(`org-studio-backup_${timestampForFile()}.json`, JSON.stringify(await exportAll(), null, 2), 'application/json');
          }, { kind: 'primary' }),
          button('Import backup…', () => fileInput.click()),
          fileInput),
        h('div', { class: 'row' },
          clearButton('Clear SOQL history', [STORAGE_KEYS.soqlHistory], 'SOQL history'),
          clearButton('Clear REST history', [STORAGE_KEYS.restHistory], 'REST history'),
          clearButton('Delete saved queries', [STORAGE_KEYS.soqlSaved], 'saved queries'),
          clearButton('Delete saved requests', [STORAGE_KEYS.restSaved], 'saved requests'),
          clearButton('Delete org aliases', [STORAGE_KEYS.orgAliases], 'org aliases'),
          button('Forget open tabs', async () => {
            if (!(await confirmClear('the remembered work tabs and SOQL query tabs of every org'))) return;
            await clearQueryTabs();
            toast('Remembered tabs deleted. Tabs open now are saved again when you change them.', 'success');
            renderData();
          }, { kind: 'secondary' })),
        h('div', { class: 'row' }, button('Delete everything', async () => {
          if (!(await confirmClear('all settings, history and saved items'))) return;
          await chrome.storage.local.clear();
          await ctx.reloadSettings?.();
          toast('All local data deleted.', 'success');
          renderForm();
          renderData();
        }, { kind: 'danger' }))
      );
    }

    try {
      await Promise.all([renderForm(), renderData()]);
    } catch (error) {
      replace(form, errorBox(error));
    }
    return { el, onShow: () => renderData() };
  }
};
