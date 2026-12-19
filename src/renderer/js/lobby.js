// Лобби и продвинутая библиотека пазлов: статусы, папки, теги, NSFW/NSFL, сортировка, фильтрация, группировка

import { LANGS, t } from './i18n.js';
import { el, modal, toast, confirmBox, promptBox, contextMenu, fmtTime, fmtDate, PALETTE } from './ui.js';
import { getSettings, setSettings } from './settings.js';
import { openSettings } from './settings-ui.js';
import { CUT_STYLES } from '../../shared/geometry.js';
import { parseJoinUrl } from '../../shared/room-logic.js';
import { openCreateDialog } from './create.js';
import { iconSvg } from './icons.js';
import { getProfile, onProfile, syncFromRooms, updateProfile } from './profile.js';
import { openProfileModal, renderAvatar } from './profile-ui.js';
import {
  ROOM_STATUSES, ROOM_STATUS_MAP, CONTENT_RATINGS, CONTENT_RATING_MAP,
  SORT_FIELDS, GROUP_MODES, SIZE_BUCKET_MAP,
  defaultLibraryView, effectiveRoomStatus, filterAndSortRooms, groupRooms,
  collectLibraryCounts, collectTagCounts, countActiveFilters, sanitizeFolders,
} from '../../shared/library-logic.js';
import {
  openRoomMetaDialog, openFolderDialog, openBatchEditDialog,
  openContentPolicyPopover, openFiltersPopover, closeLibraryPopover,
} from './library-ui.js';

const SIDEBAR_STATUSES = [
  { id: 'all',       name: 'Все пазлы',   icon: 'layout',      color: 'var(--accent)' },
  { id: 'playing',   name: 'В процессе',  icon: 'clock',       color: '#4da6ff' },
  { id: 'planned',   name: 'Планирую',    icon: 'bookmark',    color: '#b47cff' },
  { id: 'onhold',    name: 'Отложенные',  icon: 'pauseCircle', color: '#e9a84c' },
  { id: 'completed', name: 'Законченные', icon: 'checkCircle', color: '#52c480' },
  { id: 'dropped',   name: 'Брошенные',   icon: 'xCircle',     color: '#e05555' },
];

export class Lobby {
  constructor({ onOpen, onJoin }) {
    this.onOpen = onOpen;
    this.onJoin = onJoin;
    this.offProfile = null;
    this.rooms = [];
    this.revealedIds = new Set();   // временно раскрытые размытые NSFW/NSFL карточки
    this.selectMode = false;
    this.selectedIds = new Set();
    this.tagSearch = '';
    this.view = this._loadView();
  }

  _loadView() {
    const saved = getSettings().libraryView;
    const v = { ...defaultLibraryView(), ...(saved && typeof saved === 'object' ? saved : {}) };
    if (!SIDEBAR_STATUSES.some((s) => s.id === v.status)) v.status = 'all';
    return v;
  }

  _saveView() {
    setSettings({ libraryView: { ...this.view, search: '' } });
  }

  _setView(patch, { persist = true } = {}) {
    const prevSafe = this.view.safeMode;
    this.view = { ...this.view, ...patch };
    if (this.view.safeMode && !prevSafe) {
      this.revealedIds.clear();
      if (this.view.onlyRating === 'nsfw' || this.view.onlyRating === 'nsfl') {
        this.view.onlyRating = 'all';
      }
    }
    if (persist) this._saveView();
    this.renderLibrary();
  }

  _folders() {
    return sanitizeFolders(getProfile()?.folders || []);
  }

  async _saveFolders(nextFolders) {
    const clean = sanitizeFolders(nextFolders);
    await updateProfile({ folders: clean });
    return clean;
  }

  _allVisibleTagNames() {
    return collectTagCounts(this.rooms || [], this.view).map((x) => x.tag);
  }

  async show(root) {
    this.root = root;
    root.innerHTML = '';
    const S = getSettings();
    this.view = this._loadView();
    this.revealedIds.clear();
    this.selectMode = false;
    this.selectedIds.clear();

    const openProf = (tab = 'overview') => openProfileModal({
      initialTab: tab,
      onJoin: (url, raw) => this.onJoin(url, raw),
      onSwitch: () => { this.renderProfile(); this.refresh(); },
    });

    this.profile = el('button', { class: 'profile', title: 'Профиль', onclick: () => openProf('overview') });
    this.renderProfile();

    const head = el('div', { class: 'lobby-head' },
      el('div', { class: 'logo' }, el('span', { class: 'logo-mark', html: iconSvg('shape', 22) }), 'Puzzle Room'),
      el('div', { class: 'tb-spacer' }),
      el('button', { class: 'btn ghost', onclick: () => openProf('achievements'), html: iconSvg('trophy', 17) + '<span>Достижения</span>' }),
      el('button', { class: 'btn ghost', onclick: () => openProf('friends'), html: iconSvg('users', 17) + '<span>Друзья</span>' }),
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

    // Боковая панель + основная область библиотеки
    this.sidebarEl = el('aside', { class: 'lib-sidebar' });
    this.toolbarEl = el('div', { class: 'lib-toolbar' });
    this.activeBarEl = el('div', { class: 'lib-active-bar hidden' });
    this.batchBarEl = el('div', { class: 'lib-batch-bar hidden' });
    this.contentEl = el('div', { class: 'lib-content' });

    this.buildToolbar();

    this.layoutEl = el('div', { class: 'lib-layout' },
      this.sidebarEl,
      el('div', { class: 'lib-main' }, this.toolbarEl, this.activeBarEl, this.batchBarEl, this.contentEl),
    );

    const info = await window.api.info();
    root.append(el('div', { class: 'lobby' }, head, this.layoutEl,
      el('div', { class: 'lobby-foot' },
        `v${info.version}`, ' · ',
        el('a', { href: '#', onclick: (e) => { e.preventDefault(); window.api.openDataDir(); } }, 'папка с данными'),
        ' · ',
        el('span', { class: 'sp-muted' }, 'Alt+H — безопасный режим · Ctrl+V — новый пазл из буфера'))));

    await this.refresh();

    this.offProfile?.();
    this.offProfile = onProfile((_p, reason) => {
      this.renderProfile();
      if (reason === 'switch') {
        this.revealedIds.clear();
        this.selectedIds.clear();
        this.selectMode = false;
        this.refresh();
      } else {
        this.renderLibrary();
      }
    });

    this.onPaste = (e) => {
      if (document.querySelector('.modal-back')) return;
      const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
      if (f) this.openCreate(f);
    };
    document.addEventListener('paste', this.onPaste);

    this.onKeyDown = (e) => {
      if (document.querySelector('.modal-back')) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') {
        e.preventDefault();
        const nextSafe = !this.view.safeMode;
        this._setView({ safeMode: nextSafe });
        toast(nextSafe ? 'Безопасный режим включён' : 'Безопасный режим выключен', 'info', 2000);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') {
        e.preventDefault();
        this.searchIn?.focus();
        this.searchIn?.select();
        return;
      }
      if (e.key === 'Escape') {
        closeLibraryPopover();
        if (this.selectMode) {
          this.selectMode = false;
          this.selectedIds.clear();
          this.renderLibrary();
        }
      }
    };
    document.addEventListener('keydown', this.onKeyDown);

    this.onDragOver = (e) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    };
    this.onDrop = (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
      if (f && !document.querySelector('.modal-back')) this.openCreate(f);
    };
    root.addEventListener('dragover', this.onDragOver);
    root.addEventListener('drop', this.onDrop);
  }

  hide() {
    closeLibraryPopover();
    document.removeEventListener('paste', this.onPaste);
    document.removeEventListener('keydown', this.onKeyDown);
    if (this.root) {
      this.root.removeEventListener('dragover', this.onDragOver);
      this.root.removeEventListener('drop', this.onDrop);
    }
    this.offProfile?.();
    this.offProfile = null;
  }

  buildToolbar() {
    this.sidebarBtn = el('button', {
      class: 'btn icon-only',
      'data-tip': 'Боковая панель',
      html: iconSvg('sidebar', 17),
      onclick: () => this._setView({ sidebarOpen: !this.view.sidebarOpen }),
    });

    this.searchIn = el('input', {
      class: 'lib-search-input',
      value: this.view.search || '',
      placeholder: 'Поиск, тег, -исключить, ~или, тег*…',
    });
    this.searchClearBtn = el('button', {
      type: 'button',
      class: 'lib-search-clear hidden',
      onclick: () => {
        this.searchIn.value = '';
        this._setView({ search: '' }, { persist: false });
        this.searchIn.focus();
      },
    }, '×');
    this.searchIn.addEventListener('input', () => {
      this._setView({ search: this.searchIn.value }, { persist: false });
    });
    const searchWrap = el('div', { class: 'lib-search' },
      el('span', { class: 'lib-search-ico', html: iconSvg('search', 15) }),
      this.searchIn,
      this.searchClearBtn);

    // Фильтры
    this.filterBadgeEl = el('span', { class: 'lib-badge-cnt hidden', 'data-notr': '' });
    this.filterBtn = el('button', {
      class: 'btn lib-tool-btn',
      'data-tip': 'Фильтры по размеру, рейтингу и режимам',
      onclick: () => openFiltersPopover(this.filterBtn, this.view, (next) => this._setView(next)),
    }, el('span', { html: iconSvg('filter', 16) }), el('span', {}, 'Фильтры'), this.filterBadgeEl);

    // Сортировка
    this.sortSel = el('select', { class: 'lib-select', 'data-tip': 'Сортировка' },
      ...SORT_FIELDS.map((s) => el('option', { value: s.id }, s.name)));
    this.sortSel.addEventListener('change', () => this._setView({ sortBy: this.sortSel.value }));

    this.sortDirBtn = el('button', {
      class: 'btn icon-only',
      'data-tip': 'Направление сортировки',
      onclick: () => this._setView({ sortDir: this.view.sortDir === 'asc' ? 'desc' : 'asc' }),
    });

    // Группировка
    this.groupSel = el('select', { class: 'lib-select', 'data-tip': 'Группировка' },
      ...GROUP_MODES.map((g) => el('option', { value: g.id }, g.name)));
    this.groupSel.addEventListener('change', () => this._setView({ groupBy: this.groupSel.value }));

    // Контроль NSFW/NSFL + Безопасный режим
    this.policyLabelEl = el('span', {});
    this.policyBtn = el('button', {
      class: 'btn lib-tool-btn lib-policy-btn',
      'data-tip': 'Настройки NSFW / NSFL и безопасного режима (Alt+H)',
      onclick: () => openContentPolicyPopover(this.policyBtn, this.view, this.lastCounts, (next) => this._setView(next)),
    }, el('span', { html: iconSvg('shield', 16) }), this.policyLabelEl);

    // Переключатель вида
    this.layoutBtns = {};
    const layoutWrap = el('div', { class: 'lib-view-seg' });
    for (const [id, icon, tip] of [
      ['grid', 'layout', 'Сетка'],
      ['compact', 'grid', 'Компактная сетка'],
      ['list', 'list', 'Список'],
    ]) {
      const b = el('button', {
        class: 'lib-seg-ico',
        'data-tip': tip,
        html: iconSvg(icon, 16),
        onclick: () => this._setView({ layout: id }),
      });
      this.layoutBtns[id] = b;
      layoutWrap.append(b);
    }

    // Массовый выбор
    this.selectBtn = el('button', {
      class: 'btn icon-only',
      'data-tip': 'Выбрать несколько пазлов',
      html: iconSvg('checkSquare', 17),
      onclick: () => {
        this.selectMode = !this.selectMode;
        if (!this.selectMode) this.selectedIds.clear();
        this.renderLibrary();
      },
    });

    // Кнопка создания
    const newBtn = el('button', {
      class: 'btn primary lib-new-btn',
      onclick: () => this.openCreate(),
      html: iconSvg('plus', 17) + '<span>Новый пазл</span>',
    });

    this.toolbarEl.innerHTML = '';
    this.toolbarEl.append(
      this.sidebarBtn,
      searchWrap,
      this.filterBtn,
      el('div', { class: 'lib-sort-grp' }, this.sortSel, this.sortDirBtn),
      this.groupSel,
      this.policyBtn,
      layoutWrap,
      this.selectBtn,
      newBtn,
    );
  }

  renderProfile() {
    const p = getProfile();
    const S = getSettings();
    const name = p?.name || S.nickname || 'Игрок';
    this.profile.innerHTML = '';
    const nameSpan = el('span', name === 'Игрок' ? {} : { 'data-notr': '' }, name);
    if (p) {
      this.profile.append(renderAvatar(p, { size: 30, showLevel: true }), nameSpan);
    } else {
      this.profile.append(el('span', { class: 'avatar', style: { background: S.color } }, name[0]?.toUpperCase()), nameSpan);
    }
  }

  openSettings() {
    openSettings(null);
    const off = setInterval(() => { if (!document.querySelector('.settings-modal')) { clearInterval(off); this.renderProfile(); } }, 300);
  }

  async refresh() {
    this.rooms = await window.api.listRooms();
    await syncFromRooms(this.rooms);
    this.renderLibrary();
  }

  renderLibrary() {
    const folders = this._folders();
    const counts = collectLibraryCounts(this.rooms || [], this.view, folders);
    this.lastCounts = counts;
    const tagCounts = collectTagCounts(this.rooms || [], this.view);

    // Если выбранная папка удалена — сбрасываем
    if (this.view.folderId !== 'all' && this.view.folderId !== 'none' && !folders.some((f) => f.id === this.view.folderId)) {
      this.view.folderId = 'all';
    }

    const filtered = filterAndSortRooms(this.rooms || [], this.view, folders);
    const groups = groupRooms(filtered, this.view.groupBy, folders);

    this.updateToolbarState(counts);
    this.renderSidebar(folders, counts, tagCounts);
    this.renderActiveBar(folders, counts, filtered.length);
    this.renderBatchBar(filtered, folders);
    this.renderContent(groups, folders, counts, filtered.length);
  }

  updateToolbarState(counts) {
    this.layoutEl.classList.toggle('sidebar-collapsed', !this.view.sidebarOpen);
    this.sidebarBtn.classList.toggle('on', !!this.view.sidebarOpen);
    this.searchClearBtn.classList.toggle('hidden', !this.view.search);

    const activeF = countActiveFilters(this.view);
    this.filterBtn.classList.toggle('on', activeF > 0);
    this.filterBadgeEl.textContent = String(activeF);
    this.filterBadgeEl.classList.toggle('hidden', activeF === 0);

    this.sortSel.value = this.view.sortBy || 'lastPlayedAt';
    this.sortDirBtn.innerHTML = iconSvg(this.view.sortDir === 'asc' ? 'sortAsc' : 'sortDesc', 17);
    this.groupSel.value = this.view.groupBy || 'none';

    for (const [id, b] of Object.entries(this.layoutBtns)) {
      b.classList.toggle('on', this.view.layout === id);
    }

    this.selectBtn.classList.toggle('on', this.selectMode);

    // Кнопка контроля NSFW/NSFL
    this.policyBtn.classList.toggle('safe-on', !!this.view.safeMode);
    this.policyBtn.classList.toggle('show-on', !this.view.safeMode && (this.view.nsfwMode === 'show' || this.view.nsflMode === 'show'));
    if (this.view.safeMode) {
      this.policyLabelEl.textContent = 'Безопасный';
    } else if (counts.hiddenSensitive > 0) {
      this.policyLabelEl.textContent = `Контент (−${counts.hiddenSensitive})`;
    } else if (this.view.nsfwMode === 'show' && this.view.nsflMode === 'show') {
      this.policyLabelEl.textContent = 'Всё открыто';
    } else {
      this.policyLabelEl.textContent = 'Контент';
    }
  }

  _bindDropTarget(node, onDropRoom) {
    node.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('application/x-pr-room')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        node.classList.add('drop-over');
      }
    });
    node.addEventListener('dragleave', () => node.classList.remove('drop-over'));
    node.addEventListener('drop', async (e) => {
      node.classList.remove('drop-over');
      const raw = e.dataTransfer?.getData('application/x-pr-room');
      if (!raw) return;
      e.preventDefault();
      e.stopPropagation();
      const ids = raw.split(',').filter(Boolean);
      if (ids.length) await onDropRoom(ids);
    });
  }

  renderSidebar(folders, counts, tagCounts) {
    const sb = this.sidebarEl;
    sb.innerHTML = '';

    // 1. Статусы
    const statusSec = el('div', { class: 'lib-sb-sec' },
      el('div', { class: 'lib-sb-head' }, el('span', {}, 'Статусы')));
    for (const s of SIDEBAR_STATUSES) {
      const cnt = counts.status[s.id] || 0;
      const btn = el('button', {
        class: 'lib-nav-item' + (this.view.status === s.id ? ' on' : ''),
        onclick: () => this._setView({ status: s.id }),
      },
        el('span', { class: 'lib-nav-ico', style: { color: s.color }, html: iconSvg(s.icon, 16) }),
        el('span', { class: 'lib-nav-lbl' }, s.name),
        el('span', { class: 'lib-nav-cnt', 'data-notr': '' }, String(cnt)));

      // Drag-and-drop карточки на статус
      if (s.id !== 'all') {
        this._bindDropTarget(btn, async (ids) => {
          await window.api.batchRoomMeta(ids, { status: s.id });
          toast(`Статус: ${s.name}`, 'info', 1800);
          await this.refresh();
        });
      }
      statusSec.append(btn);
    }

    // 2. Папки
    const folderSec = el('div', { class: 'lib-sb-sec' },
      el('div', { class: 'lib-sb-head' },
        el('span', {}, 'Папки'),
        el('button', {
          class: 'lib-sb-add',
          'data-tip': 'Создать папку',
          html: iconSvg('plus', 15),
          onclick: () => this.openCreateFolder(),
        })));

    const allFolderBtn = el('button', {
      class: 'lib-nav-item' + (this.view.folderId === 'all' ? ' on' : ''),
      onclick: () => this._setView({ folderId: 'all' }),
    },
      el('span', { class: 'lib-nav-ico', html: iconSvg('folder', 16) }),
      el('span', { class: 'lib-nav-lbl' }, 'Все папки'),
      el('span', { class: 'lib-nav-cnt', 'data-notr': '' }, String(counts.folder.all || 0)));

    const noneFolderBtn = el('button', {
      class: 'lib-nav-item' + (this.view.folderId === 'none' ? ' on' : ''),
      onclick: () => this._setView({ folderId: 'none' }),
    },
      el('span', { class: 'lib-nav-ico muted', html: iconSvg('folder', 16) }),
      el('span', { class: 'lib-nav-lbl' }, 'Без папки'),
      el('span', { class: 'lib-nav-cnt', 'data-notr': '' }, String(counts.folder.none || 0)));
    this._bindDropTarget(noneFolderBtn, async (ids) => {
      await window.api.batchRoomMeta(ids, { folderId: null });
      toast('Убрано из папки', 'info', 1800);
      await this.refresh();
    });

    folderSec.append(allFolderBtn, noneFolderBtn);

    for (const f of folders) {
      const cnt = counts.folder[f.id] || 0;
      const row = el('div', {
        class: 'lib-nav-item folder-item' + (this.view.folderId === f.id ? ' on' : ''),
        onclick: () => this._setView({ folderId: f.id }),
        oncontextmenu: (e) => { e.preventDefault(); this.openEditFolder(f); },
      },
        el('span', { class: 'lib-nav-ico', style: { color: f.color }, html: iconSvg(f.icon || 'folder', 16) }),
        el('span', { class: 'lib-nav-lbl', 'data-notr': '' }, f.name),
        el('button', {
          class: 'lib-folder-edit',
          'data-tip': 'Настроить папку',
          html: iconSvg('edit', 13),
          onclick: (e) => { e.stopPropagation(); this.openEditFolder(f); },
        }),
        el('span', { class: 'lib-nav-cnt', 'data-notr': '' }, String(cnt)));

      this._bindDropTarget(row, async (ids) => {
        await window.api.batchRoomMeta(ids, { folderId: f.id });
        toast(`Перемещено в папку «${f.name}»`, 'info', 1800);
        await this.refresh();
      });

      folderSec.append(row);
    }

    sb.append(statusSec, folderSec);

    // 3. Теги
    const tagSec = el('div', { class: 'lib-sb-sec lib-sb-tags' },
      el('div', { class: 'lib-sb-head' },
        el('span', {}, 'Теги'),
        tagCounts.length > 1
          ? el('button', {
              class: 'lib-tag-mode' + (this.view.tagMode === 'or' ? ' or' : ''),
              'data-tip': 'Режим совпадения выбранных тегов: И (все) / ИЛИ (любой)',
              onclick: () => this._setView({ tagMode: this.view.tagMode === 'and' ? 'or' : 'and' }),
            }, this.view.tagMode === 'and' ? 'И' : 'ИЛИ')
          : null));

    if (!tagCounts.length) {
      tagSec.append(el('div', { class: 'lib-sb-empty' }, 'Тегов пока нет. Добавь их через свойства пазла.'));
    } else {
      if (tagCounts.length > 10) {
        const tgSearchIn = el('input', {
          class: 'lib-tag-filter',
          value: this.tagSearch,
          placeholder: 'Фильтр тегов…',
        });
        tgSearchIn.addEventListener('input', () => {
          this.tagSearch = tgSearchIn.value.trim().toLowerCase();
          renderCloud();
        });
        tagSec.append(tgSearchIn);
      }

      const cloud = el('div', { class: 'lib-tag-cloud' });
      const renderCloud = () => {
        cloud.innerHTML = '';
        const inc = new Set(this.view.includeTags || []);
        const exc = new Set(this.view.excludeTags || []);
        const list = this.tagSearch
          ? tagCounts.filter((x) => x.tag.includes(this.tagSearch))
          : tagCounts;

        for (const { tag, count } of list) {
          const isInc = inc.has(tag);
          const isExc = exc.has(tag);
          const cls = 'lib-tag-pill' + (isInc ? ' inc' : isExc ? ' exc' : '');
          const pill = el('button', {
            type: 'button',
            class: cls,
            'data-tip': 'ЛКМ — включить / исключить · ПКМ — исключить',
            onclick: () => this.cycleTagFilter(tag),
            oncontextmenu: (e) => { e.preventDefault(); this.toggleExcludeTag(tag); },
          },
            el('span', { 'data-notr': '' }, (isInc ? '+' : isExc ? '−' : '') + tag),
            el('span', { class: 'lib-tag-cnt', 'data-notr': '' }, String(count)));
          cloud.append(pill);
        }
      };
      renderCloud();
      tagSec.append(cloud);
    }

    sb.append(tagSec);
  }

  cycleTagFilter(tag) {
    const inc = new Set(this.view.includeTags || []);
    const exc = new Set(this.view.excludeTags || []);
    if (inc.has(tag)) {
      inc.delete(tag);
      exc.add(tag);
    } else if (exc.has(tag)) {
      exc.delete(tag);
    } else {
      inc.add(tag);
    }
    this._setView({ includeTags: [...inc], excludeTags: [...exc] });
  }

  toggleExcludeTag(tag) {
    const inc = new Set(this.view.includeTags || []);
    const exc = new Set(this.view.excludeTags || []);
    inc.delete(tag);
    if (exc.has(tag)) exc.delete(tag);
    else exc.add(tag);
    this._setView({ includeTags: [...inc], excludeTags: [...exc] });
  }

  addIncludeTag(tag) {
    const inc = new Set(this.view.includeTags || []);
    const exc = new Set(this.view.excludeTags || []);
    exc.delete(tag);
    if (inc.has(tag)) inc.delete(tag);
    else inc.add(tag);
    this._setView({ includeTags: [...inc], excludeTags: [...exc] });
  }

  renderActiveBar(folders, counts, shownCount) {
    const bar = this.activeBarEl;
    bar.innerHTML = '';
    const chips = [];

    const addChip = (label, onRemove, { cls = '', notr = false } = {}) => {
      chips.push(el('span', { class: 'lib-chip ' + cls },
        el('span', notr ? { 'data-notr': '' } : {}, label),
        el('button', { type: 'button', class: 'lib-chip-x', onclick: onRemove }, '×')));
    };

    if (this.view.status && this.view.status !== 'all') {
      const s = SIDEBAR_STATUSES.find((x) => x.id === this.view.status);
      addChip(s?.name || this.view.status, () => this._setView({ status: 'all' }));
    }
    if (this.view.folderId === 'none') {
      addChip('Без папки', () => this._setView({ folderId: 'all' }));
    } else if (this.view.folderId && this.view.folderId !== 'all') {
      const f = folders.find((x) => x.id === this.view.folderId);
      if (f) addChip(`📁 ${f.name}`, () => this._setView({ folderId: 'all' }), { notr: true });
    }
    for (const tg of this.view.includeTags || []) {
      addChip(`+${tg}`, () => this._setView({ includeTags: this.view.includeTags.filter((x) => x !== tg) }), { cls: 'inc', notr: true });
    }
    for (const tg of this.view.excludeTags || []) {
      addChip(`−${tg}`, () => this._setView({ excludeTags: this.view.excludeTags.filter((x) => x !== tg) }), { cls: 'exc', notr: true });
    }
    if (this.view.sizeBucket && this.view.sizeBucket !== 'all') {
      addChip(SIZE_BUCKET_MAP[this.view.sizeBucket]?.name || this.view.sizeBucket, () => this._setView({ sizeBucket: 'all' }));
    }
    if (this.view.onlyRating && this.view.onlyRating !== 'all') {
      addChip(CONTENT_RATING_MAP[this.view.onlyRating]?.short || this.view.onlyRating, () => this._setView({ onlyRating: 'all' }), { notr: true });
    }
    if (this.view.onlyRotation) addChip('С поворотом', () => this._setView({ onlyRotation: false }));
    if (this.view.onlyFlip) addChip('С рубашкой', () => this._setView({ onlyFlip: false }));
    if (this.view.onlyBox) addChip('Из коробки', () => this._setView({ onlyBox: false }));
    if (this.view.search) {
      addChip(`«${this.view.search}»`, () => {
        this.searchIn.value = '';
        this._setView({ search: '' }, { persist: false });
      }, { notr: true });
    }

    if (!chips.length) {
      bar.classList.add('hidden');
      return;
    }

    bar.classList.remove('hidden');
    bar.append(
      el('div', { class: 'lib-active-chips' }, ...chips),
      el('div', { class: 'lib-active-right' },
        el('span', { class: 'sp-muted' }, `Показано: ${shownCount} / ${counts.status.all}`),
        el('button', {
          type: 'button',
          class: 'btn small ghost',
          onclick: () => this.resetAllFilters(),
        }, 'Сбросить всё')),
    );
  }

  resetAllFilters() {
    if (this.searchIn) this.searchIn.value = '';
    this._setView({
      status: 'all',
      folderId: 'all',
      search: '',
      includeTags: [],
      excludeTags: [],
      sizeBucket: 'all',
      onlyRating: 'all',
      onlyRotation: false,
      onlyFlip: false,
      onlyBox: false,
    });
  }

  renderBatchBar(filtered, folders) {
    const bar = this.batchBarEl;
    if (!this.selectMode) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    bar.innerHTML = '';

    const visibleIds = filtered.map((r) => r.id);
    const selectedVisible = visibleIds.filter((id) => this.selectedIds.has(id));
    const count = this.selectedIds.size;

    bar.append(
      el('span', { class: 'lib-batch-cnt' }, `Выбрано: ${count}`),
      el('button', {
        class: 'btn small',
        onclick: () => {
          for (const id of visibleIds) this.selectedIds.add(id);
          this.renderLibrary();
        },
      }, 'Выбрать все'),
      selectedVisible.length
        ? el('button', {
            class: 'btn small',
            onclick: () => { this.selectedIds.clear(); this.renderLibrary(); },
          }, 'Снять выбор')
        : null,
      el('div', { class: 'tb-spacer' }),
      el('button', {
        class: 'btn small primary',
        disabled: count === 0,
        onclick: () => openBatchEditDialog([...this.selectedIds], {
          folders,
          suggestedTags: this._allVisibleTagNames(),
          onDone: () => this.refresh(),
        }),
      }, 'Изменить…'),
      el('button', {
        class: 'btn small danger',
        disabled: count === 0,
        onclick: async () => {
          const ok = await confirmBox(`Удалить выбранные комнаты (${count} шт.) навсегда?`, 'Удалить');
          if (!ok) return;
          for (const id of [...this.selectedIds]) await window.api.deleteRoom(id);
          this.selectedIds.clear();
          this.selectMode = false;
          await this.refresh();
        },
      }, 'Удалить'),
      el('button', {
        class: 'btn small ghost',
        onclick: () => { this.selectMode = false; this.selectedIds.clear(); this.renderLibrary(); },
      }, 'Готово'),
    );
  }

  renderContent(groups, folders, counts, shownCount) {
    const c = this.contentEl;
    c.innerHTML = '';
    const folderMap = new Map(folders.map((f) => [f.id, f]));

    // Совсем пустая библиотека
    if (!this.rooms || this.rooms.length === 0) {
      c.append(el('div', { class: 'lib-empty-hero', onclick: () => this.openCreate() },
        el('div', { class: 'new-plus', html: iconSvg('plus', 42) }),
        el('div', { class: 'lib-empty-title' }, 'Создай свой первый пазл'),
        el('div', { class: 'sp-muted' }, 'Нажми сюда, перетащи картинку в окно или вставь из буфера (Ctrl+V)')));
      return;
    }

    // Ничего не найдено по фильтрам
    if (shownCount === 0) {
      const onlyHidden = counts.status.all === 0 && counts.hiddenSensitive > 0;
      c.append(el('div', { class: 'lib-empty-state' },
        el('div', { class: 'lib-empty-ico', html: iconSvg(onlyHidden ? 'shield' : 'search', 34) }),
        el('div', { class: 'lib-empty-title' }, onlyHidden ? 'Скрыто настройками контента' : 'Ничего не найдено'),
        el('div', { class: 'sp-muted' }, onlyHidden
          ? 'Включи отображение в меню «Контент» или выключи безопасный режим (Alt+H)'
          : 'Попробуй изменить фильтры, теги или поисковый запрос'),
        !onlyHidden
          ? el('button', { class: 'btn primary', onclick: () => this.resetAllFilters() }, 'Сбросить фильтры')
          : null));
      return;
    }

    const layoutCls = this.view.layout === 'list'
      ? 'room-list'
      : this.view.layout === 'compact'
        ? 'room-grid compact'
        : 'room-grid';

    for (const grp of groups) {
      if (grp.title) {
        c.append(el('div', { class: 'lib-group-head' },
          grp.icon ? el('span', { class: 'lib-group-ico', style: grp.color ? { color: grp.color } : {}, html: iconSvg(grp.icon, 16) }) : null,
          el('span', grp.rawTitle ? { class: 'lib-group-title', 'data-notr': '' } : { class: 'lib-group-title' }, grp.title),
          el('span', { class: 'lib-group-cnt', 'data-notr': '' }, String(grp.items.length))));
      }
      const box = el('div', { class: layoutCls });
      for (const r of grp.items) {
        box.append(this.view.layout === 'list' ? this.renderRoomRow(r, folderMap) : this.renderRoomCard(r, folderMap));
      }
      c.append(box);
    }
  }

  _bindCardDrag(card, r) {
    card.draggable = true;
    card.addEventListener('dragstart', (e) => {
      const ids = this.selectMode && this.selectedIds.has(r.id) ? [...this.selectedIds] : [r.id];
      e.dataTransfer.setData('application/x-pr-room', ids.join(','));
      e.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  }

  _statusBadge(r) {
    const st = r._status || effectiveRoomStatus(r);
    const info = ROOM_STATUS_MAP[st];
    if (!info) return null;
    if (st === 'completed') return el('span', { class: 'room-badge st-completed' }, '✓ Закончен');
    if (st === 'planned') return el('span', { class: 'room-badge st-planned' }, 'В планах');
    if (st === 'onhold') return el('span', { class: 'room-badge st-onhold' }, 'Отложен');
    if (st === 'dropped') return el('span', { class: 'room-badge st-dropped' }, 'Брошен');
    if (r.inBox === r.pieces) return el('span', { class: 'room-badge new' }, 'В коробке');
    return null;
  }

  _ratingBadge(r) {
    const rating = r.meta?.rating || 'sfw';
    if (rating === 'sfw') return null;
    const info = CONTENT_RATING_MAP[rating];
    return el('span', { class: `room-rating-badge rating-${rating}`, 'data-notr': '' }, info?.short || rating.toUpperCase());
  }

  _toggleCardSelection(r) {
    if (this.selectedIds.has(r.id)) this.selectedIds.delete(r.id);
    else this.selectedIds.add(r.id);
    this.renderLibrary();
  }

  renderRoomCard(r, folderMap) {
    const meta = r.meta || {};
    const st = r._status || effectiveRoomStatus(r);
    const isBlurred = r._vis === 'blur' && !this.revealedIds.has(r.id);
    const isTempRevealed = r._vis === 'blur' && this.revealedIds.has(r.id);
    const isSelected = this.selectMode && this.selectedIds.has(r.id);
    const folder = r._folderId ? folderMap.get(r._folderId) : null;
    const compact = this.view.layout === 'compact';

    const thumbBg = el('div', {
      class: 'room-thumb-img' + (isBlurred ? ' blurred' : ''),
      style: { backgroundImage: r.thumb ? `url(${r.thumb})` : 'none' },
    });

    const blurOverlay = isBlurred
      ? el('div', {
          class: 'room-blur-overlay',
          onclick: (e) => { e.stopPropagation(); this.revealedIds.add(r.id); this.renderLibrary(); },
        },
          el('span', { class: `rating-pill rating-${meta.rating}`, 'data-notr': '' }, meta.rating === 'nsfl' ? 'NSFL' : 'NSFW'),
          el('span', { class: 'room-blur-btn' }, el('span', { html: iconSvg('eye', 15) }), el('span', {}, 'Показать')))
      : null;

    const reblurBtn = isTempRevealed
      ? el('button', {
          class: 'room-qbtn',
          'data-tip': 'Снова размыть',
          html: iconSvg('eyeOff', 14),
          onclick: (e) => { e.stopPropagation(); this.revealedIds.delete(r.id); this.renderLibrary(); },
        })
      : null;

    const menuBtn = el('button', {
      class: 'room-qbtn',
      'data-tip': 'Действия',
      onclick: (e) => { e.stopPropagation(); this.roomMenu(r, e); },
    }, '⋯');

    const leftBadges = el('div', { class: 'room-badges-left' },
      this.selectMode
        ? el('span', { class: 'room-sel-chk' + (isSelected ? ' on' : ''), html: isSelected ? iconSvg('check', 13) : '' })
        : null,
      meta.pinned ? el('span', { class: 'room-pin-badge', 'data-tip': 'Закреплено', html: iconSvg('pin', 12) }) : null,
      this._statusBadge(r),
      !isBlurred ? this._ratingBadge(r) : null);

    const thumb = el('div', { class: 'room-thumb' },
      thumbBg,
      blurOverlay,
      leftBadges,
      el('div', { class: 'room-qactions' }, reblurBtn, menuBtn));

    // Теги
    const tags = meta.tags || [];
    const maxTags = compact ? 2 : 4;
    const tagRow = tags.length
      ? el('div', { class: 'room-tags' },
          ...tags.slice(0, maxTags).map((tg) => el('button', {
            type: 'button',
            class: 'room-tag' + ((this.view.includeTags || []).includes(tg) ? ' on' : ''),
            'data-notr': '',
            onclick: (e) => { e.stopPropagation(); this.addIncludeTag(tg); },
          }, tg)),
          tags.length > maxTags ? el('span', { class: 'room-tag more', 'data-notr': '' }, `+${tags.length - maxTags}`) : null)
      : null;

    const folderChip = folder
      ? el('button', {
          type: 'button',
          class: 'room-folder-chip',
          style: { '--fc': folder.color },
          onclick: (e) => { e.stopPropagation(); this._setView({ folderId: folder.id }); },
        }, el('span', { html: iconSvg(folder.icon || 'folder', 12) }), el('span', { 'data-notr': '' }, folder.name))
      : null;

    const card = el('div', {
      class: 'room-card' + (st === 'completed' ? ' done' : '') + (isSelected ? ' selected' : '') + (meta.pinned ? ' pinned' : ''),
      onclick: (e) => {
        if (this.selectMode || e.ctrlKey || e.metaKey) {
          if (!this.selectMode) this.selectMode = true;
          this._toggleCardSelection(r);
        } else {
          this.onOpen(r.id);
        }
      },
      oncontextmenu: (e) => { e.preventDefault(); this.roomMenu(r, e); },
    },
      thumb,
      el('div', { class: 'room-info' },
        el('div', { class: 'room-name-row' },
          el('div', { class: 'room-name', 'data-notr': '', title: meta.note || r.name }, r.name),
          folderChip),
        el('div', { class: 'room-meta' },
          `${r.pieces} шт. · ${CUT_STYLES[r.chaos]?.name || ''}${r.style === 'square' ? ' · квадраты' : ''}${r.rotation ? ' · поворот' : ''}${r.flip ? ' · рубашка' : ''}`),
        tagRow,
        !compact && meta.note ? el('div', { class: 'room-note', 'data-notr': '' }, meta.note) : null,
        el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (r.progress * 100).toFixed(1) + '%' } })),
        el('div', { class: 'room-meta' }, `${(r.progress * 100).toFixed(0)}% · ⏱ ${fmtTime(r.activeMs)} · ${fmtDate(r.lastPlayedAt)}`)));

    this._bindCardDrag(card, r);
    return card;
  }

  renderRoomRow(r, folderMap) {
    const meta = r.meta || {};
    const st = r._status || effectiveRoomStatus(r);
    const stInfo = ROOM_STATUS_MAP[st];
    const isBlurred = r._vis === 'blur' && !this.revealedIds.has(r.id);
    const isTempRevealed = r._vis === 'blur' && this.revealedIds.has(r.id);
    const isSelected = this.selectMode && this.selectedIds.has(r.id);
    const folder = r._folderId ? folderMap.get(r._folderId) : null;

    const thumb = el('div', {
      class: 'row-thumb',
      onclick: (e) => {
        if (isBlurred) {
          e.stopPropagation();
          this.revealedIds.add(r.id);
          this.renderLibrary();
        }
      },
    },
      el('div', {
        class: 'room-thumb-img' + (isBlurred ? ' blurred' : ''),
        style: { backgroundImage: r.thumb ? `url(${r.thumb})` : 'none' },
      }),
      isBlurred ? el('span', { class: 'row-blur-ico', html: iconSvg('eye', 14), 'data-tip': 'Показать превью' }) : null);

    const tags = (meta.tags || []).slice(0, 5).map((tg) => el('button', {
      type: 'button',
      class: 'room-tag' + ((this.view.includeTags || []).includes(tg) ? ' on' : ''),
      'data-notr': '',
      onclick: (e) => { e.stopPropagation(); this.addIncludeTag(tg); },
    }, tg));

    const row = el('div', {
      class: 'room-row' + (st === 'completed' ? ' done' : '') + (isSelected ? ' selected' : ''),
      onclick: (e) => {
        if (this.selectMode || e.ctrlKey || e.metaKey) {
          if (!this.selectMode) this.selectMode = true;
          this._toggleCardSelection(r);
        } else {
          this.onOpen(r.id);
        }
      },
      oncontextmenu: (e) => { e.preventDefault(); this.roomMenu(r, e); },
    },
      this.selectMode
        ? el('span', { class: 'room-sel-chk inline' + (isSelected ? ' on' : ''), html: isSelected ? iconSvg('check', 13) : '' })
        : null,
      thumb,
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title-line' },
          meta.pinned ? el('span', { class: 'row-pin', html: iconSvg('pin', 13), 'data-tip': 'Закреплено' }) : null,
          el('span', { class: 'row-name', 'data-notr': '' }, r.name),
          this._ratingBadge(r),
          folder
            ? el('button', {
                type: 'button',
                class: 'room-folder-chip',
                style: { '--fc': folder.color },
                onclick: (e) => { e.stopPropagation(); this._setView({ folderId: folder.id }); },
              }, el('span', { html: iconSvg(folder.icon || 'folder', 12) }), el('span', { 'data-notr': '' }, folder.name))
            : null),
        el('div', { class: 'row-sub' },
          el('span', { class: 'room-meta' }, `${r.pieces} шт. · ${CUT_STYLES[r.chaos]?.name || ''}${r.rotation ? ' · поворот' : ''}${r.flip ? ' · рубашка' : ''}`),
          meta.note ? el('span', { class: 'row-note', 'data-notr': '' }, `· ${meta.note}`) : null),
        tags.length ? el('div', { class: 'room-tags' }, ...tags) : null),
      el('div', { class: 'row-status', style: { '--sc': stInfo?.color || 'var(--muted)' } },
        stInfo ? el('span', { html: iconSvg(stInfo.icon, 14) }) : null,
        el('span', {}, stInfo?.short || st)),
      el('div', { class: 'row-prog' },
        el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (r.progress * 100).toFixed(1) + '%' } })),
        el('div', { class: 'room-meta' }, `${(r.progress * 100).toFixed(0)}% · ${fmtTime(r.activeMs)}`)),
      el('div', { class: 'row-actions' },
        isTempRevealed
          ? el('button', {
              class: 'room-qbtn static',
              'data-tip': 'Снова размыть',
              html: iconSvg('eyeOff', 14),
              onclick: (e) => { e.stopPropagation(); this.revealedIds.delete(r.id); this.renderLibrary(); },
            })
          : null,
        el('button', {
          class: 'room-qbtn static',
          'data-tip': 'Свойства и теги',
          html: iconSvg('tag', 14),
          onclick: (e) => { e.stopPropagation(); this.openRoomMeta(r); },
        }),
        el('button', {
          class: 'room-qbtn static',
          'data-tip': 'Действия',
          onclick: (e) => { e.stopPropagation(); this.roomMenu(r, e); },
        }, '⋯')));

    this._bindCardDrag(row, r);
    return row;
  }

  openRoomMeta(r) {
    openRoomMetaDialog(r, {
      folders: this._folders(),
      suggestedTags: this._allVisibleTagNames(),
      onCreateFolder: async (nf) => {
        const next = [...this._folders(), nf];
        return await this._saveFolders(next);
      },
      onSaved: () => this.refresh(),
    });
  }

  openCreateFolder() {
    openFolderDialog(null, {
      onSave: async (nf) => {
        await this._saveFolders([...this._folders(), nf]);
        this.renderLibrary();
      },
    });
  }

  openEditFolder(folder) {
    openFolderDialog(folder, {
      onSave: async (upd) => {
        const next = this._folders().map((f) => (f.id === upd.id ? upd : f));
        await this._saveFolders(next);
        this.renderLibrary();
      },
      onDelete: async (fid) => {
        const next = this._folders().filter((f) => f.id !== fid);
        await window.api.clearRoomFolder(fid);
        await this._saveFolders(next);
        if (this.view.folderId === fid) this.view.folderId = 'all';
        await this.refresh();
      },
    });
  }

  roomMenu(r, e) {
    const meta = r.meta || {};
    const folders = this._folders();

    const statusSub = ROOM_STATUSES.map((s) => ({
      icon: (meta.status || 'auto') === s.id ? 'check' : s.icon,
      label: s.name,
      action: async () => {
        await window.api.updateRoomMeta(r.id, { status: s.id });
        this.refresh();
      },
    }));

    const folderSub = [
      {
        icon: !meta.folderId ? 'check' : 'folder',
        label: 'Без папки',
        action: async () => {
          await window.api.updateRoomMeta(r.id, { folderId: null });
          this.refresh();
        },
      },
      ...folders.map((f) => ({
        icon: meta.folderId === f.id ? 'check' : (f.icon || 'folder'),
        label: f.name,
        notr: true,
        action: async () => {
          await window.api.updateRoomMeta(r.id, { folderId: f.id });
          this.refresh();
        },
      })),
      '-',
      {
        icon: 'folderPlus',
        label: 'Новая папка…',
        action: () => openFolderDialog(null, {
          onSave: async (nf) => {
            await this._saveFolders([...this._folders(), nf]);
            await window.api.updateRoomMeta(r.id, { folderId: nf.id });
            this.refresh();
          },
        }),
      },
    ];

    const ratingSub = CONTENT_RATINGS.map((rt) => ({
      icon: (meta.rating || 'sfw') === rt.id ? 'check' : 'shield',
      label: rt.name,
      action: async () => {
        await window.api.updateRoomMeta(r.id, { rating: rt.id });
        this.refresh();
      },
    }));

    contextMenu(e.clientX, e.clientY, [
      { icon: 'send', label: 'Играть', action: () => this.onOpen(r.id) },
      { icon: 'tag', label: 'Свойства, теги и заметка…', action: () => this.openRoomMeta(r) },
      '-',
      {
        icon: 'pin',
        label: meta.pinned ? 'Открепить' : 'Закрепить сверху',
        action: async () => { await window.api.updateRoomMeta(r.id, { pinned: !meta.pinned }); this.refresh(); },
      },
      { icon: 'bookmark', label: 'Статус', sub: statusSub },
      { icon: 'folder', label: 'Папка', sub: folderSub },
      { icon: 'shield', label: 'Рейтинг контента', sub: ratingSub },
      '-',
      { icon: 'edit', label: 'Переименовать', action: async () => { const n = await promptBox('Название', r.name); if (n?.trim()) { await window.api.renameRoom(r.id, n.trim()); this.refresh(); } } },
      { icon: 'reset', label: 'Начать заново (всё обратно в коробку)', action: async () => { if (await confirmBox(`Сбросить прогресс «${r.name}»? Все кусочки вернутся в коробку, мини-столы удалятся.`, 'Сбросить')) { await window.api.resetRoom(r.id); this.refresh(); } } },
      '-',
      { icon: 'trash', label: 'Удалить', action: async () => { if (await confirmBox(`Удалить комнату «${r.name}» навсегда?`, 'Удалить')) { await window.api.deleteRoom(r.id); this.refresh(); } } },
    ]);
  }

  openJoin() {
    const S = getSettings();
    const prof = getProfile();
    const addr = el('input', { class: 'input', placeholder: '26.12.34.56:47800 или https://…', value: S.lastJoinAddress });
    const nick = el('input', { class: 'input', value: prof?.name || S.nickname, maxlength: 24 });
    let color = prof?.color || S.color;
    const sw = el('div', { class: 'swatches' }, ...PALETTE.slice(0, 10).map((c) => el('button', {
      class: 'swatch' + (c === color ? ' on' : ''), style: { background: c },
      onclick: (e) => { color = c; for (const b of sw.children) b.classList.remove('on'); e.currentTarget.classList.add('on'); },
    })));
    const status = el('div', { class: 'join-status' });
    const go = async () => {
      const raw = addr.value.trim();
      if (!raw) { status.textContent = t('Введи адрес'); return false; }
      const url = parseJoinUrl(raw, S.lastPort || 47800);
      if (!url) { status.textContent = t('Некорректный адрес'); return false; }
      const nextName = nick.value.trim() || prof?.name || S.nickname;
      setSettings({ lastJoinAddress: raw, nickname: nextName, color });
      if (prof && (prof.name !== nextName || prof.color !== color)) {
        await updateProfile({ name: nextName, color });
      }
      status.textContent = t('Подключаюсь…');
      m.close();
      this.onJoin(url, raw);
      return false;
    };
    const m = modal({
      title: 'Подключиться к другу', width: 480,
      body: el('div', { class: 'settings' },
        el('p', {}, 'Друг открывает свою комнату и жмёт «Пригласить» → «Открыть для сети». Вставь адрес или ссылку, которую он тебе пришлёт.'),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Адрес (IP:порт или ссылка)'), addr),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Твой ник'), nick),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Цвет'), sw),
        status),
      buttons: [{ label: 'Отмена' }, { label: 'Подключиться', kind: 'primary', onClick: go }],
    });
    addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    setTimeout(() => addr.focus(), 30);
  }

  openCreate(initialFile) {
    const defaultFolderId = this.view.folderId !== 'all' && this.view.folderId !== 'none' ? this.view.folderId : null;
    openCreateDialog((id) => this.onOpen(id), initialFile, {
      folders: this._folders(),
      suggestedTags: this._allVisibleTagNames(),
      defaultFolderId,
      onPlanned: () => this.refresh(),
    });
  }
}
