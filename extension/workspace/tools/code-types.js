// Code metadata types shared by Code Search and the code browser pages
// (Lightning Web Components, Aura Components, Visualforce Pages and Components).

import { h } from '../../lib/dom.js';
import { highlight } from '../../lib/highlight.js';

export const AURA_SUFFIX = {
  COMPONENT: '.cmp', APPLICATION: '.app', EVENT: '.evt', INTERFACE: '.intf', TOKENS: '.tokens',
  CONTROLLER: 'Controller.js', HELPER: 'Helper.js', RENDERER: 'Renderer.js', STYLE: '.css',
  DOCUMENTATION: '.auradoc', DESIGN: '.design', SVG: '.svg', MODULE: '.js'
};

export const TYPES = [
  { id: 'class', label: 'Apex Classes', icon: 'apex', ext: 'cls', lang: 'apex', bodyField: 'Body',
    list: 'SELECT Id, Name, NamespacePrefix, ApiVersion, Status, IsValid, LengthWithoutComments, LastModifiedDate, LastModifiedBy.Name FROM ApexClass ORDER BY Name',
    detail: (item) => (item.IsValid === false ? 'invalid' : '') },
  { id: 'trigger', label: 'Apex Triggers', icon: 'activations', ext: 'trigger', lang: 'apex', bodyField: 'Body',
    list: 'SELECT Id, Name, NamespacePrefix, ApiVersion, Status, IsValid, TableEnumOrId, LengthWithoutComments, LastModifiedDate, LastModifiedBy.Name FROM ApexTrigger ORDER BY Name',
    detail: (item) => item.TableEnumOrId },
  { id: 'lwc', label: 'Lightning Web Components', icon: 'lightning_component', tooling: true, nameField: 'DeveloperName', bundle: 'LightningComponentBundleId',
    list: 'SELECT Id, DeveloperName, NamespacePrefix, MasterLabel, ApiVersion, Description, LastModifiedDate FROM LightningComponentBundle ORDER BY DeveloperName',
    files: 'SELECT Id, LightningComponentBundleId, FilePath, Format, Source FROM LightningComponentResource',
    filePath: (record) => String(record.FilePath || '').replace(/^lwc\//, ''),
    detail: (item) => item.MasterLabel !== item.DeveloperName ? item.MasterLabel : '' },
  { id: 'aura', label: 'Aura Components', icon: 'custom_component_task', tooling: true, nameField: 'DeveloperName', bundle: 'AuraDefinitionBundleId',
    list: 'SELECT Id, DeveloperName, NamespacePrefix, MasterLabel, ApiVersion, Description, LastModifiedDate FROM AuraDefinitionBundle ORDER BY DeveloperName',
    files: 'SELECT Id, AuraDefinitionBundleId, DefType, Format, Source FROM AuraDefinition',
    filePath: (record, item) => `${item?.DeveloperName || 'bundle'}${AURA_SUFFIX[record.DefType] || `.${String(record.DefType || 'txt').toLowerCase()}`}`,
    detail: (item) => item.MasterLabel !== item.DeveloperName ? item.MasterLabel : '' },
  { id: 'page', label: 'Visualforce Pages', icon: 'visualforce_page', ext: 'page', lang: 'xml', bodyField: 'Markup',
    list: 'SELECT Id, Name, NamespacePrefix, MasterLabel, ApiVersion, LastModifiedDate, LastModifiedBy.Name FROM ApexPage ORDER BY Name',
    detail: (item) => item.MasterLabel !== item.Name ? item.MasterLabel : '' },
  { id: 'component', label: 'Visualforce Components', icon: 'canvas', ext: 'component', lang: 'xml', bodyField: 'Markup',
    list: 'SELECT Id, Name, NamespacePrefix, MasterLabel, ApiVersion, LastModifiedDate, LastModifiedBy.Name FROM ApexComponent ORDER BY Name',
    detail: (item) => item.MasterLabel !== item.Name ? item.MasterLabel : '' },
  { id: 'static', label: 'Static Resources', icon: 'document', noCode: true,
    list: 'SELECT Id, Name, NamespacePrefix, ContentType, BodyLength, CacheControl, LastModifiedDate, LastModifiedBy.Name FROM StaticResource ORDER BY Name',
    detail: (item) => item.ContentType }
];

export const TYPE_BY_ID = Object.fromEntries(TYPES.map((type) => [type.id, type]));
const LINE_PX = 20;

export const nameOf = (type, item) => item[type.nameField || 'Name'];

export function languageFor(path, type) {
  if (type?.lang) return type.lang;
  const ext = String(path).split('.').pop().toLowerCase();
  if (['js', 'cls', 'trigger'].includes(ext)) return 'apex';
  if (['html', 'cmp', 'app', 'evt', 'intf', 'design', 'xml', 'svg', 'auradoc', 'tokens', 'page', 'component'].includes(ext)) return 'xml';
  if (ext === 'json') return 'json';
  return 'text';
}

// Code with line numbers; marked lines get a background band, the focus line is scrolled into view.
// bands: extra colored lines, e.g. [{ line: 4, kind: 'covered' }] for test coverage (class code-mark-<kind>).
export function numberedCode(text, language, { marks = [], focus = null, bands = [] } = {}) {
  const lineCount = String(text).split('\n').length;
  const gutter = h('pre', { class: 'code-gutter', 'aria-hidden': 'true' }, Array.from({ length: lineCount }, (_, i) => i + 1).join('\n'));
  const code = h('pre', { class: 'code-body' });
  code.innerHTML = highlight(language, text); // highlight() escapes every token
  const markSet = new Set(marks);
  const bandEls = [...markSet].filter((line) => line >= 1 && line <= lineCount).map((line) =>
    h('div', { class: `code-mark${line === focus ? ' focus' : ''}`, style: `top:${10 + (line - 1) * LINE_PX}px` }));
  for (const band of bands) {
    if (band.line >= 1 && band.line <= lineCount && /^[a-z]+$/.test(band.kind)) {
      bandEls.push(h('div', { class: `code-mark code-mark-${band.kind}`, style: `top:${10 + (band.line - 1) * LINE_PX}px` }));
    }
  }
  const wrap = h('div', { class: 'code-numbered', tabindex: '0', 'aria-label': 'Source code' }, h('div', { class: 'code-numbered-inner' }, ...bandEls, gutter, code));
  if (focus) requestAnimationFrame(() => { wrap.scrollTop = Math.max(0, (focus - 6) * LINE_PX); });
  return wrap;
}

// Main file first: markup, then the main script, then helpers and styles.
export function fileRank(path) {
  if (/\.(html|cmp|app)$/.test(path)) return 0;
  if (/(^|\/)[^/]+\.js$/.test(path) && !/(Controller|Helper|Renderer)\.js$/.test(path)) return 1;
  if (/Controller\.js$/.test(path)) return 1;
  if (/Helper\.js$/.test(path)) return 2;
  if (/\.css$/.test(path)) return 3;
  return 4;
}
