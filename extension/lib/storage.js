// Local data: settings, history and saved items in chrome.storage.local.
// Never stores sessions, tokens or cookies. sanitize* functions are pure (unit tested).

import { stripSecretHeaders } from './request-guard.js';

export const DEFAULT_SETTINGS = Object.freeze({
  apiVersion: 'latest',
  pageSize: 50,
  historyLimit: 50,
  saveHistory: true,
  theme: 'system',
  maxExportRecords: 50000,
  rememberQueryTabs: true
});

export const STORAGE_KEYS = Object.freeze({
  settings: 'settings',
  soqlHistory: 'history.soql',
  restHistory: 'history.rest',
  soqlSaved: 'saved.soql',
  restSaved: 'saved.rest',
  orgAliases: 'orgAliases'
});

const clampNumber = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
};

export function sanitizeSettings(input) {
  const source = input && typeof input === 'object' ? input : {};
  const apiVersion = String(source.apiVersion ?? DEFAULT_SETTINGS.apiVersion);
  return {
    apiVersion: apiVersion === 'latest' || /^\d{2,3}\.0$/.test(apiVersion) ? apiVersion : DEFAULT_SETTINGS.apiVersion,
    pageSize: clampNumber(source.pageSize, 10, 2000, DEFAULT_SETTINGS.pageSize),
    historyLimit: clampNumber(source.historyLimit, 0, 500, DEFAULT_SETTINGS.historyLimit),
    saveHistory: source.saveHistory === undefined ? DEFAULT_SETTINGS.saveHistory : Boolean(source.saveHistory),
    theme: ['system', 'light', 'dark'].includes(source.theme) ? source.theme : DEFAULT_SETTINGS.theme,
    maxExportRecords: clampNumber(source.maxExportRecords, 100, 500000, DEFAULT_SETTINGS.maxExportRecords),
    rememberQueryTabs: source.rememberQueryTabs === undefined ? DEFAULT_SETTINGS.rememberQueryTabs : Boolean(source.rememberQueryTabs)
  };
}

const isText = (value, max) => typeof value === 'string' && value.length <= max;

function sanitizeSoqlItem(item) {
  if (!item || !isText(item.query, 100000)) return null;
  return {
    id: isText(item.id, 100) ? item.id : newId(),
    name: isText(item.name, 200) ? item.name : '',
    query: item.query,
    tooling: Boolean(item.tooling),
    all: Boolean(item.all),
    orgId: isText(item.orgId, 18) ? item.orgId : null,
    ts: Number.isFinite(item.ts) ? item.ts : Date.now()
  };
}

function sanitizeRestItem(item) {
  if (!item || !isText(item.path, 5000) || !isText(item.method, 10)) return null;
  return {
    id: isText(item.id, 100) ? item.id : newId(),
    name: isText(item.name, 200) ? item.name : '',
    method: item.method.toUpperCase(),
    path: item.path,
    // Authorization / Cookie lines typed by the user are never kept (the service worker drops them anyway).
    headers: isText(item.headers, 20000) ? stripSecretHeaders(item.headers) : '',
    body: isText(item.body, 1000000) ? item.body : '',
    orgId: isText(item.orgId, 18) ? item.orgId : null,
    ts: Number.isFinite(item.ts) ? item.ts : Date.now()
  };
}

const ITEM_SANITIZERS = {
  [STORAGE_KEYS.soqlHistory]: sanitizeSoqlItem,
  [STORAGE_KEYS.soqlSaved]: sanitizeSoqlItem,
  [STORAGE_KEYS.restHistory]: sanitizeRestItem,
  [STORAGE_KEYS.restSaved]: sanitizeRestItem
};

// Validates an imported backup: only known keys, only expected shapes.
export function sanitizeImport(data) {
  if (!data || typeof data !== 'object' || data.app !== 'sf-dev-workspace') {
    throw new Error('Not an Org Studio backup file.');
  }
  const result = {};
  if (data.data?.[STORAGE_KEYS.settings]) {
    result[STORAGE_KEYS.settings] = sanitizeSettings(data.data[STORAGE_KEYS.settings]);
  }
  if (data.data?.[STORAGE_KEYS.orgAliases]) {
    result[STORAGE_KEYS.orgAliases] = sanitizeOrgAliases(data.data[STORAGE_KEYS.orgAliases]);
  }
  for (const [key, sanitize] of Object.entries(ITEM_SANITIZERS)) {
    const items = data.data?.[key];
    if (Array.isArray(items)) {
      result[key] = items.map(sanitize).filter(Boolean).slice(0, 2000);
    }
  }
  return result;
}

// ---- Org aliases: a short name you choose for an org (pill, banner, lists), per Org Id ----
export const MAX_ALIAS_LENGTH = 30;

// Plain one-line text, no control characters, at most 30 characters. '' = no alias.
export function sanitizeAlias(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_ALIAS_LENGTH).trim();
}

// Org Ids are kept as their 15-character form, so the 15- and 18-character Id find the same alias.
export function orgIdKey(orgId) {
  const value = String(orgId || '');
  return /^00D[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(value) ? value.slice(0, 15) : '';
}

export function sanitizeOrgAliases(input) {
  const result = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
  for (const [orgId, alias] of Object.entries(input).slice(0, 500)) {
    const key = orgIdKey(orgId);
    const clean = sanitizeAlias(alias);
    if (key && clean) result[key] = clean;
  }
  return result;
}

export async function getOrgAliases() {
  return sanitizeOrgAliases(await read(STORAGE_KEYS.orgAliases, {}));
}

// Empty alias removes it (the org shows its default name again). Returns all aliases.
export async function setOrgAlias(orgId, alias) {
  const key = orgIdKey(orgId);
  if (!key) throw new Error('This org has no Org Id yet. Wait until it has loaded.');
  const aliases = await getOrgAliases();
  const clean = sanitizeAlias(alias);
  if (clean) aliases[key] = clean;
  else delete aliases[key];
  await write(STORAGE_KEYS.orgAliases, aliases);
  return aliases;
}

export function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function read(key, fallback) {
  const stored = await chrome.storage.local.get(key);
  return stored[key] ?? fallback;
}

async function write(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

export async function getSettings() {
  return sanitizeSettings(await read(STORAGE_KEYS.settings, {}));
}

export async function saveSettings(partial) {
  const settings = sanitizeSettings({ ...(await getSettings()), ...partial });
  await write(STORAGE_KEYS.settings, settings);
  return settings;
}

// kind: 'soql' | 'rest'
const historyKey = (kind) => (kind === 'soql' ? STORAGE_KEYS.soqlHistory : STORAGE_KEYS.restHistory);
const savedKey = (kind) => (kind === 'soql' ? STORAGE_KEYS.soqlSaved : STORAGE_KEYS.restSaved);
const sameEntry = (kind, a, b) => (kind === 'soql'
  ? a.query === b.query && a.tooling === b.tooling && a.orgId === b.orgId
  : a.method === b.method && a.path === b.path && a.body === b.body && a.orgId === b.orgId);

export async function addHistory(kind, entry) {
  const settings = await getSettings();
  if (!settings.saveHistory || settings.historyLimit === 0) return;
  const sanitize = ITEM_SANITIZERS[historyKey(kind)];
  const item = sanitize({ ...entry, id: newId(), ts: Date.now() });
  if (!item) return;
  const items = (await read(historyKey(kind), [])).filter((existing) => !sameEntry(kind, existing, item));
  items.unshift(item);
  await write(historyKey(kind), items.slice(0, settings.historyLimit));
}

export async function getHistory(kind, orgId) {
  const items = await read(historyKey(kind), []);
  return orgId ? items.filter((item) => item.orgId === orgId) : items;
}

export async function deleteHistoryItem(kind, id) {
  const items = await read(historyKey(kind), []);
  await write(historyKey(kind), items.filter((item) => item.id !== id));
}

export async function getSaved(kind) {
  return read(savedKey(kind), []);
}

export async function saveItem(kind, entry) {
  const sanitize = ITEM_SANITIZERS[savedKey(kind)];
  const item = sanitize({ ...entry, ts: Date.now() });
  if (!item) throw new Error('Nothing to save.');
  const items = (await read(savedKey(kind), [])).filter((existing) => existing.id !== item.id);
  items.unshift(item);
  await write(savedKey(kind), items);
  return item;
}

export async function deleteSaved(kind, id) {
  const items = await read(savedKey(kind), []);
  await write(savedKey(kind), items.filter((item) => item.id !== id));
}

// Open SOQL query tabs per org (text and switches only, never results), so they come back after the
// workspace is closed, like Inspector. One key holds every org: { [orgId]: { tabs, active, ts } }.
// Not part of the backup file: it is working state, not saved work.
export const QUERY_TABS_KEY = 'tabs.soql';
export const MAX_QUERY_TAB_ORGS = 30;
const MAX_REMEMBERED_TABS = 20;
const MAX_QUERY_CHARS = 100000;
const ORG_ID = /^00D[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/;

// Pure: one org's entry from anything -> { tabs: [{ query, tooling, all }], active, ts } or null.
export function sanitizeQueryTabs(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.tabs)) return null;
  const tabs = input.tabs
    .filter((tab) => tab && typeof tab.query === 'string' && tab.query.length <= MAX_QUERY_CHARS)
    .slice(0, MAX_REMEMBERED_TABS)
    .map((tab) => ({ query: tab.query, tooling: tab.tooling === true, all: tab.all === true }));
  if (!tabs.length) return null;
  const active = Number.isInteger(input.active) && input.active >= 0 && input.active < tabs.length ? input.active : 0;
  const ts = Number.isFinite(input.ts) ? input.ts : 0;
  return { tabs, active, ts };
}

// Pure: keeps valid org entries only (cleaned by `sanitizeEntry`), newest MAX_QUERY_TAB_ORGS orgs.
function sanitizeOrgStore(input, sanitizeEntry) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const entries = Object.entries(source)
    .filter(([orgId]) => ORG_ID.test(orgId))
    .map(([orgId, entry]) => [orgId, sanitizeEntry(entry)])
    .filter(([, entry]) => entry)
    .sort((a, b) => b[1].ts - a[1].ts)
    .slice(0, MAX_QUERY_TAB_ORGS);
  return Object.fromEntries(entries);
}

export function sanitizeQueryTabStore(input) {
  return sanitizeOrgStore(input, sanitizeQueryTabs);
}

// Open work tabs per org (which tools, their order, the active one, and the typed text of editor tabs
// such as Anonymous Apex, REST Explorer and JSON; never results or Salesforce data). Same rules and
// switch as the query tabs. { [orgId]: { tabs: [{ tool, state }], active, ts } }
export const WORK_TABS_KEY = 'tabs.work';
const MAX_WORK_TABS = 12;
const MAX_TAB_STATE_CHARS = 100000;
const TOOL_ID = /^[a-z][a-z0-9-]{0,39}$/;

// Pure: a tool's remembered state: a plain object of strings / booleans / numbers only, small enough.
function sanitizeTabState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const clean = {};
  for (const [key, value] of Object.entries(state)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(key)) continue;
    if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) clean[key] = value;
  }
  if (typeof clean.headers === 'string') clean.headers = stripSecretHeaders(clean.headers);
  if (!Object.keys(clean).length || JSON.stringify(clean).length > MAX_TAB_STATE_CHARS) return null;
  return clean;
}

// Pure: one org's entry from anything -> { tabs: [{ tool, state }], active, ts } or null.
export function sanitizeWorkTabs(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.tabs)) return null;
  const tabs = input.tabs
    .filter((tab) => tab && typeof tab.tool === 'string' && TOOL_ID.test(tab.tool))
    .slice(0, MAX_WORK_TABS)
    .map((tab) => ({
      tool: tab.tool,
      title: typeof tab.title === 'string' && tab.title.length <= 120 ? tab.title : '',
      state: sanitizeTabState(tab.state)
    }));
  if (!tabs.length) return null;
  const active = Number.isInteger(input.active) && input.active >= 0 && input.active < tabs.length ? input.active : 0;
  const ts = Number.isFinite(input.ts) ? input.ts : 0;
  return { tabs, active, ts };
}

export function sanitizeWorkTabStore(input) {
  return sanitizeOrgStore(input, sanitizeWorkTabs);
}

// One remembered-per-org store in chrome.storage.local. Keeps an in-memory copy, so a save is one
// immediate write (no read first); that write still reaches the browser when the workspace tab is
// closed right after a change. Other windows' changes update the copy through storage.onChanged.
function orgStore(key, sanitizeEntry) {
  let cache = null;
  const sanitizeAll = (input) => sanitizeOrgStore(input, sanitizeEntry);
  const load = async () => {
    if (!cache) cache = sanitizeAll(await read(key, {}));
    return cache;
  };
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && key in changes) cache = sanitizeAll(changes[key].newValue);
    });
  }
  return {
    async get(orgId) {
      if (!ORG_ID.test(String(orgId))) return null;
      return (await load())[orgId] || null;
    },
    save(orgId, entry) {
      if (!ORG_ID.test(String(orgId))) return Promise.resolve();
      const clean = sanitizeEntry({ ...entry, ts: Date.now() });
      const apply = (store) => {
        const next = { ...store };
        if (clean) next[orgId] = clean;
        else delete next[orgId];
        cache = sanitizeAll(next);
        return chrome.storage.local.set({ [key]: cache });
      };
      return cache ? apply(cache) : load().then(apply);
    },
    async clear() {
      cache = {};
      await chrome.storage.local.remove(key);
    }
  };
}

const queryTabStore = orgStore(QUERY_TABS_KEY, sanitizeQueryTabs);
const workTabStore = orgStore(WORK_TABS_KEY, sanitizeWorkTabs);

export const getQueryTabs = (orgId) => queryTabStore.get(orgId);
export const saveQueryTabs = (orgId, entry) => queryTabStore.save(orgId, entry);
export const getWorkTabs = (orgId) => workTabStore.get(orgId);
export const saveWorkTabs = (orgId, entry) => workTabStore.save(orgId, entry);

// Forgets every remembered tab: query tabs and work tabs, all orgs.
export async function clearQueryTabs() {
  await Promise.all([queryTabStore.clear(), workTabStore.clear()]);
}

export async function clearKeys(keys) {
  await chrome.storage.local.remove(keys);
}

export async function exportAll() {
  const data = await chrome.storage.local.get(Object.values(STORAGE_KEYS));
  return { app: 'sf-dev-workspace', version: 1, exportedAt: new Date().toISOString(), data };
}

export async function importAll(backup) {
  const clean = sanitizeImport(backup);
  await chrome.storage.local.set(clean);
  return clean;
}

export async function storageSummary() {
  const data = await chrome.storage.local.get([...Object.values(STORAGE_KEYS), QUERY_TABS_KEY, WORK_TABS_KEY]);
  const bytes = await chrome.storage.local.getBytesInUse(null);
  return {
    bytes,
    queryTabOrgs: new Set([...Object.keys(sanitizeQueryTabStore(data[QUERY_TABS_KEY])), ...Object.keys(sanitizeWorkTabStore(data[WORK_TABS_KEY]))]).size,
    soqlHistory: (data[STORAGE_KEYS.soqlHistory] || []).length,
    restHistory: (data[STORAGE_KEYS.restHistory] || []).length,
    soqlSaved: (data[STORAGE_KEYS.soqlSaved] || []).length,
    restSaved: (data[STORAGE_KEYS.restSaved] || []).length,
    orgAliases: Object.keys(sanitizeOrgAliases(data[STORAGE_KEYS.orgAliases])).length
  };
}
