// Official Salesforce Lightning Design System "standard" icons (white glyph on a colored square),
// as used in Salesforce itself. The SVG files in icons/salesforce/ are copied unchanged from
// @salesforce-ux/icons 10.18.1 (CC BY-ND 4.0, see icons/salesforce/LICENSE.txt); each color is the
// icon's official background color from @salesforce-ux/design-system 2.264.3 (bg-standard tokens).

import { h } from './dom.js';

export const SF_ICON_COLORS = {
  account_info: '#5867e8',
  activations: '#9050e9',
  apex: '#032d60',
  canvas: '#939393',
  code_playground: '#107cad',
  code_set: '#107cad',
  connected_apps: '#5867e8',
  custom_component_task: '#5867e8',
  dashboard: '#2f2cb7',
  data_model: '#ff538a',
  data_streams: '#ff538a',
  database: '#ff538a',
  document: '#939393',
  entity: '#ff5d2d',
  environment_hub: '#107cad',
  filter_criteria_rule: '#107cad',
  flow: '#032d60',
  lightning_component: '#939393',
  picklist_type: '#939393',
  query_editor: '#7e2600',
  record_lookup: '#ff538a',
  search: '#1b96ff',
  send_log: '#939393',
  settings: '#396547',
  snippet_alt: '#107cad',
  task2: '#3ba755',
  text_template: '#107cad',
  user_role: '#3ba755',
  visualforce_page: '#ff5d2d'
};

// A colored square with the icon; size and corners come from the given class (nav-icon, icon-tile, ...).
export function sfIcon(name, className) {
  const color = SF_ICON_COLORS[name];
  if (!color) return h('span', { class: className, 'aria-hidden': 'true' });
  return h('span', { class: `${className} sf-icon`, style: { background: color }, 'aria-hidden': 'true' },
    h('img', { src: new URL(`../icons/salesforce/${name}.svg`, import.meta.url).href, alt: '', draggable: 'false' }));
}
