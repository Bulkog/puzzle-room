// Чистая логика профилей, достижений, уровней, косметики, визиток и друзей
// Без зависимостей от DOM / Electron / Node - используется и в main, и в renderer, и в тестах.

import { sanitizeFolders } from './library-logic.js';
import { activeHoliday, holidaysForDate } from './holidays.js';

export const CARD_MAX_AVATAR_BYTES = 24 * 1024;
export const MAX_SHOWCASE = 3;

export const RARITIES = {
  common:    { id: 'common',    name: 'Common',     xp: 25,  color: '#9aa4b2' },
  uncommon:  { id: 'uncommon',  name: 'Uncommon',   xp: 60,  color: '#52c480' },
  rare:      { id: 'rare',      name: 'Rare',      xp: 120, color: '#4da6ff' },
  epic:      { id: 'epic',      name: 'Epic',   xp: 250, color: '#b47cff' },
  legendary: { id: 'legendary', name: 'Legendary', xp: 500, color: '#f5b841' },
};

export const ACH_CATEGORIES = [
  { id: 'all',      name: 'All' },
  { id: 'general',  name: 'Progress' },
  { id: 'size',     name: 'Scale' },
  { id: 'mastery',  name: 'Mastery' },
  { id: 'speed',    name: 'Pace' },
  { id: 'social',   name: 'Social' },
  { id: 'seasonal', name: 'Holidays' },
  { id: 'secret',   name: 'Secret' },
];

// ---------- Встроенные SVG-аватары (18 эмблем) ----------
const svgWrap = (inner) => `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;

export const AVATAR_PRESETS = [
  {
    id: 'puzzle', name: 'Puzzle', bg: 'linear-gradient(135deg,#e09f3e,#9e5b1c)',
    svg: svgWrap('<path d="M18 22h9a5 5 0 1 1 10 0h9v9a5 5 0 1 1 0 10v9H37a5 5 0 1 0-10 0h-9v-9a5 5 0 1 1 0-10z" fill="#fff" fill-opacity=".92"/>'),
  },
  {
    id: 'crown', name: 'Crown', bg: 'linear-gradient(135deg,#f6c453,#b57416)',
    svg: svgWrap('<path d="M12 44l4-20 10 9 6-14 6 14 10-9 4 20z" fill="#fff" fill-opacity=".95"/><rect x="14" y="47" width="36" height="5" rx="2.5" fill="#fff" fill-opacity=".85"/>'),
  },
  {
    id: 'cat', name: 'Cat', bg: 'linear-gradient(135deg,#f08a5d,#b83b5e)',
    svg: svgWrap('<path d="M16 46V20l10 8h12l10-8v26c0 6-6 9-16 9s-16-3-16-9z" fill="#fff" fill-opacity=".92"/><circle cx="26" cy="36" r="2.8" fill="#5a1e2e"/><circle cx="38" cy="36" r="2.8" fill="#5a1e2e"/><path d="M29 42l3 2.5 3-2.5" stroke="#5a1e2e" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'),
  },
  {
    id: 'owl', name: 'Owl', bg: 'linear-gradient(135deg,#6c63ff,#3b338a)',
    svg: svgWrap('<path d="M18 20c0-4 6-6 14-6s14 2 14 6v18c0 9-6 14-14 14s-14-5-14-14z" fill="#fff" fill-opacity=".9"/><circle cx="25" cy="30" r="6" fill="#3b338a"/><circle cx="39" cy="30" r="6" fill="#3b338a"/><circle cx="25" cy="30" r="2.6" fill="#ffd972"/><circle cx="39" cy="30" r="2.6" fill="#ffd972"/><path d="M29 37l3 4 3-4z" fill="#f3a953"/>'),
  },
  {
    id: 'fox', name: 'Fox', bg: 'linear-gradient(135deg,#ff7a3d,#b83a14)',
    svg: svgWrap('<path d="M14 16l12 10h12l12-10 2 22-20 14L12 38z" fill="#fff" fill-opacity=".93"/><path d="M24 38l8 12 8-12z" fill="#ffd2b8"/><circle cx="24" cy="34" r="2.4" fill="#5c1f0a"/><circle cx="40" cy="34" r="2.4" fill="#5c1f0a"/><circle cx="32" cy="43" r="2.6" fill="#5c1f0a"/>'),
  },
  {
    id: 'wolf', name: 'Wolf', bg: 'linear-gradient(135deg,#64748b,#1e293b)',
    svg: svgWrap('<path d="M16 14l10 11h12l10-11 2 22-18 16-18-16z" fill="#fff" fill-opacity=".92"/><path d="M22 33l6 3-6 2zm20 0l-6 3 6 2z" fill="#1e293b"/><path d="M28 43h8l-4 5z" fill="#1e293b"/>'),
  },
  {
    id: 'star', name: 'Star', bg: 'linear-gradient(135deg,#4f8cff,#243b94)',
    svg: svgWrap('<path d="M32 10l6.4 13.4L53 25.5 42.3 35.8 45 50.4 32 43.3 19 50.4l2.7-14.6L11 25.5l14.6-2.1z" fill="#fff" fill-opacity=".95"/>'),
  },
  {
    id: 'moon', name: 'Moon', bg: 'linear-gradient(135deg,#312e81,#0f172a)',
    svg: svgWrap('<path d="M38 14a18 18 0 1 0 12 31.4A15 15 0 0 1 38 14z" fill="#fde68a"/><circle cx="45" cy="20" r="2" fill="#fff"/><circle cx="49" cy="29" r="1.4" fill="#fff"/>'),
  },
  {
    id: 'sun', name: 'Sun', bg: 'linear-gradient(135deg,#fbbf24,#d97706)',
    svg: svgWrap('<circle cx="32" cy="32" r="12" fill="#fff" fill-opacity=".95"/><g stroke="#fff" stroke-width="3.2" stroke-linecap="round"><path d="M32 10v5M32 49v5M10 32h5M49 32h5M16.4 16.4l3.6 3.6M44 44l3.6 3.6M47.6 16.4L44 20M20 44l-3.6 3.6"/></g>'),
  },
  {
    id: 'compass', name: 'Compass', bg: 'linear-gradient(135deg,#14b8a6,#0f766e)',
    svg: svgWrap('<circle cx="32" cy="32" r="20" stroke="#fff" stroke-width="3.2" fill="#fff" fill-opacity=".12"/><path d="M41 23l-6 12-12 6 6-12z" fill="#fff"/><circle cx="32" cy="32" r="2.5" fill="#0f766e"/>'),
  },
  {
    id: 'crystal', name: 'Crystal', bg: 'linear-gradient(135deg,#a855f7,#4c1d95)',
    svg: svgWrap('<path d="M32 10l16 14-16 30-16-30z" fill="#fff" fill-opacity=".92"/><path d="M32 10l6 14-6 30-6-30z" fill="#e9d5ff" fill-opacity=".6"/>'),
  },
  {
    id: 'leaf', name: 'Leaf', bg: 'linear-gradient(135deg,#34d399,#047857)',
    svg: svgWrap('<path d="M16 46C16 24 32 14 48 14c0 18-10 32-32 32z" fill="#fff" fill-opacity=".92"/><path d="M15 48c8-8 16-16 26-24" stroke="#047857" stroke-width="3" stroke-linecap="round"/>'),
  },
  {
    id: 'flame', name: 'Flame', bg: 'linear-gradient(135deg,#f97316,#b91c1c)',
    svg: svgWrap('<path d="M34 11c3 8-4 12-4 18 0 3 2 5 5 5 5 0 7-6 6-11 6 5 9 11 9 18 0 9-8 15-18 15S14 50 14 40c0-11 9-18 20-29z" fill="#fff" fill-opacity=".94"/>'),
  },
  {
    id: 'anchor', name: 'Anchor', bg: 'linear-gradient(135deg,#38bdf8,#1d4ed8)',
    svg: svgWrap('<circle cx="32" cy="17" r="4.5" stroke="#fff" stroke-width="3.2"/><path d="M32 22v28M22 28h20M16 38c0 8 7 13 16 13s16-5 16-13" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>'),
  },
  {
    id: 'coffee', name: 'Coffee', bg: 'linear-gradient(135deg,#a16207,#451a03)',
    svg: svgWrap('<path d="M16 26h26v14a10 10 0 0 1-10 10H26a10 10 0 0 1-10-10z" fill="#fff" fill-opacity=".94"/><path d="M42 29h4a5 5 0 0 1 0 10h-4" stroke="#fff" stroke-width="3.4"/><path d="M23 19c0-3 3-3 3-6M32 19c0-3 3-3 3-6" stroke="#fde68a" stroke-width="2.6" stroke-linecap="round"/>'),
  },
  {
    id: 'rocket', name: 'Rocket', bg: 'linear-gradient(135deg,#ec4899,#6d28d9)',
    svg: svgWrap('<path d="M45 19c-9 0-17 5-21 13l8 8c8-4 13-12 13-21z" fill="#fff" fill-opacity=".95"/><path d="M24 32l-8 2 6 6zm8 8l-2 8 6-6z" fill="#fbcfe8"/><circle cx="35" cy="29" r="3" fill="#6d28d9"/>'),
  },
  {
    id: 'dragon', name: 'Dragon', bg: 'linear-gradient(135deg,#10b981,#1e3a8a)',
    svg: svgWrap('<path d="M16 44c0-14 8-26 22-28l-4 8 12-4-6 10 8 2-10 8c-4 8-14 10-22 4z" fill="#fff" fill-opacity=".92"/><circle cx="34" cy="28" r="2.4" fill="#1e3a8a"/>'),
  },
  {
    id: 'palette', name: 'Palette', bg: 'linear-gradient(135deg,#f43f5e,#f59e0b)',
    svg: svgWrap('<path d="M32 14a18 18 0 1 0 0 36c3 0 4.5-1.8 4.5-4 0-1.8-1.4-2.8-1.4-4.6 0-2 1.6-3.4 3.6-3.4H43a7 7 0 0 0 7-7c0-9.4-8-17-18-17z" fill="#fff" fill-opacity=".94"/><circle cx="22" cy="28" r="2.6" fill="#f43f5e"/><circle cx="28" cy="21" r="2.6" fill="#f59e0b"/><circle cx="38" cy="22" r="2.6" fill="#10b981"/><circle cx="42" cy="29" r="2.6" fill="#3b82f6"/>'),
  },
  {
    id: 'snowflake', name: 'Snowflake', bg: 'linear-gradient(135deg,#38bdf8,#1e3a8a)',
    svg: svgWrap('<g stroke="#fff" stroke-width="3" stroke-linecap="round"><path d="M32 10v44M13 21l38 22M51 21L13 43"/><path d="M27 15l5 5 5-5M27 49l5-5 5 5M16 28l6-2-1-6M48 36l-6 2 1 6M48 28l-6-2 1-6M16 36l6 2-1 6"/></g>'),
  },
  {
    id: 'pumpkin', name: 'Pumpkin', bg: 'linear-gradient(135deg,#f97316,#4c1d95)',
    svg: svgWrap('<path d="M32 14c1-4 4-6 6-6" stroke="#84cc16" stroke-width="3.5" stroke-linecap="round"/><ellipse cx="32" cy="36" rx="19" ry="15" fill="#fb923c"/><path d="M22 33l4-4 4 4zm12 0l4-4 4 4zM22 42c3 4 17 4 20 0-3 2-7 1-10 3-3-2-7-1-10-3z" fill="#2e1065"/>'),
  },
  {
    id: 'dice', name: 'Lucky Die', bg: 'linear-gradient(135deg,#8b5cf6,#ec4899)',
    svg: svgWrap('<rect x="14" y="14" width="36" height="36" rx="8" fill="#fff" fill-opacity=".94"/><circle cx="24" cy="24" r="3.2" fill="#6d28d9"/><circle cx="40" cy="24" r="3.2" fill="#6d28d9"/><circle cx="32" cy="32" r="3.2" fill="#ec4899"/><circle cx="24" cy="40" r="3.2" fill="#6d28d9"/><circle cx="40" cy="40" r="3.2" fill="#6d28d9"/>'),
  },
  {
    id: 'heart_gem', name: 'Heart Gem', bg: 'linear-gradient(135deg,#fb7185,#be123c)',
    svg: svgWrap('<path d="M32 50S14 38 14 25a10 10 0 0 1 18-6 10 10 0 0 1 18 6c0 13-18 25-18 25z" fill="#fff" fill-opacity=".94"/><path d="M23 23a4 4 0 0 1 5-3" stroke="#fb7185" stroke-width="2.5" stroke-linecap="round"/>'),
  },
];

export const AVATAR_MAP = Object.assign(Object.create(null), Object.fromEntries(AVATAR_PRESETS.map((a) => [a.id, a]))); // без прототипа: «__proto__» и «constructor» из чужих визиток не пройдут проверку

// ---------- Рамки аватара (12 штук) ----------
export const FRAMES = [
  { id: 'none',      name: 'No frame',       unlock: { type: 'level', value: 1 } },
  { id: 'bronze',    name: 'Bronze',       unlock: { type: 'level', value: 2 } },
  { id: 'silver',    name: 'Silver',      unlock: { type: 'level', value: 5 } },
  { id: 'gold',      name: 'Gold',         unlock: { type: 'level', value: 10 } },
  { id: 'emerald',   name: 'Emerald',      unlock: { type: 'level', value: 15 } },
  { id: 'sapphire',  name: 'Sapphire',      unlock: { type: 'level', value: 20 } },
  { id: 'ruby',      name: 'Ruby',       unlock: { type: 'level', value: 28 } },
  { id: 'amethyst',  name: 'Amethyst',     unlock: { type: 'ach',   value: 'night_owl' } },
  { id: 'aurora',    name: 'Northern Lights', unlock: { type: 'ach',   value: 'size_1000' } },
  { id: 'obsidian',  name: 'Obsidian',    unlock: { type: 'ach',   value: 'fair_play' } },
  { id: 'rainbow',       name: 'Rainbow',         unlock: { type: 'ach',   value: 'ach_25' } },
  { id: 'celestial',     name: 'Celestial',       unlock: { type: 'level', value: 40 } },
  { id: 'frost',         name: 'Frost Crystal',   unlock: { type: 'ach',   value: 'holiday_winter' } },
  { id: 'pumpkin_flame', name: 'Jack-o\'-Lantern', unlock: { type: 'ach',   value: 'holiday_halloween' } },
  { id: 'golden_piece',  name: 'Golden Piece',    unlock: { type: 'ach',   value: 'holiday_puzzle_day' } },
  { id: 'prismatic',     name: 'Prismatic Fate',  unlock: { type: 'ach',   value: 'mystery_5' } },
  { id: 'crimson_crown', name: 'Crimson Crown',   unlock: { type: 'ach',   value: 'fair_play_5' } },
];

export const FRAME_MAP = Object.assign(Object.create(null), Object.fromEntries(FRAMES.map((f) => [f.id, f]))); // без прототипа: «__proto__» и «constructor» из чужих визиток не пройдут проверку

// ---------- Баннеры профиля (12 штук) ----------
export const BANNERS = [
  { id: 'warm_wood',   name: 'Warm wood',    css: 'linear-gradient(135deg,#3b2b20 0%,#63442e 55%,#2b1e16 100%)', unlock: { type: 'level', value: 1 } },
  { id: 'sunset',      name: 'Sunset',            css: 'linear-gradient(135deg,#5a2841 0%,#b85443 52%,#e9a84c 100%)', unlock: { type: 'level', value: 1 } },
  { id: 'forest',      name: 'Pine forest',      css: 'linear-gradient(135deg,#15291e 0%,#26543a 55%,#14231b 100%)', unlock: { type: 'level', value: 3 } },
  { id: 'ocean',       name: 'Deep ocean',   css: 'linear-gradient(135deg,#10253b 0%,#1f567d 55%,#163554 100%)', unlock: { type: 'level', value: 6 } },
  { id: 'lavender',    name: 'Lavender dusk', css: 'linear-gradient(135deg,#2a2145 0%,#634b9c 55%,#3b2657 100%)', unlock: { type: 'level', value: 9 } },
  { id: 'amber_gold',  name: 'Amber gold',  css: 'linear-gradient(135deg,#42290a 0%,#a86d1c 50%,#e0a83e 100%)', unlock: { type: 'level', value: 14 } },
  { id: 'sakura',      name: 'Sakura',           css: 'linear-gradient(135deg,#452236 0%,#9e4d75 55%,#e098b6 100%)', unlock: { type: 'ach',   value: 'puzzles_5' } },
  { id: 'midnight',    name: 'Midnight sky',  css: 'linear-gradient(135deg,#0d1226 0%,#1f2a57 55%,#0b0f1f 100%)', unlock: { type: 'ach',   value: 'night_owl' } },
  { id: 'aurora_sky',  name: 'Aurora sky',  css: 'linear-gradient(135deg,#0f2a33 0%,#1b7a6b 45%,#5e43a6 100%)', unlock: { type: 'ach',   value: 'size_500' } },
  { id: 'volcano',     name: 'Volcanic rock',   css: 'linear-gradient(135deg,#26110e 0%,#8c2817 55%,#d9661e 100%)', unlock: { type: 'ach',   value: 'snap_burst_20' } },
  { id: 'royal',       name: 'Royal velvet', css: 'linear-gradient(135deg,#2b1336 0%,#6d245e 52%,#b5802b 100%)', unlock: { type: 'ach', value: 'coop_complete' } },
  { id: 'cosmos',        name: 'Cosmos',            css: 'linear-gradient(135deg,#0a0c1c 0%,#261857 42%,#0e4f6e 100%)', unlock: { type: 'level', value: 30 } },
  { id: 'winter_night',  name: 'Winter Wonderland', css: 'linear-gradient(135deg,#0c1e35 0%,#1d4b7a 52%,#7dd3fc 100%)', unlock: { type: 'ach', value: 'holiday_winter' } },
  { id: 'rose_velvet',   name: 'Rose Velvet',       css: 'linear-gradient(135deg,#3b0d24 0%,#9d174d 52%,#fb7185 100%)', unlock: { type: 'ach', value: 'holiday_valentine' } },
  { id: 'spring_meadow', name: 'Spring Meadow',     css: 'linear-gradient(135deg,#143523 0%,#15803d 52%,#f472b6 100%)', unlock: { type: 'ach', value: 'holiday_spring' } },
  { id: 'golden_summer', name: 'Golden Summer',     css: 'linear-gradient(135deg,#451a03 0%,#d97706 52%,#38bdf8 100%)', unlock: { type: 'ach', value: 'holiday_summer' } },
  { id: 'haunted_moon',  name: 'Haunted Moon',      css: 'linear-gradient(135deg,#170a24 0%,#581c87 48%,#ea580c 100%)', unlock: { type: 'ach', value: 'holiday_halloween' } },
];

export const BANNER_MAP = Object.assign(Object.create(null), Object.fromEntries(BANNERS.map((b) => [b.id, b]))); // без прототипа: «__proto__» и «constructor» из чужих визиток не пройдут проверку

// ---------- Титулы (20 штук) ----------
export const TITLES = [
  { id: 'newcomer',     name: 'Newcomer',              unlock: { type: 'level', value: 1 } },
  { id: 'enthusiast',   name: 'Puzzle fan',      unlock: { type: 'level', value: 2 } },
  { id: 'collector',    name: 'Assembler',           unlock: { type: 'level', value: 4 } },
  { id: 'edge_master',  name: 'Edge master',        unlock: { type: 'level', value: 7 } },
  { id: 'architect',    name: 'Mosaic architect',   unlock: { type: 'level', value: 12 } },
  { id: 'veteran',      name: 'Table veteran',        unlock: { type: 'level', value: 18 } },
  { id: 'artisan',      name: 'Piece virtuoso',   unlock: { type: 'level', value: 25 } },
  { id: 'grandmaster',  name: 'Grandmaster',          unlock: { type: 'level', value: 35 } },
  { id: 'organizer',    name: 'Organizer',          unlock: { type: 'ach',   value: 'tables_10' } },
  { id: 'fast_hand',    name: 'Quick hand',         unlock: { type: 'ach',   value: 'snap_burst_20' } },
  { id: 'sprinter',     name: 'Sprinter',             unlock: { type: 'ach',   value: 'fast_puzzle' } },
  { id: 'night_owl',    name: 'Night owl',       unlock: { type: 'ach',   value: 'night_owl' } },
  { id: 'early_bird',   name: 'Early bird',            unlock: { type: 'ach',   value: 'early_bird' } },
  { id: 'honest',       name: 'Fair player',        unlock: { type: 'ach',   value: 'fair_play' } },
  { id: 'rotator',      name: 'Rotation master',  unlock: { type: 'ach',   value: 'rot_puzzle' } },
  { id: 'two_faced',    name: 'Double-sided master',   unlock: { type: 'ach',   value: 'flip_puzzle' } },
  { id: 'titan',        name: 'Thousand-piece conqueror', unlock: { type: 'ach',   value: 'size_1000' } },
  { id: 'soul',         name: 'Life of the party',        unlock: { type: 'ach',   value: 'coop_5' } },
  { id: 'director',        name: 'Chronicler',       unlock: { type: 'ach',   value: 'video_export' } },
  { id: 'legend',          name: 'Puzzle legend',    unlock: { type: 'ach',   value: 'ach_35' } },
  { id: 'winter_spirit',   name: 'Winter Spirit',    unlock: { type: 'ach',   value: 'holiday_winter' } },
  { id: 'puzzle_day_hero', name: 'Puzzle Day Hero',  unlock: { type: 'ach',   value: 'holiday_puzzle_day' } },
  { id: 'heart_keeper',    name: 'Heart Keeper',     unlock: { type: 'ach',   value: 'holiday_valentine' } },
  { id: 'night_weaver',    name: 'Night Weaver',     unlock: { type: 'ach',   value: 'holiday_halloween' } },
  { id: 'trickster',       name: 'Trickster',        unlock: { type: 'ach',   value: 'holiday_fools' } },
  { id: 'lucky_13',        name: 'Lucky 13',         unlock: { type: 'ach',   value: 'holiday_friday13' } },
  { id: 'fate_roller',     name: 'Fate Roller',      unlock: { type: 'ach',   value: 'mystery_5' } },
  { id: 'pure_master',     name: 'Purist',           unlock: { type: 'ach',   value: 'fair_play_5' } },
  { id: 'iron_will',       name: 'Iron Will',        unlock: { type: 'ach',   value: 'fair_play_locked' } },
];

export const TITLE_MAP = Object.assign(Object.create(null), Object.fromEntries(TITLES.map((t) => [t.id, t]))); // без прототипа: «__proto__» и «constructor» из чужих визиток не пройдут проверку

// ---------- Достижения (62 штуки) ----------
const statProg = (key, target) => (p) => [Math.min(target, p.stats[key] || 0), target];
const hoursProg = (hours) => (p) => [Math.min(hours, Math.floor((p.stats.activeMs || 0) / 3600000)), hours];
const achCountProg = (target) => (p) => [Math.min(target, Object.keys(p.achievements || {}).length), target];
const HOLIDAY_ACH_IDS = ['holiday_winter', 'holiday_puzzle_day', 'holiday_valentine', 'holiday_spring', 'holiday_fools', 'holiday_summer', 'holiday_halloween', 'holiday_friday13'];
const holidayCount = (p) => HOLIDAY_ACH_IDS.filter((id) => !!p.achievements?.[id]).length;
const hasHoliday = (ev, id) => (ev?.type === 'snap' || ev?.type === 'complete') && Array.isArray(ev.holidays) && ev.holidays.includes(id);

export const ACHIEVEMENTS = [
  // --- Прогресс (general) ---
  { id: 'first_snap',    cat: 'general', rarity: 'common',    icon: 'shape',    name: 'First click',        desc: 'Snap your first two puzzle pieces together', target: 1, progress: statProg('snaps', 1), check: (p) => p.stats.snaps >= 1 },
  { id: 'snaps_100',     cat: 'general', rarity: 'common',    icon: 'shape',    name: 'Hundred snaps',         desc: 'Make 100 snaps', target: 100, progress: statProg('snaps', 100), check: (p) => p.stats.snaps >= 100 },
  { id: 'snaps_500',     cat: 'general', rarity: 'uncommon',  icon: 'shape',    name: 'Steady stride',        desc: 'Make 500 snaps', target: 500, progress: statProg('snaps', 500), check: (p) => p.stats.snaps >= 500 },
  { id: 'snaps_2500',    cat: 'general', rarity: 'rare',      icon: 'sparkle',  name: 'Snap master',        desc: 'Make 2,500 snaps', target: 2500, progress: statProg('snaps', 2500), check: (p) => p.stats.snaps >= 2500 },
  { id: 'snaps_10000',   cat: 'general', rarity: 'epic',      icon: 'sparkle',  name: 'Ten thousand clicks', desc: 'Make 10,000 snaps', target: 10000, progress: statProg('snaps', 10000), check: (p) => p.stats.snaps >= 10000 },
  { id: 'snaps_25000',   cat: 'general', rarity: 'legendary', icon: 'trophy',   name: 'Tireless hands',      desc: 'Make 25,000 snaps', target: 25000, progress: statProg('snaps', 25000), check: (p) => p.stats.snaps >= 25000 },
  { id: 'snaps_50000',   cat: 'general', rarity: 'legendary', icon: 'crown',    name: 'Half a hundred thousand', desc: 'Make 50,000 snaps', target: 50000, progress: statProg('snaps', 50000), check: (p) => p.stats.snaps >= 50000 },

  { id: 'puzzles_1',     cat: 'general', rarity: 'common',    icon: 'trophy',   name: 'First picture',       desc: 'Complete your very first puzzle', target: 1, progress: statProg('puzzlesCompleted', 1), check: (p) => p.stats.puzzlesCompleted >= 1 },
  { id: 'puzzles_5',     cat: 'general', rarity: 'uncommon',  icon: 'trophy',   name: 'Home gallery',     desc: 'Complete 5 puzzles', target: 5, progress: statProg('puzzlesCompleted', 5), check: (p) => p.stats.puzzlesCompleted >= 5 },
  { id: 'puzzles_15',    cat: 'general', rarity: 'rare',      icon: 'trophy',   name: 'Picture collector',  desc: 'Complete 15 puzzles', target: 15, progress: statProg('puzzlesCompleted', 15), check: (p) => p.stats.puzzlesCompleted >= 15 },
  { id: 'puzzles_50',    cat: 'general', rarity: 'legendary', icon: 'trophy',   name: 'Mosaic museum',        desc: 'Complete 50 puzzles', target: 50, progress: statProg('puzzlesCompleted', 50), check: (p) => p.stats.puzzlesCompleted >= 50 },
  { id: 'puzzles_100',   cat: 'general', rarity: 'legendary', icon: 'crown',    name: 'Grand archive',      desc: 'Complete 100 puzzles', target: 100, progress: statProg('puzzlesCompleted', 100), check: (p) => p.stats.puzzlesCompleted >= 100 },

  { id: 'hours_1',       cat: 'general', rarity: 'common',    icon: 'clock',    name: 'An hour at the table',        desc: 'Spend 1 hour assembling puzzles', target: 1, progress: hoursProg(1), check: (p) => p.stats.activeMs >= 3600000 },
  { id: 'hours_10',      cat: 'general', rarity: 'rare',      icon: 'clock',    name: 'Ten hours of zen',   desc: 'Spend 10 hours assembling puzzles', target: 10, progress: hoursProg(10), check: (p) => p.stats.activeMs >= 36000000 },
  { id: 'hours_50',      cat: 'general', rarity: 'epic',      icon: 'clock',    name: 'Timekeeper',    desc: 'Spend 50 hours assembling puzzles', target: 50, progress: hoursProg(50), check: (p) => p.stats.activeMs >= 180000000 },

  { id: 'streak_3',      cat: 'general', rarity: 'common',    icon: 'sparkle',  name: 'Nice habit',    desc: 'Play puzzles 3 days in a row', target: 3, progress: statProg('bestStreakDays', 3), check: (p) => p.stats.bestStreakDays >= 3 },
  { id: 'streak_7',      cat: 'general', rarity: 'rare',      icon: 'sparkle',  name: 'Mosaic week',       desc: 'Play puzzles 7 days in a row', target: 7, progress: statProg('bestStreakDays', 7), check: (p) => p.stats.bestStreakDays >= 7 },
  { id: 'streak_30',     cat: 'general', rarity: 'legendary', icon: 'trophy',   name: 'Unbroken month',   desc: 'Play puzzles 30 days in a row', target: 30, progress: statProg('bestStreakDays', 30), check: (p) => p.stats.bestStreakDays >= 30 },

  // --- Масштаб (size) ---
  { id: 'size_100',      cat: 'size',    rarity: 'common',    icon: 'grid',     name: 'Century on the table',       desc: 'Complete a puzzle with 100+ pieces', target: 100, progress: statProg('maxPuzzlePieces', 100), check: (p) => p.stats.maxPuzzlePieces >= 100 },
  { id: 'size_300',      cat: 'size',    rarity: 'uncommon',  icon: 'grid',     name: 'Big canvas',      desc: 'Complete a puzzle with 300+ pieces', target: 300, progress: statProg('maxPuzzlePieces', 300), check: (p) => p.stats.maxPuzzlePieces >= 300 },
  { id: 'size_500',      cat: 'size',    rarity: 'rare',      icon: 'grid',     name: 'Half a thousand', desc: 'Complete a puzzle with 500+ pieces', target: 500, progress: statProg('maxPuzzlePieces', 500), check: (p) => p.stats.maxPuzzlePieces >= 500 },
  { id: 'size_1000',     cat: 'size',    rarity: 'epic',      icon: 'grid',     name: 'Thousand-piece conqueror', desc: 'Complete a puzzle with 1,000+ pieces', target: 1000, progress: statProg('maxPuzzlePieces', 1000), check: (p) => p.stats.maxPuzzlePieces >= 1000 },
  { id: 'size_2000',     cat: 'size',    rarity: 'legendary', icon: 'trophy',   name: 'Giant scale',   desc: 'Complete a puzzle with 2,000+ pieces', target: 2000, progress: statProg('maxPuzzlePieces', 2000), check: (p) => p.stats.maxPuzzlePieces >= 2000 },

  // --- Мастерство (mastery) ---
  { id: 'rot_puzzle',    cat: 'mastery', rarity: 'uncommon',  icon: 'rotcw',    name: 'Full spin',     desc: 'Complete a puzzle with piece rotation enabled', target: 1, progress: statProg('rotationPuzzles', 1), check: (p) => p.stats.rotationPuzzles >= 1 },
  { id: 'flip_puzzle',   cat: 'mastery', rarity: 'rare',      icon: 'flip',     name: 'Flip side',     desc: 'Complete a puzzle with piece flipping enabled', target: 1, progress: statProg('flipPuzzles', 1), check: (p) => p.stats.flipPuzzles >= 1 },
  { id: 'fair_play',        cat: 'mastery', rarity: 'epic',      icon: 'trophy',   name: 'Fair play',         desc: 'Complete a 100+ piece puzzle with all helpers disabled', target: 1, progress: statProg('fairPlayPuzzles', 1), check: (p) => p.stats.fairPlayPuzzles >= 1 },
  { id: 'fair_play_5',      cat: 'mastery', rarity: 'epic',      icon: 'shield',   name: 'Purest craft',      desc: 'Complete 5 puzzles (100+ pieces) in Fair play mode', target: 5, progress: statProg('fairPlayPuzzles', 5), check: (p) => p.stats.fairPlayPuzzles >= 5 },
  { id: 'fair_play_500',    cat: 'mastery', rarity: 'legendary', icon: 'crown',    name: 'Unassisted master', desc: 'Complete a 500+ piece puzzle in Fair play mode', target: 500, progress: statProg('fairPlayMaxPieces', 500), check: (p) => (p.stats.fairPlayMaxPieces || 0) >= 500 },
  { id: 'fair_play_locked', cat: 'mastery', rarity: 'epic',      icon: 'lock',     name: 'Iron will',         desc: 'Complete a 100+ piece puzzle in locked Fair play mode', target: 1, progress: statProg('lockedFairPlayPuzzles', 1), check: (p) => (p.stats.lockedFairPlayPuzzles || 0) >= 1 },
  { id: 'fair_play_rot',    cat: 'mastery', rarity: 'legendary', icon: 'shield',   name: 'True purist',       desc: 'Complete a 200+ piece puzzle in locked Fair play with rotation enabled', target: 1, progress: statProg('lockedFairPlayRotPuzzles', 1), check: (p) => (p.stats.lockedFairPlayRotPuzzles || 0) >= 1 },
  { id: 'box_complete',     cat: 'mastery', rarity: 'uncommon',  icon: 'box',      name: 'Fresh out of the box', desc: 'Complete a puzzle started in Box mode', target: 1, progress: statProg('boxPuzzles', 1), check: (p) => (p.stats.boxPuzzles || 0) >= 1 },
  { id: 'zen_complete',     cat: 'mastery', rarity: 'rare',      icon: 'eyeOff',   name: 'Pure zen',          desc: 'Complete a puzzle while in Zen mode', target: 1, progress: statProg('zenPuzzles', 1), check: (p) => (p.stats.zenPuzzles || 0) >= 1 },
  { id: 'chaos_wild_rot',   cat: 'mastery', rarity: 'epic',      icon: 'sparkle',  name: 'Whirlwind',         desc: 'Complete a 100+ piece puzzle with high cut chaos (3+) and rotation', target: 1, progress: statProg('chaosRotPuzzles', 1), check: (p) => (p.stats.chaosRotPuzzles || 0) >= 1 },
  { id: 'mystery_1',     cat: 'mastery', rarity: 'uncommon',  icon: 'shuffle',  name: 'Roll the dice',     desc: 'Complete a Mystery Randomizer puzzle', target: 1, progress: statProg('mysteryPuzzles', 1), check: (p) => (p.stats.mysteryPuzzles || 0) >= 1 },
  { id: 'mystery_5',     cat: 'mastery', rarity: 'rare',      icon: 'shuffle',  name: 'Agent of chance',   desc: 'Complete 5 Mystery Randomizer puzzles', target: 5, progress: statProg('mysteryPuzzles', 5), check: (p) => (p.stats.mysteryPuzzles || 0) >= 5 },
  { id: 'rot_flip_combo', cat: 'mastery', rarity: 'epic',     icon: 'layers',   name: 'Full chaos',        desc: 'Complete a 100+ piece puzzle with both rotation and face-down enabled', target: 1, progress: statProg('rotFlipPuzzles', 1), check: (p) => (p.stats.rotFlipPuzzles || 0) >= 1 },
  { id: 'double_sided',  cat: 'mastery', rarity: 'rare',      icon: 'image',    name: 'Two worlds',        desc: 'Complete a double-sided puzzle with a picture on the back', target: 1, progress: statProg('doubleSidedPuzzles', 1), check: (p) => (p.stats.doubleSidedPuzzles || 0) >= 1 },
  { id: 'square_puzzle', cat: 'mastery', rarity: 'uncommon',  icon: 'frame',    name: 'Strict geometry',    desc: 'Complete a puzzle with square cut', target: 1, progress: statProg('squarePuzzles', 1), check: (p) => p.stats.squarePuzzles >= 1 },
  { id: 'chaos_max',     cat: 'mastery', rarity: 'rare',      icon: 'sparkle',  name: 'Chaos tamer',     desc: 'Complete a puzzle with maximum cut chaos', target: 1, progress: statProg('chaosMaxPuzzles', 1), check: (p) => p.stats.chaosMaxPuzzles >= 1 },
  { id: 'tables_10',     cat: 'mastery', rarity: 'uncommon',  icon: 'table',    name: 'Perfect order',    desc: 'Create 10 sorting mini-tables', target: 10, progress: statProg('tablesCreated', 10), check: (p) => p.stats.tablesCreated >= 10 },
  { id: 'video_export',  cat: 'mastery', rarity: 'uncommon',  icon: 'film',     name: 'Own director',    desc: 'Export a puzzle assembly video', target: 1, progress: statProg('videosExported', 1), check: (p) => p.stats.videosExported >= 1 },
  { id: 'rooms_10',      cat: 'mastery', rarity: 'uncommon',  icon: 'plus',     name: 'Personal workshop',      desc: 'Create 10 puzzle rooms', target: 10, progress: statProg('roomsCreated', 10), check: (p) => p.stats.roomsCreated >= 10 },

  // --- Темп (speed) ---
  { id: 'snap_burst_10', cat: 'speed',   rarity: 'common',    icon: 'sparkle',  name: 'In the flow',             desc: 'Make 10 snaps within 60 seconds', target: 10, progress: statProg('bestSnapBurst', 10), check: (p) => p.stats.bestSnapBurst >= 10 },
  { id: 'snap_burst_20', cat: 'speed',   rarity: 'rare',      icon: 'sparkle',  name: 'Quick hand',         desc: 'Make 20 snaps within 60 seconds', target: 20, progress: statProg('bestSnapBurst', 20), check: (p) => p.stats.bestSnapBurst >= 20 },
  { id: 'snap_burst_35', cat: 'speed',   rarity: 'epic',      icon: 'sparkle',  name: 'Unstoppable',        desc: 'Make 35 snaps within 60 seconds', target: 35, progress: statProg('bestSnapBurst', 35), check: (p) => p.stats.bestSnapBurst >= 35 },
  { id: 'fast_puzzle',   cat: 'speed',   rarity: 'rare',      icon: 'clock',    name: 'Lightning assembly',  desc: 'Complete a 50+ piece puzzle in under 5 minutes', target: 1, progress: statProg('fastPuzzles', 1), check: (p) => p.stats.fastPuzzles >= 1 },

  // --- Компания (social) ---
  { id: 'coop_join',     cat: 'social',  rarity: 'common',    icon: 'users',    name: 'Better together',       desc: 'Play in the same room with another player', target: 2, progress: statProg('maxCoopPlayers', 2), check: (p) => p.stats.maxCoopPlayers >= 2 },
  { id: 'coop_complete', cat: 'social',  rarity: 'uncommon',  icon: 'users',    name: 'Team victory',     desc: 'Complete a puzzle together with friends', target: 1, progress: statProg('coopPuzzles', 1), check: (p) => p.stats.coopPuzzles >= 1 },
  { id: 'coop_5',        cat: 'social',  rarity: 'rare',      icon: 'users',    name: 'Life of the party',        desc: 'Complete 5 puzzles in multiplayer', target: 5, progress: statProg('coopPuzzles', 5), check: (p) => p.stats.coopPuzzles >= 5 },
  { id: 'full_house',    cat: 'social',  rarity: 'epic',      icon: 'users',    name: 'Full house',           desc: 'Have 4 or more players in a room at once', target: 4, progress: statProg('maxCoopPlayers', 4), check: (p) => p.stats.maxCoopPlayers >= 4 },
  { id: 'friend_1',      cat: 'social',  rarity: 'common',    icon: 'users',    name: 'First friend',          desc: 'Add your first friend', target: 1, progress: statProg('friendCount', 1), check: (p) => (p.friends?.length || 0) >= 1 || p.stats.friendCount >= 1 },
  { id: 'friend_5',      cat: 'social',  rarity: 'rare',      icon: 'users',    name: 'Circle of friends',          desc: 'Have 5 friends in your friends list', target: 5, progress: statProg('friendCount', 5), check: (p) => (p.friends?.length || 0) >= 5 || p.stats.friendCount >= 5 },

  // --- Праздники и сезоны (seasonal) ---
  { id: 'holiday_winter',     cat: 'seasonal', rarity: 'rare',      icon: 'sparkle',  name: 'Winter magic',     desc: 'Play during Winter Holidays (Dec 20 - Jan 10)', check: (_p, ev) => hasHoliday(ev, 'winter') },
  { id: 'holiday_puzzle_day', cat: 'seasonal', rarity: 'epic',      icon: 'shape',    name: 'World Puzzle Day', desc: 'Play on International Puzzle Day (Jan 28 - 30)', check: (_p, ev) => hasHoliday(ev, 'puzzle_day') },
  { id: 'holiday_valentine',  cat: 'seasonal', rarity: 'rare',      icon: 'heart',    name: 'Heart to heart',   desc: 'Play during Valentine\'s Days (Feb 11 - 16)', check: (_p, ev) => hasHoliday(ev, 'valentine') },
  { id: 'holiday_spring',     cat: 'seasonal', rarity: 'rare',      icon: 'sparkle',  name: 'Spring blossom',   desc: 'Play during Spring Bloom or Easter', check: (_p, ev) => hasHoliday(ev, 'spring') },
  { id: 'holiday_fools',      cat: 'seasonal', rarity: 'epic',      icon: 'shuffle',  secret: true, name: 'Plot twist', desc: 'Snap pieces on April Fools\' Day (Apr 1)', check: (_p, ev) => hasHoliday(ev, 'fools') },
  { id: 'holiday_summer',     cat: 'seasonal', rarity: 'rare',      icon: 'star',     name: 'Endless sun',      desc: 'Play during the Summer Solstice (Jun 19 - 24)', check: (_p, ev) => hasHoliday(ev, 'summer') },
  { id: 'holiday_halloween',  cat: 'seasonal', rarity: 'rare',      icon: 'sparkle',  name: 'Midnight harvest', desc: 'Play during Halloween (Oct 24 - Nov 2)', check: (_p, ev) => hasHoliday(ev, 'halloween') },
  { id: 'holiday_friday13',   cat: 'seasonal', rarity: 'epic',      icon: 'star',     secret: true, name: 'Lucky thirteen', desc: 'Snap pieces on Friday the 13th', check: (_p, ev) => hasHoliday(ev, 'friday13') },
  { id: 'holiday_collector',  cat: 'seasonal', rarity: 'legendary', icon: 'crown',    name: 'Festival spirit',  desc: 'Unlock 3 seasonal holiday achievements', target: 3, progress: (p) => [Math.min(3, holidayCount(p)), 3], check: (p) => holidayCount(p) >= 3 },

  // --- Секретные (secret) ---
  { id: 'night_owl',     cat: 'secret',  rarity: 'uncommon',  icon: 'clock',    secret: true, name: 'Midnight puzzler',       desc: 'Snap pieces late at night (00:00-04:59)', check: (p, ev) => ev?.type === 'snap' && ev.hour >= 0 && ev.hour < 5 },
  { id: 'early_bird',    cat: 'secret',  rarity: 'uncommon',  icon: 'clock',    secret: true, name: 'Early riser',    desc: 'Snap pieces early in the morning (05:00-07:59)', check: (p, ev) => ev?.type === 'snap' && ev.hour >= 5 && ev.hour < 8 },
  { id: 'weekend_warrior', cat: 'secret', rarity: 'uncommon', icon: 'calendar', secret: true, name: 'Cozy weekend',   desc: 'Complete a puzzle on a Saturday or Sunday', check: (p) => (p.stats.weekendPuzzles || 0) >= 1 },
  { id: 'box_empty',     cat: 'secret',  rarity: 'uncommon',  icon: 'box',      secret: true, name: 'Down to the last piece', desc: 'Pour out every piece of a 100+ piece puzzle from the box', check: (p) => p.stats.boxEmptied >= 1 },
  { id: 'marathon_day',  cat: 'secret',  rarity: 'epic',      icon: 'clock',    secret: true, name: 'Marathoner',        desc: 'Spend 3 hours puzzling in a single day', check: (p) => Object.values(p.stats.daily || {}).some((d) => (d.activeMs || 0) >= 3 * 3600000) },
  { id: 'ach_25',        cat: 'secret',  rarity: 'epic',      icon: 'trophy',   secret: true, name: 'Trophy hunter', desc: 'Unlock 25 achievements', target: 25, progress: achCountProg(25), check: (p) => Object.keys(p.achievements || {}).length >= 25 },
  { id: 'ach_35',        cat: 'secret',  rarity: 'legendary', icon: 'trophy',   secret: true, name: 'Absolute master', desc: 'Unlock 35 achievements', target: 35, progress: achCountProg(35), check: (p) => Object.keys(p.achievements || {}).length >= 35 },
  { id: 'ach_50',        cat: 'secret',  rarity: 'legendary', icon: 'crown',    secret: true, name: 'Living legend', desc: 'Unlock 50 achievements', target: 50, progress: achCountProg(50), check: (p) => Object.keys(p.achievements || {}).length >= 50 },
];

export const ACH_MAP = Object.assign(Object.create(null), Object.fromEntries(ACHIEVEMENTS.map((a) => [a.id, a]))); // без прототипа: «__proto__» и «constructor» из чужих визиток не пройдут проверку

// ---------- XP и уровни ----------
export function xpToNextLevel(level) {
  const l = Math.max(1, Math.floor(level));
  return Math.round(100 + (l - 1) * 45 + Math.pow(l - 1, 1.5) * 18);
}

export function levelFromXp(totalXp) {
  let xp = Math.max(0, Math.floor(totalXp || 0));
  let level = 1;
  while (level < 100) {
    const need = xpToNextLevel(level);
    if (xp < need) return { level, current: xp, needed: need, progress: need ? xp / need : 0, totalXp: Math.max(0, Math.floor(totalXp || 0)) };
    xp -= need;
    level++;
  }
  return { level: 100, current: xp, needed: xpToNextLevel(100), progress: 1, totalXp: Math.max(0, Math.floor(totalXp || 0)) };
}

export function isUnlocked(item, profile) {
  if (!item?.unlock) return true;
  if (item.unlock.type === 'level') return levelFromXp(profile.xp).level >= item.unlock.value;
  if (item.unlock.type === 'ach') return !!profile.achievements?.[item.unlock.value];
  return false;
}

export function unlockHint(item) {
  if (!item?.unlock) return '';
  if (item.unlock.type === 'level') return `Level ${item.unlock.value}`;
  if (item.unlock.type === 'ach') return `Achievement "${ACH_MAP[item.unlock.value]?.name || item.unlock.value}"`;
  return '';
}

// ---------- Даты и серии ----------
export function dateKey(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function prevDateKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d - 1);
  return dateKey(dt.getTime());
}

export function calcStreak(daily, today = dateKey()) {
  if (!daily) return { current: 0, best: 0 };
  const active = new Set(Object.entries(daily).filter(([, v]) => (v.snaps || 0) > 0 || (v.activeMs || 0) >= 60000 || (v.puzzles || 0) > 0).map(([k]) => k));
  let current = 0;
  let cursor = active.has(today) ? today : prevDateKey(today);
  while (active.has(cursor)) {
    current++;
    cursor = prevDateKey(cursor);
  }
  const sorted = [...active].sort();
  let best = 0, run = 0, prev = null;
  for (const k of sorted) {
    if (prev && prevDateKey(k) === prev) run++;
    else run = 1;
    if (run > best) best = run;
    prev = k;
  }
  return { current, best };
}

function pruneDaily(daily) {
  const keys = Object.keys(daily).sort();
  if (keys.length <= 370) return;
  for (const k of keys.slice(0, keys.length - 370)) delete daily[k];
}

// ---------- Модель профиля ----------
export function emptyStats() {
  return {
    snaps: 0,
    puzzlesCompleted: 0,
    piecesCompleted: 0,
    maxPuzzlePieces: 0,
    activeMs: 0,
    roomsCreated: 0,
    tablesCreated: 0,
    videosExported: 0,
    flips: 0,
    coopPuzzles: 0,
    coopSnaps: 0,
    maxCoopPlayers: 1,
    fairPlayPuzzles: 0,
    fairPlayMaxPieces: 0,
    lockedFairPlayPuzzles: 0,
    lockedFairPlayRotPuzzles: 0,
    boxPuzzles: 0,
    zenPuzzles: 0,
    chaosRotPuzzles: 0,
    mysteryPuzzles: 0,
    rotFlipPuzzles: 0,
    doubleSidedPuzzles: 0,
    weekendPuzzles: 0,
    rotationPuzzles: 0,
    flipPuzzles: 0,
    squarePuzzles: 0,
    chaosMaxPuzzles: 0,
    fastPuzzles: 0,
    boxEmptied: 0,
    bestSnapBurst: 0,
    streakDays: 0,
    bestStreakDays: 0,
    friendCount: 0,
    daily: {},
    completedRoomIds: [],
    migratedRoomSnaps: {},
    migratedRoomMs: {},
  };
}

export function createProfile({ id, name = 'Player', color = '#e9a84c', avatarPreset = 'puzzle', now = Date.now() } = {}) {
  return {
    v: 1,
    id: id || ('p_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 7)),
    name: String(name || 'Player').trim().slice(0, 24) || 'Player',
    color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#e9a84c',
    bio: '',
    avatar: { kind: 'preset', id: AVATAR_MAP[avatarPreset] ? avatarPreset : 'puzzle' },
    frame: 'none',
    banner: 'warm_wood',
    title: 'newcomer',
    showcase: [],
    createdAt: now,
    lastActiveAt: now,
    xp: 0,
    achievements: {},
    stats: emptyStats(),
    friends: [],
    folders: [],
  };
}

export function migrateProfile(raw) {
  const base = createProfile({ id: raw?.id, name: raw?.name, color: raw?.color, now: raw?.createdAt || Date.now() });
  if (!raw || typeof raw !== 'object') return base;
  const p = {
    ...base,
    ...raw,
    v: 1,
    name: String(raw.name || base.name).trim().slice(0, 24) || 'Player',
    color: /^#[0-9a-f]{6}$/i.test(raw.color || '') ? raw.color : base.color,
    bio: String(raw.bio || '').slice(0, 120),
    avatar: raw.avatar?.kind === 'custom' && typeof raw.avatar.file === 'string'
      ? { kind: 'custom', file: raw.avatar.file }
      : { kind: 'preset', id: AVATAR_MAP[raw.avatar?.id] ? raw.avatar.id : 'puzzle' },
    frame: FRAME_MAP[raw.frame] ? raw.frame : 'none',
    banner: BANNER_MAP[raw.banner] ? raw.banner : 'warm_wood',
    title: TITLE_MAP[raw.title] ? raw.title : 'newcomer',
    showcase: Array.isArray(raw.showcase) ? raw.showcase.filter((id) => ACH_MAP[id]).slice(0, MAX_SHOWCASE) : [],
    xp: Math.max(0, Number(raw.xp) || 0),
    achievements: raw.achievements && typeof raw.achievements === 'object' ? { ...raw.achievements } : {},
    stats: { ...emptyStats(), ...(raw.stats || {}) },
    friends: Array.isArray(raw.friends) ? raw.friends.map(sanitizeFriend).filter(Boolean) : [],
    folders: sanitizeFolders(raw.folders),
  };
  if (!p.stats.daily || typeof p.stats.daily !== 'object') p.stats.daily = {};
  if (!Array.isArray(p.stats.completedRoomIds)) p.stats.completedRoomIds = [];
  if (!p.stats.migratedRoomSnaps || typeof p.stats.migratedRoomSnaps !== 'object') p.stats.migratedRoomSnaps = {};
  if (!p.stats.migratedRoomMs || typeof p.stats.migratedRoomMs !== 'object') p.stats.migratedRoomMs = {};
  p.stats.friendCount = Math.max(p.stats.friendCount || 0, p.friends.length);
  return p;
}

// ---------- Трекер событий и проверка достижений ----------
function touchDaily(p, ts, add = {}) {
  const k = dateKey(ts);
  const d = p.stats.daily[k] || (p.stats.daily[k] = { snaps: 0, activeMs: 0, puzzles: 0 });
  const wasInactive = !d.snaps && !d.puzzles && d.activeMs < 60000;
  if (add.snaps) d.snaps += add.snaps;
  if (add.activeMs) d.activeMs += add.activeMs;
  if (add.puzzles) d.puzzles += add.puzzles;
  pruneDaily(p.stats.daily);
  const st = calcStreak(p.stats.daily, k);
  p.stats.streakDays = st.current;
  p.stats.bestStreakDays = Math.max(p.stats.bestStreakDays || 0, st.best);
  const nowActive = d.snaps > 0 || d.puzzles > 0 || d.activeMs >= 60000;
  return wasInactive && nowActive ? 20 : 0; // бонус за активность дня
}

export function checkAchievements(p, ev = null, now = Date.now()) {
  const unlocked = [];
  // Два прохода - на случай мета-ачивок (ach_25 / ach_35)
  for (let pass = 0; pass < 2; pass++) {
    let found = false;
    for (const a of ACHIEVEMENTS) {
      if (p.achievements[a.id]) continue;
      if (a.check(p, ev)) {
        p.achievements[a.id] = now;
        const xp = RARITIES[a.rarity]?.xp || 25;
        p.xp += xp;
        unlocked.push({ ...a, xp });
        found = true;
      }
    }
    if (!found) break;
  }
  return unlocked;
}

export function applyProfileEvent(profile, ev) {
  const now = ev?.ts || Date.now();
  const oldLevel = levelFromXp(profile.xp).level;
  const xpBefore = profile.xp;
  const holiday = activeHoliday(now);
  const holidayIds = holidaysForDate(now).map((h) => h.id);
  const holidayMult = holiday ? (1 + holiday.xpBonus) : 1;
  const evWithMeta = ev ? { ...ev, holidays: holidayIds } : null;
  let changed = false;

  switch (ev?.type) {
    case 'snap': {
      const n = Math.max(1, ev.n | 0);
      profile.stats.snaps += n;
      if (ev.coop) profile.stats.coopSnaps += n;
      if (ev.burst > profile.stats.bestSnapBurst) profile.stats.bestSnapBurst = ev.burst;
      profile.xp += Math.round(n * 2 * holidayMult);
      profile.xp += touchDaily(profile, now, { snaps: n });
      profile.lastActiveAt = now;
      changed = true;
      break;
    }
    case 'tick': {
      const ms = Math.max(0, Math.min(300000, ev.ms | 0));
      if (ms > 0) {
        profile.stats.activeMs += ms;
        profile.xp += touchDaily(profile, now, { activeMs: ms });
        profile.lastActiveAt = now;
        changed = true;
      }
      break;
    }
    case 'complete': {
      const rid = ev.roomId ? String(ev.roomId) : null;
      if (!rid || !profile.stats.completedRoomIds.includes(rid)) {
        if (rid) profile.stats.completedRoomIds.push(rid);
        const pieces = Math.max(1, ev.pieces | 0);
        profile.stats.puzzlesCompleted += 1;
        profile.stats.piecesCompleted += pieces;
        if (pieces > profile.stats.maxPuzzlePieces) profile.stats.maxPuzzlePieces = pieces;
        if (ev.rotation) profile.stats.rotationPuzzles += 1;
        if (ev.flip) profile.stats.flipPuzzles += 1;
        if (ev.rotation && ev.flip && pieces >= 100) profile.stats.rotFlipPuzzles = (profile.stats.rotFlipPuzzles || 0) + 1;
        if (ev.doubleSided) profile.stats.doubleSidedPuzzles = (profile.stats.doubleSidedPuzzles || 0) + 1;
        if (ev.mystery) profile.stats.mysteryPuzzles = (profile.stats.mysteryPuzzles || 0) + 1;
        if (ev.style === 'square') profile.stats.squarePuzzles += 1;
        if ((ev.chaos | 0) >= 4) profile.stats.chaosMaxPuzzles += 1;
        if ((ev.chaos || 0) >= 3 && ev.rotation && pieces >= 100) profile.stats.chaosRotPuzzles = (profile.stats.chaosRotPuzzles || 0) + 1;
        if (ev.fairPlay && pieces >= 100) profile.stats.fairPlayPuzzles += 1;
        if (ev.fairPlay && pieces > (profile.stats.fairPlayMaxPieces || 0)) profile.stats.fairPlayMaxPieces = pieces;
        if (ev.fairPlay && ev.lockRules && pieces >= 100) profile.stats.lockedFairPlayPuzzles = (profile.stats.lockedFairPlayPuzzles || 0) + 1;
        if (ev.fairPlay && ev.lockRules && ev.rotation && pieces >= 200) profile.stats.lockedFairPlayRotPuzzles = (profile.stats.lockedFairPlayRotPuzzles || 0) + 1;
        if (ev.boxMode) profile.stats.boxPuzzles = (profile.stats.boxPuzzles || 0) + 1;
        if (ev.zen) profile.stats.zenPuzzles = (profile.stats.zenPuzzles || 0) + 1;
        if (ev.coop) profile.stats.coopPuzzles += 1;
        if (pieces >= 50 && ev.activeMs > 0 && ev.activeMs <= 5 * 60000) profile.stats.fastPuzzles += 1;
        const dow = new Date(now).getDay();
        if (dow === 0 || dow === 6) profile.stats.weekendPuzzles = (profile.stats.weekendPuzzles || 0) + 1;
        const mult = (1 + (ev.rotation ? 0.25 : 0) + (ev.flip ? 0.2 : 0) + (ev.fairPlay ? 0.35 : 0) + (ev.fairPlay && ev.lockRules ? 0.15 : 0)) * holidayMult;
        profile.xp += Math.max(25, Math.round(pieces * 0.6 * mult));
        profile.xp += touchDaily(profile, now, { puzzles: 1 });
        profile.lastActiveAt = now;
        changed = true;
      }
      break;
    }
    case 'roomCreate': {
      const n = Math.max(1, ev.n | 0);
      profile.stats.roomsCreated += n;
      profile.xp += 10 * n;
      profile.lastActiveAt = now;
      changed = true;
      break;
    }
    case 'tableCreate': {
      const n = Math.max(1, ev.n | 0);
      profile.stats.tablesCreated += n;
      profile.lastActiveAt = now;
      changed = true;
      break;
    }
    case 'videoExport':
      profile.stats.videosExported += 1;
      profile.xp += 25;
      profile.lastActiveAt = now;
      changed = true;
      break;
    case 'boxEmptied':
      if ((ev.pieces | 0) >= 100) {
        profile.stats.boxEmptied += 1;
        changed = true;
      }
      break;
    case 'coopPlayers': {
      const n = Math.max(1, ev.count | 0);
      if (n > profile.stats.maxCoopPlayers) {
        profile.stats.maxCoopPlayers = n;
        changed = true;
      }
      break;
    }
    case 'friendAdded': {
      profile.stats.friendCount = Math.max(profile.stats.friendCount || 0, profile.friends.length);
      changed = true;
      break;
    }
    case 'check':
      changed = true;
      break;
  }

  const unlocked = checkAchievements(profile, evWithMeta, now);
  if (unlocked.length) changed = true;
  const newLevel = levelFromXp(profile.xp).level;
  return {
    changed,
    xpGained: profile.xp - xpBefore,
    leveledUp: newLevel > oldLevel,
    oldLevel,
    newLevel,
    unlocked,
    holiday: holiday ? { id: holiday.id, name: holiday.name, xpBonus: holiday.xpBonus } : null,
  };
}

// Ретроактивный учёт уже существующих комнат при первом запуске/миграции
export function reconcileWithRooms(profile, rooms = []) {
  const now = Date.now();
  let changed = false;
  let totalRoomSnaps = 0;
  let totalRoomMs = 0;
  for (const r of rooms) {
    if (!r?.id) continue;
    totalRoomSnaps += Math.max(0, r.snaps | 0);
    totalRoomMs += Math.max(0, r.activeMs | 0);
    if (r.completedAt && !profile.stats.completedRoomIds.includes(r.id)) {
      applyProfileEvent(profile, {
        type: 'complete',
        roomId: r.id,
        pieces: r.pieces || 0,
        rotation: !!r.rotation,
        flip: !!r.flip,
        style: r.style,
        chaos: r.chaos,
        activeMs: r.activeMs || 0,
        ts: r.completedAt || now,
      });
      changed = true;
    }
  }
  if (totalRoomSnaps > profile.stats.snaps) {
    const diff = totalRoomSnaps - profile.stats.snaps;
    profile.stats.snaps = totalRoomSnaps;
    profile.xp += diff * 2;
    changed = true;
  }
  if (totalRoomMs > profile.stats.activeMs) {
    profile.stats.activeMs = totalRoomMs;
    changed = true;
  }
  if (rooms.length > profile.stats.roomsCreated) {
    profile.stats.roomsCreated = rooms.length;
    changed = true;
  }
  const unlocked = checkAchievements(profile, { type: 'check' }, now);
  if (unlocked.length) changed = true;
  return { changed, unlocked };
}

// ---------- Визитка для мультиплеера и её валидация ----------
export function buildProfileCard(profile, avatarData = null) {
  const lv = levelFromXp(profile.xp);
  const card = {
    uid: profile.id,
    name: profile.name,
    color: profile.color,
    bio: profile.bio || '',
    level: lv.level,
    title: profile.title,
    frame: profile.frame,
    banner: profile.banner,
    avatarKind: avatarData ? 'custom' : 'preset',
    avatarPreset: profile.avatar?.kind === 'preset' ? profile.avatar.id : 'puzzle',
    showcase: (profile.showcase || []).filter((id) => profile.achievements?.[id]).slice(0, MAX_SHOWCASE),
    stats: {
      puzzles: profile.stats.puzzlesCompleted || 0,
      snaps: profile.stats.snaps || 0,
      activeMs: profile.stats.activeMs || 0,
      achievements: Object.keys(profile.achievements || {}).length,
    },
  };
  if (avatarData && typeof avatarData === 'string' && avatarData.length <= CARD_MAX_AVATAR_BYTES) {
    card.avatarData = avatarData;
  }
  return card;
}

const DATA_IMG_RE = /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/;

export function sanitizeCard(raw, fallback = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const uid = typeof raw.uid === 'string' && /^[a-z0-9_-]{3,40}$/i.test(raw.uid) ? raw.uid : null;
  const name = String(raw.name || fallback.name || 'Player').trim().slice(0, 24) || 'Player';
  const color = /^#[0-9a-f]{6}$/i.test(raw.color || '') ? raw.color : (fallback.color || '#e0a030');
  const bio = String(raw.bio || '').trim().slice(0, 120);
  const level = Math.max(1, Math.min(100, (raw.level | 0) || 1));
  const title = TITLE_MAP[raw.title] ? raw.title : 'newcomer';
  const frame = FRAME_MAP[raw.frame] ? raw.frame : 'none';
  const banner = BANNER_MAP[raw.banner] ? raw.banner : 'warm_wood';
  const avatarPreset = AVATAR_MAP[raw.avatarPreset] ? raw.avatarPreset : 'puzzle';
  let avatarData = null;
  if (raw.avatarKind === 'custom' && typeof raw.avatarData === 'string' && raw.avatarData.length <= CARD_MAX_AVATAR_BYTES && DATA_IMG_RE.test(raw.avatarData)) {
    avatarData = raw.avatarData;
  }
  const showcase = Array.isArray(raw.showcase) ? raw.showcase.filter((id) => typeof id === 'string' && ACH_MAP[id]).slice(0, MAX_SHOWCASE) : [];
  const st = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  return {
    uid,
    name,
    color,
    bio,
    level,
    title,
    frame,
    banner,
    avatarKind: avatarData ? 'custom' : 'preset',
    avatarPreset,
    avatarData,
    showcase,
    stats: {
      puzzles: Math.max(0, Math.min(1e6, st.puzzles | 0)),
      snaps: Math.max(0, Math.min(1e8, st.snaps | 0)),
      activeMs: Math.max(0, Math.min(1e12, Number(st.activeMs) || 0)),
      achievements: Math.max(0, Math.min(ACHIEVEMENTS.length, st.achievements | 0)),
    },
  };
}

// ---------- Друзья и децентрализованный код визитки ----------
export function sanitizeFriend(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const uid = typeof raw.uid === 'string' && /^[a-z0-9_-]{3,40}$/i.test(raw.uid) ? raw.uid : null;
  if (!uid) return null;
  return {
    uid,
    name: String(raw.name || 'Friend').trim().slice(0, 24) || 'Friend',
    color: /^#[0-9a-f]{6}$/i.test(raw.color || '') ? raw.color : '#e9a84c',
    bio: String(raw.bio || '').slice(0, 120),
    level: Math.max(1, Math.min(100, (raw.level | 0) || 1)),
    title: TITLE_MAP[raw.title] ? raw.title : 'newcomer',
    frame: FRAME_MAP[raw.frame] ? raw.frame : 'none',
    banner: BANNER_MAP[raw.banner] ? raw.banner : 'warm_wood',
    avatarPreset: AVATAR_MAP[raw.avatarPreset] ? raw.avatarPreset : 'puzzle',
    avatarData: typeof raw.avatarData === 'string' && raw.avatarData.length <= CARD_MAX_AVATAR_BYTES && DATA_IMG_RE.test(raw.avatarData) ? raw.avatarData : null,
    showcase: Array.isArray(raw.showcase) ? raw.showcase.filter((id) => ACH_MAP[id]).slice(0, MAX_SHOWCASE) : [],
    stats: {
      puzzles: Math.max(0, raw.stats?.puzzles | 0),
      snaps: Math.max(0, raw.stats?.snaps | 0),
      activeMs: Math.max(0, Number(raw.stats?.activeMs) || 0),
      achievements: Math.max(0, raw.stats?.achievements | 0),
    },
    addedAt: Number(raw.addedAt) || Date.now(),
    lastSeenAt: Number(raw.lastSeenAt) || Date.now(),
    lastAddress: typeof raw.lastAddress === 'string' ? raw.lastAddress.trim().slice(0, 120) : '',
    note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 120) : '',
    coopSessions: Math.max(0, raw.coopSessions | 0),
    coopPuzzles: Math.max(0, raw.coopPuzzles | 0),
    coopMs: Math.max(0, Number(raw.coopMs) || 0),
  };
}

export function upsertFriendFromCard(profile, card, extra = {}) {
  const c = sanitizeCard(card);
  if (!c?.uid || c.uid === profile.id) return null;
  const now = Date.now();
  const idx = profile.friends.findIndex((f) => f.uid === c.uid);
  if (idx >= 0) {
    const prev = profile.friends[idx];
    const next = sanitizeFriend({
      ...prev,
      name: c.name,
      color: c.color,
      bio: c.bio,
      level: c.level,
      title: c.title,
      frame: c.frame,
      banner: c.banner,
      avatarPreset: c.avatarPreset,
      avatarData: c.avatarData || prev.avatarData,
      showcase: c.showcase,
      stats: c.stats,
      lastSeenAt: now,
      lastAddress: extra.address || prev.lastAddress,
    });
    profile.friends[idx] = next;
    return { friend: next, added: false };
  }
  const friend = sanitizeFriend({
    ...c,
    addedAt: now,
    lastSeenAt: now,
    lastAddress: extra.address || '',
    note: extra.note || '',
    coopSessions: extra.coopSessions || 0,
    coopPuzzles: extra.coopPuzzles || 0,
    coopMs: extra.coopMs || 0,
  });
  profile.friends.push(friend);
  profile.stats.friendCount = Math.max(profile.stats.friendCount || 0, profile.friends.length);
  return { friend, added: true };
}

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = typeof btoa === 'function' ? btoa(bin) : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s) {
  let b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  let bytes;
  if (typeof atob === 'function') {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new Uint8Array(Buffer.from(b64, 'base64'));
  }
  return new TextDecoder().decode(bytes);
}

export function encodeFriendCode(profile, address = '') {
  const lv = levelFromXp(profile.xp);
  const payload = {
    u: profile.id,
    n: profile.name,
    c: profile.color,
    l: lv.level,
    t: profile.title,
    f: profile.frame,
    b: profile.banner,
    a: profile.avatar?.kind === 'preset' ? profile.avatar.id : 'puzzle',
    o: profile.bio || '',
    s: (profile.showcase || []).slice(0, MAX_SHOWCASE),
    p: profile.stats.puzzlesCompleted || 0,
    k: profile.stats.snaps || 0,
    m: profile.stats.activeMs || 0,
    h: Object.keys(profile.achievements || {}).length,
  };
  if (address && typeof address === 'string' && address.trim()) payload.r = address.trim().slice(0, 120);
  return 'PR1:' + toBase64Url(JSON.stringify(payload));
}

export function decodeFriendCode(code) {
  if (typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (!trimmed.startsWith('PR1:')) return null;
  try {
    const obj = JSON.parse(fromBase64Url(trimmed.slice(4)));
    if (!obj || typeof obj !== 'object') return null;
    const card = sanitizeCard({
      uid: obj.u,
      name: obj.n,
      color: obj.c,
      level: obj.l,
      title: obj.t,
      frame: obj.f,
      banner: obj.b,
      avatarKind: 'preset',
      avatarPreset: obj.a,
      bio: obj.o,
      showcase: obj.s,
      stats: { puzzles: obj.p, snaps: obj.k, activeMs: obj.m, achievements: obj.h },
    });
    if (!card?.uid) return null;
    return { card, address: typeof obj.r === 'string' ? obj.r.trim().slice(0, 120) : '' };
  } catch {
    return null;
  }
}
