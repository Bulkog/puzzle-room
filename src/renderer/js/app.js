// Точка входа интерфейса: переключение между списком комнат и игрой

import { Lobby } from './lobby.js';
import { Game } from './game.js';
import { Client } from './client.js';
import { el, toast } from './ui.js';
import { getSettings, setSettings } from './settings.js';
import { applyTheme } from './theme.js';
import { setLang, startTranslator } from './i18n.js';
import { onSettings } from './settings.js';
import { music } from './music.js';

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
  onJoin: (url) => joinRoom(url),
});

function busy(text) {
  root.innerHTML = '';
  root.append(el('div', { class: 'loading' }, el('div', { class: 'loading-title' }, text), el('div', { class: 'spinner' })));
}

async function startGame(url, isHostRoom) {
  const S = getSettings();
  client = new Client();
  await client.connect(url, { name: S.nickname, color: S.color });
  hosting = isHostRoom;
  game = new Game(client, { onExit: () => leave() });
  await game.start(root);
}

async function openRoom(id) {
  lobby.hide();
  busy('Открываю комнату…');
  try {
    const { url } = await window.api.openRoom(id);
    await startGame(url, true);
  } catch (e) {
    console.error(e);
    toast('Не удалось открыть комнату: ' + cleanErr(e), 'error', 6000);
    await leave();
  }
}

async function joinRoom(url) {
  lobby.hide();
  busy('Подключаюсь к другу…');
  try {
    await startGame(url, false);
    toast('Подключено! Вы в одной комнате', 'info');
  } catch (e) {
    console.error(e);
    toast(cleanErr(e), 'error', 7000);
    await leave();
  }
}

async function leave() {
  if (game) { try { game.destroy(); } catch (e) { console.error(e); } game = null; }
  if (client) { client.close(); client = null; }
  if (hosting) { await window.api.closeRoom(); hosting = false; }
  await lobby.show(root);
}

function cleanErr(e) {
  return String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

window.addEventListener('error', (e) => console.error('UI error', e.error || e.message));
// для отладки из консоли (F12) и автотестов
window.__pr = { get game() { return game; }, get client() { return client; }, lobby, getSettings, setSettings };
lobby.show(root);
