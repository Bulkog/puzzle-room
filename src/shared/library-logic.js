// Общая логика библиотеки пазлов: статусы, папки, теги, рейтинг контента (SFW/NSFW/NSFL), фильтрация и сортировка

export const ROOM_STATUSES = [
  { id: 'auto',      name: 'Авто (по прогрессу)', short: 'Авто',      icon: 'sparkle',     color: 'var(--muted)' },
  { id: 'playing',   name: 'В процессе',          short: 'В процессе', icon: 'clock',       color: '#4da6ff' },
  { id: 'planned',   name: 'Планирую',            short: 'В планах',   icon: 'bookmark',    color: '#b47cff' },
  { id: 'onhold',    name: 'Отложен',             short: 'Отложен',    icon: 'pauseCircle', color: '#e9a84c' },
  { id: 'completed', name: 'Закончен',            short: 'Закончен',   icon: 'checkCircle', color: '#52c480' },
  { id: 'dropped',   name: 'Брошен',              short: 'Брошен',     icon: 'xCircle',     color: '#e05555' },
];
export const ROOM_STATUS_MAP = Object.assign(Object.create(null), Object.fromEntries(ROOM_STATUSES.map((s) => [s.id, s])));

export const CONTENT_RATINGS = [
  { id: 'sfw',  name: 'Обычный (SFW)', short: 'SFW',  color: '#52c480', desc: 'Подходит для всех, всегда видно открыто' },
  { id: 'nsfw', name: 'NSFW',          short: 'NSFW', color: '#e98b3c', desc: 'Откровенный контент — можно размывать или скрывать' },
  { id: 'nsfl', name: 'NSFL',          short: 'NSFL', color: '#e05555', desc: 'Шокирующий/жёсткий контент — можно размывать или скрывать' },
];
export const CONTENT_RATING_MAP = Object.assign(Object.create(null), Object.fromEntries(CONTENT_RATINGS.map((r) => [r.id, r])));

export const CONTENT_MODES = ['hide', 'blur', 'show'];

export const FOLDER_ICONS = [
  'folder', 'star', 'heart', 'crown', 'sparkle', 'image', 'shape', 'map', 'clock', 'lock',
];

export const SORT_FIELDS = [
  { id: 'lastPlayedAt', name: 'По последней игре' },
  { id: 'createdAt',    name: 'По дате добавления' },
  { id: 'name',         name: 'По названию' },
  { id: 'progress',     name: 'По прогрессу' },
  { id: 'pieces',       name: 'По числу кусочков' },
  { id: 'activeMs',     name: 'По времени сборки' },
  { id: 'completedAt',  name: 'По дате завершения' },
];

export const GROUP_MODES = [
  { id: 'none',   name: 'Без группировки' },
  { id: 'status', name: 'По статусу' },
  { id: 'folder', name: 'По папке' },
  { id: 'size',   name: 'По размеру' },
];

export const SIZE_BUCKETS = [
  { id: 'all', name: 'Любой размер', min: 0,    max: Infinity },
  { id: 'xs',  name: 'До 100 шт.',   min: 0,    max: 99 },
  { id: 's',   name: '100–499 шт.',  min: 100,  max: 499 },
  { id: 'm',   name: '500–999 шт.',  min: 500,  max: 999 },
  { id: 'l',   name: '1000+ шт.',    min: 1000, max: Infinity },
];
export const SIZE_BUCKET_MAP = Object.assign(Object.create(null), Object.fromEntries(SIZE_BUCKETS.map((b) => [b.id, b])));

export const MAX_TAGS_PER_ROOM = 30;
export const MAX_TAG_LENGTH = 40;
export const MAX_FOLDERS = 50;

export function defaultRoomMeta() {
  return {
    status: 'auto',
    folderId: null,
    tags: [],
    rating: 'sfw',
    pinned: false,
    note: '',
  };
}

export function defaultLibraryView() {
  return {
    status: 'all',      // 'all' | 'playing' | 'planned' | 'onhold' | 'completed' | 'dropped'
    folderId: 'all',    // 'all' | 'none' | '<folderId>'
    search: '',
    includeTags: [],
    excludeTags: [],
    tagMode: 'and',     // 'and' | 'or'
    sizeBucket: 'all',  // 'all' | 'xs' | 's' | 'm' | 'l'
    onlyRotation: false,
    onlyFlip: false,
    onlyBox: false,
    onlyRating: 'all',  // 'all' | 'sfw' | 'nsfw' | 'nsfl'
    nsfwMode: 'blur',   // 'hide' | 'blur' | 'show'
    nsflMode: 'blur',   // 'hide' | 'blur' | 'show'
    safeMode: false,    // мгновенно скрывает все NSFW и NSFL
    sortBy: 'lastPlayedAt',
    sortDir: 'desc',    // 'asc' | 'desc'
    groupBy: 'none',    // 'none' | 'status' | 'folder' | 'size'
    layout: 'grid',     // 'grid' | 'compact' | 'list'
    sidebarOpen: true,
  };
}

// Нормализация тега в стиле Gelbooru: нижний регистр, без #, пробелы → _
export function sanitizeTag(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/^[#\-~]+/, '')
    .replace(/[\r\n\t,;]+/g, ' ')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_TAG_LENGTH)
    .toLowerCase();
}

export function sanitizeTags(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\s,;]+/)
      : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const t = sanitizeTag(item);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= MAX_TAGS_PER_ROOM) break;
  }
  return out;
}

export function sanitizeRoomMeta(raw) {
  const base = defaultRoomMeta();
  if (!raw || typeof raw !== 'object') return base;
  const status = ROOM_STATUS_MAP[raw.status] ? raw.status : 'auto';
  const rating = CONTENT_RATING_MAP[raw.rating] ? raw.rating : 'sfw';
  const folderId = typeof raw.folderId === 'string' && /^[a-z0-9_-]{2,40}$/i.test(raw.folderId)
    ? raw.folderId
    : null;
  return {
    status,
    folderId,
    tags: sanitizeTags(raw.tags),
    rating,
    pinned: !!raw.pinned,
    note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 200) : '',
  };
}

export function sanitizeFolder(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && /^[a-z0-9_-]{2,40}$/i.test(raw.id)
    ? raw.id
    : null;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : '';
  if (!id || !name) return null;
  const color = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color)
    ? raw.color
    : '#e9a84c';
  const icon = FOLDER_ICONS.includes(raw.icon) ? raw.icon : 'folder';
  return { id, name, color, icon };
}

export function sanitizeFolders(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const f = sanitizeFolder(item);
    if (!f || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push(f);
    if (out.length >= MAX_FOLDERS) break;
  }
  return out;
}

export function effectiveRoomStatus(room) {
  const st = room?.meta?.status;
  if (st && st !== 'auto' && ROOM_STATUS_MAP[st]) return st;
  if (room?.completedAt) return 'completed';
  if ((room?.snaps || 0) > 0 || (room?.activeMs || 0) >= 15000 || (room?.progress || 0) > 0) {
    return 'playing';
  }
  return 'planned';
}

// Возвращает 'show' | 'blur' | 'hide' для комнаты с учётом настроек NSFW/NSFL и Безопасного режима
export function contentVisibility(room, view = {}) {
  const rating = room?.meta?.rating || 'sfw';
  if (rating === 'sfw') return 'show';
  if (view.safeMode) return 'hide';
  if (rating === 'nsfw') {
    return CONTENT_MODES.includes(view.nsfwMode) ? view.nsfwMode : 'blur';
  }
  if (rating === 'nsfl') {
    return CONTENT_MODES.includes(view.nsflMode) ? view.nsflMode : 'blur';
  }
  return 'show';
}

function wildcardRegex(pattern) {
  const esc = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${esc}$`, 'i');
}

function matchBooruTerm(term, tags, hay, words) {
  if (term.includes('*')) {
    const re = wildcardRegex(term);
    if (tags.some((t) => re.test(t))) return true;
    return words.some((w) => re.test(w));
  }
  const clean = sanitizeTag(term);
  if (clean && tags.some((t) => t === clean || t.includes(clean))) return true;
  return hay.includes(term);
}

function matchBooruExclude(term, tags, words) {
  if (term.includes('*')) {
    const re = wildcardRegex(term);
    return tags.some((t) => re.test(t)) || words.some((w) => re.test(w));
  }
  const clean = sanitizeTag(term);
  return clean ? tags.includes(clean) : false;
}

// Парсинг поискового запроса в стиле Gelbooru: tag, -exclude, ~or1 ~or2, wild*
export function parseSearchQuery(raw) {
  const incTerms = [];
  const orTerms = [];
  const excTerms = [];
  const tokens = String(raw || '').trim().split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (tok.startsWith('-') && tok.length > 1) {
      const t = tok.slice(1).replace(/^#+/, '').toLowerCase();
      if (t) excTerms.push(t);
    } else if (tok.startsWith('~') && tok.length > 1) {
      const t = tok.slice(1).replace(/^#+/, '').toLowerCase();
      if (t) orTerms.push(t);
    } else {
      const t = tok.replace(/^#+/, '').toLowerCase();
      if (t) incTerms.push(t);
    }
  }
  return { incTerms, orTerms, excTerms };
}

export function matchesSearch(room, parsed) {
  if (!parsed) return true;
  const { incTerms = [], orTerms = [], excTerms = [] } = parsed;
  if (!incTerms.length && !orTerms.length && !excTerms.length) return true;

  const tags = room?.meta?.tags || [];
  const hay = [room?.name || '', room?.meta?.note || '', tags.join(' ')].join(' ').toLowerCase();
  const words = hay.split(/\s+/).filter(Boolean);

  for (const t of excTerms) {
    if (matchBooruExclude(t, tags, words)) return false;
  }
  for (const t of incTerms) {
    if (!matchBooruTerm(t, tags, hay, words)) return false;
  }
  if (orTerms.length && !orTerms.some((t) => matchBooruTerm(t, tags, hay, words))) {
    return false;
  }
  return true;
}

export function sizeBucketOf(pieces) {
  const n = Number(pieces) || 0;
  if (n < 100) return 'xs';
  if (n < 500) return 's';
  if (n < 1000) return 'm';
  return 'l';
}

export function countActiveFilters(view = {}) {
  let n = 0;
  if (view.sizeBucket && view.sizeBucket !== 'all') n++;
  if (view.onlyRotation) n++;
  if (view.onlyFlip) n++;
  if (view.onlyBox) n++;
  if (view.onlyRating && view.onlyRating !== 'all') n++;
  return n;
}

export function filterAndSortRooms(rooms = [], viewInput = {}, folders = []) {
  const view = { ...defaultLibraryView(), ...viewInput };
  const validFolderIds = new Set((folders || []).map((f) => f.id));
  const parsed = parseSearchQuery(view.search);
  const incTags = Array.isArray(view.includeTags) ? view.includeTags : [];
  const excTags = Array.isArray(view.excludeTags) ? view.excludeTags : [];
  const bucket = SIZE_BUCKET_MAP[view.sizeBucket] || SIZE_BUCKET_MAP.all;

  const list = [];
  for (const r of rooms) {
    const vis = contentVisibility(r, view);
    if (vis === 'hide') continue;

    // Фильтр по рейтингу контента (если выбран конкретный)
    const rating = r.meta?.rating || 'sfw';
    if (view.onlyRating && view.onlyRating !== 'all' && rating !== view.onlyRating) continue;

    // Статус
    const effStatus = effectiveRoomStatus(r);
    if (view.status && view.status !== 'all') {
      if (effStatus !== view.status) continue;
    }

    // Папка
    const roomFolder = r.meta?.folderId && validFolderIds.has(r.meta.folderId) ? r.meta.folderId : null;
    if (view.folderId === 'none') {
      if (roomFolder !== null) continue;
    } else if (view.folderId && view.folderId !== 'all') {
      if (roomFolder !== view.folderId) continue;
    }

    // Теги
    const tags = r.meta?.tags || [];
    if (excTags.length && excTags.some((t) => tags.includes(t))) continue;
    if (incTags.length) {
      const ok = view.tagMode === 'or'
        ? incTags.some((t) => tags.includes(t))
        : incTags.every((t) => tags.includes(t));
      if (!ok) continue;
    }

    // Размер и модификаторы
    const pcs = Number(r.pieces) || 0;
    if (pcs < bucket.min || pcs > bucket.max) continue;
    if (view.onlyRotation && !r.rotation) continue;
    if (view.onlyFlip && !r.flip) continue;
    if (view.onlyBox && !r.boxMode) continue;

    // Поиск
    if (!matchesSearch(r, parsed)) continue;

    list.push({ ...r, _status: effStatus, _vis: vis, _folderId: roomFolder });
  }

  const dir = view.sortDir === 'asc' ? 1 : -1;
  const field = view.sortBy || 'lastPlayedAt';
  list.sort((a, b) => {
    // Закреплённые всегда сверху
    const pa = a.meta?.pinned ? 1 : 0;
    const pb = b.meta?.pinned ? 1 : 0;
    if (pa !== pb) return pb - pa;

    let cmp = 0;
    if (field === 'name') {
      cmp = String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });
    } else if (field === 'completedAt') {
      const va = a.completedAt || 0;
      const vb = b.completedAt || 0;
      if (va === 0 && vb === 0) cmp = (a.lastPlayedAt || 0) - (b.lastPlayedAt || 0);
      else if (va === 0) return 1;
      else if (vb === 0) return -1;
      else cmp = va - vb;
    } else {
      cmp = (Number(a[field]) || 0) - (Number(b[field]) || 0);
    }
    if (cmp !== 0) return cmp * dir;
    return (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0);
  });

  return list;
}

export function groupRooms(rooms = [], groupBy = 'none', folders = []) {
  if (!groupBy || groupBy === 'none') return [{ key: 'all', title: null, items: rooms }];

  if (groupBy === 'status') {
    const order = ['playing', 'planned', 'onhold', 'completed', 'dropped'];
    const map = new Map(order.map((id) => [id, []]));
    for (const r of rooms) {
      const st = r._status || effectiveRoomStatus(r);
      if (!map.has(st)) map.set(st, []);
      map.get(st).push(r);
    }
    return order
      .filter((id) => map.get(id)?.length)
      .map((id) => ({
        key: id,
        title: ROOM_STATUS_MAP[id]?.name || id,
        color: ROOM_STATUS_MAP[id]?.color,
        icon: ROOM_STATUS_MAP[id]?.icon,
        items: map.get(id),
      }));
  }

  if (groupBy === 'folder') {
    const folderMap = new Map((folders || []).map((f) => [f.id, f]));
    const groups = new Map();
    for (const f of folders || []) groups.set(f.id, []);
    groups.set('__none__', []);
    for (const r of rooms) {
      const fid = r._folderId && folderMap.has(r._folderId) ? r._folderId : '__none__';
      groups.get(fid).push(r);
    }
    const out = [];
    for (const f of folders || []) {
      const items = groups.get(f.id);
      if (items?.length) out.push({ key: f.id, title: f.name, color: f.color, icon: f.icon, rawTitle: true, items });
    }
    const none = groups.get('__none__');
    if (none?.length) out.push({ key: '__none__', title: 'Без папки', icon: 'folder', items: none });
    return out;
  }

  if (groupBy === 'size') {
    const order = ['l', 'm', 's', 'xs'];
    const map = new Map(order.map((id) => [id, []]));
    for (const r of rooms) {
      map.get(sizeBucketOf(r.pieces)).push(r);
    }
    return order
      .filter((id) => map.get(id)?.length)
      .map((id) => ({
        key: id,
        title: SIZE_BUCKET_MAP[id]?.name || id,
        items: map.get(id),
      }));
  }

  return [{ key: 'all', title: null, items: rooms }];
}

// Счётчики для левой панели (учитывают скрытые NSFW/NSFL, чтобы ничего лишнего не «светилось»)
export function collectLibraryCounts(rooms = [], view = {}, folders = []) {
  const validFolderIds = new Set((folders || []).map((f) => f.id));
  const status = { all: 0, playing: 0, planned: 0, onhold: 0, completed: 0, dropped: 0 };
  const folder = { all: 0, none: 0 };
  for (const f of folders || []) folder[f.id] = 0;
  let hiddenSensitive = 0;
  let totalNsfw = 0;
  let totalNsfl = 0;

  for (const r of rooms) {
    const rating = r.meta?.rating || 'sfw';
    if (rating === 'nsfw') totalNsfw++;
    if (rating === 'nsfl') totalNsfl++;
    if (contentVisibility(r, view) === 'hide') {
      hiddenSensitive++;
      continue;
    }
    status.all++;
    folder.all++;
    const st = effectiveRoomStatus(r);
    if (st in status) status[st]++;
    const fid = r.meta?.folderId && validFolderIds.has(r.meta.folderId) ? r.meta.folderId : null;
    if (fid) folder[fid]++;
    else folder.none++;
  }

  return { status, folder, hiddenSensitive, totalNsfw, totalNsfl };
}

// Список всех тегов с количеством (только по видимым комнатам)
export function collectTagCounts(rooms = [], view = {}) {
  const map = new Map();
  for (const r of rooms) {
    if (contentVisibility(r, view) === 'hide') continue;
    for (const tag of r.meta?.tags || []) {
      map.set(tag, (map.get(tag) || 0) + 1);
    }
  }
  return [...map.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag));
}
