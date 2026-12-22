// Pure seasonal & holiday calendar engine (no DOM/Node dependencies).
// Detects active real-world holidays and computes Gregorian Easter automatically.

export function gregorianEaster(year) {
  // Anonymous Gregorian algorithm (Meeus/Jones/Butcher)
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = March, 4 = April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

export const HOLIDAYS = [
  {
    id: 'winter',
    achId: 'holiday_winter',
    name: 'Winter Holidays',
    subtitle: 'Cozy lights, snow outside, and festive puzzling',
    rewardHint: 'Play a puzzle to unlock "Winter Magic", Frost Crystal frame & Winter Wonderland banner',
    xpBonus: 0.25,
    accent: '#60a5fa',
    accent2: '#fde68a',
    bannerCss: 'linear-gradient(125deg, #10243d 0%, #1d4268 48%, #2e3458 100%)',
    confetti: ['#60a5fa', '#bae6fd', '#ffffff', '#fde68a', '#f87171', '#34d399'],
    particles: 'snow',
    icon: 'sparkle',
    matches(d) {
      const m = d.getMonth() + 1, day = d.getDate();
      return (m === 12 && day >= 20) || (m === 1 && day <= 10);
    },
  },
  {
    id: 'puzzle_day',
    achId: 'holiday_puzzle_day',
    name: 'World Puzzle Day',
    subtitle: 'Celebrating jigsaw lovers everywhere (Jan 28 - 30)',
    rewardHint: 'Snap pieces to unlock "World Puzzle Day" & Golden Piece frame',
    xpBonus: 0.35,
    accent: '#f5b841',
    accent2: '#fde68a',
    bannerCss: 'linear-gradient(125deg, #3c260a 0%, #7d4f16 50%, #2d1e0c 100%)',
    confetti: ['#f5b841', '#fde68a', '#fb923c', '#60a5fa', '#34d399', '#ffffff'],
    particles: 'sparkles',
    icon: 'shape',
    matches(d) {
      const m = d.getMonth() + 1, day = d.getDate();
      return m === 1 && day >= 28 && day <= 30;
    },
  },
  {
    id: 'valentine',
    achId: 'holiday_valentine',
    name: 'Valentine\'s Days',
    subtitle: 'Warm hearts and cozy co-op tables',
    rewardHint: 'Snap pieces to unlock "Heart to Heart" & Rose Velvet banner',
    xpBonus: 0.20,
    accent: '#f472b6',
    accent2: '#fda4af',
    bannerCss: 'linear-gradient(125deg, #3b1328 0%, #7a234c 52%, #4a1936 100%)',
    confetti: ['#f472b6', '#fb7185', '#fda4af', '#fbcfe8', '#ffffff', '#fde68a'],
    particles: 'sparkles',
    icon: 'heart',
    matches(d) {
      const m = d.getMonth() + 1, day = d.getDate();
      return m === 2 && day >= 11 && day <= 16;
    },
  },
  {
    id: 'fools',
    achId: 'holiday_fools',
    name: 'April Fools\' Day',
    subtitle: 'Expect the unexpected - try Mystery Randomizer!',
    rewardHint: 'Snap pieces on April 1 to unlock "Plot Twist" & Trickster title',
    xpBonus: 0.25,
    accent: '#c084fc',
    accent2: '#34d399',
    bannerCss: 'linear-gradient(125deg, #2a1447 0%, #5b2587 48%, #1d4d4f 100%)',
    confetti: ['#c084fc', '#34d399', '#facc15', '#fb7185', '#38bdf8'],
    particles: 'sparkles',
    icon: 'sparkle',
    matches(d) {
      return d.getMonth() + 1 === 4 && d.getDate() === 1;
    },
  },
  {
    id: 'spring',
    achId: 'holiday_spring',
    name: 'Spring Bloom',
    subtitle: 'Fresh blossoms and sunlit puzzles',
    rewardHint: 'Snap pieces to unlock "Spring Blossom" & Spring Meadow banner',
    xpBonus: 0.20,
    accent: '#4ade80',
    accent2: '#f9a8d4',
    bannerCss: 'linear-gradient(125deg, #163322 0%, #2a6342 52%, #4a3552 100%)',
    confetti: ['#4ade80', '#86efac', '#f9a8d4', '#fde047', '#ffffff'],
    particles: 'petals',
    icon: 'sparkle',
    matches(d) {
      const m = d.getMonth() + 1, day = d.getDate();
      if (m === 3 && day >= 20 && day <= 23) return true;
      const e = gregorianEaster(d.getFullYear());
      const easterTs = new Date(d.getFullYear(), e.month - 1, e.day).getTime();
      const curTs = new Date(d.getFullYear(), d.getMonth(), day).getTime();
      const diffDays = Math.round((curTs - easterTs) / 86400000);
      return diffDays >= -3 && diffDays <= 4;
    },
  },
  {
    id: 'summer',
    achId: 'holiday_summer',
    name: 'Summer Solstice',
    subtitle: 'Longest days of the year, golden light on the table',
    rewardHint: 'Snap pieces to unlock "Endless Sun" & Golden Summer banner',
    xpBonus: 0.20,
    accent: '#fbbf24',
    accent2: '#fb923c',
    bannerCss: 'linear-gradient(125deg, #3d240b 0%, #995314 52%, #1e4d6b 100%)',
    confetti: ['#fbbf24', '#fb923c', '#38bdf8', '#fde68a', '#ffffff'],
    particles: 'sparkles',
    icon: 'sparkle',
    matches(d) {
      const m = d.getMonth() + 1, day = d.getDate();
      return m === 6 && day >= 19 && day <= 24;
    },
  },
  {
    id: 'halloween',
    achId: 'holiday_halloween',
    name: 'Spooky Season',
    subtitle: 'Candlelight, autumn shadows, and mysterious puzzles',
    rewardHint: 'Play during Halloween to unlock "Midnight Harvest", Jack-o\'-Lantern frame & Haunted Moon banner',
    xpBonus: 0.25,
    accent: '#fb923c',
    accent2: '#c084fc',
    bannerCss: 'linear-gradient(125deg, #1f1126 0%, #4b1d3f 48%, #7c2d12 100%)',
    confetti: ['#fb923c', '#c084fc', '#a3e635', '#f59e0b', '#e2e8f0'],
    particles: 'embers',
    icon: 'sparkle',
    matches(d) {
      const m = d.getMonth() + 1, day = d.getDate();
      return (m === 10 && day >= 24) || (m === 11 && day <= 2);
    },
  },
  {
    id: 'friday13',
    achId: 'holiday_friday13',
    name: 'Friday the 13th',
    subtitle: 'A rare lucky day for fearless puzzlers',
    rewardHint: 'Snap pieces today to unlock "Lucky Thirteen" & Lucky 13 title',
    xpBonus: 0.20,
    accent: '#a78bfa',
    accent2: '#f43f5e',
    bannerCss: 'linear-gradient(125deg, #121024 0%, #2d1b4e 52%, #3b1322 100%)',
    confetti: ['#a78bfa', '#f43f5e', '#e2e8f0', '#6366f1'],
    particles: 'sparkles',
    icon: 'sparkle',
    matches(d) {
      return d.getDay() === 5 && d.getDate() === 13;
    },
  },
];

export const HOLIDAY_MAP = Object.assign(Object.create(null), Object.fromEntries(HOLIDAYS.map((h) => [h.id, h])));

export function holidaysForDate(ts = Date.now()) {
  const d = ts instanceof Date ? ts : new Date(ts);
  return HOLIDAYS.filter((h) => h.matches(d));
}

export function activeHoliday(ts = Date.now()) {
  const list = holidaysForDate(ts);
  if (!list.length) return null;
  // Prefer higher XP bonus (e.g., April Fools / Puzzle Day / Winter over overlapping events)
  return list.slice().sort((a, b) => b.xpBonus - a.xpBonus)[0];
}
