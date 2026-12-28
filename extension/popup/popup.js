// Toolbar popup: detects the org of the active tab and opens the workspace.

import { h, replace, button, badge, spinner, errorBox } from '../lib/dom.js';
import { sendToBackground } from '../lib/sf-client.js';
import { getSettings, getOrgAliases, orgIdKey } from '../lib/storage.js';
import { applyTheme, themeSwitch } from '../lib/theme.js';

const main = document.getElementById('popup-main');

function openWorkspace(params = {}) {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
  chrome.tabs.create({ url: chrome.runtime.getURL(`workspace/workspace.html?${query}`) });
  window.close();
}

function kindBadge(kind) {
  const tone = ['Sandbox', 'Scratch'].includes(kind) ? 'success' : kind === 'Production' ? 'danger' : 'info';
  return badge(kind, tone);
}

async function activeTabUrl() {
  // ?url= lets automated tests point the popup at a page; normal use reads the active tab.
  // Only an https address is accepted; it is only used to detect the org (no request goes to it).
  const override = new URLSearchParams(location.search).get('url');
  if (override && /^https:\/\/[^\s]+$/i.test(override)) return override;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.url || '';
}

async function render() {
  replace(main, spinner('Detecting Salesforce org…'));
  try {
    const settings = await getSettings();
    const aliases = await getOrgAliases().catch(() => ({}));
    const aliasOf = (org) => aliases[orgIdKey(org.orgId)] || '';
    applyTheme(settings.theme);
    const url = await activeTabUrl();
    const [detection, orgs] = await Promise.all([
      sendToBackground({ type: 'detect-tab', url }),
      sendToBackground({ type: 'list-orgs' })
    ]);
    const content = [];
    if (detection.org) {
      const org = detection.org;
      content.push(h('section', { class: 'popup-org', 'aria-label': 'Current org' },
        h('div', { class: 'row' }, h('span', { class: 'org-name' }, aliasOf(org) || org.myDomain), kindBadge(org.kind)),
        h('div', { class: 'muted small' }, aliasOf(org) ? `${org.myDomain} · ${org.apiHost}` : org.apiHost),
        h('div', { class: 'muted small' }, `Org Id ${org.orgId}`)
      ));
      const actions = h('div', { class: 'popup-actions' },
        button('Open Workspace', () => openWorkspace({ host: org.apiHost }), { kind: 'primary' }),
        button('SOQL', () => openWorkspace({ host: org.apiHost, tool: 'soql' })),
        button('REST', () => openWorkspace({ host: org.apiHost, tool: 'rest' })),
        button('Objects', () => openWorkspace({ host: org.apiHost, tool: 'objects' })),
        button('Limits', () => openWorkspace({ host: org.apiHost, tool: 'limits' }))
      );
      if (detection.recordId) {
        actions.prepend(button(`Inspect record ${detection.recordId}`, () => openWorkspace({ host: org.apiHost, tool: 'record', recordId: detection.recordId }), { kind: 'primary' }));
      }
      content.push(actions);
    } else {
      content.push(h('div', { class: 'info-box' }, detection.reason || 'No Salesforce org detected in this tab.'));
    }
    const others = orgs.filter((org) => org.orgId !== detection.org?.orgId);
    if (others.length) {
      content.push(h('h2', {}, detection.org ? 'Other logged-in orgs' : 'Logged-in orgs'));
      content.push(h('div', { class: 'popup-orgs' }, others.map((org) => button(
        h('span', { title: org.apiHost }, aliasOf(org) ? `${aliasOf(org)} (${org.myDomain})` : org.myDomain),
        () => openWorkspace({ host: org.apiHost }),
        { kind: 'ghost' }
      ))));
    }
    content.push(h('div', { class: 'popup-foot' }, button('Workspace (no org)', () => openWorkspace({ tool: 'json' }), { kind: 'ghost' }), themeSwitch(settings.theme, { compact: true })));
    replace(main, content);
  } catch (error) {
    replace(main, errorBox(error));
  }
}

render();
