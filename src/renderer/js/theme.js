// Применение темы к интерфейсу (CSS-переменные)
import { getSettings, onSettings, THEMES } from './settings.js';
import { platform } from './platform.js';

const FONTS = {
  system: "'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif",
  rounded: "'Nunito', 'Segoe UI Variable Display', 'Trebuchet MS', 'Segoe UI', system-ui, sans-serif",
  serif: "Georgia, 'Palatino Linotype', 'Book Antiqua', 'Times New Roman', serif",
  mono: "'Cascadia Code', Consolas, 'JetBrains Mono', 'Courier New', monospace",
};
export const FONT_NAMES = { system: 'Regular', rounded: 'Soft', serif: 'Serif', mono: 'Monospace' };

function hexToRgb(h) {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, '0')).join('');
}
export function luminance(h) {
  const [r, g, b] = hexToRgb(h);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

let lastZoom = null;

export function applyTheme() {
  const S = getSettings();
  const t = THEMES[S.theme] || THEMES.cozy;
  const ui = { ...t.ui };
  if (S.accent) {
    ui.accent = S.accent;
    ui.accentText = luminance(S.accent) > 0.6 ? '#1a1206' : '#ffffff';
  }
  const r = document.documentElement.style;
  r.setProperty('--bg', ui.bg);
  r.setProperty('--bg2', ui.panel);
  r.setProperty('--bg3', ui.panel2);
  r.setProperty('--line', ui.line);
  r.setProperty('--text', ui.text);
  r.setProperty('--muted', ui.muted);
  r.setProperty('--accent', ui.accent);
  r.setProperty('--accent2', mix(ui.accent, '#ffffff', 0.2));
  r.setProperty('--accent-soft', ui.accent + '33');
  r.setProperty('--accent-text', ui.accentText);
  r.setProperty('--hover', mix(ui.panel2, ui.text, 0.08));
  r.setProperty('--radius', S.radius + 'px');
  r.setProperty('--radius-s', Math.max(4, S.radius * 0.66) + 'px');
  r.setProperty('--font', FONTS[S.font] || FONTS.system);
  r.setProperty('--glass', S.glass ? '0.86' : '1');
  r.setProperty('--blur', S.glass && S.glassBlur ? '12px' : '0px');
  r.setProperty('--hud-opacity', String(S.hudOpacity ?? 1));
  r.setProperty('--hud-btn', ({ compact: 30, normal: 36, large: 44 })[S.hudSize] + 'px');
  r.setProperty('--panel-w', (S.panelWidth || 300) + 'px');
  r.setProperty('--chat-w', (S.chatWidth || 320) + 'px');
  document.documentElement.classList.toggle('light', luminance(ui.bg) > 0.5);
  document.documentElement.classList.toggle('no-anim', !S.animations);
  document.documentElement.classList.toggle('hide-toasts', !S.showToasts);
  document.documentElement.classList.toggle('is-mobile', !!platform.caps.mobile);
  document.documentElement.classList.toggle('mob-cols-2', String(S.mobilePortraitCols) === '2');
  document.documentElement.classList.toggle('hide-mob-fab', S.showMobileFab === false);
  if (lastZoom !== S.uiScale) {
    lastZoom = S.uiScale;
    platform.setZoom(S.uiScale);
  }
}

onSettings(() => applyTheme());
