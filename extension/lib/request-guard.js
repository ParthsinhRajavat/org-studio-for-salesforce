// Which API calls change the org and so need the user's confirmation first.
// Pure helpers (no chrome.* or DOM), shared by the service worker and the tools, unit tested.
//
// Every non-GET call is a write. Some GETs run Apex too, so they are treated like a write everywhere
// (confirmation dialog, PRODUCTION typing on production-like orgs, never sent by clicking a link):
//   GET /services/data/vXX.X/tooling/executeAnonymous/?anonymousBody=...   (Anonymous Apex)
//   GET /services/data/vXX.X/tooling/runTestsAsynchronous/?classids=...    (Apex test run)
//   GET /services/data/vXX.X/tooling/runTestsSynchronous/?classnames=...   (Apex test run)

const READ_METHODS = new Set(['GET', 'HEAD']);

// Path part (before "?"), percent-decoded until stable, lower case. Undecodable text returns null.
function normalizedPath(path) {
  let value = String(path ?? '').split('?')[0];
  for (let round = 0; round < 3; round++) {
    let decoded;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      return null;
    }
    if (decoded === value) break;
    value = decoded;
  }
  return value.toLowerCase();
}

// True when the path runs Anonymous Apex. Undecodable paths count as Apex runs (safe side).
export function isApexExecutePath(path) {
  const value = normalizedPath(path);
  return value === null || value.includes('executeanonymous');
}

// True when the path starts an Apex test run (Tooling API also accepts these as GET).
// Undecodable paths count as runs (safe side).
export function isApexTestRunPath(path) {
  const value = normalizedPath(path);
  return value === null || value.includes('runtestsasynchronous') || value.includes('runtestssynchronous');
}

// True when the path runs Apex code of any kind (Anonymous Apex or tests), even as a GET.
export function isApexRunPath(path) {
  return isApexExecutePath(path) || isApexTestRunPath(path);
}

// True when this call can change data or run code, so it must be confirmed by the user first.
export function needsConfirmation(method, path) {
  return !READ_METHODS.has(String(method || 'GET').toUpperCase()) || isApexRunPath(path);
}

// Links found inside API answers (JSON tree, API Explorer) are only followed automatically when they
// are plain reads of the standard REST API. Custom Apex REST (/services/apexrest/) and Apex runs are
// never called by a click on a link: the user has to send them on purpose.
export function isSafeLinkPath(path) {
  if (typeof path !== 'string' || isApexRunPath(path)) return false;
  return path.startsWith('/services/data/') || path.split('?')[0] === '/services/oauth2/userinfo';
}

// Metadata API operations the extension may send. The Metadata Explorer is read-only.
export const METADATA_READ_OPERATIONS = Object.freeze(['describeMetadata', 'listMetadata', 'readMetadata']);

// True when bodyXml is exactly one allowed read operation: <met:op>...</met:op>, and nothing that
// could close the SOAP body or add a second operation.
export function isAllowedMetadataBody(bodyXml) {
  if (typeof bodyXml !== 'string') return false;
  const match = bodyXml.match(/^<met:([A-Za-z]+)>([\s\S]*)<\/met:([A-Za-z]+)>$/);
  if (!match || match[1] !== match[3] || !METADATA_READ_OPERATIONS.includes(match[1])) return false;
  const inner = match[2];
  if (/soapenv:|<\?|<!/i.test(inner)) return false;
  return !METADATA_READ_OPERATIONS.concat(['deploy', 'retrieve', 'create', 'update', 'upsert', 'delete', 'rename'])
    .some((op) => new RegExp(`<met:${op}[A-Za-z]*[\\s>/]`, 'i').test(inner));
}

// Header names that are never kept in history or saved requests (the service worker drops them anyway).
const SECRET_HEADER = /^\s*(authorization|cookie|proxy-authorization|x-sfdc-session|x-api-key)\s*:/i;

export function stripSecretHeaders(headersText) {
  return String(headersText ?? '')
    .split('\n')
    .filter((line) => !SECRET_HEADER.test(line))
    .join('\n');
}
