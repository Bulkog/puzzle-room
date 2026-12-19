// Окно «Внешний вид и настройки» — большая кастомизация

import { LANGS } from './i18n.js';
import { el, modal, toast, confirmBox, PALETTE } from './ui.js';
import { getSettings, setSettings, THEMES, DEFAULTS, applyThemePreset } from './settings.js';
import { TEXTURES, backgroundTile } from './backgrounds.js';
import { FONT_NAMES } from './theme.js';
import { sfx, VOICES, CHIMES, FANFARES, SOUND_SETS } from './sound.js';
import { MUSIC_STYLES } from './music.js';
import { generatePuzzle } from '../../shared/geometry.js';
import { piecePath, backFill } from './sprites.js';
import { iconSvg } from './icons.js';
import { ACTIONS, bindingsOf, setBinding, resetKeymap, prettyKey, comboOf } from './keys.js';
import { getProfile, updateProfile, getProfileCard } from './profile.js';

const TABLE_COLORS = ['#5a4535', '#6b4a33', '#8a6a4a', '#2f5a3c', '#517151', '#8fbc8f', '#2c4a66', '#4682b4', '#7592ac', '#4d4170', '#896262', '#593e3e', '#a68836', '#222222', '#3b3f45', '#666666', '#bbbbbb', '#e8c9cf', '#d8cdb8'];
const OUTSIDE_COLORS = ['#15110d', '#0a0d17', '#101712', '#131019', '#101113', '#000000', '#2a2520', '#cdaab1', '#cfc3b0', '#ffffff'];
const BACK_COLORS = ['#cdb48c', '#e2cfb1', '#d8cfe2', '#cfc6b3', '#f2e6d8', '#bfb8a8', '#9c8466', '#5a6b7a', '#7a4b4b', '#2f3a2f', '#ffffff', '#222222'];
const SELECT_COLORS = ['#ffd27a', '#ffffff', '#7fd3ff', '#8ff0ff', '#e6ff8a', '#ff9d1f', '#ff4f8a', '#ffd1ff', '#9cff9c', '#ff5555'];

export function openSettings(game = null, startTab = 'theme') {
  const S = getSettings();
  const tabs = [
    ['theme', 'palette', 'Темы'],
    ['table', 'table', 'Стол'],
    ['pieces', 'shape', 'Кусочки'],
    ['controls', 'mouse', 'Управление'],
    ['sound', 'sound', 'Звук'],
    ['ui', 'eye', 'Интерфейс'],
    ['keys', 'keyboard', 'Клавиши'],
    ['perf', 'sparkle', 'Качество'],
  ];
  const nav = el('div', { class: 'set-nav' });
  let M = null;
  const pane = el('div', { class: 'set-pane' });
  const body = el('div', { class: 'set-wrap' }, nav, pane);
  let current = startTab;
  const show = (id) => {
    current = id;
    for (const b of nav.children) b.classList.toggle('on', b.dataset.tab === id);
    pane.innerHTML = '';
    pane.append(BUILD[id]());
    pane.scrollTop = 0;
  };
  for (const [id, ic, name] of tabs) nav.append(el('button', { class: 'set-tab', 'data-tab': id, onclick: () => show(id) }, el('span', { html: iconSvg(ic, 18) }), name));
  // читы и ограничения — это правила комнаты, они общие для всех и живут не здесь
  if (game?.openRules) nav.append(el('button', {
    class: 'set-tab', 'data-tip': 'Читы и ограничения — общие для всех игроков этой комнаты',
    onclick: () => { M?.close(); setTimeout(() => game.openRules(), 200); },
  }, el('span', { html: iconSvg('sliders', 18) }), 'Правила комнаты →'));
  nav.append(el('div', { class: 'tb-spacer' }),
    el('button', {
      class: 'set-tab danger', onclick: async () => {
        if (!(await confirmBox('Сбросить все настройки внешнего вида и управления к стандартным? Ник и цвет останутся.', 'Сбросить'))) return;
        const keep = { nickname: S.nickname, color: S.color, lastPort: S.lastPort, lastJoinAddress: S.lastJoinAddress };
        setSettings({ ...DEFAULTS, ...keep });
        show(current);
      },
    }, el('span', { html: iconSvg('reset', 18) }), 'Сбросить всё'));
  M = modal({
    title: 'Мои настройки (только у меня)', width: 900, cls: 'settings-modal', body,
    onClose: async () => {
      const cur = getSettings();
      const prof = getProfile();
      if (prof && (prof.name !== cur.nickname || prof.color !== cur.color)) {
        await updateProfile({ name: cur.nickname, color: cur.color }, { client: game?.client || null });
      } else if (game) {
        game.client.send({ t: 'profile', name: cur.nickname, color: cur.color, card: getProfileCard() });
      }
    },
  });
  show(current);
}

// ---------- элементы формы ----------
function row(label, control, hint) {
  return el('div', { class: 'set-row' },
    el('div', { class: 'set-label' }, label, hint ? el('div', { class: 'set-hint' }, hint) : null),
    el('div', { class: 'set-ctrl' }, control));
}
function toggle(key, onChange) {
  const S = getSettings();
  const i = el('input', { type: 'checkbox', checked: !!S[key] });
  i.addEventListener('change', () => { setSettings({ [key]: i.checked }); onChange?.(i.checked); });
  return el('label', { class: 'switch' }, i, el('span', { class: 'slider-knob' }));
}
function slider(key, min, max, step, fmt = (v) => v, onInput) {
  const S = getSettings();
  const out = el('span', { class: 'set-val' }, fmt(S[key]));
  const i = el('input', { type: 'range', min, max, step, value: S[key] });
  i.addEventListener('input', () => { out.textContent = fmt(+i.value); setSettings({ [key]: +i.value }); onInput?.(+i.value); });
  return el('div', { class: 'set-slider' }, i, out);
}
function segmented(key, options, onChange) {
  const S = getSettings();
  const wrap = el('div', { class: 'seg' });
  for (const [val, label] of options) {
    wrap.append(el('button', {
      class: 'seg-btn' + (String(S[key]) === String(val) ? ' on' : ''),
      onclick: (e) => {
        setSettings({ [key]: val });
        for (const b of wrap.children) b.classList.remove('on');
        e.currentTarget.classList.add('on');
        onChange?.(val);
      },
    }, label));
  }
  return wrap;
}
function colors(key, palette, onChange) {
  const S = getSettings();
  const wrap = el('div', { class: 'swatches' });
  const custom = el('input', { type: 'color', value: S[key] || '#888888', title: 'Свой цвет' });
  const render = () => {
    const cur = getSettings()[key];
    for (const b of wrap.querySelectorAll('.swatch')) b.classList.toggle('on', b.dataset.c === cur);
  };
  for (const c of palette) wrap.append(el('button', { class: 'swatch', 'data-c': c, style: { background: c }, title: c, onclick: () => { setSettings({ [key]: c }); custom.value = c; render(); onChange?.(c); } }));
  custom.addEventListener('input', () => { setSettings({ [key]: custom.value }); render(); onChange?.(custom.value); });
  wrap.append(el('label', { class: 'swatch custom', title: 'Свой цвет' }, custom, '🎨'));
  render();
  return wrap;
}
function section(title, ...rows) {
  return el('div', { class: 'set-section' }, el('div', { class: 'set-section-title' }, title), ...rows);
}
const pct = (v) => Math.round(v * 100) + '%';

// ---------- вкладки ----------
const BUILD = {
  theme() {
    const S = getSettings();
    const grid = el('div', { class: 'theme-grid' });
    for (const [id, t] of Object.entries(THEMES)) {
      const tile = backgroundTile(t.table.tableTexture, t.table.tableColor, 1).toDataURL();
      grid.append(el('button', {
        class: 'theme-card' + (S.theme === id ? ' on' : ''),
        onclick: () => { applyThemePreset(id); for (const c of grid.children) c.classList.remove('on'); grid.children[Object.keys(THEMES).indexOf(id)].classList.add('on'); },
      },
      el('div', { class: 'theme-prev', style: { background: t.ui.bg } },
        el('div', { class: 'tp-bar', style: { background: t.ui.panel, borderColor: t.ui.line } },
          el('i', { style: { background: t.ui.accent } }), el('i', { style: { background: t.ui.muted } }), el('i', { style: { background: t.ui.muted } })),
        el('div', { class: 'tp-table', style: { backgroundImage: `url(${tile})`, backgroundSize: '60px' } },
          el('div', { class: 'tp-piece', style: { background: t.back } }), el('div', { class: 'tp-piece sel', style: { borderColor: t.select } }))),
      el('div', { class: 'theme-name' }, t.name)));
    }
    return el('div', {},
      section('Готовые темы', el('div', { class: 'set-hint' }, 'Тема меняет цвета интерфейса, стол, рубашку и выделение. Потом всё можно подстроить вручную.'), grid),
      section('Интерфейс',
        row('Акцентный цвет', el('div', { class: 'row' }, colors('accent', ['#e9a84c', '#d9925b', '#9ccf6a', '#5fb7e6', '#b592f0', '#e0708f', '#5b8cff', '#ff6b6b', '#3fb39c', '#d0d3d8']),
          el('button', { class: 'btn small', onclick: () => { setSettings({ accent: '' }); toast('Акцент — из темы', 'info', 1200); } }, 'Как в теме'))),
        row('Шрифт', segmented('font', Object.entries(FONT_NAMES))),
        row('Масштаб интерфейса', slider('uiScale', 0.75, 1.5, 0.05, pct), 'Размер всех кнопок и текста'),
        row('Скругление углов', slider('radius', 0, 22, 1, (v) => v + 'px')),
        row('Полупрозрачные панели', toggle('glass')),
        row('Размытие под панелями', toggle('glassBlur'), 'Красиво, но заметно нагружает видеокарту'),
        row('Анимации интерфейса', toggle('animations')),
      ),
      section('Плавающие панели',
        row('Размер кнопок', segmented('hudSize', [['compact', 'Компактные'], ['normal', 'Обычные'], ['large', 'Крупные']])),
        row('Прозрачность панелей в покое', slider('hudOpacity', 0.25, 1, 0.05, pct), 'Под курсором панель всегда непрозрачная'),
        row('Панель зума внизу', toggle('showZoomPill')),
        row('Положение панелей', el('button', { class: 'btn small', onclick: () => { setSettings({ hudPos: {} }); toast('Панели вернулись на места', 'info', 1200); } }, 'Вернуть все на место'), 'Панели можно таскать за точечную ручку слева'),
      ),
    );
  },

  table() {
    const S = getSettings();
    const tex = el('div', { class: 'tex-grid' });
    const renderTex = () => {
      tex.innerHTML = '';
      const cur = getSettings();
      for (const [id, name] of Object.entries(TEXTURES)) {
        const url = backgroundTile(id, cur.tableColor, cur.textureStrength).toDataURL();
        tex.append(el('button', {
          class: 'tex-card' + (cur.tableTexture === id ? ' on' : ''),
          onclick: () => { setSettings({ tableTexture: id }); renderTex(); },
        }, el('div', { class: 'tex-prev', style: { backgroundImage: `url(${url})` } }), el('span', {}, name)));
      }
    };
    renderTex();
    return el('div', {},
      section('Покрытие стола', tex,
        row('Цвет стола', colors('tableColor', TABLE_COLORS, renderTex)),
        row('Сила текстуры', slider('textureStrength', 0, 2, 0.05, pct, () => { clearTimeout(this._t); this._t = setTimeout(renderTex, 200); })),
        row('Размер узора', slider('textureScale', 0.3, 3, 0.05, pct)),
      ),
      section('Вокруг стола',
        row('Цвет пола', colors('outsideColor', OUTSIDE_COLORS)),
        row('Тень от стола', toggle('boardShadow')),
      ),
      section('Зона сборки',
        row('Показывать зону сборки', toggle('showAssembly'), 'Рамка в центре главного стола — место под картинку. Кусочки к ней не липнут, это просто подсказка.'),
        row('Вид рамки', segmented('assemblyStyle', [['dashed', 'Пунктир'], ['solid', 'Линия'], ['corners', 'Уголки'], ['none', 'Нет']])),
        row('Яркость рамки', slider('assemblyOpacity', 0.1, 2, 0.05, pct)),
      ),
      section('Форма и свет',
        row('Скругление углов стола', slider('boardRadius', 0, 3, 0.05, pct)),
        row('Затемнение по краям', slider('vignette', 0, 1, 0.05, pct)),
        row('Сетка на столе', toggle('tableGrid'), 'Тонкие линии размером с кусочек'),
      ),
    );
  },

  pieces() {
    const prev = el('canvas', { class: 'piece-preview' });
    const redraw = () => drawPiecePreview(prev);
    setTimeout(redraw, 0);
    const pattern = segmented('backPattern', [['cardboard', 'Картон'], ['plain', 'Гладкая'], ['dots', 'Горошек'], ['stripes', 'Полоски'], ['logo', 'Логотип']], redraw);
    return el('div', {},
      el('div', { class: 'piece-preview-wrap' }, prev, el('div', { class: 'set-hint' }, 'Предпросмотр. На столе кусочки перерисуются через секунду после изменения.')),
      section('Свет и объём',
        row('Тень под кусочками', slider('pieceShadow', 0, 1, 0.05, pct, redraw)),
        row('Объём (фаска)', slider('pieceBevel', 0, 1.5, 0.05, pct, redraw)),
        row('Направление света', slider('lightAngle', 0, 359, 1, (v) => lightName(v), redraw)),
        row('Контур', slider('outline', 0, 1, 0.05, pct, redraw)),
      ),
      section('Рубашка (обратная сторона)',
        row('Цвет', colors('backColor', BACK_COLORS, redraw)),
        row('Узор', pattern),
      ),
      section('Выделение',
        row('Цвет выделения', colors('selectColor', SELECT_COLORS, redraw)),
        row('Переливание выделенных', toggle('selectPulse')),
        row('Подсветка под курсором', toggle('hoverHighlight')),
        row('Толщина обводки', slider('selectWidth', 1, 6, 0.5, (v) => v + ' px')),
        row('Скорость переливания', slider('pulseSpeed', 0.3, 3, 0.1, (v) => '×' + v.toFixed(1))),
      ),
      section('Поведение',
        row('Кусочек в руке крупнее', slider('dragLift', 1, 1.15, 0.01, (v) => '+' + Math.round((v - 1) * 100) + '%'), 'Будто приподнят над столом'),
        row('Вспышка при соединении', toggle('snapFlash')),
        row('Значок замка на закреплённых', toggle('showLockBadges'), 'По умолчанию выключен — чтобы не закрывал картинку'),
        row('Приглушать закреплённые', slider('lockedDim', 0, 0.6, 0.05, pct)),
        row('Яркость не-краёв при подсветке краёв', slider('edgeDim', 0.03, 0.6, 0.01, pct)),
      ),
    );
  },

  controls() {
    return el('div', {},
      section('Мышь',
        row('Как брать кусочки', segmented('pickMode', [['hold', 'Держать кнопку'], ['click', 'Клик — взять, клик — положить']])),
        row('ЛКМ по пустому месту', segmented('emptyDrag', [['select', 'Рамка выделения'], ['pan', 'Двигать стол']]), 'Стол всегда двигается правой или средней кнопкой'),
        row('Поворот кликом по кусочку', toggle('clickRotate'), 'ЛКМ — влево, ПКМ — вправо. Если выключить, ПКМ по кусочку открывает меню'),
        row('Скорость зума', slider('zoomSpeed', 0.3, 3, 0.1, (v) => '×' + v.toFixed(1))),
        row('Инвертировать колесо', toggle('invertZoom')),
        row('Максимальное приближение', segmented('maxZoom', [[2, 'Обычное'], [4, 'Сильное'], [8, 'Очень сильное']])),
        row('Колесо, пока держишь кусочек', segmented('wheelDuringDrag', [['zoom', 'Зум'], ['rotate', 'Поворот']])),
        row('Порог начала перетаскивания', slider('dragThreshold', 1, 12, 1, (v) => v + ' px'), 'Насколько сдвинуть мышь, чтобы клик стал переносом'),
      ),
      section('Мини-карта и лупа',
        row('Мини-карта', toggle('showMinimap'), 'Включается и клавишей M'),
        row('Размер мини-карты', slider('minimapSize', 140, 400, 10, (v) => v + ' px')),
        row('Увеличение лупы', slider('magnifierZoom', 1.5, 6, 0.1, (v) => '×' + v.toFixed(1)), 'Лупа — держи V'),
        row('Размер лупы', slider('magnifierSize', 140, 480, 10, (v) => v + ' px')),
        row('Высота кармана', slider('pocketHeight', 100, 320, 10, (v) => v + ' px'), 'Карман — K'),
      ),
      section('Клавиатура',
        row('Q W E / A S D / Z X C — прыжки по столу', toggle('boardKeys'), 'Стол делится на 9 частей, клавиши как на сайте jiggie'),
        row('Размер горсти (H)', (() => {
          const S = getSettings();
          const i = el('input', { class: 'input small', type: 'number', min: 1, max: 2000, value: S.handful });
          i.addEventListener('change', () => setSettings({ handful: Math.max(1, +i.value | 0) }));
          return i;
        })(), 'Для режима коробки'),
      ),
    );
  },

  sound() {
    const test = (fn) => el('button', { class: 'btn small', 'data-tip': 'Послушать', onclick: fn }, '▶');
    // выпадающий список звуков + кнопка «послушать»
    const choose = (key, lib, kind) => {
      const sel = el('select', { class: 'input small sound-select' },
        ...Object.entries(lib).map(([id, [name]]) => el('option', { value: id, selected: getSettings()[key] === id }, name)));
      sel.addEventListener('change', () => { setSettings({ [key]: sel.value }); sfx.preview(kind, sel.value); });
      return el('div', { class: 'row' }, sel, test(() => sfx.preview(kind, getSettings()[key])));
    };
    const pane = el('div', {});
    const sets = el('div', { class: 'seg wrap' }, ...Object.entries(SOUND_SETS).map(([id, [name, vals]]) => el('button', {
      class: 'seg-btn', onclick: () => { setSettings(vals); sfx.preview('voice', vals.soundSnap); const p = pane.parentElement; if (p) { p.innerHTML = ''; p.append(BUILD.sound()); } },
    }, name)));
    const musicSel = el('select', { class: 'input small sound-select' },
      ...Object.entries(MUSIC_STYLES).filter(([id]) => id !== 'off').map(([id, name]) => el('option', { value: id, selected: getSettings().music === id }, name)));
    musicSel.addEventListener('change', () => setSettings({ music: musicSel.value, musicOn: true }));
    pane.append(
      section('Звук',
        row('Звуки', toggle('sound')),
        row('Общая громкость', slider('volume', 0, 1, 0.05, pct)),
        row('Эхо комнаты', slider('reverb', 0, 1.5, 0.05, pct, () => { clearTimeout(this._s); this._s = setTimeout(() => sfx.snap(true), 150); })),
        row('Разный тон щелчков', slider('pitchVar', 0, 1.5, 0.05, pct), 'Чтобы звуки не повторялись один в один'),
        row('Стерео', toggle('stereo'), 'Звук высыпания разлетается по сторонам'),
        row('Колокольчик при соединении больших частей', toggle('snapChime')),
        row('Звуки действий других игроков', toggle('remoteSounds')),
      ),
      section('Музыка',
        row('Фоновая музыка', toggle('musicOn'), 'Сочиняется на ходу — каждый раз немного по-новому'),
        row('Стиль', musicSel),
        row('Громкость музыки', slider('musicVolume', 0, 1, 0.05, pct)),
        row('Затихать, когда играет проигрыватель комнаты', toggle('jukeboxDuck')),
        row('Громкость проигрывателя комнаты', slider('jukeboxVolume', 0, 1, 0.05, pct), 'Только у тебя — другим не меняется'),
      ),
      section('Какой звук на что',
        row('Готовые наборы', sets, 'Сразу меняет все звуки ниже'),
        row('Взять кусочек', choose('soundPick', VOICES, 'voice')),
        row('Положить', choose('soundDrop', VOICES, 'voice')),
        row('Соединение', choose('soundSnap', VOICES, 'voice')),
        row('Поворот', choose('soundRotate', VOICES, 'voice')),
        row('Переворот', choose('soundFlip', VOICES, 'voice')),
        row('Сообщение в чате', choose('soundChat', CHIMES, 'chat')),
        row('Пазл собран', choose('soundComplete', FANFARES, 'complete')),
      ),
      section('Громкость по событиям',
        row('Взять кусочек', el('div', { class: 'row' }, slider('volPick', 0, 2, 0.05, pct), test(() => sfx.pick()))),
        row('Положить', el('div', { class: 'row' }, slider('volDrop', 0, 2, 0.05, pct), test(() => sfx.drop()))),
        row('Соединение', el('div', { class: 'row' }, slider('volSnap', 0, 2, 0.05, pct), test(() => sfx.snap()))),
        row('Чат', el('div', { class: 'row' }, slider('volChat', 0, 2, 0.05, pct), test(() => sfx.message()))),
        row('Интерфейс', el('div', { class: 'row' }, slider('volUi', 0, 2, 0.05, pct), test(() => sfx.rotate()))),
      ),
    );
    return pane;
  },

  ui() {
    const S = getSettings();
    const prof = getProfile();
    const nick = el('input', { class: 'input', value: prof?.name || S.nickname, maxlength: 24 });
    nick.addEventListener('input', () => setSettings({ nickname: nick.value.trim() || prof?.name || S.nickname }));
    return el('div', {},
      section('Язык',
        row('Язык интерфейса', el('div', { 'data-notr': '' }, segmented('language', LANGS))),
      ),
      section('Профиль',
        row('Ник', nick),
        row('Цвет курсора', colors('color', ['#ff5bb6', '#de3bff', '#9879ff', '#4676ff', '#46baff', '#2cf7d5', '#37d973', '#97ff40', '#f4f41a', '#ffaf00', '#ff7200', '#ff4043'])),
      ),
      section('Что показывать',
        row('Список игроков', toggle('showUserList')),
        row('Чат', toggle('showChat')),
        row('Без звука чата', toggle('muteChat')),
        row('Курсоры других игроков', toggle('showCursors')),
        row('Имена у курсоров', toggle('showNames')),
        row('Таймер', toggle('showTimer')),
        row('Прогресс сборки', toggle('showProgress')),
        row('Общий счёт очков на панели', toggle('showPoints')),
        row('Всплывающие «+10» за соединения', toggle('showPointPopups'), 'Если мешают — выключи, общий счёт останется'),
        row('Всплывающие сообщения', toggle('showToasts')),
      ),
      section('Размеры и время',
        row('Ширина панели столов', slider('panelWidth', 240, 480, 10, (v) => v + ' px')),
        row('Ширина чата', slider('chatWidth', 240, 560, 10, (v) => v + ' px')),
        row('Сообщения чата исчезают через', slider('chatFade', 3, 60, 1, (v) => v + ' с')),
        row('Сообщения показываются', slider('toastTime', 0.4, 3, 0.1, (v) => '×' + v.toFixed(1))),
        row('Задержка подсказок у кнопок', slider('tipDelay', 0, 1500, 50, (v) => v + ' мс')),
      ),
    );
  },

  keys() {
    const wrap = el('div', {});
    const render = () => {
      wrap.innerHTML = '';
      wrap.append(el('div', { class: 'row' }, el('div', { class: 'set-hint', style: { flex: 1 } }, 'Нажми на сочетание и затем новую клавишу (можно с Ctrl / Alt / Shift). Esc — отмена, Backspace — убрать.'),
        el('button', { class: 'btn small', onclick: () => { resetKeymap(); render(); } }, 'Как было')));
      for (const [group, list] of ACTIONS) {
        const sec = section(group);
        for (const [id, label] of list) {
          const keys = bindingsOf(id);
          const btns = el('div', { class: 'key-btns' });
          for (let i = 0; i < Math.max(2, keys.length); i++) {
            const b = el('button', { class: 'key-btn' + (keys[i] ? '' : ' empty') }, keys[i] ? prettyKey(keys[i]) : '+');
            b.addEventListener('click', () => {
              b.textContent = 'нажми клавишу…'; b.classList.add('wait');
              const onKey = (e) => {
                if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(e.code)) return;
                e.preventDefault(); e.stopPropagation();
                window.removeEventListener('keydown', onKey, true);
                if (e.code === 'Escape') { render(); return; }
                setBinding(id, i, e.code === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey ? null : comboOf(e));
                render();
              };
              window.addEventListener('keydown', onKey, true);
            });
            btns.append(b);
          }
          sec.append(row(label, btns));
        }
        wrap.append(sec);
      }
      wrap.append(section('Не меняются',
        row('Q W E / A S D / Z X C', el('span', { class: 'set-hint' }, '9 частей стола (вкл/выкл во вкладке «Управление»)')),
        row('0…9, Shift+1…9, Alt+0…9', el('span', { class: 'set-hint' }, 'Перейти на стол / окном / отправить туда'))));
    };
    render();
    return wrap;
  },

  perf() {
    return el('div', {},
      section('Качество кусочков',
        row('Чёткость кусочков', segmented('quality', [['high', 'Высокая'], ['medium', 'Средняя'], ['low', 'Низкая']]), 'Ниже — меньше памяти на огромных пазлах'),
        row('Сглаживание при отдалении', toggle('mipmaps'), 'Уменьшенные копии кусочков: без ряби при сильном отдалении'),
      ),
      section('Скорость',
        row('Чёткость отрисовки стола', slider('renderScale', 0.5, 1, 0.05, pct), 'Меньше — быстрее на слабых компьютерах'),
        row('Ограничение кадров', segmented('fpsCap', [[0, 'Нет'], [30, '30'], [60, '60'], [120, '120']])),
        row('Размытие под панелями', toggle('glassBlur'), 'Заметно нагружает видеокарту'),
      ),
    );
  },
};

function lightName(v) {
  const dirs = ['сверху', 'сверху-справа', 'справа', 'снизу-справа', 'снизу', 'снизу-слева', 'слева', 'сверху-слева'];
  return dirs[Math.round(v / 45) % 8] + ` (${v}°)`;
}

// Предпросмотр одного кусочка с текущими настройками света
let prevGeo = null, prevImg = null;
function drawPiecePreview(cv) {
  if (!cv.isConnected) return;
  const S = getSettings();
  if (!prevGeo) {
    prevGeo = generatePuzzle({ cols: 3, rows: 3, width: 300, height: 300, seed: 'preview', chaos: 2 });
    prevImg = document.createElement('canvas'); prevImg.width = prevImg.height = 300;
    const g = prevImg.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 300, 300);
    gr.addColorStop(0, '#f6b26b'); gr.addColorStop(0.5, '#e06666'); gr.addColorStop(1, '#6fa8dc');
    g.fillStyle = gr; g.fillRect(0, 0, 300, 300);
    g.fillStyle = 'rgba(255,255,255,0.5)';
    for (let i = 0; i < 12; i++) { g.beginPath(); g.arc(Math.random() * 300, Math.random() * 300, 10 + Math.random() * 30, 0, Math.PI * 2); g.fill(); }
  }
  const dpr = window.devicePixelRatio || 1;
  const W = 360, H = 150;
  cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = backgroundTile(S.tableTexture, S.tableColor, S.textureStrength) && g.createPattern(backgroundTile(S.tableTexture, S.tableColor, S.textureStrength), 'repeat');
  g.fillRect(0, 0, W, H);
  const a = (S.lightAngle * Math.PI) / 180, lx = Math.sin(a), ly = -Math.cos(a);
  const draw = (pid, x, y, mode) => {
    const p = prevGeo.pieces[pid];
    const path = piecePath(p);
    const s = 1.05, lw = 1.4;
    g.save();
    g.translate(x - p.center.x * s, y - p.center.y * s);
    g.scale(s, s);
    if (S.pieceShadow > 0) {
      g.save(); g.shadowColor = `rgba(0,0,0,${0.55 * S.pieceShadow})`; g.shadowBlur = 5; g.shadowOffsetX = -lx * 2.5; g.shadowOffsetY = -ly * 2.5;
      g.fillStyle = '#000'; g.fill(path); g.restore();
    }
    g.save(); g.clip(path);
    if (mode === 'back') { g.fillStyle = backFill(g, S.backColor, S.backPattern); g.fillRect(0, 0, 300, 300); }
    else g.drawImage(prevImg, 0, 0);
    if (S.pieceBevel > 0) {
      g.lineWidth = lw * 2.4;
      g.translate(-lx * lw, -ly * lw); g.strokeStyle = `rgba(255,255,255,${0.5 * S.pieceBevel})`; g.stroke(path);
      g.translate(lx * lw * 2, ly * lw * 2); g.strokeStyle = `rgba(0,0,0,${0.55 * S.pieceBevel})`; g.stroke(path);
    }
    g.restore();
    if (S.outline > 0) { g.lineWidth = lw * 0.6; g.strokeStyle = `rgba(0,0,0,${0.8 * S.outline})`; g.stroke(path); }
    if (mode === 'sel') { g.lineWidth = 3; g.strokeStyle = S.selectColor; g.stroke(path); }
    g.restore();
  };
  draw(4, 70, 75, 'face');
  draw(1, 180, 75, 'sel');
  draw(7, 290, 75, 'back');
}
