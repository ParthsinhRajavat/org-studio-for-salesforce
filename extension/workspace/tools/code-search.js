// Code Search: one search bar for all code metadata (Apex, triggers, LWC, Aura, Visualforce,
// static resources). "Name" mode filters a tree as you type; "Text in code" mode searches every
// line of code, and understands pasted debug log lines ("which code printed this message?").
// Read-only: only SOQL / Tooling queries, nothing is written to the org.

import { h, replace, button, spinner, errorBox, emptyState, badge, formatDateTime, formatBytes, copyText, download, toast } from '../../lib/dom.js';
import { highlight } from '../../lib/highlight.js';
import { isValidId } from '../../lib/salesforce-hosts.js';
import { parseSearchInput, searchCode, groupHits, matchName } from '../../lib/code-search.js';
import { check } from './common.js';

const AURA_SUFFIX = {
  COMPONENT: '.cmp', APPLICATION: '.app', EVENT: '.evt', INTERFACE: '.intf', TOKENS: '.tokens',
  CONTROLLER: 'Controller.js', HELPER: 'Helper.js', RENDERER: 'Renderer.js', STYLE: '.css',
  DOCUMENTATION: '.auradoc', DESIGN: '.design', SVG: '.svg', MODULE: '.js'
};

const TYPES = [
  { id: 'class', label: 'Apex Classes', icon: '‹›', ext: 'cls', lang: 'apex', bodyField: 'Body',
    list: 'SELECT Id, Name, NamespacePrefix, ApiVersion, Status, IsValid, LengthWithoutComments, LastModifiedDate, LastModifiedBy.Name FROM ApexClass ORDER BY Name',
    detail: (item) => (item.IsValid === false ? 'invalid' : '') },
  { id: 'trigger', label: 'Apex Triggers', icon: '↯', ext: 'trigger', lang: 'apex', bodyField: 'Body',
    list: 'SELECT Id, Name, NamespacePrefix, ApiVersion, Status, IsValid, TableEnumOrId, LengthWithoutComments, LastModifiedDate, LastModifiedBy.Name FROM ApexTrigger ORDER BY Name',
    detail: (item) => item.TableEnumOrId },
  { id: 'lwc', label: 'Lightning Web Components', icon: 'ϟ', tooling: true, nameField: 'DeveloperName', bundle: 'LightningComponentBundleId',
    list: 'SELECT Id, DeveloperName, NamespacePrefix, MasterLabel, ApiVersion, Description, LastModifiedDate FROM LightningComponentBundle ORDER BY DeveloperName',
    files: 'SELECT Id, LightningComponentBundleId, FilePath, Format, Source FROM LightningComponentResource',
    filePath: (record) => String(record.FilePath || '').replace(/^lwc\//, ''),
    detail: (item) => item.MasterLabel !== item.DeveloperName ? item.MasterLabel : '' },
  { id: 'aura', label: 'Aura Components', icon: '◎', tooling: true, nameField: 'DeveloperName', bundle: 'AuraDefinitionBundleId',
    list: 'SELECT Id, DeveloperName, NamespacePrefix, MasterLabel, ApiVersion, Description, LastModifiedDate FROM AuraDefinitionBundle ORDER BY DeveloperName',
    files: 'SELECT Id, AuraDefinitionBundleId, DefType, Format, Source FROM AuraDefinition',
    filePath: (record, item) => `${item?.DeveloperName || 'bundle'}${AURA_SUFFIX[record.DefType] || `.${String(record.DefType || 'txt').toLowerCase()}`}`,
    detail: (item) => item.MasterLabel !== item.DeveloperName ? item.MasterLabel : '' },
  { id: 'page', label: 'Visualforce Pages', icon: '▣', ext: 'page', lang: 'xml', bodyField: 'Markup',
    list: 'SELECT Id, Name, NamespacePrefix, MasterLabel, ApiVersion, LastModifiedDate, LastModifiedBy.Name FROM ApexPage ORDER BY Name',
    detail: (item) => item.MasterLabel !== item.Name ? item.MasterLabel : '' },
  { id: 'component', label: 'Visualforce Components', icon: '▢', ext: 'component', lang: 'xml', bodyField: 'Markup',
    list: 'SELECT Id, Name, NamespacePrefix, MasterLabel, ApiVersion, LastModifiedDate, LastModifiedBy.Name FROM ApexComponent ORDER BY Name',
    detail: (item) => item.MasterLabel !== item.Name ? item.MasterLabel : '' },
  { id: 'static', label: 'Static Resources', icon: '▥', noCode: true,
    list: 'SELECT Id, Name, NamespacePrefix, ContentType, BodyLength, CacheControl, LastModifiedDate, LastModifiedBy.Name FROM StaticResource ORDER BY Name',
    detail: (item) => item.ContentType }
];

const TYPE_BY_ID = Object.fromEntries(TYPES.map((type) => [type.id, type]));
const TREE_LIMIT = 200;
const GROUP_LINES = 6;
const LINE_PX = 20;
const TEXT_TYPES = /^(text\/|application\/(javascript|json|xml|x-javascript|ecmascript))/i;

// Shared by all Code Search tabs of the same org, so a second tab does not reload everything.
const ORG_CACHE = new Map();

function orgCache(host) {
  if (!ORG_CACHE.has(host)) ORG_CACHE.set(host, { lists: null, listsPromise: null, code: null, codePromise: null });
  return ORG_CACHE.get(host);
}

const nameOf = (type, item) => item[type.nameField || 'Name'];

function languageFor(path, type) {
  if (type?.lang) return type.lang;
  const ext = String(path).split('.').pop().toLowerCase();
  if (['js', 'cls', 'trigger'].includes(ext)) return 'apex';
  if (['html', 'cmp', 'app', 'evt', 'intf', 'design', 'xml', 'svg', 'auradoc', 'tokens', 'page', 'component'].includes(ext)) return 'xml';
  if (ext === 'json') return 'json';
  return 'text';
}

function languageForContentType(contentType) {
  if (/json/i.test(contentType)) return 'json';
  if (/xml|html|svg/i.test(contentType)) return 'xml';
  if (/javascript|ecmascript/i.test(contentType)) return 'apex';
  return 'text';
}

// Code with line numbers; marked lines get a background band, the focus line is scrolled into view.
function numberedCode(text, language, { marks = [], focus = null } = {}) {
  const lineCount = String(text).split('\n').length;
  const gutter = h('pre', { class: 'code-gutter', 'aria-hidden': 'true' }, Array.from({ length: lineCount }, (_, i) => i + 1).join('\n'));
  const code = h('pre', { class: 'code-body' });
  code.innerHTML = highlight(language, text); // highlight() escapes every token
  const markSet = new Set(marks);
  const bands = [...markSet].filter((line) => line >= 1 && line <= lineCount).map((line) =>
    h('div', { class: `code-mark${line === focus ? ' focus' : ''}`, style: `top:${10 + (line - 1) * LINE_PX}px` }));
  const wrap = h('div', { class: 'code-numbered', tabindex: '0', 'aria-label': 'Source code' }, h('div', { class: 'code-numbered-inner' }, ...bands, gutter, code));
  if (focus) requestAnimationFrame(() => { wrap.scrollTop = Math.max(0, (focus - 6) * LINE_PX); });
  return wrap;
}

// Shows a code line with the searched text in bold.
function snippet(text, needle) {
  const index = needle ? text.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (index < 0) return h('span', { class: 'hit-code' }, text);
  return h('span', { class: 'hit-code' }, text.slice(0, index), h('mark', {}, text.slice(index, index + needle.length)), text.slice(index + needle.length));
}

export default {
  async create(ctx) {
    const { client } = ctx;
    const cache = orgCache(client.host);
    const state = { query: '', includePackages: false, open: new Set(), result: null, selected: null, searchId: 0 };
    const hideManaged = () => !state.includePackages;

    const status = h('span', { class: 'muted small', role: 'status' });
    const listHost = h('div', { class: 'code-tree' });
    const detail = h('div', { class: 'stack' }, emptyState('Pick something on the left to see its code.'));
    const packagesSwitch = check('Include installed packages', {
      checked: false,
      title: 'Installed packages = apps from AppExchange or other teams (their names start with a prefix like abc__).\nTheir code is usually locked and cannot be read, so it is left out by default. Turn on to include it.',
      onChange: (checked) => {
        state.includePackages = checked;
        runSearch();
      }
    });

    const el = h('div', { class: 'stack' },
      h('div', { class: 'code-toolbar' },
        h('span', { class: 'hint' }, 'Type in the ', h('strong', {}, 'search bar at the top'), ': a name, any line of code, or a debug message from a log.  ', h('kbd', {}, '/'), ' jumps there.'),
        h('span', { class: 'spacer' }), status, packagesSwitch,
        button('↻ Reload code', () => reload(), { kind: 'ghost', title: 'Load the latest code from the org (after someone deployed changes)' })),
      h('div', { class: 'split code-split' },
        h('aside', { class: 'card side-card code-side' }, listHost),
        h('section', { class: 'card code-detail' }, detail)));

    function syncTitle() {
      const query = parseSearchInput(state.query).needle;
      ctx.setTitle?.(query ? `Search: ${query.length > 24 ? `${query.slice(0, 24)}…` : query}` : 'Code Search');
    }


    function visibleItems(type) {
      const entry = cache.lists?.[type.id];
      if (!entry?.items) return [];
      return hideManaged() ? entry.items.filter((item) => !item.NamespacePrefix) : entry.items;
    }


    function loadLists() {
      if (cache.lists) return Promise.resolve(cache.lists);
      if (!cache.listsPromise) {
        cache.listsPromise = (async () => {
          const lists = {};
          await Promise.all(TYPES.map(async (type) => {
            try {
              const result = await client.queryAllPages(type.list, { tooling: Boolean(type.tooling), maxRecords: 50000 });
              lists[type.id] = { items: result.records };
            } catch (error) {
              lists[type.id] = { items: [], error };
            }
          }));
          cache.lists = lists;
          cache.listsPromise = null;
          return lists;
        })();
      }
      return cache.listsPromise;
    }

    async function bundleFiles(type, bundleIds, onRecord) {
      const chunks = [];
      for (let i = 0; i < bundleIds.length; i += 150) chunks.push(bundleIds.slice(i, i + 150));
      for (const chunk of chunks) {
        const ids = chunk.filter(isValidId).map((id) => `'${id}'`).join(',');
        if (!ids) continue;
        const result = await client.queryAllPages(`${type.files} WHERE ${type.bundle} IN (${ids})`, { tooling: true, maxRecords: 50000 });
        result.records.forEach(onRecord);
      }
    }

    // Loads every code body once per org (kept in memory until Reload).
    function loadCode() {
      if (cache.code?.hideManaged === hideManaged()) return Promise.resolve(cache.code);
      if (cache.codePromise && cache.codeManaged !== hideManaged()) cache.codePromise = null;
      if (!cache.codePromise) {
        cache.codeManaged = hideManaged();
        cache.codePromise = (async () => {
          const lists = await loadLists();
          const files = [];
          const errors = [];
          const done = [];
          const report = () => { status.textContent = `Loading code… ${done.join(' · ')}`; };
          await Promise.all(TYPES.filter((type) => !type.noCode).map(async (type) => {
            try {
              const items = visibleItems(type);
              const byId = new Map(items.map((item) => [item.Id, item]));
              if (type.bodyField) {
                const where = hideManaged() ? ' WHERE NamespacePrefix = null' : '';
                const result = await client.queryAllPages(`SELECT Id, Name, NamespacePrefix, ${type.bodyField} FROM ${type.list.match(/FROM (\w+)/)[1]}${where}`, { maxRecords: 50000 });
                for (const record of result.records) {
                  const text = record[type.bodyField] || '';
                  if (text === '(hidden)') continue;
                  files.push({ key: `${type.id}:${record.Id}`, type: type.id, id: record.Id, name: record.Name, path: `${record.Name}.${type.ext}`, text });
                }
              } else {
                await bundleFiles(type, items.map((item) => item.Id), (record) => {
                  const item = byId.get(record[type.bundle]);
                  if (!item) return;
                  files.push({ key: `${type.id}:${item.Id}`, type: type.id, id: item.Id, name: item.DeveloperName, path: type.filePath(record, item), text: record.Source || '' });
                });
              }
              done.push(`${type.label} ✓`);
            } catch (error) {
              errors.push({ type, error });
              done.push(`${type.label} ✕`);
            }
            report();
          }));
          cache.code = { files, errors, loadedAt: Date.now(), hideManaged: hideManaged() };
          cache.codePromise = null;
          return cache.code;
        })().catch((error) => {
          cache.codePromise = null;
          throw error;
        });
      }
      return cache.codePromise;
    }

    async function reload() {
      cache.lists = null;
      cache.code = null;
      cache.listsPromise = null;
      cache.codePromise = null;
      state.result = null;
      replace(listHost, spinner('Reloading…'));
      await loadLists();
      runSearch();
      toast('Code list reloaded from the org.', 'success');
    }


    function paintList() {
      if (!cache.lists) {
        replace(listHost, spinner('Loading code list…'));
        return;
      }
      const query = parseSearchInput(state.query).needle;
      replace(listHost, query ? [codeSection(), namesSection(query)] : [namesSection(''), helpBlock()]);
    }

    function sectionHead(title, count, extra) {
      return h('div', { class: 'code-side-head' }, h('strong', {}, title), count != null ? h('span', { class: 'tree-count' }, String(count)) : null, h('span', { class: 'spacer' }), extra);
    }

    function nameMatches(type, query) {
      return visibleItems(type)
        .map((item) => ({ item, score: matchName(nameOf(type, item), query) || matchName(item.MasterLabel, query) }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || nameOf(type, a.item).localeCompare(nameOf(type, b.item)));
    }

    // Tree of all code by type; with a query only the types that have matching names.
    function namesSection(query) {
      let total = 0;
      const sections = TYPES.map((type) => {
        const entry = cache.lists[type.id];
        const all = visibleItems(type);
        const matches = nameMatches(type, query);
        total += matches.length;
        if (query && !matches.length) return null;
        const open = query ? !state.open.has(`-${type.id}`) : state.open.has(type.id);
        const toggle = () => {
          const key = query ? `-${type.id}` : type.id;
          if (state.open.has(key)) state.open.delete(key);
          else state.open.add(key);
          paintList();
        };
        const head = h('button', { type: 'button', class: `tree-head${open ? ' open' : ''}`, 'aria-expanded': String(open), onClick: toggle },
          h('span', { class: 'tree-caret', 'aria-hidden': 'true' }, '▸'),
          h('span', { class: `nav-icon tree-icon type-${type.id}`, 'aria-hidden': 'true' }, type.icon),
          h('span', { class: 'tree-label' }, type.label),
          entry?.error
            ? h('span', { class: 'tree-count error', title: entry.error.message || String(entry.error) }, '!')
            : h('span', { class: `tree-count${query ? ' hit' : ''}` }, String(query ? matches.length : all.length)));
        if (!open) return h('div', { class: 'tree-section' }, head);
        const rows = matches.slice(0, TREE_LIMIT).map(({ item }) => h('button', {
          type: 'button', class: `tree-item${state.selected?.item?.Id === item.Id && !state.selected.hitKey ? ' selected' : ''}`, title: nameOf(type, item),
          onClick: () => openItem(type, item)
        },
        h('span', { class: 'tree-name' }, nameOf(type, item)),
        h('span', { class: 'tree-detail' }, [item.NamespacePrefix, type.detail?.(item)].filter(Boolean).join(' · '))));
        if (entry?.error) rows.unshift(h('div', { class: 'tree-note error' }, `Could not load: ${entry.error.message || entry.error}`));
        else if (!all.length) rows.push(h('div', { class: 'tree-note' }, 'None in this org.'));
        if (matches.length > TREE_LIMIT) rows.push(h('div', { class: 'tree-note' }, `+${matches.length - TREE_LIMIT} more: type more of the name to narrow down.`));
        return h('div', { class: 'tree-section' }, head, h('div', { class: 'tree-items' }, rows));
      });
      if (query && !total && state.result?.total) return null; // the code lines already answer it
      return h('div', { class: 'code-section' },
        query
          ? sectionHead('Names that match', total)
          : sectionHead('All code', null, h('button', { type: 'button', class: 'link-button small', onClick: () => { TYPES.forEach((type) => state.open.add(type.id)); paintList(); } }, 'Expand all')),
        sections,
        query && !total ? h('div', { class: 'tree-note' }, 'No class, trigger, component or page has this name.') : null);
    }

    function helpBlock() {
      return h('div', { class: 'code-help stack' },
        h('strong', {}, 'Where did this debug message come from?'),
        h('ol', { class: 'small' },
          h('li', {}, 'Copy a line from a debug log, for example ', h('span', { class: 'mono' }, '…|USER_DEBUG|[45]|DEBUG|User clicked Save')),
          h('li', {}, 'Paste it in the search bar at the top and press Enter.'),
          h('li', {}, 'You get the class, trigger or component that printed it, opened at the right line.')),
        h('span', { class: 'muted small' }, 'Messages with values in them (Ids, names, numbers) are still found. Tip: in Debug Logs, hover a debug line and click “Find in code”.'));
    }

    // Lines of code that contain the searched text.
    function codeSection() {
      const result = state.result;
      if (!result || result.loading) return h('div', { class: 'code-section' }, sectionHead('Found in code'), spinner(cache.code ? 'Searching…' : 'Loading all code the first time (a few seconds)…'));
      if (result.error) return h('div', { class: 'code-section' }, sectionHead('Found in code'), errorBox(result.error));
      const groups = groupHits(result.hits);
      const exactCount = result.hits.filter((hit) => hit.exact).length;
      const notes = [];
      if (result.fromLog) notes.push(h('div', { class: 'tree-note' }, 'Looking for the message ', h('span', { class: 'mono' }, `“${result.needle}”`), result.logLine ? ` (log says line ${result.logLine})` : ''));
      if (result.total && !exactCount) notes.push(h('div', { class: 'tree-note' }, result.hits[0]?.prefix
        ? `Not found word for word. Showing code that starts with “${result.hits[0].prefix}”; the rest of the message was probably a value.`
        : 'Not found word for word. Showing lines with most of the same words; the message probably had values joined in.'));
      if (cache.code?.errors?.length) notes.push(h('div', { class: 'tree-note error' }, `Not searched: ${cache.code.errors.map((entry) => entry.type.label).join(', ')} (could not load).`));
      if (!result.total) notes.push(h('div', { class: 'tree-note' }, state.includePackages
        ? 'Not found in Apex, triggers, LWC, Aura or Visualforce. It may come from a Flow, a static resource or locked package code.'
        : 'Not found in your own Apex, triggers, LWC, Aura or Visualforce. It may come from an installed package (turn on “Include installed packages”), a Flow or a static resource.'));
      if (result.truncated) notes.push(h('div', { class: 'tree-note' }, 'Showing the best 2000 lines. Type more to narrow down.'));
      const blocks = groups.map((group) => {
        const type = TYPE_BY_ID[group.type];
        return h('div', { class: 'hit-group' },
          h('div', { class: 'hit-head' },
            h('span', { class: `nav-icon tree-icon type-${type.id}`, 'aria-hidden': 'true' }, type.icon),
            h('span', { class: 'tree-name' }, group.name),
            h('span', { class: 'spacer' }),
            group.exact ? null : badge('similar', 'warn'),
            h('span', { class: 'tree-count' }, String(group.hits.length))),
          group.hits.slice(0, GROUP_LINES).map((hit) => h('button', {
            type: 'button',
            class: `hit-line${state.selected?.hitKey === `${hit.key}|${hit.path}|${hit.line}` ? ' selected' : ''}`,
            onClick: () => openHit(group, hit)
          },
          h('span', { class: 'hit-num' }, `${type.bodyField ? '' : `${hit.path.split('/').pop()} `}L${hit.line}`),
          snippet(hit.text, hit.exact ? result.needle : hit.prefix || ''))),
          group.hits.length > GROUP_LINES ? h('button', { type: 'button', class: 'hit-more', onClick: () => openHit(group, group.hits[0]) }, `+${group.hits.length - GROUP_LINES} more lines in this file`) : null);
      });
      return h('div', { class: 'code-section' },
        sectionHead('Found in code', result.total ? `${result.total} line${result.total === 1 ? '' : 's'} · ${groups.length} file${groups.length === 1 ? '' : 's'}` : '0'),
        notes, blocks);
    }

    // Runs both searches for the current query: names at once, code once it is loaded.
    async function runSearch({ autoOpen = true } = {}) {
      syncTitle();
      const searchId = ++state.searchId;
      const parsed = parseSearchInput(state.query);
      await loadLists();
      if (searchId !== state.searchId) return;
      if (!parsed.needle) {
        state.result = null;
        paintList();
        return;
      }
      state.result = { loading: true };
      paintList();
      try {
        const code = await loadCode();
        if (searchId !== state.searchId) return;
        state.result = searchCode(code.files, parsed);
        status.textContent = `${code.files.length} files · code loaded ${formatDateTime(new Date(code.loadedAt).toISOString())}`;
      } catch (error) {
        if (searchId !== state.searchId) return;
        state.result = { error };
      }
      paintList();
      if (autoOpen) openBest(parsed);
    }

    // Opens the most likely answer: an exact name, else the best code line, else the first name.
    function openBest(parsed) {
      const looksLikeName = !/\s|\|/.test(parsed.needle);
      if (looksLikeName) {
        for (const type of TYPES) {
          const exact = nameMatches(type, parsed.needle).find((entry) => entry.score === 4);
          if (exact) return openItem(type, exact.item);
        }
      }
      const groups = state.result?.hits ? groupHits(state.result.hits) : [];
      if (groups.length) return openHit(groups[0], groups[0].hits.find((hit) => hit.score === groups[0].best) || groups[0].hits[0]);
      for (const type of TYPES) {
        const first = nameMatches(type, parsed.needle)[0];
        if (first) return openItem(type, first.item);
      }
      return null;
    }

    function itemFor(typeId, id) {
      return cache.lists?.[typeId]?.items.find((item) => item.Id === id) || null;
    }

    function openHit(group, hit) {
      const type = TYPE_BY_ID[group.type];
      const fileId = group.key.split(':')[1];
      const item = itemFor(type.id, fileId) || { Id: fileId, Name: group.name, DeveloperName: group.name };
      const marks = group.hits.filter((other) => other.path === hit.path).map((other) => other.line);
      state.selected = { item, hitKey: `${hit.key}|${hit.path}|${hit.line}` };
      paintList();
      openItem(type, item, { path: hit.path, line: hit.line, marks });
    }


    async function filesForItem(type, item) {
      if (cache.code?.hideManaged === hideManaged()) {
        const files = cache.code.files.filter((file) => file.key === `${type.id}:${item.Id}`);
        if (files.length) return files;
      }
      if (type.bodyField) {
        const result = await client.query(`SELECT Id, ${type.bodyField} FROM ${type.list.match(/FROM (\w+)/)[1]} WHERE Id = '${item.Id}'`);
        return [{ path: `${nameOf(type, item)}.${type.ext}`, text: result.records[0]?.[type.bodyField] || '' }];
      }
      const files = [];
      await bundleFiles(type, [item.Id], (record) => files.push({ path: type.filePath(record, item), text: record.Source || '' }));
      return files.sort((a, b) => fileRank(a.path) - fileRank(b.path) || a.path.localeCompare(b.path));
    }

    function fileRank(path) {
      if (/\.(html|cmp|app)$/.test(path)) return 0;
      if (/(^|\/)[^/]+\.js$/.test(path) && !/(Controller|Helper|Renderer)\.js$/.test(path)) return 1;
      if (/Controller\.js$/.test(path)) return 1;
      if (/Helper\.js$/.test(path)) return 2;
      if (/\.css$/.test(path)) return 3;
      return 4;
    }

    async function openItem(type, item, focus = {}) {
      if (!isValidId(item.Id)) return;
      if (!focus.line) {
        state.selected = { item };
        paintList();
      }
      replace(detail, spinner(`Loading ${nameOf(type, item)}…`));
      const name = nameOf(type, item);
      const head = h('div', { class: 'detail-head' },
        h('span', { class: `nav-icon tree-icon type-${type.id}`, 'aria-hidden': 'true' }, type.icon),
        h('h2', { class: 'mono' }, name),
        badge(type.label.replace(/(Classe|Component|Trigger|Page|Resource)s$/, (m, word) => (word === 'Classe' ? 'Class' : word)), 'neutral'),
        item.ApiVersion ? badge(`v${item.ApiVersion}`, 'neutral') : null,
        item.NamespacePrefix ? badge(item.NamespacePrefix, 'warn') : null,
        item.IsValid === false ? badge('Invalid', 'danger') : null,
        h('span', { class: 'spacer' }),
        h('a', { class: 'btn btn-ghost', href: `https://${client.host}/${item.Id}`, target: '_blank', rel: 'noopener noreferrer', title: 'Open in Salesforce Setup' }, 'Open in Setup ↗'));
      const meta = h('div', { class: 'muted small' }, [
        type.id === 'trigger' && item.TableEnumOrId ? `on ${item.TableEnumOrId}` : null,
        item.LastModifiedDate ? `Last modified ${formatDateTime(item.LastModifiedDate)}${item.LastModifiedBy?.Name ? ` by ${item.LastModifiedBy.Name}` : ''}` : null,
        item.Description || null
      ].filter(Boolean).join('  ·  '));

      if (type.noCode) {
        replace(detail, head, meta, await staticResourceView(item));
        return;
      }
      try {
        const files = await filesForItem(type, item);
        if (state.selected?.item?.Id !== item.Id) return; // user clicked something else meanwhile
        let current = files.find((file) => file.path === focus.path) || files[0];
        const pills = h('div', { class: 'file-pills', role: 'tablist', 'aria-label': 'Files' });
        const actions = h('div', { class: 'row' });
        const codeHost = h('div');
        const paintFile = () => {
          replace(pills, files.length > 1 ? files.map((file) => h('button', {
            type: 'button', role: 'tab', class: `file-pill${file === current ? ' active' : ''}`, 'aria-selected': String(file === current),
            onClick: () => { current = file; paintFile(); }
          }, file.path.split('/').pop())) : []);
          const hidden = current?.text === '(hidden)';
          replace(actions,
            h('span', { class: 'mono small muted' }, current ? current.path : ''),
            current && current.path === focus.path && focus.line ? badge(`line ${focus.line}`, 'warn') : null,
            h('span', { class: 'spacer' }),
            button('Copy', () => copyText(current.text), { kind: 'ghost', disabled: !current || hidden }),
            button('Download', () => download(current.path.split('/').pop(), current.text), { kind: 'ghost', disabled: !current || hidden }));
          if (!current) replace(codeHost, emptyState('No files in this bundle.'));
          else if (hidden) replace(codeHost, h('div', { class: 'info-box' }, 'Code is hidden (managed package).'));
          else {
            const onFocusFile = current.path === focus.path;
            replace(codeHost, numberedCode(current.text, languageFor(current.path, type), {
              marks: onFocusFile ? focus.marks || [focus.line] : [],
              focus: onFocusFile ? focus.line : null
            }));
          }
        };
        paintFile();
        replace(detail, head, meta, pills, actions, codeHost);
      } catch (error) {
        replace(detail, head, errorBox(error));
      }
    }

    async function staticResourceView(item) {
      const info = h('div', { class: 'muted small' }, `${item.ContentType || 'unknown type'} · ${formatBytes(item.BodyLength || 0)}${item.CacheControl ? ` · cache ${item.CacheControl}` : ''}`);
      const host = h('div', { class: 'stack' }, info);
      if (TEXT_TYPES.test(item.ContentType || '') && (item.BodyLength || 0) <= 1024 * 1024) {
        const show = button('Show content', async () => {
          replace(host, info, spinner('Loading content…'));
          try {
            const response = await client.raw('GET', `${client.base}/sobjects/StaticResource/${item.Id}/Body`, { headers: { Accept: '*/*' } });
            if (response.status >= 400) throw new Error(`Could not load the file (HTTP ${response.status}).`);
            const text = typeof response.body === 'string' ? response.body : JSON.stringify(response.body, null, 2);
            replace(host, info, h('div', { class: 'row' }, h('span', { class: 'spacer' }),
              button('Copy', () => copyText(text), { kind: 'ghost' }),
              button('Download', () => download(item.Name, text), { kind: 'ghost' })),
            numberedCode(text, languageForContentType(item.ContentType)));
          } catch (error) {
            replace(host, info, errorBox(error));
          }
        });
        host.append(h('div', { class: 'row' }, show));
      } else {
        host.append(h('div', { class: 'info-box' }, /zip/i.test(item.ContentType || '')
          ? 'This is a zip archive: open it in Setup to download.'
          : 'Binary or large file: open it in Setup to download.'));
      }
      return host;
    }


    paintList();
    loadLists().then(() => paintList());

    return {
      el,
      // Called with the query from the search bar at the top, or from "Find in code" in a debug log.
      show(params = {}) {
        if (typeof params.query !== 'string') return;
        if (params.query === state.query && state.result && !state.result.loading) {
          if (params.autoOpen !== false) openBest(parseSearchInput(state.query));
          return;
        }
        state.query = params.query;
        runSearch({ autoOpen: params.autoOpen !== false });
      },
      query: () => state.query
    };
  }
};
