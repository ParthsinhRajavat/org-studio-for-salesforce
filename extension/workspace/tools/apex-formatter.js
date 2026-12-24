// Apex Formatter: re-indent and tidy Apex code locally. Nothing is sent to the org.

import { h, button, copyText, toast } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { formatApex } from '../../lib/apex-format.js';
import { toolHeader, select } from './common.js';

export default {
  create() {
    let indent = '    ';
    const input = createCodeEditor({
      language: 'apex',
      placeholder: 'public class Example{\npublic static void run(){\nif(true){System.debug(\'hello\');}\n}\n}',
      minHeight: 320,
      onRun: () => format(),
      ariaLabel: 'Apex input'
    });
    const output = createCodeEditor({ language: 'apex', readOnly: true, minHeight: 320, ariaLabel: 'Formatted Apex' });

    const el = h('div', { class: 'stack' },
      toolHeader('Apex Formatter', 'Runs locally'),
      h('div', { class: 'toolbar' },
        button('Format', () => format(), { kind: 'primary', title: 'Ctrl+Enter' }),
        select([['    ', '4 spaces'], ['  ', '2 spaces'], ['\t', 'Tabs']], { value: indent, label: 'Indent', onChange: (value) => { indent = value; if (output.value) format(); } }),
        h('span', { class: 'spacer' }),
        button('Copy output', () => copyText(output.value), { kind: 'ghost' })
      ),
      h('div', { class: 'muted small' }, 'Fixes indentation, braces and spacing. Your own line breaks inside long statements and SOQL are kept. The code itself is never changed.'),
      h('div', { class: 'grid-2' }, h('div', { class: 'stack' }, h('strong', {}, 'Input'), input.el), h('div', { class: 'stack' }, h('strong', {}, 'Output'), output.el))
    );

    function format() {
      if (!input.value.trim()) {
        toast('Paste Apex code first.', 'warn');
        return;
      }
      output.value = formatApex(input.value, { indent });
    }

    return { el };
  }
};
