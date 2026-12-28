// Small UI toolkit: element builder, data table, dialogs, JSON tree, toast, downloads.
// All user and Salesforce text goes through textContent (never innerHTML).

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  let pendingValue;
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (/^on/i.test(key)) continue; // never write inline event handler attributes from text
    else if (key === 'value') pendingValue = value;
    else if (['checked', 'disabled', 'selected', 'readOnly', 'multiple', 'hidden'].includes(key)) el[key] = Boolean(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  if (pendingValue !== undefined) el.value = pendingValue;
  return el;
}

export function append(el, children) {
  for (const child of [children].flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function replace(el, ...children) {
  clear(el);
  return append(el, children);
}

// "1 row", "2 rows".
export function rowCount(count) {
  return `${count} ${count === 1 ? 'row' : 'rows'}`;
}

export function button(label, onClick, { kind = 'secondary', title, icon, disabled } = {}) {
  return h('button', { type: 'button', class: `btn btn-${kind}`, title, disabled, onClick }, icon ? h('span', { class: 'btn-icon', 'aria-hidden': 'true' }, icon) : null, label);
}

export function spinner(text = 'Loading…') {
  return h('div', { class: 'loading' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), text);
}

export function errorBox(error) {
  const message = error?.message || String(error);
  return h('div', { class: 'error-box', role: 'alert' },
    h('strong', {}, error?.errorCode ? `${error.errorCode}: ` : 'Error: '), message);
}

export function emptyState(text) {
  return h('div', { class: 'empty' }, text);
}

export function badge(text, kind = 'neutral') {
  return h('span', { class: `badge badge-${kind}` }, text);
}

export function formatDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function debounce(fn, wait = 200) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

let toastHost;
export function toast(message, kind = 'info', ms = 3500) {
  if (!toastHost) {
    toastHost = h('div', { class: 'toast-host', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastHost);
  }
  const item = h('div', { class: `toast toast-${kind}` }, message);
  toastHost.append(item);
  setTimeout(() => item.remove(), ms);
}

export async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(String(text));
    toast(label, 'success', 1800);
  } catch (error) {
    toast(`Copy failed: ${error.message}`, 'error');
  }
}

export function download(filename, text, mime = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const link = h('a', { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function timestampForFile() {
  return new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
}

// Modal dialog. Resolves with the clicked action value, or null when closed.
export function openDialog({ title, body, actions = [{ label: 'Close', value: null }], wide = false, onOpen }) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: `modal${wide ? ' modal-wide' : ''}` });
    const finish = (value) => {
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    const footer = h('div', { class: 'modal-actions' });
    const buttons = actions.map((action) => {
      const btn = button(action.label, () => {
        if (action.validate && !action.validate()) return;
        finish(typeof action.value === 'function' ? action.value() : action.value);
      }, { kind: action.kind || 'secondary' });
      footer.append(btn);
      return { action, btn };
    });
    dialog.append(
      h('div', { class: 'modal-head' }, h('h2', {}, title), button('', () => finish(null), { kind: 'ghost', icon: '✕', title: 'Close' })),
      h('div', { class: 'modal-body' }, body),
      footer
    );
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(null);
    });
    document.body.append(dialog);
    dialog.showModal();
    onOpen?.({ dialog, buttons });
  });
}

// Confirmation before any write. Production-like orgs require typing PRODUCTION.
export async function confirmWrite({ org, title = 'Confirm change', details }) {
  // No org information counts as production: an unknown target is never treated as safe.
  const production = !org || org.isProduction !== false;
  const input = h('input', { type: 'text', class: 'input', placeholder: 'Type PRODUCTION', autocomplete: 'off', 'aria-label': 'Type PRODUCTION to confirm' });
  const orgLine = org ? `${org.label} (${org.kind})` : 'Unknown org';
  const body = h('div', { class: 'confirm-body' },
    production ? h('div', { class: 'warn-box' }, 'Warning: this is a production-type org. Changes are live and may not be reversible.') : null,
    h('p', {}, h('strong', {}, 'Org: '), orgLine),
    h('pre', { class: 'confirm-details' }, details),
    production ? h('label', { class: 'field' }, 'Type PRODUCTION to continue', input) : null
  );
  const result = await openDialog({
    title,
    body,
    actions: [
      { label: 'Cancel', value: false },
      {
        label: 'Run change',
        kind: 'danger',
        value: true,
        validate: () => {
          if (!production) return true;
          const ok = input.value.trim() === 'PRODUCTION';
          if (!ok) input.classList.add('input-invalid');
          return ok;
        }
      }
    ],
    onOpen: () => (production ? input.focus() : null)
  });
  return result === true;
}

export async function promptText({ title, label, value = '', placeholder = '' }) {
  const input = h('input', { type: 'text', class: 'input', value, placeholder, 'aria-label': label });
  const result = await openDialog({
    title,
    body: h('label', { class: 'field' }, label, input),
    actions: [{ label: 'Cancel', value: null }, { label: 'OK', kind: 'primary', value: () => input.value.trim() }],
    onOpen: () => {
      input.focus();
      input.select();
    }
  });
  return result || null;
}

// Collapsible JSON tree. Strings that look like /services/... become links when onLink is given.
export function jsonTree(value, { onLink, expandDepth = 2 } = {}) {
  const root = h('div', { class: 'json-tree' });
  root.append(treeNode(null, value, 0, { onLink, expandDepth }));
  return root;
}

function treeValue(value, onLink) {
  if (value === null) return h('span', { class: 'tok-lit' }, 'null');
  if (typeof value === 'string') {
    if (onLink && /^\/services\//.test(value)) {
      return h('a', { href: '#', class: 'tok-str json-link', onClick: (event) => { event.preventDefault(); onLink(value); } }, JSON.stringify(value));
    }
    return h('span', { class: 'tok-str' }, JSON.stringify(value));
  }
  if (typeof value === 'number') return h('span', { class: 'tok-num' }, String(value));
  // A long number kept exactly by parseJson (lib/json-tools.js).
  if (JSON.isRawJSON?.(value)) return h('span', { class: 'tok-num' }, value.rawJSON);
  if (typeof value === 'boolean') return h('span', { class: 'tok-lit' }, String(value));
  return h('span', {}, String(value));
}

function treeNode(key, value, depth, options) {
  const label = key === null ? null : h('span', { class: 'tok-key' }, `${JSON.stringify(key)}: `);
  if (value === null || typeof value !== 'object' || JSON.isRawJSON?.(value)) {
    return h('div', { class: 'tree-row' }, label, treeValue(value, options.onLink));
  }
  const isArray = Array.isArray(value);
  const entries = isArray ? value.map((item, index) => [index, item]) : Object.entries(value);
  const open = isArray ? '[' : '{';
  const close = isArray ? ']' : '}';
  if (!entries.length) {
    return h('div', { class: 'tree-row' }, label, `${open}${close}`);
  }
  const details = h('details', { class: 'tree-node' });
  if (depth < options.expandDepth) details.open = true;
  const summaryText = isArray ? `${open} ${entries.length} item${entries.length === 1 ? '' : 's'} ${close}` : `${open} ${entries.length} key${entries.length === 1 ? '' : 's'} ${close}`;
  details.append(h('summary', {}, label, h('span', { class: 'tree-summary' }, summaryText)));
  // Children are built on first open to keep big documents fast.
  let built = false;
  const build = () => {
    if (built) return;
    built = true;
    const children = h('div', { class: 'tree-children' });
    for (const [childKey, childValue] of entries) {
      children.append(treeNode(isArray ? childKey : childKey, childValue, depth + 1, options));
    }
    details.append(children);
  };
  if (details.open) build();
  details.addEventListener('toggle', build);
  return details;
}

// Sortable, filterable table. columns: [{ key, label, render?(row), sortValue?(row), width? }]
// onRender(visibleRows) runs after every draw (filter, sort), e.g. to keep "N shown" buttons in step with the filter.
export function dataTable({ columns, rows, onRowClick, filterPlaceholder = 'Filter…', emptyText = 'No rows.', pageSize = 500, toolbar = [], onRender = null }) {
  const state = { filter: '', sortKey: null, sortDir: 1, limit: pageSize };
  const filterInput = h('input', { type: 'search', class: 'input input-sm', placeholder: filterPlaceholder, 'aria-label': filterPlaceholder });
  const count = h('span', { class: 'muted small' });
  const table = h('table', { class: 'data-table' });
  const more = h('div', { class: 'table-more' });
  const wrapper = h('div', { class: 'table-wrap' },
    h('div', { class: 'table-toolbar' }, filterInput, count, h('span', { class: 'spacer' }), toolbar),
    h('div', { class: 'table-scroll' }, table),
    more
  );
  const textOf = (row, column) => {
    const value = column.sortValue ? column.sortValue(row) : row[column.key];
    return value === null || value === undefined ? '' : String(value);
  };

  function visibleRows() {
    const needle = state.filter.toLowerCase();
    let result = needle
      ? rows.filter((row) => columns.some((column) => textOf(row, column).toLowerCase().includes(needle)))
      : rows.slice();
    if (state.sortKey) {
      const column = columns.find((c) => c.key === state.sortKey);
      result.sort((a, b) => {
        const left = column.sortValue ? column.sortValue(a) : a[column.key];
        const right = column.sortValue ? column.sortValue(b) : b[column.key];
        if (typeof left === 'number' && typeof right === 'number') return (left - right) * state.sortDir;
        return String(left ?? '').localeCompare(String(right ?? ''), undefined, { numeric: true }) * state.sortDir;
      });
    }
    return result;
  }

  function render() {
    const visible = visibleRows();
    count.textContent = visible.length === rows.length ? rowCount(rows.length) : `${visible.length} of ${rowCount(rows.length)}`;
    const head = h('thead', {}, h('tr', {}, columns.map((column) => {
      const arrow = state.sortKey === column.key ? (state.sortDir === 1 ? ' ▲' : ' ▼') : '';
      return h('th', {
        scope: 'col',
        style: column.width ? { width: column.width } : undefined,
        tabindex: '0',
        onClick: () => sortBy(column.key),
        onKeydown: (event) => { if (event.key === 'Enter') sortBy(column.key); }
      }, column.label + arrow);
    })));
    const body = h('tbody');
    for (const row of visible.slice(0, state.limit)) {
      const tr = h('tr', { class: onRowClick ? 'clickable' : '' }, columns.map((column) => {
        const content = column.render ? column.render(row) : row[column.key];
        // Date/time columns stay on one line ("05/11/2026, 15:49:57" wrapped and doubled the row height).
        const nowrap = column.nowrap ?? /Date$/.test(column.key || '');
        return h('td', nowrap ? { class: 'nowrap' } : {}, content === null || content === undefined ? '' : content);
      }));
      if (onRowClick) {
        tr.addEventListener('click', (event) => {
          if (event.target.closest('a,button,input')) return;
          table.querySelectorAll('tr.selected').forEach((selected) => selected.classList.remove('selected'));
          tr.classList.add('selected');
          onRowClick(row);
        });
      }
      body.append(tr);
    }
    replace(table, head, body);
    if (!visible.length) body.append(h('tr', {}, h('td', { colspan: columns.length, class: 'muted' }, emptyText)));
    replace(more, visible.length > state.limit
      ? button(`Show ${Math.min(pageSize, visible.length - state.limit)} more (${visible.length - state.limit} hidden)`, () => {
        state.limit += pageSize;
        render();
      }, { kind: 'ghost' })
      : null);
    onRender?.(visible);
  }

  function sortBy(key) {
    state.sortDir = state.sortKey === key ? -state.sortDir : 1;
    state.sortKey = key;
    render();
  }

  filterInput.addEventListener('input', debounce(() => {
    state.filter = filterInput.value.trim();
    state.limit = pageSize;
    render();
  }, 150));
  render();
  wrapper.setRows = (nextRows) => {
    rows = nextRows;
    render();
  };
  wrapper.getVisibleRows = visibleRows;
  return wrapper;
}

// Simple tab strip. tabs: [{ id, label, render() -> Node }]
export function tabs(items, { initial } = {}) {
  const strip = h('div', { class: 'tabs', role: 'tablist' });
  const panel = h('div', { class: 'tab-panel', role: 'tabpanel' });
  const cache = new Map();
  let active;
  const select = (id) => {
    active = id;
    strip.querySelectorAll('.tab').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.id === id)));
    if (!cache.has(id)) {
      const item = items.find((entry) => entry.id === id);
      cache.set(id, h('div', { class: 'tab-content' }, item.render()));
    }
    replace(panel, cache.get(id));
  };
  for (const item of items) {
    strip.append(h('button', { type: 'button', class: 'tab', role: 'tab', dataset: { id: item.id }, onClick: () => select(item.id) }, item.label));
  }
  const el = h('div', { class: 'tabs-wrap' }, strip, panel);
  select(initial || items[0].id);
  el.select = select;
  el.active = () => active;
  return el;
}

export function keyValueTable(entries) {
  return h('table', { class: 'kv-table' }, h('tbody', {}, entries.map(([key, value]) => h('tr', {},
    h('th', { scope: 'row' }, key),
    h('td', {}, value === null || value === undefined || value === '' ? h('span', { class: 'muted' }, '—') : value)
  ))));
}

export function codeBlock(html, { className = '' } = {}) {
  const pre = h('pre', { class: `code-view ${className}` });
  pre.innerHTML = html; // html comes from lib/highlight.js, which escapes every token
  return pre;
}

// Pure: where an item lands when moved from index `from` to the gap before index `gap`
// (gap = 0 … length). Returns the new index, or `from` when nothing changes.
export function reorderTarget(from, gap) {
  return gap > from ? gap - 1 : gap;
}

// Pure: moves one entry of an array in place (from → to) and returns the array.
export function moveItem(list, from, to) {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const [entry] = list.splice(from, 1);
  list.splice(to, 0, entry);
  return list;
}

// Drag-and-drop reordering for a row of tabs. Listens on the (long-lived) container, so items can be
// re-rendered freely; each item needs draggable="true". Keyboard: Ctrl+Shift+← / → on a focused tab.
// onMove(from, to) changes the order and re-renders.
export function makeReorderable(container, { item, onMove }) {
  let from = -1;
  const items = () => [...container.querySelectorAll(item)];
  const clearMarks = () => container.querySelectorAll('.drop-before, .drop-after, .dragging')
    .forEach((el) => el.classList.remove('drop-before', 'drop-after', 'dragging'));
  const afterMiddle = (el, event) => {
    const box = el.getBoundingClientRect();
    return event.clientX > box.left + box.width / 2;
  };
  const finish = (to, refocus) => {
    clearMarks();
    const start = from;
    from = -1;
    if (start < 0 || to === start) return;
    onMove(start, to);
    if (refocus) items()[to]?.querySelector('button')?.focus();
  };
  container.addEventListener('dragstart', (event) => {
    const el = event.target.closest?.(item);
    if (!el || !container.contains(el)) return;
    from = items().indexOf(el);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', el.textContent.trim());
    el.classList.add('dragging');
  });
  container.addEventListener('dragover', (event) => {
    if (from < 0) return;
    const el = event.target.closest?.(item);
    if (!el || !container.contains(el)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const after = afterMiddle(el, event);
    container.querySelectorAll('.drop-before, .drop-after').forEach((other) => { if (other !== el) other.classList.remove('drop-before', 'drop-after'); });
    el.classList.toggle('drop-after', after);
    el.classList.toggle('drop-before', !after);
  });
  container.addEventListener('drop', (event) => {
    if (from < 0) return;
    event.preventDefault();
    const el = event.target.closest?.(item);
    if (!el || !container.contains(el)) return finish(from);
    const gap = items().indexOf(el) + (afterMiddle(el, event) ? 1 : 0);
    finish(reorderTarget(from, gap));
  });
  container.addEventListener('dragend', () => { clearMarks(); from = -1; });
  container.addEventListener('keydown', (event) => {
    if (!event.ctrlKey || !event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    const el = event.target.closest?.(item);
    if (!el || !container.contains(el)) return;
    event.preventDefault();
    const list = items();
    from = list.indexOf(el);
    const to = from + (event.key === 'ArrowRight' ? 1 : -1);
    if (to < 0 || to >= list.length) { from = -1; return; }
    finish(to, true);
  });
}

// Small pop-up menu at a screen point (same look as the work tab menu). items: [{ label, hint, onPick }]
// or null for a separator line. Closes on pick, outside click, Escape or scroll.
export function popupMenu({ x, y, title, items }) {
  document.querySelector('.tab-menu')?.remove();
  const close = () => {
    menu.remove();
    document.removeEventListener('mousedown', away, true);
    document.removeEventListener('keydown', away, true);
    window.removeEventListener('blur', close);
  };
  const menu = h('div', { class: 'tab-menu popup-menu', role: 'menu' },
    title ? h('div', { class: 'tab-menu-title' }, title) : null,
    items.map((entry) => entry
      ? h('button', {
        type: 'button', role: 'menuitem', class: 'tab-menu-item',
        onClick: () => { close(); entry.onPick(); }
      }, h('span', {}, entry.label), entry.hint ? h('span', { class: 'tab-menu-key' }, entry.hint) : null)
      : h('div', { class: 'tab-menu-sep' })));
  const away = (event) => {
    if (event.type === 'keydown' && event.key !== 'Escape') return;
    if (event.type !== 'keydown' && menu.contains(event.target)) return;
    close();
  };
  document.body.append(menu);
  const box = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - box.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - box.height - 8))}px`;
  document.addEventListener('mousedown', away, true);
  document.addEventListener('keydown', away, true);
  window.addEventListener('blur', close);
  menu.querySelector('.tab-menu-item')?.focus();
  return menu;
}
