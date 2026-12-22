// Лобби и продвинутая библиотека пазлов: статусы, папки, теги, NSFW/NSFL, сортировка, фильтрация, группировка

import { LANGS, t } from './i18n.js';
import { el, modal, toast, confirmBox, promptBox, contextMenu, fmtTime, fmtDate, PALETTE } from './ui.js';
import { getSettings, setSettings } from './settings.js';
import { openSettings } from './settings-ui.js';
import { CUT_STYLES, cutStyleName } from '../../shared/geometry.js';
import { parseJoinUrl } from '../../shared/room-logic.js';
import { openCreateDialog } from './create.js';
import { iconSvg } from './icons.js';
import { platform } from './platform.js';
import { getProfile, onProfile, syncFromRooms, updateProfile } from './profile.js';
import { openProfileModal, renderAvatar } from './profile-ui.js';
import { activeHoliday } from '../../shared/holidays.js';
import {
  ROOM_STATUSES, ROOM_STATUS_MAP, CONTENT_RATINGS, CONTENT_RATING_MAP,
  SORT_FIELDS, GROUP_MODES, SIZE_BUCKET_MAP,
  defaultLibraryView, effectiveRoomStatus, filterAndSortRooms, groupRooms,
  collectLibraryCounts, collectTagCounts, countActiveFilters, sanitizeFolders,
  folderDisplayPath, reorderTreeNode, moveTreeNodeStep,
} from '../../shared/library-logic.js';
import {
  openRoomMetaDialog, openFolderDialog, openBatchEditDialog,
  openContentPolicyPopover, openFiltersPopover, closeLibraryPopover,
} from './library-ui.js';
import { GalleryView } from './gallery-ui.js';

const SIDEBAR_STATUSES = [
  { id: 'all',       name: 'All puzzles',   icon: 'layout',      color: 'var(--accent)' },
  { id: 'playing',   name: 'In progress',  icon: 'clock',       color: '#4da6ff' },
  { id: 'planned',   name: 'Planned',    icon: 'bookmark',    color: '#b47cff' },
  { id: 'onhold',    name: 'On hold',  icon: 'pauseCircle', color: '#e9a84c' },
  { id: 'completed', name: 'Completed', icon: 'checkCircle', color: '#52c480' },
  { id: 'dropped',   name: 'Dropped',   icon: 'xCircle',     color: '#e05555' },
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
    this.collapsedFolders = new Set();
    this.tagSearch = '';
    this.mode = 'puzzles'; // 'puzzles' | 'gallery'
    this.galleryView = null;
    this.view = this._loadView();
  }

  _loadView() {
    const saved = getSettings().libraryView;
    const v = {
      ...defaultLibraryView(),
      status: 'playing', // start on "In progress"; "All puzzles" includes completed
      hideCompleted: false,
      ...(saved && typeof saved === 'object' ? saved : {}),
    };
    if (window.innerWidth <= 820) v.sidebarOpen = false;
    if (!SIDEBAR_STATUSES.some((s) => s.id === v.status)) v.status = 'playing';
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

    this.profile = el('button', { class: 'profile', title: 'Profile', onclick: () => openProf('overview') });
    this.renderProfile();

    this.modeBtns = new Map();
    const setMode = (m) => {
      this.mode = m;
      for (const [k, btn] of this.modeBtns) btn.classList.toggle('on', k === m);
      this.layoutEl.classList.toggle('hidden', m !== 'puzzles');
      if (this.galleryView) {
        this.galleryView.root.classList.toggle('hidden', m !== 'gallery');
        if (m === 'gallery') this.galleryView.refresh();
      }
    };
    this.galQueueBadge = el('span', { class: 'gal-tab-badge hidden', 'data-notr': '' });
    const modeSeg = platform.caps.gallery
      ? el('div', { class: 'seg lobby-mode-seg' }, ...[['puzzles', 'Puzzles'], ['gallery', 'Gallery']].map(([m, lbl]) => {
          const b = el('button', {
            type: 'button',
            class: 'seg-btn' + (this.mode === m ? ' on' : ''),
            onclick: () => setMode(m),
          }, el('span', {}, lbl), m === 'gallery' ? this.galQueueBadge : null);
          this.modeBtns.set(m, b);
          return b;
        }))
      : null;

    const updateGalBadge = (jobs = []) => {
      const n = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
      this.galQueueBadge.textContent = n > 0 ? String(n) : '';
      this.galQueueBadge.classList.toggle('hidden', n === 0);
    };
    this.offBooruLobby?.();
    this.offBooruLobby = platform.caps.gallery
      ? platform.onBooruProgress((msg) => { if (Array.isArray(msg?.jobs)) updateGalBadge(msg.jobs); })
      : null;
    if (platform.caps.gallery) {
      platform.galleryBooruQueueState().then((st) => updateGalBadge(st?.jobs || [])).catch(() => {});
    }

    const head = el('div', { class: 'lobby-head' },
      el('div', { class: 'logo' }, el('span', { class: 'logo-mark', html: iconSvg('shape', 22) }), 'Puzzle Room'),
      modeSeg,
      el('div', { class: 'tb-spacer' }),
      el('button', { class: 'btn ghost', onclick: () => openProf('achievements'), html: iconSvg('trophy', 17) + '<span>Achievements</span>' }),
      el('button', { class: 'btn ghost', onclick: () => openProf('friends'), html: iconSvg('users', 17) + '<span>Friends</span>' }),
      el('button', { class: 'btn ghost', onclick: () => this.openJoin(), html: iconSvg('wifi', 17) + '<span>Join a friend</span>' }),
      el('button', { class: 'btn ghost', onclick: () => this.openSettings(), html: iconSvg('sliders', 17) + '<span>Settings</span>' }),
      this.profile,
    );

    // Боковая панель + основная область библиотеки
    this.sidebarEl = el('aside', { class: 'lib-sidebar' });
    this.toolbarEl = el('div', { class: 'lib-toolbar' });
    this.holidayEl = el('div', { class: 'holiday-host hidden' });
    this.activeBarEl = el('div', { class: 'lib-active-bar hidden' });
    this.batchBarEl = el('div', { class: 'lib-batch-bar hidden' });
    this.contentEl = el('div', { class: 'lib-content' });

    this.buildToolbar();
    this.renderHolidayBanner(openProf);

    this.layoutEl = el('div', { class: 'lib-layout' },
      this.sidebarEl,
      el('div', { class: 'lib-main' }, this.toolbarEl, this.holidayEl, this.activeBarEl, this.batchBarEl, this.contentEl),
    );

    if (platform.caps.gallery) {
      this.galleryView = new GalleryView({
        sharedPolicy: () => ({ safeMode: this.view.safeMode, nsfwMode: this.view.nsfwMode, nsflMode: this.view.nsflMode }),
        onPolicyChange: (patch) => this._setView(patch),
        onCreateFromGallery: (pool) => this.openCreate(null, { galleryPool: pool }),
      });
      this.galleryView.root.classList.add('hidden');
    }

    const info = await platform.info();
    const footNodes = [`v${info.version}`];
    if (platform.caps.dataDir) {
      footNodes.push(' · ', el('a', { href: '#', onclick: (e) => { e.preventDefault(); platform.openDataDir(); } }, 'data folder'));
    }
    if (!platform.caps.mobile) {
      footNodes.push(' · ', el('span', { class: 'sp-muted' }, 'Alt+H: Safe mode · Ctrl+V: New puzzle from clipboard'));
    }
    root.append(el('div', { class: 'lobby' }, head, this.layoutEl, this.galleryView?.root || null,
      el('div', { class: 'lobby-foot' }, ...footNodes)));

    if (platform.caps.gallery) setMode(this.mode);
    await this.refresh();

    this.offProfile?.();
    this.offProfile = onProfile((_p, reason) => {
      this.renderProfile();
      this.renderHolidayBanner(openProf);
      if (reason === 'switch') {
        this.revealedIds.clear();
        this.selectedIds.clear();
        this.selectMode = false;
        this.refresh();
        if (this.mode === 'gallery') this.galleryView?.refresh();
      } else {
        this.renderLibrary();
      }
    });

    this.onPaste = (e) => {
      if (document.querySelector('.modal-back')) return;
      const files = [...(e.clipboardData?.files || [])].filter((x) => x.type.startsWith('image/') || x.type.startsWith('video/'));
      if (files.length) {
        if (this.mode === 'gallery' && this.galleryView) {
          this.galleryView.importDroppedFiles(files);
        } else {
          this.openCreate(files[0]);
        }
        return;
      }
      if (this.mode === 'gallery' && this.galleryView) {
        const txt = (e.clipboardData?.getData('text/plain') || '').trim();
        if (/^https?:\/\/\S+$/i.test(txt)) {
          e.preventDefault();
          this.galleryView.importFromUrl(txt);
        }
      }
    };
    document.addEventListener('paste', this.onPaste);

    this.onKeyDown = (e) => {
      if (document.querySelector('.modal-back')) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') {
        e.preventDefault();
        const nextSafe = !this.view.safeMode;
        this._setView({ safeMode: nextSafe });
        if (this.mode === 'gallery') this.galleryView?.render();
        toast(nextSafe ? 'Safe mode enabled' : 'Safe mode disabled', 'info', 2000);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') {
        e.preventDefault();
        const inp = this.mode === 'gallery' ? this.galleryView?.searchIn : this.searchIn;
        inp?.focus();
        inp?.select();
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
      const files = [...e.dataTransfer.files].filter((x) => x.type.startsWith('image/') || x.type.startsWith('video/'));
      if (!files.length || document.querySelector('.modal-back')) return;
      if (this.mode === 'gallery' && this.galleryView) {
        this.galleryView.importDroppedFiles(files);
      } else {
        this.openCreate(files[0]);
      }
    };
    root.addEventListener('dragover', this.onDragOver);
    root.addEventListener('drop', this.onDrop);
  }

  renderHolidayBanner(openProf) {
    if (!this.holidayEl) return;
    const hol = activeHoliday();
    const holKey = hol ? `${hol.id}:${new Date().getFullYear()}` : '';
    const dismissed = Array.isArray(getSettings().dismissedHolidays) ? getSettings().dismissedHolidays : [];
    if (!hol || dismissed.includes(holKey)) {
      this.holidayEl.classList.add('hidden');
      this.holidayEl.innerHTML = '';
      return;
    }
    const prof = getProfile();
    const unlocked = !!prof?.achievements?.[hol.achId];
    const particles = el('div', { class: `hol-particles hol-p-${hol.particles || 'sparkles'}` });
    for (let i = 0; i < 16; i++) {
      particles.append(el('span', {
        class: 'hol-dot',
        style: {
          left: ((i * 6.4 + (i % 3) * 1.7) % 98) + '%',
          animationDelay: ((i * 0.45) % 4.5).toFixed(2) + 's',
          animationDuration: (4.2 + (i % 4) * 1.1).toFixed(1) + 's',
          opacity: (0.28 + (i % 4) * 0.14).toFixed(2),
          width: (3 + (i % 3) * 2) + 'px',
          height: (3 + (i % 3) * 2) + 'px',
        },
      }));
    }
    this.holidayEl.classList.remove('hidden');
    this.holidayEl.replaceChildren(
      el('div', {
        class: 'holiday-banner',
        style: { backgroundImage: hol.bannerCss, '--hol-a': hol.accent, '--hol-b': hol.accent2 },
      },
        particles,
        el('div', { class: 'hol-ic', html: iconSvg(hol.icon || 'sparkle', 20) }),
        el('div', { class: 'hol-body' },
          el('div', { class: 'hol-top' },
            el('span', { class: 'hol-name' }, hol.name),
            el('span', { class: 'hol-xp' }, `+${Math.round(hol.xpBonus * 100)}% XP`),
            unlocked ? el('span', { class: 'hol-done' }, 'Event reward unlocked ✓') : null),
          el('div', { class: 'hol-sub' }, unlocked ? hol.subtitle : hol.rewardHint)),
        el('div', { class: 'hol-actions' },
          el('button', { class: 'btn small hol-btn', onclick: () => openProf('achievements') }, unlocked ? 'Cosmetics & trophies' : 'View rewards'),
          el('button', {
            class: 'icon-btn hol-close',
            'data-tip': 'Dismiss banner',
            onclick: () => {
              const cur = Array.isArray(getSettings().dismissedHolidays) ? getSettings().dismissedHolidays : [];
              if (!cur.includes(holKey)) setSettings({ dismissedHolidays: [...cur, holKey] });
              this.renderHolidayBanner(openProf);
            },
            html: iconSvg('close', 15),
          }))),
    );
  }

  hide() {
    closeLibraryPopover();
    this.galleryView?.destroy?.();
    document.removeEventListener('paste', this.onPaste);
    document.removeEventListener('keydown', this.onKeyDown);
    if (this.root) {
      this.root.removeEventListener('dragover', this.onDragOver);
      this.root.removeEventListener('drop', this.onDrop);
    }
    this.offProfile?.();
    this.offProfile = null;
    this.offBooruLobby?.();
    this.offBooruLobby = null;
  }

  buildToolbar() {
    this.sidebarBtn = el('button', {
      class: 'btn icon-only',
      'data-tip': 'Sidebar',
      html: iconSvg('sidebar', 17),
      onclick: () => this._setView({ sidebarOpen: !this.view.sidebarOpen }),
    });

    this.searchIn = el('input', {
      class: 'lib-search-input',
      value: this.view.search || '',
      placeholder: 'Search, tag, -exclude, ~or, tag*…',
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
      'data-tip': 'Filter by size, content rating and modes',
      onclick: () => openFiltersPopover(this.filterBtn, this.view, (next) => this._setView(next)),
    }, el('span', { html: iconSvg('filter', 16) }), el('span', {}, 'Filters'), this.filterBadgeEl);

    // Сортировка
    this.sortSel = el('select', { class: 'lib-select', 'data-tip': 'Sort by' },
      ...SORT_FIELDS.map((s) => el('option', { value: s.id }, s.name)));
    this.sortSel.addEventListener('change', () => this._setView({ sortBy: this.sortSel.value }));

    this.sortDirBtn = el('button', {
      class: 'btn icon-only',
      'data-tip': 'Sort direction',
      onclick: () => this._setView({ sortDir: this.view.sortDir === 'asc' ? 'desc' : 'asc' }),
    });

    // Группировка
    this.groupSel = el('select', { class: 'lib-select', 'data-tip': 'Group by' },
      ...GROUP_MODES.map((g) => el('option', { value: g.id }, g.name)));
    this.groupSel.addEventListener('change', () => this._setView({ groupBy: this.groupSel.value }));

    // Контроль NSFW/NSFL + Безопасный режим
    this.policyLabelEl = el('span', {});
    this.policyBtn = el('button', {
      class: 'btn lib-tool-btn lib-policy-btn',
      'data-tip': 'NSFW / NSFL & Safe mode settings (Alt+H)',
      onclick: () => openContentPolicyPopover(this.policyBtn, this.view, this.lastCounts, (next) => this._setView(next)),
    }, el('span', { html: iconSvg('shield', 16) }), this.policyLabelEl);

    // Переключатель вида
    this.layoutBtns = {};
    const layoutWrap = el('div', { class: 'lib-view-seg' });
    for (const [id, icon, tip] of [
      ['grid', 'layout', 'Grid'],
      ['compact', 'grid', 'Compact grid'],
      ['list', 'list', 'List'],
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
      'data-tip': 'Select multiple puzzles',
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
      html: iconSvg('plus', 17) + '<span>New puzzle</span>',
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
    const name = p?.name || S.nickname || 'Player';
    this.profile.innerHTML = '';
    const nameSpan = el('span', { class: 'profile-name', ...(name === 'Player' ? {} : { 'data-notr': '' }) }, name);
    if (p) {
      this.profile.append(renderAvatar(p, { size: 30, showLevel: true }), nameSpan);
    } else {
      this.profile.append(el('span', { class: 'avatar', style: { background: S.color } }, name[0]?.toUpperCase()), nameSpan);
    }
  }

  openSettings() {
    openSettings(null);
    const off = setInterval(() => {
      if (!document.querySelector('.settings-modal')) {
        clearInterval(off);
        this.renderProfile();
        this.renderLibrary();
        if (this.mode === 'gallery') this.galleryView?.render();
      }
    }, 300);
  }

  async refresh() {
    this.rooms = await platform.listRooms();
    await syncFromRooms(this.rooms);
    this.renderLibrary();
  }

  renderLibrary() {
    const folders = this._folders();
    const counts = collectLibraryCounts(this.rooms || [], this.view, folders);
    this.lastCounts = counts;
    const tagCounts = collectTagCounts(this.rooms || [], this.view);

    // Если выбранная папка удалена - сбрасываем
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
      this.policyLabelEl.textContent = 'Safe mode';
    } else if (counts.hiddenSensitive > 0) {
      this.policyLabelEl.textContent = `Content (−${counts.hiddenSensitive})`;
    } else if (this.view.nsfwMode === 'show' && this.view.nsflMode === 'show') {
      this.policyLabelEl.textContent = 'All visible';
    } else {
      this.policyLabelEl.textContent = 'Content';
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
      el('div', { class: 'lib-sb-head' }, el('span', {}, 'Statuses')));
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
          await platform.batchRoomMeta(ids, { status: s.id });
          toast(`Status: ${s.name}`, 'info', 1800);
          await this.refresh();
        });
      }
      statusSec.append(btn);
    }

    // 2. Папки (иерархические, сворачиваемые, перетаскиваемые вверх/вниз и внутрь)
    const clearDropCls = (node) => node.classList.remove('drop-over', 'drop-before', 'drop-after', 'drop-inside');
    const folderSec = el('div', { class: 'lib-sb-sec' },
      el('div', { class: 'lib-sb-head' },
        el('span', {}, 'Folders'),
        el('button', {
          class: 'lib-sb-add',
          'data-tip': 'Create folder',
          html: iconSvg('plus', 15),
          onclick: () => this.openCreateFolder(null),
        })));

    const bindRootFolderDrop = (node) => {
      node.addEventListener('dragover', (e) => {
        if (e.dataTransfer?.types?.includes('application/x-pr-folder')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          node.classList.add('drop-over');
        }
      });
      node.addEventListener('dragleave', () => clearDropCls(node));
      node.addEventListener('drop', async (e) => {
        const dragFid = e.dataTransfer?.getData('application/x-pr-folder');
        if (!dragFid) return;
        clearDropCls(node);
        e.preventDefault();
        e.stopPropagation();
        await this._dropFolder(dragFid, null, 'root_end');
      });
    };

    const allFolderBtn = el('button', {
      class: 'lib-nav-item' + (this.view.folderId === 'all' ? ' on' : ''),
      onclick: () => this._setView({ folderId: 'all' }),
    },
      el('span', { class: 'lib-nav-ico', html: iconSvg('folder', 16) }),
      el('span', { class: 'lib-nav-lbl' }, 'All folders'),
      el('span', { class: 'lib-nav-cnt', 'data-notr': '' }, String(counts.folder.all || 0)));
    bindRootFolderDrop(allFolderBtn);

    const noneFolderBtn = el('button', {
      class: 'lib-nav-item' + (this.view.folderId === 'none' ? ' on' : ''),
      onclick: () => this._setView({ folderId: 'none' }),
    },
      el('span', { class: 'lib-nav-ico muted', html: iconSvg('folder', 16) }),
      el('span', { class: 'lib-nav-lbl' }, 'No folder'),
      el('span', { class: 'lib-nav-cnt', 'data-notr': '' }, String(counts.folder.none || 0)));
    bindRootFolderDrop(noneFolderBtn);
    this._bindDropTarget(noneFolderBtn, async (ids) => {
      await platform.batchRoomMeta(ids, { folderId: null });
      toast('Removed from folder', 'info', 1800);
      await this.refresh();
    });

    folderSec.append(allFolderBtn, noneFolderBtn);

    const byParent = new Map();
    for (const f of folders) {
      const k = f.parentId || '';
      if (!byParent.has(k)) byParent.set(k, []);
      byParent.get(k).push(f);
    }
    const renderFolderTree = (parentKey, depth) => {
      for (const f of byParent.get(parentKey) || []) {
        const cnt = counts.folder[f.id] || 0;
        const kids = byParent.get(f.id) || [];
        const hasKids = kids.length > 0;
        const collapsed = this.collapsedFolders.has(f.id);
        const toggle = hasKids
          ? el('button', {
              type: 'button',
              class: 'gal-pack-exp' + (collapsed ? ' collapsed' : ''),
              'data-tip': collapsed ? 'Expand' : 'Collapse',
              onclick: (e) => {
                e.stopPropagation();
                if (this.collapsedFolders.has(f.id)) this.collapsedFolders.delete(f.id);
                else this.collapsedFolders.add(f.id);
                this.renderSidebar(folders, counts, tagCounts);
              },
            }, collapsed ? '▸' : '▾')
          : null;

        const row = el('div', {
          class: 'lib-nav-item folder-item' + (this.view.folderId === f.id ? ' on' : '') + (depth > 0 ? ' child-pack' : ''),
          draggable: 'true',
          style: depth > 0 ? { paddingLeft: (10 + Math.min(4, depth) * 16) + 'px' } : null,
          onclick: () => this._setView({ folderId: f.id }),
          oncontextmenu: (e) => { e.preventDefault(); this.folderMenu(f, e); },
        },
          toggle,
          el('span', { class: 'lib-nav-ico', style: { color: f.color }, html: iconSvg(f.icon || 'folder', 16) }),
          el('span', { class: 'lib-nav-lbl', 'data-notr': '' }, f.name),
          el('span', { class: 'gal-pack-acts' },
            el('button', {
              type: 'button',
              class: 'lib-folder-edit',
              'data-tip': 'New subfolder',
              html: iconSvg('plus', 13),
              onclick: (e) => { e.stopPropagation(); this.openCreateFolder(f.id); },
            }),
            el('button', {
              type: 'button',
              class: 'lib-folder-edit',
              'data-tip': 'Edit folder',
              html: iconSvg('edit', 13),
              onclick: (e) => { e.stopPropagation(); this.openEditFolder(f); },
            })),
          el('span', { class: 'lib-nav-cnt', 'data-notr': '' }, String(cnt)));

        row.addEventListener('dragstart', (e) => {
          e.stopPropagation();
          e.dataTransfer.setData('application/x-pr-folder', f.id);
          e.dataTransfer.effectAllowed = 'move';
          row.classList.add('dragging');
        });
        row.addEventListener('dragend', () => row.classList.remove('dragging'));
        row.addEventListener('dragover', (e) => {
          const types = e.dataTransfer?.types;
          if (types?.includes('application/x-pr-folder')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const r = row.getBoundingClientRect();
            const frac = (e.clientY - r.top) / Math.max(1, r.height);
            clearDropCls(row);
            if (frac < 0.28) row.classList.add('drop-before');
            else if (frac > 0.72) row.classList.add('drop-after');
            else row.classList.add('drop-inside');
          } else if (types?.includes('application/x-pr-room')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            clearDropCls(row);
            row.classList.add('drop-over');
          }
        });
        row.addEventListener('dragleave', () => clearDropCls(row));
        row.addEventListener('drop', async (e) => {
          const dragFid = e.dataTransfer?.getData('application/x-pr-folder');
          const rawRooms = e.dataTransfer?.getData('application/x-pr-room');
          const r = row.getBoundingClientRect();
          const frac = (e.clientY - r.top) / Math.max(1, r.height);
          clearDropCls(row);
          if (dragFid) {
            e.preventDefault();
            e.stopPropagation();
            const pos = frac < 0.28 ? 'before' : (frac > 0.72 ? 'after' : 'inside');
            await this._dropFolder(dragFid, f.id, pos);
          } else if (rawRooms) {
            e.preventDefault();
            e.stopPropagation();
            const ids = rawRooms.split(',').filter(Boolean);
            if (ids.length) {
              await platform.batchRoomMeta(ids, { folderId: f.id });
              toast(`Moved to folder "${f.name}"`, 'info', 1800);
              await this.refresh();
            }
          }
        });

        folderSec.append(row);
        if (hasKids && !collapsed) renderFolderTree(f.id, depth + 1);
      }
    };
    renderFolderTree('', 0);

    sb.append(statusSec, folderSec);

    // Display toggle (Show names on puzzle cards)
    const namesChk = el('input', {
      type: 'checkbox',
      checked: !!getSettings().showPuzzleNames,
      onchange: () => { setSettings({ showPuzzleNames: namesChk.checked }); this.renderLibrary(); },
    });
    sb.append(el('div', { class: 'lib-sb-sec' },
      el('div', { class: 'lib-sb-head' }, el('span', {}, 'Display')),
      el('label', { class: 'check gal-used-toggle' }, namesChk, el('span', {}, 'Show names'))));

    // 3. Теги
    const tagSec = el('div', { class: 'lib-sb-sec lib-sb-tags' },
      el('div', { class: 'lib-sb-head' },
        el('span', {}, 'Tags'),
        tagCounts.length > 1
          ? el('button', {
              class: 'lib-tag-mode' + (this.view.tagMode === 'or' ? ' or' : ''),
              'data-tip': 'Selected tag match mode: AND (all) / OR (any)',
              onclick: () => this._setView({ tagMode: this.view.tagMode === 'and' ? 'or' : 'and' }),
            }, this.view.tagMode === 'and' ? 'AND' : 'OR')
          : null));

    if (!tagCounts.length) {
      tagSec.append(el('div', { class: 'lib-sb-empty' }, 'No tags yet. Add them via puzzle properties.'));
    } else {
      if (tagCounts.length > 10) {
        const tgSearchIn = el('input', {
          class: 'lib-tag-filter',
          value: this.tagSearch,
          placeholder: 'Filter tags…',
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
            'data-tip': 'LMB - include / exclude · RMB - exclude',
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
      addChip('No folder', () => this._setView({ folderId: 'all' }));
    } else if (this.view.folderId && this.view.folderId !== 'all') {
      const lbl = folderDisplayPath(folders, this.view.folderId);
      if (lbl) addChip(`📁 ${lbl}`, () => this._setView({ folderId: 'all' }), { notr: true });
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
    if (this.view.onlyRotation) addChip('Rotation', () => this._setView({ onlyRotation: false }));
    if (this.view.onlyFlip) addChip('Flipping', () => this._setView({ onlyFlip: false }));
    if (this.view.onlyBox) addChip('From box', () => this._setView({ onlyBox: false }));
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
        el('span', { class: 'sp-muted' }, `Shown: ${shownCount} / ${counts.status.all}`),
        el('button', {
          type: 'button',
          class: 'btn small ghost',
          onclick: () => this.resetAllFilters(),
        }, 'Reset all')),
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
      el('span', { class: 'lib-batch-cnt' }, `Selected: ${count}`),
      el('button', {
        class: 'btn small',
        onclick: () => {
          for (const id of visibleIds) this.selectedIds.add(id);
          this.renderLibrary();
        },
      }, 'Select all'),
      selectedVisible.length
        ? el('button', {
            class: 'btn small',
            onclick: () => { this.selectedIds.clear(); this.renderLibrary(); },
          }, 'Clear selection')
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
      }, 'Edit…'),
      el('button', {
        class: 'btn small danger',
        disabled: count === 0,
        onclick: async () => {
          const ok = await confirmBox(`Delete selected rooms (${count} pcs) permanently?`, 'Delete');
          if (!ok) return;
          for (const id of [...this.selectedIds]) await platform.deleteRoom(id);
          this.selectedIds.clear();
          this.selectMode = false;
          await this.refresh();
        },
      }, 'Delete'),
      el('button', {
        class: 'btn small ghost',
        onclick: () => { this.selectMode = false; this.selectedIds.clear(); this.renderLibrary(); },
      }, 'Done'),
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
        el('div', { class: 'lib-empty-title' }, 'Create your first puzzle'),
        el('div', { class: 'sp-muted' }, 'Click here, drop an image into the window or paste from clipboard (Ctrl+V)')));
      return;
    }

    // Ничего не найдено по фильтрам
    if (shownCount === 0) {
      const onlyHidden = counts.status.all === 0 && counts.hiddenSensitive > 0;
      const emptyPlaying = !onlyHidden && this.view.status === 'playing' && counts.status.all > 0 && countActiveFilters(this.view) === 0 && !this.view.search && !(this.view.includeTags?.length) && !(this.view.excludeTags?.length) && this.view.folderId === 'all';
      c.append(el('div', { class: 'lib-empty-state' },
        el('div', { class: 'lib-empty-ico', html: iconSvg(onlyHidden ? 'shield' : emptyPlaying ? 'clock' : 'search', 34) }),
        el('div', { class: 'lib-empty-title' }, onlyHidden ? 'Hidden by content settings' : emptyPlaying ? 'No puzzles in progress' : 'Nothing found'),
        el('div', { class: 'sp-muted' }, onlyHidden
          ? 'Enable display in the "Content" menu or turn off Safe mode (Alt+H)'
          : emptyPlaying
            ? 'Start a new puzzle or browse all your puzzles'
            : 'Try changing your filters, tags or search query'),
        emptyPlaying
          ? el('div', { class: 'row', style: { justifyContent: 'center' } },
              el('button', { class: 'btn primary', onclick: () => this.openCreate() }, 'New puzzle'),
              el('button', { class: 'btn', onclick: () => this._setView({ status: 'all' }) }, 'All puzzles'))
          : !onlyHidden
            ? el('button', { class: 'btn primary', onclick: () => this.resetAllFilters() }, 'Reset filters')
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
    if (st === 'completed') return el('span', { class: 'room-badge st-completed' }, '✓ Completed');
    if (st === 'planned') return el('span', { class: 'room-badge st-planned' }, 'Planned');
    if (st === 'onhold') return el('span', { class: 'room-badge st-onhold' }, 'On hold');
    if (st === 'dropped') return el('span', { class: 'room-badge st-dropped' }, 'Dropped');
    if (r.inBox === r.pieces) return el('span', { class: 'room-badge new' }, 'In the box');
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
          el('span', { class: 'room-blur-btn' }, el('span', { html: iconSvg('eye', 15) }), el('span', {}, 'Show')))
      : null;

    const reblurBtn = isTempRevealed
      ? el('button', {
          class: 'room-qbtn',
          'data-tip': 'Blur again',
          html: iconSvg('eyeOff', 14),
          onclick: (e) => { e.stopPropagation(); this.revealedIds.delete(r.id); this.renderLibrary(); },
        })
      : null;

    const menuBtn = el('button', {
      class: 'room-qbtn',
      'data-tip': 'Actions',
      onclick: (e) => { e.stopPropagation(); this.roomMenu(r, e); },
    }, '⋯');

    const leftBadges = el('div', { class: 'room-badges-left' },
      this.selectMode
        ? el('span', { class: 'room-sel-chk' + (isSelected ? ' on' : ''), html: isSelected ? iconSvg('check', 13) : '' })
        : null,
      meta.pinned ? el('span', { class: 'room-pin-badge', 'data-tip': 'Pinned', html: iconSvg('pin', 12) }) : null,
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

    const showNames = !!getSettings().showPuzzleNames;
    const nameRow = (showNames || folderChip)
      ? el('div', { class: 'room-name-row' },
          showNames ? el('div', { class: 'room-name', 'data-notr': '', title: meta.note || r.name }, r.name) : null,
          folderChip)
      : null;

    const card = el('div', {
      class: 'room-card' + (st === 'completed' ? ' done' : '') + (isSelected ? ' selected' : '') + (meta.pinned ? ' pinned' : ''),
      title: meta.note ? `${r.name} · ${meta.note}` : r.name,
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
        nameRow,
        el('div', { class: 'room-meta' },
          `${r.pieces} pcs · ${cutStyleName(r.chaos)}${r.style === 'square' ? ' · squares' : ''}${r.rotation ? ' · rotation' : ''}${r.flip ? ' · face-down' : ''}`),
        tagRow,
        !compact && meta.note ? el('div', { class: 'room-note', 'data-notr': '' }, meta.note) : null,
        el('div', { class: 'room-foot' },
          el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (r.progress * 100).toFixed(1) + '%' } })),
          el('div', { class: 'room-meta' }, `${(r.progress * 100).toFixed(0)}% · ⏱ ${fmtTime(r.activeMs)} · ${fmtDate(r.lastPlayedAt)}`)),
      ));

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
      isBlurred ? el('span', { class: 'row-blur-ico', html: iconSvg('eye', 14), 'data-tip': 'Show preview' }) : null);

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
          meta.pinned ? el('span', { class: 'row-pin', html: iconSvg('pin', 13), 'data-tip': 'Pinned' }) : null,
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
          el('span', { class: 'room-meta' }, `${r.pieces} pcs · ${cutStyleName(r.chaos)}${r.rotation ? ' · rotation' : ''}${r.flip ? ' · face-down' : ''}`),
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
              'data-tip': 'Blur again',
              html: iconSvg('eyeOff', 14),
              onclick: (e) => { e.stopPropagation(); this.revealedIds.delete(r.id); this.renderLibrary(); },
            })
          : null,
        el('button', {
          class: 'room-qbtn static',
          'data-tip': 'Properties & tags',
          html: iconSvg('tag', 14),
          onclick: (e) => { e.stopPropagation(); this.openRoomMeta(r); },
        }),
        el('button', {
          class: 'room-qbtn static',
          'data-tip': 'Actions',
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

  openCreateFolder(defaultParentId = null) {
    openFolderDialog(null, {
      folders: this._folders(),
      defaultParentId,
      onSave: async (nf) => {
        if (nf.parentId) this.collapsedFolders.delete(nf.parentId);
        await this._saveFolders([...this._folders(), nf]);
        this.renderLibrary();
      },
    });
  }

  openEditFolder(folder) {
    openFolderDialog(folder, {
      folders: this._folders(),
      onSave: async (upd) => {
        const next = this._folders().map((f) => (f.id === upd.id ? upd : f));
        await this._saveFolders(next);
        this.renderLibrary();
      },
      onDelete: async (fid) => {
        const next = this._folders().filter((f) => f.id !== fid);
        await platform.clearRoomFolder(fid);
        await this._saveFolders(next);
        if (this.view.folderId === fid) this.view.folderId = 'all';
        await this.refresh();
      },
    });
  }

  async _moveFolderStep(id, dir) {
    const cur = this._folders();
    const next = moveTreeNodeStep(cur, id, dir);
    if (next === cur) return;
    await this._saveFolders(next);
    this.renderLibrary();
  }

  async _dropFolder(dragId, targetId, position) {
    const cur = this._folders();
    const next = reorderTreeNode(cur, dragId, targetId, position);
    if (next === cur) return;
    if (position === 'inside' && targetId) this.collapsedFolders.delete(targetId);
    await this._saveFolders(next);
    this.renderLibrary();
  }

  folderMenu(f, e) {
    const all = this._folders();
    const sibs = all.filter((x) => (x.parentId || null) === (f.parentId || null));
    const idx = sibs.findIndex((x) => x.id === f.id);
    const items = [
      { icon: 'folderPlus', label: 'New subfolder', action: () => this.openCreateFolder(f.id) },
      { icon: 'edit', label: 'Edit folder', action: () => this.openEditFolder(f) },
      '-',
    ];
    if (idx > 0) items.push({ icon: 'sortAsc', label: 'Move up', action: () => this._moveFolderStep(f.id, -1) });
    if (idx >= 0 && idx < sibs.length - 1) items.push({ icon: 'sortDesc', label: 'Move down', action: () => this._moveFolderStep(f.id, 1) });
    if (f.parentId) items.push({ icon: 'folder', label: 'Move to top level', action: () => this._dropFolder(f.id, null, 'root_end') });
    items.push('-', {
      icon: 'trash',
      label: 'Delete folder',
      action: async () => {
        if (!(await confirmBox(`Delete folder "${f.name}"? Puzzles will remain in the library without a folder.`, 'Delete'))) return;
        const next = this._folders().filter((x) => x.id !== f.id);
        await platform.clearRoomFolder(f.id);
        await this._saveFolders(next);
        if (this.view.folderId === f.id) this.view.folderId = 'all';
        await this.refresh();
      },
    });
    contextMenu(e.clientX, e.clientY, items);
  }

  roomMenu(r, e) {
    const meta = r.meta || {};
    const folders = this._folders();

    const statusSub = ROOM_STATUSES.map((s) => ({
      icon: (meta.status || 'auto') === s.id ? 'check' : s.icon,
      label: s.name,
      action: async () => {
        await platform.updateRoomMeta(r.id, { status: s.id });
        this.refresh();
      },
    }));

    const folderSub = [
      {
        icon: !meta.folderId ? 'check' : 'folder',
        label: 'No folder',
        action: async () => {
          await platform.updateRoomMeta(r.id, { folderId: null });
          this.refresh();
        },
      },
      ...folders.map((f) => ({
        icon: meta.folderId === f.id ? 'check' : (f.icon || 'folder'),
        label: f.name,
        notr: true,
        action: async () => {
          await platform.updateRoomMeta(r.id, { folderId: f.id });
          this.refresh();
        },
      })),
      '-',
      {
        icon: 'folderPlus',
        label: 'New folder…',
        action: () => openFolderDialog(null, {
          onSave: async (nf) => {
            await this._saveFolders([...this._folders(), nf]);
            await platform.updateRoomMeta(r.id, { folderId: nf.id });
            this.refresh();
          },
        }),
      },
    ];

    const ratingSub = CONTENT_RATINGS.map((rt) => ({
      icon: (meta.rating || 'sfw') === rt.id ? 'check' : 'shield',
      label: rt.name,
      action: async () => {
        await platform.updateRoomMeta(r.id, { rating: rt.id });
        this.refresh();
      },
    }));

    contextMenu(e.clientX, e.clientY, [
      { icon: 'send', label: 'Play', action: () => this.onOpen(r.id) },
      { icon: 'tag', label: 'Properties, tags & note…', action: () => this.openRoomMeta(r) },
      '-',
      {
        icon: 'pin',
        label: meta.pinned ? 'Unpin' : 'Pin to top',
        action: async () => { await platform.updateRoomMeta(r.id, { pinned: !meta.pinned }); this.refresh(); },
      },
      { icon: 'bookmark', label: 'Status', sub: statusSub },
      { icon: 'folder', label: 'Folder', sub: folderSub },
      { icon: 'shield', label: 'Content rating', sub: ratingSub },
      '-',
      { icon: 'edit', label: 'Rename', action: async () => { const n = await promptBox('Name', r.name); if (n?.trim()) { await platform.renameRoom(r.id, n.trim()); this.refresh(); } } },
      { icon: 'reset', label: 'Start over (everything back in the box)', action: async () => { if (await confirmBox(`Reset progress for "${r.name}"? All pieces will return to the box and mini-tables will be removed.`, 'Reset')) { await platform.resetRoom(r.id); this.refresh(); } } },
      '-',
      { icon: 'trash', label: 'Delete', action: async () => { if (await confirmBox(`Delete room "${r.name}" permanently?`, 'Delete')) { await platform.deleteRoom(r.id); this.refresh(); } } },
    ]);
  }

  openJoin() {
    const S = getSettings();
    const prof = getProfile();
    const addr = el('input', { class: 'input', placeholder: '26.12.34.56:47800 or https://…', value: S.lastJoinAddress });
    const nick = el('input', { class: 'input', value: prof?.name || S.nickname, maxlength: 24 });
    let color = prof?.color || S.color;
    const sw = el('div', { class: 'swatches' }, ...PALETTE.slice(0, 10).map((c) => el('button', {
      class: 'swatch' + (c === color ? ' on' : ''), style: { background: c },
      onclick: (e) => { color = c; for (const b of sw.children) b.classList.remove('on'); e.currentTarget.classList.add('on'); },
    })));
    const status = el('div', { class: 'join-status' });
    const go = async () => {
      const raw = addr.value.trim();
      if (!raw) { status.textContent = t('Enter the address'); return false; }
      const url = parseJoinUrl(raw, S.lastPort || 47800);
      if (!url) { status.textContent = t('Invalid address'); return false; }
      const nextName = nick.value.trim() || prof?.name || S.nickname;
      setSettings({ lastJoinAddress: raw, nickname: nextName, color });
      if (prof && (prof.name !== nextName || prof.color !== color)) {
        await updateProfile({ name: nextName, color });
      }
      status.textContent = t('Connecting…');
      m.close();
      this.onJoin(url, raw);
      return false;
    };
    const m = modal({
      title: 'Join a friend', width: 480,
      body: el('div', { class: 'settings' },
        el('p', {}, 'Your friend opens their room and presses "Invite" → "Open to network". Paste the address or link they send you.'),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Address (IP:port or link)'), addr),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Your nickname'), nick),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Colour'), sw),
        status),
      buttons: [{ label: 'Cancel' }, { label: 'Connect', kind: 'primary', onClick: go }],
    });
    addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    setTimeout(() => addr.focus(), 30);
  }

  openCreate(initialFile, extra = {}) {
    const defaultFolderId = this.view.folderId !== 'all' && this.view.folderId !== 'none' ? this.view.folderId : null;
    openCreateDialog((id) => this.onOpen(id), initialFile, {
      folders: this._folders(),
      suggestedTags: this._allVisibleTagNames(),
      defaultFolderId,
      galleryPool: extra.galleryPool || null,
      onPlanned: () => { this.refresh(); if (this.mode === 'gallery') this.galleryView?.refresh(); },
      onGalleryUsed: () => { if (this.mode === 'gallery') this.galleryView?.refresh(); },
    });
  }
}
