// REST Explorer: any method, headers, JSON body, response viewer, history and saved requests.

import { h, replace, button, spinner, errorBox, emptyState, tabs, codeBlock, jsonTree, copyText, formatBytes, formatDateTime, promptText, toast } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { highlightJson, highlightXml, escapeHtml } from '../../lib/highlight.js';
import { parseJson } from '../../lib/json-tools.js';
import { addHistory, getHistory, deleteHistoryItem, getSaved, saveItem, deleteSaved } from '../../lib/storage.js';
import { needsConfirmation, isApexExecutePath, isApexTestRunPath, isSafeLinkPath, stripSecretHeaders } from '../../lib/request-guard.js';
import { toolHeader, select } from './common.js';

const METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD'];

function parseHeaderLines(text) {
  const headers = {};
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf(':');
    if (index < 1) throw new Error(`Header line needs "Name: value": ${trimmed}`);
    headers[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return headers;
}

export default {
  create(ctx) {
    const { client, org } = ctx;
    const base = `${client.base}/`;
    const quickLinks = [
      ['', 'Quick endpoints…'],
      [base, 'Resources (version root)'],
      [`${base}sobjects/`, 'Describe Global'],
      [`${base}sobjects/Account/describe/`, 'Describe Account'],
      [`${base}query/?q=${encodeURIComponent('SELECT Id, Name FROM Account LIMIT 10')}`, 'Query (10 Accounts)'],
      [`${base}limits/`, 'Limits'],
      [`${base}recent/`, 'Recently viewed'],
      [`${base}tooling/sobjects/`, 'Tooling sObjects'],
      [`${base}ui-api/object-info/Account`, 'UI API object info (Account)'],
      ['/services/data/', 'All API versions'],
      ['/services/oauth2/userinfo', 'Current user info']
    ];
    const method = select(METHODS, { value: 'GET', label: 'HTTP method', className: 'input' });
    const path = h('input', { type: 'text', class: 'input input-mono', value: base, 'aria-label': 'Request path', style: { flex: '1', minWidth: '260px' } });
    const quick = select(quickLinks, {
      label: 'Quick endpoints',
      onChange: (value) => {
        if (value) {
          method.value = 'GET';
          path.value = value;
          quick.value = '';
        }
      }
    });
    const headersInput = h('textarea', { class: 'input', rows: 5, 'aria-label': 'Request headers', placeholder: 'One per line, e.g.\nSforce-Query-Options: batchSize=200' });
    const bodyEditor = createCodeEditor({ language: 'json', placeholder: '{\n  "Name": "Example"\n}', minHeight: 150, onRun: () => send(), ariaLabel: 'Request body (JSON)' });
    const response = h('div', { class: 'stack' }, emptyState('Send a request to see the response.'));
    const sidePanel = h('div', { class: 'stack' });
    const sendButton = button('Send', () => send(), { kind: 'primary', icon: '➤' });
    path.addEventListener('keydown', (event) => {
      // Ignore Enter while a request is still running (pressing it twice must not send twice).
      if (event.key === 'Enter' && !sendButton.disabled) send();
    });

    const el = h('div', { class: 'stack' },
      toolHeader('REST Explorer', `${org.host} · v${org.apiVersion}`),
      h('div', { class: 'split-wide' },
        h('div', { class: 'stack' },
          h('div', { class: 'panel stack' },
            h('div', { class: 'row' }, method, path, sendButton),
            h('div', { class: 'row' }, quick,
              button('Save…', () => saveCurrent()),
              h('span', { class: 'muted small' }, 'Non-GET requests ask for confirmation. Paths must start with /services/.')),
            tabs([
              { id: 'body', label: 'Body (JSON)', render: () => bodyEditor.el },
              { id: 'headers', label: 'Headers', render: () => headersInput }
            ])
          ),
          response
        ),
        h('div', { class: 'panel' }, sidePanel)
      )
    );

    async function send() {
      const verb = method.value;
      const target = path.value.trim();
      if (!target.startsWith('/services/')) {
        replace(response, errorBox(new Error('Path must start with /services/ (for example /services/data/).')));
        return;
      }
      let headers;
      try {
        headers = parseHeaderLines(headersInput.value);
      } catch (error) {
        replace(response, errorBox(error));
        return;
      }
      const bodyText = bodyEditor.value.trim();
      const sendsBody = bodyText && !['GET', 'HEAD', 'DELETE'].includes(verb);
      const contentTypeSet = Object.keys(headers).some((name) => name.toLowerCase() === 'content-type');
      if (sendsBody && !contentTypeSet) {
        const parsed = parseJson(bodyText);
        if (!parsed.ok) {
          // Chrome does not always say where the error is; then only the message is shown (never "line null").
          replace(response, errorBox(new Error(`Body is not valid JSON${parsed.line ? ` (line ${parsed.line}, column ${parsed.column})` : ''}: ${parsed.message}`)));
          return;
        }
        headers['Content-Type'] = 'application/json';
      }
      // Writes and Apex runs (Anonymous Apex or tests, also as a GET) are confirmed first.
      const confirmed = needsConfirmation(verb, target);
      if (confirmed) {
        const anonymous = isApexExecutePath(target);
        const tests = !anonymous && isApexTestRunPath(target);
        const apexNote = anonymous ? 'This GET runs Anonymous Apex in the org (it can change data).\n\n'
          : tests ? 'This request starts an Apex test run in the org (it runs code and uses the test queue).\n\n' : '';
        const details = `${apexNote}${verb} ${target}${sendsBody ? `\n\n${bodyText.slice(0, 2000)}` : ''}`;
        const title = anonymous ? 'Run Anonymous Apex' : tests ? 'Run Apex tests' : `Confirm ${verb} request`;
        if (!(await ctx.confirmWrite(details, title))) {
          toast('Request cancelled.', 'warn');
          return;
        }
      }
      if (!Object.keys(headers).some((name) => name.toLowerCase() === 'accept')) headers.Accept = 'application/json';
      sendButton.disabled = true;
      replace(response, spinner(`${verb} ${target}`));
      try {
        const result = await client.raw(verb, target, { headers, body: sendsBody ? bodyText : undefined, confirmed });
        renderResponse(result);
        // Saved after showing the response: if local storage is full, a write that worked in Salesforce
        // must not look failed (the user could send it again and create duplicates).
        addHistory('rest', { method: verb, path: target, headers: headersInput.value, body: sendsBody ? bodyText : '', orgId: org.orgId })
          .then(() => renderSide())
          .catch((error) => toast(`Request done, but history could not be saved: ${error.message}`, 'warn'));
      } catch (error) {
        replace(response, errorBox(error));
      } finally {
        sendButton.disabled = false;
      }
    }

    // Links come from the answer (org data), so only plain REST reads are sent by a click. Anything else
    // (custom Apex REST, Anonymous Apex) is only filled in; the user sends it on purpose.
    function linkTo(target) {
      method.value = 'GET';
      path.value = target;
      if (isSafeLinkPath(target)) send();
      else toast('Link filled in but not sent: it is not a standard REST read. Check it, then press Send.', 'warn', 6000);
    }

    function renderResponse(result) {
      const ok = result.status < 400;
      const contentType = result.headers['content-type'] || '';
      // parseJson keeps long numbers exact (12345678901234567890 is not rounded) for Body, Tree and Copy.
      const exact = result.body ? parseJson(result.body) : null;
      const parsed = exact?.ok ? exact.value : undefined;
      let prettyText = '';
      try {
        prettyText = parsed !== undefined ? JSON.stringify(parsed, null, 2) : '';
      } catch {
        prettyText = result.body; // nested too deeply to indent: show it as sent
      }
      const pretty = () => {
        if (parsed !== undefined) return codeBlock(highlightJson(prettyText));
        if (/xml/.test(contentType)) return codeBlock(highlightXml(result.body));
        return codeBlock(escapeHtml(result.body || '(empty body)'), { className: 'wrap' });
      };
      replace(response,
        h('div', { class: 'panel stack' },
          h('div', { class: 'status-line' },
            h('span', { class: `http-status ${ok ? 'http-ok' : 'http-err'}` }, `${result.status} ${result.statusText || ''}`),
            h('span', {}, `${result.durationMs} ms`),
            h('span', {}, formatBytes(result.size)),
            h('span', { class: 'mono' }, contentType),
            h('span', { class: 'spacer' }),
            button('Copy body', () => copyText(parsed !== undefined ? prettyText : result.body), { kind: 'ghost' })
          ),
          tabs([
            { id: 'pretty', label: 'Body', render: pretty },
            ...(parsed !== undefined && typeof parsed === 'object' ? [{ id: 'tree', label: 'Tree (links clickable)', render: () => jsonTree(parsed, { onLink: linkTo, expandDepth: 2 }) }] : []),
            { id: 'headers', label: `Headers (${Object.keys(result.headers).length})`, render: () => codeBlock(escapeHtml(Object.entries(result.headers).map(([name, value]) => `${name}: ${value}`).join('\n'))) },
            { id: 'raw', label: 'Raw', render: () => codeBlock(escapeHtml(result.body || ''), { className: 'wrap' }) }
          ], { initial: parsed !== undefined && typeof parsed === 'object' ? 'tree' : 'pretty' })
        ));
    }

    async function saveCurrent() {
      const name = await promptText({ title: 'Save request', label: 'Name', value: `${method.value} ${path.value.split('?')[0].split('/').filter(Boolean).pop() || ''}` });
      if (!name) return;
      await saveItem('rest', { name, method: method.value, path: path.value.trim(), headers: headersInput.value, body: bodyEditor.value, orgId: org.orgId });
      toast('Request saved.', 'success');
      renderSide('saved');
    }

    function load(item) {
      method.value = item.method;
      path.value = item.path;
      headersInput.value = item.headers || '';
      bodyEditor.value = item.body || '';
    }

    function sideItem(item, onDelete, label) {
      return h('div', { class: 'side-item' },
        label ? h('strong', { class: 'small' }, label) : null,
        h('div', { class: 'side-text', title: 'Load request', onClick: () => load(item) }, `${item.method} ${item.path}`),
        h('div', { class: 'side-meta' },
          h('span', {}, formatDateTime(item.ts)),
          h('span', { class: 'spacer' }),
          button('Load', () => load(item), { kind: 'ghost' }),
          button('✕', onDelete, { kind: 'ghost', title: 'Delete' }))
      );
    }

    async function renderSide(initial = 'history') {
      const history = await getHistory('rest', org.orgId);
      const saved = await getSaved('rest');
      replace(sidePanel, tabs([
        {
          id: 'history',
          label: `History (${history.length})`,
          render: () => (history.length ? h('div', { class: 'side-list' }, history.map((item) => sideItem(item, async () => { await deleteHistoryItem('rest', item.id); renderSide('history'); }))) : emptyState('No requests yet.'))
        },
        {
          id: 'saved',
          label: `Saved (${saved.length})`,
          render: () => (saved.length ? h('div', { class: 'side-list' }, saved.map((item) => sideItem(item, async () => { await deleteSaved('rest', item.id); renderSide('saved'); }, item.name))) : emptyState('No saved requests.'))
        }
      ], { initial }));
    }

    renderSide();

    // Reopened tab: the request typed last time comes back (not sent again).
    const saved = ctx.savedState;
    if (saved && typeof saved.path === 'string') {
      if (METHODS.includes(saved.method)) method.value = saved.method;
      path.value = saved.path;
      if (typeof saved.headers === 'string') headersInput.value = saved.headers;
      if (typeof saved.body === 'string') bodyEditor.value = saved.body;
    }

    return {
      el,
      // Remembered with the open tabs: method, path, headers (secret headers dropped) and body; never responses.
      getState: () => ({ method: method.value, path: path.value, headers: stripSecretHeaders(headersInput.value), body: bodyEditor.value }),
      show(params) {
        if (params?.path) {
          method.value = params.method || 'GET';
          path.value = params.path;
          if (params.body) bodyEditor.value = params.body;
          if (params.send && method.value === 'GET' && isSafeLinkPath(params.path)) send();
        }
      }
    };
  }
};
