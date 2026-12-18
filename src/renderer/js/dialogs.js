// Диалоги и чат игрового экрана

import { el, modal, toast, fmtTime, fmtDate, PALETTE, MARKERS } from './ui.js';
import { getSettings, setSettings } from './settings.js';
export { openSettings } from './settings-ui.js';
import { sfx } from './sound.js';
import { CUT_STYLES } from '../../shared/geometry.js';

// ---------------- чат ----------------
export class ChatBox {
  constructor(game) {
    this.game = game;
    this.list = el('div', { class: 'chat-list' });
    this.input = el('input', { class: 'chat-input', placeholder: 'Сообщение… (Enter)', maxlength: 500 });
    this.root = el('div', { class: 'chat solo' }, this.list, this.input);
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const text = this.input.value.trim();
        if (text) game.client.send({ t: 'chat', text });
        this.input.value = '';
        this.input.blur();
      } else if (e.key === 'Escape') this.input.blur();
    });
    this.input.addEventListener('focus', () => this.root.classList.add('active'));
    this.input.addEventListener('blur', () => this.root.classList.remove('active'));
  }
  focus() { if (!this.root.classList.contains('solo')) this.input.focus(); }
  clear() { this.list.innerHTML = ''; }
  push(node) {
    this.list.append(node);
    while (this.list.children.length > 60) this.list.firstChild.remove();
    this.list.scrollTop = this.list.scrollHeight;
    setTimeout(() => node.classList.add('old'), 12000);
  }
  add(m) {
    this.push(el('div', { class: 'chat-msg' }, el('b', { style: { color: m.color } }, m.from + ': '), m.text));
    if (m.from !== getSettings().nickname && !getSettings().muteChat) sfx.message();
  }
  system(text) { this.push(el('div', { class: 'chat-msg sys' }, text)); }
}

// ---------------- сеть / приглашение ----------------
export async function openInvite(game) {
  const C = game.client;
  const body = el('div', { class: 'invite' });
  let off = null;
  modal({ title: C.isHost ? 'Игра по сети' : 'Сеть', body, width: 600, onClose: () => off?.() });
  const render = async () => {
    body.innerHTML = '';
    const players = el('div', { class: 'player-list' }, ...C.players.map((p) => el('div', { class: 'player' },
      el('span', { class: 'avatar', style: { background: p.color } }, p.name[0]?.toUpperCase()),
      el('span', {}, p.name), p.host ? el('span', { class: 'tag' }, 'хозяин') : null, p.id === C.you ? el('span', { class: 'tag' }, 'ты') : null)));
    if (!C.isHost) {
      body.append(el('p', {}, 'Ты подключён к комнате друга. Всё, что вы делаете, видно обоим.'), el('h4', {}, 'В комнате'), players);
      return;
    }
    const st = await window.api.lanStatus();
    if (!st.open) {
      const port = el('input', { class: 'input small', type: 'number', value: getSettings().lastPort, min: 1024, max: 65535 });
      body.append(
        el('p', {}, 'Открой комнату для сети — и друг сможет подключиться к ней из своего приложения по твоему IP.'),
        el('div', { class: 'row' }, el('label', {}, 'Порт: '), port,
          el('button', {
            class: 'btn primary', onclick: async () => {
              try {
                setSettings({ lastPort: +port.value || 47800 });
                await window.api.lanStart(+port.value || 47800);
                render();
              } catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error', 5000); }
            },
          }, 'Открыть для сети')),
        el('h4', {}, 'В комнате'), players,
      );
      return;
    }
    const addrList = el('div', { class: 'addr-list' });
    for (const a of st.addresses) {
      const full = `${a.address}:${st.port}`;
      addrList.append(el('div', { class: 'addr' },
        el('code', {}, full),
        el('span', { class: 'addr-hint' }, a.hint || a.name),
        el('button', { class: 'btn small', onclick: () => { window.api.copy(full); toast('Скопировано: ' + full, 'info', 1500); } }, 'Копировать')));
    }
    if (!st.addresses.length) addrList.append(el('div', { class: 'sp-muted' }, 'Сетевых адаптеров не найдено. Подключись к сети или к Radmin VPN / ZeroTier / Tailscale.'));
    body.append(
      el('div', { class: 'lan-on' }, '● Комната открыта для сети, порт ', el('b', {}, st.port)),
      el('p', {}, 'Отправь другу один из адресов. Он жмёт «Подключиться к другу» в списке комнат и вставляет адрес.'),
      addrList,
      el('details', {}, el('summary', {}, 'Если вы не в одной сети / не подключается'),
        el('ul', {},
          el('li', {}, 'Поставьте оба Radmin VPN, ZeroTier или Tailscale и зайдите в одну сеть. Тогда используй адрес с пометкой этой программы.'),
          el('li', {}, 'При первом запуске Windows спросит про брандмауэр — нужно нажать «Разрешить» (частные сети).'),
          el('li', {}, 'У друга должна быть та же версия приложения.'))),
      el('h4', {}, 'В комнате'), players,
      el('div', { class: 'row' }, el('button', { class: 'btn danger', onclick: async () => { await window.api.lanStop(); render(); } }, 'Закрыть для сети')),
    );
  };
  render();
  off = C.on('players', render);
}

// ---------------- статистика ----------------
export function openStats(game) {
  const C = game.client;
  const s = C.state.stats;
  const snaps = Object.entries(s.snaps || {}).sort((a, b) => b[1] - a[1]);
  const total = snaps.reduce((a, [, n]) => a + n, 0);
  const onTables = C.geo.count - C.boxCount();
  const rows = [
    ['Кусочков', C.geo.count + ` (${C.geo.cols}×${C.geo.rows})`],
    ['Резьба', (C.state.puzzle.style === 'square' ? 'Квадраты, ' : '') + (CUT_STYLES[C.state.puzzle.chaos]?.name || '')],
    ['Поворот', C.state.options.rotation ? 'включён' : 'выключен'],
    ['Собрано', (C.progress() * 100).toFixed(1) + '%'],
    ['Групп на столах', Object.keys(C.state.groups).length - C.boxCount()],
    ['Высыпано из коробки', `${onTables} из ${C.geo.count}`],
    ['Мини-столов', C.state.tables.length - 1],
    ['Время сборки', fmtTime(s.activeMs || 0)],
    ['Перемещений', s.moves || 0],
    ['Переворотов', s.flips || 0],
    ['Создана', fmtDate(C.state.createdAt)],
    ['Собрана', s.completedAt ? fmtDate(s.completedAt) : 'ещё нет'],
  ];
  const speed = s.activeMs > 60000 && total ? (total / (s.activeMs / 60000)).toFixed(1) + ' соед./мин' : '—';
  rows.push(['Скорость', speed]);
  modal({
    title: '📊 Статистика комнаты', width: 520,
    body: el('div', {},
      el('table', { class: 'stats' }, ...rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, String(v))))),
      el('h4', {}, 'Соединения по игрокам'),
      snaps.length ? el('div', { class: 'snap-bars' }, ...snaps.map(([name, n]) => el('div', { class: 'snap-bar' },
        el('span', { class: 'snap-name' }, name),
        el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (n / total * 100) + '%' } })),
        el('span', { class: 'snap-n' }, n)))) : el('div', { class: 'sp-muted' }, 'Пока ни одного соединения'),
    ),
  });
}

// ---------------- правила комнаты ----------------
export function openRoomSettings(game) {
  const C = game.client;
  const o = C.state.options;
  const opt = (key, label, hint) => {
    const i = el('input', { type: 'checkbox', checked: !!o[key] });
    i.addEventListener('change', () => C.send({ t: 'options', patch: { [key]: i.checked } }));
    return el('label', { class: 'check big' }, i, el('span', {}, label, hint ? el('div', { class: 'set-hint' }, hint) : null));
  };
  modal({
    title: '⚙ Правила комнаты', width: 560,
    body: el('div', {},
      el('p', { class: 'sp-muted' }, 'Эти правила общие для всех игроков в комнате.'),
      el('h4', {}, 'Режим игры'),
      opt('rotation', 'Поворот кусочков', 'Выключение выровняет все кусочки'),
      opt('flip', 'Переворот рубашкой', 'Можно переворачивать кусочки (F, клик по рубашке, Alt+клик)'),
      el('h4', {}, 'Ограничения'),
      opt('noStacking', 'Запретить сборку в куче', 'Кусочек не прилипает, если лежит поверх других или накрыт другим'),
      opt('noPreview', 'Без картинки-образца'),
      opt('noLock', 'Запретить закрепление'),
      opt('noMultiSelect', 'Запретить выделять несколько кусочков'),
      opt('noRectSelect', 'Запретить рамку выделения'),
      el('h4', {}, 'Действия'),
      el('div', { class: 'row' },
        el('button', { class: 'btn', onclick: () => { C.send({ t: 'options', patch: { flipAllUp: true } }); toast('Все кусочки лицом вверх', 'info'); } }, 'Перевернуть все лицом вверх'),
        el('button', { class: 'btn', onclick: () => game.renameRoom() }, 'Переименовать'),
        el('button', { class: 'btn', onclick: () => { game.spreadAllLoose(game.mainView); } }, 'Разложить кусочки ровно')),
    ),
  });
}

// ---------------- помощь ----------------
export const HOTKEYS = [
  ['Мышь', ''],
  ['ЛКМ по кусочку + тянуть', 'Перенести кусочек / собранную часть'],
  ['ЛКМ по пустому + тянуть', 'Рамка выделения (Shift — добавить к выделению)'],
  ['ПКМ или колёсико + тянуть', 'Двигать стол'],
  ['ПКМ (клик)', 'Меню действий'],
  ['Shift + клик', 'Добавить / убрать кусочек из выделения'],
  ['Ctrl + клик', 'Закрепить / открепить (выделенные или этот)'],
  ['Клик по рубашке', 'Перевернуть кусочек лицом вверх'],
  ['Alt + клик', 'Перевернуть кусочек (или выделенные)'],
  ['Колесо', 'Приблизить / отдалить (и пока держишь кусочек тоже)'],
  ['ПКМ, пока держишь кусочек', 'Повернуть по часовой (Shift+ПКМ — против)'],
  ['Shift + колесо', 'Распластать выделенную кучу / собрать плотнее'],
  ['Ctrl + колесо', 'Раздвинуть / сдвинуть выделенные'],
  ['Кусочки', ''],
  ['← / →', 'Повернуть выделенные или кусочек в руке'],
  ['F', 'Перевернуть'],
  ['L', 'Закрепить / открепить'],
  ['Пробел', 'Разложить выделенные ровно'],
  ['Shift + Пробел', 'Собрать выделенные в кучку под курсор'],
  ['Alt + Пробел', 'Раздвинуть выделенные'],
  ['Ctrl + A', 'Выделить всё на столе'],
  ['Ctrl + Z', 'Отменить последнее действие'],
  ['Esc', 'Снять выделение / вернуть кусочек из руки'],
  ['H', 'Высыпать горсть из коробки'],
  ['Стол и вид', ''],
  ['Home', 'Весь стол'],
  ['End', 'Показать все кусочки'],
  ['Q W E / A S D / Z X C', 'Прыгнуть в одну из 9 частей стола'],
  ['+ / −, ↑ / ↓', 'Зум, прокрутка'],
  ['R или P', 'Картинка-образец'],
  ['B', 'Подсветить только края'],
  ['O', 'Подложка под собранной частью'],
  ['Мини-столы', ''],
  ['Tab', 'Панель столов'],
  ['N', 'Новый мини-стол (из выделенного)'],
  ['0…9', 'Перейти на стол с этим номером'],
  ['Shift + 1…9', 'Открыть стол окном'],
  ['Alt + 0…9', 'Отправить выделенное на стол'],
  ['Backspace', 'Подняться к родительскому столу'],
  ['Прочее', ''],
  ['Enter', 'Чат (в сетевой игре)'],
  ['Delete', 'Очистить чат'],
  ['F1', 'Эта справка'],
  ['F11', 'Полный экран'],
];

export function openHelp() {
  modal({
    title: '⌨ Управление', width: 640, cls: 'help',
    body: el('div', {},
      el('table', { class: 'hotkeys' }, ...HOTKEYS.map(([k, v]) => v
        ? el('tr', {}, el('td', {}, el('kbd', {}, k)), el('td', {}, v))
        : el('tr', { class: 'hk-head' }, el('td', { colspan: 2 }, k)))),
      el('p', { class: 'sp-muted' }, 'Кусочки прилипают только к своим соседям и никогда — к «месту на столе». В куче (если кусочек накрыт другим или лежит поверх других) прилипания нет.'),
    ),
  });
}

// ---------------- победа ----------------
export function showComplete(game) {
  const C = game.client;
  const s = C.state.stats;
  const canvas = el('canvas', { class: 'confetti' });
  document.body.append(canvas);
  confetti(canvas);
  const snaps = Object.entries(s.snaps || {}).sort((a, b) => b[1] - a[1]);
  modal({
    title: '🎉 Пазл собран!', width: 480, cls: 'complete',
    body: el('div', {},
      el('img', { class: 'complete-img', src: C.imageUrl }),
      el('table', { class: 'stats' },
        el('tr', {}, el('td', {}, 'Кусочков'), el('td', {}, C.geo.count)),
        el('tr', {}, el('td', {}, 'Время'), el('td', {}, fmtTime(s.activeMs || 0))),
        el('tr', {}, el('td', {}, 'Перемещений'), el('td', {}, s.moves || 0)),
        ...snaps.map(([n, k]) => el('tr', {}, el('td', {}, n), el('td', {}, k + ' соединений'))))),
    buttons: [{ label: 'Полюбоваться', kind: 'primary' }, { label: 'В список комнат', onClick: () => game.exit(true) }],
    onClose: () => canvas.remove(),
  });
}

function confetti(canvas) {
  const ctx = canvas.getContext('2d');
  canvas.width = innerWidth; canvas.height = innerHeight;
  const parts = Array.from({ length: 220 }, () => ({
    x: Math.random() * canvas.width, y: -20 - Math.random() * canvas.height * 0.5,
    vx: (Math.random() - 0.5) * 3, vy: 2 + Math.random() * 4, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
    c: PALETTE[Math.floor(Math.random() * 10)], w: 6 + Math.random() * 6, h: 4 + Math.random() * 4,
  }));
  const t0 = performance.now();
  const step = (now) => {
    if (!canvas.isConnected) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.r += p.vr; p.vy += 0.03;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
    }
    if (now - t0 < 6000) requestAnimationFrame(step); else canvas.remove();
  };
  requestAnimationFrame(step);
}

// ---------------- редактор стола ----------------
export function openTableEditor(game, t, isNew) {
  const C = game.client;
  return new Promise((resolve) => {
    let result = null;
    const name = el('input', { class: 'input', value: t.name, maxlength: 60 });
    let color = t.color, marker = t.marker || 'none';
    const sw = el('div', { class: 'swatches' });
    const renderSw = () => {
      sw.innerHTML = '';
      for (const c of PALETTE) sw.append(el('button', { class: 'swatch' + (c === color ? ' on' : ''), style: { background: c }, onclick: () => { color = c; renderSw(); } }));
      sw.append(el('input', { type: 'color', value: color, oninput: (e) => { color = e.target.value; } }));
    };
    renderSw();
    const mk = el('div', { class: 'markers' });
    const renderMk = () => {
      mk.innerHTML = '';
      for (const [k, sym] of Object.entries(MARKERS)) mk.append(el('button', { class: 'marker' + (k === marker ? ' on' : ''), title: k, onclick: () => { marker = k; renderMk(); } }, sym || '∅'));
    };
    renderMk();
    const parentSel = el('select', { class: 'input' }, ...C.tableOrder()
      .filter(({ t: x }) => x.id !== t.id && !(t.id && C.tablePath(x.id).some((p) => p.id === t.id)))
      .map(({ t: x, depth }) => el('option', { value: x.id, selected: x.id === t.parent }, '\u00a0\u00a0'.repeat(depth) + x.name)));
    const openWin = el('input', { type: 'checkbox', checked: true });
    const submit = () => { result = { name: name.value.trim() || t.name, color, marker, parent: parentSel.value, openWindow: openWin.checked }; };
    const m = modal({
      title: isNew ? 'Новый мини-стол' : 'Стол «' + t.name + '»', width: 480,
      body: el('div', { class: 'settings' },
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Название'), name),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Цвет'), sw),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Значок'), mk),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Внутри стола'), parentSel),
        isNew ? el('label', { class: 'check' }, openWin, 'Сразу открыть окном') : null),
      buttons: [{ label: 'Отмена' }, { label: isNew ? 'Создать' : 'Сохранить', kind: 'primary', onClick: submit }],
      onClose: () => resolve(result),
    });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { submit(); m.close(); } });
    setTimeout(() => { name.focus(); name.select(); }, 30);
  });
}
