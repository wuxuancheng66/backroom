// Builds the visible level geometry from the shared grid generator.
import * as THREE from '../vendor/three.module.js';
import { TEX, cloneRepeat } from './textures.js';
import { CELL, WALL_H, mulberry32, shuffle } from '../../shared/levelgen.js';

class QuadBuilder {
  constructor() { this.pos = []; this.nrm = []; this.uv = []; this.idx = []; }
  quad(a, b, c, d, n, uvs) {
    const base = this.pos.length / 3;
    for (const p of [a, b, c, d]) this.pos.push(p[0], p[1], p[2]);
    for (let i = 0; i < 4; i++) this.nrm.push(n[0], n[1], n[2]);
    for (const t of uvs) this.uv.push(t[0], t[1]);
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

function mat(map, opts = {}) {
  return new THREE.MeshStandardMaterial({
    map, roughness: opts.roughness ?? 0.94, metalness: opts.metalness ?? 0.0,
    color: opts.color ?? 0xffffff, side: opts.side ?? THREE.FrontSide,
    emissive: opts.emissive ?? 0x000000, emissiveIntensity: opts.emissiveIntensity ?? 1,
  });
}

export function buildLevel(level, def) {
  const group = new THREE.Group();
  const style = def.style;
  const { cols, rows, cell } = level;
  const W = cols * cell, D = rows * cell;
  const isWall = level.isWall;

  const wallTex = style === 'lobby' ? TEX.lobbyWall
    : style === 'pipes' ? TEX.brick
      : style === 'garage' ? TEX.concrete
        : TEX.funWall;
  const wallRepeat = [1, 1];
  const wallTint = style === 'lobby' ? 0xf7ebc4 : style === 'fun' ? 0xe8e040 : style === 'garage' ? 0xc8d2d8 : 0xd8d2c4;
  const wallMat = mat(wallTex, {
    roughness: style === 'pipes' ? 0.98 : 0.9,
    color: wallTint,
    emissive: style === 'lobby' ? 0x1a1509 : style === 'fun' ? 0x1a1805 : 0x08090a,
    emissiveIntensity: 0.5,
  });

  const floorTex = style === 'lobby' ? TEX.carpet
    : style === 'fun' ? TEX.concrete
      : TEX.concreteDark;
  const floorTint = style === 'lobby' ? 0xb99a6a : style === 'fun' ? 0x9a9a92 : 0x9aa4aa;
  const floorMat = mat(cloneRepeat(floorTex, W / 4, D / 4), { roughness: 1, color: floorTint });
  const ceilMat = mat(cloneRepeat(style === 'pipes' ? TEX.concreteDark : TEX.ceiling, W / 4, D / 4), {
    roughness: 1,
    emissive: style === 'pipes' ? 0x0a0e12 : style === 'garage' ? 0x1a2024 : 0x4b4230,
    emissiveIntensity: style === 'pipes' ? 0.25 : 0.7,
  });

  // ---- floor & ceiling planes
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(W / 2, 0, D / 2);
  group.add(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, D), ceilMat);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.set(W / 2, WALL_H, D / 2);
  group.add(ceil);

  // ---- walls: only faces exposed to a floor cell
  const wb = new QuadBuilder();
  const H = WALL_H;
  const uS = 1 / 4, vS = 1 / 4;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (isWall(c, r) !== 1) continue;
      const x0 = c * cell, x1 = x0 + cell, z0 = r * cell, z1 = z0 + cell;
      // north face (toward -z)
      if (isWall(c, r - 1) === 0) {
        wb.quad([x0, 0, z0], [x1, 0, z0], [x1, H, z0], [x0, H, z0], [0, 0, -1],
          [[0, 0], [cell * uS, 0], [cell * uS, H * vS], [0, H * vS]]);
      }
      if (isWall(c, r + 1) === 0) {
        wb.quad([x1, 0, z1], [x0, 0, z1], [x0, H, z1], [x1, H, z1], [0, 0, 1],
          [[0, 0], [cell * uS, 0], [cell * uS, H * vS], [0, H * vS]]);
      }
      if (isWall(c - 1, r) === 0) {
        wb.quad([x0, 0, z1], [x0, 0, z0], [x0, H, z0], [x0, H, z1], [-1, 0, 0],
          [[0, 0], [cell * uS, 0], [cell * uS, H * vS], [0, H * vS]]);
      }
      if (isWall(c + 1, r) === 0) {
        wb.quad([x1, 0, z0], [x1, 0, z1], [x1, H, z1], [x1, H, z0], [1, 0, 0],
          [[0, 0], [cell * uS, 0], [cell * uS, H * vS], [0, H * vS]]);
      }
    }
  }
  const walls = new THREE.Mesh(wb.build(), wallMat);
  walls.castShadow = false;
  group.add(walls);

  // ---- wall trim / skirting for the lobby look
  if (style === 'lobby' || style === 'fun') {
    const tb = new QuadBuilder();
    for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
      if (isWall(c, r) !== 1) continue;
      const x0 = c * cell, x1 = x0 + cell, z0 = r * cell, z1 = z0 + cell;
      const h = 0.12;
      const add = (ax, az, bx, bz, nx, nz) => tb.quad([ax, 0, az], [bx, 0, bz], [bx, h, bz], [ax, h, az], [nx, 0, nz], [[0, 0], [1, 0], [1, 1], [0, 1]]);
      if (isWall(c, r - 1) === 0) add(x0, z0 - 0.012, x1, z0 - 0.012, 0, -1);
      if (isWall(c, r + 1) === 0) add(x1, z1 + 0.012, x0, z1 + 0.012, 0, 1);
      if (isWall(c - 1, r) === 0) add(x0 - 0.012, z1, x0 - 0.012, z0, -1, 0);
      if (isWall(c + 1, r) === 0) add(x1 + 0.012, z0, x1 + 0.012, z1, 1, 0);
    }
    const trimTex = TEX.metal.clone();
    trimTex.needsUpdate = true;
    trimTex.wrapS = trimTex.wrapT = THREE.RepeatWrapping;
    trimTex.repeat.set(1, 1);
    group.add(new THREE.Mesh(tb.build(), new THREE.MeshStandardMaterial({ map: trimTex, color: 0x6f6142, roughness: 0.85 })));
  }

  // ---- ceiling light panels + light rig anchor points
  const lights = [];
  const panelGeo = new THREE.BoxGeometry(cell * 0.70, 0.07, cell * 0.70);
  const panelMat = new THREE.MeshStandardMaterial({
    color: style === 'fun' ? 0xfff9cf : 0xfff4c9, emissive: style === 'pipes' ? 0x88a4c8 : 0xfff0b0,
    emissiveIntensity: style === 'pipes' ? 1.6 : 2.0, roughness: 0.4,
  });
  const panels = new THREE.InstancedMesh(panelGeo, panelMat, Math.ceil(cols * rows / 4) + 8);
  let pi = 0;
  const dummy = new THREE.Object3D();
  const lightStep = 3;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (isWall(c, r) === 1) continue;
    if (c % lightStep !== 0 || r % lightStep !== 0) continue;
    // needs a little clearance so panels do not sit inside walls
    dummy.position.set((c + 0.5) * cell, WALL_H - 0.06, (r + 0.5) * cell);
    dummy.updateMatrix();
    panels.setMatrixAt(pi++, dummy.matrix);
    lights.push({ x: (c + 0.5) * cell, z: (r + 0.5) * cell, flicker: Math.random() });
  }
  panels.count = pi;
  group.add(panels);

  // ---- style specific props
  const props = { tables: [], balloons: [], pipes: [] };

  if (style === 'pipes') {
    const pipeGeo = new THREE.CylinderGeometry(0.16, 0.16, cell, 10, 1, true);
    const pipeMat = mat(cloneRepeat(TEX.rust, 3, 1), { roughness: 0.85, metalness: 0.35 });
    const inst = new THREE.InstancedMesh(pipeGeo, pipeMat, 4000);
    let n = 0;
    const m = new THREE.Object3D();
    for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
      if (isWall(c, r) !== 1) continue;
      for (const [dc, dr, nx, nz] of [[0, -1, 0, -1], [0, 1, 0, 1], [-1, 0, -1, 0], [1, 0, 1, 0]]) {
        if (isWall(c + dc, r + dr) !== 0) continue;
        for (let k = 0; k < 3; k++) {
          const y = 0.75 + k * 0.62;
          m.position.set((c + 0.5) * cell + nx * (cell / 2 - 0.3), y, (r + 0.5) * cell + nz * (cell / 2 - 0.3));
          m.rotation.set(0, 0, 0);
          // wall faces toward ±X -> pipe runs along Z; faces toward ±Z -> pipe runs along X
          if (nx !== 0) m.rotation.x = Math.PI / 2; else m.rotation.z = Math.PI / 2;
          m.updateMatrix();
          if (n < 4000) inst.setMatrixAt(n++, m.matrix);
        }
      }
    }
    inst.count = n;
    group.add(inst);
  }

  if (style === 'garage') {
    // hazard-striped bases on free-standing pillars
    const hb = new QuadBuilder();
    const hMat = mat(cloneRepeat(TEX.hazard, 1, 1), { roughness: 0.9 });
    for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
      if (isWall(c, r) !== 1) continue;
      const free = isWall(c - 1, r) === 0 && isWall(c + 1, r) === 0 && isWall(c, r - 1) === 0 && isWall(c, r + 1) === 0;
      if (!free) continue;
      const x0 = c * cell + 0.02, x1 = x0 + cell - 0.04, z0 = r * cell + 0.02, z1 = z0 + cell - 0.04;
      const h = style === 'garage' ? 1.15 : 0.55;
      const add = (ax, az, bx, bz, nx, nz) => hb.quad([ax, 0, az], [bx, 0, bz], [bx, h, bz], [ax, h, az], [nx, 0, nz], [[0, 0], [1, 0], [1, 1], [0, 1]]);
      add(x0, z0, x1, z0, 0, -1); add(x1, z1, x0, z1, 0, 1);
      add(x0, z1, x0, z0, -1, 0); add(x1, z0, x1, z1, 1, 0);
    }
    group.add(new THREE.Mesh(hb.build(), hMat));
  }

  if (style === 'garage') {
    // red sprinkler pipes across the ceiling
    const pg = new THREE.CylinderGeometry(0.09, 0.09, cell * 1.5, 8, 1, true);
    const pm = new THREE.MeshStandardMaterial({ color: 0x8d1a1a, roughness: 0.55, metalness: 0.4 });
    const inst = new THREE.InstancedMesh(pg, pm, 200);
    let n = 0; const m = new THREE.Object3D();
    for (let r = 2; r < rows - 2; r += 3) {
      for (let c = 2; c < cols - 2; c += 3) {
        if (isWall(c, r) === 1 || isWall(c, r + 1) === 1) continue;
        m.position.set((c + 0.5) * cell, WALL_H - 0.35, (r + 1) * cell);
        m.rotation.set(Math.PI / 2, 0, 0); m.updateMatrix();
        if (n < 200) inst.setMatrixAt(n++, m.matrix);
      }
    }
    inst.count = n; group.add(inst);
  }

  if (style === 'fun') {
    // red accent walls on some segments
    const rb = new QuadBuilder();
    for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
      if (isWall(c, r) !== 1) continue;
      if (Math.random() > 0.22) continue;
      const x0 = c * cell, x1 = x0 + cell, z0 = r * cell, z1 = z0 + cell;
      const add = (ax, az, bx, bz, nx, nz) => rb.quad([ax, 0, az], [bx, 0, bz], [bx, H, bz], [ax, H, az], [nx, 0, nz], [[0, 0], [1, 0], [1, 1], [0, 1]]);
      if (isWall(c, r - 1) === 0) add(x0, z0 - 0.015, x1, z0 - 0.015, 0, -1);
      if (isWall(c, r + 1) === 0) add(x1, z1 + 0.015, x0, z1 + 0.015, 0, 1);
      if (isWall(c - 1, r) === 0) add(x0 - 0.015, z1, x0 - 0.015, z0, -1, 0);
      if (isWall(c + 1, r) === 0) add(x1 + 0.015, z0, x1 + 0.015, z1, 1, 0);
    }
    const rm = new THREE.Mesh(rb.build(), mat(TEX.redWall, { roughness: 0.85 }));
    group.add(rm);
  }

  // ---- tables / chairs / balloons
  const woodMat = new THREE.MeshStandardMaterial({ color: 0xe8e2d0, roughness: 0.55 });
  const legMat = new THREE.MeshStandardMaterial({ color: 0x6b6152, roughness: 0.8 });
  const tableGeo = new THREE.BoxGeometry(1.9, 0.09, 1.0);
  const legGeo = new THREE.BoxGeometry(0.09, 0.72, 0.09);
  const chairGeo = new THREE.BoxGeometry(0.42, 0.06, 0.42);

  const putTable = (x, z) => {
    const t = new THREE.Group();
    const top = new THREE.Mesh(tableGeo, woodMat); top.position.y = 0.76; t.add(top);
    for (const [dx, dz] of [[-0.8, -0.4], [0.8, -0.4], [-0.8, 0.4], [0.8, 0.4]]) {
      const l = new THREE.Mesh(legGeo, legMat); l.position.set(dx, 0.36, dz); t.add(l);
    }
    t.position.set(x, 0, z); t.rotation.y = Math.random() * Math.PI;
    group.add(t);
    props.tables.push({ x, z, r: 1.25 });
  };

  const putChair = (x, z) => {
    const g = new THREE.Group();
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.05, 0.42), new THREE.MeshStandardMaterial({ color: 0xf0e94a, roughness: 0.5 }));
    seat.position.y = 0.45; g.add(seat);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.05), new THREE.MeshStandardMaterial({ color: 0xf0e94a, roughness: 0.5 }));
    back.position.set(0, 0.66, -0.18); g.add(back);
    for (const [dx, dz] of [[-0.17, -0.17], [0.17, -0.17], [-0.17, 0.17], [0.17, 0.17]]) {
      const l = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.45, 0.04), new THREE.MeshStandardMaterial({ color: 0xd8d028 }));
      l.position.set(dx, 0.22, dz); g.add(l);
    }
    g.position.set(x, 0, z); g.rotation.y = Math.random() * Math.PI * 2;
    group.add(g);
  };

  const balloonGeo = new THREE.SphereGeometry(0.28, 14, 12);
  const ballMats = [0xc92b2b, 0x2b4ec9, 0xc9b42b].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.35 }));
  const putBalloon = (x, z, y = 1.5) => {
    const b = new THREE.Mesh(balloonGeo, ballMats[Math.floor(Math.random() * 3)]);
    b.scale.set(1, 1.18, 1);
    b.position.set(x, y, z);
    group.add(b);
    props.balloons.push({ mesh: b, phase: Math.random() * 6.28, baseY: y });
  };

  const freeCells = [];
  const [sc, sr] = level.spawnCell, [ec, er] = level.exitCell;
  for (let r = 2; r < rows - 2; r++) for (let c = 2; c < cols - 2; c++) {
    // keep the spawn cell and the portal mouth clear of furniture
    if (Math.hypot(c - sc, r - sr) < 3.2) continue;
    if (Math.hypot(c - ec, r - er) < 3.2) continue;
    if (isWall(c, r) === 0 && isWall(c - 1, r) === 0 && isWall(c + 1, r) === 0 && isWall(c, r - 1) === 0 && isWall(c, r + 1) === 0) {
      freeCells.push([c, r]);
    }
  }
  const prnd = mulberry32(level.seed ^ 0x9e3779b9);
  shuffle(freeCells, prnd);

  if (style === 'lobby') {
    for (const [c, r] of freeCells.slice(0, 8)) {
      if (Math.random() < 0.5) putTable((c + 0.5) * cell, (r + 0.5) * cell);
    }
    for (const [c, r] of freeCells.slice(8, 14)) putChair((c + 0.5) * cell, (r + 0.5) * cell);
  }
  if (style === 'fun') {
    for (const [c, r] of freeCells.slice(0, 22)) putTable((c + 0.5) * cell, (r + 0.5) * cell);
    for (const [c, r] of freeCells.slice(22, 44)) putChair((c + 0.5) * cell, (r + 0.5) * cell);
    for (const [c, r] of freeCells.slice(44, 90)) putBalloon((c + 0.5) * cell + (Math.random() - 0.5) * 2, (r + 0.5) * cell + (Math.random() - 0.5) * 2, 1.35 + Math.random() * 0.9);
  }
  if (style === 'garage') {
    for (const [c, r] of freeCells.slice(0, 8)) putChair((c + 0.5) * cell, (r + 0.5) * cell);
  }

  // ---- exit portal (a hole punched through reality in the floor)
  const exitGroup = new THREE.Group();
  const holeGeo = new THREE.CircleGeometry(1.5, 40);
  const holeMat = new THREE.MeshBasicMaterial({ color: 0x05040a, transparent: true, opacity: 0.96 });
  const hole = new THREE.Mesh(holeGeo, holeMat);
  hole.rotation.x = -Math.PI / 2; hole.position.y = 0.012;
  exitGroup.add(hole);
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(1.45, 1.75, 48),
    new THREE.MeshBasicMaterial({ color: 0x9be7ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.02;
  exitGroup.add(ring);
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(1.4, 1.6, 3.0, 28, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x6fd8ff, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false })
  );
  beam.position.y = 1.5; exitGroup.add(beam);
  exitGroup.position.set(level.exit.x, 0, level.exit.z);
  exitGroup.visible = false;
  group.add(exitGroup);

  // ---- fuse pickups
  const fuseMeshes = [];
  const fuseGeo = new THREE.BoxGeometry(0.22, 0.42, 0.22);
  for (let i = 0; i < level.fuses.length; i++) {
    const f = level.fuses[i];
    const g = new THREE.Group();
    const core = new THREE.Mesh(fuseGeo, new THREE.MeshStandardMaterial({ color: 0xffcf5c, emissive: 0xffa31a, emissiveIntensity: 2.2, roughness: 0.4 }));
    g.add(core);
    const halo = new THREE.Mesh(new THREE.SphereGeometry(0.55, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.14, depthWrite: false }));
    g.add(halo);
    g.position.set((f.c + 0.5) * cell, 1.05, (f.r + 0.5) * cell);
    group.add(g);
    fuseMeshes.push(g);
  }

  return { group, lights, props, exitGroup, fuseMeshes, materials: { wallMat, floorMat, ceilMat } };
}

// Simple, readable entity silhouette: tall, thin, wrong proportions.
let ENTITY_GEO = null;
export async function loadEntityMesh() {
  if (ENTITY_GEO) return ENTITY_GEO;
  const buf = await (await fetch('/entity/body.bin')).arrayBuffer();
  const meta = await (await fetch('/entity/meta.json')).json();
  const n = meta.count;
  const f = new Float32Array(buf);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(f.subarray(0, n * 3), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(f.subarray(n * 3, n * 6), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(f.subarray(n * 6, n * 8), 2));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, n * 8 * 4), 1));
  g.computeBoundingSphere();
  ENTITY_GEO = g;
  return g;
}

export function buildEntity(style) {
  const g = new THREE.Group();
  if (ENTITY_GEO) {
    const skin = new THREE.MeshStandardMaterial({ color: 0x8a6a62, roughness: 0.95, metalness: 0.02 });
    const body = new THREE.Mesh(ENTITY_GEO, skin);
    body.scale.setScalar(1.0);
    g.add(body);
    const eyeMat = new THREE.MeshBasicMaterial({ color: style === 'fun' ? 0xff2a2a : 0xfff1a8 });
    for (const sx of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 8), eyeMat);
      eye.position.set(sx * 0.07, 1.62, 0.13); g.add(eye);
    }
    g.add(new THREE.PointLight(eyeMat.color, 1.6, 4, 2).translateY(1.62));
    return g;
  }
  const dark = new THREE.MeshStandardMaterial({ color: 0x0a0a0c, roughness: 0.85 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 1.35, 6, 12), dark);
  body.position.y = 1.25; g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 12), dark);
  head.position.y = 2.25; head.scale.set(0.85, 1.15, 0.85); g.add(head);
  const armGeo = new THREE.CapsuleGeometry(0.075, 1.1, 4, 8);
  for (const s of [-1, 1]) {
    const arm = new THREE.Mesh(armGeo, dark);
    arm.position.set(s * 0.33, 1.35, 0); arm.rotation.z = s * 0.18; g.add(arm);
  }
  const eyeMat = new THREE.MeshBasicMaterial({ color: style === 'fun' ? 0xff3b3b : 0xfff1a8 });
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), eyeMat);
    eye.position.set(s * 0.1, 2.28, 0.21); g.add(eye);
  }
  const glow = new THREE.PointLight(eyeMat.color, 2.5, 6, 2);
  glow.position.set(0, 2.2, 0.2); g.add(glow);
  return g;
}
