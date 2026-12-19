// Окно создания комнаты

import { CHEATS } from './rules.js';
import { el, modal, toast } from './ui.js';
import { CUT_STYLES, MAX_CHAOS, cutStyleName, generatePuzzle, chooseGrid } from '../../shared/geometry.js';
import { DEFAULT_OPTIONS } from '../../shared/room-logic.js';
import { piecePath } from './sprites.js';
import { recordEvent } from './profile.js';
import { createTagEditor, createRatingPicker } from './library-ui.js';
import { iconSvg } from './icons.js';

const PREVIEW_W = 560, PREVIEW_H = 400;
const MIN_PIECE_PX = 96;   // меньше — кусочки размытые, поэтому мелкие картинки увеличиваем
const MAX_SIDE = 8192;
const SOFT_MAX_SIDE = 4096;

const ORDER_LABELS = ['Хаос', 'Россыпь', 'Аккуратно', 'Идеально'];

function labeledSlider({ min, max, step, value, labels, onInput }) {
  const input = el('input', { type: 'range', min, max, step, value, class: 'lab-range' });
  const marks = el('div', { class: 'lab-marks' }, ...labels.map((l, i) => el('span', {
    class: 'lab-mark', style: { left: (i / (labels.length - 1)) * 100 + '%' },
    onclick: () => { input.value = min + ((max - min) * i) / (labels.length - 1); input.dispatchEvent(new Event('input')); },
  }, l)));
  const update = () => {
    const t = (input.value - min) / (max - min);
    const idx = Math.round(t * (labels.length - 1));
    marks.querySelectorAll('.lab-mark').forEach((m, i) => m.classList.toggle('on', i === idx));
    input.style.setProperty('--p', t * 100 + '%');
  };
  input.addEventListener('input', () => { update(); onInput(+input.value); });
  update();
  return { root: el('div', { class: 'lab-slider' }, input, marks), input };
}

export function openCreateDialog(onCreated, initialFile, opts = {}) {
  const folders = Array.isArray(opts.folders) ? opts.folders : [];
  const suggestedTags = Array.isArray(opts.suggestedTags) ? opts.suggestedTags : [];
  const st = {
    src: null,       // исходная картинка (ImageBitmap)
    prev: null,      // уменьшенная для предпросмотра
    name: '',
    target: 500,
    grid: null,
    crop: { cx: 0.5, cy: 0.5, zoom: 1 },
    chaos: 1, square: false,
    order: 85, box: false,
    rotation: false, flip: false,
    noStacking: true, noLock: false, noMultiSelect: false, noRectSelect: false, fairLight: true, record: true,
    folderId: opts.defaultFolderId && folders.some((f) => f.id === opts.defaultFolderId) ? opts.defaultFolderId : null,
    rating: 'sfw',
  };
  for (const [k] of CHEATS) st[k] = false;

  // ---------- левая часть: картинка и обрезка ----------
  const fileInput = el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
  const drop = el('div', { class: 'drop-zone' }, el('div', { class: 'dz-icon' }, '🖼'), el('div', { class: 'dz-title' }, 'Выбери картинку'), el('div', { class: 'sp-muted' }, 'клик, перетаскивание файла или Ctrl+V'));
  const cv = el('canvas', { class: 'cut-preview hidden' });
  const wrap = el('div', { class: 'preview-wrap' }, drop, cv, fileInput);
  const cropHint = el('div', { class: 'sp-muted center crop-hint hidden' }, 'Тяни рамку, чтобы выбрать часть картинки · колесо — приблизить');
  const zoomRow = el('div', { class: 'row crop-zoom hidden' });
  const zoomIn = el('input', { type: 'range', min: 1, max: 4, step: 0.01, value: 1 });
  zoomIn.addEventListener('input', () => { st.crop.zoom = +zoomIn.value; clampCrop(); draw(); });
  zoomRow.append(el('span', { class: 'sp-muted' }, 'Обрезка'), zoomIn,
    el('button', { class: 'btn small', onclick: () => { st.crop = { cx: 0.5, cy: 0.5, zoom: 1 }; zoomIn.value = 1; draw(); } }, 'Сбросить'),
    el('button', { class: 'btn small', onclick: () => fileInput.click() }, 'Другая картинка'));

  // ---------- правая часть ----------
  const nameIn = el('input', { class: 'input', placeholder: 'Название комнаты', maxlength: 80 });
  const countIn = el('input', { class: 'input count-input', type: 'number', min: 2, max: 5000, value: st.target });
  const countInfo = el('div', { class: 'count-info' });
  const presets = el('div', { class: 'presets' });
  for (const n of [50, 100, 250, 450, 750, 1000, 1500, 2000, 2500]) {
    presets.append(el('button', { class: 'chip', onclick: () => { countIn.value = n; setCount(n); } }, n));
  }
  countIn.addEventListener('input', () => setCount(+countIn.value));

  // ползунок плавный: можно поставить что-то между уровнями, а правее «Безумной» — ещё сильнее
  let chaosRaf = 0;
  const chaosText = (v) => `${cutStyleName(v)} · ${v.toFixed(2)} — ${CUT_STYLES[Math.round(v)].desc}`;
  const chaos = labeledSlider({ min: 0, max: MAX_CHAOS, step: 0.05, value: st.chaos, labels: CUT_STYLES.map((c) => c.name), onInput: (v) => {
    st.chaos = v; chaosDesc.textContent = chaosText(v);
    cancelAnimationFrame(chaosRaf); chaosRaf = requestAnimationFrame(draw);
  } });
  const chaosDesc = el('div', { class: 'set-hint' }, chaosText(st.chaos));
  const square = check('Без ключей (квадраты)', st.square, (v) => { st.square = v; chaos.root.classList.toggle('dim', v); draw(); });

  const order = labeledSlider({ min: 0, max: 100, step: 1, value: st.order, labels: ORDER_LABELS, onInput: (v) => { st.order = v; } });
  const box = check('Начать с коробки', st.box, (v) => { st.box = v; order.root.classList.toggle('dim', v); boxHint.classList.toggle('hidden', !v); },
    'Кусочки лежат в пакете в коробке — сам открываешь и высыпаешь кучей или горстями');
  const boxHint = el('div', { class: 'set-hint hidden' }, 'В режиме коробки раскладка не нужна: кусочки высыпаются кучей, а потом их можно разложить кнопкой.');

  const rotation = check('Случайно повернуть кусочки', st.rotation, (v) => { st.rotation = v; }, 'Кусочки лежат повёрнутыми на 90/180/270° — крути ← → или ПКМ, пока держишь');
  const flip = check('Часть кусочков рубашкой вверх', st.flip, (v) => { st.flip = v; if (!v && st.backFile) { st.backFile = null; renderBack(); } }, 'Случайно, примерно половина — переворачиваются кликом или F');

  // двусторонний пазл: вторая картинка на обороте
  const backInput = el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
  const backBox = el('div', { class: 'back-pick' });
  const renderBack = () => {
    backBox.innerHTML = '';
    if (st.backFile) {
      backBox.append(el('img', { src: URL.createObjectURL(st.backFile) }),
        el('div', {}, el('div', {}, 'На обороте — вторая картинка'), el('div', { class: 'set-hint' }, 'Перевёрнутые кусочки показывают её зеркально. Чтобы понять, где лицо, придётся присматриваться.')),
        el('button', { class: 'btn small', onclick: () => { st.backFile = null; renderBack(); } }, 'Убрать'));
    } else {
      backBox.append(el('button', { class: 'btn small', onclick: () => backInput.click() }, 'Двусторонний пазл: выбрать картинку для оборота'),
        el('span', { class: 'set-hint' }, 'Включит переворот рубашкой'));
    }
  };
  backInput.addEventListener('change', () => {
    if (!backInput.files[0]) return;
    st.backFile = backInput.files[0];
    if (!st.flip) { st.flip = true; flip.querySelector('input').checked = true; }
    renderBack();
  });
  renderBack();

  // правила комнаты — общие для всех игроков, их потом можно поменять в игре (кнопка «Правила комнаты»)
  const cheatInputs = [];
  const allow = (k, label, hint) => {
    const i = el('input', { type: 'checkbox', checked: !st[k] });
    i.addEventListener('change', () => { st[k] = !i.checked; });
    cheatInputs.push([k, i]);
    return el('label', { class: 'check' }, i, el('span', {}, label, hint ? el('div', { class: 'set-hint' }, hint) : null));
  };
  const setAll = (v) => { for (const [k, i] of cheatInputs) { st[k] = v; i.checked = !v; } };
  const restr = el('details', { class: 'restr' }, el('summary', {}, 'Правила комнаты (читы и ограничения)'),
    el('div', { class: 'set-hint' }, 'Правила действуют для всех игроков в этой комнате. Потом их можно поменять в игре кнопкой «Правила комнаты».'),
    check('Запретить сборку в куче', st.noStacking, (v) => { st.noStacking = v; }, 'Кусочек не прилипает, если лежит поверх других или накрыт другим'),
    check('Честный свет', st.fairLight, (v) => { st.fairLight = v; }, 'По блику нельзя понять, как повёрнут кусочек'),
    el('div', { class: 'rules-head' }, el('b', {}, 'Помощники — галочка значит «разрешено»'),
      el('div', { class: 'row' },
        el('button', { class: 'btn small', type: 'button', onclick: () => setAll(true) }, 'Честная игра'),
        el('button', { class: 'btn small', type: 'button', onclick: () => setAll(false) }, 'Разрешить всё'))),
    el('div', { class: 'rules-grid' }, ...CHEATS.map(([k, label, hint]) => allow(k, label, hint))),
    check('Запретить закрепление кусочков', st.noLock, (v) => { st.noLock = v; }),
    check('Запретить выделять несколько кусочков', st.noMultiSelect, (v) => { st.noMultiSelect = v; }),
    check('Запретить рамку выделения', st.noRectSelect, (v) => { st.noRectSelect = v; }),
    check('Записывать ходы для видео сборки', st.record, (v) => { st.record = v; }, 'Пишется только когда кусочки двигаются'));

  // Библиотека: папка, теги, контент-рейтинг
  const folderSel = el('select', { class: 'input' },
    el('option', { value: '', selected: !st.folderId }, 'Без папки'),
    ...folders.map((f) => el('option', { value: f.id, selected: st.folderId === f.id, 'data-notr': '' }, f.name)));
  folderSel.addEventListener('change', () => { st.folderId = folderSel.value || null; });
  const ratingPicker = createRatingPicker('sfw', (r) => { st.rating = r; });
  const tagEditor = createTagEditor({ tags: [], suggestedTags });

  const createBtn = el('button', { class: 'btn primary big', disabled: true, style: { flex: '1' } }, 'Создать комнату');
  const planBtn = el('button', {
    class: 'btn big',
    disabled: true,
    'data-tip': 'Сохранить пазл в список «Планирую», не открывая стол',
    html: iconSvg('bookmark', 17) + '<span>В планы</span>',
  });
  const createActions = el('div', { class: 'create-actions' }, createBtn, planBtn);

  function check(label, value, onChange, hint) {
    const i = el('input', { type: 'checkbox', checked: value });
    i.addEventListener('change', () => onChange(i.checked));
    return el('label', { class: 'check big' }, i, el('span', {}, label, hint ? el('div', { class: 'set-hint' }, hint) : null));
  }

  // ---------- расчёты ----------
  function setCount(n) {
    st.target = Math.max(2, Math.min(5000, Math.round(n) || 2));
    updateGrid();
    draw();
  }
  function cropRect() {
    // прямоугольник обрезки в пикселях исходной картинки
    const W = st.src.width, H = st.src.height;
    const aspect = st.grid.aspect;
    let w = W, h = W / aspect;
    if (h > H) { h = H; w = H * aspect; }
    w /= st.crop.zoom; h /= st.crop.zoom;
    const x = Math.max(0, Math.min(W - w, st.crop.cx * W - w / 2));
    const y = Math.max(0, Math.min(H - h, st.crop.cy * H - h / 2));
    return { x, y, w, h };
  }
  function clampCrop() {
    if (!st.src) return;
    const r = cropRect();
    st.crop.cx = (r.x + r.w / 2) / st.src.width;
    st.crop.cy = (r.y + r.h / 2) / st.src.height;
  }
  function outputSize() {
    const r = cropRect();
    const srcPiece = Math.min(r.w / st.grid.cols, r.h / st.grid.rows);
    let s = 1;
    if (srcPiece < MIN_PIECE_PX) s = MIN_PIECE_PX / srcPiece;
    if (Math.max(r.w, r.h) * s > SOFT_MAX_SIDE) s = Math.max(MIN_PIECE_PX / srcPiece, SOFT_MAX_SIDE / Math.max(r.w, r.h));
    s = Math.min(s, MAX_SIDE / Math.max(r.w, r.h));
    return { w: Math.round(r.w * s), h: Math.round(r.h * s), piece: Math.round(srcPiece * s), upscaled: s > 1.01 };
  }
  function updateGrid() {
    if (!st.src) { countInfo.textContent = ''; return; }
    st.grid = chooseGrid(st.target, st.src.width, st.src.height);
    clampCrop();
    const out = outputSize();
    const cropLoss = Math.round(st.grid.loss * 100);
    countInfo.innerHTML = '';
    countInfo.append(...[
      el('div', { class: 'count-main' + (st.grid.exact ? ' ok' : ' warn') },
        `${st.grid.cols} × ${st.grid.rows} = ${st.grid.count} кусочков`, st.grid.exact ? ' ✓' : ''),
      !st.grid.exact ? el('div', { class: 'set-hint' }, `Ровно ${st.target} не делится на сетку без сильной обрезки — взято ближайшее.`) : null,
      el('div', { class: 'set-hint' },
        `кусочек ≈ ${out.piece} px · картинка ${out.w}×${out.h}` + (cropLoss ? ` · обрезано ${cropLoss}%` : '') + (out.upscaled ? ' · увеличена для чёткости' : '')),
    ].filter(Boolean));
  }

  // ---------- предпросмотр ----------
  let drawTimer = null;
  function draw() {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(drawNow, 30);
  }
  let view = null; // масштаб картинки в предпросмотре
  function drawNow() {
    if (!st.src) return;
    updateGrid();
    const W = st.src.width, H = st.src.height;
    const s = Math.min(PREVIEW_W / W, PREVIEW_H / H);
    const dpr = devicePixelRatio || 1;
    cv.width = Math.round(W * s * dpr); cv.height = Math.round(H * s * dpr);
    cv.style.width = Math.round(W * s) + 'px'; cv.style.height = Math.round(H * s) + 'px';
    view = { s };
    const g = cv.getContext('2d');
    g.setTransform(dpr * s, 0, 0, dpr * s, 0, 0);
    g.drawImage(st.prev, 0, 0, W, H);
    const r = cropRect();
    // затемнение вне обрезки
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.beginPath(); g.rect(0, 0, W, H); g.rect(r.x, r.y, r.w, r.h); g.fill('evenodd');
    // нарезка внутри
    const geo = generatePuzzle({ cols: st.grid.cols, rows: st.grid.rows, width: r.w, height: r.h, seed: 'preview', chaos: st.chaos, cutV: 2, style: st.square ? 'square' : 'classic' });
    g.save();
    g.translate(r.x, r.y);
    const lw = 1 / (s * dpr);
    g.lineWidth = lw * 2.2 * dpr; g.strokeStyle = 'rgba(0,0,0,0.5)';
    const paths = geo.pieces.map(piecePath);
    for (const p of paths) g.stroke(p);
    g.lineWidth = lw * 1 * dpr; g.strokeStyle = 'rgba(255,255,255,0.85)';
    for (const p of paths) g.stroke(p);
    g.restore();
    g.lineWidth = 2 / s; g.strokeStyle = '#ffffff';
    g.strokeRect(r.x, r.y, r.w, r.h);
  }

  // перетаскивание рамки и колесо
  cv.addEventListener('pointerdown', (e) => {
    if (!st.src) return;
    e.stopPropagation();
    cv.setPointerCapture(e.pointerId);
    const sx = e.clientX, sy = e.clientY, c0 = { ...st.crop };
    const move = (ev) => {
      st.crop.cx = c0.cx + (ev.clientX - sx) / view.s / st.src.width;
      st.crop.cy = c0.cy + (ev.clientY - sy) / view.s / st.src.height;
      clampCrop(); draw();
    };
    const up = () => { cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); };
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
  });
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    st.crop.zoom = Math.max(1, Math.min(4, st.crop.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08)));
    zoomIn.value = st.crop.zoom;
    clampCrop(); draw();
  }, { passive: false });

  const loadFile = async (file) => {
    try {
      const bmp = await createImageBitmap(file);
      st.src = bmp;
      const ps = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const pc = document.createElement('canvas');
      pc.width = Math.round(bmp.width * ps); pc.height = Math.round(bmp.height * ps);
      pc.getContext('2d').drawImage(bmp, 0, 0, pc.width, pc.height);
      st.prev = pc;
      st.crop = { cx: 0.5, cy: 0.5, zoom: 1 }; zoomIn.value = 1;
      if (!nameIn.value) nameIn.value = (file.name || 'Пазл').replace(/\.[^.]+$/, '').slice(0, 80) || 'Пазл';
      drop.classList.add('hidden');
      cv.classList.remove('hidden');
      cropHint.classList.remove('hidden');
      zoomRow.classList.remove('hidden');
      createBtn.disabled = false;
      planBtn.disabled = false;
      drawNow();
    } catch (e) {
      toast('Не получилось открыть картинку: ' + e.message, 'error');
    }
  };
  wrap.addEventListener('click', (e) => { if (!st.src || e.target === drop || drop.contains(e.target)) fileInput.click(); });
  fileInput.addEventListener('change', () => { if (fileInput.files[0]) loadFile(fileInput.files[0]); });
  wrap.addEventListener('dragover', (e) => { e.preventDefault(); wrap.classList.add('over'); });
  wrap.addEventListener('dragleave', () => wrap.classList.remove('over'));
  wrap.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation(); wrap.classList.remove('over');
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    if (f) loadFile(f);
  });
  const onPaste = (e) => {
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
    if (f) { e.preventDefault(); loadFile(f); }
  };
  document.addEventListener('paste', onPaste);

  const doCreate = async (asPlanned) => {
    if (!st.src) return;
    createBtn.disabled = true;
    planBtn.disabled = true;
    createBtn.textContent = 'Нарезаю…';
    try {
      updateGrid();
      const r = cropRect();
      const out = outputSize();
      const c = document.createElement('canvas'); c.width = out.w; c.height = out.h;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, out.w, out.h);
      g.imageSmoothingQuality = 'high';
      g.drawImage(st.src, r.x, r.y, r.w, r.h, 0, 0, out.w, out.h);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.93));
      const ts = Math.min(1, 420 / Math.max(out.w, out.h));
      const tc = document.createElement('canvas');
      tc.width = Math.round(out.w * ts); tc.height = Math.round(out.h * ts);
      tc.getContext('2d').drawImage(c, 0, 0, tc.width, tc.height);
      const tblob = await new Promise((res) => tc.toBlob(res, 'image/jpeg', 0.85));
      // оборот: подгоняем вторую картинку под размер (обрезка «по заполнению»)
      let backBuf = null;
      if (st.backFile) {
        const bb = await createImageBitmap(st.backFile);
        const bc = document.createElement('canvas'); bc.width = out.w; bc.height = out.h;
        const bg = bc.getContext('2d');
        const sc = Math.max(out.w / bb.width, out.h / bb.height);
        bg.imageSmoothingQuality = 'high';
        bg.drawImage(bb, (out.w - bb.width * sc) / 2, (out.h - bb.height * sc) / 2, bb.width * sc, bb.height * sc);
        backBuf = await (await new Promise((res) => bc.toBlob(res, 'image/jpeg', 0.92))).arrayBuffer();
      }
      const options = { ...DEFAULT_OPTIONS };
      Object.assign(options, {
        rotation: st.rotation, flip: st.flip, boxMode: st.box, order: st.order / 100,
        noStacking: st.noStacking, noLock: st.noLock, noMultiSelect: st.noMultiSelect, noRectSelect: st.noRectSelect,
        fairLight: st.fairLight, record: st.record,
      });
      for (const [k] of CHEATS) options[k] = !!st[k];
      const meta = {
        status: asPlanned ? 'planned' : 'auto',
        folderId: st.folderId || null,
        rating: ratingPicker.getValue(),
        tags: tagEditor.commit(),
      };
      const id = await window.api.createRoom({
        name: nameIn.value.trim() || 'Пазл',
        image: await blob.arrayBuffer(), thumb: await tblob.arrayBuffer(), mime: 'image/jpeg',
        width: out.w, height: out.h,
        cols: st.grid.cols, rows: st.grid.rows, chaos: st.chaos, style: st.square ? 'square' : 'classic',
        options, backImage: backBuf, meta,
      });
      recordEvent({ type: 'roomCreate' });
      m.close();
      if (asPlanned && opts.onPlanned) {
        toast('Добавлено в планы', 'info', 2200);
        opts.onPlanned(id);
      } else {
        onCreated(id);
      }
    } catch (e) {
      console.error(e);
      toast('Ошибка: ' + e.message, 'error');
      createBtn.disabled = false;
      planBtn.disabled = false;
      createBtn.textContent = 'Создать комнату';
    }
  };
  createBtn.addEventListener('click', () => doCreate(false));
  planBtn.addEventListener('click', () => doCreate(true));

  const block = (title, ...c) => el('div', { class: 'cr-block' }, el('div', { class: 'cr-title' }, title), ...c);
  const m = modal({
    title: 'Новая комната', width: 1080, cls: 'create',
    onClose: () => document.removeEventListener('paste', onPaste),
    body: el('div', { class: 'create-grid' },
      el('div', { class: 'create-left' }, wrap, cropHint, zoomRow),
      el('div', { class: 'create-right' },
        block('Название', nameIn),
        block('Количество кусочков', el('div', { class: 'row' }, countIn, presets), countInfo),
        block('Библиотека и теги',
          el('div', { class: 'cr-lib-row' }, el('span', { class: 'field-label' }, 'Папка'), folderSel),
          el('div', { class: 'cr-lib-row' }, el('span', { class: 'field-label' }, 'Рейтинг контента'), ratingPicker.root),
          el('div', { class: 'cr-lib-row' }, el('span', { class: 'field-label' }, 'Теги'), tagEditor.root)),
        block('Резьба: от ровной к хаотичной', chaos.root, chaosDesc, square),
        block('Раскладка на столе', order.root, el('div', { class: 'set-hint' }, 'Кусочки стоят вокруг зоны сборки в центре стола. Чем правее — тем ровнее, как в «режиме аутиста».'), box, boxHint),
        block('Режим игры', rotation, flip, backBox, backInput),
        restr,
        createActions)),
  });
  if (initialFile) loadFile(initialFile);
}
