// Local Image Gallery & Packs view inside Lobby:
// Bulk file/folder import with SHA-256 dedup, Packs, auto-tags + Booru MD5 lookup,
// "hide already used" filter, multi-select, and random image pool -> Create Room.

import { el, modal, toast, confirmBox, promptBox, contextMenu, PALETTE } from './ui.js';
import { iconSvg } from './icons.js';
import { platform } from './platform.js';
import { getSettings, setSettings } from './settings.js';
import { t } from './i18n.js';
import { CONTENT_RATINGS, CONTENT_RATING_MAP, reorderTreeNode, moveTreeNodeStep } from '../../shared/library-logic.js';
import {
  defaultGalleryView, filterAndSortGallery, collectGalleryCounts,
  collectGalleryTagCounts, isGalleryItemUsed, isVideoMime, isItemUntagged, INBOX_PACK_ID, packDisplayPath,
} from '../../shared/gallery-logic.js';
import { BOORU_SITES, BOORU_DEFAULT_SITE, BOORU_MAX_LIMIT, cleanBooruPackLabel } from '../../shared/booru.js';
import {
  createTagEditor, createRatingPicker, openFolderDialog,
  openContentPolicyPopover, closeLibraryPopover,
} from './library-ui.js';

const GALLERY_SORTS = [
  { id: 'addedAt',   name: 'Date added' },
  { id: 'name',      name: 'Name' },
  { id: 'pixels',    name: 'Resolution' },
  { id: 'usedCount', name: 'Times used' },
];

export class GalleryView {
  constructor({ sharedPolicy, onPolicyChange, onCreateFromGallery }) {
    this.sharedPolicy = sharedPolicy;
    this.onPolicyChange = onPolicyChange;
    this.onCreateFromGallery = onCreateFromGallery;
    this.items = [];
    this.packs = [];
    this.revealedIds = new Set();
    this.selectMode = false;
    this.selectedIds = new Set();
    this.tagSearch = '';
    this.busyLookup = false;
    this.jobs = [];
    this.queueOpen = false;
    this.collapsedPacks = new Set();
    this._refreshTimer = null;
    this._thumbPending = new Set();
    this.view = { ...defaultGalleryView(), sidebarOpen: window.innerWidth > 820 };

    this.sidebarEl = el('aside', { class: 'lib-sidebar' });
    this.toolbarEl = el('div', { class: 'lib-toolbar' });
    this.jobBarEl = el('div', { class: 'gal-job-bar hidden' });
    this.activeBarEl = el('div', { class: 'lib-active-bar hidden' });
    this.batchBarEl = el('div', { class: 'lib-batch-bar hidden' });
    this.contentEl = el('div', { class: 'lib-content' });
    this.root = el('div', { class: 'lib-layout' },
      this.sidebarEl,
      el('div', { class: 'lib-main' }, this.toolbarEl, this.jobBarEl, this.activeBarEl, this.batchBarEl, this.contentEl),
    );
    this.buildToolbar();
    this._offProg = platform.onBooruProgress((msg) => this._onBooruUpdate(msg));
    this._syncQueueState();
  }

  async _syncQueueState() {
    if (!platform.caps.gallery) return;
    try {
      const st = await platform.galleryBooruQueueState();
      if (Array.isArray(st?.jobs)) {
        this.jobs = st.jobs;
        this._renderQueuePanel();
      }
    } catch {}
  }

  _onBooruUpdate(msg) {
    if (!msg) return;
    if (Array.isArray(msg.jobs)) {
      this.jobs = msg.jobs;
      this._renderQueuePanel();
    }
    const ev = msg.event;
    if (ev?.type === 'job_done') {
      clearTimeout(this._refreshTimer);
      this._refreshTimer = null;
      if (!this.root.classList.contains('hidden')) this.refresh();
    } else if (ev?.type === 'item_added') {
      if (!this.root.classList.contains('hidden') && !this._refreshTimer) {
        this._refreshTimer = setTimeout(() => {
          this._refreshTimer = null;
          if (!this.root.classList.contains('hidden')) this.refresh();
        }, 1400);
      }
    }
  }

  _jobPct(j) {
    if (j.kind === 'download') {
      return j.limit > 0 ? Math.min(100, Math.round((j.downloaded / j.limit) * 100)) : 0;
    }
    return j.total > 0 ? Math.min(100, Math.round((j.done / j.total) * 100)) : 0;
  }

  _jobSummaryText(j) {
    if (j.kind === 'download') {
      const parts = [j.statusText ? t(j.statusText) : `${t('Downloading')} ${j.downloaded} / ${j.limit}`];
      if (j.status !== 'running' && j.status !== 'queued') {
        parts[0] = `${t('Downloaded')}: ${j.downloaded} / ${j.limit}`;
        if (j.caughtUp) parts.push(t('Caught up'));
      }
      if (j.duplicates > 0) parts.push(`${t('duplicates skipped')}: ${j.duplicates}`);
      if (j.errors > 0) parts.push(`${t('Errors')}: ${j.errors}`);
      if (j.page > 1 && (j.status === 'paused' || j.status === 'running')) parts.push(`p.${j.page}`);
      return `[${j.site}] ${j.label} · ${parts.join(' · ')}`;
    }
    const parts = [`${t('Auto-tagging')}: ${j.done} / ${j.total}`, `${t('Matched')}: ${j.matched}`];
    if (j.skippedAlreadyTagged > 0) parts.push(`${t('Skipped already tagged')}: ${j.skippedAlreadyTagged}`);
    return parts.join(' · ');
  }

  _statusLabel(st) {
    if (st === 'running') return 'Running';
    if (st === 'queued') return 'Queued';
    if (st === 'paused') return 'Paused';
    if (st === 'done') return 'Done';
    if (st === 'canceled') return 'Stopped';
    if (st === 'error') return 'Error';
    return st || '';
  }

  _renderQueuePanel() {
    const jobs = this.jobs || [];
    const active = jobs.find((j) => j.status === 'running');
    const pendingCnt = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
    const pausedCnt = jobs.filter((j) => j.status === 'paused').length;
    const doneCnt = jobs.filter((j) => j.status === 'done' || j.status === 'canceled' || j.status === 'error').length;

    if (this.queueBtn) {
      this.queueBtn.classList.toggle('hidden', jobs.length === 0);
      this.queueBtn.classList.toggle('on', this.queueOpen || pendingCnt > 0);
      const badge = pendingCnt > 0 ? pendingCnt : (pausedCnt > 0 ? pausedCnt : jobs.length);
      const btnText = `${t('Queue')} (${badge})`;
      if (this._queueBtnText !== btnText) {
        this._queueBtnText = btnText;
        const lbl = this.queueBtn.querySelector('span');
        if (lbl) lbl.textContent = btnText;
        else this.queueBtn.innerHTML = iconSvg('list', 16) + `<span>${btnText}</span>`;
      }
    }

    const shouldShow = pendingCnt > 0 || pausedCnt > 0 || (this.queueOpen && jobs.length > 0);
    if (!shouldShow) {
      this._queueDomSig = null;
      this._queueRefs = null;
      this.jobBarEl.classList.add('hidden');
      this.jobBarEl.innerHTML = '';
      return;
    }
    this.jobBarEl.classList.remove('hidden');

    const headJob = active || jobs.find((j) => j.status === 'queued') || jobs.find((j) => j.status === 'paused') || jobs[jobs.length - 1];
    const headPct = headJob ? this._jobPct(headJob) : 0;
    const headSummary = active
      ? this._jobSummaryText(active)
      : (pausedCnt > 0
        ? `${t('Downloads paused')}: ${pausedCnt}`
        : `${t('Download queue')}: ${jobs.length}`);

    // Keep DOM nodes stable across progress ticks so clicking Queue / Pause / Stop NEVER loses a click!
    const sig = JSON.stringify([
      this.queueOpen,
      active?.id || '',
      pausedCnt > 0,
      doneCnt > 0,
      jobs.map((j) => [j.id, j.status, j.packId || '']),
    ]);
    if (sig === this._queueDomSig && this._queueRefs) {
      if (this._queueRefs.headTxt) this._queueRefs.headTxt.textContent = headSummary;
      if (this._queueRefs.headFill) this._queueRefs.headFill.style.width = headPct + '%';
      for (const j of jobs) {
        const ref = this._queueRefs.rows.get(j.id);
        if (!ref) continue;
        if (ref.txt) ref.txt.textContent = this._jobSummaryText(j);
        if (ref.fill) ref.fill.style.width = this._jobPct(j) + '%';
      }
      return;
    }
    this._queueDomSig = sig;
    const refs = { headTxt: null, headFill: null, rows: new Map() };
    this._queueRefs = refs;

    const headActs = el('div', { class: 'gal-job-acts' });
    if (active) {
      headActs.append(
        el('button', {
          type: 'button', class: 'btn small',
          onclick: () => platform.galleryBooruPause(active.id),
        }, 'Pause'),
        el('button', {
          type: 'button', class: 'btn small danger',
          onclick: () => platform.galleryCancelBooru(active.id),
        }, 'Stop'),
      );
    } else if (pausedCnt > 0) {
      const firstPaused = jobs.find((j) => j.status === 'paused');
      if (firstPaused) {
        headActs.append(el('button', {
          type: 'button', class: 'btn small primary',
          onclick: () => platform.galleryBooruResume(firstPaused.id),
        }, 'Resume'));
      }
    }
    headActs.append(el('button', {
      type: 'button', class: 'btn small ghost',
      onclick: () => { this.queueOpen = !this.queueOpen; this._renderQueuePanel(); },
    }, this.queueOpen ? 'Hide queue' : `${t('Queue')} (${jobs.length})`));

    refs.headTxt = el('div', { class: 'gal-job-txt', 'data-notr': '' }, headSummary);
    refs.headFill = active ? el('div', { class: 'pbar-fill', style: { width: headPct + '%' } }) : null;
    const headRow = el('div', { class: 'gal-job-head' },
      el('div', { class: 'gal-job-info' },
        refs.headTxt,
        refs.headFill ? el('div', { class: 'pbar' }, refs.headFill) : null),
      headActs);

    if (!this.queueOpen) {
      this.jobBarEl.replaceChildren(headRow);
      return;
    }

    const listEl = el('div', { class: 'gal-queue-list' });
    for (const j of [...jobs].reverse()) {
      const pct = this._jobPct(j);
      const rowActs = el('div', { class: 'gal-job-acts' });
      if (j.status === 'running' || j.status === 'queued') {
        rowActs.append(
          el('button', { type: 'button', class: 'btn small', onclick: () => platform.galleryBooruPause(j.id) }, 'Pause'),
          el('button', { type: 'button', class: 'btn small danger', onclick: () => platform.galleryCancelBooru(j.id) }, 'Stop'),
        );
      } else if (j.status === 'paused' || j.status === 'error') {
        rowActs.append(
          el('button', { type: 'button', class: 'btn small primary', onclick: () => platform.galleryBooruResume(j.id) }, 'Resume'),
          el('button', { type: 'button', class: 'btn small ghost', onclick: () => platform.galleryBooruRemove(j.id) }, 'Remove'),
        );
      } else {
        if (j.kind === 'download' && j.packId) {
          rowActs.append(el('button', {
            type: 'button', class: 'btn small',
            onclick: () => this._setView({ packId: j.packId }),
          }, 'Open'));
        }
        if (j.kind === 'download') {
          rowActs.append(el('button', {
            type: 'button', class: 'btn small',
            'data-tip': 'Download only new posts since last sync',
            onclick: async () => {
              await platform.galleryBooruRecheck(j.id);
              toast('Checking for new posts…', 'info', 2200);
            },
          }, 'Check new'));
        }
        rowActs.append(el('button', { type: 'button', class: 'btn small ghost', onclick: () => platform.galleryBooruRemove(j.id) }, 'Remove'));
      }

      const rowTxt = el('div', { class: 'gal-job-txt', 'data-notr': '' }, this._jobSummaryText(j));
      const rowFill = (j.status === 'running' || j.status === 'paused')
        ? el('div', { class: 'pbar-fill', style: { width: pct + '%' } })
        : null;
      refs.rows.set(j.id, { txt: rowTxt, fill: rowFill });

      listEl.append(el('div', { class: `gal-queue-item st-${j.status}` },
        el('span', { class: `gal-q-pill st-${j.status}` }, this._statusLabel(j.status)),
        el('div', { class: 'gal-job-info' },
          rowTxt,
          rowFill ? el('div', { class: 'pbar' }, rowFill) : null),
        rowActs));
    }

    const foot = doneCnt > 0
      ? el('div', { class: 'gal-queue-foot' },
          el('span', { class: 'sp-muted' }, 'Downloads keep running in the background while you solve puzzles.'),
          el('button', { type: 'button', class: 'btn small ghost', onclick: () => platform.galleryBooruClearDone() }, 'Clear finished'))
      : el('div', { class: 'gal-queue-foot' },
          el('span', { class: 'sp-muted' }, 'Downloads keep running in the background while you solve puzzles.'));

    this.jobBarEl.replaceChildren(headRow, listEl, foot);
  }

  _effectiveView() {
    const pol = this.sharedPolicy?.() || {};
    return {
      ...this.view,
      safeMode: !!pol.safeMode,
      nsfwMode: pol.nsfwMode || 'blur',
      nsflMode: pol.nsflMode || 'blur',
    };
  }

  _setView(patch) {
    this.view = { ...this.view, ...patch };
    this.render();
  }

  async refresh() {
    if (!platform.caps.gallery) return;
    const [data, qst] = await Promise.all([
      platform.galleryList(),
      platform.galleryBooruQueueState().catch(() => null),
    ]);
    this.packs = Array.isArray(data?.packs) ? data.packs : [];
    this.items = Array.isArray(data?.items) ? data.items : [];
    if (Array.isArray(qst?.jobs)) this.jobs = qst.jobs;
    const ids = new Set(this.items.map((x) => x.id));
    for (const id of [...this.selectedIds]) if (!ids.has(id)) this.selectedIds.delete(id);
    this._renderQueuePanel();
    this.render();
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
      placeholder: 'Search tags: meta:highres -meta:animated tag*…',
    });
    this.searchClearBtn = el('button', {
      type: 'button',
      class: 'lib-search-clear hidden',
      onclick: () => {
        this.searchIn.value = '';
        this._setView({ search: '' });
        this.searchIn.focus();
      },
    }, '×');
    this.searchIn.addEventListener('input', () => this._setView({ search: this.searchIn.value }));
    const searchWrap = el('div', { class: 'lib-search' },
      el('span', { class: 'lib-search-ico', html: iconSvg('search', 15) }),
      this.searchIn,
      this.searchClearBtn);

    this.sortSel = el('select', { class: 'lib-select', 'data-tip': 'Sort by' },
      ...GALLERY_SORTS.map((s) => el('option', { value: s.id }, s.name)));
    this.sortSel.addEventListener('change', () => this._setView({ sortBy: this.sortSel.value }));

    this.sortDirBtn = el('button', {
      class: 'btn icon-only',
      'data-tip': 'Sort direction',
      onclick: () => this._setView({ sortDir: this.view.sortDir === 'asc' ? 'desc' : 'asc' }),
    });

    this.policyLabelEl = el('span', {});
    this.policyBtn = el('button', {
      class: 'btn lib-tool-btn lib-policy-btn',
      'data-tip': 'NSFW / NSFL & Safe mode settings (Alt+H)',
      onclick: () => openContentPolicyPopover(this.policyBtn, this._effectiveView(), this.lastCounts, (next) => {
        this.onPolicyChange?.({ safeMode: next.safeMode, nsfwMode: next.nsfwMode, nsflMode: next.nsflMode });
        this.render();
      }),
    }, el('span', { html: iconSvg('shield', 16) }), this.policyLabelEl);

    this.selectBtn = el('button', {
      class: 'btn icon-only',
      'data-tip': 'Select images',
      html: iconSvg('checkSquare', 17),
      onclick: () => {
        this.selectMode = !this.selectMode;
        if (!this.selectMode) this.selectedIds.clear();
        this.render();
      },
    });

    const importFilesBtn = el('button', {
      class: 'btn lib-tool-btn',
      'data-tip': 'Import image files into gallery',
      onclick: () => this.importFiles(),
      html: iconSvg('upload', 16) + '<span>Add files</span>',
    });

    const importFolderBtn = platform.caps.dataDir ? el('button', {
      class: 'btn lib-tool-btn',
      'data-tip': 'Import a folder of images as a pack',
      onclick: () => this.importFolder(),
      html: iconSvg('folderPlus', 16) + '<span>Add pack</span>',
    }) : null;

    const importUrlBtn = !platform.caps.booru ? null : el('button', {
      class: 'btn lib-tool-btn',
      'data-tip': 'Add a picture by its address (or just press Ctrl+V with a link)',
      onclick: () => this.promptImportUrl(),
      html: iconSvg('link', 16) + '<span>Add URL</span>',
    });

    const booruDlBtn = !platform.caps.booru ? null : el('button', {
      class: 'btn lib-tool-btn',
      'data-tip': 'Hydrus-style bulk download by tags or artist from e621, Gelbooru, Danbooru, Rule34…',
      onclick: () => this.openBooruDownloadModal(),
      html: iconSvg('download', 16) + '<span>Booru</span>',
    });

    this.queueBtn = el('button', {
      class: 'btn lib-tool-btn hidden',
      'data-tip': 'Show or hide background download queue',
      onclick: () => { this.queueOpen = !this.queueOpen; this._renderQueuePanel(); },
      html: iconSvg('list', 16) + '<span>Queue</span>',
    });

    this.tagUntaggedBtn = el('button', {
      class: 'btn lib-tool-btn hidden',
      'data-tip': 'Look up tags for all untagged pictures (by file hash, on art boards)',
      onclick: () => this.tagAllUntagged(),
      html: iconSvg('tag', 16) + '<span>Tag untagged</span>',
    });

    this.randomBtn = el('button', {
      class: 'btn primary lib-new-btn',
      'data-tip': 'Pick a random image from selection or current view',
      onclick: () => this.launchRandomFromCurrent(),
      html: iconSvg('shuffle', 16) + '<span>Random puzzle</span>',
    });

    this.toolbarEl.replaceChildren(...[
      this.sidebarBtn,
      searchWrap,
      el('div', { class: 'lib-sort-grp' }, this.sortSel, this.sortDirBtn),
      this.policyBtn,
      this.selectBtn,
      importFilesBtn,
      importFolderBtn,
      importUrlBtn,
      booruDlBtn,
      this.queueBtn,
      this.tagUntaggedBtn,
      this.randomBtn,
    ].filter(Boolean));
  }

  _currentTargetPackId() {
    if (this.view.packId && this.view.packId !== 'all' && this.view.packId !== 'none') return this.view.packId;
    return null;
  }

  async importFiles() {
    const res = await platform.galleryPickFiles({ packId: this._currentTargetPackId() });
    if (res?.canceled) return;
    this._toastImportResult(res);
    await this.refresh();
  }

  async importFolder() {
    const res = await platform.galleryPickFolder({ packId: null });
    if (res?.canceled) return;
    this._toastImportResult(res);
    await this.refresh();
  }

  async importDroppedFiles(fileList) {
    const files = [...(fileList || [])].filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/') || /\.(mp4|m4v|webm|mov|ogv)$/i.test(f.name || ''));
    if (!files.length) return;
    const entries = [];
    for (const f of files) {
      try {
        entries.push({ name: f.name || 'media.jpg', data: await f.arrayBuffer() });
      } catch {}
    }
    if (!entries.length) return;
    const res = await platform.galleryImportBuffers(entries, { packId: this._currentTargetPackId() });
    this._toastImportResult(res);
    await this.refresh();
  }

  async _ensureVideoThumb(item, thumbWrap) {
    if (this._thumbPending.has(item.id)) return;
    this._thumbPending.add(item.id);
    let url = null;
    try {
      const f = await platform.galleryReadFile(item.id);
      url = URL.createObjectURL(new Blob([f.data], { type: f.mime || 'video/mp4' }));
      const vid = document.createElement('video');
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = 'auto';
      vid.src = url;
      await new Promise((res, rej) => {
        const ok = () => { clean(); res(); };
        const err = () => { clean(); rej(new Error('video decode failed')); };
        const clean = () => { vid.removeEventListener('loadeddata', ok); vid.removeEventListener('error', err); };
        vid.addEventListener('loadeddata', ok, { once: true });
        vid.addEventListener('error', err, { once: true });
      });
      const seekT = Number.isFinite(vid.duration) && vid.duration > 0.3 ? Math.min(0.6, vid.duration * 0.1) : 0;
      if (seekT > 0.01) {
        await new Promise((res) => {
          const done = () => res();
          vid.addEventListener('seeked', done, { once: true });
          setTimeout(done, 800);
          vid.currentTime = seekT;
        });
      }
      const vw = vid.videoWidth || 320, vh = vid.videoHeight || 240;
      const sc = Math.min(1, 380 / Math.max(vw, vh));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(vw * sc));
      cv.height = Math.max(1, Math.round(vh * sc));
      cv.getContext('2d').drawImage(vid, 0, 0, cv.width, cv.height);
      const blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.82));
      if (blob) {
        const buf = await blob.arrayBuffer();
        await platform.gallerySaveThumb(item.id, buf, { width: vw, height: vh, duration: vid.duration || 0 });
        const dataUrl = cv.toDataURL('image/jpeg', 0.82);
        item.thumbUrl = dataUrl;
        item.width = vw;
        item.height = vh;
        if (Number.isFinite(vid.duration) && vid.duration > 0) item.duration = Math.round(vid.duration * 10) / 10;
        if (thumbWrap?.isConnected) {
          const ph = thumbWrap.querySelector('.gal-vid-ph');
          if (ph) ph.replaceWith(el('img', { src: dataUrl, alt: '', loading: 'lazy' }));
        }
      }
    } catch {} finally {
      if (url) { try { URL.revokeObjectURL(url); } catch {} }
    }
  }

  _toastImportResult(res) {
    if (!res) return;
    const parts = [];
    if (res.added > 0) parts.push(`${t('Added')}: ${res.added}`);
    if (res.duplicates > 0) parts.push(`${t('duplicates skipped')}: ${res.duplicates}`);
    if (!parts.length) toast('No new images found (all duplicates or unsupported)', 'info', 3000);
    else toast(parts.join(' · '), 'info', 3500);
  }

  async promptImportUrl() {
    const url = await promptBox('Paste a Gelbooru / Danbooru / e621 / Safebooru / Rule34 post URL or direct image URL', '');
    if (url && url.trim()) await this.importFromUrl(url.trim());
  }

  async importFromUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    toast('Downloading image from URL…', 'info', 2500);
    try {
      const creds = getSettings().booruCreds || {};
      const res = await platform.galleryImportUrl(url, { packId: this._currentTargetPackId(), credentials: creds });
      if (res?.booruMatched) toast('Imported with Booru tags', 'info', 3200);
      else this._toastImportResult(res);
      await this.refresh();
    } catch (e) {
      toast('Error: ' + e.message, 'error', 4000);
    }
  }

  async tagAllUntagged() {
    const list = (this._lastFiltered || this.items).filter(isItemUntagged);
    if (!list.length) {
      toast('All visible items already have tags', 'info', 2200);
      return;
    }
    await this.runBooruLookup(list.map((x) => x.id));
  }

  _packSelectOptions(selectedId = null) {
    const byParent = new Map();
    for (const p of this.packs) {
      const k = p.parentId || '';
      if (!byParent.has(k)) byParent.set(k, []);
      byParent.get(k).push(p);
    }
    const opts = [];
    const walk = (pid, depth) => {
      for (const p of byParent.get(pid) || []) {
        const prefix = depth > 0 ? '\u00a0\u00a0'.repeat(depth) + '↳ ' : '';
        opts.push(el('option', { value: p.id, selected: p.id === selectedId, 'data-notr': '' }, prefix + p.name));
        walk(p.id, depth + 1);
      }
    };
    walk('', 0);
    return opts;
  }

  openBooruDownloadModal() {
    let site = BOORU_DEFAULT_SITE;
    let mediaFilter = 'all';
    let ratingFilter = 'any';
    let syncMode = 'fill';
    let limit = 100;
    const S = getSettings();
    const creds = { ...(S.booruCreds || {}) };
    const hasActive = (this.jobs || []).some((j) => j.status === 'running' || j.status === 'queued');

    const siteSel = el('select', { class: 'input' }, ...BOORU_SITES.map((s) =>
      el('option', { value: s.id, selected: s.id === site }, `${s.name} - ${t(s.desc)}`)));
    const tagsIn = el('input', { class: 'input', placeholder: 'e.g. artist_name or paste e621 / gelbooru search URL' });
    const excIn = el('input', { class: 'input', placeholder: 'e.g. comic monochrome lowres' });
    const limitIn = el('input', { class: 'input small', type: 'number', min: 1, max: BOORU_MAX_LIMIT, value: limit });
    const limitChips = el('div', { class: 'presets' }, ...[20, 50, 100, 250, 500, 1000].map((n) =>
      el('button', {
        type: 'button',
        class: 'chip' + (n === limit ? ' on' : ''),
        onclick: (e) => {
          limit = n;
          limitIn.value = n;
          for (const b of limitChips.children) b.classList.remove('on');
          e.currentTarget.classList.add('on');
        },
      }, String(n))));
    limitIn.addEventListener('input', () => { limit = Math.max(1, Math.min(BOORU_MAX_LIMIT, +limitIn.value || 1)); });

    const packSel = el('select', { class: 'input' },
      el('option', { value: '__inbox_auto__', selected: true }, 'Inbox / author subfolder (auto)'),
      el('option', { value: INBOX_PACK_ID }, 'Inbox (directly)'),
      el('option', { value: '__auto__' }, 'Auto top-level pack'),
      el('option', { value: '' }, 'Unsorted'),
      ...this._packSelectOptions());

    const seg = (opts, cur, onSet) => {
      const box = el('div', { class: 'seg' });
      for (const [val, lbl] of opts) {
        box.append(el('button', {
          type: 'button',
          class: 'seg-btn' + (cur === val ? ' on' : ''),
          onclick: (e) => {
            onSet(val);
            for (const b of box.children) b.classList.remove('on');
            e.currentTarget.classList.add('on');
          },
        }, lbl));
      }
      return box;
    };

    const userIn = el('input', { class: 'input', placeholder: 'User ID (Gelbooru / Rule34) or Login (e621 / Danbooru)' });
    const keyIn = el('input', { class: 'input', type: 'password', placeholder: 'API key' });
    const syncCreds = () => {
      const c = creds[site] || {};
      userIn.value = c.userId || c.login || '';
      keyIn.value = c.apiKey || '';
    };
    siteSel.addEventListener('change', () => { site = siteSel.value; syncCreds(); });
    syncCreds();

    const startDownload = async () => {
      const q = tagsIn.value.trim();
      const ex = excIn.value.trim();
      if (!q) {
        toast('Enter at least one tag or artist name', 'warn', 2400);
        tagsIn.focus();
        return false;
      }
      const uVal = userIn.value.trim();
      const kVal = keyIn.value.trim();
      let siteCred = null;
      if (uVal || kVal) {
        siteCred = (site === 'gelbooru' || site === 'rule34')
          ? { userId: uVal, apiKey: kVal }
          : { login: uVal, apiKey: kVal };
        creds[site] = siteCred;
        setSettings({ booruCreds: creds });
      }
      const packChoice = packSel.value;
      const useInbox = packChoice === '__inbox_auto__';
      const packId = (packChoice && packChoice !== '__auto__' && packChoice !== '__inbox_auto__') ? packChoice : null;
      const autoPackName = useInbox
        ? cleanBooruPackLabel(q, site)
        : (packChoice === '__auto__' ? cleanBooruPackLabel(q, site) : '');

      try {
        await platform.galleryBooruEnqueueDownload({
          site,
          tags: q,
          excludeTags: ex,
          limit,
          mediaFilter,
          ratingFilter,
          syncMode,
          packId,
          useInbox,
          autoPackName,
          credentials: siteCred,
        });
        toast('Added to download queue - continues while you solve puzzles', 'info', 3400);
        await this._syncQueueState();
      } catch (e) {
        toast('Error: ' + e.message, 'error', 4500);
        return false;
      }
      return true;
    };

    modal({
      title: 'Booru batch download',
      width: 580,
      body: el('div', { class: 'settings' },
        el('div', { class: 'set-hint', style: { marginBottom: '8px' } }, 'Downloads posts by tags or artist directly into your Gallery with all tags and ratings. Duplicates are skipped via MD5/SHA-256, and downloads keep running while you solve puzzles.'),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Site'), siteSel),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Tags / artist (space-separated)'), tagsIn),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Exclude tags (optional)'), excIn),
        el('div', { class: 'field' },
          el('span', { class: 'field-label' }, 'Media type'),
          seg([['all', 'Images & videos'], ['image', 'Images only'], ['video', 'Videos / animated']], mediaFilter, (v) => { mediaFilter = v; })),
        el('div', { class: 'field' },
          el('span', { class: 'field-label' }, 'Rating'),
          seg([['any', 'Any'], ['sfw', 'Safe only'], ['nsfw', 'NSFW only']], ratingFilter, (v) => { ratingFilter = v; })),
        el('div', { class: 'field' },
          el('span', { class: 'field-label' }, 'If some posts already exist'),
          seg([['fill', 'Skip duplicates & get N new'], ['new_only', 'New posts only (stop when caught up)']], syncMode, (v) => { syncMode = v; })),
        el('div', { class: 'field' },
          el('span', { class: 'field-label' }, 'Maximum files to download'),
          el('div', { class: 'row' }, limitIn, limitChips)),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Save into pack'), packSel),
        el('details', { class: 'restr' },
          el('summary', {}, 'API credentials (optional)'),
          el('div', { class: 'set-hint', style: { marginBottom: '6px' } }, 'Gelbooru and Rule34 may require an API key + User ID for search API. Saved locally in settings.'),
          el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'User ID / Login'), userIn),
          el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'API key'), keyIn))),
      buttons: [
        { label: 'Cancel' },
        { label: hasActive ? 'Add to queue' : 'Start download', kind: 'primary', onClick: startDownload },
      ],
    });
    setTimeout(() => tagsIn.focus(), 30);
  }

  destroy() {
    clearTimeout(this._refreshTimer);
    this._refreshTimer = null;
    this._offProg?.();
    this._offProg = null;
  }

  async runBooruLookup(ids, opts = {}) {
    if (!ids.length) return;
    const isSingle = ids.length === 1;
    try {
      const res = await platform.galleryBooruEnqueueTag(ids, {
        ...opts,
        credentials: getSettings().booruCreds || {},
        force: isSingle ? true : !!opts.force,
        skipTagged: isSingle ? false : (opts.skipTagged !== false),
      });
      if (!res?.toScan) {
        toast('All selected items already have tags', 'info', 2800);
        return;
      }
      if (res.skippedAlreadyTagged > 0) {
        toast(`${t('Queued for auto-tag')}: ${res.toScan} (${t('Skipped already tagged')}: ${res.skippedAlreadyTagged})`, 'info', 3400);
      } else {
        toast(`${t('Looking up tags')} (${res.toScan})…`, 'info', 2600);
      }
      await this._syncQueueState();
    } catch (e) {
      toast('Error: ' + e.message, 'error');
    }
  }

  launchRandomFromCurrent() {
    const ev = this._effectiveView();
    const visible = filterAndSortGallery(this.items, ev, this.packs);
    let pool = visible;
    if (this.selectedIds.size > 0) {
      const chosen = visible.filter((x) => this.selectedIds.has(x.id));
      if (chosen.length) pool = chosen;
    }
    if (!pool.length) {
      toast('No images available in the current view', 'warn', 2500);
      return;
    }
    this.onCreateFromGallery?.(pool);
  }

  render() {
    const v = this._effectiveView();
    const counts = collectGalleryCounts(this.items, v, this.packs);
    this.lastCounts = counts;
    const tagCounts = collectGalleryTagCounts(this.items, v);

    if (this.view.packId !== 'all' && this.view.packId !== 'none' && !this.packs.some((p) => p.id === this.view.packId)) {
      this.view.packId = 'all';
    }

    const filtered = filterAndSortGallery(this.items, v, this.packs);
    this._lastFiltered = filtered;

    // Update toolbar controls
    this.root.classList.toggle('sidebar-collapsed', !v.sidebarOpen);
    this.sidebarBtn.classList.toggle('on', !!v.sidebarOpen);
    this.searchClearBtn.classList.toggle('hidden', !v.search);
    this.sortSel.value = v.sortBy || 'addedAt';
    this.sortDirBtn.innerHTML = iconSvg(v.sortDir === 'asc' ? 'sortAsc' : 'sortDesc', 17);
    this.selectBtn.classList.toggle('on', this.selectMode);
    this.policyBtn.classList.toggle('safe-on', !!v.safeMode);
    this.policyBtn.classList.toggle('show-on', !v.safeMode && (v.nsfwMode === 'show' || v.nsflMode === 'show'));
    if (v.safeMode) this.policyLabelEl.textContent = 'Safe mode';
    else if (counts.hiddenSensitive > 0) this.policyLabelEl.textContent = `Content (−${counts.hiddenSensitive})`;
    else if (v.nsfwMode === 'show' && v.nsflMode === 'show') this.policyLabelEl.textContent = 'All visible';
    else this.policyLabelEl.textContent = 'Content';

    const selCount = this.selectedIds.size;
    const untaggedCnt = filtered.filter(isItemUntagged).length;
    this.tagUntaggedBtn.classList.toggle('hidden', untaggedCnt === 0 || !platform.caps.booru);
    this.tagUntaggedBtn.disabled = false;
    this.tagUntaggedBtn.innerHTML = iconSvg('tag', 16) + `<span>${t('Tag untagged')} (${untaggedCnt})</span>`;
    this.randomBtn.disabled = filtered.length === 0;
    this.randomBtn.innerHTML = iconSvg('shuffle', 16) + `<span>${selCount > 0 ? `${t('Random puzzle')} (${selCount})` : t('Random puzzle')}</span>`;

    this.renderSidebar(v, counts, tagCounts);
    this.renderActiveBar(v, filtered.length);
    this.renderBatchBar(filtered);
    this.renderGrid(v, filtered);
  }

  _openEditPack(p) {
    openFolderDialog(p, {
      folders: this.packs,
      onSave: async (upd) => {
        const next = this.packs.map((x) => (x.id === p.id ? { ...p, ...upd } : x));
        await platform.gallerySavePacks(next);
        await this.refresh();
      },
      onDelete: async (pid) => {
        const next = this.packs.filter((x) => x.id !== pid);
        await platform.gallerySavePacks(next);
        if (this.view.packId === pid) this.view.packId = 'all';
        await this.refresh();
      },
    });
  }

  _openNewPack(defaultParentId = null) {
    openFolderDialog(null, {
      folders: this.packs,
      defaultParentId,
      onSave: async (nf) => {
        if (nf.parentId) this.collapsedPacks.delete(nf.parentId);
        await platform.gallerySavePacks([...this.packs, nf]);
        this._setView({ packId: nf.id });
        await this.refresh();
      },
    });
  }

  async _movePackStep(id, dir) {
    const next = moveTreeNodeStep(this.packs, id, dir);
    if (next === this.packs) return;
    await platform.gallerySavePacks(next);
    await this.refresh();
  }

  async _dropPack(dragId, targetId, position) {
    const next = reorderTreeNode(this.packs, dragId, targetId, position);
    if (next === this.packs) return;
    if (position === 'inside' && targetId) this.collapsedPacks.delete(targetId);
    await platform.gallerySavePacks(next);
    await this.refresh();
  }

  _packMenu(p, e) {
    const sibs = this.packs.filter((x) => (x.parentId || null) === (p.parentId || null));
    const idx = sibs.findIndex((x) => x.id === p.id);
    const items = [
      { icon: 'folderPlus', label: 'New subfolder', action: () => this._openNewPack(p.id) },
      { icon: 'edit', label: 'Edit pack', action: () => this._openEditPack(p) },
      '-',
    ];
    if (idx > 0) items.push({ icon: 'sortAsc', label: 'Move up', action: () => this._movePackStep(p.id, -1) });
    if (idx >= 0 && idx < sibs.length - 1) items.push({ icon: 'sortDesc', label: 'Move down', action: () => this._movePackStep(p.id, 1) });
    if (p.parentId) items.push({ icon: 'folder', label: 'Move to top level', action: () => this._dropPack(p.id, null, 'root_end') });
    items.push('-', {
      icon: 'trash',
      label: 'Delete pack',
      action: async () => {
        if (!(await confirmBox(`Delete pack "${p.name}"? Images will stay in your gallery without a pack.`, 'Delete'))) return;
        const next = this.packs.filter((x) => x.id !== p.id);
        await platform.gallerySavePacks(next);
        if (this.view.packId === p.id) this.view.packId = 'all';
        await this.refresh();
      },
    });
    contextMenu(e.clientX, e.clientY, items);
  }

  renderSidebar(v, counts, tagCounts) {
    this.sidebarEl.innerHTML = '';

    // Packs / Folders (hierarchical, collapsible, drag-and-drop reorderable & nestable)
    const packList = el('div', { class: 'lib-nav-list' });
    const clearDropCls = (node) => node.classList.remove('drop-over', 'drop-before', 'drop-after', 'drop-inside');
    const addPackRow = (id, name, icon, count, extra = {}) => {
      const active = v.packId === id;
      const cls = 'lib-nav-item'
        + (active ? ' on' : '')
        + (extra.actions ? ' folder-item' : '')
        + (extra.depth > 0 ? ' child-pack' : '');
      const row = el('div', {
        class: cls,
        draggable: extra.pack ? 'true' : undefined,
        style: extra.depth > 0 ? { paddingLeft: (10 + Math.min(4, extra.depth) * 16) + 'px' } : null,
        onclick: () => this._setView({ packId: id }),
        oncontextmenu: extra.pack ? (e) => { e.preventDefault(); this._packMenu(extra.pack, e); } : undefined,
      },
        extra.toggle || null,
        el('span', { class: 'lib-nav-ico', style: extra.color ? { color: extra.color } : null, html: iconSvg(icon, 16) }),
        el('span', { class: 'lib-nav-lbl', ...(extra.raw ? { 'data-notr': '' } : {}) }, name),
        extra.actions || null,
        el('span', { class: 'lib-nav-cnt', 'data-notr': '' }, String(count || 0)));

      if (extra.pack) {
        const p = extra.pack;
        row.addEventListener('dragstart', (e) => {
          e.stopPropagation();
          e.dataTransfer.setData('application/x-pr-pack', p.id);
          e.dataTransfer.effectAllowed = 'move';
          row.classList.add('dragging');
        });
        row.addEventListener('dragend', () => row.classList.remove('dragging'));
        row.addEventListener('dragover', (e) => {
          const types = e.dataTransfer?.types;
          if (types?.includes('application/x-pr-pack')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const r = row.getBoundingClientRect();
            const frac = (e.clientY - r.top) / Math.max(1, r.height);
            clearDropCls(row);
            if (frac < 0.28) row.classList.add('drop-before');
            else if (frac > 0.72) row.classList.add('drop-after');
            else row.classList.add('drop-inside');
          } else if (types?.includes('application/x-pr-gal-item')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            clearDropCls(row);
            row.classList.add('drop-over');
          }
        });
        row.addEventListener('dragleave', () => clearDropCls(row));
        row.addEventListener('drop', async (e) => {
          const dragPackId = e.dataTransfer?.getData('application/x-pr-pack');
          const dragItems = e.dataTransfer?.getData('application/x-pr-gal-item');
          const r = row.getBoundingClientRect();
          const frac = (e.clientY - r.top) / Math.max(1, r.height);
          clearDropCls(row);
          if (dragPackId) {
            e.preventDefault();
            e.stopPropagation();
            const pos = frac < 0.28 ? 'before' : (frac > 0.72 ? 'after' : 'inside');
            await this._dropPack(dragPackId, p.id, pos);
          } else if (dragItems) {
            e.preventDefault();
            e.stopPropagation();
            const ids = dragItems.split(',').filter(Boolean);
            if (ids.length) {
              await platform.galleryBatchMeta(ids, { packId: p.id });
              toast(`Moved to "${p.name}"`, 'info', 1800);
              await this.refresh();
            }
          }
        });
      } else if (id === 'all' || id === 'none') {
        row.addEventListener('dragover', (e) => {
          const types = e.dataTransfer?.types;
          if (types?.includes('application/x-pr-pack') || (id === 'none' && types?.includes('application/x-pr-gal-item'))) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            row.classList.add('drop-over');
          }
        });
        row.addEventListener('dragleave', () => clearDropCls(row));
        row.addEventListener('drop', async (e) => {
          clearDropCls(row);
          const dragPackId = e.dataTransfer?.getData('application/x-pr-pack');
          const dragItems = e.dataTransfer?.getData('application/x-pr-gal-item');
          if (dragPackId) {
            e.preventDefault();
            e.stopPropagation();
            await this._dropPack(dragPackId, null, 'root_end');
          } else if (id === 'none' && dragItems) {
            e.preventDefault();
            e.stopPropagation();
            const ids = dragItems.split(',').filter(Boolean);
            if (ids.length) {
              await platform.galleryBatchMeta(ids, { packId: null });
              toast('Moved to Unsorted', 'info', 1800);
              await this.refresh();
            }
          }
        });
      }
      packList.append(row);
    };

    addPackRow('all', 'All images', 'image', counts.pack.all);
    if (counts.pack.none > 0 || this.packs.length > 0) {
      addPackRow('none', 'Unsorted', 'folder', counts.pack.none);
    }

    const byParent = new Map();
    for (const p of this.packs) {
      const k = p.parentId || '';
      if (!byParent.has(k)) byParent.set(k, []);
      byParent.get(k).push(p);
    }
    const renderPackTree = (parentKey, depth) => {
      const list = byParent.get(parentKey) || [];
      for (const p of list) {
        const children = byParent.get(p.id) || [];
        const hasKids = children.length > 0;
        const collapsed = this.collapsedPacks.has(p.id);
        const toggle = hasKids
          ? el('button', {
              type: 'button',
              class: 'gal-pack-exp' + (collapsed ? ' collapsed' : ''),
              'data-tip': collapsed ? 'Expand' : 'Collapse',
              onclick: (e) => {
                e.stopPropagation();
                if (this.collapsedPacks.has(p.id)) this.collapsedPacks.delete(p.id);
                else this.collapsedPacks.add(p.id);
                this.renderSidebar(v, counts, tagCounts);
              },
            }, collapsed ? '▸' : '▾')
          : null;

        const actions = el('span', { class: 'gal-pack-acts' },
          el('button', {
            type: 'button', class: 'lib-folder-edit', 'data-tip': 'New subfolder', html: iconSvg('plus', 13),
            onclick: (e) => { e.stopPropagation(); this._openNewPack(p.id); },
          }),
          el('button', {
            type: 'button', class: 'lib-folder-edit', 'data-tip': 'Edit pack', html: iconSvg('edit', 13),
            onclick: (e) => { e.stopPropagation(); this._openEditPack(p); },
          }),
          el('button', {
            type: 'button', class: 'lib-folder-edit danger', 'data-tip': 'Delete pack', html: iconSvg('trash', 13),
            onclick: async (e) => {
              e.stopPropagation();
              if (!(await confirmBox(`Delete pack "${p.name}"? Images will stay in your gallery without a pack.`, 'Delete'))) return;
              const next = this.packs.filter((x) => x.id !== p.id);
              await platform.gallerySavePacks(next);
              if (this.view.packId === p.id) this.view.packId = 'all';
              await this.refresh();
            },
          }));
        addPackRow(p.id, p.name, p.icon || 'folder', counts.pack[p.id] || 0, {
          color: p.color,
          raw: true,
          actions,
          toggle,
          depth,
          pack: p,
        });
        if (hasKids && !collapsed) renderPackTree(p.id, depth + 1);
      }
    };
    renderPackTree('', 0);

    const packsSec = el('div', { class: 'lib-sb-sec' },
      el('div', { class: 'lib-sb-head' },
        el('span', {}, 'Image packs'),
        el('button', {
          type: 'button', class: 'lib-sb-add', 'data-tip': 'New pack', html: iconSvg('folderPlus', 15),
          onclick: () => this._openNewPack(null),
        })),
      packList);

    // Display & progress toggles
    const usedChk = el('input', {
      type: 'checkbox',
      checked: !!v.showUsed,
      onchange: () => this._setView({ showUsed: usedChk.checked }),
    });
    const namesChk = el('input', {
      type: 'checkbox',
      checked: !!getSettings().showGalleryNames,
      onchange: () => { setSettings({ showGalleryNames: namesChk.checked }); this.render(); },
    });
    const usedSec = el('div', { class: 'lib-sb-sec' },
      el('div', { class: 'lib-sb-head' }, el('span', {}, 'Display')),
      el('label', { class: 'check gal-used-toggle' },
        usedChk,
        el('span', {}, `Show already puzzled (${counts.usedCount})`)),
      el('label', { class: 'check gal-used-toggle' },
        namesChk,
        el('span', {}, 'Show names')));

    // Tags cloud
    const filteredTags = this.tagSearch
      ? tagCounts.filter((x) => x.tag.includes(this.tagSearch.toLowerCase()))
      : tagCounts;
    const tagBox = el('div', { class: 'lib-tag-cloud' });
    for (const { tag, count } of filteredTags.slice(0, 60)) {
      const isInc = v.includeTags.includes(tag);
      const isExc = v.excludeTags.includes(tag);
      const isMeta = tag.startsWith('meta:');
      tagBox.append(el('button', {
        type: 'button',
        class: 'lib-tag-pill' + (isInc ? ' inc' : isExc ? ' exc' : '') + (isMeta ? ' meta-tag' : ''),
        'data-notr': '',
        'data-tip': 'LMB - include / exclude · RMB - exclude',
        onclick: () => {
          let inc = [...v.includeTags], exc = [...v.excludeTags];
          if (isInc) inc = inc.filter((x) => x !== tag);
          else if (isExc) exc = exc.filter((x) => x !== tag);
          else inc.push(tag);
          this._setView({ includeTags: inc, excludeTags: exc });
        },
        oncontextmenu: (e) => {
          e.preventDefault();
          let inc = v.includeTags.filter((x) => x !== tag);
          let exc = [...v.excludeTags];
          if (isExc) exc = exc.filter((x) => x !== tag);
          else exc.push(tag);
          this._setView({ includeTags: inc, excludeTags: exc });
        },
      }, el('span', {}, tag), el('span', { class: 'lib-tag-cnt' }, String(count))));
    }
    if (!filteredTags.length) {
      tagBox.append(el('div', { class: 'lib-sb-empty' }, 'No tags yet. They come from file names, .txt files next to pictures and the tag search.'));
    }

    const tagSearchIn = el('input', {
      class: 'lib-tag-filter',
      value: this.tagSearch,
      placeholder: 'Filter tags…',
    });
    tagSearchIn.addEventListener('input', () => {
      this.tagSearch = tagSearchIn.value.trim();
      this.renderSidebar(v, counts, tagCounts);
      const inp = this.sidebarEl.querySelector('.lib-tag-filter');
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    });

    const tagsSec = el('div', { class: 'lib-sb-sec' },
      el('div', { class: 'lib-sb-head' },
        el('span', {}, 'Tags'),
        el('button', {
          type: 'button', class: 'lib-tag-mode' + (v.tagMode === 'or' ? ' or' : ''), 'data-tip': 'Toggle AND / OR tag match',
          onclick: () => this._setView({ tagMode: v.tagMode === 'and' ? 'or' : 'and' }),
        }, v.tagMode === 'and' ? 'AND' : 'OR')),
      tagCounts.length > 8 ? tagSearchIn : null,
      tagBox);

    this.sidebarEl.append(packsSec, usedSec, tagsSec);
  }

  renderActiveBar(v, shownCount) {
    const chips = [];
    if (v.packId === 'none') chips.push({ lbl: 'Unsorted', clear: () => this._setView({ packId: 'all' }) });
    else if (v.packId !== 'all') {
      const lbl = packDisplayPath(this.packs, v.packId);
      if (lbl) chips.push({ lbl, raw: true, clear: () => this._setView({ packId: 'all' }) });
    }
    for (const tag of v.includeTags) chips.push({ lbl: '+' + tag, raw: true, clear: () => this._setView({ includeTags: v.includeTags.filter((x) => x !== tag) }) });
    for (const tag of v.excludeTags) chips.push({ lbl: '-' + tag, raw: true, exc: true, clear: () => this._setView({ excludeTags: v.excludeTags.filter((x) => x !== tag) }) });
    if (v.search) chips.push({ lbl: `"${v.search}"`, raw: true, clear: () => { this.searchIn.value = ''; this._setView({ search: '' }); } });

    if (!chips.length) {
      this.activeBarEl.classList.add('hidden');
      return;
    }
    this.activeBarEl.classList.remove('hidden');
    this.activeBarEl.replaceChildren(
      el('div', { class: 'lib-active-chips' },
        ...chips.map((c) => el('span', { class: 'lib-chip' + (c.exc ? ' exc' : '') },
          el('span', c.raw ? { 'data-notr': '' } : {}, c.lbl),
          el('button', { type: 'button', class: 'lib-chip-x', onclick: c.clear }, '×')))),
      el('div', { class: 'lib-active-right' },
        el('span', { class: 'sp-muted' }, `${t('Shown')}: ${shownCount}`),
        el('button', {
          type: 'button', class: 'btn small ghost',
          onclick: () => {
            this.searchIn.value = '';
            this._setView({ packId: 'all', includeTags: [], excludeTags: [], search: '' });
          },
        }, 'Reset')),
    );
  }

  renderBatchBar(filtered) {
    if (!this.selectMode && this.selectedIds.size === 0) {
      this.batchBarEl.classList.add('hidden');
      return;
    }
    this.batchBarEl.classList.remove('hidden');
    const sel = filtered.filter((x) => this.selectedIds.has(x.id));
    const selIds = sel.map((x) => x.id);
    const untaggedSelCount = sel.filter(isItemUntagged).length;
    const tagBtnLabel = selIds.length > 1 && untaggedSelCount < selIds.length
      ? `${t('Find tags')} (${untaggedSelCount})`
      : t('Find tags');
    this.batchBarEl.replaceChildren(
      el('span', { class: 'lib-batch-cnt' }, `${t('Selected')}: ${selIds.length}`),
      el('button', {
        class: 'btn small',
        onclick: () => { for (const x of filtered) this.selectedIds.add(x.id); this.render(); },
      }, 'Select all'),
      el('button', {
        class: 'btn small',
        onclick: () => {
          this.selectedIds.clear();
          for (const x of filtered) if (isItemUntagged(x)) this.selectedIds.add(x.id);
          this.render();
        },
      }, 'Select untagged'),
      el('button', {
        class: 'btn small',
        onclick: () => { this.selectedIds.clear(); this.selectMode = false; this.render(); },
      }, 'Cancel'),
      el('div', { class: 'tb-spacer' }),
      el('button', {
        class: 'btn small primary',
        disabled: !sel.length,
        onclick: () => this.onCreateFromGallery?.(sel),
        html: iconSvg('shuffle', 14) + `<span>${t('Random puzzle')} (${sel.length})</span>`,
      }),
      el('button', {
        class: 'btn small',
        disabled: !selIds.length || (selIds.length > 1 && untaggedSelCount === 0),
        'data-tip': selIds.length > 1 ? 'Automatically skips items that already have tags' : 'Look the picture up by its file hash',
        onclick: () => this.runBooruLookup(selIds),
        html: iconSvg('tag', 14) + `<span data-notr>${tagBtnLabel}</span>`,
      }),
      el('button', {
        class: 'btn small',
        disabled: !selIds.length,
        onclick: () => this.openBatchMetaModal(selIds),
      }, 'Pack & tags'),
      el('button', {
        class: 'btn small danger',
        disabled: !selIds.length,
        onclick: async () => {
          if (!(await confirmBox(`Delete ${selIds.length} images from gallery?`, 'Delete'))) return;
          await platform.galleryDelete(selIds);
          this.selectedIds.clear();
          await this.refresh();
        },
      }, 'Delete'),
    );
  }

  renderGrid(v, filtered) {
    this.contentEl.innerHTML = '';
    if (!this.items.length) {
      this.contentEl.append(el('div', { class: 'gal-empty' },
        el('div', { class: 'gal-empty-ic', html: iconSvg('image', 44) }),
        el('div', { class: 'gal-empty-title' }, 'Your image gallery is empty'),
        el('div', { class: 'sp-muted' }, 'Drop a pack of images here, import a folder, or add files. Duplicates are skipped automatically via SHA-256.'),
        el('div', { class: 'row', style: { justifyContent: 'center', marginTop: '10px' } },
          el('button', { class: 'btn primary', onclick: () => this.importFolder(), html: iconSvg('folderPlus', 16) + '<span>Import folder as pack</span>' }),
          el('button', { class: 'btn', onclick: () => this.importFiles(), html: iconSvg('upload', 16) + '<span>Import image files</span>' })),
      ));
      return;
    }
    if (!filtered.length) {
      this.contentEl.append(el('div', { class: 'gal-empty' },
        el('div', { class: 'gal-empty-title' }, 'No images match the current filter'),
        !v.showUsed && this.lastCounts?.usedCount > 0
          ? el('button', { class: 'btn small', onclick: () => this._setView({ showUsed: true }) }, `Show already puzzled (${this.lastCounts.usedCount})`)
          : el('button', { class: 'btn small', onclick: () => { this.searchIn.value = ''; this._setView({ packId: 'all', includeTags: [], excludeTags: [], search: '' }); } }, 'Reset filters')));
      return;
    }

    const showNames = !!getSettings().showGalleryNames;
    const packMap = new Map(this.packs.map((p) => [p.id, p]));
    const grid = el('div', { class: 'gal-grid' });
    for (const item of filtered) {
      const selected = this.selectedIds.has(item.id);
      const blurred = item._vis === 'blur' && !this.revealedIds.has(item.id);
      const pack = item._packId ? packMap.get(item._packId) : null;
      const used = isGalleryItemUsed(item);
      const isVid = !!(item.isVideo || isVideoMime(item.mime));
      const rating = item.rating || 'sfw';
      const dimText = item.width && item.height ? `${item.width}×${item.height}` : '';
      const durText = isVid && item.duration ? `${Math.floor(item.duration / 60)}:${String(Math.floor(item.duration % 60)).padStart(2, '0')}` : '';

      const thumb = el('div', { class: 'gal-thumb' + (blurred ? ' blurred' : '') },
        item.thumbUrl
          ? el('img', { src: item.thumbUrl, alt: '', loading: 'lazy' })
          : (isVid ? el('div', { class: 'gal-vid-ph', html: iconSvg('film', 30) }) : null),
        blurred ? el('div', { class: 'gal-blur-veil' },
          el('span', { class: `rating-pill rating-${rating}` }, rating.toUpperCase()),
          el('button', {
            type: 'button', class: 'btn small',
            onclick: (e) => { e.stopPropagation(); this.revealedIds.add(item.id); this.render(); },
            html: iconSvg('eye', 14) + '<span>Show</span>',
          })) : null,
        el('div', { class: 'gal-badges' },
          isVid
            ? el('span', { class: 'gal-badge vid', 'data-notr': '' }, durText ? `VIDEO · ${durText}` : 'VIDEO')
            : (item.animated ? el('span', { class: 'gal-badge anim' }, 'ANIM') : null),
          item.usageState === 'completed'
            ? el('span', { class: 'gal-badge used' }, 'Completed')
            : (used ? el('span', { class: 'gal-badge active' }, 'In puzzles') : null),
          !blurred && rating !== 'sfw' ? el('span', { class: `gal-badge r-${rating}` }, rating.toUpperCase()) : null),
        this.selectMode || selected
          ? el('span', { class: 'gal-chk' + (selected ? ' on' : '') }, selected ? '✓' : '')
          : null,
        el('div', { class: 'gal-qacts' },
          el('button', {
            type: 'button', class: 'gal-qbtn primary', 'data-tip': 'Make puzzle',
            html: iconSvg('play', 14),
            onclick: (e) => { e.stopPropagation(); this.onCreateFromGallery?.([item]); },
          }),
          el('button', {
            type: 'button', class: 'gal-qbtn', 'data-tip': 'Find tags',
            html: iconSvg('tag', 14),
            onclick: (e) => { e.stopPropagation(); this.runBooruLookup([item.id]); },
          }),
          el('button', {
            type: 'button', class: 'gal-qbtn', 'data-tip': 'Properties',
            html: iconSvg('edit', 14),
            onclick: (e) => { e.stopPropagation(); this.openItemMetaModal(item); },
          }),
          el('button', {
            type: 'button', class: 'gal-qbtn danger', 'data-tip': 'Delete',
            html: iconSvg('trash', 14),
            onclick: async (e) => {
              e.stopPropagation();
              if (!(await confirmBox(`Delete "${item.name}" from gallery?`, 'Delete'))) return;
              await platform.galleryDelete([item.id]);
              await this.refresh();
            },
          })),
      );
      if (isVid && !item.thumbUrl) this._ensureVideoThumb(item, thumb);

      const tagsPreview = (item.tags || []).slice(0, 4);
      const hasInfo = showNames || !!pack || tagsPreview.length > 0;
      const tipTitle = [item.name, dimText, durText].filter(Boolean).join(' · ');
      const card = el('div', {
        class: 'gal-card' + (selected ? ' selected' : '') + (used ? ' is-used' : ''),
        draggable: 'true',
        title: tipTitle,
        ondragstart: (e) => {
          const ids = this.selectedIds.has(item.id) && this.selectedIds.size > 1 ? [...this.selectedIds] : [item.id];
          e.dataTransfer.setData('application/x-pr-gal-item', ids.join(','));
          e.dataTransfer.effectAllowed = 'move';
        },
        onclick: (e) => {
          if (this.selectMode || e.ctrlKey || e.metaKey || e.shiftKey) {
            if (!this.selectMode) this.selectMode = true;
            if (this.selectedIds.has(item.id)) this.selectedIds.delete(item.id);
            else this.selectedIds.add(item.id);
            this.render();
          } else {
            this.onCreateFromGallery?.([item]);
          }
        },
      },
        thumb,
        hasInfo
          ? el('div', { class: 'gal-info' },
              showNames ? el('div', { class: 'gal-name', 'data-notr': '', title: item.name }, item.name) : null,
              (pack || (showNames && dimText))
                ? el('div', { class: 'gal-meta' },
                    pack ? el('span', { class: 'gal-pack-pill', style: { '--pc': pack.color }, 'data-notr': '' }, pack.name) : null,
                    showNames && dimText ? el('span', { class: 'sp-muted', 'data-notr': '' }, dimText) : null)
                : null,
              tagsPreview.length
                ? el('div', { class: 'gal-tags' }, ...tagsPreview.map((tg) => el('span', { class: 'gal-tag' + (tg.startsWith('meta:') ? ' meta' : ''), 'data-notr': '' }, tg)))
                : null)
          : null);
      grid.append(card);
    }
    this.contentEl.append(grid);
  }

  openItemMetaModal(item) {
    const nameIn = el('input', { class: 'input', value: item.name || '', maxlength: 80 });
    const packSel = el('select', { class: 'input' },
      el('option', { value: '', selected: !item.packId }, 'Unsorted'),
      ...this._packSelectOptions(item.packId));
    const ratingPicker = createRatingPicker(item.rating || 'sfw');
    const suggested = collectGalleryTagCounts(this.items, this._effectiveView()).map((x) => x.tag);
    const tagEd = createTagEditor({ tags: item.tags || [], suggestedTags: suggested });
    let resetUsed = false;
    const usedRow = isGalleryItemUsed(item)
      ? el('label', { class: 'check' },
          el('input', { type: 'checkbox', onchange: (e) => { resetUsed = e.target.checked; } }),
          el('span', {}, 'Mark as not puzzled yet'))
      : null;

    const booruHintIn = el('input', {
      class: 'input',
      value: item.source || '',
      placeholder: 'https://safebooru.org/index.php?page=post&s=view&id=…',
    });

    modal({
      title: 'Image properties',
      width: 540,
      body: el('div', { class: 'settings' },
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Name'), nameIn),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Pack'), packSel),
        el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Content rating'), ratingPicker.root),
        el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Tags'), tagEd.root),
        el('label', { class: 'field' },
          el('span', { class: 'field-label' }, 'Link to the post this picture is from (optional)'),
          booruHintIn,
          el('div', { class: 'set-hint' }, 'Helps to find tags for pictures that were pasted from the clipboard')),
        usedRow,
        el('div', { class: 'sp-muted', 'data-notr': '' }, `MD5: ${item.md5} · ${item.width}×${item.height}`)),
      buttons: [
        { label: 'Find tags', onClick: () => { this.runBooruLookup([item.id], { hintUrl: booruHintIn.value.trim() }); } },
        { label: 'Cancel' },
        {
          label: 'Save', kind: 'primary',
          onClick: async () => {
            await platform.galleryUpdateMeta(item.id, {
              name: nameIn.value.trim() || item.name,
              packId: packSel.value || null,
              rating: ratingPicker.getValue(),
              tags: tagEd.commit(),
              resetUsed,
            });
            await this.refresh();
          },
        },
      ],
    });
  }

  openBatchMetaModal(ids) {
    const packSel = el('select', { class: 'input' },
      el('option', { value: '__keep__' }, '- keep unchanged -'),
      el('option', { value: '__none__' }, 'Unsorted'),
      ...this._packSelectOptions());
    const ratingSel = el('select', { class: 'input' },
      el('option', { value: '__keep__' }, '- keep unchanged -'),
      ...CONTENT_RATINGS.map((r) => el('option', { value: r.id }, r.name)));
    const suggested = collectGalleryTagCounts(this.items, this._effectiveView()).map((x) => x.tag);
    const addTagsEd = createTagEditor({ tags: [], suggestedTags: suggested });
    const remTagsEd = createTagEditor({ tags: [], suggestedTags: suggested });
    let resetUsed = false;

    modal({
      title: 'Batch edit gallery images',
      width: 520,
      body: el('div', { class: 'settings' },
        el('div', { class: 'set-hint', style: { marginBottom: '10px' } }, `${t('Selected')}: ${ids.length}`),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Pack'), packSel),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Content rating'), ratingSel),
        el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Add tags'), addTagsEd.root),
        el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Remove tags'), remTagsEd.root),
        el('label', { class: 'check' },
          el('input', { type: 'checkbox', onchange: (e) => { resetUsed = e.target.checked; } }),
          el('span', {}, 'Mark selected as not puzzled yet'))),
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Apply', kind: 'primary',
          onClick: async () => {
            const patch = {};
            if (packSel.value !== '__keep__') patch.packId = packSel.value === '__none__' ? null : packSel.value;
            if (ratingSel.value !== '__keep__') patch.rating = ratingSel.value;
            const addTags = addTagsEd.commit();
            const removeTags = remTagsEd.commit();
            if (addTags.length) patch.addTags = addTags;
            if (removeTags.length) patch.removeTags = removeTags;
            if (resetUsed) patch.resetUsed = true;
            if (Object.keys(patch).length) await platform.galleryBatchMeta(ids, patch);
            await this.refresh();
          },
        },
      ],
    });
  }
}
