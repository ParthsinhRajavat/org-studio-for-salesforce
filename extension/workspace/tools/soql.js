// SOQL Editor: one tool tab with its own row of query tabs (like Inspector). Each query tab has
// autocomplete, formatting, field list, history, saved queries, pagination, copy/export and a filter.

import { h, replace, button, spinner, errorBox, emptyState, openDialog, promptText, download, timestampForFile, toast, copyText, formatDateTime, jsonTree, tabs, debounce } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { formatSoql, minifySoql, mainObjectOf } from '../../lib/soql.js';
import { soqlSuggestions } from '../../lib/soql-complete.js';
import { flattenRecord, collectColumns, cellText, toCsv, toTsv, rowMatches, stripAttributes } from '../../lib/records.js';
import { addHistory, getHistory, deleteHistoryItem, getSaved, saveItem, deleteSaved } from '../../lib/storage.js';
import { toolHeader, check, valueNode } from './common.js';

const DEFAULT_QUERY = 'SELECT Id, Name, CreatedDate\nFROM Account\nORDER BY CreatedDate DESC\nLIMIT 100';

const MAX_QUERY_TABS = 20;

// One query tab: editor, results and side panel. pane.setTitle / pane.setDirty update its label.
function createQueryPane(ctx, pane) {
  const { client, org } = ctx;
  const state = {
    rows: [],
    raw: [],
    columns: [],
    totalSize: 0,
    nextRecordsUrl: null,
    page: 0,
    running: false,
    lastQuery: null,
    durationMs: 0,
    filter: ''
  };
  const tooling = check('Tooling API', { title: 'Run against the Tooling API', onChange: () => refreshFields() });
  const includeDeleted = check('Include deleted/archived', { title: 'Use queryAll (data API only)' });
  const isTooling = () => tooling.input.checked;
  const editor = createCodeEditor({
    value: pane.query || DEFAULT_QUERY,
    language: 'soql',
    onRun: () => run(),
    onChange: () => { refreshFields(); syncTab(); },
    minHeight: 170,
    ariaLabel: 'SOQL query',
    complete: (text, caret) => soqlSuggestions(text, caret, {
      describe: (name) => client.describe(name, { tooling: isTooling() }),
      describeGlobal: () => client.describeGlobal({ tooling: isTooling() })
    })
  });
  const status = h('div', { class: 'status-line' });
  const results = h('div', { class: 'stack' }, emptyState('Run a query to see results here.'));
  // Results toolbar: copy / download what is shown, and filter the loaded rows.
  const filterInput = h('input', { type: 'search', class: 'input input-sm results-filter', placeholder: 'Filter results…', 'aria-label': 'Filter results' });
  const filterCount = h('span', { class: 'muted small' });
  const resultBar = h('div', { class: 'results-bar', hidden: true },
    h('div', { class: 'btn-group', role: 'group', 'aria-label': 'Copy and download' },
      h('button', { type: 'button', class: 'btn-group-item', title: 'Copy the rows shown, ready to paste into Excel or Google Sheets', onClick: () => copyRows('excel') }, 'Copy (Excel)'),
      h('button', { type: 'button', class: 'btn-group-item', title: 'Copy the rows shown as CSV text', onClick: () => copyRows('csv') }, 'Copy (CSV)'),
      h('button', { type: 'button', class: 'btn-group-item', title: 'Copy the records shown as JSON', onClick: () => copyRows('json') }, 'Copy (JSON)'),
      h('button', { type: 'button', class: 'btn-group-item', title: 'Download as CSV file (can fetch all records)', onClick: () => exportAs('csv') }, '⬇ CSV'),
      h('button', { type: 'button', class: 'btn-group-item', title: 'Download as JSON file (can fetch all records)', onClick: () => exportAs('json') }, '⬇ JSON')),
    h('span', { class: 'spacer' }),
    filterCount,
    h('label', { class: 'results-filter-wrap' }, h('span', { class: 'results-filter-icon', 'aria-hidden': 'true' }, '⌕'), filterInput));
  filterInput.addEventListener('input', debounce(() => {
    state.filter = filterInput.value.trim();
    state.page = 0;
    renderResults();
  }, 150));
  const sidePanel = h('div', { class: 'stack' });
  const fieldsHost = h('div', { class: 'stack' });
  state.sideTab = 'fields';

  const runButton = button('Run', () => run(), { kind: 'primary', icon: '▶', title: 'Run query (Ctrl+Enter)' });
  const el = h('div', { class: 'stack query-pane' },
    h('div', { class: 'split-wide' },
      h('div', { class: 'stack' },
        h('section', { class: 'card' },
          h('div', { class: 'card-head' },
            h('h2', {}, 'Query'),
            h('span', { class: 'spacer' }),
            tooling, includeDeleted
          ),
          editor.el,
          h('div', { class: 'card-foot' },
            h('span', { class: 'hint' }, h('kbd', {}, 'Ctrl'), '+', h('kbd', {}, 'Space'), ' suggestions  ·  ', h('kbd', {}, 'Ctrl'), '+', h('kbd', {}, 'Enter'), ' run'),
            h('span', { class: 'spacer' }),
            button('Copy', () => copyText(editor.value), { kind: 'ghost' }),
            button('Save…', () => saveCurrent(), { title: 'Save this query' }),
            button('Minify', () => { editor.value = minifySoql(editor.value); }),
            button('Format', () => { editor.value = formatSoql(editor.value); }),
            runButton
          )
        ),
        h('section', { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', {}, 'Results'), h('span', { class: 'spacer' }), status),
          resultBar,
          results
        )
      ),
      h('aside', { class: 'card side-card' }, sidePanel)
    )
  );

  // Tab name follows the object ("Account.soql"); the dot shows the text differs from the last run.
  function syncTab() {
    pane.setTitle(mainObjectOf(editor.value) || 'query');
    pane.setDirty(editor.value.trim() !== (state.lastQuery?.query ?? DEFAULT_QUERY).trim());
  }

  // Field list for the object after FROM; click a field to insert it at the caret.
  let fieldsFor = null;
  const refreshFields = debounce(async () => {
    const objectName = mainObjectOf(editor.value);
    const key = `${isTooling()}:${objectName}`;
    if (key === fieldsFor) return;
    fieldsFor = key;
    if (!objectName) {
      replace(fieldsHost, emptyState('Type FROM <Object> to see its fields.'));
      return;
    }
    replace(fieldsHost, spinner(`Loading ${objectName} fields…`));
    try {
      const describe = await client.describe(objectName, { tooling: isTooling() });
      if (fieldsFor !== key) return;
      const filter = h('input', { type: 'search', class: 'input input-sm', placeholder: `Filter ${describe.fields.length} fields…`, 'aria-label': 'Filter fields' });
      const list = h('div', { class: 'field-list' });
      const paint = () => {
        const needle = filter.value.trim().toLowerCase();
        const fields = describe.fields.filter((field) => !needle || field.name.toLowerCase().includes(needle) || field.label.toLowerCase().includes(needle));
        replace(list, fields.length ? fields.map((field) => h('button', {
          type: 'button',
          class: 'field-row',
          title: `Insert ${field.name}`,
          onClick: () => editor.insertAtCaret(field.name)
        },
        h('span', { class: 'field-name' }, field.name),
        h('span', { class: 'field-type' }, field.type === 'reference' ? `→ ${(field.referenceTo || []).join(', ')}` : field.type),
        h('span', { class: 'field-label' }, field.label))) : emptyState('No matching fields.'));
      };
      filter.addEventListener('input', paint);
      paint();
      replace(fieldsHost, h('div', { class: 'row' }, h('strong', {}, describe.name), h('span', { class: 'muted small' }, describe.label)), filter, list);
    } catch (error) {
      if (fieldsFor === key) replace(fieldsHost, h('div', { class: 'muted small' }, `No fields: ${error.message}`));
    }
  }, 350);

  function setRunning(running) {
    state.running = running;
    runButton.disabled = running;
  }

  async function run() {
    const query = editor.value.trim();
    if (!query || state.running) return;
    setRunning(true);
    replace(results, spinner('Running query…'));
    replace(status);
    const started = performance.now();
    try {
      const page = await client.query(query, { tooling: tooling.input.checked, all: includeDeleted.input.checked });
      state.durationMs = Math.round(performance.now() - started);
      state.raw = page.records;
      state.rows = page.records.map((record) => flattenRecord(record));
      state.totalSize = page.totalSize;
      state.nextRecordsUrl = page.done ? null : page.nextRecordsUrl;
      state.page = 0;
      state.lastQuery = { query, tooling: tooling.input.checked, all: includeDeleted.input.checked };
      state.columns = collectColumns(state.rows);
      await addHistory('soql', { ...state.lastQuery, orgId: org.orgId });
      renderResults();
      renderSide('history');
      syncTab();
    } catch (error) {
      replace(results, errorBox(error));
    } finally {
      setRunning(false);
    }
  }

  async function loadMore(targetCount) {
    while (state.nextRecordsUrl && state.rows.length < targetCount) {
      const page = await client.queryMore(state.nextRecordsUrl);
      state.raw.push(...page.records);
      state.rows.push(...page.records.map((record) => flattenRecord(record)));
      state.nextRecordsUrl = page.done ? null : page.nextRecordsUrl;
    }
    state.columns = collectColumns(state.rows);
  }

  async function goToPage(page) {
    const needed = (page + 1) * ctx.settings.pageSize;
    if (needed > state.rows.length && state.nextRecordsUrl) {
      replace(status, spinner('Loading more records…'));
      try {
        await loadMore(needed);
      } catch (error) {
        toast(error.message, 'error');
      }
    }
    state.page = page;
    renderResults();
  }

  function subqueryButton(value) {
    return button(cellText(value), () => openDialog({
      title: `Sub-query records (${value.totalSize})`,
      wide: true,
      body: jsonTree(stripAttributes(value.records), { expandDepth: 2 })
    }), { kind: 'ghost' });
  }

  // Indexes of loaded rows that pass the results filter.
  function shownIndexes() {
    const all = state.rows.map((_, index) => index);
    return state.filter ? all.filter((index) => rowMatches(state.rows[index], state.filter)) : all;
  }

  function renderResults() {
    const pageSize = ctx.settings.pageSize;
    const shown = shownIndexes();
    const filtering = Boolean(state.filter);
    const knownPages = Math.max(1, Math.ceil((filtering ? shown.length : state.totalSize) / pageSize));
    const start = state.page * pageSize;
    const pageIndexes = shown.slice(start, start + pageSize);
    const pageRows = pageIndexes.map((index) => state.rows[index]);
    resultBar.hidden = !state.rows.length;
    replace(filterCount, filtering
      ? `${shown.length} of ${state.rows.length} loaded row${state.rows.length === 1 ? '' : 's'} match${state.nextRecordsUrl ? ' (go to the last page to load and filter the rest)' : ''}`
      : '');
    replace(status,
      h('span', {}, `${state.totalSize} record${state.totalSize === 1 ? '' : 's'} total`),
      h('span', {}, `${state.rows.length} loaded`),
      h('span', {}, `${state.durationMs} ms`),
      state.lastQuery?.tooling ? h('span', { class: 'badge badge-info' }, 'Tooling') : null,
      h('div', { class: 'pager' },
        button('«', () => goToPage(0), { kind: 'ghost', disabled: state.page === 0, title: 'First page' }),
        button('‹', () => goToPage(state.page - 1), { kind: 'ghost', disabled: state.page === 0, title: 'Previous page' }),
        h('span', {}, `Page ${state.page + 1} of ${knownPages}`),
        button('›', () => goToPage(state.page + 1), { kind: 'ghost', disabled: state.page + 1 >= knownPages, title: 'Next page' }),
        button('»', () => goToPage(knownPages - 1), { kind: 'ghost', disabled: state.page + 1 >= knownPages, title: 'Last page' })
      )
    );
    if (state.rows.length && filtering && !shown.length) {
      replace(results, emptyState(`No loaded row contains “${state.filter}”.`));
      return;
    }
    if (!state.rows.length) {
      replace(results, emptyState('Query returned no records.'));
      return;
    }
    const table = h('table', { class: 'data-table' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '#'), state.columns.map((column) => h('th', { scope: 'col' }, column)))),
      h('tbody', {}, pageRows.map((row, index) => h('tr', {},
        h('td', { class: 'muted' }, String(pageIndexes[index] + 1)),
        state.columns.map((column) => {
          const value = row[column];
          return h('td', {}, value && typeof value === 'object' && value.subquery ? subqueryButton(value) : valueNode(value, ctx));
        })
      )))
    );
    replace(results, h('div', { class: 'table-scroll' }, table));
  }

  async function exportAs(format) {
    if (!state.lastQuery) return;
    if (state.nextRecordsUrl) {
      const choice = await openDialog({
        title: 'Export',
        body: h('p', {}, `${state.rows.length} of ${state.totalSize} records are loaded. Fetch the rest first (up to ${ctx.settings.maxExportRecords})?`),
        actions: [
          { label: 'Cancel', value: null },
          { label: `Export ${state.rows.length} loaded`, value: 'loaded' },
          { label: 'Fetch all and export', kind: 'primary', value: 'all' }
        ]
      });
      if (!choice) return;
      if (choice === 'all') {
        replace(status, spinner('Fetching all records…'));
        try {
          await loadMore(ctx.settings.maxExportRecords);
        } catch (error) {
          toast(error.message, 'error');
        }
        renderResults();
      }
    }
    const name = `${mainObjectOf(state.lastQuery.query) || 'query'}_${timestampForFile()}`;
    if (format === 'csv') {
      download(`${name}.csv`, `\ufeff${toCsv(state.rows, state.columns)}`, 'text/csv');
    } else {
      download(`${name}.json`, JSON.stringify(stripAttributes(state.raw), null, 2), 'application/json');
    }
    toast(`Exported ${state.rows.length} records.`, 'success');
  }

  // Copies the rows currently shown (all loaded rows, or only those matching the filter).
  async function copyRows(format) {
    const indexes = shownIndexes();
    if (!indexes.length) return;
    const rows = indexes.map((index) => state.rows[index]);
    const text = format === 'json'
      ? JSON.stringify(stripAttributes(indexes.map((index) => state.raw[index])), null, 2)
      : format === 'csv' ? toCsv(rows, state.columns) : toTsv(rows, state.columns);
    const label = { excel: 'for Excel', csv: 'as CSV', json: 'as JSON' }[format];
    await copyText(text, `Copied ${rows.length} row${rows.length === 1 ? '' : 's'} ${label}${state.nextRecordsUrl && !state.filter ? ` (${state.rows.length} of ${state.totalSize} loaded)` : ''}`);
  }

  async function saveCurrent() {
    const query = editor.value.trim();
    if (!query) return;
    const name = await promptText({ title: 'Save query', label: 'Name', value: mainObjectOf(query) || 'My query' });
    if (!name) return;
    await saveItem('soql', { name, query, tooling: tooling.input.checked, all: includeDeleted.input.checked, orgId: org.orgId });
    toast('Query saved.', 'success');
    renderSide('saved');
  }

  function load(item, runNow = false) {
    editor.value = item.query;
    syncTab();
    tooling.input.checked = Boolean(item.tooling);
    includeDeleted.input.checked = Boolean(item.all);
    if (runNow) run();
    else editor.focus();
  }

  function sideItem(item, onDelete, label) {
    return h('div', { class: 'side-item' },
      label ? h('strong', { class: 'small' }, label) : null,
      h('div', { class: 'side-text', title: 'Load into editor', onClick: () => load(item) }, item.query),
      h('div', { class: 'side-meta' },
        item.tooling ? h('span', { class: 'badge badge-info' }, 'Tooling') : null,
        h('span', {}, formatDateTime(item.ts)),
        h('span', { class: 'spacer' }),
        button('Run', () => load(item, true), { kind: 'ghost' }),
        button('✕', onDelete, { kind: 'ghost', title: 'Delete' }))
    );
  }

  async function renderSide(initial = state.sideTab) {
    const history = await getHistory('soql', org.orgId);
    const saved = await getSaved('soql');
    const historyList = () => (history.length
      ? h('div', { class: 'side-list' }, history.map((item) => sideItem(item, async () => { await deleteHistoryItem('soql', item.id); renderSide('history'); })))
      : emptyState(ctx.settings.saveHistory ? 'No history yet for this org.' : 'History is switched off in Settings.'));
    const savedList = () => (saved.length
      ? h('div', { class: 'side-list' }, saved.map((item) => sideItem(item, async () => { await deleteSaved('soql', item.id); renderSide('saved'); }, item.name)))
      : emptyState('No saved queries. Use “Save…”.'));
    const strip = tabs([
      { id: 'fields', label: 'Fields', render: () => fieldsHost },
      { id: 'history', label: `History (${history.length})`, render: historyList },
      { id: 'saved', label: `Saved (${saved.length})`, render: savedList }
    ], { initial });
    strip.addEventListener('click', () => { state.sideTab = strip.active(); });
    state.sideTab = initial;
    replace(sidePanel, strip);
  }

  renderSide();
  refreshFields();
  syncTab();
  if (pane.tooling) tooling.input.checked = true;
  if (pane.run) run();

  return {
    el,
    // Untouched: still the default text and never run, so it can be reused for a new query.
    isPristine: () => !state.lastQuery && editor.value.trim() === DEFAULT_QUERY,
    load(params) {
      editor.value = params.query;
      tooling.input.checked = Boolean(params.tooling);
      syncTab();
      if (params.run) run();
    },
    onShow() {
      renderSide(state.sideTab);
      editor.focus();
    }
  };
}

export default {
  create(ctx) {
    const { org } = ctx;
    const queries = [];
    let active = null;
    let seq = 0;
    const strip = h('div', { class: 'query-tabs', role: 'tablist', 'aria-label': 'Query tabs' });
    const host = h('div', { class: 'query-host' });
    const el = h('div', { class: 'stack' },
      toolHeader('SOQL Editor', `API v${org.apiVersion}`),
      h('div', { class: 'card query-tabs-card' }, strip),
      host);

    strip.addEventListener('wheel', (event) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    }, { passive: false });

    // Same object twice: "Case", "Case (1)", "Case (2)"… like Inspector.
    function labels() {
      const seen = new Map();
      return queries.map((entry) => {
        const count = seen.get(entry.title) || 0;
        seen.set(entry.title, count + 1);
        return count ? `${entry.title} (${count})` : entry.title;
      });
    }

    function syncToolTab() {
      ctx.setTitle?.(queries.length > 1 ? `SOQL (${queries.length})` : 'SOQL Editor');
      ctx.setDirty?.(queries.some((entry) => entry.dirty));
    }

    function paintStrip() {
      const names = labels();
      replace(strip,
        queries.map((entry, index) => h('div', {
          class: `query-tab${entry === active ? ' active' : ''}`,
          role: 'tab',
          'aria-selected': String(entry === active),
          title: entry.dirty ? `${names[index]} · changed, not run yet` : names[index]
        },
        h('button', {
          type: 'button', class: 'query-tab-main',
          onClick: () => select(entry),
          onAuxclick: (event) => { if (event.button === 1) closeQuery(entry); }
        }, names[index]),
        h('button', {
          type: 'button', class: `query-tab-close${entry.dirty ? ' dirty' : ''}`,
          'aria-label': `Close ${names[index]}`, title: 'Close query tab',
          onClick: () => closeQuery(entry)
        }))),
        h('button', { type: 'button', class: 'query-tab-add', title: 'New query tab', 'aria-label': 'New query tab', onClick: () => addQuery() }, '＋'));
      strip.querySelector('.query-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      syncToolTab();
    }

    function select(entry) {
      if (active === entry) return;
      active = entry;
      queries.forEach((other) => { other.api.el.hidden = other !== entry; });
      paintStrip();
      entry.api.onShow();
    }

    function addQuery(params = {}) {
      if (queries.length >= MAX_QUERY_TABS) {
        toast(`Up to ${MAX_QUERY_TABS} query tabs. Close one first.`, 'warn');
        return null;
      }
      seq += 1;
      const entry = { id: seq, title: 'query', dirty: false };
      entry.api = createQueryPane(ctx, {
        query: params.query,
        tooling: params.tooling,
        run: params.run,
        setTitle: (title) => { if (entry.title !== title) { entry.title = title; if (entry.api) paintStrip(); } },
        setDirty: (dirty) => { if (entry.dirty !== dirty) { entry.dirty = dirty; if (entry.api) paintStrip(); } }
      });
      const index = active ? queries.indexOf(active) + 1 : queries.length;
      queries.splice(index, 0, entry);
      entry.api.el.hidden = true;
      host.append(entry.api.el);
      select(entry);
      return entry;
    }

    async function closeQuery(entry) {
      if (entry.dirty) {
        const ok = await openDialog({
          title: 'Close query tab?',
          body: h('p', {}, 'This query was changed and not run yet. Close it anyway?'),
          actions: [{ label: 'Cancel', value: false }, { label: 'Close', kind: 'danger', value: true }]
        });
        if (!ok) return;
      }
      const index = queries.indexOf(entry);
      queries.splice(index, 1);
      entry.api.el.remove();
      if (!queries.length) {
        active = null;
        addQuery();
        return;
      }
      if (active === entry) {
        active = null;
        select(queries[index] || queries[index - 1]);
      } else {
        paintStrip();
      }
    }

    addQuery();

    return {
      el,
      // From other tools ("Query in SOQL"), the + menu or Ctrl+click: a new query tab,
      // unless the current one is untouched.
      show(params) {
        if (!params) return;
        if (params.query && active?.api.isPristine()) {
          active.api.load(params);
          return;
        }
        if (params.query || params.newQuery) addQuery(params.query ? params : {});
      },
      onShow() {
        active?.api.onShow();
      }
    };
  }
};
