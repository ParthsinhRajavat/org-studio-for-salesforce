// Lightweight code editor: a textarea over a highlighted <pre> (no third-party code).

import { h } from './dom.js';
import { highlight } from './highlight.js';

// Coloring redraws the whole text, which gets slow on big input (a 250 KB JSON paste took 0.6 s per key).
// Up to SYNC_LIMIT characters it runs on every key. Above that the plain text shows while typing and the
// colors come back after a short pause. Above PLAIN_LIMIT the text stays plain: drawing the colors alone
// would freeze the page for seconds.
const SYNC_LIMIT = 20000;
const PLAIN_LIMIT = 300000;
const PAUSE_MS = 300;

// complete(text, caret) -> Promise<{ items: [{ label, detail, type, insert, reopen }], from, to, context }> turns on the suggestion popup.
// fill: true = no fixed height; the page layout sizes the editor (formatters fill the window).
export function createCodeEditor({ value = '', language = 'text', placeholder = '', onRun, onChange, readOnly = false, minHeight = 160, fill = false, ariaLabel = 'Code editor', complete } = {}) {
  const pre = h('pre', { class: 'editor-highlight', 'aria-hidden': 'true' });
  const textarea = h('textarea', {
    class: 'editor-input',
    spellcheck: 'false',
    autocapitalize: 'off',
    autocomplete: 'off',
    placeholder,
    readOnly,
    'aria-label': ariaLabel
  });
  const wrapper = h('div', {
    class: `code-editor${readOnly ? ' read-only' : ''}${fill ? ' fill' : ''}`,
    style: fill ? undefined : { minHeight: `${minHeight}px`, height: `${minHeight}px` }
  }, pre, textarea);
  let lang = language;

  let paintTimer = null;
  const paint = () => {
    paintTimer = null;
    // highlight() escapes every token; trailing newline keeps the last line visible.
    pre.innerHTML = `${highlight(lang, textarea.value)}\n`;
    pre.scrollTop = textarea.scrollTop;
    pre.scrollLeft = textarea.scrollLeft;
    wrapper.classList.remove('plain');
  };
  const showPlain = () => {
    wrapper.classList.add('plain');
    pre.textContent = '';
  };
  // now: a value set by code (load, format, reopened tab) is colored at once when it is not too big.
  const render = ({ now = false } = {}) => {
    clearTimeout(paintTimer);
    paintTimer = null;
    const size = textarea.value.length;
    if (size > PLAIN_LIMIT) return showPlain();
    if (size <= SYNC_LIMIT || now) return paint();
    showPlain();
    paintTimer = setTimeout(paint, PAUSE_MS);
    return null;
  };

  const suggest = complete && !readOnly ? createSuggest(textarea, wrapper, complete, () => {
    render();
    onChange?.(textarea.value);
  }) : null;

  textarea.addEventListener('input', (event) => {
    render();
    onChange?.(textarea.value);
    suggest?.onInput(event);
  });
  textarea.addEventListener('scroll', () => {
    pre.scrollTop = textarea.scrollTop;
    pre.scrollLeft = textarea.scrollLeft;
  });
  textarea.addEventListener('keydown', (event) => {
    if (suggest?.onKeydown(event)) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      onRun?.();
      return;
    }
    if (event.key === 'Tab' && !readOnly && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      const { selectionStart: start, selectionEnd: end } = textarea;
      textarea.setRangeText('  ', start, end, 'end');
      render();
      onChange?.(textarea.value);
    }
  });

  textarea.value = value;
  render({ now: true });

  return {
    el: wrapper,
    textarea,
    get value() {
      return textarea.value;
    },
    set value(next) {
      textarea.value = next ?? '';
      render({ now: true });
    },
    setLanguage(next) {
      lang = next;
      render({ now: true });
    },
    // Call when the editor is thrown away (closed tab): removes its suggestion popup from the page.
    destroy() {
      clearTimeout(paintTimer);
      suggest?.destroy();
    },
    focus() {
      textarea.focus();
    },
    insertAtCaret(text) {
      textarea.focus();
      textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, 'end');
      render();
      onChange?.(textarea.value);
    },
    closeSuggestions() {
      suggest?.close();
    }
  };
}

// Caret position in page coordinates, measured with a hidden copy of the text.
function caretPoint(textarea, wrapper) {
  const mirror = document.createElement('pre');
  mirror.className = 'editor-highlight';
  mirror.style.visibility = 'hidden';
  mirror.style.overflow = 'hidden';
  mirror.textContent = textarea.value.slice(0, textarea.selectionStart);
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.append(marker);
  wrapper.append(mirror);
  const box = wrapper.getBoundingClientRect();
  const x = box.left + marker.offsetLeft - textarea.scrollLeft;
  const y = box.top + marker.offsetTop - textarea.scrollTop;
  const lineHeight = marker.offsetHeight || 20;
  mirror.remove();
  return { x, y, lineHeight };
}

const AUTO_OPEN = new Set(['object', 'value', 'child-relationship']);

function createSuggest(textarea, wrapper, complete, changed) {
  const list = document.createElement('div');
  list.className = 'suggest';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Suggestions');
  list.hidden = true;
  document.body.append(list);
  let state = null;
  let request = 0;
  let timer = null;

  const close = () => {
    list.hidden = true;
    state = null;
  };

  const accept = (index) => {
    const item = state?.items[index];
    if (!item) return;
    const { from, to } = state;
    close();
    textarea.setRangeText(item.insert, from, to, 'end');
    changed();
    textarea.focus();
    if (item.reopen) open(true);
  };

  const paint = () => {
    list.replaceChildren(...state.items.map((item, index) => {
      const row = document.createElement('div');
      row.className = `suggest-item${index === state.active ? ' active' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === state.active));
      const kind = document.createElement('span');
      kind.className = `suggest-kind kind-${item.kind}`;
      kind.textContent = { field: 'F', relationship: 'R', subquery: 'S', object: 'O', value: 'V', keyword: 'K' }[item.kind] || '•';
      const name = document.createElement('span');
      name.className = 'suggest-label';
      name.textContent = item.label;
      const detail = document.createElement('span');
      detail.className = 'suggest-detail';
      detail.textContent = [item.detail !== item.label ? item.detail : '', item.type].filter(Boolean).join(' · ');
      row.append(kind, name, detail);
      row.addEventListener('mousedown', (event) => {
        event.preventDefault();
        accept(index);
      });
      return row;
    }));
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  };

  async function open(force = false) {
    const id = ++request;
    const caret = textarea.selectionStart;
    if (caret !== textarea.selectionEnd) return close();
    let result;
    try {
      result = await complete(textarea.value, caret);
    } catch {
      return close();
    }
    if (id !== request || document.activeElement !== textarea) return;
    const word = textarea.value.slice(result.from, caret);
    if (!result.items.length || (!force && !word && !AUTO_OPEN.has(result.context))) return close();
    if (result.items.length === 1 && result.items[0].label === word) return close();
    state = { ...result, active: 0 };
    const point = caretPoint(textarea, wrapper);
    list.style.left = `${Math.min(point.x, window.innerWidth - 440)}px`;
    const below = point.y + point.lineHeight + 4;
    list.style.top = below + 300 > window.innerHeight ? `${Math.max(8, point.y - 304)}px` : `${below}px`;
    list.hidden = false;
    paint();
  }

  textarea.addEventListener('blur', () => setTimeout(close, 100));
  textarea.addEventListener('click', close);
  textarea.addEventListener('scroll', close);

  return {
    close,
    // The suggestion list lives on document.body, so it must be removed when its editor goes away.
    destroy() {
      clearTimeout(timer);
      list.remove();
    },
    onInput(event) {
      clearTimeout(timer);
      const typed = event.data || '';
      if (event.inputType?.startsWith('delete') && !state) return;
      if (event.inputType === 'insertFromPaste' || (typed && !/[\w.' =,(]$/.test(typed))) return close();
      timer = setTimeout(() => open(false), 90);
    },
    onKeydown(event) {
      if ((event.ctrlKey || event.metaKey) && event.code === 'Space') {
        event.preventDefault();
        open(true);
        return true;
      }
      if (!state || list.hidden) return false;
      const count = state.items.length;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        state.active = (state.active + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
        paint();
        return true;
      }
      if ((event.key === 'Enter' && !event.ctrlKey && !event.metaKey) || event.key === 'Tab') {
        event.preventDefault();
        accept(state.active);
        return true;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        return true;
      }
      return false;
    }
  };
}
