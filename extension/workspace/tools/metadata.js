// Metadata Explorer (Metadata API): types, components per type, and component definitions (read-only).

import { h, replace, button, spinner, errorBox, emptyState, dataTable, codeBlock, copyText, debounce, keyValueTable, formatDateTime } from '../../lib/dom.js';
import { highlightXml } from '../../lib/highlight.js';
import {
  describeMetadataBody, listMetadataBody, readMetadataBody, folderTypeFor,
  parseDescribeMetadata, parseListMetadata, readMetadataRecords, prettyXml
} from '../../lib/metadata-soap.js';
import { toolHeader, latestOnlyView } from './common.js';

// Foldered types whose built-in "Unfiled Public" folder listMetadata does not return.
const UNFILED_FOLDER_TYPES = new Set(['Report', 'EmailTemplate', 'Document']);

export default {
  async create(ctx) {
    const { client } = ctx;
    const typeFilter = h('input', { type: 'search', class: 'input input-sm', placeholder: 'Filter types…', 'aria-label': 'Filter metadata types' });
    const typeList = h('div', { class: 'list', 'aria-label': 'Metadata types' }, spinner('describeMetadata…'));
    const componentHost = h('div', { class: 'stack' }, emptyState('Select a metadata type.'));
    const componentView = latestOnlyView(componentHost);
    const detail = h('div', { class: 'stack' }, emptyState('Select a component to read its definition.'));
    const detailView = latestOnlyView(detail);
    let types = [];
    let selectedType = null;

    const el = h('div', { class: 'stack' },
      toolHeader('Metadata Explorer', `Metadata API v${client.apiVersion} · read-only`),
      h('div', { class: 'split-3' },
        h('div', { class: 'stack' }, typeFilter, typeList),
        componentHost,
        detail
      )
    );

    function renderTypes() {
      const needle = typeFilter.value.trim().toLowerCase();
      const visible = types.filter((type) => !needle || type.xmlName.toLowerCase().includes(needle) || type.childXmlNames.some((child) => child.toLowerCase().includes(needle)));
      const entries = [];
      for (const type of visible) {
        entries.push({ name: type.xmlName, type, child: false });
        for (const child of type.childXmlNames) {
          if (!needle || child.toLowerCase().includes(needle)) entries.push({ name: child, type, child: true });
        }
      }
      replace(typeList, entries.map((entry) => h('button', {
        type: 'button',
        class: `list-item${entry.name === selectedType ? ' active' : ''}`,
        style: entry.child ? { paddingLeft: '22px' } : undefined,
        onClick: () => openType(entry.name, entry.child ? false : entry.type.inFolder)
      }, entry.name, h('span', { class: 'sub' }, entry.child ? `child of ${entry.type.xmlName}` : `${entry.type.directoryName}${entry.type.inFolder ? ' · in folders' : ''}`))));
    }
    typeFilter.addEventListener('input', debounce(renderTypes, 120));

    async function listComponents(type, inFolder) {
      if (!inFolder) {
        return parseListMetadata(await client.metadata(listMetadataBody(client.apiVersion, type)));
      }
      const folders = parseListMetadata(await client.metadata(listMetadataBody(client.apiVersion, folderTypeFor(type))));
      // listMetadata never returns the built-in "Unfiled Public" folder, but reports, email templates and
      // documents can live there.
      if (UNFILED_FOLDER_TYPES.has(type) && !folders.some((folder) => folder.fullName === 'unfiled$public')) {
        folders.push({ fullName: 'unfiled$public' });
      }
      const components = [];
      for (const folder of folders) {
        components.push(...parseListMetadata(await client.metadata(listMetadataBody(client.apiVersion, type, folder.fullName))));
      }
      return components;
    }

    async function openType(type, inFolder) {
      const draw = componentView.start();
      selectedType = type;
      renderTypes();
      draw(spinner(`listMetadata ${type}…`));
      detailView.start()(emptyState('Select a component to read its definition.'));
      try {
        const components = await listComponents(type, inFolder);
        if (!components.length) {
          draw(emptyState(`No ${type} components.`));
          return;
        }
        draw(dataTable({
          columns: [
            { key: 'fullName', label: `${type} (${components.length})`, render: (row) => h('span', { class: 'mono' }, row.fullName) },
            { key: 'lastModifiedDate', label: 'Modified', render: (row) => h('span', { class: 'small' }, formatDateTime(row.lastModifiedDate)) }
          ],
          rows: components,
          onRowClick: (row) => readComponent(type, row),
          filterPlaceholder: 'Filter components…'
        }));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    async function readComponent(type, component) {
      const draw = detailView.start();
      draw(spinner(`readMetadata ${component.fullName}…`));
      try {
        const doc = await client.metadata(readMetadataBody(type, component.fullName));
        const record = readMetadataRecords(doc)[0];
        const hasContent = record && record.children.length > 0;
        const xml = hasContent ? prettyXml(record) : '';
        draw(h('div', { class: 'panel stack' },
          h('div', { class: 'row' }, h('h2', { class: 'mono' }, component.fullName), h('span', { class: 'spacer' }),
            button('Copy XML', () => copyText(xml), { kind: 'ghost', disabled: !hasContent })),
          keyValueTable([
            ['Type', component.type || type],
            ['File', component.fileName],
            ['Id', component.id],
            ['Namespace', component.namespacePrefix],
            ['Manageable state', component.manageableState],
            ['Created by', component.createdByName],
            ['Last modified', `${formatDateTime(component.lastModifiedDate)}${component.lastModifiedByName ? ` by ${component.lastModifiedByName}` : ''}`]
          ]),
          hasContent
            ? codeBlock(highlightXml(xml))
            : h('div', { class: 'info-box' }, 'readMetadata returned no definition for this component. Some types (for example Apex code, static resources, reports in private folders) are not readable with readMetadata; use the Apex explorers or retrieve with Salesforce CLI.')
        ));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    try {
      types = parseDescribeMetadata(await client.metadata(describeMetadataBody(client.apiVersion)));
      renderTypes();
    } catch (error) {
      replace(typeList, errorBox(error));
    }

    return { el };
  }
};
