// Background service worker: finds Salesforce orgs from the browser session and proxies API calls.
// The session value is read from chrome.cookies at request time and never stored, logged or returned.

import {
  isApiHost,
  isSalesforceHost,
  parseSalesforceHost,
  orgIdFromSessionValue,
  extractRecordId
} from '../lib/salesforce-hosts.js';
import { needsConfirmation, isAllowedMetadataBody } from '../lib/request-guard.js';

const REQUEST_TIMEOUT_MS = 120000;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD']);
const BLOCKED_HEADERS = new Set(['authorization', 'cookie', 'host', 'origin', 'referer']);

class ProxyError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isTrustedSender(sender)) {
    return false;
  }
  handleMessage(message)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({
      ok: false,
      error: { message: error.message || String(error), code: error.code || 'ERROR' }
    }));
  return true;
});

function isTrustedSender(sender) {
  const ownOrigin = `chrome-extension://${chrome.runtime.id}/`;
  return sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(ownOrigin);
}

async function handleMessage(message) {
  switch (message?.type) {
    case 'detect-tab':
      return detectTab(message.url);
    case 'list-orgs':
      return listOrgs();
    case 'sf-request':
      return proxyRequest(message);
    case 'sf-metadata':
      return proxyMetadata(message);
    default:
      throw new ProxyError(`Unknown message type: ${message?.type}`, 'BAD_MESSAGE');
  }
}

async function getSessionCookie(apiHost) {
  return chrome.cookies.get({ url: `https://${apiHost}/`, name: 'sid' });
}

function preferHost(candidate, current) {
  const score = (host) => (host.includes('.my.salesforce.') ? 2 : 1);
  return score(candidate) > score(current);
}

// All orgs with an API session in this browser profile, one entry per Org Id.
async function listOrgs() {
  const cookies = await chrome.cookies.getAll({ name: 'sid' });
  const orgsById = new Map();
  for (const cookie of cookies) {
    const host = cookie.domain.replace(/^\./, '').toLowerCase();
    if (!isApiHost(host)) continue;
    const orgId = orgIdFromSessionValue(cookie.value);
    if (!orgId) continue;
    const parsed = parseSalesforceHost(host);
    const entry = {
      orgId,
      apiHost: host,
      myDomain: parsed?.myDomain || host.split('.')[0],
      kind: parsed?.kind || 'Unknown'
    };
    const existing = orgsById.get(orgId);
    if (!existing || preferHost(host, existing.apiHost)) {
      orgsById.set(orgId, entry);
    }
  }
  return [...orgsById.values()].sort((a, b) => a.myDomain.localeCompare(b.myDomain));
}

// Org of a browser tab URL. Returns { org, recordId, reason }.
async function detectTab(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return { org: null, recordId: null, reason: 'This tab has no web address.' };
  }
  if (!isSalesforceHost(host)) {
    return { org: null, recordId: null, reason: 'This tab is not a Salesforce page.' };
  }
  const recordId = extractRecordId(url);
  const parsed = parseSalesforceHost(host);
  const candidates = [];
  if (isApiHost(host)) candidates.push(host);
  if (parsed?.apiHost && !candidates.includes(parsed.apiHost)) candidates.push(parsed.apiHost);

  for (const apiHost of candidates) {
    const cookie = await getSessionCookie(apiHost);
    const orgId = cookie && orgIdFromSessionValue(cookie.value);
    if (orgId) {
      const info = parseSalesforceHost(apiHost);
      return {
        org: { orgId, apiHost, myDomain: info?.myDomain || apiHost.split('.')[0], kind: info?.kind || 'Unknown' },
        recordId,
        reason: null
      };
    }
  }

  // Fallback: match the Org Id of the tab's own session to any API session in the browser.
  const tabCookie = await chrome.cookies.get({ url: `https://${host}/`, name: 'sid' });
  const tabOrgId = tabCookie && orgIdFromSessionValue(tabCookie.value);
  if (tabOrgId) {
    const match = (await listOrgs()).find((org) => org.orgId === tabOrgId);
    if (match) return { org: match, recordId, reason: null };
  }
  return {
    org: null,
    recordId,
    reason: 'No Salesforce API session found for this tab. Log in to the org in this browser and reload the page.'
  };
}

function validateTarget(host, path) {
  if (!isApiHost(host)) {
    throw new ProxyError(`Blocked host: ${host}`, 'BLOCKED_HOST');
  }
  if (typeof path !== 'string' || !path.startsWith('/services/') || path.includes('\\') || /\s/.test(path)) {
    throw new ProxyError('Path must start with /services/ and contain no spaces.', 'BLOCKED_PATH');
  }
  // fetch() resolves "..", "%2e%2e" and similar before sending, so check the path the browser will
  // really request: it must stay on the same host and still be under /services/.
  const resolved = new URL(path, `https://${host}`);
  if (resolved.host !== host || !resolved.pathname.startsWith('/services/') || /(^|\/)\.\.?(\/|$)|%2e/i.test(path.split('?')[0])) {
    throw new ProxyError('Path must stay under /services/ (no "..").', 'BLOCKED_PATH');
  }
}

async function requireSession(host) {
  const cookie = await getSessionCookie(host);
  if (!cookie || !orgIdFromSessionValue(cookie.value)) {
    throw new ProxyError(
      `No active Salesforce session for ${host}. Log in to this org in the browser, then retry.`,
      'NO_SESSION'
    );
  }
  return cookie.value;
}

async function timedFetch(url, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const started = performance.now();
  try {
    // redirect 'manual': the session header must never follow a redirect to another address.
    const response = await fetch(url, { ...init, credentials: 'omit', cache: 'no-store', redirect: 'manual', signal: controller.signal });
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      throw new ProxyError('Salesforce answered with a redirect. Org Studio does not follow redirects with your session. Refresh the org in a browser tab and retry.', 'REDIRECT');
    }
    const body = await response.text();
    const headers = {};
    response.headers.forEach((value, name) => {
      headers[name] = value;
    });
    return {
      status: response.status,
      statusText: response.statusText,
      headers,
      body,
      size: body.length,
      durationMs: Math.round(performance.now() - started)
    };
  } catch (error) {
    if (error instanceof ProxyError) throw error;
    if (error.name === 'AbortError') {
      throw new ProxyError(`Request timed out after ${REQUEST_TIMEOUT_MS / 1000} s.`, 'TIMEOUT');
    }
    throw new ProxyError(`Network error: ${error.message}`, 'NETWORK');
  } finally {
    clearTimeout(timer);
  }
}

async function proxyRequest({ host, method = 'GET', path, headers = {}, body, confirmed }) {
  const verb = String(method).toUpperCase();
  if (!ALLOWED_METHODS.has(verb)) {
    throw new ProxyError(`Method not allowed: ${verb}`, 'BAD_METHOD');
  }
  validateTarget(host, path);
  // Second safety net behind the confirmation dialog: a write (or an Anonymous Apex run, which is a GET)
  // is only sent when the tool says the user confirmed it. A link click or a tool that forgot the dialog
  // is refused here.
  if (needsConfirmation(verb, path) && confirmed !== true) {
    throw new ProxyError('This call changes the org or runs Apex and was not confirmed. Nothing was sent.', 'NOT_CONFIRMED');
  }
  const session = await requireSession(host);
  const requestHeaders = {};
  for (const [name, value] of Object.entries(headers || {})) {
    if (!BLOCKED_HEADERS.has(name.toLowerCase())) requestHeaders[name] = String(value);
  }
  requestHeaders.Authorization = `Bearer ${session}`;
  const hasBody = body !== undefined && body !== null && body !== '' && verb !== 'GET' && verb !== 'HEAD';
  return timedFetch(`https://${host}${path}`, {
    method: verb,
    headers: requestHeaders,
    body: hasBody ? String(body) : undefined
  });
}

function escapeXml(value) {
  return String(value).replace(/[<>&'"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[ch]));
}

async function proxyMetadata({ host, apiVersion, bodyXml }) {
  if (!/^\d{2,3}\.0$/.test(String(apiVersion))) {
    throw new ProxyError(`Invalid API version: ${apiVersion}`, 'BAD_VERSION');
  }
  // Read-only: only describeMetadata, listMetadata and readMetadata, one operation per call.
  if (!isAllowedMetadataBody(bodyXml)) {
    throw new ProxyError('Invalid Metadata API request body (only describe, list and read are allowed).', 'BAD_BODY');
  }
  const path = `/services/Soap/m/${apiVersion}`;
  validateTarget(host, path);
  const session = await requireSession(host);
  const envelope = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"'
    + ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"'
    + ' xmlns:met="http://soap.sforce.com/2006/04/metadata">'
    + `<soapenv:Header><met:SessionHeader><met:sessionId>${escapeXml(session)}</met:sessionId></met:SessionHeader></soapenv:Header>`
    + `<soapenv:Body>${bodyXml}</soapenv:Body></soapenv:Envelope>`;
  return timedFetch(`https://${host}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset=UTF-8', SOAPAction: '""' },
    body: envelope
  });
}
