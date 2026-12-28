// JSON Formatter: format, minify, validate (line/column), sort keys, tree view.

import { h, replace, button, copyText, download, timestampForFile, jsonTree, errorBox, emptyState } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { formatJson, minifyJson, parseJson } from '../../lib/json-tools.js';
import { toolHeader, check, select, codePanes } from './common.js';

export default {
  create(ctx = {}) {
    let indent = '2';
    let sortKeys = false;
    // Output shown as text (editor) or as an expandable tree, in the same box.
    let view = ctx.savedState?.view === 'tree' ? 'tree' : 'text';
    const input = createCodeEditor({ language: 'json', placeholder: 'Paste JSON here', fill: true, onRun: () => format(), ariaLabel: 'JSON input' });
    const output = createCodeEditor({ language: 'json', readOnly: true, fill: true, ariaLabel: 'JSON output' });
    const message = h('div');
    const tree = h('div', { class: 'code-pane-tree', role: 'region', 'aria-label': 'JSON tree' });
    const viewButton = (value, label) => h('button', {
      type: 'button',
      class: 'btn-group-item',
      'aria-pressed': 'false',
      onClick: () => setView(value)
    }, label);
    const textButton = viewButton('text', 'Text');
    const treeButton = viewButton('tree', 'Tree');
    const panes = codePanes({
      input,
      output,
      outputTools: h('div', { class: 'btn-group view-switch', role: 'group', 'aria-label': 'Show output as' }, textButton, treeButton),
      outputBody: h('div', { class: 'code-pane-body' }, output.el, tree)
    });

    const el = h('div', { class: 'stack formatter' },
      toolHeader('JSON Formatter', 'Runs locally; nothing is sent anywhere'),
      h('div', { class: 'toolbar' },
        button('Format', () => format(), { kind: 'primary', title: 'Ctrl+Enter' }),
        button('Minify', () => minify()),
        button('Validate', () => validate()),
        select([['2', '2 spaces'], ['4', '4 spaces'], ['tab', 'Tabs']], { value: indent, label: 'Indent', onChange: (value) => { indent = value; } }),
        check('Sort keys', { onChange: (checked) => { sortKeys = checked; } }),
        h('span', { class: 'spacer' }),
        button('Copy output', () => copyText(output.value), { kind: 'ghost' }),
        button('Download', () => download(`formatted_${timestampForFile()}.json`, output.value, 'application/json'), { kind: 'ghost' }),
        button('Clear', () => { input.value = ''; showOutput(''); replace(message); }, { kind: 'ghost' })
      ),
      message,
      panes.el
    );

    function setView(next) {
      view = next;
      textButton.setAttribute('aria-pressed', String(view === 'text'));
      treeButton.setAttribute('aria-pressed', String(view === 'tree'));
      output.el.hidden = view !== 'text';
      tree.hidden = view !== 'tree';
      // Tree asked for before formatting: build it from the input when that is valid JSON.
      if (view === 'tree' && !tree.childElementCount) drawTree(output.value || input.value);
      // A change of view is a change of the tab: remember it with the open tabs.
      el?.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function drawTree(text) {
      if (!text.trim()) return replace(tree, emptyState('Paste JSON and press Format to see it as a tree.'));
      const result = parseJson(text);
      return replace(tree, result.ok ? jsonTree(result.value, { expandDepth: 2 }) : emptyState('The JSON is not valid yet. Press Validate to see where.'));
    }

    function showOutput(text) {
      output.value = text;
      panes.update();
      replace(tree);
      if (view === 'tree') drawTree(text);
    }

    function showError(result) {
      replace(message, errorBox(new Error(`Invalid JSON${result.line ? ` at line ${result.line}, column ${result.column}` : ''}: ${result.message}`)));
    }

    function format() {
      const result = formatJson(input.value, { indent, sortKeys });
      if (!result.ok) return showError(result);
      showOutput(result.text);
      replace(message, h('div', { class: 'info-box' }, `Valid JSON · ${result.text.length.toLocaleString()} characters`));
      return null;
    }

    function minify() {
      const result = minifyJson(input.value);
      if (!result.ok) return showError(result);
      showOutput(result.text);
      replace(message, h('div', { class: 'info-box' }, `Minified · ${result.text.length.toLocaleString()} characters`));
      return null;
    }

    function validate() {
      const result = parseJson(input.value);
      if (!result.ok) return showError(result);
      replace(message, h('div', { class: 'info-box' }, '✓ Valid JSON'));
      return null;
    }

    // Reopened tab: the JSON pasted last time comes back (very large input is not remembered).
    if (typeof ctx.savedState?.input === 'string') {
      input.value = ctx.savedState.input;
      panes.update();
    }
    setView(view);

    return { el, getState: () => ({ input: input.value, view }) };
  }
};
