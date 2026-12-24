// REST Explorer: any method, headers, JSON body, response viewer, history and saved requests.

import { h, replace, button, spinner, errorBox, emptyState, tabs, codeBlock, jsonTree, copyText, formatBytes, formatDateTime, promptText, toast } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { highlightJson, highlightXml, escapeHtml } from '../../lib/highlight.js';
import { parseJson, tryParseJson } from '../../lib/json-tools.js';
import { addHistory, getHistory, deleteHistoryItem, getSaved, saveItem, deleteSaved } from '../../lib/storage.js';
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
      if (event.key === 'Enter') send();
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
          replace(response, errorBox(new Error(`Body is not valid JSON (line ${parsed.line}, column ${parsed.column}): ${parsed.message}`)));
          return;
        }
        headers['Content-Type'] = 'application/json';
      }
      if (verb !== 'GET' && verb !== 'HEAD') {
        const details = `${verb} ${target}${sendsBody ? `\n\n${bodyText.slice(0, 2000)}` : ''}`;
        if (!(await ctx.confirmWrite(details, `Confirm ${verb} request`))) {
          toast('Request cancelled.', 'warn');
          return;
        }
      }
      if (!Object.keys(headers).some((name) => name.toLowerCase() === 'accept')) headers.Accept = 'application/json';
      sendButton.disabled = true;
      replace(response, spinner(`${verb} ${target}`));
      try {
        const result = await client.raw(verb, target, { headers, body: sendsBody ? bodyText : undefined });
        await addHistory('rest', { method: verb, path: target, headers: headersInput.value, body: sendsBody ? bodyText : '', orgId: org.orgId });
        renderResponse(result);
        renderSide();
      } catch (error) {
        replace(response, errorBox(error));
      } finally {
        sendButton.disabled = false;
      }
    }

    function linkTo(target) {
      method.value = 'GET';
      path.value = target;
      send();
    }

    function renderResponse(result) {
      const ok = result.status < 400;
      const contentType = result.headers['content-type'] || '';
      const parsed = result.body ? tryParseJson(result.body) : undefined;
      const pretty = () => {
        if (parsed !== undefined) return codeBlock(highlightJson(JSON.stringify(parsed, null, 2)));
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
            button('Copy body', () => copyText(parsed !== undefined ? JSON.stringify(parsed, null, 2) : result.body), { kind: 'ghost' })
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

    return {
      el,
      show(params) {
        if (params?.path) {
          method.value = params.method || 'GET';
          path.value = params.path;
          if (params.body) bodyEditor.value = params.body;
          if (params.send && method.value === 'GET') send();
        }
      }
    };
  }
};
