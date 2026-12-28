// Workspace shell: org tabs, org banner, tool navigation and per-org tool instances.

import { h, replace, button, badge, spinner, errorBox, emptyState, openDialog, confirmWrite, toast, debounce, makeReorderable, moveItem, popupMenu, copyText } from '../lib/dom.js';
import { sendToBackground } from '../lib/sf-client.js';
import { loadOrgContext } from '../lib/org.js';
import { getSettings, getWorkTabs, saveWorkTabs, getOrgAliases, setOrgAlias, orgIdKey, sanitizeAlias, MAX_ALIAS_LENGTH } from '../lib/storage.js';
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
  aliases: {},           // Org Id (15 chars) -> short name chosen by the user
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

// ---- Open work tabs come back per org after the workspace is closed (like the SOQL query tabs) ----
// Saved: which tools, their order, the active one, and each tool's getState() (typed text only).
// Restored once per org when it has loaded; a tool opens (and calls Salesforce) only when its tab is shown.
const rememberTabs = () => state.settings?.rememberQueryTabs !== false;
const workTabTimers = new Map();

function workTabsEntry(org) {
  const tabs = org.workTabs.map((tab) => {
    const instance = state.instances.get(`${org.host}|${tab.id}`);
    let tabState = null;
    try {
      tabState = instance ? instance.api.getState?.() ?? null : tab.savedState ?? null;
    } catch {
      tabState = null; // a tool failing to report its text must not stop saving the others
    }
    return { tool: tab.toolId, title: tab.title, state: tabState };
  });
  return { tabs, active: Math.max(0, org.workTabs.findIndex((tab) => tab.id === org.activeTab)) };
}

function saveWorkTabsNow(org) {
  clearTimeout(workTabTimers.get(org.host));
  workTabTimers.delete(org.host);
  const orgId = org.context?.orgId;
  if (!rememberTabs() || !org.tabsRestored || org.closed || !orgId) return;
  saveWorkTabs(orgId, workTabsEntry(org)).catch(() => {});
}

function saveWorkTabsSoon(org) {
  if (!org || !org.tabsRestored) return;
  clearTimeout(workTabTimers.get(org.host));
  workTabTimers.set(org.host, setTimeout(() => saveWorkTabsNow(org), 400));
}

// Puts the remembered tabs back. Tabs opened while the org was loading (from the popup or the page
// address) are kept: they take the place of a remembered tab of the same tool, or are added at the end.
// A default SOQL tab nobody asked for is dropped when the remembered tabs do not include SOQL.
async function restoreWorkTabs(org) {
  org.tabsRestored = true;
  if (!rememberTabs() || !org.context?.orgId) return;
  let saved = null;
  try {
    saved = await getWorkTabs(org.context.orgId);
  } catch {
    return;
  }
  const remembered = (saved?.tabs || []).filter((entry) => toolById(entry.tool));
  if (!remembered.length) return;
  const current = [...org.workTabs];
  const startedActive = current.find((tab) => tab.id === org.activeTab);
  // Remembered tabs count as older than anything opened in this session (in their left-to-right order),
  // so the 12-tab limit closes an untouched remembered tab first, never the tab just opened or shown.
  const restored = remembered.slice(0, MAX_TABS).map((entry, index) => ({
    id: `t${++tabSeq}`, toolId: toolById(entry.tool).id, number: 1, title: toolById(entry.tool).label,
    dirty: false, params: null, used: index + 1, savedState: entry.state || null, savedTitle: entry.title || ''
  }));
  const savedActive = restored[saved.active] || restored[0];
  for (const tab of current) {
    const sameTool = restored.findIndex((entry) => entry.toolId === tab.toolId && !entry.replaced);
    const multi = MULTI_TOOLS.includes(tab.toolId);
    if (sameTool >= 0 && (!multi || !tab.params)) {
      // Keep the open tab (its tool may already be showing); it takes the remembered text when it has no other job.
      if (!tab.params && !state.instances.has(`${org.host}|${tab.id}`)) tab.savedState = restored[sameTool].savedState;
      tab.replaced = true;
      if (savedActive === restored[sameTool]) restored.savedActiveTab = tab;
      restored[sameTool] = tab;
    } else if (!tab.implicit) {
      restored.push(tab);
    }
  }
  // Over the limit: drop remembered tabs (from the right, never the remembered active one) before any tab
  // opened in this session, so a tab asked for on purpose (popup, record Id) is never the one cut off.
  const kept = restored.filter((tab) => tab && tab.id);
  while (kept.length > MAX_TABS) {
    const dropAt = kept.findLastIndex((tab) => !current.includes(tab) && tab !== savedActive);
    if (dropAt < 0) break;
    kept.splice(dropAt, 1);
  }
  const tabs = kept.slice(0, MAX_TABS);
  for (const tab of tabs) delete tab.replaced;
  // Numbers per tool ("Anonymous Apex 2") follow the new order.
  const counts = new Map();
  for (const tab of tabs) {
    const number = (counts.get(tab.toolId) || 0) + 1;
    counts.set(tab.toolId, number);
    tab.number = number;
    // Tab names as they were (tools name their tab when they open, e.g. "anonymous.apex", "Account.soql").
    if (!state.instances.has(`${org.host}|${tab.id}`)) tab.title = tab.savedTitle || (number > 1 ? `${toolById(tab.toolId).label} ${number}` : toolById(tab.toolId).label);
    delete tab.savedTitle;
  }
  for (const tab of current) {
    if (!tabs.includes(tab)) {
      state.instances.get(`${org.host}|${tab.id}`)?.api.dispose?.();
      state.instances.delete(`${org.host}|${tab.id}`);
    }
  }
  org.workTabs = tabs;
  // A tab asked for on purpose (popup button, record Id, page address) stays in front; else the remembered one.
  const keepStarted = startedActive && !startedActive.implicit && tabs.includes(startedActive);
  org.activeTab = (keepStarted ? startedActive : (restored.savedActiveTab || savedActive))?.id || tabs[0]?.id || null;
  if (!tabs.some((tab) => tab.id === org.activeTab)) org.activeTab = tabs[0]?.id || null;
  const active = tabs.find((tab) => tab.id === org.activeTab);
  if (active) active.used = Date.now();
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
    const first = addTab(org, tool || 'soql', { params });
    if (first) first.implicit = !tool && !params;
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
  // Only the newest load of this org may finish (reconnect / version change clicked twice).
  const loadId = (org.loadSeq || 0) + 1;
  org.loadSeq = loadId;
  org.status = 'loading';
  org.error = null;
  renderTabs();
  if (org.host === state.activeHost) render();
  try {
    const detected = org.detected || await detectedForHost(org.host);
    const context = await loadOrgContext(detected, state.settings, versionOverride);
    if (org.loadSeq !== loadId) return;
    org.detected = detected;
    org.context = context;
    if (!org.tabsRestored) {
      await restoreWorkTabs(org);
      if (org.loadSeq !== loadId) return;
    }
    org.status = 'ready';
  } catch (error) {
    if (org.loadSeq !== loadId) return;
    org.status = 'error';
    org.error = error;
  }
  if (orgByHost(org.host)) {
    renderTabs();
    if (org.host === state.activeHost) render();
  }
}

// Asks before throwing away tabs with text that was not run or saved. Returns true when it is fine to go on.
async function confirmDiscardOrgTabs(org, action) {
  const dirty = org.workTabs.filter((tab) => tab.dirty);
  if (!dirty.length) return true;
  return Boolean(await openDialog({
    title: `${action}?`,
    body: h('p', {}, `${dirty.length === 1 ? `“${dirty[0].title}” has` : `${dirty.length} tabs have`} changes that were not run or saved (${dirty.map((tab) => tab.title).join(', ')}). They will be lost. Continue?`),
    actions: [{ label: 'Cancel', value: false }, { label: action, kind: 'danger', value: true }]
  }));
}

// Stops and removes every tool of an org (timers included); tabs stay and reopen empty.
function disposeOrgTools(org) {
  for (const [key, instance] of [...state.instances.entries()]) {
    if (!key.startsWith(`${org.host}|`)) continue;
    instance.api.dispose?.();
    state.instances.delete(key);
  }
  for (const tab of org.workTabs) tab.dirty = false;
}

async function closeOrg(host) {
  const closing = orgByHost(host);
  if (!closing) return;
  if (!(await confirmDiscardOrgTabs(closing, 'Close org'))) return;
  // Its tabs are remembered as they are now, for the next time this org is opened.
  saveWorkTabsNow(closing);
  closing.closed = true;
  closing.loadSeq = (closing.loadSeq || 0) + 1;
  disposeOrgTools(closing);
  state.orgs = state.orgs.filter((org) => org.host !== host);
  persistOpenOrgs();
  if (state.activeHost === host) state.activeHost = state.orgs[0]?.host || LOCAL;
  render();
}

// Org names: the user's alias when set (per Org Id), else the My Domain name.
const orgIdOf = (org) => orgIdKey(org.context?.orgId || org.detected?.orgId);
const defaultOrgName = (org) => org.detected?.myDomain || org.host.split('.')[0];
const aliasOf = (org) => state.aliases[orgIdOf(org)] || '';
const aliasForId = (orgId) => state.aliases[orgIdKey(orgId)] || '';
const orgName = (org) => aliasOf(org) || defaultOrgName(org);

// Set or clear the alias of an org. Empty = back to the default name.
async function renameOrg(org) {
  if (!orgIdOf(org)) {
    toast('Wait until the org has loaded, then rename it.', 'warn');
    return;
  }
  const current = aliasOf(org);
  const input = h('input', {
    type: 'text', class: 'input', value: current, maxlength: MAX_ALIAS_LENGTH,
    placeholder: `e.g. ${aliasExample(orgKind(org))}`, 'aria-label': 'Org alias'
  });
  const result = await openDialog({
    title: 'Org alias',
    body: h('div', { class: 'stack' },
      h('label', { class: 'field' }, `Short name for ${defaultOrgName(org)} (${orgKind(org)})`, input),
      h('div', { class: 'hint' }, `Shown on the org pill, the banner and the org lists. Up to ${MAX_ALIAS_LENGTH} characters, kept only in this browser. Leave empty to use the default name.`)),
    actions: [
      { label: 'Cancel', value: null },
      current ? { label: 'Use default name', value: () => ({ alias: '' }) } : null,
      { label: 'Save', kind: 'primary', value: () => ({ alias: input.value }) }
    ].filter(Boolean),
    onOpen: ({ buttons }) => {
      input.focus();
      input.select();
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          buttons[buttons.length - 1].btn.click();
        }
      });
    }
  });
  if (!result) return;
  const alias = sanitizeAlias(result.alias);
  if (alias === current) return;
  try {
    state.aliases = await setOrgAlias(orgIdOf(org), alias);
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  toast(alias ? `Org renamed to "${alias}".` : `Back to the default name ${defaultOrgName(org)}.`, 'success');
  render();
}

const aliasExample = (kind) => ({ Production: 'Client Prod', Sandbox: 'QA Sandbox', Scratch: 'Scratch Feature-X', 'Trailhead Playground': 'Trailhead Agentforce', 'Developer Edition': 'My Dev Org' }[kind] || 'Client Dev');

// Right-click (or the ▾ list) on an org: rename, back to default, copy Org Id, close.
function orgPillMenu(org, x, y) {
  const orgId = org.context?.orgId || org.detected?.orgId;
  popupMenu({
    x, y,
    title: aliasOf(org) ? `${aliasOf(org)} · ${defaultOrgName(org)}` : defaultOrgName(org),
    items: [
      { label: aliasOf(org) ? 'Rename (alias)…' : 'Set alias…', hint: 'F2', onPick: () => renameOrg(org) },
      aliasOf(org) && { label: 'Use default name', onPick: async () => { state.aliases = await setOrgAlias(orgIdOf(org), ''); render(); } },
      null, // separator
      orgId && { label: 'Copy Org Id', onPick: () => copyText(orgId) },
      { label: 'Copy My Domain', onPick: () => copyText(org.host) },
      null,
      { label: 'Close this org', onPick: () => closeOrg(org.host) }
    ].filter((entry) => entry !== false && entry !== '' && entry !== undefined)
  });
}
const orgKind = (org) => org.status === 'loading' ? 'loading…' : org.status === 'error' ? 'error' : org.context?.kind || org.detected?.kind || '…';

const SHORT_KIND = { 'Developer Edition': 'Dev Edition', Production: 'Production', Sandbox: 'Sandbox', Scratch: 'Scratch', 'Trailhead Playground': 'Trailhead' };

// Orgs side by side as pills. Many orgs: the strip scrolls (mouse wheel too) and a list button appears.
function renderTabs() {
  const strip = h('div', { class: 'org-strip', role: 'tablist', 'aria-label': 'Open orgs' }, state.orgs.map((org) => {
    const kind = orgKind(org);
    const active = org.host === state.activeHost;
    return h('div', {
      class: `org-tab${active ? ' active' : ''} tone-${kindTone(kind)}`,
      role: 'tab',
      draggable: 'true',
      'aria-selected': String(active)
    },
    h('button', {
      type: 'button', class: 'org-tab-main',
      title: `${aliasOf(org) ? `${aliasOf(org)} (${defaultOrgName(org)})` : defaultOrgName(org)} · ${kind}\n${org.host}\nDouble-click or F2: set a short name (alias) · right-click: more`,
      onClick: (event) => {
        // Double-click = the browser's own click count (event.detail 2). It is kept even though the strip is
        // drawn again after the first click, and two separate single clicks never count as one double-click.
        if (event.detail === 2) {
          renameOrg(org);
          return;
        }
        if (state.activeHost === org.host) return;
        state.activeHost = org.host;
        render();
      },
      onAuxclick: (event) => { if (event.button === 1) closeOrg(org.host); },
      onContextmenu: (event) => { event.preventDefault(); orgPillMenu(org, event.clientX, event.clientY); },
      onKeydown: (event) => { if (event.key === 'F2') { event.preventDefault(); renameOrg(org); } }
    },
    h('span', { class: 'org-dot', 'aria-hidden': 'true' }),
    h('span', { class: `org-tab-name${aliasOf(org) ? ' has-alias' : ''}` }, orgName(org)),
    h('span', { class: 'org-tab-kind' }, SHORT_KIND[kind] || kind)),
    h('button', { type: 'button', class: 'org-tab-close', title: 'Close this org', 'aria-label': `Close ${org.host}`, onClick: () => closeOrg(org.host) }, '✕'));
  }));
  const more = h('button', {
    type: 'button', class: 'org-more', hidden: true, title: 'All open orgs', 'aria-haspopup': 'menu',
    onClick: (event) => { event.stopPropagation(); orgMenu(event.currentTarget); }
  }, `▾ ${state.orgs.length}`);
  const add = h('button', { type: 'button', class: 'context-add', title: 'Open another org you are logged in to', onClick: chooseOrg }, state.orgs.length ? '＋' : '＋ Open an org');
  const scrolled = els.orgTabs.querySelector('.org-strip')?.scrollLeft || 0;
  replace(els.orgTabs, strip, more, add);
  strip.scrollLeft = scrolled;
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
        onClick: () => { menu.remove(); state.activeHost = org.host; render(); },
        onContextmenu: (event) => { event.preventDefault(); menu.remove(); orgPillMenu(org, event.clientX, event.clientY); }
      },
      h('span', { class: 'org-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'org-menu-text' }, h('strong', {}, orgName(org)), h('span', { class: 'muted small' }, `${aliasOf(org) ? `${defaultOrgName(org)} · ` : ''}${orgKind(org)} · ${org.host}`)),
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

function bannerNameTitle(org) {
  const lines = [];
  if (aliasOf(org)) lines.push(`Alias: ${aliasOf(org)}`);
  if (org.context?.organization?.Name) lines.push(`Org name: ${org.context.organization.Name}`);
  lines.push(`My Domain: ${defaultOrgName(org)}`);
  return lines.join('\n');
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
    onChange: async (event) => {
      const version = event.target.value;
      if (!(await confirmDiscardOrgTabs(org, 'Change API version'))) {
        event.target.value = context.apiVersion;
        return;
      }
      disposeOrgTools(org);
      loadOrg(org, version);
    }
  }, context.versions.slice().sort((a, b) => Number(b.version) - Number(a.version)).map((entry) => h('option', { value: entry.version, selected: entry.version === context.apiVersion }, `v${entry.version} · ${entry.label}`))) : null;
  replace(els.banner,
    h('span', {
      class: `badge badge-${kindTone(kind)}`,
      title: context?.isProduction
        ? `${kind} org. Before any create, update or delete you will see what changes and type PRODUCTION to confirm.`
        : `${kind} org. Before any create, update or delete you will see what changes and confirm it.`
    }, kind),
    // One name only (2026-12-28, user: banner too long): the alias, else the org name, else My Domain.
    // The other names are in the hover text; the address and Org Id follow once.
    h('strong', { class: `banner-name${aliasOf(org) ? ' has-alias' : ''}`, title: bannerNameTitle(org) }, aliasOf(org) || context?.organization?.Name || defaultOrgName(org)),
    button('✎', () => renameOrg(org), { kind: 'ghost', title: aliasOf(org) ? 'Rename (alias)' : 'Set a short name (alias) for this org' }),
    h('span', { class: 'banner-meta', title: org.host }, org.host),
    context ? h('span', { class: 'banner-meta mono' }, context.orgId) : null,
    h('span', { class: 'spacer' }),
    versionSelect,
    button('↻', async () => {
      if (!(await confirmDiscardOrgTabs(org, 'Reconnect'))) return;
      org.detected = null;
      org.context?.client.clearCache();
      disposeOrgTools(org);
      loadOrg(org, org.context?.apiVersion);
    }, { kind: 'ghost', title: 'Reconnect: re-read the browser session and reload org info' })
  );
}

const groupSlug = (group) => group.toLowerCase().replace(/[^a-z]+/g, '-');

// The menu is built once and then only updated: rebuilding it emptied the list for a moment, so the
// browser reset its scroll and every click jumped the menu back to the top.
let sidebarActiveTool = null;
function renderSidebar(org) {
  if (!els.sidebar.querySelector('.nav-item')) buildSidebar();
  const activeTool = activeToolOf(ownerOf(org));
  for (const item of els.sidebar.querySelectorAll('.nav-item')) {
    const tool = toolById(item.dataset.tool);
    const locked = Boolean(tool?.needsOrg && !org);
    item.classList.toggle('active', item.dataset.tool === activeTool);
    if (item.disabled !== locked) item.disabled = locked;
    item.title = locked ? 'Open an org first' : tool?.label || '';
  }
  // Another tab came to the front (tab click, Code Search, popup): show its menu entry if it is out of view.
  if (activeTool !== sidebarActiveTool) {
    sidebarActiveTool = activeTool;
    revealInSidebar(els.sidebar.querySelector('.nav-item.active'));
  }
}

function buildSidebar() {
  const groups = new Map();
  for (const tool of TOOLS) {
    if (tool.hidden) continue;
    if (!groups.has(tool.group)) groups.set(tool.group, []);
    groups.get(tool.group).push(tool);
  }
  replace(els.sidebar, [...groups.entries()].map(([group, tools]) => h('div', { class: 'nav-group', dataset: { group: groupSlug(group) } },
    h('div', { class: 'nav-title' }, group),
    tools.map((tool) => h('button', {
      type: 'button',
      class: 'nav-item',
      title: tool.label,
      dataset: { tool: tool.id },
      onClick: (event) => { if (event.ctrlKey || event.metaKey || event.shiftKey) openNew(tool.id); else openTool(tool.id); },
      onAuxclick: (event) => { if (event.button === 1) openNew(tool.id); }
    }, h('span', { class: `nav-icon tile-${groupSlug(group)}`, 'aria-hidden': 'true' }, tool.icon), h('span', { class: 'nav-label' }, tool.label)))
  )));
}

// Scrolls only the menu (never the page), and only when the entry is not fully visible.
function revealInSidebar(item) {
  if (!item || document.body.classList.contains('sidebar-collapsed')) return;
  const menu = els.sidebar;
  const top = item.getBoundingClientRect().top - menu.getBoundingClientRect().top + menu.scrollTop;
  const bottom = top + item.offsetHeight;
  if (top < menu.scrollTop) menu.scrollTop = Math.max(0, top - 40);
  else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight + 40;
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
    // Text this tab had when the workspace was closed (reopened tabs); null otherwise.
    savedState: tab.savedState || null,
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
      const contextAtStart = org?.context;
      const definition = await loadTool(tool);
      const api = await definition.create(makeContext(tool.needsOrg ? org : null, tool, tab), tool.options || {});
      // Reconnected or version changed while the tool was opening: drop this copy, the next render opens a fresh one.
      if (org && org.context !== contextAtStart) {
        api.dispose?.();
        return;
      }
      api.el.querySelector('.tool-header')?.prepend(h('span', { class: `icon-tile tile-${groupSlug(tool.group)}`, 'aria-hidden': 'true' }, tool.icon));
      instance = { el: h('div', { class: 'tool', dataset: { tool: tool.id, tab: tab.id } }, api.el), api };
      tab.savedState = null;
      // Typing or switching anything in a tool saves the open tabs a moment later.
      if (org && api.getState) {
        const changed = () => saveWorkTabsSoon(org);
        instance.el.addEventListener('input', changed);
        instance.el.addEventListener('change', changed);
      }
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

// Drag org pills and work tabs to change their order (Ctrl+Shift+← / → on a focused tab).
makeReorderable(els.orgTabs, {
  item: '.org-tab',
  onMove: (from, to) => {
    moveItem(state.orgs, from, to);
    persistOpenOrgs();
    render();
  }
});
makeReorderable(els.workTabs, {
  item: '.work-tab',
  onMove: (from, to) => {
    moveItem(ownerOf(orgByHost(state.activeHost)).workTabs, from, to);
    render();
  }
});

function renderWorkTabs() {
  const org = orgByHost(state.activeHost);
  const owner = ownerOf(org);
  const visible = Boolean(org) || state.localToolChosen;
  els.workTabs.hidden = !visible || !owner.workTabs.length;
  if (els.workTabs.hidden) return;
  // Rebuilding the row resets its scroll; put it back at once (no smooth jump from the far left).
  const scrolled = els.workTabs.scrollLeft;
  replace(els.workTabs,
    owner.workTabs.map((tab) => {
      const tool = toolById(tab.toolId);
      const active = tab.id === owner.activeTab;
      return h('div', { class: `work-tab${active ? ' active' : ''}`, role: 'tab', draggable: 'true', 'aria-selected': String(active), title: `${tab.title}\nDrag to move` },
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
  els.workTabs.scrollTo({ left: scrolled, behavior: 'instant' });
  els.workTabs.querySelector('.work-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  syncStripEdges(els.workTabs);
}

// Marks a scrolled strip so CSS can fade the edge where more tabs are hidden.
function syncStripEdges(strip) {
  const max = strip.scrollWidth - strip.clientWidth;
  strip.classList.toggle('more-left', strip.scrollLeft > 1);
  strip.classList.toggle('more-right', max > 1 && strip.scrollLeft < max - 1);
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
    replace(list, orgs.map((org) => button(h('span', {}, h('strong', {}, aliasForId(org.orgId) || org.myDomain), ' ', h('span', { class: 'muted small' }, `${aliasForId(org.orgId) ? `${org.myDomain} · ` : ''}${org.apiHost} · ${org.kind}`)),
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
  saveWorkTabsSoon(org);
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
    }, h('strong', {}, aliasForId(org.orgId) || org.myDomain), h('span', { class: 'muted small' }, ` ${aliasForId(org.orgId) ? `${org.myDomain} · ` : ''}${org.apiHost} · ${org.kind}`))))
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
  state.aliases = await getOrgAliases().catch(() => ({}));
  chrome.storage.onChanged.addListener(async (changes) => {
    if (changes.settings) {
      state.settings = await getSettings();
      applyTheme(state.settings.theme);
      themeControl?.sync(state.settings.theme);
    }
    // Renamed in another workspace tab, imported from a backup or deleted in Settings.
    if (changes.orgAliases) {
      state.aliases = await getOrgAliases().catch(() => ({}));
      render();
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
  els.workTabs.addEventListener('scroll', () => syncStripEdges(els.workTabs), { passive: true });
  window.addEventListener('resize', debounce(() => syncStripEdges(els.workTabs), 150));
  // Closing the workspace tab: save every org's open tabs right away.
  window.addEventListener('pagehide', () => state.orgs.forEach((org) => saveWorkTabsNow(org)));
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
