// JSON Formatter: format, minify, validate (line/column), sort keys, tree view.

import { h, replace, button, copyText, download, timestampForFile, jsonTree, errorBox } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { formatJson, minifyJson, parseJson } from '../../lib/json-tools.js';
import { toolHeader, check, select } from './common.js';

export default {
  create() {
    let indent = '2';
    let sortKeys = false;
    const input = createCodeEditor({ language: 'json', placeholder: 'Paste JSON here', minHeight: 260, onRun: () => format(), ariaLabel: 'JSON input' });
    const output = createCodeEditor({ language: 'json', readOnly: true, minHeight: 260, ariaLabel: 'JSON output' });
    const message = h('div');
    const tree = h('div');

    const el = h('div', { class: 'stack' },
      toolHeader('JSON Formatter', 'Runs locally; nothing is sent anywhere'),
      h('div', { class: 'toolbar' },
        button('Format', () => format(), { kind: 'primary' }),
        button('Minify', () => minify()),
        button('Validate', () => validate()),
        select([['2', '2 spaces'], ['4', '4 spaces'], ['tab', 'Tabs']], { value: indent, label: 'Indent', onChange: (value) => { indent = value; } }),
        check('Sort keys', { onChange: (checked) => { sortKeys = checked; } }),
        h('span', { class: 'spacer' }),
        button('Copy output', () => copyText(output.value), { kind: 'ghost' }),
        button('Download', () => download(`formatted_${timestampForFile()}.json`, output.value, 'application/json'), { kind: 'ghost' }),
        button('Clear', () => { input.value = ''; output.value = ''; replace(message); replace(tree); }, { kind: 'ghost' })
      ),
      message,
      h('div', { class: 'grid-2' }, h('div', { class: 'stack' }, h('strong', {}, 'Input'), input.el), h('div', { class: 'stack' }, h('strong', {}, 'Output'), output.el)),
      h('details', {}, h('summary', {}, 'Tree view'), tree)
    );

    function showError(result) {
      replace(message, errorBox(new Error(`Invalid JSON${result.line ? ` at line ${result.line}, column ${result.column}` : ''}: ${result.message}`)));
    }

    function format() {
      const result = formatJson(input.value, { indent, sortKeys });
      if (!result.ok) return showError(result);
      output.value = result.text;
      replace(message, h('div', { class: 'info-box' }, `Valid JSON · ${result.text.length.toLocaleString()} characters`));
      replace(tree, jsonTree(JSON.parse(result.text), { expandDepth: 2 }));
      return null;
    }

    function minify() {
      const result = minifyJson(input.value);
      if (!result.ok) return showError(result);
      output.value = result.text;
      replace(message, h('div', { class: 'info-box' }, `Minified · ${result.text.length.toLocaleString()} characters`));
      return null;
    }

    function validate() {
      const result = parseJson(input.value);
      if (!result.ok) return showError(result);
      replace(message, h('div', { class: 'info-box' }, '✓ Valid JSON'));
      return null;
    }

    return { el };
  }
};
