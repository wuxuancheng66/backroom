// Original UIScene layout, font and background. The multiplayer panel keeps
// the room-code workflow explicitly requested by the user.
import { LEVELS } from '../../shared/levelgen.js';
const start = document.querySelector('#source-start-menu');
const panel = document.querySelector('#mode-panel');
const back = document.querySelector('#mode-back');
const solo = document.querySelector('#btn-solo');
const create = document.querySelector('#btn-create');
const join = document.querySelector('.join-row');
const field = document.querySelector('#name-input').closest('.field');
let mode = 'single';

function open(next) {
  mode = next;
  start.classList.add('hidden');
  panel.classList.remove('hidden');
  solo.hidden = mode !== 'single';
  create.hidden = mode === 'single';
  join.hidden = mode === 'single';
  field.hidden = mode === 'single';
  solo.textContent = 'START';
}
function home() { start.classList.remove('hidden'); panel.classList.add('hidden'); }
document.querySelector('#mode-single').addEventListener('click', () => open('single'));
document.querySelector('#mode-multi').addEventListener('click', () => open('multi'));
back.addEventListener('click', home);
const invitedRoom=new URLSearchParams(location.search).get('room');
if(/^[A-Z0-9]{4}$/i.test(invitedRoom||'')) {
  document.querySelector('#code-input').value=invitedRoom.toUpperCase();
  open('multi');
}
function applyMenuLang(chinese) {
  document.documentElement.lang = chinese ? 'zh-CN' : 'en';
  document.querySelector('#mode-single').textContent = chinese ? '单人游戏' : 'Single Player';
  document.querySelector('#mode-multi').textContent = chinese ? '多人游戏' : 'MultiPlayer';
  document.querySelector('#mode-language').textContent = chinese ? 'English' : 'Change Language';
  create.textContent = chinese ? '创建房间' : 'CREATE ROOM';
  document.querySelector('#btn-join').textContent = chinese ? '加入房间' : 'JOIN';
  try { localStorage.setItem('backroom.lang', chinese ? 'zh-CN' : 'en'); } catch {}
  window.dispatchEvent(new CustomEvent('backroom:lang', { detail: chinese ? 'zh-CN' : 'en' }));
  resize();
}
document.querySelector('#mode-language').addEventListener('click', () => {
  applyMenuLang(document.documentElement.lang !== 'zh-CN');
});
try {
  if (localStorage.getItem('backroom.lang') === 'zh-CN') applyMenuLang(true);
} catch {}
new MutationObserver(() => {
  if (document.querySelector('#screen-menu').classList.contains('active')) home();
}).observe(document.querySelector('#screen-menu'), { attributes: true, attributeFilter: ['class'] });

let layout;
const sourceMapNames = { level1: 'Level 0', level2: 'Habitable Zone', level3: 'Pipe Dreams', level4: 'Level Fun =)', level5: 'Level !', level6: 'Poolrooms', level7: "Kitty's House", level8: 'The End?', level9: '9223372036854775807' };
function decorateMaps() {
  if (!layout) return;
  const byId = new Map(layout.objects.map(o => [o.id, o]));
  document.querySelectorAll('.level-card').forEach((card, index) => {
    const name = sourceMapNames[LEVELS[index]?.file];
    const label = layout.objects.find(o => o.text === name && o.path.includes('/MapSelector-SP/'));
    const sprite = label && byId.get(label.parent)?.sprite;
    if (sprite) card.style.backgroundImage = `linear-gradient(transparent 40%,rgba(0,0,0,.85)),url('/ui-source/${sprite.file}')`;
    const title = card.querySelector('.lname');
    if (name && title && title.textContent !== name) title.textContent = name;
  });
}
new MutationObserver(decorateMaps).observe(document.querySelector('#level-grid'), { childList: true, subtree: true });
const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d');
function resize() {
  if (!layout) return;
  const scale = Math.sqrt(innerWidth / 1920 * innerHeight / 1080);
  for (const [id, sourceName] of [['mode-single', 'SinglePlayer'], ['mode-multi', 'MultiPlayer'], ['mode-language', 'Language']]) {
    const def = layout.objects.find(o => o.name === sourceName && o.path === `Canvas/Root/StartMenu/${sourceName}`);
    const text = def && layout.objects.find(o => o.parent === def.id && o.text);
    const element = document.getElementById(id);
    if (!def || !text || !element) continue;
    const width = def.size.x * scale, height = def.size.y * scale;
    Object.assign(element.style, {
      width: `${width}px`, height: `${height}px`,
      left: `${def.anchorMin.x * innerWidth + (def.position.x - def.pivot.x * def.size.x) * scale}px`,
      top: `${innerHeight * (1 - def.anchorMin.y) - (def.position.y + (1 - def.pivot.y) * def.size.y) * scale}px`,
      backgroundColor: `rgb(${def.color.slice(0, 3).map(c => Math.round(c * 255)).join(',')})`,
      color: `rgb(${text.color.slice(0, 3).map(c => Math.round(c * 255)).join(',')})`,
    });
    let size = Math.min(height * .95, (text.bestFit ? text.maxSize : text.fontSize) * scale);
    while (text.bestFit && size > text.minSize * scale) {
      ctx.font = `${size}px ShippedUI, Arial`;
      if (ctx.measureText(element.textContent).width <= (def.size.x + text.size.x) * scale) break;
      size--;
    }
    element.style.fontSize = `${size}px`;
  }
}
fetch('/ui-source/ui.json').then(r => { if (!r.ok) throw new Error('UI source missing'); return r.json(); }).then(async value => {
  layout = value;
  const background = layout.objects.find(o => o.path === 'Canvas/Root/StartMenu/BG');
  if (background?.sprite) document.querySelector('#screen-menu').style.backgroundImage = `url('/ui-source/${background.sprite.file}')`;
  await document.fonts.load('16px ShippedUI');
  resize();
  decorateMaps();
}).catch(error => console.error('Original menu load failed', error));
window.addEventListener('resize', resize);
