// Theme handling: Light / System / Dark switch shared by the workspace and the popup.

import { h } from './dom.js';
import { saveSettings } from './storage.js';

export const THEMES = [
  { value: 'light', label: 'Light', icon: '☀' },
  { value: 'system', label: 'System', icon: '' /* drawn in CSS: half-filled circle */ },
  { value: 'dark', label: 'Dark', icon: '☾' }
];

export function applyTheme(theme) {
  document.documentElement.dataset.theme = THEMES.some((entry) => entry.value === theme) ? theme : 'system';
}

// Segmented button group; saves the choice so every extension page follows it.
export function themeSwitch(current, { compact = false } = {}) {
  const group = h('div', { class: 'theme-switch', role: 'radiogroup', 'aria-label': 'Color theme' });
  const render = (selected) => {
    group.querySelectorAll('button').forEach((btn) => {
      const active = btn.dataset.value === selected;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });
  };
  for (const theme of THEMES) {
    group.append(h('button', {
      type: 'button',
      role: 'radio',
      title: `${theme.label} theme`,
      dataset: { value: theme.value },
      onClick: async () => {
        applyTheme(theme.value);
        render(theme.value);
        await saveSettings({ theme: theme.value });
      }
    }, h('span', { class: `theme-icon theme-icon-${theme.value}`, 'aria-hidden': 'true' }, theme.icon), compact ? null : h('span', { class: 'theme-label' }, theme.label)));
  }
  render(current);
  group.sync = render;
  return group;
}
