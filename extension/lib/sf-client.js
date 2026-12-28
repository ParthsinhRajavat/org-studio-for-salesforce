// Page-side Salesforce API client. All calls go through the background service worker,
// which adds the session; this page never sees the session value.

import { tryParseJson } from './json-tools.js';

export class SfError extends Error {
  constructor(message, { status, errorCode, body } = {}) {
    super(message);
    this.name = 'SfError';
    this.status = status;
    this.errorCode = errorCode;
    this.body = body;
  }
}

export async function sendToBackground(message) {
  let response;
  try {
    response = await chrome.runtime.sendMessage(message);
  } catch (error) {
    throw new SfError(`Extension background not reachable: ${error.message}`, { errorCode: 'EXTENSION' });
  }
  if (!response) throw new SfError('No response from the extension background.', { errorCode: 'EXTENSION' });
  if (!response.ok) throw new SfError(response.error.message, { errorCode: response.error.code });
  return response.result;
}

function errorFromResponse(response, data) {
  const first = Array.isArray(data) ? data[0] : data;
  const errorCode = first?.errorCode || first?.error || `HTTP_${response.status}`;
  let message = first?.message || first?.error_description || response.statusText || `HTTP ${response.status}`;
  if (errorCode === 'INVALID_SESSION_ID' || response.status === 401) {
    message = 'Salesforce session expired or not valid for the API. Open/refresh the org in a browser tab (log in again), then retry.';
  }
  return new SfError(message, { status: response.status, errorCode, body: data ?? response.body });
}

export class SfClient {
  constructor(host, apiVersion) {
    this.host = host;
    this.apiVersion = apiVersion;
    this.cache = new Map();
  }

  get base() {
    return `/services/data/v${this.apiVersion}`;
  }

  // Raw call: returns { status, statusText, headers, body, durationMs, size } without throwing on HTTP errors.
  // confirmed: true only after ctx.confirmWrite said yes; the service worker refuses writes and
  // Anonymous Apex runs without it (lib/request-guard.js).
  raw(method, path, { headers = {}, body, confirmed = false } = {}) {
    return sendToBackground({ type: 'sf-request', host: this.host, method, path, headers, body, confirmed: confirmed === true });
  }

  async request(method, path, { headers = {}, body, confirmed = false } = {}) {
    const hasBody = body !== undefined && body !== null;
    const response = await this.raw(method, path, {
      headers: { Accept: 'application/json', ...(hasBody ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: hasBody ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
      confirmed
    });
    const data = response.body ? tryParseJson(response.body) : null;
    if (response.status >= 400) throw errorFromResponse(response, data);
    return data ?? response.body;
  }

  get(path) {
    return this.request('GET', path);
  }

  async cached(key, loader) {
    if (!this.cache.has(key)) {
      const promise = loader().catch((error) => {
        this.cache.delete(key);
        throw error;
      });
      this.cache.set(key, promise);
    }
    return this.cache.get(key);
  }

  clearCache() {
    this.cache.clear();
  }
  
  versions() {
    return this.cached('versions', () => this.get('/services/data/'));
  }

  queryPath(soql, { tooling = false, all = false } = {}) {
    const resource = all && !tooling ? 'queryAll' : 'query';
    return `${this.base}/${tooling ? 'tooling/' : ''}${resource}?q=${encodeURIComponent(soql)}`;
  }

  query(soql, options = {}) {
    return this.get(this.queryPath(soql, options));
  }

  queryMore(nextRecordsUrl) {
    return this.get(nextRecordsUrl);
  }

  tooling(soql) {
    return this.query(soql, { tooling: true });
  }

  // Fetches every page up to maxRecords. Returns { records, totalSize, done, truncated }.
  async queryAllPages(soql, { tooling = false, all = false, maxRecords = 50000, onProgress } = {}) {
    let page = await this.query(soql, { tooling, all });
    const records = [...page.records];
    onProgress?.(records.length, page.totalSize);
    while (!page.done && page.nextRecordsUrl && records.length < maxRecords) {
      page = await this.queryMore(page.nextRecordsUrl);
      records.push(...page.records);
      onProgress?.(records.length, page.totalSize);
    }
    return { records, totalSize: page.totalSize, done: page.done, truncated: !page.done };
  }

  describeGlobal({ tooling = false } = {}) {
    return this.cached(`global:${tooling}`, () => this.get(`${this.base}/${tooling ? 'tooling/' : ''}sobjects/`));
  }

  describe(sobject, { tooling = false } = {}) {
    return this.cached(`describe:${tooling}:${sobject}`, () => this.get(`${this.base}/${tooling ? 'tooling/' : ''}sobjects/${encodeURIComponent(sobject)}/describe/`));
  }

  limits() {
    return this.get(`${this.base}/limits/`);
  }

  // Key prefix (first 3 chars of an Id) -> sObject describe entry.
  async objectForId(id) {
    const global = await this.describeGlobal();
    const prefix = String(id).slice(0, 3);
    return global.sobjects.find((sobject) => sobject.keyPrefix === prefix) || null;
  }

  // Metadata API call; returns the parsed XML Document.
  async metadata(bodyXml) {
    const response = await sendToBackground({ type: 'sf-metadata', host: this.host, apiVersion: this.apiVersion, bodyXml });
    const doc = new DOMParser().parseFromString(response.body, 'text/xml');
    const fault = [...doc.getElementsByTagNameNS('*', 'faultstring')][0]?.textContent;
    if (response.status >= 400 || fault) {
      throw new SfError(fault || `Metadata API HTTP ${response.status}`, { status: response.status, errorCode: 'METADATA_API' });
    }
    return doc;
  }
}
