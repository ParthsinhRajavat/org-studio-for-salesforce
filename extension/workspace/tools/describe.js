// Describe Global and Object Describe (data and Tooling API), shown as raw JSON.

import { h, replace, button, spinner, errorBox, jsonTree, codeBlock, keyValueTable, copyText, download, timestampForFile } from '../../lib/dom.js';
import { highlightJson } from '../../lib/highlight.js';
import { toolHeader, check, objectPicker } from './common.js';

export default {
  async create(ctx) {
    const { client } = ctx;
    const tooling = check('Tooling API');
    const output = h('div', { class: 'stack' });
    let current = null;
    let asText = false;
    const picker = await objectPicker(client, { onPick: (name) => describeObject(name) });

    const el = h('div', { class: 'stack' },
      toolHeader('Describe', 'Describe Global and Object Describe'),
      h('div', { class: 'panel stack' },
        h('div', { class: 'row' },
          button('Describe Global', () => describeGlobal(), { kind: 'primary' }),
          tooling,
          h('span', { class: 'muted' }, 'or object:'),
          picker
        )
      ),
      output
    );

    function show(title, data, summary) {
      current = { title, data };
      const body = () => (asText ? codeBlock(highlightJson(JSON.stringify(data, null, 2))) : jsonTree(data, { expandDepth: 1 }));
      const holder = h('div', {}, body());
      replace(output,
        h('div', { class: 'panel stack' },
          h('div', { class: 'row' },
            h('h2', {}, title),
            h('span', { class: 'spacer' }),
            check('Show as text', { checked: asText, onChange: (checked) => { asText = checked; replace(holder, body()); } }),
            button('Copy', () => copyText(JSON.stringify(data, null, 2)), { kind: 'ghost' }),
            button('Download', () => download(`${title.replace(/\W+/g, '_')}_${timestampForFile()}.json`, JSON.stringify(data, null, 2), 'application/json'), { kind: 'ghost' })
          ),
          summary ? keyValueTable(summary) : null,
          holder
        ));
    }

    async function describeGlobal() {
      replace(output, spinner('Describe Global…'));
      try {
        const data = await client.describeGlobal({ tooling: tooling.input.checked });
        show(tooling.input.checked ? 'Tooling Describe Global' : 'Describe Global', data, [
          ['Objects', String(data.sobjects.length)],
          ['Custom objects', String(data.sobjects.filter((sobject) => sobject.custom).length)],
          ['Encoding', data.encoding],
          ['Max batch size', String(data.maxBatchSize)]
        ]);
      } catch (error) {
        replace(output, errorBox(error));
      }
    }

    async function describeObject(name) {
      picker.setValue(name);
      replace(output, spinner(`Describing ${name}…`));
      try {
        const data = await client.describe(name, { tooling: tooling.input.checked });
        show(`${data.name} describe${tooling.input.checked ? ' (Tooling)' : ''}`, data, [
          ['Label', `${data.label} / ${data.labelPlural}`],
          ['Key prefix', data.keyPrefix],
          ['Fields', String(data.fields.length)],
          ['Child relationships', String((data.childRelationships || []).length)],
          ['Record types', String((data.recordTypeInfos || []).length)],
          ['URLs', Object.keys(data.urls || {}).join(', ')]
        ]);
      } catch (error) {
        replace(output, errorBox(error));
      }
    }

    describeGlobal();

    return {
      el,
      show(params) {
        if (params?.sobject) describeObject(params.sobject);
      },
      get current() {
        return current;
      }
    };
  }
};
