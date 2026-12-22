// Room helpers ("cheats") and rule presets shared between room creation and in-game rules.
export const CHEATS = [
  ['noPreview', 'Reference picture', 'Picture window (R)'],
  ['noGhost', 'Ghost image', 'Semi-transparent picture under the assembled part (O)'],
  ['noEdgeHighlight', 'Edge highlight', 'Dim everything except edge pieces (B)'],
  ['noAutoEdges', 'Auto-sort: edges and middle', ''],
  ['noAutoColor', 'Auto-sort: by colour', ''],
  ['noAutoShape', 'Auto-sort: by shape', ''],
  ['noSpreadAll', 'Lay out all pieces neatly', 'And "Pour and lay out" for the box'],
  ['noAlign', 'Lay out the selection neatly', 'Space and the menu item'],
  ['noMinimap', 'Mini-map', ''],
  ['noMagnifier', 'Magnifier', ''],
];

const ALL_KEYS = CHEATS.map(([k]) => k);

function allowOnly(allowed) {
  const set = new Set(allowed);
  const out = {};
  for (const k of ALL_KEYS) out[k] = !set.has(k);
  return out;
}

export const RULE_PRESETS = [
  {
    id: 'fair',
    name: 'Fair play',
    desc: 'Pure jigsaw: no preview, ghost, highlights, or auto-sorting',
    patch: allowOnly([]),
  },
  {
    id: 'normal',
    name: 'Normal',
    desc: 'Like a real table: reference picture, minimap, magnifier and tidy layout, no cheats',
    patch: allowOnly(['noPreview', 'noMinimap', 'noMagnifier', 'noSpreadAll', 'noAlign']),
  },
  {
    id: 'assisted',
    name: 'Assisted',
    desc: 'Normal helpers plus edge highlight and edge/middle auto-sort',
    patch: allowOnly(['noPreview', 'noMinimap', 'noMagnifier', 'noSpreadAll', 'noAlign', 'noEdgeHighlight', 'noAutoEdges']),
  },
  {
    id: 'all',
    name: 'All helpers',
    desc: 'Every helper enabled, including ghost overlay and full auto-sort',
    patch: allowOnly(ALL_KEYS),
  },
];

export function matchRulePreset(opts) {
  if (!opts) return null;
  for (const p of RULE_PRESETS) {
    if (ALL_KEYS.every((k) => !!opts[k] === !!p.patch[k])) return p.id;
  }
  return null;
}

export function rulePresetById(id) {
  return RULE_PRESETS.find((p) => p.id === id) || null;
}
