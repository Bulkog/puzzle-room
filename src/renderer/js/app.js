// Точка входа интерфейса: переключение между списком комнат и игрой

import { Lobby } from './lobby.js';
import { Game } from './game.js';
import { Client } from './client.js';
import { el, toast } from './ui.js';
import { getSettings, setSettings, onSettings } from './settings.js';
import { applyTheme } from './theme.js';
import { setLang, startTranslator, t } from './i18n.js';
import { music } from './music.js';
import { initProfiles, getProfile, getProfileCard, flushProfile } from './profile.js';
import { platform } from './platform.js';

setLang(getSettings().language || 'en');
startTranslator();
onSettings((S, p) => { if ('language' in p) setLang(S.language); });
applyTheme();
music.apply();

const root = document.getElementById('app');
let game = null;
let client = null;
let hosting = false;

const lobby = new Lobby({
  onOpen: (id) => openRoom(id),
  onJoin: (url, rawAddr) => joinRoom(url, rawAddr),
});

function busy(text) {
  root.innerHTML = '';
  const fill = el('div', { class: 'bar-fill' });
  const bar = el('div', { class: 'bar hidden' }, fill);
  const title = el('div', { class: 'loading-title' }, text);
  const spin = el('div', { class: 'spinner' });
  root.append(el('div', { class: 'loading' }, title, spin, bar));
  return (p) => { // картинка комнаты по сети может идти долго - показываем, сколько уже пришло
    if (p >= 1) return;
    title.textContent = 'Downloading the picture…';
    spin.classList.add('hidden'); bar.classList.remove('hidden');
    fill.style.width = Math.round(p * 100) + '%';
  };
}

async function startGame(url, onProgress, joinAddress = '') {
  const S = getSettings();
  const prof = getProfile();
  client = new Client();
  await client.connect(url, {
    name: prof?.name || S.nickname,
    color: prof?.color || S.color,
    card: getProfileCard(),
  }, { onProgress });
  game = new Game(client, { onExit: () => leave(), joinAddress });
  await game.start(root);
  if (!client?.live) throw new Error('Connection closed');
}

async function openRoom(id) {
  lobby.hide();
  busy('Opening the room…');
  try {
    const { url } = await platform.openRoom(id);
    hosting = true;
    await startGame(url, null);
  } catch (e) {
    console.error(e);
    toast('Could not open room: ' + cleanErr(e), 'error', 6000);
    await leave();
  }
}

async function joinRoom(url, rawAddr = '') {
  lobby.hide();
  const onProgress = busy('Connecting to your friend…');
  try {
    await startGame(url, onProgress, rawAddr);
    toast('Connected! You\'re in the same room', 'info');
  } catch (e) {
    console.error(e);
    toast(cleanErr(e), 'error', 7000);
    await leave();
  }
}

async function leave() {
  if (game) { try { game.destroy(); } catch (e) { console.error(e); } game = null; }
  await flushProfile();
  if (client) { client.close(); client = null; }
  if (hosting) { await platform.closeRoom(); hosting = false; }
  await lobby.show(root);
}

function cleanErr(e) {
  return String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

window.addEventListener('error', (e) => console.error('UI error', e.error || e.message));

// A background download or tag search has finished (also while a puzzle is being assembled)
if (platform.caps.gallery) {
  platform.onBooruProgress((msg) => {
    const ev = msg?.event;
    if (!ev || ev.type !== 'job_done' || !ev.job) return;
    const j = ev.job;
    if (j.kind === 'download') {
      const extra = [];
      if (j.duplicates > 0) extra.push(`${t('duplicates skipped')}: ${j.duplicates}`);
      if (j.caughtUp) extra.push(t('Caught up'));
      const txt = `[${j.site}] ${j.label}: ${t('Downloaded')} ${j.downloaded}` + (extra.length ? ` · ${extra.join(' · ')}` : '');
      toast(txt, j.status === 'error' ? 'error' : (j.downloaded > 0 ? 'info' : 'warn'), 4500);
    } else if (j.kind === 'tag') {
      const skipTxt = j.skippedAlreadyTagged > 0 ? ` · ${t('Skipped already tagged')}: ${j.skippedAlreadyTagged}` : '';
      toast(`${t('Tags found')}: ${j.matched} / ${j.done}${skipTxt}`, j.matched > 0 ? 'info' : 'warn', 4200);
    }
  });
}

// Android hardware Back button handler (invoked by MainActivity via window.__prBack())
window.__prBack = () => {
  const ctx = document.querySelector('.ctx-menu');
  if (ctx) { ctx.remove(); return true; }
  const modals = document.querySelectorAll('.modal-back');
  if (modals.length) {
    const top = modals[modals.length - 1];
    const closeBtn = top.querySelector('.modal-head .icon-btn');
    if (closeBtn) closeBtn.click();
    else top.remove();
    return true;
  }
  if (game) {
    game.exit();
    return true;
  }
  if (lobby.mode === 'gallery') {
    lobby.modeBtns?.get('puzzles')?.click();
    return true;
  }
  return false;
};

// для отладки из консоли (F12) и автотестов
window.__pr = { get game() { return game; }, get client() { return client; }, lobby, getSettings, setSettings, getProfile };

(async () => {
  try { await initProfiles(); } catch (e) { console.error('Profile initialization failed:', e); }
  await lobby.show(root);
})();
