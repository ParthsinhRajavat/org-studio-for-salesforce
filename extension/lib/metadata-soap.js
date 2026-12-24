// Metadata API (SOAP) request builders and response parsers.
// Builders are pure (unit tested); parsers take a DOM Document from DOMParser.

export function escapeXml(value) {
  return String(value ?? '').replace(/[<>&'"]/g, (ch) => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;'
  }[ch]));
}

export function describeMetadataBody(apiVersion) {
  return `<met:describeMetadata><met:asOfVersion>${escapeXml(apiVersion)}</met:asOfVersion></met:describeMetadata>`;
}

export function listMetadataBody(apiVersion, type, folder) {
  const folderXml = folder ? `<met:folder>${escapeXml(folder)}</met:folder>` : '';
  return `<met:listMetadata><met:queries><met:type>${escapeXml(type)}</met:type>${folderXml}</met:queries>`
    + `<met:asOfVersion>${escapeXml(apiVersion)}</met:asOfVersion></met:listMetadata>`;
}

export function readMetadataBody(type, fullNames) {
  const names = (Array.isArray(fullNames) ? fullNames : [fullNames])
    .map((name) => `<met:fullNames>${escapeXml(name)}</met:fullNames>`).join('');
  return `<met:readMetadata><met:type>${escapeXml(type)}</met:type>${names}</met:readMetadata>`;
}

// Folder type used to list foldered metadata (reports, dashboards, documents, email templates).
export function folderTypeFor(type) {
  return type === 'EmailTemplate' ? 'EmailFolder' : `${type}Folder`;
}

const byLocalName = (node, name) => [...node.getElementsByTagNameNS('*', name)];
const directChildren = (node, name) => [...node.children].filter((child) => child.localName === name);
const childText = (node, name) => directChildren(node, name)[0]?.textContent ?? '';

export function soapFault(doc) {
  const fault = byLocalName(doc, 'Fault')[0];
  if (!fault) return null;
  return byLocalName(fault, 'faultstring')[0]?.textContent || 'Metadata API error';
}

export function parseDescribeMetadata(doc) {
  return byLocalName(doc, 'metadataObjects').map((node) => ({
    xmlName: childText(node, 'xmlName'),
    directoryName: childText(node, 'directoryName'),
    suffix: childText(node, 'suffix'),
    inFolder: childText(node, 'inFolder') === 'true',
    metaFile: childText(node, 'metaFile') === 'true',
    childXmlNames: directChildren(node, 'childXmlNames').map((child) => child.textContent)
  })).sort((a, b) => a.xmlName.localeCompare(b.xmlName));
}

export function parseListMetadata(doc) {
  return byLocalName(doc, 'result').map((node) => ({
    fullName: childText(node, 'fullName'),
    type: childText(node, 'type'),
    fileName: childText(node, 'fileName'),
    id: childText(node, 'id'),
    namespacePrefix: childText(node, 'namespacePrefix'),
    manageableState: childText(node, 'manageableState'),
    lastModifiedByName: childText(node, 'lastModifiedByName'),
    lastModifiedDate: childText(node, 'lastModifiedDate'),
    createdByName: childText(node, 'createdByName')
  })).sort((a, b) => a.fullName.localeCompare(b.fullName));
}

// readMetadata returns <records xsi:type="..."> elements; empty records mean "not found".
export function readMetadataRecords(doc) {
  return byLocalName(doc, 'records');
}

// Pretty prints an element tree as indented XML without namespace prefixes.
export function prettyXml(node, level = 0) {
  const pad = '  '.repeat(level);
  const elements = [...node.children];
  const name = node.localName;
  if (!elements.length) {
    const text = node.textContent.trim();
    return `${pad}<${name}>${escapeXml(text)}</${name}>`;
  }
  const inner = elements.map((child) => prettyXml(child, level + 1)).join('\n');
  return `${pad}<${name}>\n${inner}\n${pad}</${name}>`;
}
