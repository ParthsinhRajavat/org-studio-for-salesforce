// Helpers shared by tools.

import { h, button, copyText } from '../../lib/dom.js';
import { isValidId } from '../../lib/salesforce-hosts.js';

export function toolHeader(title, subtitle, ...actions) {
  return h('div', { class: 'tool-header' },
    h('h1', {}, title),
    subtitle ? h('span', { class: 'muted' }, subtitle) : null,
    h('span', { class: 'spacer' }),
    actions);
}

export function check(label, { checked = false, onChange, title } = {}) {
  const input = h('input', { type: 'checkbox', checked, onChange: () => onChange?.(input.checked) });
  const el = h('label', { class: 'check', title }, input, label);
  el.input = input;
  return el;
}

export function select(options, { value, onChange, label, className = 'input input-sm' } = {}) {
  const el = h('select', { class: className, 'aria-label': label, onChange: () => onChange?.(el.value) },
    options.map((option) => {
      const [optionValue, optionLabel] = Array.isArray(option) ? option : [option, option];
      return h('option', { value: optionValue, selected: optionValue === value }, optionLabel);
    }));
  return el;
}

export function idLink(id, ctx) {
  return h('a', {
    href: '#',
    class: 'mono',
    title: 'Open in Record Viewer',
    onClick: (event) => {
      event.preventDefault();
      ctx.openTool('record', { recordId: id });
    }
  }, id);
}

// Renders a field value for tables: nulls, booleans and record Ids get their own look.
export function valueNode(value, ctx, { linkIds = true } = {}) {
  if (value === null || value === undefined) return h('span', { class: 'cell-null' }, 'null');
  if (typeof value === 'boolean') return h('span', { class: value ? 'bool-true' : 'bool-false' }, String(value));
  if (typeof value === 'object') return h('span', { class: 'mono small' }, JSON.stringify(value));
  const text = String(value);
  if (linkIds && ctx && isValidId(text) && /^[a-zA-Z0-9]{18}$|^[a-zA-Z0-9]{15}$/.test(text) && /\d/.test(text)) {
    return idLink(text, ctx);
  }
  return text;
}

export function flag(value) {
  return value ? h('span', { class: 'bool-true' }, '✓') : h('span', { class: 'bool-false' }, '—');
}

export function copyButton(getText, label = 'Copy') {
  return button(label, () => copyText(typeof getText === 'function' ? getText() : getText), { kind: 'ghost' });
}

// Object picker: input with a datalist of all sObjects (describeGlobal).
export async function objectPicker(client, { placeholder = 'Object API name, e.g. Account', onPick, value = '', filter } = {}) {
  const listId = `objects-${Math.random().toString(36).slice(2)}`;
  const input = h('input', { type: 'text', class: 'input input-mono', list: listId, placeholder, value, 'aria-label': 'Object', autocomplete: 'off' });
  const datalist = h('datalist', { id: listId });
  const el = h('div', { class: 'row' }, input, datalist, button('Open', () => pick(), { kind: 'primary' }));
  const pick = () => {
    const name = input.value.trim();
    if (name) onPick?.(name);
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') pick();
  });
  input.addEventListener('change', () => {
    if ([...datalist.options].some((option) => option.value === input.value.trim())) pick();
  });
  try {
    const global = await client.describeGlobal();
    const objects = filter ? global.sobjects.filter(filter) : global.sobjects;
    datalist.append(...objects.map((sobject) => h('option', { value: sobject.name }, sobject.label)));
  } catch {
    // The picker still works with typed names if describeGlobal fails.
  }
  el.input = input;
  el.setValue = (next) => {
    input.value = next;
  };
  return el;
}

export function setupLink(org, path, label) {
  return h('a', { href: `https://${org.host}${path}`, target: '_blank', rel: 'noopener noreferrer' }, label);
}

export function recordUrl(org, id) {
  return `https://${org.host}/${id}`;
}
