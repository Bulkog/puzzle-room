// Диалоги и виджеты организации библиотеки: теги, папки, метаданные комнаты, контроль NSFW/NSFL, фильтры и массовые действия

import { el, modal, toast, confirmBox, PALETTE } from './ui.js';
import { iconSvg } from './icons.js';
import {
  ROOM_STATUSES, CONTENT_RATINGS, FOLDER_ICONS, SIZE_BUCKETS,
  sanitizeTag, sanitizeTags, MAX_TAGS_PER_ROOM,
} from '../../shared/library-logic.js';

// ---------- Редактор тегов в стиле Gelbooru (через пробел, с автодополнением) ----------
export function createTagEditor({ tags = [], suggestedTags = [], onChange } = {}) {
  let list = sanitizeTags(tags);
  let curAvail = [];
  const wrap = el('div', { class: 'tag-editor' });
  const chips = el('div', { class: 'tag-editor-chips' });
  const input = el('input', {
    class: 'tag-editor-input',
    placeholder: 'night_sky cat_ears (пробел или Enter)…',
    maxlength: 120,
  });
  const suggBox = el('div', { class: 'tag-editor-sugg' });

  const emit = () => onChange?.([...list]);

  const addRaw = (raw) => {
    const parts = String(raw || '').split(/[\s,;]+/);
    let changed = false;
    for (const p of parts) {
      const clean = sanitizeTag(p);
      if (!clean || list.includes(clean)) continue;
      if (list.length >= MAX_TAGS_PER_ROOM) {
        toast(`Максимум ${MAX_TAGS_PER_ROOM} тегов на пазл`, 'info', 2200);
        break;
      }
      list.push(clean);
      changed = true;
    }
    if (changed) {
      render();
      emit();
    }
  };

  const removeTag = (tag) => {
    list = list.filter((x) => x !== tag);
    render();
    emit();
  };

  const renderSuggestions = () => {
    suggBox.innerHTML = '';
    const q = sanitizeTag(input.value);
    curAvail = (suggestedTags || [])
      .filter((tg) => !list.includes(tg) && (!q || tg.includes(q)))
      .slice(0, 14);
    if (!curAvail.length) {
      suggBox.classList.add('hidden');
      return;
    }
    suggBox.classList.remove('hidden');
    for (const tg of curAvail) {
      suggBox.append(el('button', {
        type: 'button',
        class: 'tag-sugg',
        'data-notr': '',
        onclick: () => {
          addRaw(tg);
          input.value = '';
          input.focus();
        },
      }, tg));
    }
  };

  const render = () => {
    chips.innerHTML = '';
    for (const tg of list) {
      chips.append(el('span', { class: 'tag-chip editable' },
        el('span', { 'data-notr': '' }, tg),
        el('button', {
          type: 'button',
          class: 'tag-chip-x',
          onclick: () => removeTag(tg),
        }, '×')));
    }
    chips.append(input);
    renderSuggestions();
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === ',') {
      if (e.key === ' ' && !input.value.trim()) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      if (input.value.trim()) {
        addRaw(input.value);
        input.value = '';
        renderSuggestions();
      }
    } else if (e.key === 'Tab' && input.value.trim() && curAvail.length) {
      e.preventDefault();
      addRaw(curAvail[0]);
      input.value = '';
      renderSuggestions();
    } else if (e.key === 'Backspace' && !input.value && list.length) {
      removeTag(list[list.length - 1]);
    }
  });
  input.addEventListener('input', () => {
    if (/[\s,;]+/.test(input.value)) {
      const parts = input.value.split(/[\s,;]+/);
      const tail = parts.pop() || '';
      if (parts.length) addRaw(parts.join(' '));
      input.value = tail;
    }
    renderSuggestions();
  });
  input.addEventListener('blur', () => {
    if (input.value.trim()) {
      addRaw(input.value);
      input.value = '';
    }
  });
  chips.addEventListener('click', (e) => {
    if (e.target === chips) input.focus();
  });

  wrap.append(chips, suggBox);
  render();

  return {
    root: wrap,
    getTags: () => [...list],
    setTags: (next) => { list = sanitizeTags(next); render(); },
    commit: () => {
      if (input.value.trim()) {
        addRaw(input.value);
        input.value = '';
      }
      return [...list];
    },
  };
}

// ---------- Выбор рейтинга контента (SFW / NSFW / NSFL) ----------
export function createRatingPicker(value = 'sfw', onChange) {
  let cur = CONTENT_RATINGS.some((r) => r.id === value) ? value : 'sfw';
  const box = el('div', { class: 'rating-picker' });
  const render = () => {
    box.innerHTML = '';
    for (const r of CONTENT_RATINGS) {
      const btn = el('button', {
        type: 'button',
        class: `rating-opt rating-${r.id}` + (cur === r.id ? ' on' : ''),
        style: { '--rc': r.color },
        'data-tip': r.desc,
        onclick: () => {
          cur = r.id;
          render();
          onChange?.(cur);
        },
      }, el('span', { class: 'rating-dot' }), el('span', {}, r.name));
      box.append(btn);
    }
  };
  render();
  return { root: box, getValue: () => cur };
}

// ---------- Редактор папки (создание / изменение / удаление) ----------
export function openFolderDialog(folder, { onSave, onDelete } = {}) {
  const isEdit = !!folder;
  const nameIn = el('input', {
    class: 'input',
    value: folder?.name || '',
    placeholder: 'Например: Природа, Аниме, Пейзажи…',
    maxlength: 40,
  });
  let color = folder?.color || PALETTE[0];
  let icon = folder?.icon || 'folder';

  const sw = el('div', { class: 'swatches' });
  const iconGrid = el('div', { class: 'folder-icon-grid' });

  const renderControls = () => {
    sw.innerHTML = '';
    for (const c of PALETTE.slice(0, 10)) {
      sw.append(el('button', {
        type: 'button',
        class: 'swatch' + (c === color ? ' on' : ''),
        style: { background: c },
        onclick: () => { color = c; renderControls(); },
      }));
    }
    const custom = el('input', { type: 'color', value: color });
    custom.addEventListener('input', () => { color = custom.value; renderControls(); });
    sw.append(el('label', { class: 'swatch custom', title: 'Свой цвет' }, custom));

    iconGrid.innerHTML = '';
    for (const ic of FOLDER_ICONS) {
      iconGrid.append(el('button', {
        type: 'button',
        class: 'folder-ico-btn' + (ic === icon ? ' on' : ''),
        style: ic === icon ? { borderColor: color, color } : {},
        html: iconSvg(ic, 18),
        onclick: () => { icon = ic; renderControls(); },
      }));
    }
  };
  renderControls();

  const submit = async () => {
    const name = nameIn.value.trim().slice(0, 40);
    if (!name) {
      toast('Введи название папки', 'error', 2000);
      nameIn.focus();
      return false;
    }
    await onSave?.({
      id: folder?.id || ('f_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)),
      name,
      color,
      icon,
    });
    return true;
  };

  const buttons = [];
  if (isEdit && onDelete) {
    buttons.push({
      label: 'Удалить папку',
      kind: 'danger',
      onClick: async () => {
        const ok = await confirmBox(
          `Удалить папку «${folder.name}»? Пазлы останутся в библиотеке без папки.`,
          'Удалить',
        );
        if (!ok) return false;
        await onDelete(folder.id);
        return true;
      },
    });
  }
  buttons.push({ label: 'Отмена' });
  buttons.push({ label: isEdit ? 'Сохранить' : 'Создать папку', kind: 'primary', onClick: submit });

  const m = modal({
    title: isEdit ? 'Редактировать папку' : 'Новая папка',
    width: 460,
    body: el('div', { class: 'settings' },
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Название папки'), nameIn),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Цвет'), sw),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Значок'), iconGrid)),
    buttons,
  });
  nameIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      Promise.resolve(submit()).then((ok) => { if (ok) m.close(); });
    }
  });
  setTimeout(() => nameIn.focus(), 30);
}

// ---------- Окно свойств и организации комнаты ----------
export function openRoomMetaDialog(room, { folders = [], suggestedTags = [], onCreateFolder, onSaved } = {}) {
  const meta = room.meta || {};
  let status = meta.status || 'auto';
  let folderId = meta.folderId || '';
  let pinned = !!meta.pinned;
  let curFolders = [...folders];

  const nameIn = el('input', { class: 'input', value: room.name || '', maxlength: 80, placeholder: 'Название комнаты' });
  const noteIn = el('input', { class: 'input', value: meta.note || '', maxlength: 200, placeholder: 'Короткая заметка о пазле…' });

  // Статусы
  const statusBox = el('div', { class: 'status-picker' });
  const renderStatuses = () => {
    statusBox.innerHTML = '';
    for (const s of ROOM_STATUSES) {
      statusBox.append(el('button', {
        type: 'button',
        class: 'status-opt' + (status === s.id ? ' on' : ''),
        style: { '--sc': s.color },
        onclick: () => { status = s.id; renderStatuses(); },
      }, el('span', { html: iconSvg(s.icon, 15) }), el('span', {}, s.name)));
    }
  };
  renderStatuses();

  // Папка
  const folderSel = el('select', { class: 'input' });
  const renderFolderSelect = () => {
    folderSel.innerHTML = '';
    folderSel.append(el('option', { value: '', selected: !folderId }, 'Без папки'));
    for (const f of curFolders) {
      folderSel.append(el('option', { value: f.id, selected: folderId === f.id, 'data-notr': '' }, f.name));
    }
  };
  renderFolderSelect();
  folderSel.addEventListener('change', () => { folderId = folderSel.value || null; });

  const folderRow = el('div', { class: 'row' },
    folderSel,
    onCreateFolder
      ? el('button', {
          type: 'button',
          class: 'btn small',
          'data-tip': 'Новая папка',
          html: iconSvg('folderPlus', 16),
          onclick: () => openFolderDialog(null, {
            onSave: async (nf) => {
              const updated = await onCreateFolder(nf);
              curFolders = updated || [...curFolders, nf];
              folderId = nf.id;
              renderFolderSelect();
            },
          }),
        })
      : null);

  // Рейтинг
  const ratingPicker = createRatingPicker(meta.rating || 'sfw');

  // Теги
  const tagEditor = createTagEditor({ tags: meta.tags || [], suggestedTags });

  // Закрепление
  const pinBtn = el('button', {
    type: 'button',
    class: 'btn toggle-pill' + (pinned ? ' on' : ''),
    onclick: () => { pinned = !pinned; pinBtn.classList.toggle('on', pinned); },
  }, el('span', { html: iconSvg('pin', 15) }), el('span', {}, 'Закрепить сверху'));

  const save = async () => {
    const newName = nameIn.value.trim().slice(0, 80);
    if (newName && newName !== room.name) {
      await window.api.renameRoom(room.id, newName);
    }
    const tags = tagEditor.commit();
    await window.api.updateRoomMeta(room.id, {
      status,
      folderId: folderId || null,
      rating: ratingPicker.getValue(),
      tags,
      pinned,
      note: noteIn.value.trim().slice(0, 200),
    });
    await onSaved?.();
  };

  modal({
    title: 'Свойства пазла',
    width: 580,
    cls: 'room-meta-modal',
    body: el('div', { class: 'settings' },
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Название'), nameIn),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Статус'), statusBox),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Папка'), folderRow),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Рейтинг контента'), ratingPicker.root),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Теги'), tagEditor.root),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Закрепление'), el('div', { class: 'row' }, pinBtn)),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Заметка'), noteIn)),
    buttons: [
      { label: 'Отмена' },
      { label: 'Сохранить', kind: 'primary', onClick: save },
    ],
  });
}

// ---------- Массовое редактирование выбранных комнат ----------
export function openBatchEditDialog(ids, { folders = [], suggestedTags = [], onDone } = {}) {
  const statusSel = el('select', { class: 'input' },
    el('option', { value: '__keep__' }, '— не менять —'),
    ...ROOM_STATUSES.map((s) => el('option', { value: s.id }, s.name)));

  const folderSel = el('select', { class: 'input' },
    el('option', { value: '__keep__' }, '— не менять —'),
    el('option', { value: '__none__' }, 'Без папки'),
    ...folders.map((f) => el('option', { value: f.id, 'data-notr': '' }, f.name)));

  const ratingSel = el('select', { class: 'input' },
    el('option', { value: '__keep__' }, '— не менять —'),
    ...CONTENT_RATINGS.map((r) => el('option', { value: r.id }, r.name)));

  const addTagsEd = createTagEditor({ tags: [], suggestedTags });
  const remTagsEd = createTagEditor({ tags: [], suggestedTags });

  modal({
    title: 'Массовое изменение',
    width: 540,
    body: el('div', { class: 'settings' },
      el('div', { class: 'set-hint', style: { marginBottom: '12px' } }, `Выбрано пазлов: ${ids.length}`),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Статус'), statusSel),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Папка'), folderSel),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Рейтинг контента'), ratingSel),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Добавить теги'), addTagsEd.root),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Удалить теги'), remTagsEd.root)),
    buttons: [
      { label: 'Отмена' },
      {
        label: 'Применить',
        kind: 'primary',
        onClick: async () => {
          const patch = {};
          if (statusSel.value !== '__keep__') patch.status = statusSel.value;
          if (folderSel.value !== '__keep__') patch.folderId = folderSel.value === '__none__' ? null : folderSel.value;
          if (ratingSel.value !== '__keep__') patch.rating = ratingSel.value;
          const addTags = addTagsEd.commit();
          const removeTags = remTagsEd.commit();
          if (addTags.length) patch.addTags = addTags;
          if (removeTags.length) patch.removeTags = removeTags;
          if (Object.keys(patch).length) {
            await window.api.batchRoomMeta(ids, patch);
            toast(`Обновлено пазлов: ${ids.length}`, 'info', 2200);
          }
          await onDone?.();
        },
      },
    ],
  });
}

// ---------- Всплывающие поповеры (NSFW/NSFL и Фильтры) ----------
let activePopover = null;
export function closeLibraryPopover() {
  if (activePopover) {
    activePopover.cleanup();
    activePopover = null;
  }
}

function openAnchoredPopover(anchorEl, contentEl, width = 320) {
  closeLibraryPopover();
  const pop = el('div', { class: 'lib-popover', style: { width: width + 'px' } }, contentEl);
  document.body.append(pop);

  const position = () => {
    const ar = anchorEl.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = ar.right - pr.width;
    if (left < 10) left = Math.max(10, ar.left);
    if (left + pr.width > innerWidth - 10) left = innerWidth - pr.width - 10;
    let top = ar.bottom + 6;
    if (top + pr.height > innerHeight - 10) top = Math.max(10, ar.top - pr.height - 6);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  };
  position();

  const onDown = (e) => {
    if (!pop.contains(e.target) && !anchorEl.contains(e.target)) closeLibraryPopover();
  };
  const onKey = (e) => { if (e.key === 'Escape') closeLibraryPopover(); };
  setTimeout(() => {
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
  }, 0);

  const cleanup = () => {
    document.removeEventListener('pointerdown', onDown);
    document.removeEventListener('keydown', onKey);
    pop.remove();
  };
  activePopover = { el: pop, cleanup, reposition: position };
  return activePopover;
}

const MODE_OPTIONS = [
  { id: 'hide', label: 'Скрыть' },
  { id: 'blur', label: 'Размыть' },
  { id: 'show', label: 'Показать' },
];

export function openContentPolicyPopover(anchorEl, view, counts, onUpdate) {
  const body = el('div', { class: 'lib-pop-body' });

  const render = (v) => {
    body.innerHTML = '';

    // Безопасный режим
    const safeToggle = el('label', { class: 'lib-pop-safe' + (v.safeMode ? ' on' : '') },
      el('input', {
        type: 'checkbox',
        checked: !!v.safeMode,
        onchange: (e) => {
          const next = { ...v, safeMode: e.target.checked };
          onUpdate(next);
          render(next);
        },
      }),
      el('div', { class: 'lib-pop-safe-txt' },
        el('div', { class: 'lib-pop-title' }, 'Безопасный режим (Alt+H)'),
        el('div', { class: 'set-hint' }, 'Мгновенно скрывает все NSFW и NSFL пазлы, их счётчики и теги')));

    const modeRow = (title, badgeCls, key, total) => {
      const seg = el('div', { class: 'seg-ctrl' }, ...MODE_OPTIONS.map((opt) => el('button', {
        type: 'button',
        class: 'seg-btn' + (v[key] === opt.id ? ' on' : ''),
        disabled: !!v.safeMode,
        onclick: () => {
          const next = { ...v, [key]: opt.id };
          onUpdate(next);
          render(next);
        },
      }, opt.label)));

      return el('div', { class: 'lib-pop-section' + (v.safeMode ? ' dimmed' : '') },
        el('div', { class: 'lib-pop-rowhead' },
          el('span', { class: `rating-pill ${badgeCls}` }, title),
          total > 0 ? el('span', { class: 'sp-muted', 'data-notr': '' }, String(total)) : null),
        seg);
    };

    body.append(
      safeToggle,
      modeRow('NSFW', 'rating-nsfw', 'nsfwMode', v.safeMode ? 0 : (counts?.totalNsfw || 0)),
      modeRow('NSFL', 'rating-nsfl', 'nsflMode', v.safeMode ? 0 : (counts?.totalNsfl || 0)),
      el('div', { class: 'set-hint' }, 'При размытии картинку можно временно раскрыть кнопкой глаза на карточке.'),
    );
  };

  render(view);
  openAnchoredPopover(anchorEl, body, 330);
}

export function openFiltersPopover(anchorEl, view, onUpdate) {
  const body = el('div', { class: 'lib-pop-body' });

  const render = (v) => {
    body.innerHTML = '';

    // Размер
    const sizePills = el('div', { class: 'filter-pills' }, ...SIZE_BUCKETS.map((b) => el('button', {
      type: 'button',
      class: 'filter-pill' + (v.sizeBucket === b.id ? ' on' : ''),
      onclick: () => {
        const next = { ...v, sizeBucket: b.id };
        onUpdate(next);
        render(next);
      },
    }, b.name)));

    // Рейтинг контента
    const ratingOpts = [
      { id: 'all', name: 'Любой' },
      { id: 'sfw', name: 'Только SFW' },
      ...(!v.safeMode ? [{ id: 'nsfw', name: 'Только NSFW' }, { id: 'nsfl', name: 'Только NSFL' }] : []),
    ];
    const ratingPills = el('div', { class: 'filter-pills' }, ...ratingOpts.map((r) => el('button', {
      type: 'button',
      class: 'filter-pill' + (v.onlyRating === r.id ? ' on' : ''),
      onclick: () => {
        const next = { ...v, onlyRating: r.id };
        onUpdate(next);
        render(next);
      },
    }, r.name)));

    // Модификаторы
    const chk = (label, key) => el('label', { class: 'check' },
      el('input', {
        type: 'checkbox',
        checked: !!v[key],
        onchange: (e) => {
          const next = { ...v, [key]: e.target.checked };
          onUpdate(next);
          render(next);
        },
      }),
      el('span', {}, label));

    const resetBtn = el('button', {
      type: 'button',
      class: 'btn small wide',
      onclick: () => {
        const next = {
          ...v,
          sizeBucket: 'all',
          onlyRating: 'all',
          onlyRotation: false,
          onlyFlip: false,
          onlyBox: false,
        };
        onUpdate(next);
        render(next);
      },
    }, 'Сбросить фильтры');

    body.append(
      el('div', { class: 'lib-pop-section' }, el('div', { class: 'lib-pop-title' }, 'Размер пазла'), sizePills),
      el('div', { class: 'lib-pop-section' }, el('div', { class: 'lib-pop-title' }, 'Рейтинг контента'), ratingPills),
      el('div', { class: 'lib-pop-section' },
        el('div', { class: 'lib-pop-title' }, 'Режимы игры'),
        chk('С поворотом кусочков', 'onlyRotation'),
        chk('С переворотом рубашкой', 'onlyFlip'),
        chk('Начинать из коробки', 'onlyBox')),
      resetBtn,
    );
  };

  render(view);
  openAnchoredPopover(anchorEl, body, 320);
}
