// Диалоги и чат игрового экрана

import { CHEATS, RULE_PRESETS, matchRulePreset } from './rules.js';
import { el, modal, toast, fmtTime, fmtDate, PALETTE, MARKERS, confirmBox } from './ui.js';
import { iconSvg } from './icons.js';
import { RIGHTS } from '../../shared/room-logic.js';
import { ACTIONS, ZONE_ACTIONS, activeBindingsOf, zoneBindingsOf, prettyKey } from './keys.js';
import { getSettings, setSettings } from './settings.js';
export { openSettings } from './settings-ui.js';
import { sfx } from './sound.js';
import { CUT_STYLES, cutStyleName } from '../../shared/geometry.js';
import { RARITIES } from '../../shared/profile-logic.js';
import { activeHoliday } from '../../shared/holidays.js';
import { renderAvatar, openPlayerCardModal } from './profile-ui.js';
import { platform } from './platform.js';
import { t } from './i18n.js';

// ---------------- чат ----------------
export class ChatBox {
  constructor(game) {
    this.game = game;
    this.list = el('div', { class: 'chat-list' });
    this.input = el('input', { class: 'chat-input', placeholder: 'Message… (Enter)', maxlength: 500 });
    this.root = el('div', { class: 'chat solo' }, this.list, this.input);
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const text = this.input.value.trim();
        if (text) game.client.send({ t: 'chat', text });
        this.input.value = '';
        this.input.blur();
      } else if (e.key === 'Escape') this.input.blur();
    });
    this.input.addEventListener('focus', () => this.root.classList.add('active'));
    this.input.addEventListener('blur', () => this.root.classList.remove('active'));
  }
  focus() { if (!this.root.classList.contains('solo')) this.input.focus(); }
  clear() { this.list.innerHTML = ''; }
  push(node) {
    this.list.append(node);
    while (this.list.children.length > 60) this.list.firstChild.remove();
    this.list.scrollTop = this.list.scrollHeight;
    setTimeout(() => node.classList.add('old'), (getSettings().chatFade || 12) * 1000);
  }
  add(m) {
    this.push(el('div', { class: 'chat-msg', 'data-notr': '' }, el('b', { style: { color: m.color } }, m.from + ': '), m.text));
    if (m.from !== getSettings().nickname && !getSettings().muteChat) sfx.message();
  }
  system(text) { this.push(el('div', { class: 'chat-msg sys' }, text)); }
  achievement(name, color, ach) {
    const rar = RARITIES[ach.rarity] || RARITIES.common;
    this.push(el('div', { class: 'chat-msg ach', style: { '--rar': rar.color } },
      el('span', { class: 'chat-ach-ic', html: iconSvg(ach.icon || 'trophy', 14) }),
      el('b', { 'data-notr': '', style: { color: color || 'var(--accent2)' } }, name),
      ' ',
      el('span', {}, 'unlocked an achievement'),
      ' «',
      el('span', { class: 'chat-ach-name' }, ach.name),
      '»',
    ));
  }
}

// ---------------- сеть / приглашение ----------------
export async function openInvite(game) {
  const C = game.client;
  const body = el('div', { class: 'invite' });
  let offPlayers = null;
  let offTunnel = null;
  let closed = false;
  let renderSeq = 0;
  let lanOpen = null;
  let tunnelBox = null;
  const errMsg = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  modal({
    title: C.isHost ? 'Network play' : 'Network',
    body,
    width: 600,
    onClose: () => {
      closed = true;
      offPlayers?.();
      offTunnel?.();
    },
  });

  const startTunnel = async (port) => {
    try {
      await platform.tunnelStart(port);
    } catch (e) {
      toast(errMsg(e), 'error', 5000);
    }
  };

  const renderTunnelBox = (box, tun) => {
    if (!box) return;
    if (tun?.state === 'open') {
      box.replaceChildren(
        el('div', { class: 'tunnel-head' },
          el('span', { class: 'lan-on' }, '● Shareable link is ready'),
          el('button', { class: 'btn small danger', onclick: () => platform.tunnelStop() }, 'Stop')),
        el('div', { class: 'addr' },
          el('code', { class: 'tunnel-url', title: tun.url, 'data-notr': '' }, tun.url),
          el('button', { class: 'btn small primary', onclick: () => { platform.copy(tun.url); toast('Copied: ' + tun.url, 'info', 1500); } }, 'Copy')),
        el('div', { class: 'sp-muted' }, 'Works over the internet without a VPN while the room is open. Each restart generates a new link.'),
      );
      return;
    }
    if (tun?.state === 'downloading') {
      const pct = Math.round((tun.progress || 0) * 100);
      box.replaceChildren(
        el('div', { class: 'row' },
          el('span', {}, `Downloading cloudflared… ${pct}%`),
          el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: pct + '%' } })),
          el('button', { class: 'btn small', onclick: () => platform.tunnelStop() }, 'Cancel')),
        el('div', { class: 'sp-muted' }, 'Downloaded once (~55 MB) to create a link via Cloudflare.'),
      );
      return;
    }
    if (tun?.state === 'starting') {
      box.replaceChildren(
        el('div', { class: 'row' },
          el('span', { class: 'tunnel-wait' }, 'Starting Cloudflare tunnel…'),
          el('button', { class: 'btn small', onclick: () => platform.tunnelStop() }, 'Cancel')),
      );
      return;
    }
    if (tun?.state === 'error') {
      box.replaceChildren(
        el('div', { class: 'tunnel-err' }, 'Couldn\'t start the tunnel: ' + (tun.error || '')),
        el('div', { class: 'row' },
          el('button', { class: 'btn small primary', onclick: () => startTunnel() }, 'Retry'),
          el('button', { class: 'btn small', onclick: () => platform.tunnelStop() }, 'Hide')),
      );
      return;
    }
    box.replaceChildren(
      el('div', { class: 'row' },
        el('span', { class: 'addr-hint' }, 'Play over the internet without a VPN - creates a temporary link via Cloudflare.'),
        el('button', { class: 'btn primary', onclick: () => startTunnel() }, 'Create link')),
    );
  };

  const render = async (tunnelStOverride = null) => {
    const seq = ++renderSeq;
    const players = el('div', { class: 'player-list' }, ...C.players.map((p) => {
      const pBtn = el('button', {
        class: 'player-info-btn',
        title: 'Player card',
        onclick: () => openPlayerCardModal(p, game),
      },
        renderAvatar(p.card || p, { size: 28 }),
        el('span', { class: 'player-name', ...(p.name === 'Player' ? {} : { 'data-notr': '' }) }, p.name),
      );
      const row = el('div', { class: 'player' },
        pBtn, p.host ? el('span', { class: 'tag' }, 'host') : null, p.id === C.you ? el('span', { class: 'tag' }, 'you') : null);
      if (!C.isHost || p.host) return row;
      row.append(el('button', { class: 'btn small', 'data-tip': 'Puts the pieces this player moved back where they were', onclick: () => C.send({ t: 'revert', id: p.id }), html: iconSvg('undo', 14) + '<span>Undo moves of the last 30 s</span>' }));
      row.append(el('button', { class: 'btn small danger', onclick: async () => { if (await confirmBox(`Kick ${p.name} from the room?`, 'Kick')) C.send({ t: 'kick', id: p.id }); }, html: iconSvg('kick', 14) + '<span>Kick</span>' }));
      const rights = el('div', { class: 'rights' }, ...Object.entries(RIGHTS).map(([k, label]) => {
        const i = el('input', { type: 'checkbox', checked: p.rights?.[k] !== false });
        i.addEventListener('change', () => C.send({ t: 'perms', name: p.name, rights: { [k]: i.checked } }));
        return el('label', { class: 'check small' }, i, label);
      }));
      return el('div', { class: 'player-card' }, row, rights);
    }));
    if (!C.isHost) {
      lanOpen = null;
      tunnelBox = null;
      const me = C.me;
      body.replaceChildren(
        el('p', {}, 'You\'re connected to your friend\'s room. Everything you do is visible to both of you.'), el('h4', {}, 'In the room'), players,
        ...(me?.rights ? [el('div', {}, el('h4', {}, 'What you\'re allowed to do'), el('div', { class: 'rights' }, ...Object.entries(RIGHTS).map(([k, label]) => el('div', { class: 'check small' + (me.rights[k] ? '' : ' no') }, me.rights[k] ? '✓ ' : '✗ ', label))))] : []),
      );
      return;
    }
    const [st, tun] = await Promise.all([
      platform.lanStatus(),
      tunnelStOverride ? Promise.resolve(tunnelStOverride) : platform.tunnelStatus(),
    ]);
    if (closed || seq !== renderSeq) return;
    if (!st.open) {
      lanOpen = false;
      tunnelBox = null;
      const port = el('input', { class: 'input small', type: 'number', value: getSettings().lastPort, min: 1024, max: 65535 });
      const btnLink = el('button', {
        class: 'btn primary', onclick: async () => {
          btnLink.disabled = true;
          try {
            const p = +port.value || 47800;
            setSettings({ lastPort: p });
            await platform.tunnelStart(p);
          } catch (e) {
            toast(errMsg(e), 'error', 5000);
            btnLink.disabled = false;
          }
        },
      }, 'Open via link');
      body.replaceChildren(
        el('p', {}, 'Open the room to the network - your friend can join via an internet link without a VPN or using your IP.'),
        el('div', { class: 'row' }, el('label', {}, 'Port: '), port, btnLink,
          el('button', {
            class: 'btn', onclick: async () => {
              try {
                setSettings({ lastPort: +port.value || 47800 });
                await platform.lanStart(+port.value || 47800);
                render();
              } catch (e) { toast(errMsg(e), 'error', 5000); }
            },
          }, 'Open to network')),
        el('h4', {}, 'In the room'), players,
      );
      return;
    }
    lanOpen = true;
    tunnelBox = el('div', { class: 'tunnel-box' });
    renderTunnelBox(tunnelBox, tun);
    const addrList = el('div', { class: 'addr-list' });
    for (const a of st.addresses) {
      const full = `${a.address}:${st.port}`;
      addrList.append(el('div', { class: 'addr' },
        el('code', {}, full),
        el('span', { class: 'addr-hint' }, a.hint || a.name),
        el('button', { class: 'btn small', onclick: () => { platform.copy(full); toast('Copied: ' + full, 'info', 1500); } }, 'Copy')));
    }
    if (!st.addresses.length) addrList.append(el('div', { class: 'sp-muted' }, 'No network adapters found. Connect to a network or to Radmin VPN / ZeroTier / Tailscale.'));
    body.replaceChildren(
      el('div', { class: 'lan-on' }, '● Room is open to network, port ', el('b', {}, st.port)),
      el('h4', {}, 'Over the internet (no VPN)'),
      tunnelBox,
      el('h4', {}, 'Local network and VPN'),
      el('p', {}, 'Send your friend one of the addresses. They press "Join a friend" in the room list and paste it.'),
      addrList,
      el('details', {}, el('summary', {}, 'If you\'re not on the same network / it won\'t connect'),
        el('ul', {},
          el('li', {}, 'Press "Create link" above to share the room via Cloudflare without installing a VPN.'),
          el('li', {}, 'Or both install Radmin VPN, ZeroTier or Tailscale and join the same network, then use that program\'s address.'),
          el('li', {}, 'On first launch Windows will ask about the firewall - press "Allow" (private networks).'),
          el('li', {}, 'Your friend needs the same app version.'))),
      el('h4', {}, 'In the room'), players,
      el('div', { class: 'row' }, el('button', { class: 'btn danger', onclick: async () => { await platform.lanStop(); render(); } }, 'Close to network')),
    );
  };
  render();
  offPlayers = C.on('players', () => render());
  if (C.isHost && platform.onTunnelStatus) {
    offTunnel = platform.onTunnelStatus((tun) => {
      if (closed) return;
      if (lanOpen && tunnelBox && tunnelBox.isConnected) renderTunnelBox(tunnelBox, tun);
      else render(tun);
    });
  }
}

// ---------------- статистика ----------------
export function openStats(game) {
  const C = game.client;
  const s = C.state.stats;
  const snaps = Object.entries(s.snaps || {}).sort((a, b) => b[1] - a[1]);
  const total = snaps.reduce((a, [, n]) => a + n, 0);
  const onTables = C.geo.count - C.boxCount();
  const rows = [
    ['Pieces', C.geo.count + ` (${C.geo.cols}×${C.geo.rows})`],
    ['Cut', (C.state.puzzle.style === 'square' ? 'Squares, ' : '') + (cutStyleName(C.state.puzzle.chaos))],
    ['Rotation', C.state.options.rotation ? 'on' : 'off'],
    ['Assembled', (C.progress() * 100).toFixed(1) + '%'],
    ['Groups on tables', Object.keys(C.state.groups).length - C.boxCount()],
    ['Poured from the box', `${onTables} of ${C.geo.count}`],
    ['Mini-tables', C.state.tables.length - 1],
    ['Assembly time', fmtTime(s.activeMs || 0)],
    ['Moves', s.moves || 0],
    ['Flips', s.flips || 0],
    ['Created', fmtDate(C.state.createdAt)],
    ['Completed', s.completedAt ? fmtDate(s.completedAt) : 'not yet'],
  ];
  const speed = s.activeMs > 60000 && total ? (total / (s.activeMs / 60000)).toFixed(1) + ' joins/min' : '-';
  rows.push(['Speed', speed]);
  modal({
    title: 'Room stats', width: 520,
    body: el('div', {},
      el('table', { class: 'stats' }, ...rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, String(v))))),
      el('h4', {}, 'Joins by player'),
      snaps.length ? el('div', { class: 'snap-bars' }, ...snaps.map(([name, n]) => el('div', { class: 'snap-bar' },
        el('span', { class: 'snap-name' }, name),
        el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (n / total * 100) + '%' } })),
        el('span', { class: 'snap-n' }, n),
        el('span', { class: 'snap-n' }, '★ ' + ((C.state.stats.points || {})[name] || 0))))) : el('div', { class: 'sp-muted' }, 'No joins yet'),
    ),
  });
}

// ---------------- правила комнаты ----------------

export function openRoomSettings(game) {
  const C = game.client;
  const o = C.state.options;
  const can = C.can('rules');
  const localOpts = { ...o };
  const inputs = {};
  const presetBtns = new Map();
  const presetDesc = el('div', { class: 'set-hint rules-preset-desc' });
  const lockBanner = el('div', { class: 'rules-locked-banner' + (localOpts.lockRules ? '' : ' hidden') },
    el('span', { html: iconSvg('lock', 15) }),
    el('span', {}, 'Rules are locked for this room and cannot be changed mid-game.'));
  const lockedSummary = el('div', { class: 'rules-locked-summary' + (localOpts.lockRules ? '' : ' hidden') });
  const sharedHint = el('p', { class: 'sp-muted' + (localOpts.lockRules ? ' hidden' : '') },
    can ? 'Rules are shared by every player in the room.' : 'Only the host (or someone they allowed) can change the rules.');
  let flipUpBtn = null;
  let lockNowBtn = null;
  let editableRulesWrap = null;
  const snapVal = el('span', { class: 'set-val' }, Math.round((o.snap ?? 0.22) * 100) + '%');
  const snap = el('input', { type: 'range', min: 0.08, max: 0.45, step: 0.01, value: o.snap ?? 0.22, disabled: !can });

  const renderLockedSummary = () => {
    const preset = RULE_PRESETS.find((x) => x.id === matchRulePreset(localOpts));
    const allowedHelpers = CHEATS.filter(([k]) => !localOpts[k]).map(([, lbl]) => lbl);
    const pills = [
      preset ? preset.name : (allowedHelpers.length ? `${allowedHelpers.length} helpers` : 'No helpers'),
      localOpts.rotation ? 'Piece rotation' : null,
      localOpts.flip ? 'Face-down pieces' : null,
      localOpts.fairLight ? 'Fair light' : null,
      localOpts.noStacking ? 'No snapping in piles' : null,
      `${t('Snap strength')}: ${Math.round((localOpts.snap ?? 0.22) * 100)}%`,
    ].filter(Boolean);
    const nodes = [
      el('div', { class: 'rules-summary-pills' }, ...pills.map((p) => el('span', { class: 'rules-summary-pill' }, p))),
    ];
    if (allowedHelpers.length) {
      nodes.push(el('div', { class: 'set-hint' }, `${t('Allowed helpers')}: ${allowedHelpers.map((h) => t(h)).join(', ')}`));
    }
    lockedSummary.replaceChildren(...nodes);
  };

  const syncLockUi = () => {
    const locked = !!localOpts.lockRules;
    lockBanner.classList.toggle('hidden', !locked);
    lockedSummary.classList.toggle('hidden', !locked);
    sharedHint.classList.toggle('hidden', locked);
    if (editableRulesWrap) editableRulesWrap.classList.toggle('hidden', locked);
    if (lockNowBtn) lockNowBtn.classList.toggle('hidden', locked || !can);
    if (flipUpBtn) flipUpBtn.classList.toggle('hidden', locked || !localOpts.flip);
    if (locked) {
      renderLockedSummary();
      return;
    }
    const cur = matchRulePreset(localOpts);
    for (const [id, btn] of presetBtns) {
      btn.classList.toggle('on', id === cur);
      btn.disabled = !can;
    }
    const matched = RULE_PRESETS.find((p) => p.id === cur);
    presetDesc.textContent = matched ? matched.desc : 'Custom helper combination';
  };
  const send = (patch) => {
    Object.assign(localOpts, patch);
    C.send({ t: 'options', patch });
    syncLockUi();
  };
  const opt = (key, label, hint, invert = false) => {
    const i = el('input', { type: 'checkbox', checked: invert ? !o[key] : !!o[key], disabled: !can });
    const lbl = el('label', { class: 'check big' }, i, el('span', {}, label, hint ? el('div', { class: 'set-hint' }, hint) : null));
    i.addEventListener('change', () => {
      send({ [key]: invert ? !i.checked : i.checked });
    });
    inputs[key] = { i, invert, lbl };
    return lbl;
  };
  snap.addEventListener('input', () => { snapVal.textContent = Math.round(snap.value * 100) + '%'; });
  snap.addEventListener('change', () => send({ snap: +snap.value }));
  const applyPreset = (p) => {
    if (localOpts.lockRules) return;
    const patch = { ...p.patch };
    for (const [k] of CHEATS) inputs[k].i.checked = !patch[k];
    send(patch);
  };
  const presetBar = el('div', { class: 'seg rules-presets' }, ...RULE_PRESETS.map((p) => {
    const b = el('button', {
      type: 'button',
      class: 'seg-btn',
      disabled: !can,
      onclick: () => applyPreset(p),
    }, p.name);
    presetBtns.set(p.id, b);
    return b;
  }));
  const cheatEls = CHEATS.map(([k, label, hint]) => opt(k, label, hint, true));
  flipUpBtn = el('button', { class: 'btn', disabled: !can, onclick: () => { send({ flipAllUp: true }); toast('All pieces face up', 'info'); } }, 'Flip all face up');
  lockNowBtn = el('button', {
    class: 'btn',
    onclick: () => {
      send({ lockRules: true });
      toast('Room rules locked', 'info', 2200);
    },
  }, 'Lock rules now');

  editableRulesWrap = el('div', {},
    el('h4', {}, 'Game mode'),
    opt('rotation', 'Piece rotation', 'Turning it off straightens all pieces'),
    opt('flip', 'Face-down pieces', 'F, click the back, Alt+click'),
    opt('fairLight', 'Fair light', 'Piece relief without a light direction - the highlight doesn\'t give away a piece\'s rotation'),
    el('h4', {}, 'Snapping'),
    opt('noStacking', 'No snapping in piles', 'A piece won\'t snap while it lies on top of others or is covered by another'),
    el('div', { class: 'set-row' }, el('div', { class: 'set-label' }, 'Snap strength', el('div', { class: 'set-hint' }, 'How close a piece must be to its neighbour')),
      el('div', { class: 'set-slider' }, snap, snapVal)),
    el('div', { class: 'rules-head' }, el('h4', {}, 'Helpers preset')),
    presetBar,
    presetDesc,
    el('div', { class: 'rules-grid' }, ...cheatEls),
    el('h4', {}, 'Controls'),
    opt('noLock', 'No locking'),
    opt('noMultiSelect', 'No selecting several pieces'),
    opt('noRectSelect', 'No selection box'),
  );

  modal({
    title: 'Room rules', width: 640,
    body: el('div', { class: 'rules' },
      lockBanner,
      lockedSummary,
      sharedHint,
      editableRulesWrap,
      el('h4', {}, 'Room player'),
      (() => {
        const v = el('span', { class: 'set-val' }, (o.musicPrice ?? 50) ? '★ ' + (o.musicPrice ?? 50) : 'free');
        const r = el('input', { type: 'range', min: 0, max: 500, step: 10, value: o.musicPrice ?? 50, disabled: !can });
        r.addEventListener('input', () => { v.textContent = +r.value ? '★ ' + r.value : 'free'; });
        r.addEventListener('change', () => send({ musicPrice: +r.value }));
        return el('div', { class: 'set-row' }, el('div', { class: 'set-label' }, 'Track price', el('div', { class: 'set-hint' }, 'How many points it costs to queue a track. 0 - free')), el('div', { class: 'set-slider' }, r, v));
      })(),
      el('h4', {}, 'Assembly video'),
      opt('record', 'Record moves', 'Only moments when pieces move are recorded - the video is made from them'),
      el('h4', {}, 'Actions'),
      el('div', { class: 'row' },
        flipUpBtn,
        lockNowBtn,
        el('button', { class: 'btn', onclick: () => game.renameRoom() }, 'Rename')),
    ),
  });
  syncLockUi();
}

// ---------------- помощь ----------------

const MOUSE_HELP = [
  ['LMB on a piece + drag', 'Move a piece / an assembled part'],
  ['LMB on empty space + drag', 'Selection box (Shift - add)'],
  ['RMB or wheel button + drag', 'Move the table'],
  ['RMB (click)', 'Action menu'],
  ['Shift + click', 'Add to / remove from selection'],
  ['Ctrl + click', 'Lock / unlock'],
  ['Click the back, Alt + click', 'Flip'],
  ['Wheel', 'Zoom (also while holding a piece)'],
  ['LMB / RMB click on a piece', 'Rotate left / right by 90°'],
  ['RMB (click) while holding pieces', 'Drop them and open the menu'],
  ['LMB holds a piece + drag with RMB', 'Move the table, the piece flies with the cursor'],
  ['Space / Shift+Space while holding', 'Pieces in hand - into a neat grid / back'],
  ['Shift + wheel', 'Spread the selected pile / pack it tighter'],
  ['Ctrl + wheel', 'Push selected apart / together'],
  ['Click on the mini-map', 'Jump to that spot'],
];

export function openHelp() {
  const rows = [el('tr', { class: 'hk-head' }, el('td', { colspan: 2 }, 'Mouse')),
    ...MOUSE_HELP.map(([k, v]) => el('tr', {}, el('td', {}, el('kbd', {}, k)), el('td', {}, v)))];
  for (const [group, list] of ACTIONS) {
    rows.push(el('tr', { class: 'hk-head' }, el('td', { colspan: 2 }, group)));
    for (const [id, label] of list) {
      const keys = activeBindingsOf(id);
      rows.push(el('tr', {}, el('td', {}, ...keys.map((k) => el('kbd', {}, prettyKey(k)))), el('td', {}, label)));
    }
  }
  const zKeys = getSettings().keyNavMode !== 'zones' ? '' : ZONE_ACTIONS.map(([id]) => zoneBindingsOf(id)[0]).filter(Boolean).map(prettyKey).join(' ');
  if (zKeys) {
    rows.push(el('tr', { class: 'hk-head' }, el('td', { colspan: 2 }, 'Table zones')),
      el('tr', {}, el('td', {}, el('kbd', {}, zKeys)), el('td', {}, 'Jump to one of the 9 parts of the table')));
  }
  modal({
    title: 'Controls', width: 660, cls: 'help',
    body: el('div', {},
      el('table', { class: 'hotkeys' }, ...rows),
      el('p', { class: 'sp-muted' }, 'Keys can be remapped: Settings → Keys. Pieces snap only to their neighbours, never to a "spot on the table".'),
    ),
  });
}

// ---------------- победа ----------------
export function showComplete(game, profRes = null) {
  const C = game.client;
  const s = C.state.stats;
  const hol = activeHoliday();
  const canvas = el('canvas', { class: 'confetti' });
  document.body.append(canvas);
  confetti(canvas, hol?.confetti);
  const snaps = Object.entries(s.snaps || {}).sort((a, b) => b[1] - a[1]);
  const hasRewards = profRes && (profRes.xpGained > 0 || profRes.leveledUp || profRes.unlocked?.length > 0);
  const rewardsBox = hasRewards ? el('div', { class: 'complete-rewards' },
    el('div', { class: 'complete-rewards-head' },
      profRes.xpGained > 0 ? el('span', { class: 'complete-xp' }, `+${profRes.xpGained} XP`) : null,
      profRes.holiday ? el('span', { class: 'complete-hol' }, `${profRes.holiday.name} +${Math.round(profRes.holiday.xpBonus * 100)}% XP`) : null,
      profRes.leveledUp ? el('span', { class: 'complete-lvl' }, `Level ${profRes.newLevel}!`) : null,
    ),
    profRes.unlocked?.length ? el('div', { class: 'complete-achs' },
      ...profRes.unlocked.map((a) => {
        const rar = RARITIES[a.rarity] || RARITIES.common;
        return el('div', { class: 'complete-ach-pill', style: { '--rar': rar.color } },
          el('span', { class: 'complete-ach-ic', html: iconSvg(a.icon || 'trophy', 15) }),
          el('span', { class: 'complete-ach-name' }, a.name),
        );
      }),
    ) : null,
  ) : null;
  modal({
    title: 'Puzzle complete!', width: 480, cls: 'complete',
    body: el('div', {},
      el('img', { class: 'complete-img', src: C.imageUrl }),
      rewardsBox,
      el('table', { class: 'stats' },
        el('tr', {}, el('td', {}, 'Pieces'), el('td', {}, C.geo.count)),
        el('tr', {}, el('td', {}, 'Time'), el('td', {}, fmtTime(s.activeMs || 0))),
        el('tr', {}, el('td', {}, 'Moves'), el('td', {}, s.moves || 0)),
        ...snaps.map(([n, k]) => el('tr', {}, el('td', { 'data-notr': '' }, n), el('td', {}, `${k} joins · ★ ${(s.points || {})[n] || 0}`))))),
    buttons: [{ label: 'Admire it', kind: 'primary' }, { label: 'To the room list', onClick: () => game.exit(true) }],
    onClose: () => canvas.remove(),
  });
}

function confetti(canvas, palette = null) {
  const ctx = canvas.getContext('2d');
  const cols = Array.isArray(palette) && palette.length ? palette : PALETTE.slice(0, 10);
  canvas.width = innerWidth; canvas.height = innerHeight;
  const parts = Array.from({ length: 220 }, () => ({
    x: Math.random() * canvas.width, y: -20 - Math.random() * canvas.height * 0.5,
    vx: (Math.random() - 0.5) * 3, vy: 2 + Math.random() * 4, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
    c: cols[Math.floor(Math.random() * cols.length)], w: 6 + Math.random() * 6, h: 4 + Math.random() * 4,
  }));
  const t0 = performance.now();
  const step = (now) => {
    if (!canvas.isConnected) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.r += p.vr; p.vy += 0.03;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
    }
    if (now - t0 < 6000) requestAnimationFrame(step); else canvas.remove();
  };
  requestAnimationFrame(step);
}

// ---------------- редактор стола ----------------
export function openTableEditor(game, t, isNew) {
  const C = game.client;
  return new Promise((resolve) => {
    let result = null;
    const name = el('input', { class: 'input', value: t.name, maxlength: 60 });
    let color = t.color, marker = t.marker || 'none';
    const sw = el('div', { class: 'swatches' });
    const renderSw = () => {
      sw.innerHTML = '';
      for (const c of PALETTE) sw.append(el('button', { class: 'swatch' + (c === color ? ' on' : ''), style: { background: c }, onclick: () => { color = c; renderSw(); } }));
      sw.append(el('input', { type: 'color', value: color, oninput: (e) => { color = e.target.value; } }));
    };
    renderSw();
    const mk = el('div', { class: 'markers' });
    const renderMk = () => {
      mk.innerHTML = '';
      for (const [k, sym] of Object.entries(MARKERS)) mk.append(el('button', { class: 'marker' + (k === marker ? ' on' : ''), title: k, onclick: () => { marker = k; renderMk(); } }, sym || '∅'));
    };
    renderMk();
    const parentSel = el('select', { class: 'input' }, ...C.tableOrder()
      .filter(({ t: x }) => x.id !== t.id && !(t.id && C.tablePath(x.id).some((p) => p.id === t.id)))
      .map(({ t: x, depth }) => el('option', { value: x.id, selected: x.id === t.parent }, '\u00a0\u00a0'.repeat(depth) + x.name)));
    const openWin = el('input', { type: 'checkbox', checked: true });
    const submit = () => { result = { name: name.value.trim() || t.name, color, marker, parent: parentSel.value, openWindow: openWin.checked }; };
    const m = modal({
      title: isNew ? 'New mini-table' : 'Table "' + t.name + '"', width: 480,
      body: el('div', { class: 'settings' },
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Name'), name),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Colour'), sw),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Icon'), mk),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Inside table'), parentSel),
        isNew ? el('label', { class: 'check' }, openWin, 'Open as a window right away') : null),
      buttons: [{ label: 'Cancel' }, { label: isNew ? 'Create' : 'Save', kind: 'primary', onClick: submit }],
      onClose: () => resolve(result),
    });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { submit(); m.close(); } });
    setTimeout(() => { name.focus(); name.select(); }, 30);
  });
}
