// Helpers shared by tools.

import { h, button, copyText, replace, popupMenu, toast } from '../../lib/dom.js';
import { isValidId } from '../../lib/salesforce-hosts.js';

// Panel that only the newest load may draw into. Each load calls view.start() and gets a draw function:
//   const draw = view.start(); draw(spinner()); const data = await ...; draw(result);
// When the user opened something else meanwhile, the older load's draw() does nothing and returns false,
// so a slow answer can never replace a newer one.
export function latestOnlyView(host) {
  let seq = 0;
  return {
    start() {
      const id = ++seq;
      const draw = (...content) => {
        if (id !== seq) return false;
        replace(host, ...content);
        return true;
      };
      draw.isCurrent = () => id === seq;
      return draw;
    },
    // Ignore any load still running (e.g. when the panel is reset).
    cancel() {
      seq++;
    }
  };
}

export function toolHeader(title, subtitle, ...actions) {
  return h('div', { class: 'tool-header' },
    h('h1', {}, title),
    subtitle ? h('span', { class: 'muted' }, subtitle) : null,
    h('span', { class: 'spacer' }),
    actions);
}

// Input and output editors side by side, each with a small head (name, line and character count,
// optional buttons). Used by the formatters; with the "formatter" page class they fill the window.
// Call update() after writing the output so its count is right.
export function codePanes({ input, output, inputLabel = 'Input', outputLabel = 'Output', inputTools = [], outputTools = [], outputBody = null }) {
  const inputMeta = h('span', { class: 'code-pane-meta' });
  const outputMeta = h('span', { class: 'code-pane-meta' });
  const pane = (label, meta, tools, body) => h('div', { class: 'code-pane' },
    h('div', { class: 'code-pane-head' }, h('strong', {}, label), meta, h('span', { class: 'spacer' }), tools),
    body);
  const el = h('div', { class: 'code-panes' },
    pane(inputLabel, inputMeta, inputTools, input.el),
    pane(outputLabel, outputMeta, outputTools, outputBody || output.el));
  const describe = (text) => {
    if (!text) return '';
    const lines = text.split('\n').length;
    return `${lines.toLocaleString()} line${lines === 1 ? '' : 's'} · ${text.length.toLocaleString()} chars`;
  };
  const update = () => {
    inputMeta.textContent = describe(input.value);
    outputMeta.textContent = describe(output.value);
  };
  input.textarea.addEventListener('input', update);
  update();
  return { el, update };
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

// A record Id in a table. Click = menu (like Salesforce Inspector): Show all data (Record Viewer),
// Query record (new SOQL tab), View in Salesforce (Lightning Experience, new browser tab), Copy Id.
// Ctrl / middle-click opens the record in Salesforce directly (the link points there).
export function idLink(id, ctx) {
  return h('a', {
    href: ctx.org ? salesforceUrl(ctx.org, id) : '#',
    target: '_blank',
    rel: 'noopener noreferrer',
    class: 'mono id-link',
    title: 'Click for options · Ctrl+click opens it in Salesforce',
    onClick: (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      idMenu(id, ctx, event.clientX, event.clientY);
    }
  }, id);
}

function idMenu(id, ctx, x, y) {
  // Object name from the key prefix (cached describe), so the Lightning link and query name the object.
  const objectOf = async () => {
    try {
      return (await ctx.client?.objectForId(id))?.name || null;
    } catch {
      return null;
    }
  };
  popupMenu({
    x, y, title: id,
    items: [
      { label: 'Show all data', hint: 'Record Viewer', onPick: () => ctx.openTool('record', { recordId: id }) },
      {
        label: 'Query record', hint: 'SOQL', onPick: async () => {
          const sobject = await objectOf();
          if (!sobject) {
            toast(`No object found for the Id ${id}.`, 'error');
            return;
          }
          ctx.openTool('soql', { query: `SELECT FIELDS(ALL)\nFROM ${sobject}\nWHERE Id = '${id}'\nLIMIT 1`, run: true, newQuery: true });
        }
      },
      ctx.org ? {
        label: 'View in Salesforce', hint: 'Lightning ↗', onPick: async () => {
          window.open(salesforceUrl(ctx.org, id, await objectOf()), '_blank', 'noopener,noreferrer');
        }
      } : null,
      null,
      { label: 'Copy Id', onPick: () => copyText(id) }
    ].filter((entry, index, list) => entry !== null || (index > 0 && index < list.length - 1))
  });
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

// Setup pages for metadata records (Lightning Setup), by Id key prefix. Anything else is a data record
// and opens as a Lightning record page. Never the Classic "/<Id>" page.
const setupPage = (name) => (id) => `/lightning/setup/${name}/page?address=${encodeURIComponent(`/${id}`)}`;
const SETUP_BY_PREFIX = {
  '01p': setupPage('ApexClasses'),
  '01q': setupPage('ApexTriggers'),
  '066': setupPage('ApexPages'),
  '099': setupPage('ApexComponents'),
  '081': setupPage('StaticResources'),
  '101': setupPage('ExternalStrings'),
  '300': setupPage('Flows'),
  '301': (id) => `/builder_platform_interaction/flowBuilder.app?flowId=${id}`,
  '0Rb': () => '/lightning/setup/LightningComponentBundles/home',
  '0Ab': () => '/lightning/setup/LightningComponentBundles/home',
  '00N': () => '/lightning/setup/ObjectManager/home',
  '01I': (id) => `/lightning/setup/ObjectManager/${id}/Details/view`,
  '00e': setupPage('EnhancedProfiles'),
  '0PS': setupPage('PermSets')
};

// Lightning Experience link for any Id (data record or metadata). `sobject` is optional; when known it
// makes the record URL complete (/lightning/r/<Object>/<Id>/view).
export function salesforceUrl(org, id, sobject) {
  const safeId = String(id).replace(/[^a-zA-Z0-9]/g, '');
  const setup = SETUP_BY_PREFIX[safeId.slice(0, 3)];
  if (setup) return `https://${org.host}${setup(safeId)}`;
  return sobject
    ? `https://${org.host}/lightning/r/${encodeURIComponent(sobject)}/${safeId}/view`
    : `https://${org.host}/lightning/r/${safeId}/view`;
}

export function recordUrl(org, id, sobject) {
  return salesforceUrl(org, id, sobject);
}
