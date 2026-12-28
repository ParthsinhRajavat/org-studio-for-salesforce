// SOQL Editor: one tool tab with its own row of query tabs (like Inspector). Each query tab has
// autocomplete, formatting, field list, history, saved queries, pagination, copy/export and a filter.

import { h, replace, button, spinner, errorBox, emptyState, openDialog, promptText, download, timestampForFile, toast, copyText, formatDateTime, jsonTree, tabs, debounce, makeReorderable, moveItem } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { formatSoql, minifySoql, mainObjectOf } from '../../lib/soql.js';
import { soqlSuggestions } from '../../lib/soql-complete.js';
import { flattenRecord, collectColumns, cellText, toCsv, toTsv, rowMatches, stripAttributes } from '../../lib/records.js';
import { addHistory, getHistory, deleteHistoryItem, getSaved, saveItem, deleteSaved, getQueryTabs, saveQueryTabs } from '../../lib/storage.js';
import { check, valueNode } from './common.js';

const DEFAULT_QUERY = 'SELECT Id, Name, CreatedDate\nFROM Account\nORDER BY CreatedDate DESC\nLIMIT 100';

const MAX_QUERY_TABS = 20;

// Fields / History / Saved panel on the right: hidden or shown with the thin handle on its left edge.
// One choice for every query tab and org, remembered in this browser (like the left menu).
const SIDE_KEY = 'orgStudio.soqlSideCollapsed';
const SIDE_CLASS = 'soql-side-collapsed';
const isSideCollapsed = () => document.body.classList.contains(SIDE_CLASS);

function syncSideHandle(handle) {
  const collapsed = isSideCollapsed();
  const text = collapsed ? 'Show Fields, History and Saved' : 'Hide Fields, History and Saved';
  handle.title = text;
  handle.setAttribute('aria-label', text);
  handle.setAttribute('aria-expanded', String(!collapsed));
}

function setSideCollapsed(collapsed) {
  document.body.classList.toggle(SIDE_CLASS, collapsed);
  try {
    localStorage.setItem(SIDE_KEY, collapsed ? '1' : '0');
  } catch {
    // Storage blocked: the choice still applies until the page is closed.
  }
  document.querySelectorAll('.side-handle').forEach(syncSideHandle);
}

// Small remembered UI choices (this browser only): wrapped result cells, editor height.
function readLocal(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLocal(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the choice applies until the page is closed.
  }
}

// Result cells: one line each by default (long values end in "…", click shows them whole);
// "Wrap text" shows every value in full like before. One choice for every query tab.
const WRAP_KEY = 'orgStudio.soqlWrap';
const WRAP_CLASS = 'soql-wrap';
const LONG_VALUE = 40;
function setWrap(on) {
  document.body.classList.toggle(WRAP_CLASS, on);
  writeLocal(WRAP_KEY, on ? '1' : '0');
  document.querySelectorAll('.wrap-toggle input').forEach((input) => { input.checked = on; });
}

// Editor height, changed with the drag bar between the query and the results.
const EDITOR_HEIGHT_KEY = 'orgStudio.soqlEditorHeight';
const EDITOR_DEFAULT = 130;
const EDITOR_MIN = 60;
const editorMax = () => Math.max(EDITOR_DEFAULT, window.innerHeight - 340);
const clampEditor = (px) => Math.round(Math.min(editorMax(), Math.max(EDITOR_MIN, px)));
function storedEditorHeight() {
  const value = Number(readLocal(EDITOR_HEIGHT_KEY));
  return Number.isFinite(value) && value > 0 ? clampEditor(value) : EDITOR_DEFAULT;
}

function sideHandle() {
  const handle = h('button', { type: 'button', class: 'side-handle', onClick: () => setSideCollapsed(!isSideCollapsed()) },
    h('span', { class: 'side-handle-arrow', 'aria-hidden': 'true' }),
    h('span', { class: 'side-handle-label', 'aria-hidden': 'true' }, 'Fields · History · Saved'));
  syncSideHandle(handle);
  return handle;
}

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
  const tooling = check('Tooling API', { title: 'Run against the Tooling API', onChange: () => { refreshFields(); pane.onStateChange?.(); } });
  const includeDeleted = check('Include deleted/archived', { title: 'Use queryAll (data API only)', onChange: () => pane.onStateChange?.() });
  // Text the tab dot compares with until the first run: the default query, or the text of a reopened tab.
  const baseline = (pane.query || DEFAULT_QUERY).trim();
  const isTooling = () => tooling.input.checked;
  const editor = createCodeEditor({
    value: pane.query || DEFAULT_QUERY,
    language: 'soql',
    onRun: () => run(),
    onChange: () => { refreshFields(); syncTab(); },
    minHeight: 130,
    ariaLabel: 'SOQL query',
    complete: (text, caret) => soqlSuggestions(text, caret, {
      describe: (name) => client.describe(name, { tooling: isTooling() }),
      describeGlobal: () => client.describeGlobal({ tooling: isTooling() })
    })
  });
  const status = h('div', { class: 'status-line' });
  const results = h('div', { class: 'stack results-body' }, emptyState('Run a query to see results here.'));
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
    filterCount,
    h('label', { class: 'results-filter-wrap' }, h('span', { class: 'results-filter-icon', 'aria-hidden': 'true' }, '⌕'), filterInput));
  filterInput.addEventListener('input', debounce(() => {
    state.filter = filterInput.value.trim();
    state.page = 0;
    if (state.lastQuery) renderResults();
  }, 150));
  const sidePanel = h('div', { class: 'stack' });
  const fieldsHost = h('div', { class: 'stack' });
  state.sideTab = 'fields';

  const runButton = button('Run', () => run(), { kind: 'primary', icon: '▶', title: 'Run query (Ctrl+Enter)' });
  // The tool's row of query tabs is moved into this slot when this tab is shown, so tabs, switches and
  // editor share one card (no separate tab card and no "Query" title row).
  const tabSlot = h('div', { class: 'query-tab-slot' });
  const splitter = h('div', {
    class: 'query-splitter', role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal',
    'aria-label': 'Editor height: drag, or use the arrow keys', title: 'Drag to change the editor height · double-click to reset'
  }, h('span', { class: 'query-splitter-grip', 'aria-hidden': 'true' }));
  const wrapToggle = check('Wrap', { checked: document.body.classList.contains(WRAP_CLASS), title: 'Show long values in full (off: one line per row, click a cell to see it whole)', onChange: (on) => setWrap(on) });
  wrapToggle.classList.add('wrap-toggle');
  const expandButton = button('⤢', () => setExpanded(!el.classList.contains('results-expanded')), { kind: 'ghost', title: 'Expand results (Esc to go back)' });
  expandButton.classList.add('expand-results');
  const el = h('div', { class: 'stack query-pane' },
    h('div', { class: 'split-wide has-side-handle' },
      h('div', { class: 'stack soql-main' },
        h('section', { class: 'card query-card' },
          h('div', { class: 'card-head query-card-head' },
            tabSlot,
            h('span', { class: 'query-switches' }, tooling, includeDeleted)
          ),
          editor.el,
          h('div', { class: 'card-foot' },
            h('span', { class: 'hint' }, h('kbd', {}, 'Ctrl'), '+', h('kbd', {}, 'Space'), ' suggestions  ·  ', h('kbd', {}, 'Ctrl'), '+', h('kbd', {}, 'Enter'), ' run'),
            h('span', { class: 'spacer' }),
            button('Copy', () => copyText(editor.value), { kind: 'ghost' }),
            button('Save…', () => saveCurrent(), { title: 'Save this query' }),
            button('Minify', () => { editor.value = minifySoql(editor.value); syncTab(); }),
            button('Format', () => { editor.value = formatSoql(editor.value); syncTab(); }),
            runButton
          )
        ),
        splitter,
        h('section', { class: 'card results-card' },
          // One row: title, copy / download, filter, counts and pages, wrap, expand.
          h('div', { class: 'card-head results-head' },
            h('h2', {}, 'Results'),
            resultBar,
            h('span', { class: 'spacer' }),
            status,
            wrapToggle,
            expandButton),
          results
        )
      ),
      sideHandle(),
      h('aside', { class: 'card side-card' }, sidePanel)
    )
  );

  // Expanded results: the query part and the side panel step aside, the table gets the whole height.
  function setExpanded(on) {
    el.classList.toggle('results-expanded', on);
    expandButton.textContent = on ? '⤡' : '⤢';
    expandButton.title = on ? 'Back to the query (Esc)' : 'Expand results (Esc to go back)';
    expandButton.setAttribute('aria-pressed', String(on));
    if (!on) editor.focus();
  }
  const onEscape = (event) => {
    if (event.key !== 'Escape' || !el.classList.contains('results-expanded')) return;
    if (el.hidden || !el.isConnected || el.offsetParent === null || document.querySelector('dialog[open]')) return;
    setExpanded(false);
  };
  document.addEventListener('keydown', onEscape);

  // Drag bar: editor height follows the pointer; remembered for every query tab.
  editor.el.style.minHeight = `${EDITOR_MIN}px`;
  const setEditorHeight = (px, save = false) => {
    const height = clampEditor(px);
    editor.el.style.height = `${height}px`;
    if (save) writeLocal(EDITOR_HEIGHT_KEY, String(height));
  };
  setEditorHeight(storedEditorHeight());
  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = editor.el.getBoundingClientRect().height;
    splitter.setPointerCapture(event.pointerId);
    splitter.classList.add('dragging');
    const move = (moveEvent) => setEditorHeight(startHeight + moveEvent.clientY - startY);
    const end = () => {
      splitter.classList.remove('dragging');
      splitter.removeEventListener('pointermove', move);
      splitter.removeEventListener('pointerup', end);
      splitter.removeEventListener('pointercancel', end);
      setEditorHeight(editor.el.getBoundingClientRect().height, true);
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', end);
    splitter.addEventListener('pointercancel', end);
  });
  splitter.addEventListener('dblclick', () => setEditorHeight(EDITOR_DEFAULT, true));
  splitter.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowUp' ? -20 : event.key === 'ArrowDown' ? 20 : 0;
    if (!step) return;
    event.preventDefault();
    setEditorHeight(editor.el.getBoundingClientRect().height + step, true);
  });

  // One-line cells: a click on a long value shows it whole, with Copy.
  const cellValues = new WeakMap();
  results.addEventListener('click', async (event) => {
    if (event.target.closest('a, button, input')) return;
    const cell = event.target.closest('.cell-long');
    const entry = cell && cellValues.get(cell);
    if (!entry || document.body.classList.contains(WRAP_CLASS)) return;
    const text = typeof entry.value === 'object' ? JSON.stringify(entry.value, null, 2) : String(entry.value);
    const choice = await openDialog({
      title: entry.column,
      wide: true,
      body: h('pre', { class: 'cell-full' }, text),
      actions: [{ label: 'Close', value: null }, { label: 'Copy', kind: 'primary', value: 'copy' }]
    });
    if (choice === 'copy') copyText(text);
  });

  // Tab name follows the object ("Account.soql"); the dot shows the text differs from the last run.
  function syncTab() {
    pane.setTitle(mainObjectOf(editor.value) || 'query');
    pane.setDirty(editor.value.trim() !== (state.lastQuery?.query.trim() ?? (pane.restored ? baseline : DEFAULT_QUERY)));
    pane.onStateChange?.();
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
      renderResults();
      syncTab();
      // Saved after showing the result: a full local storage must never hide a query that worked.
      addHistory('soql', { ...state.lastQuery, orgId: org.orgId })
        .then(() => renderSide('history'))
        .catch((error) => toast(`Query ran, but history could not be saved: ${error.message}`, 'warn'));
    } catch (error) {
      // The failed query has no rows: forget the previous result, so Copy / Download / the filter can never
      // hand out rows of the query before (and the filter does not bring its table back over this error).
      Object.assign(state, { raw: [], rows: [], columns: [], totalSize: 0, nextRecordsUrl: null, page: 0, lastQuery: null });
      resultBar.hidden = true;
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

  // Loads more rows of the current result. Run is locked meanwhile, so a new query can never get
  // mixed with rows that are still arriving for the previous one.
  async function loadMoreLocked(targetCount, message) {
    if (state.running) return;
    setRunning(true);
    replace(status, spinner(message));
    try {
      await loadMore(targetCount);
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setRunning(false);
    }
  }

  async function goToPage(page) {
    if (state.running) return;
    const needed = (page + 1) * ctx.settings.pageSize;
    if (needed > state.rows.length && state.nextRecordsUrl) await loadMoreLocked(needed, 'Loading more records…');
    state.page = page;
    renderResults();
  }

  function subqueryButton(value) {
    const subButton = button(cellText(value), () => openDialog({
      title: `Sub-query records (${value.totalSize})`,
      wide: true,
      body: jsonTree(stripAttributes(value.records), { expandDepth: 2 })
    }), { kind: 'ghost' });
    // Small enough to keep the row as tall as the others.
    subButton.classList.add('btn-sm', 'cell-btn');
    return subButton;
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
    // Pages count rows that exist: all of totalSize only while more batches can be loaded
    // (SELECT COUNT() answers totalSize N with no rows, which must not offer N empty pages).
    const available = state.nextRecordsUrl ? state.totalSize : state.rows.length;
    const knownPages = Math.max(1, Math.ceil((filtering ? shown.length : available) / pageSize));
    const start = state.page * pageSize;
    const pageIndexes = shown.slice(start, start + pageSize);
    const pageRows = pageIndexes.map((index) => state.rows[index]);
    resultBar.hidden = !state.rows.length;
    // The filter only sees loaded rows; when more exist, offer to load them (up to the export limit).
    replace(filterCount, filtering
      ? `${shown.length} of ${state.rows.length} loaded row${state.rows.length === 1 ? '' : 's'} match`
      : '',
    filtering && state.nextRecordsUrl
      ? button(`Load all ${state.totalSize} to filter`, async () => {
        await loadMoreLocked(ctx.settings.maxExportRecords, 'Loading all records…');
        renderResults();
      }, { kind: 'ghost', title: `Loads the remaining rows (max ${ctx.settings.maxExportRecords}, see Settings)` })
      : null);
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
      replace(results, emptyState(state.totalSize > 0 ? `Count: ${state.totalSize} (the query returns a number, no rows).` : 'Query returned no records.'));
      return;
    }
    const table = h('table', { class: 'data-table' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '#'), state.columns.map((column) => h('th', { scope: 'col' }, column)))),
      h('tbody', {}, pageRows.map((row, index) => h('tr', {},
        h('td', { class: 'muted' }, String(pageIndexes[index] + 1)),
        state.columns.map((column) => {
          const value = row[column];
          if (value && typeof value === 'object' && value.subquery) return h('td', {}, h('div', { class: 'cell' }, subqueryButton(value)));
          const text = value === null || value === undefined ? '' : (typeof value === 'object' ? JSON.stringify(value) : String(value));
          const long = text.length > LONG_VALUE || text.includes('\n');
          const cell = h('div', { class: long ? 'cell cell-long' : 'cell', title: long ? (text.length > 1000 ? `${text.slice(0, 1000)}…` : text) : undefined }, valueNode(value, ctx));
          if (long) cellValues.set(cell, { column, value });
          return h('td', {}, cell);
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
        await loadMoreLocked(ctx.settings.maxExportRecords, 'Fetching all records…');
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
    tooling.input.checked = Boolean(item.tooling);
    includeDeleted.input.checked = Boolean(item.all);
    // Setting the value from code fires no input event: update the tab dot and the field list here.
    syncTab();
    refreshFields();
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
  if (pane.all) includeDeleted.input.checked = true;
  if (pane.run) run();

  return {
    el,
    // Untouched: still the default text and never run, so it can be reused for a new query.
    isPristine: () => !state.lastQuery && editor.value.trim() === DEFAULT_QUERY,
    // What is remembered for this tab: text and switches, never results.
    getState: () => ({ query: editor.value, tooling: tooling.input.checked, all: includeDeleted.input.checked }),
    load(params) {
      editor.value = params.query;
      tooling.input.checked = Boolean(params.tooling);
      syncTab();
      refreshFields();
      if (params.run) run();
    },
    tabSlot,
    onShow() {
      renderSide(state.sideTab);
      setEditorHeight(storedEditorHeight());
      if (!el.classList.contains('results-expanded')) editor.focus();
    },
    dispose() {
      document.removeEventListener('keydown', onEscape);
      editor.destroy();
    }
  };
}

export default {
  async create(ctx) {
    const { org } = ctx;
    // Open query tabs come back per org (Org Id) after the workspace was closed, unless switched off in Settings.
    // Read at every save (ctx.settings is live), so switching it off in Settings stops saving at once.
    const remember = () => ctx.settings?.rememberQueryTabs !== false;
    let restoring = true;
    let disposed = false;
    // Restore the remembered panel choice before the first query tab is drawn.
    let storedSide = null;
    try {
      storedSide = localStorage.getItem(SIDE_KEY);
    } catch {
      // Storage blocked: panel stays as it is.
    }
    if (storedSide !== null) document.body.classList.toggle(SIDE_CLASS, storedSide === '1');
    if (readLocal(WRAP_KEY) !== null) document.body.classList.toggle(WRAP_CLASS, readLocal(WRAP_KEY) === '1');
    const queries = [];
    let active = null;
    let seq = 0;
    const strip = h('div', { class: 'query-tabs', role: 'tablist', 'aria-label': 'Query tabs' });
    // Drag query tabs to change their order; the order is remembered with the open tabs.
    makeReorderable(strip, {
      item: '.query-tab',
      onMove: (from, to) => {
        moveItem(queries, from, to);
        paintStrip();
        persistSoon();
      }
    });
    const host = h('div', { class: 'query-host' });
    // No title card here: the work tab already says "SOQL Editor" and the API version is in the org bar.
    const el = h('div', { class: 'stack soql-root' }, host);

    // Saves text and switches of every query tab shortly after a change (never results).
    let saveTimer = null;
    function persistNow() {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      if (!remember() || restoring || !queries.length) return;
      saveQueryTabs(org.orgId, { tabs: queries.map((entry) => entry.api.getState()), active: Math.max(0, queries.indexOf(active)) })
        .catch(() => {});
    }
    function persistSoon() {
      if (!remember() || restoring || disposed) return;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(persistNow, 400);
    }
    // Closing the browser tab right after typing: save what is pending.
    const onPageHide = () => persistNow();
    window.addEventListener('pagehide', onPageHide);

    strip.addEventListener('wheel', (event) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    }, { passive: false });

    // Same object twice: "Case", "Case (1)", "Case (2)"… like Inspector.
    // "Case", "Case (1)": numbered in the order the tabs were opened, so a name stays with its tab
    // when tabs are dragged to another place.
    function labels() {
      return queries.map((entry) => {
        const count = queries.filter((other) => other.title === entry.title && other.id < entry.id).length;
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
          draggable: 'true',
          'aria-selected': String(entry === active),
          title: `${entry.dirty ? `${names[index]} · changed, not run yet` : names[index]}\nDrag to move`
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
      entry.api.tabSlot.append(strip);
      paintStrip();
      entry.api.onShow();
      persistSoon();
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
        all: params.all,
        restored: params.restored === true,
        run: params.run,
        onStateChange: () => persistSoon(),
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
      entry.api.dispose?.();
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
      persistSoon();
    }

    // Reopen the tabs this org had last time, or start with one default query.
    const saved = remember() ? await getQueryTabs(org.orgId).catch(() => null) : null;
    if (saved) {
      saved.tabs.forEach((tab) => addQuery({ query: tab.query, tooling: tab.tooling, all: tab.all, restored: true }));
      select(queries[saved.active] || queries[0]);
    } else {
      addQuery();
    }
    restoring = false;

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
      },
      // Work tab closed: save the tabs one last time, then free every query tab (suggestion popups, loaded rows).
      dispose() {
        persistNow();
        disposed = true;
        window.removeEventListener('pagehide', onPageHide);
        queries.forEach((entry) => entry.api.dispose?.());
      }
    };
  }
};
