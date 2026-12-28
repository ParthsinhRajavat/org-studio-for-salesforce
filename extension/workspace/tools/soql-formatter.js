// SOQL Formatter: format or minify SOQL locally.

import { h, button, copyText, toast } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { formatSoql, minifySoql } from '../../lib/soql.js';
import { toolHeader, check, select, codePanes } from './common.js';

export default {
  create(ctx) {
    let uppercase = true;
    let indent = '  ';
    const input = createCodeEditor({
      language: 'soql',
      placeholder: 'select id, name, (select id from contacts) from account where name like \'a%\' and industry != null order by name limit 10',
      fill: true,
      onRun: () => format(),
      ariaLabel: 'SOQL input'
    });
    const output = createCodeEditor({ language: 'soql', readOnly: true, fill: true, ariaLabel: 'Formatted SOQL' });
    const panes = codePanes({ input, output, inputLabel: 'Input', outputLabel: 'Output' });
    const show = (text) => { output.value = text; panes.update(); };

    const el = h('div', { class: 'stack formatter' },
      toolHeader('SOQL Formatter', 'Runs locally'),
      h('div', { class: 'toolbar' },
        button('Format', () => format(), { kind: 'primary', title: 'Ctrl+Enter' }),
        button('Minify', () => { show(minifySoql(input.value, { uppercase })); }),
        check('Uppercase keywords', { checked: true, onChange: (checked) => { uppercase = checked; } }),
        select([['  ', '2 spaces'], ['    ', '4 spaces'], ['\t', 'Tabs']], { value: indent, label: 'Indent', onChange: (value) => { indent = value; } }),
        h('span', { class: 'spacer' }),
        button('Copy output', () => copyText(output.value), { kind: 'ghost' }),
        button('Open in SOQL Editor', () => {
          if (!output.value.trim()) return;
          ctx.openTool('soql', { query: output.value });
        }, { kind: 'ghost', title: 'Needs an open org' })
      ),
      panes.el
    );

    function format() {
      if (!input.value.trim()) {
        toast('Paste a query first.', 'warn');
        return;
      }
      show(formatSoql(input.value, { uppercase, indent }));
    }

    return { el };
  }
};
