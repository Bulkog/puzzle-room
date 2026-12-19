// Клавиши: действия и их сочетания (можно переназначить в настройках)
import { getSettings, setSettings } from './settings.js';

export const ACTIONS = [
  ['Кусочки', [
    ['rotL', 'Повернуть против часовой', ['ArrowLeft']],
    ['rotR', 'Повернуть по часовой', ['ArrowRight']],
    ['flip', 'Перевернуть', ['KeyF']],
    ['lock', 'Закрепить / открепить', ['KeyL']],
    ['align', 'Разложить выделенные ровно', ['Space']],
    ['gather', 'Собрать выделенные в кучку', ['Shift+Space']],
    ['spreadApart', 'Раскидать выделенные хаотично', ['Alt+Space']],
    ['selectAll', 'Выделить всё на столе', ['Ctrl+KeyA']],
    ['deselect', 'Снять выделение / вернуть из руки', ['Escape']],
    ['undo', 'Отменить', ['Ctrl+KeyZ']],
    ['handful', 'Высыпать горсть из коробки', ['KeyH']],
  ]],
  ['Вид', [
    ['fitBoard', 'Весь стол', ['Home']],
    ['fitAll', 'Все кусочки', ['End']],
    ['zoomIn', 'Приблизить', ['Equal', 'NumpadAdd']],
    ['zoomOut', 'Отдалить', ['Minus', 'NumpadSubtract']],
    ['panUp', 'Сдвинуть стол вверх', ['ArrowUp']],
    ['panDown', 'Сдвинуть стол вниз', ['ArrowDown']],
    ['preview', 'Картинка-образец', ['KeyR', 'KeyP']],
    ['edges', 'Подсветка краёв', ['KeyB']],
    ['ghost', 'Подложка', ['KeyO']],
    ['minimap', 'Мини-карта', ['KeyM']],
    ['magnifier', 'Лупа (держать)', ['KeyV']],
    ['fullscreen', 'Полный экран', ['F11']],
  ]],
  ['Столы', [
    ['panel', 'Панель столов', ['Tab']],
    ['pocket', 'Карман', ['KeyK']],
    ['newTable', 'Новый мини-стол', ['KeyN']],
    ['parent', 'К родительскому столу', ['Backspace']],
  ]],
  ['Прочее', [
    ['chat', 'Чат', ['Enter']],
    ['clearChat', 'Очистить чат', ['Delete']],
    ['help', 'Справка', ['F1']],
  ]],
];

const DEFAULT_MAP = {};
for (const [, list] of ACTIONS) for (const [id, , keys] of list) DEFAULT_MAP[id] = keys;

export function comboOf(e) {
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && e.code !== 'ShiftLeft' && e.code !== 'ShiftRight') parts.push('Shift');
  parts.push(e.code);
  return parts.join('+');
}

export function keymap() {
  const over = getSettings().keymap || {};
  const map = { ...DEFAULT_MAP, ...over };
  const rev = new Map();
  for (const [id, keys] of Object.entries(map)) for (const k of keys || []) if (k) rev.set(k, id);
  return { map, rev };
}

export function actionFor(e) {
  return keymap().rev.get(comboOf(e)) || null;
}

export function bindingsOf(id) { return keymap().map[id] || []; }

export function setBinding(id, idx, combo) {
  const S = getSettings();
  const km = { ...(S.keymap || {}) };
  const cur = [...(km[id] || DEFAULT_MAP[id] || [])];
  // убираем это сочетание у других действий
  if (combo) {
    for (const [other, keys] of Object.entries({ ...DEFAULT_MAP, ...km })) {
      if (other !== id && (keys || []).includes(combo)) km[other] = keys.filter((k) => k !== combo);
    }
  }
  cur[idx] = combo;
  km[id] = cur.filter(Boolean);
  setSettings({ keymap: km });
}

export function resetKeymap() { setSettings({ keymap: {} }); }

const NAMES = {
  Space: 'Пробел', Escape: 'Esc', Backspace: 'Backspace', Enter: 'Enter', Delete: 'Delete', Tab: 'Tab',
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Equal: '+', Minus: '−', NumpadAdd: 'Num +', NumpadSubtract: 'Num −',
  Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn',
};
export function prettyKey(combo) {
  if (!combo) return '—';
  return combo.split('+').map((p) => NAMES[p] || p.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ')).join(' + ');
}
