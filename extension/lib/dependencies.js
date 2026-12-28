// "Where is this used" helpers (pure, unit tested): read API names, build the Salesforce
// MetadataComponentDependency queries and group the answer. Data comes only from the org's Tooling API.

import { escapeSoqlString } from './soql.js';

const ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const SUFFIX = /__(c|mdt|e|b|x|kav|ka|share|history|feed|xo|chn|r)$/i;

// "ns__Invoice_Status__c" -> { namespace: 'ns', developerName: 'Invoice_Status', suffix: 'c' }.
// Names without a custom suffix (standard: "Industry", "Account") give suffix ''.
export function parseApiName(name) {
  const text = String(name || '').trim();
  const suffixMatch = text.match(SUFFIX);
  const suffix = suffixMatch ? suffixMatch[1].toLowerCase() : '';
  const core = suffixMatch ? text.slice(0, -suffixMatch[0].length) : text;
  const nsMatch = suffix ? core.match(/^([a-zA-Z][a-zA-Z0-9]*)__(.+)$/) : null;
  return { namespace: nsMatch ? nsMatch[1] : null, developerName: nsMatch ? nsMatch[2] : core, suffix };
}

// "Account.Invoice_Status__c" -> { object: 'Account', field: 'Invoice_Status__c' }, or null when it is not Object.Field.
export function parseFieldReference(text) {
  const match = String(text || '').trim().match(/^([A-Za-z][\w]*)\.([A-Za-z][\w]*)$/);
  return match ? { object: match[1], field: match[2] } : null;
}

export function isCustomName(name) {
  return parseApiName(name).suffix !== '';
}

// Ids only ever come from Salesforce answers; still checked before going into a query.
export function idList(ids) {
  const clean = [...new Set((ids || []).filter((id) => ID.test(String(id))))];
  if (!clean.length) throw new Error('No valid Ids to look up.');
  return clean.map((id) => `'${id}'`).join(', ');
}

export const quote = (value) => `'${escapeSoqlString(String(value))}'`;

// direction 'usedBy': what points at these components; 'uses': what these components point at.
export const MAX_DEPENDENCIES = 2000;
export function dependencyQuery(ids, direction) {
  const list = idList(ids);
  return direction === 'uses'
    ? `SELECT RefMetadataComponentId, RefMetadataComponentName, RefMetadataComponentType, RefMetadataComponentNamespace FROM MetadataComponentDependency WHERE MetadataComponentId IN (${list}) LIMIT ${MAX_DEPENDENCIES}`
    : `SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType, MetadataComponentNamespace FROM MetadataComponentDependency WHERE RefMetadataComponentId IN (${list}) LIMIT ${MAX_DEPENDENCIES}`;
}

// Tooling answer -> [{ id, name, type, namespace }], one entry per component, sorted by type then name.
// selfIds: the looked-up component itself (a flow version pointing at another version) is left out.
export function dependencyRows(records, direction, selfIds = []) {
  const prefix = direction === 'uses' ? 'RefMetadataComponent' : 'MetadataComponent';
  const self = new Set(selfIds);
  const seen = new Map();
  for (const record of records || []) {
    const id = record[`${prefix}Id`];
    if (!id || self.has(id)) continue;
    const type = record[`${prefix}Type`] || 'Unknown';
    const key = `${type}|${id}`;
    if (!seen.has(key)) seen.set(key, { id, name: record[`${prefix}Name`] || id, type, namespace: record[`${prefix}Namespace`] || null });
  }
  return [...seen.values()].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

// { type: count } in display order (most first).
export function countByType(rows) {
  const counts = new Map();
  for (const row of rows || []) counts.set(row.type, (counts.get(row.type) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// Picks the components that match a typed name: own (no namespace) first unless a namespace was typed.
export function pickByNamespace(records, namespace, namespaceField = 'NamespacePrefix') {
  const list = records || [];
  if (namespace) return list.filter((record) => (record[namespaceField] || '').toLowerCase() === namespace.toLowerCase());
  const own = list.filter((record) => !record[namespaceField]);
  return own.length ? own : list;
}
