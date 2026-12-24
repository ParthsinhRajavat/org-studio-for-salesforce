// Workspace shell: org tabs, org banner, tool navigation and per-org tool instances.

import { h, replace, button, badge, spinner, errorBox, emptyState, openDialog, confirmWrite, toast, debounce } from '../lib/dom.js';
import { sendToBackground } from '../lib/sf-client.js';
import { loadOrgContext } from '../lib/org.js';
import { getSettings } from '../lib/storage.js';
import { TOOLS, toolById, loadTool } from './tools/index.js';
import { applyTheme, themeSwitch } from '../lib/theme.js';

const LOCAL = 'local';
const els = {
  orgTabs: document.getElementById('org-tabs'),
  banner: document.getElementById('org-banner'),
  sidebar: document.getElementById('sidebar'),
  host: document.getElementById('tool-host'),
  workTabs: document.getElementById('work-tabs'),
  settings: document.getElementById('open-settings'),
  themeHost: document.getElementById('theme-host'),
  globalSearch: document.getElementById('global-search'),
  globalSearchInput: document.getElementById('global-search-input')
};
let themeControl = null;

const state = {
  settings: null,
  orgs: [],              // [{ host, detected, context, status, error, workTabs, activeTab }]
  activeHost: LOCAL,
  local: { host: LOCAL, workTabs: [], activeTab: null },
  localToolChosen: false,
  instances: new Map()   // `${owner host}|${tab id}` -> { el, api }
};

// Work tabs: every org (and the no-org area) has its own list of open tool tabs, like editor tabs.
// These tools can be opened more than once (e.g. two SOQL queries side by side).
// Tools that can be open in several work tabs. SOQL is not here: it has its own query tabs inside.
const MULTI_TOOLS = ['anonymous-apex', 'rest', 'record', 'json', 'code-search'];
const NEW_TAB_TOOLS = ['soql', ...MULTI_TOOLS];

// Opens a fresh copy: another work tab, or for SOQL another query tab inside the SOQL Editor.
function openNew(toolId) {
  if (toolId === 'soql') openTool('soql', { newQuery: true });
  else openTool(toolId, null, { forceNew: true });
}
const MAX_TABS = 12;
let tabSeq = 0;

const ownerOf = (org) => org || state.local;
const activeTabOf = (owner) => owner.workTabs.find((tab) => tab.id === owner.activeTab) || null;
const activeToolOf = (owner) => activeTabOf(owner)?.toolId || null;

function addTab(owner, toolId, { params, forceNew = false } = {}) {
  const tool = toolById(toolId) || toolById('soql');
  let tab = forceNew ? null : owner.workTabs.find((entry) => entry.toolId === tool.id);
  if (!tab) {
    if (owner.workTabs.length >= MAX_TABS) {
      // Make room by closing the least recently used tab without unrun changes.
      const oldest = owner.workTabs.filter((entry) => !entry.dirty && entry.id !== owner.activeTab).sort((a, b) => a.used - b.used)[0];
      if (!oldest) {
        toast(`Up to ${MAX_TABS} tabs per org. Close one first.`, 'warn');
        return activeTabOf(owner);
      }
      const key = `${owner.host}|${oldest.id}`;
      state.instances.get(key)?.api.dispose?.();
      state.instances.delete(key);
      owner.workTabs.splice(owner.workTabs.indexOf(oldest), 1);
    }
    const same = owner.workTabs.filter((entry) => entry.toolId === tool.id).length;
    tab = { id: `t${++tabSeq}`, toolId: tool.id, number: same + 1, title: same ? `${tool.label} ${same + 1}` : tool.label, dirty: false, params: null };
    const index = owner.workTabs.findIndex((entry) => entry.id === owner.activeTab);
    owner.workTabs.splice(index >= 0 ? index + 1 : owner.workTabs.length, 0, tab);
  }
  tab.params = params || null;
  tab.used = Date.now();
  owner.activeTab = tab.id;
  return tab;
}

async function closeTab(owner, tabId) {
  await closeTabs(owner, [tabId]);
}

// Closes several tabs; asks once when any of them has changes that were not run or saved.
async function closeTabs(owner, tabIds) {
  const closing = owner.workTabs.filter((entry) => tabIds.includes(entry.id));
  if (!closing.length) return;
  const dirty = closing.filter((entry) => entry.dirty);
  if (dirty.length) {
    const ok = await openDialog({
      title: dirty.length === 1 ? 'Close tab?' : `Close ${closing.length} tabs?`,
      body: h('p', {}, dirty.length === 1
        ? `“${dirty[0].title}” has changes that were not run or saved. Close it anyway?`
        : `${dirty.length} of these tabs have changes that were not run or saved (${dirty.map((entry) => entry.title).join(', ')}). Close them anyway?`),
      actions: [{ label: 'Cancel', value: false }, { label: closing.length === 1 ? 'Close tab' : 'Close tabs', kind: 'danger', value: true }]
    });
    if (!ok) return;
  }
  const activeIndex = owner.workTabs.findIndex((entry) => entry.id === owner.activeTab);
  for (const tab of closing) {
    const key = `${owner.host}|${tab.id}`;
    state.instances.get(key)?.api.dispose?.();
    state.instances.delete(key);
  }
  const remaining = owner.workTabs.filter((entry) => !tabIds.includes(entry.id));
  if (!remaining.some((entry) => entry.id === owner.activeTab)) {
    // Next tab to the right of the old active one, else the nearest to its left.
    const after = owner.workTabs.slice(activeIndex + 1).find((entry) => !tabIds.includes(entry.id));
    const before = owner.workTabs.slice(0, Math.max(0, activeIndex)).reverse().find((entry) => !tabIds.includes(entry.id));
    owner.activeTab = (after || before)?.id || null;
  }
  owner.workTabs = remaining;
  if (owner === state.local && !owner.workTabs.length) state.localToolChosen = false;
  render();
}

// Right-click (or double-click) menu on a tab, like in code editors.
function tabContextMenu(owner, tab, x, y) {
  document.querySelector('.tab-menu')?.remove();
  const index = owner.workTabs.indexOf(tab);
  const ids = (list) => list.map((entry) => entry.id);
  const left = owner.workTabs.slice(0, index);
  const right = owner.workTabs.slice(index + 1);
  const others = owner.workTabs.filter((entry) => entry !== tab);
  const item = (label, hint, list, onPick) => h('button', {
    type: 'button', role: 'menuitem', class: 'tab-menu-item', disabled: list && !list.length,
    onClick: () => { menu.remove(); onPick(); }
  }, h('span', {}, label), hint ? h('span', { class: 'tab-menu-key' }, hint) : null);
  const tool = toolById(tab.toolId);
  const menu = h('div', { class: 'tab-menu tab-context', role: 'menu' },
    h('div', { class: 'tab-menu-title' }, tab.title),
    item('Close', 'middle-click', null, () => closeTabs(owner, [tab.id])),
    item('Close others', others.length ? String(others.length) : '', others, () => closeTabs(owner, ids(others))),
    item('Close tabs to the right', right.length ? String(right.length) : '', right, () => closeTabs(owner, ids(right))),
    item('Close tabs to the left', left.length ? String(left.length) : '', left, () => closeTabs(owner, ids(left))),
    item('Close all', String(owner.workTabs.length), null, () => closeTabs(owner, ids(owner.workTabs))),
    NEW_TAB_TOOLS.includes(tab.toolId) ? h('div', { class: 'tab-menu-sep' }) : null,
    NEW_TAB_TOOLS.includes(tab.toolId) ? item(tab.toolId === 'soql' ? 'New SOQL query' : `New ${tool.label} tab`, '', null, () => openNew(tab.toolId)) : null);
  document.body.append(menu);
  const box = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - box.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - box.height - 8))}px`;
  const away = (event) => {
    if (event.type === 'keydown' && event.key !== 'Escape') return;
    if (event.type !== 'keydown' && menu.contains(event.target)) return;
    menu.remove();
    document.removeEventListener('mousedown', away, true);
    document.removeEventListener('keydown', away, true);
  };
  // Listen right away (the opening mouse press is already over), in the capture phase:
  // editors handle Escape themselves, the menu must still close.
  document.addEventListener('mousedown', away, true);
  document.addEventListener('keydown', away, true);
}

// Mouse wheel moves a horizontal strip (tabs, orgs) left / right.
function wheelScrollsSideways(strip) {
  strip.addEventListener('wheel', (event) => {
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
    event.preventDefault();
    strip.scrollLeft += event.deltaY;
  }, { passive: false });
}

const orgByHost = (host) => state.orgs.find((org) => org.host === host) || null;

function kindTone(kind) {
  if (['Sandbox', 'Scratch'].includes(kind)) return 'success';
  if (kind === 'Production') return 'danger';
  return 'info';
}

function persistOpenOrgs() {
  sessionStorage.setItem('openOrgs', JSON.stringify(state.orgs.map((org) => org.host)));
}

function syncUrl() {
  const org = orgByHost(state.activeHost);
  const params = new URLSearchParams();
  if (org) params.set('host', org.host);
  const toolId = activeToolOf(ownerOf(org));
  if (toolId) params.set('tool', toolId);
  history.replaceState(null, '', `?${params}`);
}

async function detectedForHost(host) {
  const orgs = await sendToBackground({ type: 'list-orgs' });
  const match = orgs.find((org) => org.apiHost === host);
  if (match) return match;
  const detection = await sendToBackground({ type: 'detect-tab', url: `https://${host}/` });
  if (detection.org) return detection.org;
  throw new Error(detection.reason || `No session for ${host}.`);
}

async function openOrg(host, { activate = true, tool, params, detected } = {}) {
  let org = orgByHost(host);
  if (!org) {
    org = { host, detected: detected || null, context: null, status: 'loading', error: null, workTabs: [], activeTab: null };
    state.orgs.push(org);
    persistOpenOrgs();
    addTab(org, tool || 'soql', { params });
    loadOrg(org);
  } else if (tool) {
    addTab(org, tool, { params });
  }
  if (activate) {
    state.activeHost = host;
    render();
  }
  return org;
}

async function loadOrg(org, versionOverride) {
  org.status = 'loading';
  org.error = null;
  renderTabs();
  if (org.host === state.activeHost) render();
  try {
    org.detected = org.detected || await detectedForHost(org.host);
    org.context = await loadOrgContext(org.detected, state.settings, versionOverride);
    org.status = 'ready';
  } catch (error) {
    org.status = 'error';
    org.error = error;
  }
  if (orgByHost(org.host)) {
    renderTabs();
    if (org.host === state.activeHost) render();
  }
}

function closeOrg(host) {
  state.orgs = state.orgs.filter((org) => org.host !== host);
  for (const key of [...state.instances.keys()]) {
    if (key.startsWith(`${host}|`)) state.instances.delete(key);
  }
  persistOpenOrgs();
  if (state.activeHost === host) state.activeHost = state.orgs[0]?.host || LOCAL;
  render();
}

const orgName = (org) => org.detected?.myDomain || org.host.split('.')[0];
const orgKind = (org) => org.status === 'loading' ? 'loading…' : org.status === 'error' ? 'error' : org.context?.kind || org.detected?.kind || '…';

const SHORT_KIND = { 'Developer Edition': 'Dev Edition', Production: 'Production', Sandbox: 'Sandbox', Scratch: 'Scratch' };

// Orgs side by side as pills. Many orgs: the strip scrolls (mouse wheel too) and a list button appears.
function renderTabs() {
  const strip = h('div', { class: 'org-strip', role: 'tablist', 'aria-label': 'Open orgs' }, state.orgs.map((org) => {
    const kind = orgKind(org);
    const active = org.host === state.activeHost;
    return h('div', {
      class: `org-tab${active ? ' active' : ''} tone-${kindTone(kind)}`,
      role: 'tab',
      'aria-selected': String(active)
    },
    h('button', {
      type: 'button', class: 'org-tab-main', title: `${orgName(org)} · ${kind}\n${org.host}`,
      onClick: () => { state.activeHost = org.host; render(); },
      onAuxclick: (event) => { if (event.button === 1) closeOrg(org.host); }
    },
    h('span', { class: 'org-dot', 'aria-hidden': 'true' }),
    h('span', { class: 'org-tab-name' }, orgName(org)),
    h('span', { class: 'org-tab-kind' }, SHORT_KIND[kind] || kind)),
    h('button', { type: 'button', class: 'org-tab-close', title: 'Close this org', 'aria-label': `Close ${org.host}`, onClick: () => closeOrg(org.host) }, '✕'));
  }));
  const more = h('button', {
    type: 'button', class: 'org-more', hidden: true, title: 'All open orgs', 'aria-haspopup': 'menu',
    onClick: (event) => { event.stopPropagation(); orgMenu(event.currentTarget); }
  }, `▾ ${state.orgs.length}`);
  const add = h('button', { type: 'button', class: 'context-add', title: 'Open another org you are logged in to', onClick: chooseOrg }, state.orgs.length ? '＋' : '＋ Open an org');
  replace(els.orgTabs, strip, more, add);
  wheelScrollsSideways(strip);
  requestAnimationFrame(() => {
    more.hidden = strip.scrollWidth <= strip.clientWidth + 1;
    strip.querySelector('.org-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}

function orgMenu(anchor) {
  const existing = document.querySelector('.org-menu');
  existing?.remove();
  if (existing) return;
  const menu = h('div', { class: 'tab-menu org-menu', role: 'menu' },
    h('div', { class: 'tab-menu-title' }, state.orgs.length ? 'Open orgs' : 'No org open yet'),
    state.orgs.map((org) => h('div', { class: `org-menu-row tone-${kindTone(orgKind(org))}${org.host === state.activeHost ? ' active' : ''}` },
      h('button', {
        type: 'button', role: 'menuitem', class: 'org-menu-item', title: org.host,
        onClick: () => { menu.remove(); state.activeHost = org.host; render(); }
      },
      h('span', { class: 'org-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'org-menu-text' }, h('strong', {}, orgName(org)), h('span', { class: 'muted small' }, `${orgKind(org)} · ${org.host}`)),
      org.host === state.activeHost ? h('span', { class: 'org-menu-check', 'aria-label': 'current' }, '✓') : null),
      h('button', { type: 'button', class: 'org-menu-close', title: 'Close this org', 'aria-label': `Close ${org.host}`, onClick: () => { menu.remove(); closeOrg(org.host); } }, '✕'))),
    h('button', { type: 'button', role: 'menuitem', class: 'tab-menu-item org-menu-add', onClick: () => { menu.remove(); chooseOrg(); } }, '＋ Open another org'),
    h('div', { class: 'tab-menu-hint' }, 'Only orgs you are already logged in to in this browser can be opened.'));
  const box = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - 340))}px`;
  menu.style.top = `${box.bottom + 6}px`;
  document.body.append(menu);
  setTimeout(() => document.addEventListener('click', function away(event) {
    if (!menu.contains(event.target)) {
      menu.remove();
      document.removeEventListener('click', away);
    }
  }), 0);
}

function renderBanner(org) {
  if (!org) {
    els.banner.hidden = true;
    return;
  }
  els.banner.hidden = false;
  const context = org.context;
  const kind = context?.kind || org.detected?.kind || 'Unknown';
  els.banner.className = `org-banner tone-${kindTone(kind)}`;
  const versionSelect = context ? h('select', {
    class: 'input input-sm',
    'aria-label': 'API version',
    title: 'API version used for this org tab',
    onChange: (event) => {
      state.instances.forEach((_, key) => { if (key.startsWith(`${org.host}|`)) state.instances.delete(key); });
      loadOrg(org, event.target.value);
    }
  }, context.versions.slice().sort((a, b) => Number(b.version) - Number(a.version)).map((entry) => h('option', { value: entry.version, selected: entry.version === context.apiVersion }, `v${entry.version} · ${entry.label}`))) : null;
  replace(els.banner,
    h('span', {
      class: `badge badge-${kindTone(kind)}`,
      title: context?.isProduction
        ? `${kind} org. Before any create, update or delete you will see what changes and type PRODUCTION to confirm.`
        : `${kind} org. Before any create, update or delete you will see what changes and confirm it.`
    }, kind),
    h('strong', { class: 'banner-name', title: context?.label || org.host }, context?.label || org.host),
    h('span', { class: 'banner-meta', title: org.host }, org.host),
    context ? h('span', { class: 'banner-meta mono' }, context.orgId) : null,
    h('span', { class: 'spacer' }),
    versionSelect,
    button('↻', () => {
      org.detected = null;
      org.context?.client.clearCache();
      state.instances.forEach((_, key) => { if (key.startsWith(`${org.host}|`)) state.instances.delete(key); });
      loadOrg(org);
    }, { kind: 'ghost', title: 'Reconnect: re-read the browser session and reload org info' })
  );
}

const groupSlug = (group) => group.toLowerCase().replace(/[^a-z]+/g, '-');

function renderSidebar(org) {
  const groups = new Map();
  for (const tool of TOOLS) {
    if (tool.hidden) continue;
    if (!groups.has(tool.group)) groups.set(tool.group, []);
    groups.get(tool.group).push(tool);
  }
  const activeTool = activeToolOf(ownerOf(org));
  replace(els.sidebar, [...groups.entries()].map(([group, tools]) => h('div', { class: 'nav-group', dataset: { group: groupSlug(group) } },
    h('div', { class: 'nav-title' }, group),
    tools.map((tool) => h('button', {
      type: 'button',
      class: `nav-item${tool.id === activeTool ? ' active' : ''}`,
      disabled: tool.needsOrg && !org,
      title: tool.needsOrg && !org ? 'Open an org first' : tool.label,
      dataset: { tool: tool.id },
      title: tool.label,
      onClick: (event) => { if (event.ctrlKey || event.metaKey || event.shiftKey) openNew(tool.id); else openTool(tool.id); },
      onAuxclick: (event) => { if (event.button === 1) openNew(tool.id); }
    }, h('span', { class: `nav-icon tile-${groupSlug(group)}`, 'aria-hidden': 'true' }, tool.icon), h('span', { class: 'nav-label' }, tool.label)))
  )));
}

function makeContext(org, tool, tab) {
  const context = org?.context || null;
  return {
    org: context,
    client: context?.client || null,
    get settings() {
      return state.settings;
    },
    tool,
    tabNumber: tab.number,
    // Tools name their tab (e.g. "Account.soql") and mark unrun changes with a dot.
    setTitle: (title) => {
      if (title && tab.title !== title) {
        tab.title = title;
        renderWorkTabs();
      }
    },
    setDirty: (dirty) => {
      if (tab.dirty !== Boolean(dirty)) {
        tab.dirty = Boolean(dirty);
        renderWorkTabs();
      }
    },
    openTool: (toolId, params) => openTool(toolId, params),
    confirmWrite: (details, title) => confirmWrite({ org: context, details, title }),
    reloadSettings: async () => {
      state.settings = await getSettings();
      applyTheme(state.settings.theme);
      return state.settings;
    }
  };
}

// Keeps every tab of the active owner mounted (hidden when not active) so editors keep text, scroll and results.
async function showTab(org, tab) {
  const owner = ownerOf(org);
  const tool = toolById(tab.toolId) || toolById('soql');
  const key = `${owner.host}|${tab.id}`;
  let instance = state.instances.get(key);
  if (!instance) {
    if (!els.host.querySelector('.tool:not([hidden])')) replace(els.host, spinner(`Opening ${tool.label}…`));
    try {
      const definition = await loadTool(tool);
      const api = await definition.create(makeContext(tool.needsOrg ? org : null, tool, tab), tool.options || {});
      api.el.querySelector('.tool-header')?.prepend(h('span', { class: `icon-tile tile-${groupSlug(tool.group)}`, 'aria-hidden': 'true' }, tool.icon));
      instance = { el: h('div', { class: 'tool', dataset: { tool: tool.id, tab: tab.id } }, api.el), api };
      state.instances.set(key, instance);
    } catch (error) {
      replace(els.host, errorBox(error));
      return;
    }
  }
  // Ignore stale renders when the user switched meanwhile.
  if (ownerOf(orgByHost(state.activeHost)) !== owner || owner.activeTab !== tab.id) return;
  const mounted = owner.workTabs.map((entry) => state.instances.get(`${owner.host}|${entry.id}`)).filter(Boolean);
  for (const entry of mounted) entry.el.hidden = entry !== instance;
  replace(els.host, ...mounted.map((entry) => entry.el));
  const params = tab.params;
  tab.params = null;
  if (params) instance.api.show?.(params);
  else instance.api.onShow?.();
  syncGlobalSearch();
}

function openTool(toolId, params, { forceNew = false } = {}) {
  const tool = toolById(toolId);
  if (!tool) return;
  const org = orgByHost(state.activeHost);
  if (tool.needsOrg && !org) {
    toast('Open an org first.', 'warn');
    return;
  }
  if (!org) state.localToolChosen = true;
  addTab(ownerOf(org), tool.id, { params, forceNew: forceNew && MULTI_TOOLS.includes(tool.id) });
  render();
}

function newTabMenu(anchor) {
  document.querySelector('.tab-menu')?.remove();
  const org = orgByHost(state.activeHost);
  const choices = NEW_TAB_TOOLS.map(toolById).filter((tool) => tool && (!tool.needsOrg || org));
  const menu = h('div', { class: 'tab-menu', role: 'menu' },
    h('div', { class: 'tab-menu-title' }, 'Open new tab'),
    choices.map((tool) => h('button', {
      type: 'button',
      role: 'menuitem',
      class: 'tab-menu-item',
      onClick: () => {
        menu.remove();
        openNew(tool.id);
      }
    }, h('span', { class: `nav-icon tile-${groupSlug(tool.group)}`, 'aria-hidden': 'true' }, tool.icon), tool.id === 'soql' ? 'New SOQL query' : `New ${tool.label}`)),
    h('div', { class: 'tab-menu-hint' }, 'Tip: Ctrl+click or middle-click a menu item on the left to open it in a new tab.'));
  const box = anchor.getBoundingClientRect();
  menu.style.left = `${Math.min(box.left, window.innerWidth - 260)}px`;
  menu.style.top = `${box.bottom + 4}px`;
  document.body.append(menu);
  setTimeout(() => document.addEventListener('click', function away(event) {
    if (!menu.contains(event.target)) {
      menu.remove();
      document.removeEventListener('click', away);
    }
  }), 0);
}

let lastTabClick = {};

function renderWorkTabs() {
  const org = orgByHost(state.activeHost);
  const owner = ownerOf(org);
  const visible = Boolean(org) || state.localToolChosen;
  els.workTabs.hidden = !visible || !owner.workTabs.length;
  if (els.workTabs.hidden) return;
  replace(els.workTabs,
    owner.workTabs.map((tab) => {
      const tool = toolById(tab.toolId);
      const active = tab.id === owner.activeTab;
      return h('div', { class: `work-tab${active ? ' active' : ''}`, role: 'tab', 'aria-selected': String(active), title: tab.title },
        h('button', {
          type: 'button',
          class: 'work-tab-main',
          onClick: (event) => {
            // Two clicks on the same tab within 400 ms = double-click: open the tab menu.
            const now = Date.now();
            if (lastTabClick.id === tab.id && now - lastTabClick.time < 400) {
              lastTabClick = {};
              tabContextMenu(owner, tab, event.clientX, event.clientY);
              return;
            }
            lastTabClick = { id: tab.id, time: now };
            tab.used = now;
            if (owner.activeTab === tab.id) return;
            owner.activeTab = tab.id;
            render();
          },
          onAuxclick: (event) => { if (event.button === 1) closeTab(owner, tab.id); },
          onContextmenu: (event) => { event.preventDefault(); tabContextMenu(owner, tab, event.clientX, event.clientY); }
        }, h('span', { class: `work-tab-icon tile-${groupSlug(tool.group)}`, 'aria-hidden': 'true' }, tool.icon), h('span', { class: 'work-tab-title' }, tab.title)),
        h('button', {
          type: 'button',
          class: `work-tab-close${tab.dirty ? ' dirty' : ''}`,
          title: tab.dirty ? 'Changes not run or saved · Close' : 'Close tab',
          'aria-label': `Close ${tab.title}`,
          onClick: () => closeTab(owner, tab.id)
        }));
    }),
    h('button', { type: 'button', class: 'work-tab-add', title: 'Open a new tab', 'aria-label': 'Open a new tab', onClick: (event) => newTabMenu(event.currentTarget) }, '＋'));
  els.workTabs.querySelector('.work-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function renderLanding() {
  const list = h('div', { class: 'landing-orgs' }, spinner('Looking for logged-in orgs…'));
  replace(els.host, h('div', { class: 'landing' },
    h('h1', {}, 'Org Studio for Salesforce'),
    h('p', { class: 'muted' }, 'Uses your existing Salesforce browser login. Pick an org below, or use the local utilities on the left.'),
    list));
  sendToBackground({ type: 'list-orgs' }).then((orgs) => {
    if (!orgs.length) {
      replace(list, h('div', { class: 'info-box' }, 'No logged-in Salesforce org found. Log in to an org in this browser, then click Refresh.'), button('Refresh', renderLanding));
      return;
    }
    replace(list, orgs.map((org) => button(h('span', {}, h('strong', {}, org.myDomain), ' ', h('span', { class: 'muted small' }, `${org.apiHost} · ${org.kind}`)),
      () => openOrg(org.apiHost, { detected: org }), { kind: 'secondary' })));
  }).catch((error) => replace(list, errorBox(error)));
}

function activeCodeSearch() {
  const owner = ownerOf(orgByHost(state.activeHost));
  const tab = activeTabOf(owner);
  return tab?.toolId === 'code-search' ? state.instances.get(`${owner.host}|${tab.id}`) || null : null;
}

// Shows the open search in the top bar while the Code Search tab is in front.
function syncGlobalSearch() {
  if (document.activeElement === els.globalSearchInput) return;
  const instance = activeCodeSearch();
  els.globalSearchInput.value = instance?.api.query?.() || '';
}

function render() {
  renderTabs();
  const org = orgByHost(state.activeHost);
  renderBanner(org);
  els.globalSearch.hidden = !org;
  syncGlobalSearch();
  renderSidebar(org);
  renderWorkTabs();
  syncUrl();
  const owner = ownerOf(org);
  const tab = activeTabOf(owner);
  if (!org) {
    if (state.localToolChosen && tab) showTab(null, tab);
    else renderLanding();
    return;
  }
  if (!tab) {
    replace(els.host, emptyState('No tab open. Pick a tool on the left or press ＋.'));
    return;
  }
  const tool = toolById(tab.toolId);
  if (tool && !tool.needsOrg) {
    showTab(org, tab);
    return;
  }
  if (org.status === 'loading') {
    replace(els.host, spinner(`Connecting to ${org.host}…`));
    return;
  }
  if (org.status === 'error') {
    replace(els.host, h('div', { class: 'stack' }, errorBox(org.error),
      h('p', { class: 'muted' }, 'Make sure you are logged in to this org in the same browser profile, then reconnect.'),
      button('Reconnect', () => { org.detected = null; loadOrg(org); }, { kind: 'primary' })));
    return;
  }
  showTab(org, tab);
}

async function chooseOrg() {
  let orgs;
  try {
    orgs = await sendToBackground({ type: 'list-orgs' });
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  const available = orgs.filter((org) => !orgByHost(org.apiHost));
  let chosen = null;
  let closeDialog = () => {};
  const body = available.length
    ? h('div', { class: 'stack' }, available.map((org) => h('button', {
      type: 'button',
      class: 'btn btn-secondary org-choice',
      onClick: () => {
        chosen = org;
        closeDialog();
      }
    }, h('strong', {}, org.myDomain), h('span', { class: 'muted small' }, ` ${org.apiHost} · ${org.kind}`))))
    : h('div', { class: 'info-box' }, orgs.length ? 'All logged-in orgs are already open.' : 'No logged-in Salesforce org found in this browser.');
  await openDialog({
    title: 'Open another org',
    body,
    actions: [{ label: 'Close', value: null }],
    onOpen: ({ buttons }) => {
      closeDialog = () => buttons[0].btn.click();
    }
  });
  if (chosen) openOrg(chosen.apiHost, { detected: chosen });
}

async function init() {
  state.settings = await getSettings();
  applyTheme(state.settings.theme);
  chrome.storage.onChanged.addListener(async (changes) => {
    if (changes.settings) {
      state.settings = await getSettings();
      applyTheme(state.settings.theme);
      themeControl?.sync(state.settings.theme);
    }
  });
  themeControl = themeSwitch(state.settings.theme);
  els.themeHost.append(themeControl);
  els.settings.addEventListener('click', () => {
    state.localToolChosen = true;
    openTool('settings');
  });

  // The search bar at the top is the only search input: it drives the Code Search tab.
  // Enter opens (or reuses) that tab; while it is open, results update as you type.
  els.globalSearch.addEventListener('submit', (event) => {
    event.preventDefault();
    openTool('code-search', { query: els.globalSearchInput.value.trim(), autoOpen: true });
  });
  const liveSearch = debounce(() => {
    const instance = activeCodeSearch();
    instance?.api.show({ query: els.globalSearchInput.value.trim(), autoOpen: false });
  }, 300);
  els.globalSearchInput.addEventListener('input', liveSearch);
  els.globalSearchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') els.globalSearchInput.blur();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || els.globalSearch.hidden) return;
    const target = event.target;
    if (target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault();
    els.globalSearchInput.focus();
  });

  // Left menu: shown or hidden with the handle on its edge (like Salesforce Setup); remembered.
  const sidebarToggle = document.getElementById('toggle-sidebar');
  const setSidebar = (collapsed) => {
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
    sidebarToggle.title = collapsed ? 'Show menu (Ctrl+B)' : 'Hide menu (Ctrl+B)';
    sidebarToggle.setAttribute('aria-label', collapsed ? 'Show menu' : 'Hide menu');
    localStorage.setItem('orgStudio.sidebarCollapsed', collapsed ? '1' : '0');
  };
  setSidebar(localStorage.getItem('orgStudio.sidebarCollapsed') === '1');
  sidebarToggle.addEventListener('click', () => setSidebar(!document.body.classList.contains('sidebar-collapsed')));
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'b' || event.shiftKey || event.altKey) return;
    if (event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault();
    setSidebar(!document.body.classList.contains('sidebar-collapsed'));
  });

  wheelScrollsSideways(els.workTabs);
  window.addEventListener('resize', debounce(renderTabs, 150));

  const params = new URLSearchParams(location.search);
  const host = params.get('host');
  const tool = params.get('tool');
  const toolParams = {};
  for (const name of ['recordId', 'query', 'sobject', 'path']) {
    if (params.get(name)) toolParams[name] = params.get(name);
  }
  const reopened = JSON.parse(sessionStorage.getItem('openOrgs') || '[]').filter((value) => typeof value === 'string');
  for (const previous of reopened) {
    if (previous !== host) await openOrg(previous, { activate: false });
  }
  if (host) {
    const definition = toolById(tool);
    await openOrg(host, { tool: definition ? definition.id : 'soql', params: Object.keys(toolParams).length ? toolParams : null });
  } else {
    if (tool && toolById(tool) && !toolById(tool).needsOrg) {
      addTab(state.local, tool);
      state.localToolChosen = true;
    }
    if (state.orgs.length && !state.localToolChosen) state.activeHost = state.orgs[0].host;
    render();
  }
}

init();
