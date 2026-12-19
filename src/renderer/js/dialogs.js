// Диалоги и чат игрового экрана

import { CHEATS } from './rules.js';
import { el, modal, toast, fmtTime, fmtDate, PALETTE, MARKERS, confirmBox } from './ui.js';
import { iconSvg } from './icons.js';
import { RIGHTS } from '../../shared/room-logic.js';
import { ACTIONS, bindingsOf, prettyKey } from './keys.js';
import { getSettings, setSettings } from './settings.js';
export { openSettings } from './settings-ui.js';
import { sfx } from './sound.js';
import { CUT_STYLES, cutStyleName } from '../../shared/geometry.js';
import { RARITIES } from '../../shared/profile-logic.js';
import { renderAvatar, openPlayerCardModal } from './profile-ui.js';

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
    setTimeout(() => node.classList.add('old'), (getSettings().chatFade || 12) * 1000);
  }
  add(m) {
    this.push(el('div', { class: 'chat-msg', 'data-notr': '' }, el('b', { style: { color: m.color } }, m.from + ': '), m.text));
    if (m.from !== getSettings().nickname && !getSettings().muteChat) sfx.message();
  }
  system(text) { this.push(el('div', { class: 'chat-msg sys' }, text)); }
  achievement(name, color, ach) {
    const rar = RARITIES[ach.rarity] || RARITIES.common;
    this.push(el('div', { class: 'chat-msg ach', style: { '--rar': rar.color } },
      el('span', { class: 'chat-ach-ic', html: iconSvg(ach.icon || 'trophy', 14) }),
      el('b', { 'data-notr': '', style: { color: color || 'var(--accent2)' } }, name),
      ' ',
      el('span', {}, 'получил достижение'),
      ' «',
      el('span', { class: 'chat-ach-name' }, ach.name),
      '»',
    ));
  }
}

// ---------------- сеть / приглашение ----------------
export async function openInvite(game) {
  const C = game.client;
  const body = el('div', { class: 'invite' });
  let offPlayers = null;
  let offTunnel = null;
  let closed = false;
  let renderSeq = 0;
  let lanOpen = null;
  let tunnelBox = null;
  const errMsg = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  modal({
    title: C.isHost ? 'Игра по сети' : 'Сеть',
    body,
    width: 600,
    onClose: () => {
      closed = true;
      offPlayers?.();
      offTunnel?.();
    },
  });

  const startTunnel = async (port) => {
    try {
      await window.api.tunnelStart(port);
    } catch (e) {
      toast(errMsg(e), 'error', 5000);
    }
  };

  const renderTunnelBox = (box, tun) => {
    if (!box) return;
    if (tun?.state === 'open') {
      box.replaceChildren(
        el('div', { class: 'tunnel-head' },
          el('span', { class: 'lan-on' }, '● Ссылка для друзей готова'),
          el('button', { class: 'btn small danger', onclick: () => window.api.tunnelStop() }, 'Остановить')),
        el('div', { class: 'addr' },
          el('code', { class: 'tunnel-url', title: tun.url, 'data-notr': '' }, tun.url),
          el('button', { class: 'btn small primary', onclick: () => { window.api.copy(tun.url); toast('Скопировано: ' + tun.url, 'info', 1500); } }, 'Копировать')),
        el('div', { class: 'sp-muted' }, 'Работает через интернет без VPN, пока открыта комната. При новом запуске ссылка будет другой.'),
      );
      return;
    }
    if (tun?.state === 'downloading') {
      const pct = Math.round((tun.progress || 0) * 100);
      box.replaceChildren(
        el('div', { class: 'row' },
          el('span', {}, `Скачиваю cloudflared… ${pct}%`),
          el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: pct + '%' } })),
          el('button', { class: 'btn small', onclick: () => window.api.tunnelStop() }, 'Отмена')),
        el('div', { class: 'sp-muted' }, 'Нужно скачать один раз (~55 МБ) для создания ссылки через Cloudflare.'),
      );
      return;
    }
    if (tun?.state === 'starting') {
      box.replaceChildren(
        el('div', { class: 'row' },
          el('span', { class: 'tunnel-wait' }, 'Запускаю туннель Cloudflare…'),
          el('button', { class: 'btn small', onclick: () => window.api.tunnelStop() }, 'Отмена')),
      );
      return;
    }
    if (tun?.state === 'error') {
      box.replaceChildren(
        el('div', { class: 'tunnel-err' }, 'Не удалось запустить туннель: ' + (tun.error || '')),
        el('div', { class: 'row' },
          el('button', { class: 'btn small primary', onclick: () => startTunnel() }, 'Повторить'),
          el('button', { class: 'btn small', onclick: () => window.api.tunnelStop() }, 'Скрыть')),
      );
      return;
    }
    box.replaceChildren(
      el('div', { class: 'row' },
        el('span', { class: 'addr-hint' }, 'Игра через интернет без VPN — создаёт временную ссылку через Cloudflare.'),
        el('button', { class: 'btn primary', onclick: () => startTunnel() }, 'Создать ссылку')),
    );
  };

  const render = async (tunnelStOverride = null) => {
    const seq = ++renderSeq;
    const players = el('div', { class: 'player-list' }, ...C.players.map((p) => {
      const pBtn = el('button', {
        class: 'player-info-btn',
        title: 'Визитка игрока',
        onclick: () => openPlayerCardModal(p, game),
      },
        renderAvatar(p.card || p, { size: 28 }),
        el('span', { class: 'player-name', ...(p.name === 'Игрок' ? {} : { 'data-notr': '' }) }, p.name),
      );
      const row = el('div', { class: 'player' },
        pBtn, p.host ? el('span', { class: 'tag' }, 'хозяин') : null, p.id === C.you ? el('span', { class: 'tag' }, 'ты') : null);
      if (!C.isHost || p.host) return row;
      row.append(el('button', { class: 'btn small danger', onclick: async () => { if (await confirmBox(`Выгнать ${p.name} из комнаты?`, 'Выгнать')) C.send({ t: 'kick', id: p.id }); }, html: iconSvg('kick', 14) + '<span>Выгнать</span>' }));
      const rights = el('div', { class: 'rights' }, ...Object.entries(RIGHTS).map(([k, label]) => {
        const i = el('input', { type: 'checkbox', checked: p.rights?.[k] !== false });
        i.addEventListener('change', () => C.send({ t: 'perms', name: p.name, rights: { [k]: i.checked } }));
        return el('label', { class: 'check small' }, i, label);
      }));
      return el('div', { class: 'player-card' }, row, rights);
    }));
    if (!C.isHost) {
      lanOpen = null;
      tunnelBox = null;
      const me = C.me;
      body.replaceChildren(
        el('p', {}, 'Ты подключён к комнате друга. Всё, что вы делаете, видно обоим.'), el('h4', {}, 'В комнате'), players,
        ...(me?.rights ? [el('div', {}, el('h4', {}, 'Что тебе разрешено'), el('div', { class: 'rights' }, ...Object.entries(RIGHTS).map(([k, label]) => el('div', { class: 'check small' + (me.rights[k] ? '' : ' no') }, me.rights[k] ? '✓ ' : '✗ ', label))))] : []),
      );
      return;
    }
    const [st, tun] = await Promise.all([
      window.api.lanStatus(),
      tunnelStOverride ? Promise.resolve(tunnelStOverride) : window.api.tunnelStatus(),
    ]);
    if (closed || seq !== renderSeq) return;
    if (!st.open) {
      lanOpen = false;
      tunnelBox = null;
      const port = el('input', { class: 'input small', type: 'number', value: getSettings().lastPort, min: 1024, max: 65535 });
      const btnLink = el('button', {
        class: 'btn primary', onclick: async () => {
          btnLink.disabled = true;
          try {
            const p = +port.value || 47800;
            setSettings({ lastPort: p });
            await window.api.tunnelStart(p);
          } catch (e) {
            toast(errMsg(e), 'error', 5000);
            btnLink.disabled = false;
          }
        },
      }, 'Открыть по ссылке');
      body.replaceChildren(
        el('p', {}, 'Открой комнату для сети — друг сможет подключиться по ссылке через интернет без VPN или по твоему IP.'),
        el('div', { class: 'row' }, el('label', {}, 'Порт: '), port, btnLink,
          el('button', {
            class: 'btn', onclick: async () => {
              try {
                setSettings({ lastPort: +port.value || 47800 });
                await window.api.lanStart(+port.value || 47800);
                render();
              } catch (e) { toast(errMsg(e), 'error', 5000); }
            },
          }, 'Открыть для сети')),
        el('h4', {}, 'В комнате'), players,
      );
      return;
    }
    lanOpen = true;
    tunnelBox = el('div', { class: 'tunnel-box' });
    renderTunnelBox(tunnelBox, tun);
    const addrList = el('div', { class: 'addr-list' });
    for (const a of st.addresses) {
      const full = `${a.address}:${st.port}`;
      addrList.append(el('div', { class: 'addr' },
        el('code', {}, full),
        el('span', { class: 'addr-hint' }, a.hint || a.name),
        el('button', { class: 'btn small', onclick: () => { window.api.copy(full); toast('Скопировано: ' + full, 'info', 1500); } }, 'Копировать')));
    }
    if (!st.addresses.length) addrList.append(el('div', { class: 'sp-muted' }, 'Сетевых адаптеров не найдено. Подключись к сети или к Radmin VPN / ZeroTier / Tailscale.'));
    body.replaceChildren(
      el('div', { class: 'lan-on' }, '● Комната открыта для сети, порт ', el('b', {}, st.port)),
      el('h4', {}, 'Через интернет (без VPN)'),
      tunnelBox,
      el('h4', {}, 'Локальная сеть и VPN'),
      el('p', {}, 'Отправь другу один из адресов. Он жмёт «Подключиться к другу» в списке комнат и вставляет адрес.'),
      addrList,
      el('details', {}, el('summary', {}, 'Если вы не в одной сети / не подключается'),
        el('ul', {},
          el('li', {}, 'Нажми «Создать ссылку» выше — это откроет доступ через Cloudflare без установки VPN.'),
          el('li', {}, 'Либо поставьте оба Radmin VPN, ZeroTier или Tailscale и зайдите в одну сеть. Тогда используй адрес с пометкой этой программы.'),
          el('li', {}, 'При первом запуске Windows спросит про брандмауэр — нужно нажать «Разрешить» (частные сети).'),
          el('li', {}, 'У друга должна быть та же версия приложения.'))),
      el('h4', {}, 'В комнате'), players,
      el('div', { class: 'row' }, el('button', { class: 'btn danger', onclick: async () => { await window.api.lanStop(); render(); } }, 'Закрыть для сети')),
    );
  };
  render();
  offPlayers = C.on('players', () => render());
  if (C.isHost && window.api.onTunnelStatus) {
    offTunnel = window.api.onTunnelStatus((tun) => {
      if (closed) return;
      if (lanOpen && tunnelBox && tunnelBox.isConnected) renderTunnelBox(tunnelBox, tun);
      else render(tun);
    });
  }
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
    ['Резьба', (C.state.puzzle.style === 'square' ? 'Квадраты, ' : '') + (cutStyleName(C.state.puzzle.chaos))],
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
    title: 'Статистика комнаты', width: 520,
    body: el('div', {},
      el('table', { class: 'stats' }, ...rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, String(v))))),
      el('h4', {}, 'Соединения по игрокам'),
      snaps.length ? el('div', { class: 'snap-bars' }, ...snaps.map(([name, n]) => el('div', { class: 'snap-bar' },
        el('span', { class: 'snap-name' }, name),
        el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (n / total * 100) + '%' } })),
        el('span', { class: 'snap-n' }, n),
        el('span', { class: 'snap-n' }, '★ ' + ((C.state.stats.points || {})[name] || 0))))) : el('div', { class: 'sp-muted' }, 'Пока ни одного соединения'),
    ),
  });
}

// ---------------- правила комнаты ----------------

export function openRoomSettings(game) {
  const C = game.client;
  const o = C.state.options;
  const can = C.can('rules');
  const send = (patch) => C.send({ t: 'options', patch });
  const inputs = {};
  const opt = (key, label, hint, invert = false) => {
    const i = el('input', { type: 'checkbox', checked: invert ? !o[key] : !!o[key], disabled: !can });
    i.addEventListener('change', () => send({ [key]: invert ? !i.checked : i.checked }));
    inputs[key] = { i, invert };
    return el('label', { class: 'check big' }, i, el('span', {}, label, hint ? el('div', { class: 'set-hint' }, hint) : null));
  };
  const snapVal = el('span', { class: 'set-val' }, Math.round((o.snap ?? 0.22) * 100) + '%');
  const snap = el('input', { type: 'range', min: 0.08, max: 0.45, step: 0.01, value: o.snap ?? 0.22, disabled: !can });
  snap.addEventListener('input', () => { snapVal.textContent = Math.round(snap.value * 100) + '%'; });
  snap.addEventListener('change', () => send({ snap: +snap.value }));
  const setAll = (v) => {
    const patch = {};
    for (const [k] of CHEATS) { patch[k] = v; inputs[k].i.checked = !v; }
    send(patch);
  };
  modal({
    title: 'Правила комнаты', width: 620,
    body: el('div', { class: 'rules' },
      el('p', { class: 'sp-muted' }, can ? 'Правила общие для всех игроков в комнате.' : 'Менять правила может только хозяин (или тот, кому он разрешил).'),
      el('h4', {}, 'Режим игры'),
      opt('rotation', 'Поворот кусочков', 'Выключение выровняет все кусочки'),
      opt('flip', 'Переворот рубашкой', 'F, клик по рубашке, Alt+клик'),
      opt('fairLight', 'Честный свет', 'Объём кусочков без направления света — по блику нельзя понять, как повёрнут кусочек'),
      el('h4', {}, 'Прилипание'),
      opt('noStacking', 'Запретить сборку в куче', 'Кусочек не прилипает, если лежит поверх других или накрыт другим'),
      el('div', { class: 'set-row' }, el('div', { class: 'set-label' }, 'Сила прилипания', el('div', { class: 'set-hint' }, 'Насколько близко нужно поднести кусочек к соседу')),
        el('div', { class: 'set-slider' }, snap, snapVal)),
      el('div', { class: 'rules-head' }, el('h4', {}, 'Помощники (можно выключить каждый)'),
        el('div', { class: 'row' },
          el('button', { class: 'btn small', disabled: !can, onclick: () => setAll(true), html: iconSvg('trophy', 14) + '<span>Честная игра</span>' }),
          el('button', { class: 'btn small', disabled: !can, onclick: () => setAll(false) }, 'Разрешить всё'))),
      el('div', { class: 'rules-grid' }, ...CHEATS.map(([k, label, hint]) => opt(k, label, hint, true))),
      el('h4', {}, 'Управление'),
      opt('noLock', 'Запретить закрепление'),
      opt('noMultiSelect', 'Запретить выделять несколько кусочков'),
      opt('noRectSelect', 'Запретить рамку выделения'),
      el('h4', {}, 'Проигрыватель комнаты'),
      (() => {
        const v = el('span', { class: 'set-val' }, (o.musicPrice ?? 50) ? '★ ' + (o.musicPrice ?? 50) : 'бесплатно');
        const r = el('input', { type: 'range', min: 0, max: 500, step: 10, value: o.musicPrice ?? 50, disabled: !can });
        r.addEventListener('input', () => { v.textContent = +r.value ? '★ ' + r.value : 'бесплатно'; });
        r.addEventListener('change', () => send({ musicPrice: +r.value }));
        return el('div', { class: 'set-row' }, el('div', { class: 'set-label' }, 'Цена трека', el('div', { class: 'set-hint' }, 'Сколько очков стоит поставить трек. 0 — бесплатно')), el('div', { class: 'set-slider' }, r, v));
      })(),
      el('h4', {}, 'Видео сборки'),
      opt('record', 'Записывать ходы', 'Записываются только моменты, когда кусочки двигаются — из них потом делается видео'),
      el('h4', {}, 'Действия'),
      el('div', { class: 'row' },
        el('button', { class: 'btn', onclick: () => { send({ flipAllUp: true }); toast('Все кусочки лицом вверх', 'info'); } }, 'Перевернуть все лицом вверх'),
        el('button', { class: 'btn', onclick: () => game.renameRoom() }, 'Переименовать')),
    ),
  });
}

// ---------------- помощь ----------------

const MOUSE_HELP = [
  ['ЛКМ по кусочку + тянуть', 'Перенести кусочек / собранную часть'],
  ['ЛКМ по пустому + тянуть', 'Рамка выделения (Shift — добавить)'],
  ['ПКМ или колёсико + тянуть', 'Двигать стол'],
  ['ПКМ (клик)', 'Меню действий'],
  ['Shift + клик', 'Добавить / убрать из выделения'],
  ['Ctrl + клик', 'Закрепить / открепить'],
  ['Клик по рубашке, Alt + клик', 'Перевернуть'],
  ['Колесо', 'Зум (и пока держишь кусочек)'],
  ['Клик ЛКМ / ПКМ по кусочку', 'Повернуть влево / вправо на 90°'],
  ['ПКМ (клик), пока держишь кусочки', 'Положить их и открыть меню'],
  ['ЛКМ держит кусочек + ПКМ тянуть', 'Двигать стол, кусочек летит с курсором'],
  ['Пробел / Shift+Пробел, пока держишь', 'Кусочки в руке — ровной сеткой / обратно'],
  ['Shift + колесо', 'Распластать выделенную кучу / собрать плотнее'],
  ['Ctrl + колесо', 'Раздвинуть / сдвинуть выделенные'],
  ['Клик по мини-карте', 'Перейти в это место'],
];

export function openHelp() {
  const rows = [el('tr', { class: 'hk-head' }, el('td', { colspan: 2 }, 'Мышь')),
    ...MOUSE_HELP.map(([k, v]) => el('tr', {}, el('td', {}, el('kbd', {}, k)), el('td', {}, v)))];
  for (const [group, list] of ACTIONS) {
    rows.push(el('tr', { class: 'hk-head' }, el('td', { colspan: 2 }, group)));
    for (const [id, label] of list) {
      const keys = bindingsOf(id);
      rows.push(el('tr', {}, el('td', {}, ...keys.map((k) => el('kbd', {}, prettyKey(k)))), el('td', {}, label)));
    }
  }
  rows.push(el('tr', { class: 'hk-head' }, el('td', { colspan: 2 }, 'Стол')),
    el('tr', {}, el('td', {}, el('kbd', {}, 'Q W E / A S D / Z X C')), el('td', {}, '9 частей стола')),
    el('tr', {}, el('td', {}, el('kbd', {}, '0…9')), el('td', {}, 'Перейти на стол (Shift — окном, Alt — отправить выделенное)')));
  modal({
    title: 'Управление', width: 660, cls: 'help',
    body: el('div', {},
      el('table', { class: 'hotkeys' }, ...rows),
      el('p', { class: 'sp-muted' }, 'Клавиши можно переназначить: Внешний вид и настройки → Клавиши. Кусочки прилипают только к соседям, никогда к «месту на столе».'),
    ),
  });
}

// ---------------- победа ----------------
export function showComplete(game, profRes = null) {
  const C = game.client;
  const s = C.state.stats;
  const canvas = el('canvas', { class: 'confetti' });
  document.body.append(canvas);
  confetti(canvas);
  const snaps = Object.entries(s.snaps || {}).sort((a, b) => b[1] - a[1]);
  const hasRewards = profRes && (profRes.xpGained > 0 || profRes.leveledUp || profRes.unlocked?.length > 0);
  const rewardsBox = hasRewards ? el('div', { class: 'complete-rewards' },
    el('div', { class: 'complete-rewards-head' },
      profRes.xpGained > 0 ? el('span', { class: 'complete-xp' }, `+${profRes.xpGained} XP`) : null,
      profRes.leveledUp ? el('span', { class: 'complete-lvl' }, `Уровень ${profRes.newLevel}!`) : null,
    ),
    profRes.unlocked?.length ? el('div', { class: 'complete-achs' },
      ...profRes.unlocked.map((a) => {
        const rar = RARITIES[a.rarity] || RARITIES.common;
        return el('div', { class: 'complete-ach-pill', style: { '--rar': rar.color } },
          el('span', { class: 'complete-ach-ic', html: iconSvg(a.icon || 'trophy', 15) }),
          el('span', { class: 'complete-ach-name' }, a.name),
        );
      }),
    ) : null,
  ) : null;
  modal({
    title: 'Пазл собран!', width: 480, cls: 'complete',
    body: el('div', {},
      el('img', { class: 'complete-img', src: C.imageUrl }),
      rewardsBox,
      el('table', { class: 'stats' },
        el('tr', {}, el('td', {}, 'Кусочков'), el('td', {}, C.geo.count)),
        el('tr', {}, el('td', {}, 'Время'), el('td', {}, fmtTime(s.activeMs || 0))),
        el('tr', {}, el('td', {}, 'Перемещений'), el('td', {}, s.moves || 0)),
        ...snaps.map(([n, k]) => el('tr', {}, el('td', { 'data-notr': '' }, n), el('td', {}, `${k} соединений · ★ ${(s.points || {})[n] || 0}`))))),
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
