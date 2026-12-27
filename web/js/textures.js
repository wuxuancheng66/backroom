// Procedural texture factory — every surface in the game is generated on the GPU-free canvas.
import * as THREE from '../vendor/three.module.js';

const cache = new Map();
const realCache = new Map();
const loader = new THREE.TextureLoader();

// Scene textures (lossless WebP where smaller).
export function realTex(file, repeatX = 1, repeatY = 1) {
  const key = file + '|' + repeatX + '|' + repeatY;
  if (realCache.has(key)) return realCache.get(key);
  const base = loader.load(`/tex/${file}.png`);
  base.wrapS = base.wrapT = THREE.RepeatWrapping;
  base.colorSpace = THREE.SRGBColorSpace;
  base.anisotropy = 8;
  base.repeat.set(repeatX, repeatY);
  realCache.set(key, base);
  return base;
}

function canvas(size = 512) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')];
}

function noise(ctx, size, amount = 18, alpha = 0.05) {
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amount;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);
  if (alpha > 0) {
    ctx.globalAlpha = alpha;
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = Math.random() > 0.5 ? '#000' : '#fff';
      ctx.fillRect(Math.random() * size, Math.random() * size, 1 + Math.random() * 2, 1 + Math.random() * 2);
    }
    ctx.globalAlpha = 1;
  }
}

function stains(ctx, size, color = 'rgba(60,45,20,0.10)', count = 12) {
  for (let i = 0; i < count; i++) {
    const x = Math.random() * size, y = Math.random() * size, r = 30 + Math.random() * 110;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
  }
}

function finish(c, repeat = [1, 1], srgb = true) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  else t.colorSpace = THREE.NoColorSpace;
  return t;
}

// ---------------------------------------------------------------- wallpaper
function makeWallpaper(tint = [201, 189, 124], motif = true) {
  const S = 512;
  const [c, ctx] = canvas(S);
  const [r, g, b] = tint;
  ctx.fillStyle = `rgb(${r},${g},${b})`;
  ctx.fillRect(0, 0, S, S);

  // faint vertical paper seams
  for (let x = 0; x < S; x += 128) {
    ctx.fillStyle = 'rgba(0,0,0,0.045)';
    ctx.fillRect(x, 0, 2, S);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(x + 2, 0, 1, S);
  }
  if (motif) {
    // repeating damask-ish crest, very low contrast
    ctx.strokeStyle = 'rgba(120,104,52,0.16)';
    ctx.fillStyle = 'rgba(120,104,52,0.09)';
    ctx.lineWidth = 1.4;
    for (let y = 64; y < S; y += 256) {
      for (let x = 64; x < S; x += 256) {
        ctx.save();
        ctx.translate(x, y);
        ctx.beginPath();
        ctx.moveTo(0, -22);
        ctx.bezierCurveTo(16, -12, 18, 6, 0, 22);
        ctx.bezierCurveTo(-18, 6, -16, -12, 0, -22);
        ctx.stroke();
        ctx.beginPath(); ctx.arc(0, 0, 5, 0, 7); ctx.fill();
        ctx.beginPath(); ctx.moveTo(-14, 10); ctx.quadraticCurveTo(0, 22, 14, 10); ctx.stroke();
        ctx.restore();
      }
    }
  }
  // dirt gradient at the bottom + mottling
  const grd = ctx.createLinearGradient(0, S * 0.55, 0, S);
  grd.addColorStop(0, 'rgba(70,58,26,0)');
  grd.addColorStop(1, 'rgba(60,48,20,0.30)');
  ctx.fillStyle = grd; ctx.fillRect(0, 0, S, S);
  stains(ctx, S, 'rgba(92,76,32,0.13)', 10);
  noise(ctx, S, 14, 0.035);
  return finish(c);
}

function makeCarpet() {
  const S = 512;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#6b5f45'; ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 26000; i++) {
    const x = Math.random() * S, y = Math.random() * S;
    const v = Math.random();
    ctx.fillStyle = v > 0.5 ? 'rgba(150,132,96,0.22)' : 'rgba(60,50,32,0.26)';
    ctx.fillRect(x, y, 1 + Math.random() * 2, 1 + Math.random());
  }
  stains(ctx, S, 'rgba(40,32,20,0.16)', 14);
  stains(ctx, S, 'rgba(130,110,72,0.12)', 10);
  noise(ctx, S, 12, 0);
  return finish(c, [1, 1]);
}

function makeCeilingTile() {
  const S = 512;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#d5d1bd'; ctx.fillRect(0, 0, S, S);
  // acoustic fissures
  for (let i = 0; i < 5000; i++) {
    const x = Math.random() * S, y = Math.random() * S;
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(120,115,98,0.35)' : 'rgba(180,176,160,0.5)';
    ctx.fillRect(x, y, 2, 2);
  }
  // T-bar frame
  ctx.fillStyle = 'rgba(120,118,104,0.85)';
  ctx.fillRect(0, 0, S, 6); ctx.fillRect(0, 0, 6, S);
  ctx.fillStyle = 'rgba(90,88,78,0.5)';
  ctx.fillRect(0, S - 3, S, 3); ctx.fillRect(S - 3, 0, 3, S);
  stains(ctx, S, 'rgba(120,110,70,0.16)', 6);
  noise(ctx, S, 10, 0.02);
  return finish(c);
}

function makeConcrete(base = '#6c7076') {
  const S = 512;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);
  stains(ctx, S, 'rgba(20,24,28,0.20)', 26);
  stains(ctx, S, 'rgba(150,158,166,0.10)', 16);
  for (let i = 0; i < 1200; i++) {
    ctx.fillStyle = 'rgba(30,34,38,0.20)';
    ctx.beginPath(); ctx.arc(Math.random() * S, Math.random() * S, Math.random() * 1.6, 0, 7); ctx.fill();
  }
  // panel seams
  ctx.strokeStyle = 'rgba(30,34,38,0.30)'; ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, S, S);
  noise(ctx, S, 16, 0.05);
  return finish(c);
}

function makeBrick() {
  const S = 512;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#7d786c'; ctx.fillRect(0, 0, S, S);
  const bw = 64, bh = 26;
  for (let y = 0, row = 0; y < S; y += bh, row++) {
    for (let x = -bw; x < S + bw; x += bw) {
      const ox = (row % 2) * (bw / 2);
      const shade = 40 + Math.random() * 26;
      ctx.fillStyle = `rgb(${shade + 42},${shade + 32},${shade + 24})`;
      ctx.fillRect(x + ox + 2, y + 2, bw - 4, bh - 4);
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(x + ox + 2, y + bh - 5, bw - 4, 3);
    }
  }
  stains(ctx, S, 'rgba(30,36,30,0.22)', 18);
  stains(ctx, S, 'rgba(90,80,60,0.12)', 10);
  noise(ctx, S, 20, 0.05);
  return finish(c);
}

function makeRust() {
  const S = 256;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#8a8d8f'; ctx.fillRect(0, 0, S, S);
  stains(ctx, S, 'rgba(120,62,24,0.55)', 22);
  stains(ctx, S, 'rgba(52,36,20,0.35)', 14);
  for (let i = 0; i < 800; i++) {
    ctx.fillStyle = `rgba(${90 + Math.random() * 80},${45 + Math.random() * 40},${20 + Math.random() * 20},0.5)`;
    ctx.beginPath(); ctx.arc(Math.random() * S, Math.random() * S, Math.random() * 4, 0, 7); ctx.fill();
  }
  noise(ctx, S, 22, 0.06);
  return finish(c);
}

function makeHazard() {
  const S = 256;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#d8c02a'; ctx.fillRect(0, 0, S, S);
  ctx.save(); ctx.translate(S / 2, S / 2); ctx.rotate(-Math.PI / 4); ctx.translate(-S, -S);
  ctx.fillStyle = '#151513';
  for (let i = 0; i < S * 2; i += 64) ctx.fillRect(i, 0, 32, S * 2);
  ctx.restore();
  stains(ctx, S, 'rgba(30,28,20,0.25)', 10);
  noise(ctx, S, 18, 0.04);
  return finish(c);
}

function makeLevelFunWall() {
  const S = 512;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#e8e02a'; ctx.fillRect(0, 0, S, S);
  const grd = ctx.createLinearGradient(0, 0, 0, S);
  grd.addColorStop(0, 'rgba(255,255,190,0.20)');
  grd.addColorStop(1, 'rgba(120,110,10,0.16)');
  ctx.fillStyle = grd; ctx.fillRect(0, 0, S, S);
  // faint wainscot line
  ctx.fillStyle = 'rgba(150,140,20,0.25)';
  ctx.fillRect(0, S * 0.72, S, 4);
  stains(ctx, S, 'rgba(90,80,10,0.10)', 10);
  noise(ctx, S, 10, 0.03);
  return finish(c);
}

function makeRedWall() {
  const S = 512;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#9c1f26'; ctx.fillRect(0, 0, S, S);
  stains(ctx, S, 'rgba(40,0,0,0.30)', 16);
  stains(ctx, S, 'rgba(200,80,80,0.10)', 8);
  noise(ctx, S, 18, 0.05);
  return finish(c);
}

function makeMetalDoor() {
  const S = 256;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#5b6166'; ctx.fillRect(0, 0, S, S);
  ctx.strokeStyle = 'rgba(20,24,26,0.5)'; ctx.lineWidth = 6;
  ctx.strokeRect(12, 12, S - 24, S - 24);
  ctx.fillStyle = 'rgba(160,170,176,0.25)'; ctx.fillRect(24, 30, S - 48, 20);
  stains(ctx, S, 'rgba(80,50,20,0.25)', 10);
  noise(ctx, S, 16, 0.04);
  return finish(c);
}

export const TEX = {
  get lobbyWall() { return cached('lobbyWall', () => realTex('t154')); },
  get lobbyWall2() { return cached('lobbyWall2', () => makeWallpaper([196, 183, 118], false)); },
  get carpet() { return cached('carpet', () => realTex('t004')); },
  get ceiling() { return cached('ceiling', () => realTex('t171')); },
  get concrete() { return cached('concrete', () => realTex('t041')); },
  get concreteDark() { return cached('concreteDark', () => realTex('t041')); },
  get brick() { return cached('brick', makeBrick); },
  get rust() { return cached('rust', () => realTex('m028')); },
  get hazard() { return cached('hazard', makeHazard); },
  get funWall() { return cached('funWall', makeLevelFunWall); },
  get redWall() { return cached('redWall', makeRedWall); },
  get metal() { return cached('metal', () => realTex('t141')); },
};

function cached(key, fn) {
  if (!cache.has(key)) cache.set(key, fn());
  return cache.get(key);
}

export function cloneRepeat(tex, rx, ry) {
  const t = tex.clone();
  t.needsUpdate = true;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  return t;
}
