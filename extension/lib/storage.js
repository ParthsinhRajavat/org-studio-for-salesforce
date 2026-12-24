// Local data: settings, history and saved items in chrome.storage.local.
// Never stores sessions, tokens or cookies. sanitize* functions are pure (unit tested).

export const DEFAULT_SETTINGS = Object.freeze({
  apiVersion: 'latest',
  pageSize: 50,
  historyLimit: 50,
  saveHistory: true,
  theme: 'system',
  maxExportRecords: 50000
});

export const STORAGE_KEYS = Object.freeze({
  settings: 'settings',
  soqlHistory: 'history.soql',
  restHistory: 'history.rest',
  soqlSaved: 'saved.soql',
  restSaved: 'saved.rest'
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
    maxExportRecords: clampNumber(source.maxExportRecords, 100, 500000, DEFAULT_SETTINGS.maxExportRecords)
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
    headers: isText(item.headers, 20000) ? item.headers : '',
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
  for (const [key, sanitize] of Object.entries(ITEM_SANITIZERS)) {
    const items = data.data?.[key];
    if (Array.isArray(items)) {
      result[key] = items.map(sanitize).filter(Boolean).slice(0, 2000);
    }
  }
  return result;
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
  const data = await chrome.storage.local.get(Object.values(STORAGE_KEYS));
  const bytes = await chrome.storage.local.getBytesInUse(null);
  return {
    bytes,
    soqlHistory: (data[STORAGE_KEYS.soqlHistory] || []).length,
    restHistory: (data[STORAGE_KEYS.restHistory] || []).length,
    soqlSaved: (data[STORAGE_KEYS.soqlSaved] || []).length,
    restSaved: (data[STORAGE_KEYS.restSaved] || []).length
  };
}
