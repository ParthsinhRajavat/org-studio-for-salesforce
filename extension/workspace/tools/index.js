// Tool registry. Modules are loaded on first use.
// needsOrg: false = works without a Salesforce org (local utilities).

export const TOOLS = [
  { id: 'soql', label: 'SOQL Editor', group: 'Query & Data', icon: '⌕', module: './soql.js', needsOrg: true },
  { id: 'record', label: 'Record Viewer', group: 'Query & Data', icon: '▤', module: './record.js', needsOrg: true },
  { id: 'rest', label: 'REST Explorer', group: 'API', icon: '⇄', module: './rest.js', needsOrg: true },
  { id: 'api', label: 'API Explorer', group: 'API', icon: '⌘', module: './api-explorer.js', needsOrg: true },
  { id: 'objects', label: 'Objects & Fields', group: 'Schema', icon: '◫', module: './objects.js', needsOrg: true },
  { id: 'describe', label: 'Describe', group: 'Schema', icon: '{}', module: './describe.js', needsOrg: true },
  { id: 'picklists', label: 'Record Types & Picklists', group: 'Schema', icon: '☰', module: './picklists.js', needsOrg: true },
  { id: 'validation-rules', label: 'Validation Rules', group: 'Schema', icon: '✓', module: './validation-rules.js', needsOrg: true },
  { id: 'code-search', label: 'Code Search', group: 'Code & Automation', icon: '⌕', module: './code-search.js', needsOrg: true, hidden: true },
  { id: 'apex-classes', label: 'Apex Classes', group: 'Code & Automation', icon: '‹›', module: './apex.js', needsOrg: true, options: { mode: 'class' } },
  { id: 'apex-triggers', label: 'Apex Triggers', group: 'Code & Automation', icon: '↯', module: './apex.js', needsOrg: true, options: { mode: 'trigger' } },
  { id: 'flows', label: 'Flows', group: 'Code & Automation', icon: '⤳', module: './flows.js', needsOrg: true },
  { id: 'debug-logs', label: 'Debug Logs', group: 'Debug', icon: '☷', module: './debug-logs.js', needsOrg: true },
  { id: 'anonymous-apex', label: 'Anonymous Apex', group: 'Debug', icon: '▷', module: './anonymous-apex.js', needsOrg: true },
  { id: 'metadata', label: 'Metadata Explorer', group: 'Metadata', icon: '▦', module: './metadata.js', needsOrg: true },
  { id: 'security', label: 'Profiles & Permission Sets', group: 'Security', icon: '◈', module: './security.js', needsOrg: true },
  { id: 'org-info', label: 'Org Info', group: 'Org', icon: 'ℹ', module: './org-info.js', needsOrg: true },
  { id: 'limits', label: 'Limits', group: 'Org', icon: '◔', module: './limits.js', needsOrg: true },
  { id: 'json', label: 'JSON Formatter', group: 'Utilities', icon: '❴❵', module: './json-formatter.js', needsOrg: false },
  { id: 'soql-format', label: 'SOQL Formatter', group: 'Utilities', icon: '¶', module: './soql-formatter.js', needsOrg: false },
  { id: 'settings', label: 'Settings & Data', group: 'Utilities', icon: '⚙', module: './settings.js', needsOrg: false }
];

export function toolById(id) {
  return TOOLS.find((tool) => tool.id === id) || null;
}

export async function loadTool(tool) {
  const module = await import(tool.module);
  return module.default;
}
