// Список комнат, создание новой, подключение к другу

import { el, modal, toast, confirmBox, promptBox, contextMenu, fmtTime, fmtDate, PALETTE } from './ui.js';
import { getSettings, setSettings } from './settings.js';
import { settingsForm } from './dialogs.js';
import { CUT_STYLES, generatePuzzle, gridFor } from '../../shared/geometry.js';
import { piecePath } from './sprites.js';

const MAX_SIDE = 4096;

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
    const head = el('div', { class: 'lobby-head' },
      el('div', { class: 'logo' }, el('span', { class: 'logo-icon' }, '🧩'), 'Puzzle Room'),
      el('div', { class: 'tb-spacer' }),
      el('button', { class: 'btn', onclick: () => this.openGlobalStats() }, '📊 Статистика'),
      el('button', { class: 'btn', onclick: () => this.openJoin() }, '📡 Подключиться к другу'),
      el('button', { class: 'btn primary', onclick: () => this.openCreate() }, '＋ Новая комната'),
      this.profile,
    );
    this.grid = el('div', { class: 'room-grid' });
    const info = await window.api.info();
    root.append(el('div', { class: 'lobby' }, head, this.grid,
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
    this.profile.append(el('span', { class: 'avatar', style: { background: S.color } }, S.nickname[0]?.toUpperCase()), el('span', {}, S.nickname), el('span', { class: 'gear' }, '⚙'));
  }

  openSettings() {
    modal({ title: '⚙ Настройки', width: 560, body: settingsForm(), onClose: () => this.renderProfile() });
  }

  async refresh() {
    this.rooms = await window.api.listRooms();
    const g = this.grid;
    g.innerHTML = '';
    g.append(el('div', { class: 'room-card new', onclick: () => this.openCreate() },
      el('div', { class: 'new-plus' }, '＋'), el('div', {}, 'Новая комната'), el('div', { class: 'sp-muted' }, 'или перетащи / вставь картинку (Ctrl+V)')));
    for (const r of this.rooms) {
      const done = !!r.completedAt;
      g.append(el('div', { class: 'room-card' + (done ? ' done' : ''), onclick: () => this.onOpen(r.id) },
        el('div', { class: 'room-thumb', style: { backgroundImage: r.thumb ? `url(${r.thumb})` : 'none' } },
          done ? el('div', { class: 'room-badge' }, '✓ Собран') : r.inBox === r.pieces ? el('div', { class: 'room-badge new' }, 'В коробке') : null,
          el('button', { class: 'room-menu', title: 'Действия', onclick: (e) => { e.stopPropagation(); this.roomMenu(r, e); } }, '⋯')),
        el('div', { class: 'room-info' },
          el('div', { class: 'room-name' }, r.name),
          el('div', { class: 'room-meta' }, `${r.pieces} шт. · ${CUT_STYLES[r.chaos]?.name || ''}${r.style === 'square' ? ' · квадраты' : ''}${r.rotation ? ' · поворот' : ''}`),
          el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (r.progress * 100).toFixed(1) + '%' } })),
          el('div', { class: 'room-meta' }, `${(r.progress * 100).toFixed(0)}% · ⏱ ${fmtTime(r.activeMs)} · ${fmtDate(r.lastPlayedAt)}`))));
    }
  }

  roomMenu(r, e) {
    contextMenu(e.clientX, e.clientY, [
      { icon: '▶', label: 'Играть', action: () => this.onOpen(r.id) },
      { icon: '✎', label: 'Переименовать', action: async () => { const n = await promptBox('Название', r.name); if (n?.trim()) { await window.api.renameRoom(r.id, n.trim()); this.refresh(); } } },
      { icon: '↺', label: 'Начать заново (всё обратно в коробку)', action: async () => { if (await confirmBox(`Сбросить прогресс «${r.name}»? Все кусочки вернутся в коробку, мини-столы удалятся.`, 'Сбросить')) { await window.api.resetRoom(r.id); this.refresh(); } } },
      '-',
      { icon: '🗑', label: 'Удалить', action: async () => { if (await confirmBox(`Удалить комнату «${r.name}» навсегда?`, 'Удалить')) { await window.api.deleteRoom(r.id); this.refresh(); } } },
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
    modal({ title: '📊 Общая статистика', width: 520, body: el('table', { class: 'stats' }, ...rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, String(v))))) });
  }

  openJoin() {
    const S = getSettings();
    const addr = el('input', { class: 'input', placeholder: 'например 26.12.34.56:47800', value: S.lastJoinAddress });
    const nick = el('input', { class: 'input', value: S.nickname, maxlength: 24 });
    let color = S.color;
    const sw = el('div', { class: 'swatches' }, ...PALETTE.slice(0, 10).map((c) => el('button', {
      class: 'swatch' + (c === color ? ' on' : ''), style: { background: c },
      onclick: (e) => { color = c; for (const b of sw.children) b.classList.remove('on'); e.currentTarget.classList.add('on'); },
    })));
    const status = el('div', { class: 'join-status' });
    const go = async () => {
      let a = addr.value.trim().replace(/^wss?:\/\//, '').replace(/\/.*$/, '');
      if (!a) { status.textContent = 'Введи адрес'; return false; }
      if (!/:\d+$/.test(a)) a += ':' + (S.lastPort || 47800);
      setSettings({ lastJoinAddress: addr.value.trim(), nickname: nick.value.trim() || S.nickname, color });
      status.textContent = 'Подключаюсь…';
      m.close();
      this.onJoin('ws://' + a);
      return false;
    };
    const m = modal({
      title: '📡 Подключиться к другу', width: 480,
      body: el('div', { class: 'settings' },
        el('p', {}, 'Друг открывает свою комнату и жмёт «Пригласить» → «Открыть для сети». Вставь адрес, который он тебе пришлёт.'),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Адрес (IP:порт)'), addr),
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
    const st = { img: null, name: '', target: 300, chaos: 1, square: false, rotation: false, flip: 0 };
    const fileInput = el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    const drop = el('div', { class: 'drop-zone' }, el('div', { class: 'dz-icon' }, '🖼'), el('div', {}, 'Выбери картинку'), el('div', { class: 'sp-muted' }, 'клик, перетаскивание или Ctrl+V'));
    const prev = el('canvas', { class: 'cut-preview hidden' });
    const prevWrap = el('div', { class: 'preview-wrap' }, drop, prev, fileInput);
    const nameIn = el('input', { class: 'input', placeholder: 'Название', maxlength: 80 });
    const countLabel = el('span', { class: 'count-label' });
    const slider = el('input', { type: 'range', min: 0, max: 1000, value: 0 });
    const presets = el('div', { class: 'presets' });
    const styles = el('div', { class: 'cut-styles' });
    const square = el('label', { class: 'check' }, el('input', { type: 'checkbox' }), 'Без ключей (квадраты)');
    const rot = el('label', { class: 'check' }, el('input', { type: 'checkbox' }), 'Поворот кусочков');
    const flipVal = el('span', {}, '0%');
    const flip = el('input', { type: 'range', min: 0, max: 100, step: 5, value: 0 });
    const createBtn = el('button', { class: 'btn primary big', disabled: true }, 'Создать комнату');

    const MIN = 12, MAX = 2500;
    const toSlider = (n) => Math.round((Math.log(n / MIN) / Math.log(MAX / MIN)) * 1000);
    const fromSlider = (v) => Math.round(MIN * Math.pow(MAX / MIN, v / 1000));
    slider.value = toSlider(st.target);

    const grid = () => st.img ? gridFor(st.target, st.img.width, st.img.height) : null;
    const updateCount = () => {
      const g = grid();
      countLabel.textContent = g ? `${g.cols} × ${g.rows} = ${g.cols * g.rows} кусочков` : `~${st.target} кусочков`;
    };
    for (const n of [50, 100, 200, 300, 500, 750, 1000, 1500, 2000]) {
      presets.append(el('button', { class: 'chip', onclick: () => { st.target = n; slider.value = toSlider(n); updateCount(); drawPreview(); } }, n));
    }
    slider.addEventListener('input', () => { st.target = fromSlider(+slider.value); updateCount(); schedulePreview(); });
    const renderStyles = () => {
      styles.innerHTML = '';
      for (const s of CUT_STYLES) {
        styles.append(el('button', { class: 'cut-style' + (st.chaos === s.id ? ' on' : ''), title: s.desc, onclick: () => { st.chaos = s.id; renderStyles(); drawPreview(); } },
          el('div', { class: 'cs-bars' }, ...[0, 1, 2, 3, 4].map((i) => el('i', { class: i <= s.id ? 'on' : '' }))), s.name));
      }
    };
    renderStyles();
    square.firstChild.addEventListener('change', (e) => { st.square = e.target.checked; styles.classList.toggle('dim', st.square); drawPreview(); });
    rot.firstChild.addEventListener('change', (e) => { st.rotation = e.target.checked; });
    flip.addEventListener('input', () => { st.flip = +flip.value; flipVal.textContent = st.flip + '%'; });

    let pv = null;
    const schedulePreview = () => { clearTimeout(pv); pv = setTimeout(drawPreview, 120); };
    const drawPreview = () => {
      if (!st.img) return;
      const g = grid();
      const W = 520, H = 340;
      const s = Math.min(W / st.img.width, H / st.img.height);
      prev.width = Math.round(st.img.width * s * devicePixelRatio);
      prev.height = Math.round(st.img.height * s * devicePixelRatio);
      prev.style.width = Math.round(st.img.width * s) + 'px';
      prev.style.height = Math.round(st.img.height * s) + 'px';
      const ctx = prev.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(st.img.canvas, 0, 0, prev.width, prev.height);
      const geo = generatePuzzle({ cols: g.cols, rows: g.rows, width: st.img.width, height: st.img.height, seed: 'preview', chaos: st.chaos, style: st.square ? 'square' : 'classic' });
      const k = s * devicePixelRatio;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      ctx.lineWidth = 1.6 / k;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      for (const p of geo.pieces) ctx.stroke(piecePath(p));
      ctx.lineWidth = 0.7 / k;
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      for (const p of geo.pieces) ctx.stroke(piecePath(p));
    };

    const loadFile = async (file) => {
      try {
        const bmp = await createImageBitmap(file);
        const s = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
        const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d');
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
        g.imageSmoothingQuality = 'high';
        g.drawImage(bmp, 0, 0, w, h);
        st.img = { canvas: c, width: w, height: h };
        if (!nameIn.value) nameIn.value = (file.name || 'Пазл').replace(/\.[^.]+$/, '').slice(0, 80) || 'Пазл';
        drop.classList.add('hidden');
        prev.classList.remove('hidden');
        createBtn.disabled = false;
        updateCount();
        drawPreview();
      } catch (e) {
        toast('Не получилось открыть картинку: ' + e.message, 'error');
      }
    };
    prevWrap.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => { if (fileInput.files[0]) loadFile(fileInput.files[0]); });
    prevWrap.addEventListener('dragover', (e) => { e.preventDefault(); prevWrap.classList.add('over'); });
    prevWrap.addEventListener('dragleave', () => prevWrap.classList.remove('over'));
    prevWrap.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation(); prevWrap.classList.remove('over');
      const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
      if (f) loadFile(f);
    });
    const onPaste = (e) => {
      const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
      if (f) { e.preventDefault(); loadFile(f); }
    };
    document.addEventListener('paste', onPaste);

    createBtn.addEventListener('click', async () => {
      if (!st.img) return;
      createBtn.disabled = true;
      createBtn.textContent = 'Создаю…';
      try {
        const g = grid();
        const blob = await new Promise((r) => st.img.canvas.toBlob(r, 'image/jpeg', 0.93));
        const ts = Math.min(1, 360 / Math.max(st.img.width, st.img.height));
        const tc = document.createElement('canvas');
        tc.width = Math.round(st.img.width * ts); tc.height = Math.round(st.img.height * ts);
        tc.getContext('2d').drawImage(st.img.canvas, 0, 0, tc.width, tc.height);
        const tblob = await new Promise((r) => tc.toBlob(r, 'image/jpeg', 0.82));
        const id = await window.api.createRoom({
          name: nameIn.value.trim() || 'Пазл',
          image: await blob.arrayBuffer(), thumb: await tblob.arrayBuffer(), mime: 'image/jpeg',
          width: st.img.width, height: st.img.height,
          cols: g.cols, rows: g.rows, chaos: st.chaos, style: st.square ? 'square' : 'classic',
          rotation: st.rotation, flipPercent: st.flip,
        });
        m.close();
        this.onOpen(id);
      } catch (e) {
        toast('Ошибка: ' + e.message, 'error');
        createBtn.disabled = false;
        createBtn.textContent = 'Создать комнату';
      }
    });

    const m = modal({
      title: 'Новая комната', width: 980, cls: 'create',
      onClose: () => document.removeEventListener('paste', onPaste),
      body: el('div', { class: 'create-grid' },
        el('div', { class: 'create-left' }, prevWrap, el('div', { class: 'sp-muted center' }, 'Так будет нарезана картинка')),
        el('div', { class: 'create-right settings' },
          el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Название'), nameIn),
          el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Количество кусочков'), slider, countLabel, presets),
          el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Резьба: от ровной к хаотичной'), styles, square),
          el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Как в жизни'),
            rot, el('span', { class: 'field-hint' }, 'Кусочки высыпаются повёрнутыми на 90/180/270° — их надо повернуть правильно (Q/E, колесо при переносе)'),
            el('div', { class: 'row' }, el('span', {}, 'Перевёрнуты рубашкой вверх: '), flipVal), flip,
            el('span', { class: 'field-hint' }, 'Часть кусочков падает картинкой вниз — переворачивай двойным кликом или F')),
          createBtn)),
    });
    updateCount();
    if (initialFile) loadFile(initialFile);
  }
}
