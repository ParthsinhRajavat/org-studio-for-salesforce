// Tool registry. Modules are loaded on first use.
// needsOrg: false = works without a Salesforce org (local utilities).
// icon: name of an official Salesforce standard icon (lib/sf-icons.js, files in icons/salesforce/).

export const TOOLS = [
  { id: 'soql', label: 'SOQL Editor', group: 'Query & Data', icon: 'query_editor', module: './soql.js', needsOrg: true },
  { id: 'record', label: 'Record Viewer', group: 'Query & Data', icon: 'record_lookup', module: './record.js', needsOrg: true },
  { id: 'rest', label: 'REST Explorer', group: 'API', icon: 'connected_apps', module: './rest.js', needsOrg: true },
  { id: 'api', label: 'API Explorer', group: 'API', icon: 'data_streams', module: './api-explorer.js', needsOrg: true },
  { id: 'objects', label: 'Objects & Fields', group: 'Schema', icon: 'entity', module: './objects.js', needsOrg: true },
  { id: 'describe', label: 'Describe', group: 'Schema', icon: 'data_model', module: './describe.js', needsOrg: true },
  { id: 'picklists', label: 'Record Types & Picklists', group: 'Schema', icon: 'picklist_type', module: './picklists.js', needsOrg: true },
  { id: 'validation-rules', label: 'Validation Rules', group: 'Schema', icon: 'filter_criteria_rule', module: './validation-rules.js', needsOrg: true },
  { id: 'code-search', label: 'Code Search', group: 'Code & Automation', icon: 'search', module: './code-search.js', needsOrg: true, hidden: true },
  { id: 'apex-classes', label: 'Apex Classes', group: 'Code & Automation', icon: 'apex', module: './apex.js', needsOrg: true, options: { mode: 'class' } },
  { id: 'apex-triggers', label: 'Apex Triggers', group: 'Code & Automation', icon: 'activations', module: './apex.js', needsOrg: true, options: { mode: 'trigger' } },
  { id: 'apex-tests', label: 'Apex Tests & Coverage', group: 'Code & Automation', icon: 'task2', module: './apex-tests.js', needsOrg: true },
  { id: 'dependencies', label: 'Where Is This Used', group: 'Code & Automation', icon: 'environment_hub', module: './dependencies.js', needsOrg: true },
  { id: 'lwc', label: 'Lightning Web Components', group: 'Code & Automation', icon: 'lightning_component', module: './code-browser.js', needsOrg: true, options: { mode: 'lwc' } },
  { id: 'aura', label: 'Aura Components', group: 'Code & Automation', icon: 'custom_component_task', module: './code-browser.js', needsOrg: true, options: { mode: 'aura' } },
  { id: 'vf-pages', label: 'Visualforce Pages', group: 'Code & Automation', icon: 'visualforce_page', module: './code-browser.js', needsOrg: true, options: { mode: 'page' } },
  { id: 'vf-components', label: 'Visualforce Components', group: 'Code & Automation', icon: 'canvas', module: './code-browser.js', needsOrg: true, options: { mode: 'component' } },
  { id: 'flows', label: 'Flows', group: 'Code & Automation', icon: 'flow', module: './flows.js', needsOrg: true },
  { id: 'debug-logs', label: 'Debug Logs', group: 'Debug', icon: 'send_log', module: './debug-logs.js', needsOrg: true },
  { id: 'anonymous-apex', label: 'Anonymous Apex', group: 'Debug', icon: 'code_playground', module: './anonymous-apex.js', needsOrg: true },
  { id: 'metadata', label: 'Metadata Explorer', group: 'Metadata', icon: 'database', module: './metadata.js', needsOrg: true },
  { id: 'security', label: 'Profiles & Permission Sets', group: 'Security', icon: 'user_role', module: './security.js', needsOrg: true },
  { id: 'org-info', label: 'Org Info', group: 'Org', icon: 'account_info', module: './org-info.js', needsOrg: true },
  { id: 'limits', label: 'Limits', group: 'Org', icon: 'dashboard', module: './limits.js', needsOrg: true },
  { id: 'json', label: 'JSON Formatter', group: 'Utilities', icon: 'code_set', module: './json-formatter.js', needsOrg: false },
  { id: 'soql-format', label: 'SOQL Formatter', group: 'Utilities', icon: 'text_template', module: './soql-formatter.js', needsOrg: false },
  { id: 'apex-format', label: 'Apex Formatter', group: 'Utilities', icon: 'snippet_alt', module: './apex-formatter.js', needsOrg: false },
  { id: 'settings', label: 'Settings & Data', group: 'Utilities', icon: 'settings', module: './settings.js', needsOrg: false }
];

export function toolById(id) {
  return TOOLS.find((tool) => tool.id === id) || null;
}

export async function loadTool(tool) {
  const module = await import(tool.module);
  return module.default;
}
