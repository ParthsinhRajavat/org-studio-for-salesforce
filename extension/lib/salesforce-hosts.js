// Pure helpers for Salesforce host names, org kinds and record Ids.
// No chrome.* or DOM access here, so the module is unit tested in Node.

const KIND_BY_SEGMENT = {
  sandbox: 'Sandbox',
  scratch: 'Scratch',
  develop: 'Developer Edition',
  trailblaze: 'Trailhead Playground',
  demo: 'Demo',
  patch: 'Patch',
  free: 'Free'
};
const SEGMENT = '(?:(sandbox|scratch|develop|trailblaze|demo|patch|free)\\.)?';

// Host shapes that belong to one My Domain. Group 1 = My Domain name, group 2 = kind segment.
const HOST_PATTERNS = [
  { re: new RegExp(`^([a-z0-9-]+)\\.${SEGMENT}my\\.salesforce\\.com$`), apiSuffix: 'my.salesforce.com' },
  { re: new RegExp(`^([a-z0-9-]+)\\.${SEGMENT}lightning\\.force\\.com$`), apiSuffix: 'my.salesforce.com' },
  { re: new RegExp(`^([a-z0-9-]+)\\.${SEGMENT}my\\.salesforce-setup\\.com$`), apiSuffix: 'my.salesforce.com' },
  { re: new RegExp(`^([a-z0-9-]+?)--[a-z0-9]+\\.${SEGMENT}vf\\.force\\.com$`), apiSuffix: 'my.salesforce.com' },
  { re: new RegExp(`^([a-z0-9-]+?)--[a-z0-9]+\\.${SEGMENT}visualforce\\.com$`), apiSuffix: 'my.salesforce.com' },
  { re: new RegExp(`^([a-z0-9-]+)\\.${SEGMENT}my\\.salesforce\\.mil$`), apiSuffix: 'my.salesforce.mil' },
  { re: new RegExp(`^([a-z0-9-]+)\\.${SEGMENT}lightning\\.crmforce\\.mil$`), apiSuffix: 'my.salesforce.mil' }
];

const SALESFORCE_DOMAINS = [
  'salesforce.com', 'force.com', 'salesforce-setup.com', 'visualforce.com',
  'cloudforce.com', 'salesforce.mil', 'crmforce.mil'
];

export function isSalesforceHost(host) {
  const value = String(host || '').toLowerCase();
  return SALESFORCE_DOMAINS.some((domain) => value === domain || value.endsWith(`.${domain}`));
}

// Hosts that accept REST/SOAP API calls with the org session. Login pages are excluded.
export function isApiHost(host) {
  const value = String(host || '').toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(value)) return false;
  if (/^(login|test|www|help|developer|trailhead)\./.test(value)) return false;
  return /\.(salesforce\.com|salesforce\.mil|cloudforce\.com)$/.test(value);
}

// Returns { myDomain, kind, apiHost } for a Salesforce host, or null for other hosts.
export function parseSalesforceHost(host) {
  const value = String(host || '').toLowerCase();
  if (!isSalesforceHost(value)) return null;
  for (const { re, apiSuffix } of HOST_PATTERNS) {
    const match = value.match(re);
    if (!match) continue;
    const myDomain = match[1];
    const segment = match[2];
    let kind = segment ? KIND_BY_SEGMENT[segment] : 'Production';
    if (!segment && /-dev-ed$/.test(myDomain)) kind = 'Developer Edition';
    return { myDomain, kind, apiHost: `${myDomain}.${segment ? `${segment}.` : ''}${apiSuffix}` };
  }
  if (isApiHost(value)) {
    // Instance host without My Domain, e.g. na123.salesforce.com
    return { myDomain: null, kind: 'Unknown', apiHost: value };
  }
  return { myDomain: null, kind: 'Unknown', apiHost: null };
}

// Org Id is the part of the session value before "!".
export function orgIdFromSessionValue(value) {
  const orgId = String(value || '').split('!')[0];
  return /^00D[a-zA-Z0-9]{12}$/.test(orgId) ? orgId : null;
}

const SUFFIX_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';

export function to18(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9]{15}$/.test(id)) return null;
  let suffix = '';
  for (let block = 0; block < 3; block++) {
    let flags = 0;
    for (let position = 0; position < 5; position++) {
      const ch = id.charAt(block * 5 + position);
      if (ch >= 'A' && ch <= 'Z') flags += 1 << position;
    }
    suffix += SUFFIX_CHARS.charAt(flags);
  }
  return id + suffix;
}

export function isValidId(id) {
  if (typeof id !== 'string') return false;
  if (/^[a-zA-Z0-9]{15}$/.test(id)) return true;
  if (!/^[a-zA-Z0-9]{18}$/.test(id)) return false;
  return to18(id.slice(0, 15)) === id.slice(0, 15) + id.slice(15).toUpperCase();
}

// Finds a record Id in a Salesforce page URL (Lightning, Classic, ?id=).
export function extractRecordId(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!isSalesforceHost(parsed.hostname)) return null;
  const candidates = [];
  const lightning = parsed.pathname.match(/\/lightning\/r\/(?:[A-Za-z0-9_]+\/)?([a-zA-Z0-9]{15,18})(?:\/|$)/);
  if (lightning) candidates.push(lightning[1]);
  const classic = parsed.pathname.match(/^\/([a-zA-Z0-9]{15}|[a-zA-Z0-9]{18})(?:\/|$)/);
  if (classic) candidates.push(classic[1]);
  for (const name of ['id', 'recordId']) {
    const param = parsed.searchParams.get(name);
    if (param) candidates.push(param);
  }
  return candidates.find((candidate) => isValidId(candidate) && !/^0{3}/.test(candidate)) || null;
}

// Orgs where a write needs the extra "type PRODUCTION" step (user decision 2026-12-24): only real
// Production. "Unknown" (org type could not be read) counts too, so an unidentified org is never treated
// as safe. Developer Edition, Trailhead, Trial, Sandbox and Scratch get the normal confirmation only.
export function isProductionKind(kind) {
  return kind === 'Production' || kind === 'Unknown' || !kind;
}
