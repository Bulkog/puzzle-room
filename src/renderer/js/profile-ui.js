// Интерфейс профилей, аватаров, кропа, достижений, косметики, календаря и друзей

import {
  RARITIES, ACH_CATEGORIES, AVATAR_PRESETS, AVATAR_MAP,
  FRAMES, FRAME_MAP, BANNERS, BANNER_MAP, TITLES, TITLE_MAP,
  ACHIEVEMENTS, ACH_MAP, MAX_SHOWCASE,
  levelFromXp, isUnlocked, dateKey, prevDateKey, calcStreak,
} from '../../shared/profile-logic.js';
import { parseJoinUrl } from '../../shared/room-logic.js';
import { platform } from './platform.js';
import {
  getProfile, getProfilesState, getAvatarUrl, onProfile,
  switchProfile, createProfile, deleteProfile, updateProfile, saveAvatar,
  isFriend, getFriend, addOrUpdateFriend, removeFriend, updateFriendMeta,
  getMyFriendCode, importFriendCode,
  getExportInfo, exportProfileToFile, pickImportProfile, importProfileFromToken,
} from './profile.js';
import { getSettings } from './settings.js';
import { el, modal, toast, confirmBox, fmtTime, fmtDate, PALETTE } from './ui.js';
import { iconSvg } from './icons.js';
import { t } from './i18n.js';

// ---------- Универсальный рендер аватара с рамкой ----------
export function renderAvatar(source, { size = 36, showLevel = false, className = '' } = {}) {
  const isProfile = source && 'xp' in source;
  const name = source?.name || 'Player';
  const color = source?.color || '#e9a84c';
  const frameId = FRAME_MAP[source?.frame] ? source.frame : 'none';
  const level = isProfile ? levelFromXp(source.xp).level : (source?.level || null);

  let customUrl = null;
  let presetId = null;
  if (isProfile) {
    if (source.avatar?.kind === 'custom') customUrl = source.avatarData || getAvatarUrl(source.id);
    presetId = source.avatar?.kind === 'preset' ? source.avatar.id : 'puzzle';
  } else if (source) {
    if (source.avatarData) customUrl = source.avatarData;
    if (source.avatarPreset && AVATAR_MAP[source.avatarPreset]) presetId = source.avatarPreset;
  }

  const inner = el('div', { class: 'p-avatar', style: { background: color } });
  if (customUrl) {
    inner.append(el('img', { src: customUrl, alt: '' }));
  } else if (presetId && AVATAR_MAP[presetId]) {
    inner.classList.add('preset');
    inner.style.background = AVATAR_MAP[presetId].bg || color;
    inner.innerHTML = AVATAR_MAP[presetId].svg;
  } else {
    inner.append(el('span', { class: 'p-avatar-letter', 'data-notr': '' }, name.slice(0, 1).toUpperCase()));
  }

  const wrap = el('div', {
    class: `p-avatar-wrap frame-${frameId}${className ? ' ' + className : ''}`,
    style: { '--av-size': size + 'px' },
  }, inner);

  if (showLevel && level) {
    wrap.append(el('span', { class: 'p-avatar-lv', 'data-notr': '' }, String(level)));
  }
  return wrap;
}

// Хелпер отрисовки условия разблокировки с корректным переводом всех частей
function renderUnlockReq(item) {
  if (!item?.unlock) return null;
  if (item.unlock.type === 'level') return el('span', { class: 'p-lock-req' }, `Level ${item.unlock.value}`);
  if (item.unlock.type === 'ach') {
    const a = ACH_MAP[item.unlock.value];
    return el('span', { class: 'p-lock-req' },
      el('span', {}, 'Achievement: '),
      el('span', {}, a ? a.name : item.unlock.value));
  }
  return null;
}

// ---------- Витрина достижений (до 3 значков) ----------
function renderShowcaseBadges(ids, { editable = false, onEdit = null } = {}) {
  const wrap = el('div', { class: 'p-showcase' });
  const list = (ids || []).filter((id) => ACH_MAP[id]).slice(0, MAX_SHOWCASE);
  for (let i = 0; i < MAX_SHOWCASE; i++) {
    const id = list[i];
    if (id) {
      const a = ACH_MAP[id];
      const rar = RARITIES[a.rarity] || RARITIES.common;
      const badge = el('div', {
        class: `p-badge rar-${rar.id}${editable ? ' editable' : ''}`,
        style: { '--rar': rar.color },
        'data-tip': `${t(a.name)} - ${t(a.desc)}`,
        onclick: editable ? () => onEdit?.(i) : null,
      },
        el('span', { class: 'p-badge-ic', html: iconSvg(a.icon || 'trophy', 16) }),
        el('span', { class: 'p-badge-name' }, a.name));
      wrap.append(badge);
    } else if (editable) {
      wrap.append(el('button', {
        class: 'p-badge empty',
        onclick: () => onEdit?.(i),
      }, el('span', { html: iconSvg('plus', 14) }), el('span', {}, 'Showcase')));
    }
  }
  return wrap;
}

// ---------- Календарь активности (16 недель) ----------
function renderCalendar(daily = {}) {
  const WEEKS = 16;
  const now = new Date();
  // Выравниваем правый столбец до воскресенья текущей недели
  const dow = (now.getDay() + 6) % 7; // 0 = Пн .. 6 = Вс
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (6 - dow));
  const totalDays = WEEKS * 7;
  const cells = [];
  const todayKey = dateKey(now.getTime());

  let curDate = new Date(end.getTime());
  for (let i = totalDays - 1; i >= 0; i--) {
    const k = dateKey(curDate.getTime());
    const d = daily[k];
    const snaps = d?.snaps || 0;
    const puzzles = d?.puzzles || 0;
    const mins = Math.floor((d?.activeMs || 0) / 60000);
    const score = snaps + puzzles * 40 + mins * 2;
    const lvl = score === 0 ? 0 : score < 25 ? 1 : score < 90 ? 2 : score < 240 ? 3 : 4;
    const future = k > todayKey;
    cells[i] = { key: k, snaps, puzzles, mins, lvl, future };
    curDate.setDate(curDate.getDate() - 1);
  }

  const grid = el('div', { class: 'cal-grid' });
  for (let w = 0; w < WEEKS; w++) {
    const col = el('div', { class: 'cal-col' });
    for (let r = 0; r < 7; r++) {
      const c = cells[w * 7 + r];
      const tip = c.future ? '' : c.lvl === 0
        ? `${c.key} · ${t('No activity')}`
        : `${c.key} · ${t('Joins')}: ${c.snaps}, ${t('Puzzles')}: ${c.puzzles}, ${c.mins} ${t('min')}`;
      col.append(el('div', {
        class: `cal-cell lv-${c.future ? 'f' : c.lvl}${c.key === todayKey ? ' today' : ''}`,
        'data-tip': tip || null,
      }));
    }
    grid.append(col);
  }

  const streak = calcStreak(daily, todayKey);
  const daysLabels = ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'];
  const body = el('div', { class: 'cal-wrap' },
    el('div', { class: 'cal-head' },
      el('span', { class: 'cal-title' }, el('span', { html: iconSvg('calendar', 15) }), el('span', {}, '16-week activity')),
      el('span', { class: 'cal-streaks' },
        el('span', {}, `Streak: ${streak.current} d`),
        el('span', { class: 'sp-muted' }, ' · '),
        el('span', {}, `Best: ${Math.max(streak.best, streak.current)} d`))),
    el('div', { class: 'cal-body' },
      el('div', { class: 'cal-days' }, ...daysLabels.map((l) => el('span', {}, l))),
      grid),
    el('div', { class: 'cal-legend' },
      el('span', { class: 'sp-muted' }, 'Less'),
      ...[0, 1, 2, 3, 4].map((n) => el('span', { class: `cal-cell lv-${n}` })),
      el('span', { class: 'sp-muted' }, 'More')),
  );
  return body;
}

// ---------- Диалог кропа загруженного аватара ----------
export function openAvatarCropper(file) {
  return new Promise((resolve) => {
    let result = null;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const SIZE = 280;
      const canvas = el('canvas', { width: SIZE, height: SIZE, class: 'crop-canvas' });
      const ctx = canvas.getContext('2d');
      const baseScale = Math.max(SIZE / img.width, SIZE / img.height);
      let zoom = 1;
      let ox = 0, oy = 0;
      let drag = null;

      const clamp = () => {
        const sc = baseScale * zoom;
        const maxX = Math.max(0, (img.width * sc - SIZE) / 2);
        const maxY = Math.max(0, (img.height * sc - SIZE) / 2);
        ox = Math.max(-maxX, Math.min(maxX, ox));
        oy = Math.max(-maxY, Math.min(maxY, oy));
      };

      const draw = () => {
        clamp();
        const sc = baseScale * zoom;
        ctx.clearRect(0, 0, SIZE, SIZE);
        ctx.save();
        ctx.drawImage(img, (SIZE - img.width * sc) / 2 + ox, (SIZE - img.height * sc) / 2 + oy, img.width * sc, img.height * sc);
        // Затемнение вне круга
        ctx.fillStyle = 'rgba(0,0,0,0.52)';
        ctx.beginPath();
        ctx.rect(0, 0, SIZE, SIZE);
        ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 4, 0, Math.PI * 2, true);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.65)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      };

      canvas.addEventListener('pointerdown', (e) => {
        drag = { x: e.clientX, y: e.clientY, ox, oy };
        canvas.setPointerCapture(e.pointerId);
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!drag) return;
        ox = drag.ox + (e.clientX - drag.x);
        oy = drag.oy + (e.clientY - drag.y);
        draw();
      });
      canvas.addEventListener('pointerup', () => { drag = null; });

      const slider = el('input', { type: 'range', min: 1, max: 3, step: 0.02, value: 1 });
      slider.addEventListener('input', () => { zoom = +slider.value; draw(); });

      const save = () => {
        const out = document.createElement('canvas');
        out.width = 256; out.height = 256;
        const octx = out.getContext('2d');
        octx.imageSmoothingQuality = 'high';
        const k = 256 / SIZE;
        const sc = baseScale * zoom * k;
        octx.drawImage(img, (256 - img.width * sc) / 2 + ox * k, (256 - img.height * sc) / 2 + oy * k, img.width * sc, img.height * sc);
        let dataUrl = out.toDataURL('image/webp', 0.86);
        if (!dataUrl.startsWith('data:image/webp')) dataUrl = out.toDataURL('image/jpeg', 0.88);
        result = dataUrl;
      };

      draw();
      modal({
        title: 'Crop avatar',
        width: 360,
        body: el('div', { class: 'crop-dlg' },
          canvas,
          el('div', { class: 'sp-muted' }, 'Drag the image and adjust the zoom'),
          el('div', { class: 'row crop-zoom' }, el('span', {}, 'Zoom'), slider)),
        buttons: [
          { label: 'Cancel' },
          { label: 'Save', kind: 'primary', onClick: save },
        ],
        onClose: () => {
          URL.revokeObjectURL(url);
          resolve(result);
        },
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      toast('Couldn\'t read the image', 'error');
      resolve(null);
    };
    img.src = url;
  });
}

// ---------- Выбор достижения для витрины ----------
function openShowcasePicker(profile, client, onDone) {
  const unlockedIds = Object.keys(profile.achievements || {}).filter((id) => ACH_MAP[id]);
  let selected = [...(profile.showcase || [])].filter((id) => profile.achievements?.[id]).slice(0, MAX_SHOWCASE);
  const grid = el('div', { class: 'sc-pick-grid' });

  const render = () => {
    grid.innerHTML = '';
    if (!unlockedIds.length) {
      grid.append(el('div', { class: 'sp-muted' }, 'No unlocked achievements yet - play puzzles to unlock badges for your showcase.'));
      return;
    }
    for (const id of unlockedIds) {
      const a = ACH_MAP[id];
      const rar = RARITIES[a.rarity] || RARITIES.common;
      const on = selected.includes(id);
      grid.append(el('button', {
        class: `sc-pick-item rar-${rar.id}${on ? ' on' : ''}`,
        style: { '--rar': rar.color },
        onclick: () => {
          if (on) selected = selected.filter((x) => x !== id);
          else {
            if (selected.length >= MAX_SHOWCASE) selected.shift();
            selected.push(id);
          }
          render();
        },
      },
        el('span', { class: 'p-badge-ic', html: iconSvg(a.icon || 'trophy', 18) }),
        el('div', { class: 'sc-pick-info' },
          el('div', { class: 'sc-pick-name' }, a.name),
          el('div', { class: 'sp-muted' }, a.desc)),
        on ? el('span', { class: 'sc-pick-chk', html: iconSvg('check', 16) }) : null));
    }
  };
  render();

  modal({
    title: 'Achievement showcase',
    width: 540,
    body: el('div', {},
      el('p', { class: 'sp-muted' }, 'Pick up to 3 unlocked achievements - they\'ll appear on your card and to friends in the room.'),
      grid),
    buttons: [
      { label: 'Cancel' },
      { label: 'Save', kind: 'primary', onClick: async () => { await updateProfile({ showcase: selected }, { client }); onDone?.(); } },
    ],
  });
}

// ---------- Главное 5-вкладочное окно профиля ----------
export function openProfileModal({ initialTab = 'overview', onJoin = null, onSwitch = null, game = null } = {}) {
  const client = game?.client || null;
  let activeTab = initialTab;
  let achCat = 'all';
  let achFilter = 'all'; // all | done | todo

  const pane = el('div', { class: 'set-pane prof-pane' });
  const nav = el('div', { class: 'set-nav' });
  const tabs = [
    ['overview', 'user', 'Overview'],
    ['achievements', 'trophy', 'Achievements'],
    ['customize', 'palette', 'Appearance'],
    ['friends', 'users', 'Friends'],
    ['profiles', 'switchUser', 'Profiles'],
  ];

  const renderNav = () => {
    nav.innerHTML = '';
    const p = getProfile();
    for (const [id, ic, label] of tabs) {
      let badge = null;
      if (id === 'achievements' && p) badge = `${Object.keys(p.achievements || {}).length}/${ACHIEVEMENTS.length}`;
      if (id === 'friends' && p && p.friends.length) badge = String(p.friends.length);
      if (id === 'profiles') {
        const st = getProfilesState();
        if (st?.profiles?.length > 1) badge = String(st.profiles.length);
      }
      nav.append(el('button', {
        class: 'set-tab' + (activeTab === id ? ' on' : ''),
        onclick: () => { activeTab = id; renderNav(); renderPane(); },
      },
        el('span', { html: iconSvg(ic, 16) }),
        el('div', { class: 'prof-tab-lbl' }, label),
        badge ? el('span', { class: 'prof-tab-cnt', 'data-notr': '' }, badge) : null));
    }
  };

  const renderOverview = (p) => {
    const lv = levelFromXp(p.xp);
    const banner = BANNER_MAP[p.banner] || BANNERS[0];
    const titleObj = TITLE_MAP[p.title] || TITLES[0];
    const unlockedCount = Object.keys(p.achievements || {}).length;
    const streak = calcStreak(p.stats.daily);

    const hero = el('div', { class: 'prof-banner', style: { backgroundImage: banner.css } },
      renderAvatar(p, { size: 84, showLevel: true }),
      el('div', { class: 'prof-hero-info' },
        el('div', { class: 'prof-hero-row' },
          el('div', { class: 'prof-name', 'data-notr': '' }, p.name),
          el('span', { class: 'prof-title-pill' }, titleObj.name)),
        p.bio ? el('div', { class: 'prof-bio', 'data-notr': '' }, p.bio) : null,
        el('div', { class: 'prof-xp-box' },
          el('div', { class: 'prof-xp-top' },
            el('span', {}, `Level ${lv.level}`),
            el('span', { class: 'sp-muted', 'data-notr': '' }, `${lv.current} / ${lv.needed} XP`)),
          el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: Math.round(lv.progress * 100) + '%' } })))),
    );

    const showcaseBlock = el('div', { class: 'prof-section' },
      el('div', { class: 'prof-sec-head' },
        el('span', { class: 'set-section-title' }, 'Achievement showcase'),
        el('button', { class: 'btn small', onclick: () => openShowcasePicker(p, client, () => renderPane()) }, 'Choose')),
      renderShowcaseBadges(p.showcase, { editable: true, onEdit: () => openShowcasePicker(p, client, () => renderPane()) }),
    );

    const statsGrid = el('div', { class: 'prof-stats-grid' },
      statCard('Puzzles completed', String(p.stats.puzzlesCompleted || 0)),
      statCard('Snaps', (p.stats.snaps || 0).toLocaleString('ru-RU')),
      statCard('Table time', fmtTime(p.stats.activeMs || 0)),
      statCard('Achievements', `${unlockedCount} / ${ACHIEVEMENTS.length}`),
      statCard('Day streak', `${streak.current} d`),
      statCard('Friends', String(p.friends.length)),
    );

    // Ближайшие достижения
    const near = ACHIEVEMENTS
      .filter((a) => !p.achievements?.[a.id] && !a.secret && a.progress)
      .map((a) => {
        const [cur, target] = a.progress(p);
        return { a, cur, target, pct: target ? cur / target : 0 };
      })
      .filter((x) => x.pct > 0 && x.pct < 1)
      .sort((x, y) => y.pct - x.pct)
      .slice(0, 3);

    const nearBlock = near.length ? el('div', { class: 'prof-section' },
      el('div', { class: 'set-section-title' }, 'Closest achievements'),
      el('div', { class: 'prof-near-list' }, ...near.map(({ a, cur, target, pct }) => {
        const rar = RARITIES[a.rarity] || RARITIES.common;
        return el('div', { class: `prof-near-item rar-${rar.id}`, style: { '--rar': rar.color } },
          el('div', { class: 'ach-ic', html: iconSvg(a.icon || 'trophy', 18) }),
          el('div', { class: 'prof-near-mid' },
            el('div', { class: 'prof-near-top' },
              el('span', { class: 'ach-name' }, a.name),
              el('span', { class: 'sp-muted', 'data-notr': '' }, `${cur} / ${target}`)),
            el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: Math.round(pct * 100) + '%' } }))),
        );
      })),
    ) : null;

    pane.replaceChildren(hero, showcaseBlock, statsGrid, renderCalendar(p.stats.daily), nearBlock || '');
  };

  const statCard = (label, val) => el('div', { class: 'prof-stat-card' },
    el('div', { class: 'prof-stat-val' }, val),
    el('div', { class: 'prof-stat-lbl' }, label));

  const renderAchievements = (p) => {
    const unlockedMap = p.achievements || {};
    const unlockedCount = Object.keys(unlockedMap).length;
    const totalXpFromAch = Object.keys(unlockedMap).reduce((s, id) => s + (RARITIES[ACH_MAP[id]?.rarity]?.xp || 0), 0);

    const head = el('div', { class: 'ach-summary' },
      el('div', { class: 'ach-sum-top' },
        el('div', { class: 'ach-sum-main' }, `Unlocked ${unlockedCount} of ${ACHIEVEMENTS.length}`),
        el('div', { class: 'sp-muted', 'data-notr': '' }, `${totalXpFromAch} XP`)),
      el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: Math.round((unlockedCount / ACHIEVEMENTS.length) * 100) + '%' } })),
    );

    const catBar = el('div', { class: 'ach-cats' },
      ...ACH_CATEGORIES.map((c) => el('button', {
        class: 'chip' + (achCat === c.id ? ' on' : ''),
        onclick: () => { achCat = c.id; renderPane(); },
      }, c.name)));

    const filterSeg = el('div', { class: 'seg' },
      ...[['all', 'All'], ['done', 'Unlocked'], ['todo', 'In progress']].map(([id, lbl]) => el('button', {
        class: 'seg-btn' + (achFilter === id ? ' on' : ''),
        onclick: () => { achFilter = id; renderPane(); },
      }, lbl)));

    const items = ACHIEVEMENTS.filter((a) => {
      if (achCat !== 'all' && a.cat !== achCat) return false;
      const done = !!unlockedMap[a.id];
      if (achFilter === 'done' && !done) return false;
      if (achFilter === 'todo' && done) return false;
      return true;
    });

    // Сортируем: сначала полученные (от новых), потом незавершённые с прогрессом
    items.sort((a, b) => {
      const da = unlockedMap[a.id] || 0, db = unlockedMap[b.id] || 0;
      if (da && db) return db - da;
      if (da !== db) return da ? -1 : 1;
      const pa = a.progress ? a.progress(p)[0] / (a.progress(p)[1] || 1) : 0;
      const pb = b.progress ? b.progress(p)[0] / (b.progress(p)[1] || 1) : 0;
      return pb - pa;
    });

    const list = el('div', { class: 'ach-grid' });
    for (const a of items) {
      const doneAt = unlockedMap[a.id];
      const rar = RARITIES[a.rarity] || RARITIES.common;
      const hidden = a.secret && !doneAt;
      const inShowcase = (p.showcase || []).includes(a.id);
      const prog = !doneAt && !hidden && a.progress ? a.progress(p) : null;

      const card = el('div', {
        class: `ach-card rar-${rar.id}${doneAt ? ' done' : ' locked'}`,
        style: { '--rar': rar.color },
      },
        el('div', { class: 'ach-ic', html: iconSvg(hidden ? 'lock' : (a.icon || 'trophy'), 20) }),
        el('div', { class: 'ach-body' },
          el('div', { class: 'ach-top' },
            el('div', { class: 'ach-name' }, hidden ? '???' : a.name),
            el('span', { class: 'ach-rar' }, rar.name),
            el('span', { class: 'ach-xp', 'data-notr': '' }, `+${rar.xp} XP`)),
          el('div', { class: 'ach-desc' }, hidden ? 'Secret achievement - discover it while playing' : a.desc),
          doneAt
            ? el('div', { class: 'ach-foot' },
                el('span', { class: 'sp-muted', 'data-notr': '' }, fmtDate(doneAt)),
                el('button', {
                  class: 'mini ach-pin' + (inShowcase ? ' on' : ''),
                  'data-tip': inShowcase ? 'Remove from showcase' : 'Pin to showcase',
                  html: iconSvg('star', 14),
                  onclick: async () => {
                    let next = [...(p.showcase || [])];
                    if (inShowcase) next = next.filter((x) => x !== a.id);
                    else {
                      if (next.length >= MAX_SHOWCASE) next.shift();
                      next.push(a.id);
                    }
                    await updateProfile({ showcase: next }, { client });
                    renderPane();
                  },
                }))
            : prog
              ? el('div', { class: 'ach-prog' },
                  el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: Math.min(100, Math.round((prog[0] / (prog[1] || 1)) * 100)) + '%' } })),
                  el('span', { class: 'sp-muted', 'data-notr': '' }, `${prog[0]} / ${prog[1]}`))
              : null,
        ),
      );
      list.append(card);
    }

    pane.replaceChildren(
      head,
      el('div', { class: 'ach-toolbar' }, catBar, filterSeg),
      list.children.length ? list : el('div', { class: 'sp-muted center', style: { padding: '32px' } }, 'No achievements match this filter'),
    );
  };

  const renderCustomize = (p) => {
    const nameIn = el('input', { class: 'input', value: p.name, maxlength: 24 });
    nameIn.addEventListener('change', () => {
      const v = nameIn.value.trim().slice(0, 24);
      if (v) updateProfile({ name: v }, { client });
    });

    const bioIn = el('input', { class: 'input', value: p.bio || '', maxlength: 120, placeholder: 'Short line on your card…' });
    bioIn.addEventListener('change', () => {
      updateProfile({ bio: bioIn.value.trim().slice(0, 120) }, { client });
    });

    const sw = el('div', { class: 'swatches' });
    const renderSw = () => {
      sw.innerHTML = '';
      for (const c of PALETTE.slice(0, 10)) {
        sw.append(el('button', {
          class: 'swatch' + (p.color === c ? ' on' : ''),
          style: { background: c },
          onclick: async () => { await updateProfile({ color: c }, { client }); renderPane(); },
        }));
      }
      const custom = el('input', { type: 'color', value: p.color || '#e9a84c' });
      custom.addEventListener('change', async () => { await updateProfile({ color: custom.value }, { client }); renderPane(); });
      sw.append(el('label', { class: 'swatch custom', title: 'Custom colour' }, custom));
    };
    renderSw();

    // Загрузка пользовательского аватара
    const fileIn = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', style: { display: 'none' } });
    fileIn.addEventListener('change', async () => {
      const f = fileIn.files?.[0];
      fileIn.value = '';
      if (!f) return;
      const cropped = await openAvatarCropper(f);
      if (cropped) {
        await saveAvatar(cropped, { client });
        toast('Avatar updated', 'info', 2000);
        renderPane();
      }
    });

    const avatarRow = el('div', { class: 'cust-av-head' },
      renderAvatar(p, { size: 68, showLevel: true }),
      el('div', { class: 'cust-av-actions' },
        el('div', { class: 'row' },
          el('button', { class: 'btn primary small', html: iconSvg('upload', 15) + '<span>Upload photo</span>', onclick: () => fileIn.click() }),
          p.avatar?.kind === 'custom'
            ? el('button', { class: 'btn small', onclick: async () => { await saveAvatar(null, { client }); renderPane(); } }, 'Remove photo')
            : null),
        el('div', { class: 'sp-muted' }, 'Upload your own image or pick an emblem below')),
      fileIn,
    );

    const presetGrid = el('div', { class: 'preset-grid' },
      ...AVATAR_PRESETS.map((a) => {
        const active = p.avatar?.kind === 'preset' && p.avatar.id === a.id;
        return el('button', {
          class: 'preset-btn' + (active ? ' on' : ''),
          'data-tip': t(a.name),
          onclick: async () => { await updateProfile({ avatar: { kind: 'preset', id: a.id } }, { client }); renderPane(); },
        }, el('div', { class: 'p-avatar preset', style: { background: a.bg || p.color }, html: a.svg }));
      }));

    // Рамки
    const frameGrid = el('div', { class: 'frame-grid' },
      ...FRAMES.map((f) => {
        const ok = isUnlocked(f, p);
        const on = p.frame === f.id;
        return el('button', {
          class: 'cos-card' + (on ? ' on' : '') + (ok ? '' : ' locked'),
          disabled: !ok,
          onclick: async () => { if (!ok) return; await updateProfile({ frame: f.id }, { client }); renderPane(); },
        },
          renderAvatar({ ...p, frame: f.id }, { size: 46 }),
          el('div', { class: 'cos-name' }, f.name),
          ok ? null : el('div', { class: 'cos-lock' }, el('span', { html: iconSvg('lock', 12) }), renderUnlockReq(f)));
      }));

    // Баннеры
    const bannerGrid = el('div', { class: 'banner-grid' },
      ...BANNERS.map((b) => {
        const ok = isUnlocked(b, p);
        const on = p.banner === b.id;
        return el('button', {
          class: 'banner-card' + (on ? ' on' : '') + (ok ? '' : ' locked'),
          disabled: !ok,
          onclick: async () => { if (!ok) return; await updateProfile({ banner: b.id }, { client }); renderPane(); },
        },
          el('div', { class: 'banner-prev', style: { backgroundImage: b.css } }),
          el('div', { class: 'cos-name' }, b.name),
          ok ? null : el('div', { class: 'cos-lock' }, el('span', { html: iconSvg('lock', 12) }), renderUnlockReq(b)));
      }));

    // Титулы
    const titleGrid = el('div', { class: 'title-grid' },
      ...TITLES.map((ti) => {
        const ok = isUnlocked(ti, p);
        const on = p.title === ti.id;
        return el('button', {
          class: 'title-chip' + (on ? ' on' : '') + (ok ? '' : ' locked'),
          disabled: !ok,
          onclick: async () => { if (!ok) return; await updateProfile({ title: ti.id }, { client }); renderPane(); },
        },
          el('span', { class: 'title-chip-name' }, ti.name),
          ok ? null : el('span', { class: 'cos-lock' }, el('span', { html: iconSvg('lock', 11) }), renderUnlockReq(ti)));
      }));

    pane.replaceChildren(
      el('div', { class: 'set-section' },
        el('div', { class: 'set-section-title' }, 'Basic info'),
        el('div', { class: 'cust-form' },
          el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Player name'), nameIn),
          el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Bio'), bioIn),
          el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Colour'), sw))),
      el('div', { class: 'set-section' },
        el('div', { class: 'set-section-title' }, 'Avatar'),
        avatarRow,
        presetGrid),
      el('div', { class: 'set-section' },
        el('div', { class: 'set-section-title' }, 'Avatar frame'),
        frameGrid),
      el('div', { class: 'set-section' },
        el('div', { class: 'set-section-title' }, 'Profile banner'),
        bannerGrid),
      el('div', { class: 'set-section' },
        el('div', { class: 'set-section-title' }, 'Title'),
        titleGrid),
    );
  };

  const renderFriends = (p) => {
    const myAddrIn = el('input', {
      class: 'input',
      placeholder: 'Optional: your static IP:port (e.g. Radmin)',
      value: '',
    });
    const codeEl = el('code', { class: 'friend-code-val', 'data-notr': '' }, getMyFriendCode(''));
    myAddrIn.addEventListener('input', () => {
      codeEl.textContent = getMyFriendCode(myAddrIn.value.trim());
    });

    const copyBtn = el('button', {
      class: 'btn primary small',
      onclick: () => {
        platform.copy(codeEl.textContent);
        toast('Card code copied', 'info', 2000);
      },
    }, 'Copy code');

    const importIn = el('input', { class: 'input', placeholder: 'Paste card code (PR1:…)' });
    const doImport = async () => {
      const val = importIn.value.trim();
      if (!val) return;
      const res = await importFriendCode(val);
      if (!res.ok) { toast(res.error, 'error', 3000); return; }
      importIn.value = '';
      toast(res.added ? `${res.friend.name} added as a friend` : `${res.friend.name}'s card updated`, 'info', 2500);
      renderNav();
      renderPane();
    };
    importIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') doImport(); });

    const friendsList = el('div', { class: 'friends-list' });
    if (!p.friends.length) {
      friendsList.append(el('div', { class: 'friends-empty' },
        el('div', { html: iconSvg('users', 32) }),
        el('div', {}, 'Your friends list is empty'),
        el('div', { class: 'sp-muted' }, 'Share your card code above or click a player in a multiplayer room to add them as a friend.')));
    } else {
      const sorted = [...p.friends].sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
      for (const f of sorted) {
        const banner = BANNER_MAP[f.banner] || BANNERS[0];
        const titleObj = TITLE_MAP[f.title] || TITLES[0];
        const canConnect = !!(f.lastAddress && onJoin && !game);

        friendsList.append(el('div', { class: 'friend-card' },
          el('div', { class: 'friend-head', style: { backgroundImage: banner.css } },
            renderAvatar(f, { size: 52, showLevel: true }),
            el('div', { class: 'friend-head-info' },
              el('div', { class: 'friend-name-row' },
                el('span', { class: 'friend-name', 'data-notr': '' }, f.name),
                el('span', { class: 'prof-title-pill' }, titleObj.name)),
              f.bio ? el('div', { class: 'friend-bio', 'data-notr': '' }, f.bio) : null,
              f.note ? el('div', { class: 'friend-note', 'data-notr': '' }, '📝 ' + f.note) : null)),
          el('div', { class: 'friend-body' },
            f.showcase?.length ? renderShowcaseBadges(f.showcase) : null,
            el('div', { class: 'friend-stats' },
              el('span', {}, `Puzzles: ${f.stats?.puzzles || 0}`),
              el('span', {}, `Achievements: ${f.stats?.achievements || 0}`),
              f.coopSessions ? el('span', { class: 'friend-coop' }, `Together: ${f.coopSessions} games · ${f.coopPuzzles || 0} puzzles`) : null),
            el('div', { class: 'friend-actions' },
              canConnect ? el('button', {
                class: 'btn primary small',
                html: iconSvg('wifi', 14) + '<span>Connect</span>',
                onclick: () => {
                  const url = parseJoinUrl(f.lastAddress, getSettings().lastPort || 47800);
                  if (!url) { toast('Invalid saved address', 'error'); return; }
                  m.close();
                  onJoin(url, f.lastAddress);
                },
              }) : null,
              el('button', {
                class: 'btn small',
                onclick: () => openEditFriendDialog(f, () => renderPane()),
              }, 'Note & address'),
              el('button', {
                class: 'btn small danger',
                onclick: async () => {
                  if (await confirmBox(`Remove ${f.name} from friends?`, 'Delete')) {
                    await removeFriend(f.uid);
                    renderNav();
                    renderPane();
                  }
                },
              }, 'Delete')))));
      }
    }

    pane.replaceChildren(
      el('div', { class: 'set-section' },
        el('div', { class: 'set-section-title' }, 'Your card'),
        el('p', { class: 'sp-muted' }, 'Share this code with a friend - they can add you with no accounts or servers. Cards update automatically when you play together.'),
        el('div', { class: 'friend-code-row' }, codeEl, copyBtn),
        myAddrIn),
      el('div', { class: 'set-section' },
        el('div', { class: 'set-section-title' }, 'Add friend by code'),
        el('div', { class: 'row' },
          el('div', { style: { flex: '1', minWidth: '220px' } }, importIn),
          el('button', { class: 'btn primary', onclick: doImport }, 'Add'))),
      el('div', { class: 'set-section' },
        el('div', { class: 'set-section-title' }, `My friends (${p.friends.length})`),
        friendsList),
    );
  };

  const renderProfiles = () => {
    const st = getProfilesState();
    const list = st?.profiles || [];
    const inGame = !!game;

    const cards = el('div', { class: 'profiles-grid' });
    for (const pr of list) {
      const active = pr.id === st.activeId;
      const lv = levelFromXp(pr.xp);
      const banner = BANNER_MAP[pr.banner] || BANNERS[0];
      const titleObj = TITLE_MAP[pr.title] || TITLES[0];
      const achCnt = Object.keys(pr.achievements || {}).length;

      cards.append(el('div', { class: 'prof-switch-card' + (active ? ' active' : '') },
        el('div', { class: 'prof-switch-banner', style: { backgroundImage: banner.css } },
          renderAvatar(pr, { size: 54, showLevel: true }),
          el('div', { class: 'prof-switch-info' },
            el('div', { class: 'prof-switch-name', 'data-notr': '' }, pr.name),
            el('div', { class: 'prof-title-pill' }, titleObj.name)),
          active ? el('span', { class: 'prof-active-tag' }, 'Active') : null),
        el('div', { class: 'prof-switch-foot' },
          el('div', { class: 'sp-muted' }, `Level ${lv.level} · Puzzles: ${pr.stats?.puzzlesCompleted || 0} · Achievements: ${achCnt}`),
          el('div', { class: 'row' },
            platform.caps.profileArchive ? el('button', {
              class: 'btn small',
              html: iconSvg('upload', 14) + '<span>Export</span>',
              onclick: () => openExportProfileDialog(pr),
            }) : null,
            !active ? el('button', {
              class: 'btn primary small',
              disabled: inGame,
              onclick: async () => {
                await switchProfile(pr.id);
                toast(`Switched profile: ${pr.name}`, 'info', 2200);
                onSwitch?.();
                renderNav();
                renderPane();
              },
            }, 'Switch') : null,
            list.length > 1 ? el('button', {
              class: 'btn small danger',
              disabled: inGame,
              onclick: async () => {
                if (await confirmBox(`Delete profile "${pr.name}" and all its rooms? This cannot be undone.`, 'Delete')) {
                  await deleteProfile(pr.id);
                  toast(`Profile "${pr.name}" deleted`, 'info', 2200);
                  onSwitch?.();
                  renderNav();
                  renderPane();
                }
              },
            }, 'Delete') : null))));
    }

    pane.replaceChildren(
      el('div', { class: 'set-section' },
        el('div', { class: 'prof-sec-head' },
          el('div', {},
            el('div', { class: 'set-section-title' }, 'Profiles on this device'),
            el('div', { class: 'sp-muted' }, 'Each profile has its own rooms, achievements, appearance and friends list.')),
          el('div', { class: 'row' },
            platform.caps.profileArchive ? el('button', {
              class: 'btn',
              disabled: inGame,
              html: iconSvg('download', 16) + '<span>Import</span>',
              onclick: async () => {
                try {
                  const res = await pickImportProfile();
                  if (!res || res.canceled) return;
                  openImportProfileDialog(res.token, res.summary, () => {
                    onSwitch?.();
                    renderNav();
                    renderPane();
                  });
                } catch (e) {
                  toast(e?.message || 'Failed to read profile file', 'error', 4000);
                }
              },
            }) : null,
            el('button', {
              class: 'btn primary',
              disabled: inGame,
              html: iconSvg('userPlus', 16) + '<span>New profile</span>',
              onclick: () => openCreateProfileDialog(async () => {
                onSwitch?.();
                renderNav();
                renderPane();
              }),
            }))),
        inGame ? el('p', { class: 'sp-muted' }, 'Return to the room list to switch, create, import or delete a profile.') : null,
        cards),
    );
  };

  const renderPane = () => {
    const p = getProfile();
    if (!p) return;
    if (activeTab === 'overview') renderOverview(p);
    else if (activeTab === 'achievements') renderAchievements(p);
    else if (activeTab === 'customize') renderCustomize(p);
    else if (activeTab === 'friends') renderFriends(p);
    else if (activeTab === 'profiles') renderProfiles();
  };

  renderNav();
  renderPane();
  const off = onProfile(() => { renderNav(); });
  const m = modal({
    title: 'Player profile',
    width: 920,
    cls: 'settings-modal profile-modal',
    body: el('div', { class: 'set-wrap' }, nav, pane),
    onClose: () => off(),
  });
  return m;
}

// ---------- Диалог создания нового профиля ----------
function openCreateProfileDialog(onCreated) {
  const nameIn = el('input', { class: 'input', placeholder: 'Player name', maxlength: 24 });
  let color = PALETTE[Math.floor(Math.random() * 9)];
  let preset = AVATAR_PRESETS[Math.floor(Math.random() * AVATAR_PRESETS.length)].id;

  const sw = el('div', { class: 'swatches' });
  const presets = el('div', { class: 'preset-grid compact' });

  const render = () => {
    sw.innerHTML = '';
    for (const c of PALETTE.slice(0, 10)) {
      sw.append(el('button', {
        class: 'swatch' + (c === color ? ' on' : ''),
        style: { background: c },
        onclick: () => { color = c; render(); },
      }));
    }
    presets.innerHTML = '';
    for (const a of AVATAR_PRESETS) {
      presets.append(el('button', {
        class: 'preset-btn' + (a.id === preset ? ' on' : ''),
        'data-tip': t(a.name),
        onclick: () => { preset = a.id; render(); },
      }, el('div', { class: 'p-avatar preset', style: { background: a.bg || color }, html: a.svg })));
    }
  };
  render();

  const submit = async () => {
    const name = nameIn.value.trim().slice(0, 24) || 'Player';
    await createProfile({ name, color, avatarPreset: preset });
    toast(`Profile created: ${name}`, 'info', 2200);
    onCreated?.();
  };

  const m = modal({
    title: 'New profile',
    width: 500,
    body: el('div', { class: 'settings' },
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Player name'), nameIn),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Colour'), sw),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Avatar'), presets)),
    buttons: [
      { label: 'Cancel' },
      { label: 'Create', kind: 'primary', onClick: submit },
    ],
  });
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { submit(); m.close(); } });
  setTimeout(() => nameIn.focus(), 30);
}

// ---------- Диалог редактирования заметки и адреса друга ----------
function openEditFriendDialog(friend, onSaved) {
  const noteIn = el('input', { class: 'input', value: friend.note || '', maxlength: 120, placeholder: 'E.g. Friday puzzle night' });
  const addrIn = el('input', { class: 'input', value: friend.lastAddress || '', maxlength: 120, placeholder: '26.12.34.56:47800 or link' });
  modal({
    title: friend.name,
    width: 440,
    body: el('div', { class: 'settings' },
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Note'), noteIn),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Quick-connect address'), addrIn)),
    buttons: [
      { label: 'Cancel' },
      { label: 'Save', kind: 'primary', onClick: async () => { await updateFriendMeta(friend.uid, { note: noteIn.value, lastAddress: addrIn.value }); onSaved?.(); } },
    ],
  });
}

// ---------- Мини-карточка игрока по клику в комнате ----------
export function openPlayerCardModal(player, game) {
  const C = game.client;
  const isMe = player.id === C.you;
  const card = player.card || {
    name: player.name,
    color: player.color,
    level: 1,
    title: 'newcomer',
    frame: 'none',
    banner: 'warm_wood',
    showcase: [],
    stats: null,
  };
  const banner = BANNER_MAP[card.banner] || BANNERS[0];
  const titleObj = TITLE_MAP[card.title] || TITLES[0];
  const friendObj = card.uid ? getFriend(card.uid) : null;

  const actions = el('div', { class: 'row pcard-actions' });
  const m = modal({
    title: 'Player card',
    width: 440,
    cls: 'pcard-modal',
    body: el('div', { class: 'pcard' },
      el('div', { class: 'prof-banner compact', style: { backgroundImage: banner.css } },
        renderAvatar(card, { size: 68, showLevel: !!player.card }),
        el('div', { class: 'prof-hero-info' },
          el('div', { class: 'prof-hero-row' },
            el('div', { class: 'prof-name', 'data-notr': '' }, card.name),
            player.host ? el('span', { class: 'tag' }, 'host') : null,
            isMe ? el('span', { class: 'tag' }, 'you') : null),
          player.card ? el('span', { class: 'prof-title-pill' }, titleObj.name) : null,
          card.bio ? el('div', { class: 'prof-bio', 'data-notr': '' }, card.bio) : null)),
      card.showcase?.length ? el('div', { class: 'pcard-sec' }, renderShowcaseBadges(card.showcase)) : null,
      card.stats ? el('div', { class: 'prof-stats-grid compact' },
        statItem('Puzzles', String(card.stats.puzzles || 0)),
        statItem('Snaps', (card.stats.snaps || 0).toLocaleString('ru-RU')),
        statItem('Time', fmtTime(card.stats.activeMs || 0)),
        statItem('Achievements', `${card.stats.achievements || 0} / ${ACHIEVEMENTS.length}`),
      ) : el('p', { class: 'sp-muted' }, 'This player uses an older version without a profile card.'),
      friendObj ? el('div', { class: 'pcard-friend-badge' },
        el('span', { html: iconSvg('check', 15) }),
        el('span', {}, 'In your friends list'),
        friendObj.coopSessions ? el('span', { class: 'sp-muted' }, `· Together: ${friendObj.coopSessions} games`) : null) : null,
      actions),
  });

  if (isMe) {
    actions.append(el('button', {
      class: 'btn primary wide',
      onclick: () => { m.close(); openProfileModal({ game }); },
    }, 'Open my profile'));
  } else if (card.uid && !friendObj) {
    const btn = el('button', {
      class: 'btn primary wide',
      html: iconSvg('userPlus', 16) + '<span>Add friend</span>',
      onclick: () => {
        C.send({ t: 'friendReq', to: player.id });
        btn.disabled = true;
        btn.textContent = t('Request sent');
        toast(`Friend request sent to ${player.name}`, 'info', 2500);
      },
    });
    actions.append(btn);
  }
}

function statItem(label, val) {
  return el('div', { class: 'prof-stat-card compact' },
    el('div', { class: 'prof-stat-val' }, val),
    el('div', { class: 'prof-stat-lbl' }, label));
}

// ---------- Входящий запрос в друзья в комнате ----------
export function showFriendRequestDialog(msg, game) {
  const C = game.client;
  const card = msg.card || { name: msg.name, color: msg.color, level: 1, frame: 'none' };
  const banner = BANNER_MAP[card.banner] || BANNERS[0];
  let answered = false;

  const reply = async (accept) => {
    if (answered) return;
    answered = true;
    C.send({ t: 'friendRes', to: msg.from, accept });
    if (accept && msg.card?.uid) {
      await addOrUpdateFriend(msg.card, { address: game.joinAddress || '' });
      toast(`${card.name} added as a friend!`, 'info', 3000);
    }
  };

  modal({
    title: 'Friend request',
    width: 400,
    body: el('div', { class: 'freq-dlg' },
      el('div', { class: 'prof-banner compact', style: { backgroundImage: banner.css } },
        renderAvatar(card, { size: 56, showLevel: true }),
        el('div', { class: 'prof-hero-info' },
          el('div', { class: 'prof-name', 'data-notr': '' }, card.name),
          el('div', { class: 'prof-bio' }, 'wants to add you as a friend'))),
      el('p', { class: 'sp-muted' }, 'Once accepted, you\'ll exchange cards and track your co-op stats together.')),
    buttons: [
      { label: 'Decline', onClick: () => reply(false) },
      { label: 'Accept', kind: 'primary', onClick: () => reply(true) },
    ],
    onClose: () => { if (!answered) reply(false); },
  });
}

// ---------- Экспорт и импорт профилей (.prprofile) ----------
function fmtBytes(n) {
  const b = Math.max(0, Number(n) || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function portOptionRow({ title, desc, checked, disabled = false, sub = false, meta = '', onChange }) {
  const input = el('input', {
    type: 'checkbox',
    checked,
    disabled,
    onchange: () => onChange?.(input.checked),
  });
  return el('label', { class: 'port-opt' + (sub ? ' sub' : '') + (disabled ? ' disabled' : '') },
    input,
    el('div', { class: 'port-opt-body' },
      el('div', { class: 'port-opt-top' },
        el('span', { class: 'port-opt-title' }, title),
        meta ? el('span', { class: 'port-opt-meta' }, meta) : null),
      desc ? el('div', { class: 'port-opt-desc' }, desc) : null));
}

function renderPortRoomsSection({ rooms, selectedRooms, includeTimelines, onToggleRoom, onSelectAll, onSelectNone }) {
  const header = el('div', { class: 'port-rooms-head' },
    el('span', { class: 'sp-muted' }, `Selected rooms: ${selectedRooms.size} of ${rooms.length}`),
    el('div', { class: 'row' },
      el('button', { type: 'button', class: 'btn small ghost', onclick: onSelectAll }, 'All'),
      el('button', { type: 'button', class: 'btn small ghost', onclick: onSelectNone }, 'None')));

  const list = el('div', { class: 'port-rooms' });
  for (const r of rooms) {
    const checked = selectedRooms.has(r.id);
    const pct = Math.round((r.progress || 0) * 100);
    const size = includeTimelines ? r.totalBytes : Math.max(0, (r.totalBytes || 0) - (r.timelineBytes || 0));
    const cb = el('input', {
      type: 'checkbox',
      checked,
      onchange: () => onToggleRoom(r.id, cb.checked),
    });
    list.append(el('label', { class: 'port-room-row' + (checked ? ' on' : '') },
      cb,
      r.thumb
        ? el('img', { class: 'port-room-thumb', src: r.thumb, alt: '' })
        : el('div', { class: 'port-room-thumb empty', html: iconSvg('image', 16) }),
      el('div', { class: 'port-room-info' },
        el('div', { class: 'port-room-name', 'data-notr': '' }, r.name),
        el('div', { class: 'sp-muted' }, `${r.pieces} pcs · ${pct}%`)),
      el('span', { class: 'port-opt-meta' }, fmtBytes(size))));
  }
  return el('div', { class: 'port-rooms-wrap' }, header, list);
}

async function openExportProfileDialog(profile) {
  let info;
  try {
    info = await getExportInfo(profile.id);
  } catch (e) {
    toast(e?.message || 'Failed to load profile data', 'error', 3500);
    return;
  }

  const rooms = info.rooms || [];
  const gal = info.gallery || { count: 0, packsCount: 0, totalBytes: 0 };
  const anyTimelines = rooms.some((r) => r.hasTimeline);
  const opts = {
    appearance: true,
    progress: true,
    friends: info.profile.friendsCount > 0,
    rooms: rooms.length > 0,
    timelines: anyTimelines,
    gallery: gal.count > 0 || gal.packsCount > 0,
  };
  const selectedRooms = new Set(rooms.map((r) => r.id));

  const body = el('div', { class: 'port-dlg' });
  const banner = BANNER_MAP[profile.banner] || BANNERS[0];
  let busy = false;

  const estimateBytes = () => {
    let total = 2048;
    if (opts.appearance) total += info.sizes.appearanceBytes || 0;
    if (opts.progress) total += info.sizes.progressBytes || 0;
    if (opts.friends) total += info.sizes.friendsBytes || 0;
    if (opts.gallery) total += gal.totalBytes || 0;
    if (opts.rooms) {
      for (const r of rooms) {
        if (!selectedRooms.has(r.id)) continue;
        // state.json и timeline.jsonl сжимаются gzip примерно в 4 раза
        total += (r.imageBytes || 0) + Math.round((r.stateBytes || 0) * 0.25);
        if (opts.timelines && r.hasTimeline) total += Math.round((r.timelineBytes || 0) * 0.25);
      }
    }
    return total;
  };

  const render = () => {
    const selectedRoomsArr = rooms.filter((r) => selectedRooms.has(r.id));
    const roomsImgBytes = selectedRoomsArr.reduce((s, r) => s + (r.imageBytes || 0) + Math.round((r.stateBytes || 0) * 0.25), 0);
    const roomsTlBytes = selectedRoomsArr.reduce((s, r) => s + Math.round((r.timelineBytes || 0) * 0.25), 0);

    const nodes = [
      el('div', { class: 'prof-banner compact', style: { backgroundImage: banner.css } },
        renderAvatar(profile, { size: 52, showLevel: true }),
        el('div', { class: 'prof-hero-info' },
          el('div', { class: 'prof-name', 'data-notr': '' }, profile.name),
          el('div', { class: 'prof-bio' }, `Level ${info.profile.level} · Achievements: ${info.profile.achievementsCount} · Rooms: ${rooms.length}`))),
      el('div', { class: 'set-section-title' }, 'What to include in the file'),
      el('div', { class: 'port-opts' },
        portOptionRow({
          title: 'Appearance & avatar',
          desc: info.profile.hasCustomAvatar
            ? 'Custom avatar image, bio, color, frame, banner, title and showcase'
            : 'Avatar, bio, color, frame, banner, title and showcase',
          checked: opts.appearance,
          meta: fmtBytes(info.sizes.appearanceBytes),
          onChange: (v) => { opts.appearance = v; render(); },
        }),
        portOptionRow({
          title: 'Level, achievements & stats',
          desc: `XP, unlocked achievements (${info.profile.achievementsCount}), activity calendar, and stats`,
          checked: opts.progress,
          meta: fmtBytes(info.sizes.progressBytes),
          onChange: (v) => { opts.progress = v; render(); },
        }),
        portOptionRow({
          title: 'Friends list',
          desc: info.profile.friendsCount
            ? `Friend cards (${info.profile.friendsCount}), avatars, notes, and saved addresses`
            : 'Friends list is empty',
          checked: opts.friends,
          disabled: !info.profile.friendsCount,
          meta: info.profile.friendsCount ? fmtBytes(info.sizes.friendsBytes) : '',
          onChange: (v) => { opts.friends = v; render(); },
        }),
        portOptionRow({
          title: 'Rooms & puzzles (with images)',
          desc: rooms.length
            ? 'Original puzzle images, back sides, thumbnails and current assembly progress'
            : 'This profile has no rooms',
          checked: opts.rooms,
          disabled: !rooms.length,
          meta: rooms.length ? fmtBytes(roomsImgBytes) : '',
          onChange: (v) => { opts.rooms = v; render(); },
        }),
        opts.rooms && anyTimelines ? portOptionRow({
          title: 'Room timelapse history',
          desc: 'Move logs for exporting assembly videos',
          checked: opts.timelines,
          sub: true,
          meta: fmtBytes(roomsTlBytes),
          onChange: (v) => { opts.timelines = v; render(); },
        }) : null,
        portOptionRow({
          title: 'Image gallery & packs',
          desc: gal.count
            ? `${gal.count} images, ${gal.packsCount} packs, tags and used history`
            : 'Image gallery is empty',
          checked: opts.gallery,
          disabled: !gal.count && !gal.packsCount,
          meta: gal.totalBytes ? fmtBytes(gal.totalBytes) : '',
          onChange: (v) => { opts.gallery = v; render(); },
        }),
      ),
    ];

    if (opts.rooms && rooms.length) {
      nodes.push(renderPortRoomsSection({
        rooms,
        selectedRooms,
        includeTimelines: opts.timelines,
        onToggleRoom: (id, v) => { if (v) selectedRooms.add(id); else selectedRooms.delete(id); render(); },
        onSelectAll: () => { for (const r of rooms) selectedRooms.add(r.id); render(); },
        onSelectNone: () => { selectedRooms.clear(); render(); },
      }));
    }

    nodes.push(el('div', { class: 'port-summary-bar' },
      el('span', { class: 'sp-muted' }, 'Estimated file size'),
      el('strong', {}, fmtBytes(estimateBytes()))));

    body.replaceChildren(...nodes);
  };

  render();

  const m = modal({
    title: 'Export profile',
    width: 560,
    body,
    buttons: [
      { label: 'Cancel' },
      {
        label: 'Export...',
        kind: 'primary',
        onClick: () => {
          if (busy) return false;
          const incRooms = opts.rooms && selectedRooms.size > 0;
          const incGal = opts.gallery && (gal.count > 0 || gal.packsCount > 0);
          if (!opts.appearance && !opts.progress && !opts.friends && !incRooms && !incGal) {
            toast('Select at least one section to export', 'error', 2600);
            return false;
          }
          busy = true;
          exportProfileToFile(profile.id, {
            appearance: opts.appearance,
            progress: opts.progress,
            friends: opts.friends,
            rooms: incRooms,
            roomIds: incRooms ? [...selectedRooms] : [],
            timelines: incRooms && opts.timelines,
            gallery: incGal,
          }).then((res) => {
            busy = false;
            if (!res || res.canceled) return;
            m.close();
            toast(`Profile exported (${fmtBytes(res.size)})`, 'info', 3400);
          }).catch((e) => {
            busy = false;
            toast(e?.message || 'Failed to export profile', 'error', 4000);
          });
          return false;
        },
      },
    ],
  });
}

function openImportProfileDialog(token, summary, onImported) {
  const inc = summary.includes || {};
  const rooms = summary.rooms || [];
  const gal = summary.gallery || { count: 0, packsCount: 0, totalBytes: 0 };
  const currentProfile = getProfile();

  let mode = 'new'; // 'new' | 'merge'
  let newName = summary.profile?.name || 'Player';
  const opts = {
    appearance: !!inc.appearance,
    progress: !!inc.progress,
    friends: !!inc.friends && (summary.profile?.friendsCount || 0) > 0,
    rooms: !!inc.rooms && rooms.length > 0,
    timelines: !!inc.timelines,
    gallery: !!inc.gallery && (gal.count > 0 || gal.packsCount > 0),
  };
  const selectedRooms = new Set(rooms.map((r) => r.id));

  const body = el('div', { class: 'port-dlg' });
  const banner = BANNER_MAP[summary.profile?.banner] || BANNERS[0];
  let busy = false;

  const render = () => {
    const expDate = summary.exportedAt ? fmtDate(summary.exportedAt) : '';
    const subParts = [];
    if (inc.progress) subParts.push(`Level ${summary.profile.level}`);
    if (rooms.length) subParts.push(`Rooms: ${rooms.length}`);
    if (expDate) subParts.push(expDate);
    subParts.push(fmtBytes(summary.fileSize));

    const subNodes = [];
    for (let i = 0; i < subParts.length; i++) {
      if (i > 0) subNodes.push(' · ');
      subNodes.push(el('span', {}, subParts[i]));
    }

    const nodes = [
      el('div', { class: 'prof-banner compact', style: { backgroundImage: banner.css } },
        renderAvatar(summary.profile, { size: 54, showLevel: !!inc.progress }),
        el('div', { class: 'prof-hero-info' },
          el('div', { class: 'prof-name', 'data-notr': '' }, summary.profile?.name || 'Player'),
          el('div', { class: 'prof-bio' }, ...subNodes))),
      el('div', { class: 'set-section-title' }, 'Import destination'),
      el('div', { class: 'port-mode' },
        el('button', {
          type: 'button',
          class: 'port-mode-btn' + (mode === 'new' ? ' on' : ''),
          onclick: () => { mode = 'new'; render(); },
        },
          el('div', { class: 'port-mode-title' }, 'Create new profile'),
          el('div', { class: 'port-opt-desc' }, 'A separate profile and switch to it')),
        el('button', {
          type: 'button',
          class: 'port-mode-btn' + (mode === 'merge' ? ' on' : ''),
          disabled: !currentProfile,
          onclick: () => { mode = 'merge'; render(); },
        },
          el('div', { class: 'port-mode-title' }, 'Merge into current'),
          el('div', { class: 'port-opt-desc' }, currentProfile
            ? el('span', {}, 'Add data to ', el('b', { 'data-notr': '' }, currentProfile.name))
            : ''))),
    ];

    if (mode === 'new') {
      const nameIn = el('input', {
        class: 'input',
        value: newName,
        maxlength: 24,
        placeholder: 'Player name',
        oninput: () => { newName = nameIn.value; },
      });
      nodes.push(el('div', { class: 'field' },
        el('div', { class: 'field-label' }, 'New profile name'),
        nameIn));
    }

    nodes.push(
      el('div', { class: 'set-section-title' }, 'What to import'),
      el('div', { class: 'port-opts' },
        portOptionRow({
          title: 'Appearance & avatar',
          desc: inc.appearance
            ? (mode === 'merge'
              ? 'Will update avatar image, bio, frame, banner, title and showcase'
              : 'Avatar image, bio, color, frame, banner, title and showcase')
            : 'Not included in file',
          checked: opts.appearance,
          disabled: !inc.appearance,
          onChange: (v) => { opts.appearance = v; render(); },
        }),
        portOptionRow({
          title: 'Level, achievements & stats',
          desc: inc.progress
            ? (mode === 'merge'
              ? `Merges XP, achievements (${summary.profile.achievementsCount}), stats, and calendar without data loss`
              : `Level ${summary.profile.level}, achievements (${summary.profile.achievementsCount}), stats, and calendar`)
            : 'Not included in file',
          checked: opts.progress,
          disabled: !inc.progress,
          onChange: (v) => { opts.progress = v; render(); },
        }),
        portOptionRow({
          title: 'Friends list',
          desc: inc.friends && summary.profile.friendsCount
            ? `Friend cards (${summary.profile.friendsCount}), avatars, notes, and addresses`
            : 'Not included in file',
          checked: opts.friends,
          disabled: !inc.friends || !summary.profile.friendsCount,
          onChange: (v) => { opts.friends = v; render(); },
        }),
        portOptionRow({
          title: 'Rooms & puzzles (with images)',
          desc: inc.rooms && rooms.length
            ? (mode === 'merge'
              ? 'Will add selected puzzles with images to current rooms without overwriting'
              : 'Original puzzle images, back sides, thumbnails and assembly progress')
            : 'Not included in file',
          checked: opts.rooms,
          disabled: !inc.rooms || !rooms.length,
          onChange: (v) => { opts.rooms = v; render(); },
        }),
        opts.rooms && inc.timelines ? portOptionRow({
          title: 'Room timelapse history',
          desc: 'Move logs for exporting assembly videos',
          checked: opts.timelines,
          sub: true,
          onChange: (v) => { opts.timelines = v; render(); },
        }) : null,
        portOptionRow({
          title: 'Image gallery & packs',
          desc: inc.gallery && (gal.count || gal.packsCount)
            ? (mode === 'merge'
              ? `Merges ${gal.count} images & ${gal.packsCount} packs (duplicates skipped automatically)`
              : `${gal.count} images, ${gal.packsCount} packs, tags and used history`)
            : 'Not included in file',
          checked: opts.gallery,
          disabled: !inc.gallery || (!gal.count && !gal.packsCount),
          meta: gal.totalBytes ? fmtBytes(gal.totalBytes) : '',
          onChange: (v) => { opts.gallery = v; render(); },
        }),
      ),
    );

    if (opts.rooms && rooms.length) {
      nodes.push(renderPortRoomsSection({
        rooms,
        selectedRooms,
        includeTimelines: opts.timelines,
        onToggleRoom: (id, v) => { if (v) selectedRooms.add(id); else selectedRooms.delete(id); render(); },
        onSelectAll: () => { for (const r of rooms) selectedRooms.add(r.id); render(); },
        onSelectNone: () => { selectedRooms.clear(); render(); },
      }));
    }

    body.replaceChildren(...nodes);
  };

  render();

  const m = modal({
    title: 'Import profile',
    width: 560,
    body,
    buttons: [
      { label: 'Cancel' },
      {
        label: 'Import',
        kind: 'primary',
        onClick: () => {
          if (busy) return false;
          const incRooms = opts.rooms && selectedRooms.size > 0;
          const incGal = opts.gallery && !!inc.gallery;
          if (mode === 'merge' && !opts.appearance && !opts.progress && !opts.friends && !incRooms && !incGal) {
            toast('Select at least one section to import', 'error', 2600);
            return false;
          }
          busy = true;
          importProfileFromToken(token, {
            mode,
            name: mode === 'new' ? (newName.trim() || summary.profile?.name || 'Player') : undefined,
            targetProfileId: mode === 'merge' ? currentProfile?.id : undefined,
            appearance: opts.appearance,
            progress: opts.progress,
            friends: opts.friends,
            rooms: incRooms,
            roomIds: incRooms ? [...selectedRooms] : [],
            timelines: incRooms && opts.timelines,
            gallery: incGal,
          }).then((res) => {
            busy = false;
            m.close();
            const imp = res?.imported;
            const msg = imp?.roomsCount
              ? `Profile imported: ${imp.profileName} (rooms: ${imp.roomsCount})`
              : `Profile imported: ${imp?.profileName || ''}`;
            toast(msg, 'info', 3400);
            onImported?.();
          }).catch((e) => {
            busy = false;
            toast(e?.message || 'Failed to import profile', 'error', 4000);
          });
          return false;
        },
      },
    ],
  });
}
