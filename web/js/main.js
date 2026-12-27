// App shell: menu → lobby → run. Wires the netcode, the engine and all UI.
import { Game } from './game.js';
import { loadEntityMesh } from './levelview.js';
import { generateLevel, LEVELS } from '../../shared/levelgen.js';
import { buildRealLevel } from '../../shared/realgrid.js';
import { fetchRealLevel } from './reallevel.js';
import { Net } from './net.js';
import { Voice } from './voice.js';
import { setupTouch } from './touch.js';
import { LevelSession, isTextEntry } from './client-state.js';
import { setupPuzzleUI } from './puzzle-ui.js';

const $ = (s) => document.querySelector(s);
const viewport = $('#viewport');
const game = new Game(viewport);
game.entityGeometry = await loadEntityMesh().catch(() => console.warn('entity mesh unavailable'));
const net = new Net();
const voice = new Voice(net);
let touch = null;

const els = {
  menu: $('#screen-menu'), lobby: $('#screen-lobby'), hud: $('#hud'),
  code: $('#room-code'), slots: $('#slots'), start: $('#btn-start'),
  lobbyState: $('#lobby-state'), lobbyNote: $('#lobby-note'),
  levelName: $('#level-name'), objective: $('#objective'),
  stamina: $('#stamina-fill'), staminaLabel: $('#stamina-label'),
  noise: $('#noise-fill'), noiseLabel: $('#noise-label'),
  status: $('#status-line'), inventory: $('#inventory-bar'),
  threatTag: $('#threat-tag'), crosshair: $('#crosshair'),
  interactPrompt: $('#interact-prompt'), fxFlash: $('#fx-flash'),
  hudPlayers: $('#hud-players'), lockHint: $('#lock-hint'), hiddenTag: $('#hidden-tag'),
  toast: $('#toast'), death: $('#death'), respawnT: $('#respawn-t'),
  descend: $('#descend'), descendName: $('#descend-name'),
  win: $('#win'), pause: $('#pause'), chatLog: $('#chat-log'), chatInput: $('#chat-input'),
  chatOverlay: $('#chat-overlay'), vignette: $('#vignette'), grain: $('#grain'),
};

const isZh = () => document.documentElement.lang === 'zh-CN';
const T = (en, zh) => (isZh() ? zh : en);
const KEY_COLORS_ZH = { red: '红', blue: '蓝', green: '绿', iron: '铁' };
const keyColorLabel = (c) => isZh() ? `${KEY_COLORS_ZH[c] || c}钥匙` : `${String(c).toUpperCase()} KEY`;

let roomCode = null, isHost = false, pendingSolo = false, inRun = false;
const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) setTimeout(() => { $('#code-input').value = urlRoom.toUpperCase().slice(0, 4); }, 200);
let players = [], selfId = null, fusesTotal = 4, fusesTaken = 0, exitOpen = false;
let deathTimer = null, chatMode = false, soundOn = true, voiceOn = false;
const session = new LevelSession();
let inserted = 0, objectiveState = null;
let keyStates = [], keyDefs = [], discoveredNotes = new Map();
let lastPlayersSig = '', lastObjectiveText = '', lastInvSig = '', lastStatusText = '', lastPromptSig = '', lastThreatSig = '';
let fxFlashTimer = null, netBusy = false;

function flashScreen(cls, ms = 260) {
  if (!els.fxFlash) return;
  els.fxFlash.className = cls;
  clearTimeout(fxFlashTimer);
  fxFlashTimer = setTimeout(() => { els.fxFlash.className = ''; }, ms);
}

// ---------------------------------------------------------------- menu backdrop
const menuSeed = 'MENU-' + Math.floor(Math.random() * 9999);
const menuLevel = generateLevel(0, menuSeed);
game.loadLevel(0, menuSeed, menuLevel.spawn);
game.state = 'menu';
game.start();

const fullscreenButton = $('#btn-fullscreen');
function updateFullscreenButton() {
  const active = !!document.fullscreenElement;
  fullscreenButton.hidden = !document.fullscreenEnabled;
  fullscreenButton.textContent = active ? 'EXIT FULLSCREEN' : 'FULLSCREEN';
  fullscreenButton.setAttribute('aria-pressed', String(active));
}

fullscreenButton.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    toast('Fullscreen is unavailable in this browser');
  }
});
document.addEventListener('fullscreenchange', () => {
  updateFullscreenButton();
  game.resize();
});
updateFullscreenButton();

const resetZoom = $('#btn-reset-zoom');
const visual = window.visualViewport;
const app = $('#app');
let fitZoom = false;
function updateZoomButton() {
  const scale = visual?.scale || 1;
  if (scale <= 1.02) fitZoom = false;
  const fitted = fitZoom && scale > 1.02;
  app.style.transformOrigin = fitted ? 'top left' : '';
  app.style.transform = fitted ? `translate(${visual.offsetLeft}px, ${visual.offsetTop}px) scale(${1 / scale})` : '';
  resetZoom.hidden = scale <= 1.02 || fitted;
  if (resetZoom.hidden) return;
  resetZoom.style.left = `${visual.offsetLeft + visual.width - 12 / scale}px`;
  resetZoom.style.top = `${visual.offsetTop + 10 / scale}px`;
  resetZoom.style.transform = `translateX(-100%) scale(${1 / scale})`;
}
visual?.addEventListener('resize', updateZoomButton);
visual?.addEventListener('scroll', updateZoomButton);
resetZoom.addEventListener('click', () => { fitZoom = true; updateZoomButton(); });
updateZoomButton();

function showScreen(name) {
  for (const s of [els.menu, els.lobby, els.win]) s.classList.remove('active');
  if (name === 'menu') { els.menu.classList.add('active'); els.hud.classList.add('hidden'); }
  if (name === 'lobby') { els.lobby.classList.add('active'); els.hud.classList.add('hidden'); }
}

function toast(text, ms = 2200) {
  els.toast.textContent = text;
  els.toast.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => els.toast.classList.remove('show'), ms);
}

const puzzleUI = setupPuzzleUI({
  net, game, toast,
  onNoteDiscovered: (idx, value) => {
    discoveredNotes.set(idx, String(value));
    renderInventory();
  },
  getLang: () => document.documentElement.lang,
});

function applyStaticLang() {
  const zh = isZh();
  if (els.staminaLabel) els.staminaLabel.textContent = zh ? '体力' : 'STAMINA';
  if (els.noiseLabel) els.noiseLabel.textContent = zh ? '噪声' : 'NOISE';
  if (els.hiddenTag) els.hiddenTag.textContent = zh ? '已隐藏' : 'HIDDEN';
  if (els.lockHint) els.lockHint.textContent = zh ? '点击画面环顾四周' : 'CLICK TO LOOK AROUND';
  const resumeBtn = $('#btn-resume'), quitBtn = $('#btn-quit');
  if (resumeBtn) resumeBtn.textContent = zh ? '继续' : 'RESUME';
  if (quitBtn) quitBtn.textContent = zh ? '返回菜单' : 'QUIT TO MENU';
  const pauseH2 = $('#pause h2');
  if (pauseH2) pauseH2.textContent = zh ? '已暂停' : 'PAUSED';
  const deathH2 = $('#death h2');
  if (deathH2) deathH2.textContent = zh ? '你死了' : 'YOU DIED';
  const winH2 = $('#win h2');
  if (winH2) winH2.textContent = zh ? '成功逃脱' : 'YOU MADE IT OUT';
  const btnAgain = $('#btn-again');
  if (btnAgain) btnAgain.textContent = zh ? '再来一局' : 'PLAY AGAIN';
  const btnSound = $('#btn-sound');
  if (btnSound) btnSound.textContent = `${zh ? '音效' : 'SOUND'}: ${soundOn ? (zh ? '开' : 'ON') : (zh ? '关' : 'OFF')}`;
  const btnVoice = $('#btn-voice');
  if (btnVoice) btnVoice.textContent = `${zh ? '语音' : 'VOICE'}: ${voiceOn ? (zh ? '开' : 'ON') : (zh ? '关' : 'OFF')}`;
  const btnHelp = $('#btn-help');
  if (btnHelp) btnHelp.textContent = zh ? '操作说明' : 'CONTROLS';
  const helpClose = $('#btn-help-close');
  if (helpClose) helpClose.textContent = zh ? '知道了' : 'GOT IT';
  const helpTitle = $('#help h2');
  if (helpTitle) helpTitle.textContent = zh ? '生存指南' : 'HOW TO SURVIVE';
  const helpList = $('#help ul');
  if (helpList) {
    helpList.innerHTML = zh
      ? `<li><b>WASD</b> 移动，<b>SHIFT</b> 冲刺，<b>C</b> 蹲伏，<b>F</b> 手电筒。</li>
         <li><b>E</b> 或点击准星交互（开门、拾取保险丝/钥匙/纸条/玩具、操作电闸/密码终端）。</li>
         <li>奔跑、开关门与开麦说话会发出噪声，吸引附近怪物前来搜查。</li>
         <li>遇到桌子时按 <b>C</b> 蹲在桌下可躲避视线；注意屏幕暗角与心跳变化。</li>
         <li><b>Esc</b> 释放鼠标暂停；<b>T</b> 打开聊天。</li>`
      : `<li><b>WASD</b> walk, <b>SHIFT</b> sprint, <b>C</b> crouch, <b>F</b> flashlight.</li>
         <li><b>E</b> or click to interact (doors, fuses, keys, notes, toys, fuse box, keypad).</li>
         <li>Sprinting, doors and voice chat create noise that draws nearby entities to investigate.</li>
         <li>Crouch (<b>C</b>) under tables to break line of sight. Watch the vignette and listen to your heartbeat.</li>
         <li><b>Esc</b> releases the mouse; <b>T</b> opens chat.</li>`;
  }
  touch?.setLang?.(document.documentElement.lang);
  lastObjectiveText = '';
  lastInvSig = '';
  lastPlayersSig = '';
  lastPromptSig = '';
  lastThreatSig = '';
  updateObjective();
  renderInventory();
  renderHudPlayers();
}
window.addEventListener('backroom:lang', applyStaticLang);

function nameValue() {
  return ($('#name-input').value || '').trim() || undefined;
}

async function ensureNet() {
  if (!net.connected) await net.connect();
  selfId = net.id;
}

// ---------------------------------------------------------------- level select
const store = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, String(value)); } catch { /* storage blocked: run without persistence */ }
  },
};
let selectedLevel = Math.max(0, Math.min(LEVELS.length - 1, Math.trunc(Number(store.get('backroom.level')) || 0)));
const unlocked = Number(store.get('backroom.unlocked') ?? (LEVELS.length - 1));   // every map pickable, like the level menu

function buildLevelGrid() {
  const grid = $('#level-grid');
  if (!grid) return;
  grid.innerHTML = '';
  LEVELS.forEach((L, i) => {
    const locked = i > unlocked + 1;                 // two ahead stay sealed
    const card = document.createElement('button');
    card.className = 'level-card' + (i === selectedLevel ? ' sel' : '') + (locked ? ' locked' : '');
    card.innerHTML = `<span class="lnum">${String(i).padStart(2, '0')}</span>
      <span class="lname">${L.name.replace(/^Level \d+ — /, '')}</span>
      <span class="lmeta">${locked ? 'LOCKED' : `${L.fuses ? L.fuses + ' FUSES' : 'EXIT'}`}</span>`;
    card.onclick = () => {
      if (locked) return toast('FINISH THE EARLIER LEVELS FIRST');
      selectedLevel = i;
      store.set('backroom.level', i);
      buildLevelGrid();
    };
    grid.appendChild(card);
  });
}
buildLevelGrid();

// ---------------------------------------------------------------- buttons
function setMenuBusy(busy) {
  netBusy = busy;
  for (const id of ['#btn-solo', '#btn-create', '#btn-join']) {
    const el = $(id);
    if (el) el.disabled = busy;
  }
}

$('#btn-solo').onclick = async () => {
  if (netBusy) return;
  setMenuBusy(true);
  try {
    await ensureNet();
    pendingSolo = true;
    net.createRoom(nameValue(), selectedLevel);
  } catch (e) { toast(T('SERVER OFFLINE — run: node server.mjs', '服务器未启动 — 请运行: node server.mjs'), 4000); }
  finally { setMenuBusy(false); }
};

$('#btn-create').onclick = async () => {
  if (netBusy) return;
  setMenuBusy(true);
  try {
    await ensureNet();
    pendingSolo = false;
    net.createRoom(nameValue(), selectedLevel);
  } catch (e) { toast(T('SERVER OFFLINE — run: node server.mjs', '服务器未启动 — 请运行: node server.mjs'), 4000); }
  finally { setMenuBusy(false); }
};

$('#btn-join').onclick = async () => {
  if (netBusy) return;
  const code = ($('#code-input').value || '').trim().toUpperCase();
  if (code.length !== 4) return toast(T('ENTER A 4-LETTER ROOM CODE', '请输入 4 位房间码'));
  setMenuBusy(true);
  try {
    await ensureNet();
    pendingSolo = false;
    net.joinRoom(code, nameValue());
  } catch (e) { toast(T('SERVER OFFLINE — run: node server.mjs', '服务器未启动 — 请运行: node server.mjs'), 4000); }
  finally { setMenuBusy(false); }
};

$('#code-input').addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
});
$('#code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join').click(); });

els.start.onclick = () => { if (isHost) net.start(); };

$('#btn-leave').onclick = () => returnToMenu(true);

$('#btn-sound').onclick = (e) => {
  soundOn = !soundOn;
  game.audio.setEnabled(soundOn);
  e.target.textContent = `${T('SOUND', '音效')}: ${soundOn ? T('ON', '开') : T('OFF', '关')}`;
  e.target.classList.toggle('on', soundOn);
};

$('#btn-voice').onclick = async (e) => {
  if (!voiceOn) {
    const ok = await voice.enable();
    if (!ok) return toast(T('MICROPHONE UNAVAILABLE', '无法访问麦克风'));
    voiceOn = true;
    e.target.textContent = `${T('VOICE', '语音')}: ${T('ON', '开')}`;
    e.target.classList.add('on');
    // offer to everyone already in the room
    for (const p of players) if (p.id !== selfId) voice.offerTo(p.id);
  } else {
    voice.disable();
    voiceOn = false;
    game.setMicLevel(0);
    e.target.textContent = `${T('VOICE', '语音')}: ${T('OFF', '关')}`;
    e.target.classList.remove('on');
  }
};

$('#btn-copy').onclick = async () => {
  const link = `${location.origin}/?room=${roomCode || ''}`;
  try { await navigator.clipboard.writeText(link); toast('INVITE LINK COPIED'); }
  catch { toast(link, 4000); }
};

$('#btn-help').onclick = () => $('#help').classList.remove('hidden');
$('#btn-help-close').onclick = () => $('#help').classList.add('hidden');

$('#btn-again').onclick = () => {
  els.win.classList.add('hidden');
  game.state = 'lobby';
  els.start.disabled = !isHost;
  els.lobbyState.textContent = 'RUN FINISHED';
  showScreen('lobby');
};

$('#btn-resume').onclick = () => {
  els.pause.classList.add('hidden');
  game.setPaused(false);
  if (touch) game.locked = true;
  else game.requestLook();
};

$('#btn-quit').onclick = () => returnToMenu(true);

function returnToMenu(leaveRoom = false) {
  if (leaveRoom) net.leave();
  session.stop();
  puzzleUI.close();
  inRun = false;
  pendingSolo = false;
  roomCode = null;
  isHost = false;
  players = [];
  keyStates = [];
  keyDefs = [];
  discoveredNotes.clear();
  lastPlayersSig = lastObjectiveText = lastInvSig = lastStatusText = lastPromptSig = lastThreatSig = '';
  if (els.threatTag) els.threatTag.classList.add('hidden');
  if (els.interactPrompt) els.interactPrompt.classList.add('hidden');
  if (els.inventory) els.inventory.classList.add('hidden');
  game.stopRun();
  game.inputSuppressed = false;
  chatMode = false;
  document.getElementById('quick-chat')?.remove();
  clearInterval(deathTimer);
  for (const overlay of [els.pause, els.death, els.descend, els.win]) overlay.classList.add('hidden');
  touch?.show(false);
  voice.disable();
  voiceOn = false;
  game.setMicLevel(0);
  $('#btn-voice').textContent = `${T('VOICE', '语音')}: ${T('OFF', '关')}`;
  $('#btn-voice').classList.remove('on');
  showScreen('menu');
}

// Touch browsers can require release, and can suspend again on a tab switch.
function unlockAudio(event) {
  if (!event.isTrusted) return;
  game.audio.init();
  game.audio.resume();
}
window.addEventListener('pointerup', unlockAudio);
window.addEventListener('keydown', unlockAudio);

// ---------------------------------------------------------------- net handlers
net.on('joined', (m) => {
  session.stop();
  game.stopRun();
  game.state = 'lobby';
  roomCode = m.code; isHost = m.host; selfId = m.you;
  els.code.textContent = m.code;
  $('#code-input').value = m.code;
  showScreen('lobby');
  els.lobbyNote.textContent = isHost ? T('You are the host. Start when everyone is in.', '你是房主，人齐后点击开始。') : T('Waiting for the host to start…', '等待房主开始游戏…');
  if (pendingSolo) { pendingSolo = false; net.start(); }
});

net.on('lobby', (m) => {
  roomCode = m.code; isHost = m.hostId === (net.id ?? selfId);
  players = m.players;
  els.code.textContent = m.code;
  els.lobbyState.textContent = m.state === 'loading' ? T('LOADING LEVEL', '加载关卡中') : m.state === 'playing' ? T('RUN IN PROGRESS', '进行中') : T('WAITING FOR PLAYERS', '等待玩家加入');
  els.start.disabled = !isHost || m.state === 'playing' || m.state === 'loading';
  els.lobbyNote.textContent = isHost ? T('You are the host. Start when everyone is in.', '你是房主，人齐后点击开始。') : T('Waiting for the host to start…', '等待房主开始游戏…');
  renderSlots();
  const present = new Set(players.map(player => player.id));
  for (const id of voice.peers.keys()) if (!present.has(id)) voice.removePeer(id);
  if (voiceOn) for (const player of players) {
    if (player.id !== selfId && !voice.peers.has(player.id)) voice.offerTo(player.id);
  }
});

function renderSlots() {
  els.slots.innerHTML = '';
  for (let i = 0; i < 4; i++) {
    const p = players[i];
    const div = document.createElement('div');
    div.className = 'slot' + (p ? ' filled' : '');
    div.innerHTML = p
      ? `<div class="top"><span class="dot"></span><span class="tg">${p.id === (net.id ?? selfId) ? 'YOU' : (p.ready ? 'HOST' : 'READY')}</span></div><div class="nm">${escapeHtml(p.name)}</div>`
      : `<div class="top"><span class="dot"></span><span class="tg">EMPTY</span></div><div class="nm" style="color:#57543f">—</div>`;
    els.slots.appendChild(div);
  }
  renderHudPlayers();
}

function renderHudPlayers() {
  const sig = players.map(p => `${p.id}:${p.alive === 0 ? 0 : 1}:${p.fuseCount || 0}:${p.color || 0}:${p.name}`).join('|');
  if (sig === lastPlayersSig) return;
  lastPlayersSig = sig;
  els.hudPlayers.innerHTML = players.map(p => {
    const hex = Number.isFinite(p.color) ? '#' + p.color.toString(16).padStart(6, '0') : '#c8bb7a';
    const fuseBadge = p.fuseCount > 0 ? `<span class="pfuse">×${p.fuseCount}</span>` : '';
    return `<div class="pill${p.alive === 0 ? ' dead' : ''}"><span class="pdot" style="background:${hex}"></span>${escapeHtml(p.name)}${fuseBadge}</div>`;
  }).join('');
}

const KEY_COLORS_LIST = ['red', 'blue', 'green', 'iron'];
function renderInventory() {
  if (!els.inventory) return;
  const self = players.find(p => p.id === (net.id ?? selfId));
  const carried = self?.fuseCount ?? game.carriedFuses ?? 0;
  const acquiredKeys = [];
  for (let i = 0; i < keyDefs.length; i++) {
    if (keyStates[i] || keyDefs[i]?.taken) acquiredKeys.push(KEY_COLORS_LIST[keyDefs[i]?.keyType] || 'iron');
  }
  const hasNotes = objectiveState?.type === 'passcode' || discoveredNotes.size > 0;
  const noteDigits = hasNotes ? [0, 1, 2].map(i => discoveredNotes.get(i) ?? '_').join(' ') : '';
  const sig = `${carried}|${acquiredKeys.join(',')}|${noteDigits}|${document.documentElement.lang}`;
  if (sig === lastInvSig) return;
  lastInvSig = sig;
  const parts = [];
  if (carried > 0) parts.push(`<span class="inv-chip fuse">${T('FUSE', '保险丝')} ×${carried}</span>`);
  for (const color of acquiredKeys) {
    parts.push(`<span class="inv-chip"><span class="inv-dot ${color}"></span>${keyColorLabel(color)}</span>`);
  }
  if (hasNotes) parts.push(`<span class="inv-chip note">${T('CODE', '密码')}: ${noteDigits}</span>`);
  els.inventory.innerHTML = parts.join('');
  els.inventory.classList.toggle('hidden', parts.length === 0);
}

net.on('level', async (m) => {
  const epoch = session.begin(m);
  inRun = true;
  game.beginLoading();
  game.revision = m.revision;
  fusesTotal = m.fuses?.length || 0;
  fusesTaken = (m.fuses || []).filter(fuse => fuse.taken).length;
  keyDefs = m.keys || [];
  keyStates = keyDefs.map(key => !!key.taken);
  discoveredNotes.clear();
  lastPlayersSig = lastObjectiveText = lastInvSig = lastStatusText = lastPromptSig = lastThreatSig = '';
  inserted = m.inserted || 0;
  objectiveState = m.objective || null;
  exitOpen = !!m.exitOpen;
  puzzleUI.close();
  for (const screen of [els.menu, els.lobby, els.win]) screen.classList.remove('active');
  els.win.classList.add('hidden');
  els.hud.classList.remove('hidden');
  els.death.classList.add('hidden');
  els.pause.classList.add('hidden');
  els.lockHint.classList.add('hidden');
  touch?.show(false);
  clearInterval(deathTimer);
  els.levelName.textContent = (m.def?.name || LEVELS[m.levelIndex]?.name || '').toUpperCase();
  els.descend.classList.remove('hidden');
  els.descendName.textContent = `LOADING · ${m.def?.name || ''}`;
  updateObjective();
  try {
    const definition = LEVELS[m.levelIndex];
    if (!definition) throw new Error('Unknown level');
    const base = m.assetBase || (m.levelIndex === 0 ? '/level1v2' : `/levels/${definition.file}`);
    const meta = await fetchRealLevel(base);
    if (!session.current(epoch)) return;
    if (!meta) throw new Error('Level data is unavailable');
    const response = await fetch(`${base}/grid.bin`);
    if (!response.ok) throw new Error('Collision data is unavailable');
    const bytes = new Uint8Array(await response.arrayBuffer());
    let navigationBytes;
    if (meta.navigation?.file) {
      const navigationResponse = await fetch(`${base}/${meta.navigation.file}`);
      if (!navigationResponse.ok) throw new Error('Surface navigation data is unavailable');
      navigationBytes = new Uint8Array(await navigationResponse.arrayBuffer());
    }
    let crouchGridBytes;
    if (meta.crouchGridFile) {
      const crouchResponse = await fetch(`${base}/${meta.crouchGridFile}`);
      if (!crouchResponse.ok) throw new Error('Crouch collision data is unavailable');
      crouchGridBytes = new Uint8Array(await crouchResponse.arrayBuffer());
    }
    if (!session.current(epoch)) return;
    const level = buildRealLevel(bytes, meta, m.seed, m.levelIndex, { crouchGridBytes, navigationBytes, exitIndex: m.exitIndex });
    level.level = m.levelIndex;
    level.def = { ...definition, ...m.def };
    level.spawn = m.spawn || level.spawn;
    level.exit = m.exit || level.exit;
    level.fuses = m.fuses || [];
    level.keys = m.keys || [];
    level.puzzle = m.puzzle || null;
    const loaded = await game.loadRealLevel(level, meta, base);
    if (!loaded || !session.finish(epoch)) return;
    game.setFuses((m.fuses || []).map(fuse => fuse.taken));
    game.setDoors(m.doors || []);
    game.setExitOpen(exitOpen);
    if (session.snapshot) applySnapshot(session.snapshot);
    els.descendName.textContent = 'WAITING FOR ALL PLAYERS';
    net.ready(m.revision);
  } catch (error) {
    if (!session.current(epoch)) return;
    console.error('Level load failed:', error);
    returnToMenu(true);
    toast(`LEVEL COULD NOT LOAD · ${error.message}`, 6500);
  }
});

net.on('run', (m) => {
  if (!session.run(m)) return;
  game.state = 'playing';
  game.setPaused(false);
  els.descend.classList.add('hidden');
  touch?.show(true);
  if (touch) game.locked = true;
  els.lockHint.classList.toggle('hidden', !!document.pointerLockElement || !!touch);
  game.audio.portal();
});

function applySnapshot(m) {
  players = m.players || [];
  game.syncRemote(players, net.id);
  const self = players.find(player => player.id === net.id);
  if (self) {
    game.reconcilePlayer(self);
    if (Array.isArray(self.notes)) {
      for (const n of self.notes) {
        if (n && typeof n === 'object' && Number.isInteger(n.index) && n.value != null) {
          discoveredNotes.set(n.index, String(n.value));
        }
      }
    }
    els.death.classList.toggle('hidden', self.alive !== 0);
  }
  if (Array.isArray(m.entities)) game.setEntities(m.entities, net.id);
  else game.setEntity(m.ent);
  game.setKitty(m.kitty);
  game.setDoors(m.doors || []);
  game.setFuses(m.fuses || []);
  keyStates = (m.keys || []).map(Boolean);
  game.setKeys(keyStates);
  exitOpen = !!m.exitOpen;
  game.setExitOpen(exitOpen);
  fusesTaken = (m.fuses || []).filter(Boolean).length;
  inserted = m.inserted ?? inserted;
  objectiveState = m.objective ?? objectiveState;
  renderHudPlayers();
  renderInventory();
  updateObjective();
}

net.on('snap', (m) => {
  if (!session.acceptSnapshot(m)) return;
  applySnapshot(m);
});

// P2-2: the server rejects a collision-violating move; snap the local body back at once so the
// player does not visibly slide through a wall until the next snapshot arrives.
net.on('correction', (m) => {
  if (m.revision !== undefined && m.revision !== session.revision) return;
  game.reconcilePlayer({ id: net.id, x: m.x, y: m.y, z: m.z, yaw: m.yaw, st: m.st, alive: 1, seq: m.seq ?? 0 }, true);
});

net.on('fx', (m) => {
  if (m.revision !== undefined && m.revision !== session.revision) return;
  if (m.kind === 'interactionHint') toast(m.msg, 3000);
  if (m.kind === 'spotted') {
    game.triggerSpotted();
    flashScreen('spotted', 320);
  }
  if (m.kind === 'key') {
    game.audio.chime(true);
    flashScreen('pickup', 220);
    if (Number.isInteger(m.index)) keyStates[m.index] = true;
    renderInventory();
    toast(isZh() ? `获得${keyColorLabel(m.color)}（全队共享）` : `${m.color.toUpperCase()} KEY · SHARED WITH TEAM`);
  }
  if (m.kind === 'toy') {
    game.audio.chime(true);
    flashScreen('pickup', 200);
    toast(isZh() ? `已收集玩具 · ${m.toyCount}/4` : `TOYS · ${m.toyCount}/4`);
  }
  if (m.kind === 'needsToys') toast(m.msg || T('Kitty needs more toys', 'Kitty 还需要更多玩具'));
  if (m.kind === 'fuse') {
    game.audio.chime(true);
    flashScreen('pickup', 220);
    toast(isZh() ? `已回收保险丝 · ${m.taken}/${m.total}` : `FUSE RECOVERED · ${m.taken}/${m.total}`);
  }
  if (m.kind === 'fuseInserted') {
    inserted = m.inserted;
    game.audio.chime(true);
    flashScreen('pickup', 260);
    toast(isZh() ? `电闸已安装 · ${m.inserted}/${m.total}` : `FUSE BOX · ${m.inserted}/${m.total}`);
    updateObjective();
  }
  if (m.kind === 'door') {
    game.setDoors([{ id: m.id, open: m.open }]);
    toast(m.open ? T('DOOR OPEN', '门已打开') : T('DOOR CLOSED', '门已关闭'), 1200);
  }
  if (m.kind === 'exitOpen') {
    game.audio.portal();
    flashScreen('pickup', 380);
    game.setExitOpen(true);
    toast(T('THE EXIT IS OPEN — REGROUP WITH YOUR TEAM', '出口已开启 — 与队友汇合'), 3400);
  }
  if (m.kind === 'death') {
    if (m.id === net.id) {
      puzzleUI.close();
      touch?.reset?.();
      game.dead = true;
      game.audio.stopActorSounds();
      game.resetInput();
      game.flashHit();
      flashScreen('spotted', 550);
      els.death.classList.remove('hidden');
      let t = 5;
      els.respawnT.textContent = t;
      clearInterval(deathTimer);
      deathTimer = setInterval(() => {
        t--; els.respawnT.textContent = Math.max(0, t);
        if (t <= 0) clearInterval(deathTimer);
      }, 1000);
    } else {
      const who = players.find(p => p.id === m.id)?.name || 'Someone';
      toast(`${who.toUpperCase()} WAS TAKEN`);
    }
  }
  if (m.kind === 'respawn' && m.id === net.id) {
    game.dead = false;
    const spawn = m.spawn || game.levelData?.spawn;
    if (spawn) game.reconcilePlayer({ ...spawn, alive: 1 }, true);
    els.death.classList.add('hidden');
    clearInterval(deathTimer);
  }
  if (m.kind === 'descend') {
    toast('DESCENDING…', 1400);
  }
});

net.on('win', () => {
  inRun = false;
  session.running = false;
  game.state = 'won';
  game.resetInput();
  touch?.show(false);
  els.win.classList.remove('hidden');
  document.exitPointerLock?.();
  els.hud.classList.add('hidden');
  els.start.disabled = !isHost;
});

net.on('chat', (m) => {
  const line = `<b>${escapeHtml(m.name)}</b> ${escapeHtml(m.text)}`;
  if (els.chatLog) {
    const d = document.createElement('div');
    d.innerHTML = line;
    els.chatLog.appendChild(d);
    els.chatLog.scrollTop = els.chatLog.scrollHeight;
    while (els.chatLog.children.length > 40) els.chatLog.firstChild.remove();
  }
  const o = document.createElement('div');
  o.innerHTML = line;
  els.chatOverlay.appendChild(o);
  setTimeout(() => o.remove(), 9000);
});

net.on('error', (m) => toast(m.msg.toUpperCase(), 2600));

net.on('__close', () => {
  if (inRun || roomCode) {
    returnToMenu();
    toast('DISCONNECTED FROM SERVER', 3000);
  }
});

// ---------------------------------------------------------------- chat input
els.chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const t = els.chatInput.value.trim();
    if (t) net.chat(t);
    els.chatInput.value = '';
    els.chatInput.blur();
  }
});

function openChat() {
  if (document.getElementById('quick-chat') || game.state !== 'playing' || game.dead || game.paused) return;
  chatMode = true;
  game.inputSuppressed = true;
  game.resetInput();
  document.exitPointerLock?.();
  const inp = document.createElement('input');
  inp.id = 'quick-chat';
  inp.maxLength = 220;
  inp.placeholder = 'say something…';
  Object.assign(inp.style, {
    position: 'absolute', left: '22px', bottom: '74px', width: '320px', zIndex: 40,
    padding: '10px 12px', background: 'rgba(0,0,0,0.7)', color: '#e9e2c6',
    border: '1px solid rgba(200,187,122,0.4)', fontFamily: 'ui-monospace, monospace', fontSize: '12px',
  });
  document.body.appendChild(inp);
  inp.focus();
  const close = () => {
    inp.remove(); chatMode = false; game.inputSuppressed = false;
    // P1-3: the pointer lock was released when the field took focus; take it back so movement works
    if (!touch && inRun && game.state === 'playing') game.requestLook();
  };
  inp.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { if (inp.value.trim()) net.chat(inp.value.trim()); close(); if (!touch) game.requestLook(); }
    if (ev.key === 'Escape') { close(); if (!touch) game.requestLook(); }
  });
  inp.addEventListener('blur', () => setTimeout(close, 120));
}

window.addEventListener('keydown', (e) => {
  if (!inRun || game.state !== 'playing' || game.inputSuppressed || isTextEntry(e.target) || e.repeat) return;
  if ((e.code === 'Enter' || e.code === 'KeyT') && !chatMode) { e.preventDefault(); openChat(); return; }
  if (e.code === 'Escape' && inRun && !chatMode) {
    if (document.pointerLockElement) return;
    els.pause.classList.toggle('hidden');
    const paused = !els.pause.classList.contains('hidden');
    game.setPaused(paused);
    if (!paused && !touch) game.requestLook();
  }
});

touch = setupTouch(game, { onChat: openChat });
applyStaticLang();

game.onLockChange = (locked) => {
  els.lockHint.classList.toggle('hidden', locked || !inRun || !!touch);
  if (locked && inRun && game.state === 'playing' && !chatMode) {
    els.pause.classList.add('hidden');
    game.setPaused(false);
  } else if (!locked && inRun && game.state === 'playing' && !game.dead && !chatMode && !game.inputSuppressed && !touch) {
    els.pause.classList.remove('hidden');
    game.setPaused(true);
  }
};

// ---------------------------------------------------------------- hud loop
function formatPrompt(prompt) {
  if (!prompt) return null;
  const zh = isZh();
  switch (prompt.kind) {
    case 'fuse': return { key: 'E', text: zh ? '拾取保险丝' : 'PICK UP FUSE', locked: false };
    case 'key': return { key: 'E', text: zh ? `拾取${keyColorLabel(prompt.extra)}` : `TAKE ${prompt.extra.toUpperCase()} KEY`, locked: false };
    case 'fusebox':
      if (prompt.extra === 'powered') return { key: 'E', text: zh ? '电力已恢复' : 'POWER RESTORED', locked: false };
      return Number(prompt.extra) > 0
        ? { key: 'E', text: zh ? `装入保险丝 (${prompt.extra})` : `INSERT FUSE (${prompt.extra})`, locked: false }
        : { key: 'E', text: zh ? '电闸（需要保险丝）' : 'FUSE BOX (NEEDS FUSE)', locked: true };
    case 'door':
      if (prompt.locked) return { key: '!', text: zh ? `已锁定 · 需要${keyColorLabel(prompt.extra)}` : `LOCKED · ${prompt.extra.toUpperCase()} KEY`, locked: true };
      return { key: 'E', text: prompt.extra === 'open' ? (zh ? '关门' : 'CLOSE DOOR') : (zh ? '开门' : 'OPEN DOOR'), locked: false };
    case 'note': return { key: 'E', text: zh ? '阅读纸条' : 'READ NOTE', locked: false };
    case 'terminal': return { key: 'E', text: zh ? '输入密码' : 'USE KEYPAD', locked: false };
    case 'toy': return { key: 'E', text: zh ? '拾取玩具' : 'TAKE TOY', locked: false };
    case 'kitty': return { key: 'E', text: zh ? '交给 Kitty' : 'GIVE TO KITTY', locked: false };
    case 'exitLocked': return { key: '!', text: zh ? '出口断电' : 'EXIT NO POWER', locked: true };
    default: return null;
  }
}

game.onLoadProgress = (done,total) => {
  els.descendName.textContent = `${T('LOADING', '加载中')} · ${Math.round(done/Math.max(1,total)*100)}% · ${els.levelName.textContent}`;
};
game.hud = (s) => {
  const stam = Math.round(s.stamina);
  els.stamina.style.width = `${stam}%`;
  els.stamina.classList.toggle('low', !!s.exhausted || stam < 20);

  if (els.noise) {
    const pct = Math.round(Math.max(0, Math.min(1, s.noise || 0)) * 100);
    els.noise.style.width = `${pct}%`;
    els.noise.classList.toggle('loud', pct >= 70);
  }

  const statusText = [
    s.hidden ? T('HIDDEN', '已隐藏') : '',
    s.crouch ? T('CROUCHED', '蹲伏') : '',
    s.flashlight ? T('TORCH ON', '手电开') : '',
    s.exhausted ? T('EXHAUSTED', '力竭') : '',
  ].filter(Boolean).join(' · ');
  if (statusText !== lastStatusText) {
    lastStatusText = statusText;
    els.status.textContent = statusText;
  }
  els.hiddenTag.classList.toggle('hidden', !s.hidden);

  // Dynamic tension vignette + grain + heartbeat pulse
  const tension = Math.max(0, Math.min(1, s.tension || 0));
  const pulseSpeed = s.chasingMe ? 0.011 : 0.0055;
  const pulse = tension > 0.1 ? (0.5 + 0.5 * Math.sin(performance.now() * pulseSpeed)) * tension : 0;
  els.vignette.style.setProperty('--tension', tension.toFixed(3));
  els.vignette.style.setProperty('--pulse', pulse.toFixed(3));
  els.vignette.classList.toggle('danger', tension > 0.15 && !s.hidden);
  els.vignette.classList.toggle('hidden-mode', !!s.hidden);
  if (els.grain) els.grain.style.opacity = (0.045 + tension * 0.09).toFixed(3);

  // Threat pill (distinguishes investigating vs actively chasing you)
  const threatKey = s.chasingMe ? 'chase' : (s.alert === 'investigate' && tension > 0.18 ? 'investigate' : '');
  if (threatKey !== lastThreatSig) {
    lastThreatSig = threatKey;
    if (els.threatTag) {
      els.threatTag.classList.toggle('hidden', !threatKey);
      els.threatTag.classList.toggle('chase', threatKey === 'chase');
      els.threatTag.classList.toggle('investigate', threatKey === 'investigate');
      els.threatTag.textContent = threatKey === 'chase'
        ? T('IT SEES YOU', '已被发现')
        : threatKey === 'investigate' ? T('INVESTIGATING', '正在搜查') : '';
    }
  }

  // Crosshair interaction prompt
  const p = formatPrompt(s.prompt);
  const promptSig = p ? `${p.key}:${p.text}:${p.locked ? 1 : 0}` : '';
  if (promptSig !== lastPromptSig) {
    lastPromptSig = promptSig;
    if (els.interactPrompt) {
      if (p) {
        els.interactPrompt.innerHTML = `<span class="keycap">${escapeHtml(p.key)}</span><span>${escapeHtml(p.text)}</span>`;
        els.interactPrompt.classList.toggle('locked', p.locked);
        els.interactPrompt.classList.remove('hidden');
      } else {
        els.interactPrompt.classList.add('hidden');
      }
    }
    if (els.crosshair) els.crosshair.classList.toggle('active', !!p && !p.locked);
  }

  touch?.syncState?.(game);
};

window.__stateSends = 0;
game.onLocalState = (s) => {
  if (!session.running || game.state !== 'playing' || game.dead) return;
  window.__stateSends++;
  net.state({ ...s, seq: game.positionHistory.record(s), revision: session.revision });
};
game.onEvent = (e) => {
  if (e.kind === 'flashlight') toast(e.on ? 'TORCH ON' : 'TORCH OFF', 900);
  if (e.kind === 'interact' && session.running) net.interact(session.revision, { aim: e.aim });
};

function updateObjective() {
  const left = Math.max(0, fusesTotal - fusesTaken);
  const setText = (text) => {
    if (text !== lastObjectiveText) {
      lastObjectiveText = text;
      els.objective.textContent = text;
    }
  };
  if (typeof objectiveState === 'string') return setText(objectiveState);
  if (objectiveState?.waitingForPlayers) {
    return setText(T('Waiting at the exit · regroup with your team', '在出口等待 · 与队友汇合'));
  }
  if (objectiveState?.type === 'toys') {
    return setText(isZh()
      ? `寻找玩具 · ${objectiveState.collected}/${objectiveState.required} · E 收集或交给 Kitty`
      : `Find toys · ${objectiveState.collected}/${objectiveState.required} · E to collect or give to Kitty`);
  }
  if (objectiveState?.type === 'passcode') {
    return setText(isZh()
      ? `寻找三位密码纸条 · ${objectiveState.collected}/3 · E 阅读或输入密码`
      : `Find the three code digits · ${objectiveState.collected}/3 · E to read a note or use the keypad`);
  }
  if (objectiveState?.type === 'endgame') {
    return setText('9223372036854775807');
  }
  const use = touch ? T('Tap an item or door', '点击道具或门') : T('Click or press E to interact', '点击或按 E 交互');
  const { keysFound = 0, keyTotal = 0 } = objectiveState || {};
  if (keysFound < keyTotal) {
    return setText(keyTotal > 1
      ? (isZh() ? `寻找彩色钥匙 · ${keysFound}/${keyTotal} · 解锁保险丝房 · ${use}` : `Find the colored keys · ${keysFound}/${keyTotal} · Unlock the fuse rooms · ${use}`)
      : (isZh() ? `寻找铁钥匙 · 打开铁门 · ${use}` : `Find the iron key · Unlock the metal doors · ${use}`));
  }
  if (objectiveState && objectiveState.type === 'fusebox') {
    const collected = objectiveState.collected ?? fusesTaken;
    const required = objectiveState.required ?? fusesTotal;
    const collectibleTotal = objectiveState.collectibleTotal ?? required;
    const mounted = objectiveState.inserted ?? inserted;
    return setText(objectiveState.exitOpen
      ? T('The exit is open · regroup with your team', '出口已开启 · 与队友汇合')
      : collected < collectibleTotal
        ? (isZh() ? `寻找保险丝 · ${collected}/${collectibleTotal} · 电闸 ${mounted}/${required} · ${use}` : `Find fuses · ${collected}/${collectibleTotal} · Fuse box ${mounted}/${required} · ${use}`)
        : (isZh() ? `返回电闸 · 已安装 ${mounted}/${required} · ${use}` : `Return to the fuse box · ${mounted}/${required} inserted · ${use}`));
  }
  setText(fusesTotal === 0
    ? T('Find the exit · regroup with your team', '寻找出口 · 与队友汇合')
    : left > 0 ? (isZh() ? `还需 ${left} 个保险丝 · ${fusesTaken}/${fusesTotal} · E 交互` : `Find ${left} fuse${left > 1 ? 's' : ''} · ${fusesTaken}/${fusesTotal} · E to interact`)
      : !exitOpen ? (isZh() ? `返回电闸 · 已安装 ${inserted}/${fusesTotal} · E 安装` : `Return to the fuse box · ${inserted}/${fusesTotal} inserted · E to insert`)
        : T('The exit is open · regroup with your team', '出口已开启 · 与队友汇合'));
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// voice volume follows player distance & facing yaw; feed mic RMS into noise meter
setInterval(() => {
  if (!voiceOn) {
    if (game.micLevel > 0) game.setMicLevel(0);
    return;
  }
  game.setMicLevel(voice.micLevel || 0);
  const pos = new Map();
  for (const p of players) pos.set(p.id, { x: p.x, y: p.y, z: p.z });
  if (game.pos) voice.tick(pos, game.pos, game.yaw);
}, 100);

// if the tab loses focus without active modal input/chat/touch, pause cleanly
window.addEventListener('blur', () => {
  if (inRun && game.state === 'playing' && !game.dead && !chatMode && !game.inputSuppressed && !touch) {
    game.setPaused(true);
    els.pause.classList.remove('hidden');
  }
});

// debug handle for automated smoke tests
window.__game = game; window.__net = net; window.__voice = voice;
