// Список комнат, создание новой, подключение к другу

import { LANGS } from './i18n.js';
import { el, modal, toast, confirmBox, promptBox, contextMenu, fmtTime, fmtDate, PALETTE } from './ui.js';
import { getSettings, setSettings } from './settings.js';
import { openSettings } from './settings-ui.js';
import { CUT_STYLES } from '../../shared/geometry.js';
import { openCreateDialog } from './create.js';
import { iconSvg } from './icons.js';


export class Lobby {
  constructor({ onOpen, onJoin }) {
    this.onOpen = onOpen;
    this.onJoin = onJoin;
  }

  async show(root) {
    this.root = root;
    root.innerHTML = '';
    const S = getSettings();
    this.profile = el('button', { class: 'profile', title: 'Настройки', onclick: () => this.openSettings() });
    this.renderProfile();
    const hour = new Date().getHours();
    const greet = hour < 5 ? 'Доброй ночи' : hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер';
    const head = el('div', { class: 'lobby-head' },
      el('div', { class: 'logo' }, el('span', { class: 'logo-mark', html: iconSvg('shape', 22) }), 'Puzzle Room'),
      el('div', { class: 'tb-spacer' }),
      el('button', { class: 'btn ghost', onclick: () => this.openGlobalStats(), html: iconSvg('trophy', 17) + '<span>Статистика</span>' }),
      el('button', { class: 'btn ghost', onclick: () => this.openJoin(), html: iconSvg('wifi', 17) + '<span>К другу</span>' }),
      el('button', { class: 'btn ghost', onclick: () => this.openSettings(), html: iconSvg('palette', 17) + '<span>Вид</span>' }),
      (() => {
        const sel = el('select', { class: 'lang-select', 'data-tip': 'Язык интерфейса', 'data-notr': '' },
          ...LANGS.map(([k, name]) => el('option', { value: k, selected: (S.language || 'en') === k }, name)));
        sel.addEventListener('change', () => setSettings({ language: sel.value }));
        return sel;
      })(),
      this.profile,
    );
    const hero = el('div', { class: 'lobby-hero' },
      el('div', {},
        el('div', { class: 'hero-title' }, `${greet}, ${S.nickname}`),
        el('div', { class: 'hero-sub' }, 'Выбери пазл или сделай новый из своей картинки')),
      el('button', { class: 'btn primary big', onclick: () => this.openCreate(), html: iconSvg('plus', 18) + '<span>Новая комната</span>' }));
    this.grid = el('div', { class: 'room-grid' });
    const info = await window.api.info();
    root.append(el('div', { class: 'lobby' }, head, hero, this.grid,
      el('div', { class: 'lobby-foot' }, `v${info.version}`, ' · ',
        el('a', { href: '#', onclick: (e) => { e.preventDefault(); window.api.openDataDir(); } }, 'папка с данными'))));
    await this.refresh();
    this.onPaste = (e) => {
      if (document.querySelector('.modal-back')) return;
      const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
      if (f) this.openCreate(f);
    };
    document.addEventListener('paste', this.onPaste);
    root.addEventListener('dragover', (e) => e.preventDefault());
    root.addEventListener('drop', (e) => {
      e.preventDefault();
      const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/'));
      if (f && !document.querySelector('.modal-back')) this.openCreate(f);
    });
  }

  hide() { document.removeEventListener('paste', this.onPaste); }

  renderProfile() {
    const S = getSettings();
    this.profile.innerHTML = '';
    this.profile.append(el('span', { class: 'avatar', style: { background: S.color } }, S.nickname[0]?.toUpperCase()), el('span', {}, S.nickname));
  }

  openSettings() {
    openSettings(null);
    const off = setInterval(() => { if (!document.querySelector('.settings-modal')) { clearInterval(off); this.renderProfile(); } }, 300);
  }

  async refresh() {
    this.rooms = await window.api.listRooms();
    const g = this.grid;
    g.innerHTML = '';
    g.append(el('div', { class: 'room-card new', onclick: () => this.openCreate() },
      el('div', { class: 'new-plus', html: iconSvg('plus', 34) }), el('div', { class: 'new-title' }, 'Новая комната'), el('div', { class: 'sp-muted' }, 'или перетащи / вставь картинку (Ctrl+V)')));
    for (const r of this.rooms) {
      const done = !!r.completedAt;
      g.append(el('div', { class: 'room-card' + (done ? ' done' : ''), onclick: () => this.onOpen(r.id), oncontextmenu: (e) => { e.preventDefault(); this.roomMenu(r, e); } },
        el('div', { class: 'room-thumb', style: { backgroundImage: r.thumb ? `url(${r.thumb})` : 'none' } },
          done ? el('div', { class: 'room-badge' }, '✓ Собран') : r.inBox === r.pieces ? el('div', { class: 'room-badge new' }, 'В коробке') : null,
          el('button', { class: 'room-menu', 'data-tip': 'Действия', onclick: (e) => { e.stopPropagation(); this.roomMenu(r, e); } }, '⋯'),
          el('div', { class: 'room-play', html: iconSvg('send', 22) })),
        el('div', { class: 'room-info' },
          el('div', { class: 'room-name' }, r.name),
          el('div', { class: 'room-meta' }, `${r.pieces} шт. · ${CUT_STYLES[r.chaos]?.name || ''}${r.style === 'square' ? ' · квадраты' : ''}${r.rotation ? ' · поворот' : ''}`),
          el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (r.progress * 100).toFixed(1) + '%' } })),
          el('div', { class: 'room-meta' }, `${(r.progress * 100).toFixed(0)}% · ⏱ ${fmtTime(r.activeMs)} · ${fmtDate(r.lastPlayedAt)}`))));
    }
  }

  roomMenu(r, e) {
    contextMenu(e.clientX, e.clientY, [
      { icon: 'send', label: 'Играть', action: () => this.onOpen(r.id) },
      { icon: 'edit', label: 'Переименовать', action: async () => { const n = await promptBox('Название', r.name); if (n?.trim()) { await window.api.renameRoom(r.id, n.trim()); this.refresh(); } } },
      { icon: 'reset', label: 'Начать заново (всё обратно в коробку)', action: async () => { if (await confirmBox(`Сбросить прогресс «${r.name}»? Все кусочки вернутся в коробку, мини-столы удалятся.`, 'Сбросить')) { await window.api.resetRoom(r.id); this.refresh(); } } },
      '-',
      { icon: 'trash', label: 'Удалить', action: async () => { if (await confirmBox(`Удалить комнату «${r.name}» навсегда?`, 'Удалить')) { await window.api.deleteRoom(r.id); this.refresh(); } } },
    ]);
  }

  openGlobalStats() {
    const R = this.rooms || [];
    const done = R.filter((r) => r.completedAt);
    const rows = [
      ['Комнат', R.length],
      ['Собрано пазлов', done.length],
      ['Кусочков в собранных', done.reduce((a, r) => a + r.pieces, 0)],
      ['Всего соединений', R.reduce((a, r) => a + r.snaps, 0)],
      ['Общее время', fmtTime(R.reduce((a, r) => a + r.activeMs, 0))],
      ['Самый большой собранный', done.length ? Math.max(...done.map((r) => r.pieces)) + ' шт.' : '—'],
      ['Самая быстрая сборка', done.length ? (() => { const b = [...done].sort((a, c) => a.activeMs / a.pieces - c.activeMs / c.pieces)[0]; return `${b.name} — ${fmtTime(b.activeMs)} (${b.pieces} шт.)`; })() : '—'],
    ];
    modal({ title: 'Общая статистика', width: 520, body: el('table', { class: 'stats' }, ...rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, String(v))))) });
  }

  openJoin() {
    const S = getSettings();
    const addr = el('input', { class: 'input', placeholder: 'например 26.12.34.56:47800 или https://….trycloudflare.com', value: S.lastJoinAddress });
    const nick = el('input', { class: 'input', value: S.nickname, maxlength: 24 });
    let color = S.color;
    const sw = el('div', { class: 'swatches' }, ...PALETTE.slice(0, 10).map((c) => el('button', {
      class: 'swatch' + (c === color ? ' on' : ''), style: { background: c },
      onclick: (e) => { color = c; for (const b of sw.children) b.classList.remove('on'); e.currentTarget.classList.add('on'); },
    })));
    const status = el('div', { class: 'join-status' });
    const go = async () => {
      // IP:порт (локалка, VPN, playit.gg) или ссылка туннеля/сервера: https://… → wss://…
      const raw = addr.value.trim();
      if (!raw) { status.textContent = 'Введи адрес'; return false; }
      let url;
      const m1 = /^(wss?|https?):\/\/(.+)$/i.exec(raw);
      if (m1) {
        const proto = m1[1].toLowerCase();
        url = (proto === 'https' || proto === 'wss' ? 'wss://' : 'ws://') + m1[2].replace(/\/+$/, '');
      } else {
        let a = raw.replace(/\/.*$/, '');
        if (!/:\d+$/.test(a)) a += ':' + (S.lastPort || 47800);
        url = 'ws://' + a;
      }
      setSettings({ lastJoinAddress: addr.value.trim(), nickname: nick.value.trim() || S.nickname, color });
      status.textContent = 'Подключаюсь…';
      m.close();
      this.onJoin(url);
      return false;
    };
    const m = modal({
      title: 'Подключиться к другу', width: 480,
      body: el('div', { class: 'settings' },
        el('p', {}, 'Друг открывает свою комнату и жмёт «Пригласить» → «Открыть для сети». Вставь адрес, который он тебе пришлёт.'),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Адрес (IP:порт или ссылка)'), addr),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Твой ник'), nick),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Цвет'), sw),
        status),
      buttons: [{ label: 'Отмена' }, { label: 'Подключиться', kind: 'primary', onClick: go }],
    });
    addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    setTimeout(() => addr.focus(), 30);
  }

  // ---------------- создание комнаты ----------------
  openCreate(initialFile) {
    openCreateDialog((id) => this.onOpen(id), initialFile);
  }
}
