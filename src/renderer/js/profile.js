// Клиентский менеджер профилей, достижений, косметики, друзей и тостов наград

import {
  RARITIES, FRAMES, BANNERS, TITLES, ACH_MAP, CARD_MAX_AVATAR_BYTES,
  levelFromXp, applyProfileEvent, reconcileWithRooms, buildProfileCard,
  upsertFriendFromCard, encodeFriendCode, decodeFriendCode,
} from '../../shared/profile-logic.js';
import { getSettings, setSettings } from './settings.js';
import { el } from './ui.js';
import { iconSvg } from './icons.js';
import { sfx } from './sound.js';
import { platform } from './platform.js';

let state = null;
const listeners = new Set();
const cardAvatarCache = new Map(); // profileId -> компактный dataURL <= CARD_MAX_AVATAR_BYTES
let saveTimer = null;
let savingPromise = null;

function emit(reason = 'update') {
  const p = getProfile();
  for (const fn of [...listeners]) {
    try { fn(p, reason, state); } catch (e) { console.error(e); }
  }
}

export function onProfile(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getProfilesState() {
  return state;
}

export function getProfile() {
  if (!state) return null;
  return state.profiles.find((p) => p.id === state.activeId) || state.profiles[0] || null;
}

export function getAvatarUrl(profileId = state?.activeId) {
  if (!profileId || !state?.profiles) return null;
  return state.profiles.find((p) => p.id === profileId)?.avatarData || null;
}

function replaceProfileInState(updated) {
  if (!state || !updated?.id) return;
  const idx = state.profiles.findIndex((p) => p.id === updated.id);
  if (idx >= 0) state.profiles[idx] = updated;
  else state.profiles.push(updated);
}

function syncSettingsFromProfile(p) {
  if (!p) return;
  const S = getSettings();
  const patch = {};
  if (p.name && S.nickname !== p.name) patch.nickname = p.name;
  if (p.color && S.color !== p.color) patch.color = p.color;
  if (Object.keys(patch).length) setSettings(patch);
}

// Сжатие пользовательского аватара в компактную миниатюру для сетевой визитки (<= 24 КБ)
async function prepareCardAvatar(profileId, dataUrl) {
  if (!dataUrl) { cardAvatarCache.delete(profileId); return null; }
  if (dataUrl.length <= CARD_MAX_AVATAR_BYTES) {
    cardAvatarCache.set(profileId, dataUrl);
    return dataUrl;
  }
  try {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
    const sizes = [96, 80, 64];
    const qualities = [0.78, 0.62, 0.48];
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    for (const sz of sizes) {
      c.width = sz; c.height = sz;
      ctx.clearRect(0, 0, sz, sz);
      ctx.drawImage(img, 0, 0, sz, sz);
      for (const q of qualities) {
        const out = c.toDataURL('image/webp', q);
        if (out.startsWith('data:image/webp') && out.length <= CARD_MAX_AVATAR_BYTES) {
          cardAvatarCache.set(profileId, out);
          return out;
        }
        const jpg = c.toDataURL('image/jpeg', q);
        if (jpg.length <= CARD_MAX_AVATAR_BYTES) {
          cardAvatarCache.set(profileId, jpg);
          return jpg;
        }
      }
    }
  } catch (e) {
    console.warn('Failed to compress avatar for profile card:', e);
  }
  cardAvatarCache.delete(profileId);
  return null;
}

async function refreshAllCardAvatars() {
  if (!state?.profiles) return;
  await Promise.all(state.profiles.map((p) => prepareCardAvatar(p.id, p.avatarData || null)));
}

export async function initProfiles() {
  state = await platform.getProfiles();
  const active = getProfile();
  if (active?._fresh) {
    const S = getSettings();
    if (S.nickname && S.nickname !== 'Player') active.name = S.nickname.slice(0, 24);
    if (S.color) active.color = S.color;
    delete active._fresh;
    const { avatarData: _av, ...payload } = active;
    const saved = await platform.saveProfile(payload);
    replaceProfileInState(saved);
  }
  syncSettingsFromProfile(getProfile());
  await refreshAllCardAvatars();
  window.addEventListener('beforeunload', () => { flushProfile(); });
  emit('init');
  return getProfile();
}

export function scheduleSave(delayMs = 700) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { flushProfile(); }, delayMs);
}

export async function flushProfile() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const p = getProfile();
  if (!p) return null;
  const run = async () => {
    try {
      const cur = getProfile();
      if (!cur) return;
      const { avatarData: _av, ...payload } = cur;
      const saved = await platform.saveProfile(payload);
      if (saved && cur.id === saved.id) cur.avatarData = saved.avatarData ?? cur.avatarData;
    } catch (e) {
      console.error('Failed to save profile:', e);
    }
  };
  savingPromise = (savingPromise || Promise.resolve()).then(run);
  await savingPromise;
  return getProfile();
}

export async function switchProfile(id) {
  await flushProfile();
  state = await platform.switchProfile(id);
  syncSettingsFromProfile(getProfile());
  await refreshAllCardAvatars();
  emit('switch');
  return getProfile();
}

export async function createProfile(opts) {
  await flushProfile();
  state = await platform.createProfile(opts);
  syncSettingsFromProfile(getProfile());
  await refreshAllCardAvatars();
  emit('switch');
  return getProfile();
}

export async function deleteProfile(id) {
  await flushProfile();
  state = await platform.deleteProfile(id);
  syncSettingsFromProfile(getProfile());
  await refreshAllCardAvatars();
  emit('switch');
  return getProfile();
}

export async function getExportInfo(id) {
  await flushProfile();
  return platform.getProfileExportInfo(id);
}

export async function exportProfileToFile(id, opts) {
  await flushProfile();
  return platform.exportProfile(id, opts);
}

export async function pickImportProfile() {
  return platform.pickProfileImport();
}

export async function importProfileFromToken(token, opts) {
  await flushProfile();
  const res = await platform.importProfile(token, opts);
  state = res.state;
  syncSettingsFromProfile(getProfile());
  await refreshAllCardAvatars();
  emit('switch');
  return res;
}

export async function updateProfile(patch, { client = null, immediate = true } = {}) {
  const p = getProfile();
  if (!p) return null;
  const allowed = ['name', 'color', 'bio', 'title', 'frame', 'banner', 'avatar', 'showcase', 'folders'];
  for (const k of allowed) {
    if (k in patch) p[k] = patch[k];
  }
  p.lastActiveAt = Date.now();
  syncSettingsFromProfile(p);
  if (immediate) await flushProfile(); else scheduleSave();
  if (client) {
    client.send({ t: 'profile', name: p.name, color: p.color, card: getProfileCard() });
  }
  emit('update');
  return p;
}

export async function saveAvatar(dataUrl, { client = null } = {}) {
  const p = getProfile();
  if (!p) return null;
  await flushProfile();
  const saved = await platform.saveProfileAvatar(p.id, dataUrl);
  replaceProfileInState(saved);
  await prepareCardAvatar(p.id, saved?.avatarData || null);
  const updated = getProfile();
  if (client && updated) {
    client.send({ t: 'profile', name: updated.name, color: updated.color, card: getProfileCard() });
  }
  emit('update');
  return updated;
}

export async function syncFromRooms(rooms) {
  const p = getProfile();
  if (!p || !Array.isArray(rooms)) return;
  const res = reconcileWithRooms(p, rooms);
  if (res.changed) {
    await flushProfile();
    emit('sync');
  }
}

export function getProfileCard(profileId = state?.activeId) {
  const p = state?.profiles?.find((x) => x.id === profileId) || getProfile();
  if (!p) return null;
  const av = p.avatar?.kind === 'custom' ? (cardAvatarCache.get(p.id) || null) : null;
  return buildProfileCard(p, av);
}

export function recordEvent(ev, { client = null, silent = false, immediate = false } = {}) {
  const p = getProfile();
  if (!p) return { changed: false, xpGained: 0, leveledUp: false, unlocked: [] };
  const res = applyProfileEvent(p, ev);
  if (!res.changed) return res;

  const important = immediate || res.unlocked.length > 0 || res.leveledUp ||
    ev.type === 'complete' || ev.type === 'roomCreate' || ev.type === 'videoExport' || ev.type === 'friendAdded';
  if (important) flushProfile(); else scheduleSave(1200);

  if (!silent) {
    for (const a of res.unlocked) enqueueToast({ kind: 'ach', ach: a });
    if (res.leveledUp) enqueueToast({ kind: 'level', level: res.newLevel });
  }

  if (client) {
    for (const a of res.unlocked) client.send({ t: 'achievement', id: a.id });
    if (res.unlocked.length || res.leveledUp) {
      client.send({ t: 'profile', name: p.name, color: p.color, card: getProfileCard() });
    }
  }

  emit('event');
  return res;
}

// ---------- Друзья ----------
export function isFriend(uid) {
  const p = getProfile();
  return !!(p && uid && p.friends.some((f) => f.uid === uid));
}

export function getFriend(uid) {
  const p = getProfile();
  return p?.friends.find((f) => f.uid === uid) || null;
}

export async function addOrUpdateFriend(card, extra = {}) {
  const p = getProfile();
  if (!p || !card?.uid || card.uid === p.id) return null;
  const res = upsertFriendFromCard(p, card, extra);
  if (!res) return null;
  if (res.added) {
    recordEvent({ type: 'friendAdded' }, { immediate: true });
  } else {
    await flushProfile();
    emit('friends');
  }
  return res;
}

export async function removeFriend(uid) {
  const p = getProfile();
  if (!p) return false;
  const before = p.friends.length;
  p.friends = p.friends.filter((f) => f.uid !== uid);
  if (p.friends.length === before) return false;
  await flushProfile();
  emit('friends');
  return true;
}

export async function updateFriendMeta(uid, patch) {
  const p = getProfile();
  const f = p?.friends.find((x) => x.uid === uid);
  if (!f) return null;
  if ('note' in patch) f.note = String(patch.note || '').trim().slice(0, 120);
  if ('lastAddress' in patch) f.lastAddress = String(patch.lastAddress || '').trim().slice(0, 120);
  await flushProfile();
  emit('friends');
  return f;
}

export function syncCoopPlayers(players, { address = '', tickMs = 0, completed = false, sessionSeen = null } = {}) {
  const p = getProfile();
  if (!p || !Array.isArray(players)) return;
  let dirty = false;
  for (const pl of players) {
    const uid = pl?.card?.uid;
    if (!uid || uid === p.id) continue;
    const f = p.friends.find((x) => x.uid === uid);
    if (!f) continue;
    upsertFriendFromCard(p, pl.card, { address: address || undefined });
    const cur = p.friends.find((x) => x.uid === uid);
    if (cur) {
      if (sessionSeen && !sessionSeen.has(uid)) {
        sessionSeen.add(uid);
        cur.coopSessions = (cur.coopSessions || 0) + 1;
      }
      if (tickMs > 0) cur.coopMs = (cur.coopMs || 0) + tickMs;
      if (completed) cur.coopPuzzles = (cur.coopPuzzles || 0) + 1;
    }
    dirty = true;
  }
  if (dirty) {
    if (completed) flushProfile(); else scheduleSave(1500);
    emit('friends');
  }
}

export function getMyFriendCode(address = '') {
  const p = getProfile();
  if (!p) return '';
  return encodeFriendCode(p, address);
}

export async function importFriendCode(code) {
  const p = getProfile();
  if (!p) return { ok: false, error: 'Profile not loaded' };
  const decoded = decodeFriendCode(code);
  if (!decoded) return { ok: false, error: 'Invalid card code' };
  if (decoded.card.uid === p.id) return { ok: false, error: 'That\'s your own card' };
  const res = await addOrUpdateFriend(decoded.card, { address: decoded.address });
  if (!res) return { ok: false, error: 'Couldn\'t add friend' };
  return { ok: true, friend: res.friend, added: res.added };
}

// ---------- Очередь тостов достижений и Level Up ----------
let toastContainer = null;
const toastQueue = [];
let toastTimer = null;

function ensureToastBox() {
  if (!toastContainer || !toastContainer.isConnected) {
    toastContainer = el('div', { class: 'ach-toasts' });
    document.body.append(toastContainer);
  }
  return toastContainer;
}

function unlockedRewardsForLevel(level) {
  const out = [];
  for (const f of FRAMES) if (f.unlock?.type === 'level' && f.unlock.value === level) out.push({ kind: 'Frame', name: f.name });
  for (const b of BANNERS) if (b.unlock?.type === 'level' && b.unlock.value === level) out.push({ kind: 'Banner', name: b.name });
  for (const t of TITLES) if (t.unlock?.type === 'level' && t.unlock.value === level) out.push({ kind: 'Title', name: t.name });
  return out;
}

export function enqueueToast(item) {
  toastQueue.push(item);
  if (!toastTimer) pumpToasts();
}

function pumpToasts() {
  if (!toastQueue.length) { toastTimer = null; return; }
  const item = toastQueue.shift();
  showOneToast(item);
  toastTimer = setTimeout(pumpToasts, 480);
}

function showOneToast(item) {
  const box = ensureToastBox();
  let node;
  if (item.kind === 'ach') {
    const a = item.ach;
    const rar = RARITIES[a.rarity] || RARITIES.common;
    const rare = a.rarity === 'rare' || a.rarity === 'epic' || a.rarity === 'legendary';
    if (rare) sfx.achRare(); else sfx.ach();
    node = el('div', { class: `ach-toast rar-${rar.id}`, style: { '--rar': rar.color } },
      el('div', { class: 'ach-toast-icon', html: iconSvg(a.icon || 'trophy', 22) }),
      el('div', { class: 'ach-toast-body' },
        el('div', { class: 'ach-toast-kicker' },
          el('span', {}, a.secret ? 'Secret achievement' : 'Achievement unlocked'),
          el('span', { class: 'ach-toast-xp' }, `+${a.xp || rar.xp} XP`)),
        el('div', { class: 'ach-toast-title' }, a.name),
        el('div', { class: 'ach-toast-desc' }, a.desc)),
    );
  } else if (item.kind === 'level') {
    sfx.levelUp();
    const rewards = unlockedRewardsForLevel(item.level);
    node = el('div', { class: 'ach-toast level-up' },
      el('div', { class: 'ach-toast-icon', html: iconSvg('crown', 22) }),
      el('div', { class: 'ach-toast-body' },
        el('div', { class: 'ach-toast-kicker' }, el('span', {}, 'Level up!')),
        el('div', { class: 'ach-toast-title' }, `Level ${item.level}`),
        rewards.length
          ? el('div', { class: 'ach-toast-desc' },
              el('span', {}, 'Unlocked: '),
              ...rewards.flatMap((r, i) => [i ? ', ' : null, el('span', {}, r.name)]))
          : el('div', { class: 'ach-toast-desc' }, 'Keep assembling puzzles!')),
    );
  } else if (item.kind === 'remoteAch') {
    const a = ACH_MAP[item.achId];
    if (!a) return;
    const rar = RARITIES[a.rarity] || RARITIES.common;
    node = el('div', { class: `ach-toast remote rar-${rar.id}`, style: { '--rar': rar.color } },
      el('div', { class: 'ach-toast-icon', html: iconSvg(a.icon || 'trophy', 20) }),
      el('div', { class: 'ach-toast-body' },
        el('div', { class: 'ach-toast-kicker' },
          el('span', { 'data-notr': '', style: { color: item.color || 'var(--accent2)' } }, item.from),
          el('span', {}, 'unlocked an achievement')),
        el('div', { class: 'ach-toast-title' }, a.name)),
    );
  }
  if (!node) return;
  const dismiss = () => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 350);
  };
  node.addEventListener('click', dismiss);
  box.append(node);
  while (box.children.length > 4) box.firstChild.remove();
  const dur = (item.kind === 'remoteAch' ? 3800 : 5000) * (getSettings().toastTime || 1);
  setTimeout(dismiss, dur);
}
