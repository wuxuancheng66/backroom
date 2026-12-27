// Touch layer for phones/tablets: left stick to walk, right half to look, thumb buttons for actions.
import { canAcceptInput } from './client-state.js';

export function setupTouch(game, { onChat }) {
  const coarse = matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && innerWidth < 820);
  if (!coarse) return null;

  const root = document.createElement('div');
  root.id = 'touch';
  root.innerHTML = `
    <div id="stick-zone"><div id="stick-base"><div id="stick-knob"></div></div></div>
    <div id="look-zone"></div>
    <div id="touch-actions">
      <button class="tbtn" id="t-run">RUN</button>
      <button class="tbtn" id="t-crouch">CROUCH</button>
      <button class="tbtn" id="t-torch">TORCH</button>
      <button class="tbtn" id="t-interact">USE</button>
      <button class="tbtn" id="t-chat">CHAT</button>
    </div>`;
  document.getElementById('app').appendChild(root);

  const style = document.createElement('style');
  style.textContent = `
  #touch { position:fixed; inset:0; z-index:15; pointer-events:none; display:none; }
  #touch.on { display:block; }
  #stick-zone { position:absolute; inset:0; pointer-events:none; z-index:1; }
  #stick-base { position:absolute; left:16px; bottom:calc(16px + env(safe-area-inset-bottom)); width:106px; height:106px; pointer-events:auto; touch-action:none; border-radius:50%;
    border:1px solid rgba(200,187,122,0.35); background:rgba(0,0,0,0.28); display:grid; place-items:center; }
  #stick-knob { width:42px; height:42px; border-radius:50%; background:rgba(200,187,122,0.55);
    box-shadow:0 0 18px rgba(226,210,140,0.35); transform:translate(0,0); }
  #look-zone { position:absolute; inset:0; pointer-events:auto; touch-action:none; }
  #touch-actions { position:absolute; right:12px; bottom:calc(12px + env(safe-area-inset-bottom)); display:grid; grid-template-columns:repeat(2,auto); gap:6px; pointer-events:none; }
  .tbtn { width:62px; height:42px; padding:0; pointer-events:auto; touch-action:none; border-radius:10px; border:1px solid rgba(200,187,122,0.38);
    background:rgba(0,0,0,0.36); color:#e9e2c6; font-family:ui-monospace, monospace; font-size:10px;
    letter-spacing:0.12em; transition:background 0.1s, color 0.1s, transform 0.08s; }
  .tbtn:active { transform:scale(0.95); }
  .tbtn.on { background:rgba(200,187,122,0.88); color:#16130a; font-weight:700; }
  `;
  document.head.appendChild(style);

  const knob = root.querySelector('#stick-knob');
  const base = root.querySelector('#stick-base');
  const run = root.querySelector('#t-run');
  const crouchBtn = root.querySelector('#t-crouch');
  const torchBtn = root.querySelector('#t-torch');
  const interactBtn = root.querySelector('#t-interact');
  const chatBtn = root.querySelector('#t-chat');
  const gestures = new Map();
  let stick = null, look = null, sprint = null, sprintLocked = false, sprintDownAt = 0;
  const setStick = (x, y) => {
    game.touchMove.x = x;
    game.touchMove.y = y;
    knob.style.transform = `translate(${x * 32}px, ${y * 32}px)`;
  };
  const syncState = (g = game) => {
    crouchBtn.classList.toggle('on', !!g.crouch);
    torchBtn.classList.toggle('on', !!g.flashlightOn);
    run.classList.toggle('on', !!(g.touchRun || sprintLocked) && !g.exhausted);
  };
  const actions = {
    't-crouch': () => { game.toggleCrouch(); syncState(); },
    't-torch': () => { game.toggleFlashlight(); syncState(); },
    't-interact': () => game.interactCenter ? game.interactCenter() : game.interact(),
    't-chat': () => onChat?.(),
  };

  root.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !canAcceptInput(game, document.activeElement)) return;
    const id = event.pointerId;
    const button = event.target.closest('button');
    let kind;
    if (base.contains(event.target) && stick === null) {
      kind = 'stick';
      stick = id;
    } else if (button === run && sprint === null) {
      kind = 'sprint';
      sprint = id;
      sprintDownAt = performance.now();
      game.touchRun = true;
      syncState();
    } else if (actions[button?.id]) {
      kind = 'action';
    } else if (look === null) {
      kind = 'look';
      look = id;
    } else return;
    gestures.set(id, {kind, button, x:event.clientX, y:event.clientY,
      startX:event.clientX, startY:event.clientY, drag:false});
    try { root.setPointerCapture(id); } catch {}
    event.preventDefault();
  });

  root.addEventListener('pointermove', event => {
    const gesture = gestures.get(event.pointerId);
    if (!gesture || !canAcceptInput(game, document.activeElement)) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    gesture.drag ||= Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > 10;
    if (gesture.kind === 'stick') {
      const scale = Math.max(42, Math.hypot(dx, dy));
      setStick(dx / scale, dy / scale);
      return;
    }
    if (gesture.kind === 'sprint' && gesture.drag) {
      gesture.kind = look === null ? 'look' : 'ignored';
      if (gesture.kind === 'look') look = event.pointerId;
    }
    if (gesture.kind === 'look' && gesture.drag) {
      game.yaw -= dx * 0.005;
      game.pitch = Math.max(-1.4, Math.min(1.4, game.pitch - dy * 0.005));
      gesture.x = event.clientX;
      gesture.y = event.clientY;
    }
  });

  const finish = event => {
    const id = event.pointerId;
    const gesture = gestures.get(id);
    if (!gesture) return;
    gestures.delete(id);
    if (id === stick) { stick = null; setStick(0, 0); }
    if (id === look) look = null;
    if (id === sprint) {
      sprint = null;
      const heldMs = performance.now() - sprintDownAt;
      if (event.type === 'pointerup' && !gesture.drag && heldMs < 280) {
        sprintLocked = !sprintLocked;
      } else {
        sprintLocked = false;
      }
      game.touchRun = sprintLocked;
      syncState();
    }
    if (event.type === 'pointerup' && !gesture.drag &&
        Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) <= 10 &&
        canAcceptInput(game, document.activeElement)) {
      if (gesture.kind === 'action') actions[gesture.button.id](gesture.button);
      if (gesture.kind === 'look') game.interactAt(event.clientX, event.clientY);
    }
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(type, finish);

  const reset = () => {
    gestures.clear();
    stick = look = sprint = null;
    sprintLocked = false;
    setStick(0, 0);
    game.touchRun = false;
    syncState();
  };
  const setLang = (lang) => {
    const zh = lang === 'zh-CN';
    run.textContent = zh ? '奔跑' : 'RUN';
    crouchBtn.textContent = zh ? '蹲伏' : 'CROUCH';
    torchBtn.textContent = zh ? '手电' : 'TORCH';
    interactBtn.textContent = zh ? '交互' : 'USE';
    chatBtn.textContent = zh ? '聊天' : 'CHAT';
  };
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });

  return { root, reset, syncState, setLang, show: (visible) => {
    game.touchActive = visible;
    root.classList.toggle('on', visible);
    if (!visible) reset();
  } };
}
