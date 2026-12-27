// Deterministic level generator shared by browser client and Node game server.
// A level is a grid maze with open halls, pillars, spawn, exit and collectible fuses.

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rnd) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

export function hashString(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export const CELL = 3.2;
export const WALL_H = 3.05;

export const LEVELS = [
  {
    id: 0, name: 'Level 0 — The Lobby', short: 'Lobby', style: 'lobby', file: 'level1',
    cols: 41, rows: 41, openP: 0.42, hall: 0.55, entitySpeed: 2.55,
    fog: 0x3d3524, fogNear: 12, fogFar: 64, ambient: 0x9c8b5c, ambientI: 1.9,
    lights: 26, lightColor: 0xfff2c0, lightI: 34, lightDist: 18, lightY: 2.85,
    fuses: 0, desc: 'Damp carpet, buzzing fluorescents, endless yellow rooms.',
  },
  {
    id: 1, name: 'Habitable Zone', short: 'Garage', style: 'garage', file: 'level2',
    cols: 39, rows: 39, openP: 0.5, hall: 0.7, entitySpeed: 3.0,
    fog: 0x39434a, fogNear: 12, fogFar: 66, ambient: 0x9fb0bb, ambientI: 2.0,
    lights: 22, lightColor: 0xdff0ff, lightI: 30, lightDist: 20, lightY: 2.9,
    fuses: 0, desc: 'Cold concrete, hazard stripes, fog that eats the light.',
  },
  {
    id: 2, name: 'Pipe Dreams', short: 'Pipes', style: 'pipes', file: 'level3',
    cols: 35, rows: 35, openP: 0.2, hall: 0.1, entitySpeed: 2.85,
    fog: 0x0d1416, fogNear: 6, fogFar: 42, ambient: 0x5d6b73, ambientI: 1.9,
    lights: 20, lightColor: 0xcfd8ff, lightI: 42, lightDist: 16, lightY: 2.8,
    fuses: 0, desc: 'Rusting pipes, wet concrete, something breathing in the dark.',
  },
  {
    id: 3, name: 'Level Fun', short: 'Fun', style: 'fun', file: 'level4',
    cols: 37, rows: 37, openP: 0.34, hall: 0.5, entitySpeed: 3.2,
    fog: 0x14110a, fogNear: 10, fogFar: 56, ambient: 0xb0a06a, ambientI: 2.0,
    lights: 24, lightColor: 0xffe9a0, lightI: 38, lightDist: 17, lightY: 2.8,
    fuses: 4, desc: 'Balloons, cake, and partygoers that never stop smiling.',
  },
  {
    id: 4, name: 'Level !', short: 'Level!', style: 'fun', file: 'level5',
    cols: 37, rows: 37, openP: 0.34, hall: 0.5, entitySpeed: 3.4,
    fog: 0x14110a, fogNear: 10, fogFar: 56, ambient: 0xb0a06a, ambientI: 2.0,
    lights: 24, lightColor: 0xffe9a0, lightI: 38, lightDist: 17, lightY: 2.8,
    fuses: 0, desc: 'The lights went out. Run.',
  },
  {
    id: 5, name: 'Poolrooms', short: 'Pools', style: 'garage', file: 'level6',
    cols: 37, rows: 37, openP: 0.5, hall: 0.7, entitySpeed: 3.0,
    fog: 0x7caaa9, fogNear: 16, fogFar: 88, ambient: 0xd7eeee, ambientI: 1.8,
    lights: 22, lightColor: 0xf1ffff, lightI: 30, lightDist: 20, lightY: 2.9,
    fuses: 0, desc: 'Still water, tiled rooms, and no clear way out.',
  },
  {
    id: 6, name: "Kitty's House", short: 'Kitty', style: 'garage', file: 'level7',
    cols: 37, rows: 37, openP: 0.5, hall: 0.7, entitySpeed: 3.0,
    fog: 0x9ca9a9, fogNear: 16, fogFar: 70, ambient: 0xffffff, ambientI: 1.8,
    lights: 22, lightColor: 0xfff7e7, lightI: 30, lightDist: 20, lightY: 2.9,
    fuses: 0, desc: 'Quiet rooms, and something that lives here.',
  },
  {
    id: 7, name: 'Level End', short: 'End', style: 'garage', file: 'level8',
    cols: 37, rows: 37, openP: 0.5, hall: 0.7, entitySpeed: 3.0,
    fog: 0x39434a, fogNear: 12, fogFar: 66, ambient: 0x9fb0bb, ambientI: 2.0,
    lights: 22, lightColor: 0xdff0ff, lightI: 30, lightDist: 20, lightY: 2.9,
    fuses: 0, desc: 'The way out.',
  },
  {
    id: 8, name: '9223372036854775807', short: 'Stairs', style: 'garage', file: 'level9',
    cols: 37, rows: 37, openP: 0.5, hall: 0.7, entitySpeed: 3.0,
    fog: 0x4d5358, fogNear: 12, fogFar: 72, ambient: 0xdce2e5, ambientI: 1.8,
    lights: 22, lightColor: 0xe4ebff, lightI: 30, lightDist: 20, lightY: 2.9,
    fuses: 0, desc: 'The stairs continue.',
  },
];

function idx(cols, c, r) { return r * cols + c; }

export function generateLevel(levelIndex, seedString) {
  const def = LEVELS[levelIndex % LEVELS.length];
  const seed = hashString(seedString + '|' + levelIndex);
  const rnd = mulberry32(seed);
  const cols = def.cols, rows = def.rows;
  const grid = new Uint8Array(cols * rows).fill(1);

  const inb = (c, r) => c > 0 && r > 0 && c < cols - 1 && r < rows - 1;
  const open = (c, r) => { if (inb(c, r)) grid[idx(cols, c, r)] = 0; };
  const closed = (c, r) => { if (inb(c, r)) grid[idx(cols, c, r)] = 1; };

  // 1. randomized DFS maze on odd lattice -> guaranteed connectivity
  const stack = [[1, 1]];
  open(1, 1);
  while (stack.length) {
    const [c, r] = stack[stack.length - 1];
    const dirs = shuffle([[2, 0], [-2, 0], [0, 2], [0, -2]], rnd);
    let moved = false;
    for (const [dc, dr] of dirs) {
      const nc = c + dc, nr = r + dr;
      if (nc <= 0 || nr <= 0 || nc >= cols - 1 || nr >= rows - 1) continue;
      if (grid[idx(cols, nc, nr)] === 0) continue;
      open(nc, nr); open(c + dc / 2, r + dr / 2);
      stack.push([nc, nr]); moved = true; break;
    }
    if (!moved) stack.pop();
  }

  // 2. blow out walls to create the open, lobby-like halls full of pillars
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      if (grid[idx(cols, c, r)] !== 1) continue;
      if (rnd() < def.openP) {
        let n = 0;
        if (grid[idx(cols, c - 1, r)] === 0) n++;
        if (grid[idx(cols, c + 1, r)] === 0) n++;
        if (grid[idx(cols, c, r - 1)] === 0) n++;
        if (grid[idx(cols, c, r + 1)] === 0) n++;
        if (n >= 1) open(c, r);
      }
    }
  }
  // 3. rectangular halls, leaving regular pillar lattices
  const halls = Math.round(def.hall * 9) + 2;
  for (let i = 0; i < halls; i++) {
    const w = 4 + Math.floor(rnd() * 7), h = 4 + Math.floor(rnd() * 7);
    const c0 = 1 + Math.floor(rnd() * (cols - 2 - w));
    const r0 = 1 + Math.floor(rnd() * (rows - 2 - h));
    for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) open(c, r);
    if (def.style === 'lobby' || def.style === 'garage' || def.style === 'fun') {
      for (let r = r0 + 1; r < r0 + h - 1; r += 2)
        for (let c = c0 + 1; c < c0 + w - 1; c += 2) if (rnd() < 0.72) closed(c, r);
    }
  }

  const isWall = (c, r) => (c < 0 || r < 0 || c >= cols || r >= rows) ? 1 : grid[idx(cols, c, r)];

  // connectivity: keep only the largest open region
  const comp = new Int32Array(cols * rows).fill(-1);
  let best = [], bestId = -1;
  for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
    if (grid[idx(cols, c, r)] !== 0 || comp[idx(cols, c, r)] !== -1) continue;
    const q = [[c, r]], cells = []; comp[idx(cols, c, r)] = r * cols + c;
    while (q.length) {
      const [cx, cy] = q.pop(); cells.push([cx, cy]);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 1 || ny < 1 || nx > cols - 2 || ny > rows - 2) continue;
        if (grid[idx(cols, nx, ny)] !== 0 || comp[idx(cols, nx, ny)] !== -1) continue;
        comp[idx(cols, nx, ny)] = r * cols + c; q.push([nx, ny]);
      }
    }
    if (cells.length > best.length) { best = cells; bestId = r * cols + c; }
  }
  if (!best.length) { open(1, 1); best = [[1, 1]]; }
  for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
    if (grid[idx(cols, c, r)] === 0 && comp[idx(cols, c, r)] !== bestId) closed(c, r);
  }

  // spawn: open cell closest to grid centre inside the surviving region
  const cc = (cols - 1) / 2, cr = (rows - 1) / 2;
  let spawn = best[0];
  let bestD = Infinity;
  for (const [c, r] of best) {
    const d = (c - cc) ** 2 + (r - cr) ** 2;
    if (d < bestD) { bestD = d; spawn = [c, r]; }
  }

  // BFS distances from spawn
  const dist = new Int16Array(cols * rows).fill(-1);
  const q = [spawn]; dist[idx(cols, spawn[0], spawn[1])] = 0;
  let head = 0;
  while (head < q.length) {
    const [cx, cy] = q[head++];
    const d = dist[idx(cols, cx, cy)];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 1 || ny < 1 || nx > cols - 2 || ny > rows - 2) continue;
      if (grid[idx(cols, nx, ny)] !== 0) continue;
      if (dist[idx(cols, nx, ny)] !== -1) continue;
      dist[idx(cols, nx, ny)] = d + 1; q.push([nx, ny]);
    }
  }

  // exit = farthest reachable cell
  let exit = spawn, far = 0;
  for (const [c, r] of best) {
    const d = dist[idx(cols, c, r)];
    if (d > far) { far = d; exit = [c, r]; }
  }

  // fuses: spread by distance bands, deterministic pick
  const fuses = [];
  const want = def.fuses;
  const isReserved = (c, r) => (c === spawn[0] && r === spawn[1]) || (c === exit[0] && r === exit[1]) ||
    fuses.some(f => f.c === c && f.r === r);
  for (let i = 0; i < want; i++) {
    const lo = far * (0.25 + 0.55 * (i / Math.max(1, want)));
    const hi = Math.min(far * 0.98, lo + far * 0.35);
    let pool = best.filter(([c, r]) => {
      const d = dist[idx(cols, c, r)];
      return d >= lo && d <= hi && !isReserved(c, r) &&
        !fuses.some(f => Math.abs(f.c - c) + Math.abs(f.r - r) < 6);
    });
    if (!pool.length) pool = best.filter(([c, r]) => !isReserved(c, r));
    const pick = pool.length ? pool[Math.floor(rnd() * pool.length)] : best[Math.floor(rnd() * best.length)];
    fuses.push({ c: pick[0], r: pick[1], taken: false });
  }

  return {
    def, level: def.id, cols, rows, cell: CELL, wallH: WALL_H, seed,
    grid, spawnCell: spawn, exitCell: exit, fuses,
    spawn: { x: (spawn[0] + 0.5) * CELL, z: (spawn[1] + 0.5) * CELL },
    exit: { x: (exit[0] + 0.5) * CELL, z: (exit[1] + 0.5) * CELL },
    isWall,
  };
}

export function cellCenter(c, r) { return { x: (c + 0.5) * CELL, z: (r + 0.5) * CELL }; }

export function worldToCell(x, z) { return { c: Math.floor(x / CELL), r: Math.floor(z / CELL) }; }

// levels may carry their own cell size and origin (this level does)
export function cellOf(level, x, z) {
  const cell = level.cell || CELL;
  const ox = level.x0 || 0, oz = level.z0 || 0;
  return { c: Math.floor((x - ox) / cell), r: Math.floor((z - oz) / cell) };
}

function wallAt(level, c, r, options = {}) {
  if (c < 0 || r < 0 || c >= level.cols || r >= level.rows) return 1;
  return options.crouch && level.crouchGrid ? level.crouchGrid[r * level.cols + c] : level.isWall(c, r);
}

export function solidAt(level, x, z, options = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return true;
  if (level.supportsLayers) return !canOccupy(level, x, z, 0, options);
  const { c, r } = cellOf(level, x, z);
  return wallAt(level, c, r, options) === 1 || hitsClosedDoor(level, x, z, 0, options);
}

export const PLAYER_RADIUS = 0.26;

function doorBounds(door) {
  const bounds = Array.isArray(door.bounds) ? door.bounds : door.bounds ? [door.bounds] : [];
  return bounds.filter(b => b.trigger !== true && Array.isArray(b.min) && Array.isArray(b.max));
}

function diskHitsRect(x, z, radius, minX, minZ, maxX, maxZ) {
  const nearX = x < minX ? minX : x > maxX ? maxX : x;
  const nearZ = z < minZ ? minZ : z > maxZ ? maxZ : z;
  const dx = x - nearX, dz = z - nearZ;
  return dx * dx + dz * dz <= radius * radius + 1e-10;
}

function diskHitsBox(x, z, radius, bound) {
  return diskHitsRect(x, z, radius, bound.min[0], bound.min[2], bound.max[0], bound.max[2]);
}

function hitsBarrierList(list, level, x, z, radius, options, hasY, height, ignoreDoor) {
  if (!list || !list.length) return false;
  for (let i = 0; i < list.length; i++) {
    const door = list[i];
    if (door.open || door === ignoreDoor) continue;
    const raw = door.bounds;
    if (!raw) continue;
    const isArr = Array.isArray(raw);
    const len = isArr ? raw.length : 1;
    for (let j = 0; j < len; j++) {
      const bound = isArr ? raw[j] : raw;
      if (bound.trigger === true || !Array.isArray(bound.min) || !Array.isArray(bound.max)) continue;
      if (hasY && (options.y + height <= bound.min[1] + 1e-5 || options.y >= bound.max[1] - 1e-5)) continue;
      if (diskHitsRect(x, z, radius, bound.min[0], bound.min[2], bound.max[0], bound.max[2])) return true;
    }
  }
  return false;
}

function hitsClosedDoor(level, x, z, radius, options = {}) {
  const hasY = Number.isFinite(options.y);
  const height = hasY ? (options.height ?? (options.crouch ? level.surfaces?.crouchHeight || .98 : level.surfaces?.standingHeight || 1.7)) : 0;
  const ignoreDoor = options.ignoreDoor;
  return hitsBarrierList(level.dynamicDoors, level, x, z, radius, options, hasY, height, ignoreDoor) ||
    hitsBarrierList(level.exitWalls, level, x, z, radius, options, hasY, height, ignoreDoor);
}

// A support is selected relative to the actor's current feet. Every column can
// retain several floors; neither the global lowest nor highest is privileged.
function supportInCell(level, c, r, y, maxRise = .02) {
  if (c < 0 || r < 0 || c >= level.cols || r >= level.rows) return -1;
  const s = level.surfaces, cell = r * level.cols + c;
  let selected = -1, top = -Infinity;
  const limit = y + maxRise + 1e-5;
  for (let i = s.offsets[cell], end = s.offsets[cell + 1]; i < end; i++) {
    const h = s.heights[i];
    if (h <= limit && h > top) { selected = i; top = h; }
  }
  return selected;
}

function loopTileParams(level, y) {
  const loop = level.loop;
  if (!loop?.repeatAllGeometry || !(loop.periodY > 0)) return null;
  const centre = (level.surfaces.minHeight + level.surfaces.maxHeight) / 2;
  return { base: Math.round((y - centre) / loop.periodY), periodY: loop.periodY };
}

export function groundAt(level, x, z, currentY = 0, options = {}) {
  if (!level.supportsLayers) return 0;
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(currentY)) return null;
  const radius = options.radius ?? PLAYER_RADIUS, cell = level.cell, ox = level.x0, oz = level.z0;
  const c0 = Math.floor((x - radius - ox) / cell), c1 = Math.floor((x + radius - ox) / cell);
  const r0 = Math.floor((z - radius - oz) / cell), r1 = Math.floor((z + radius - oz) / cell);
  if (!Number.isSafeInteger(c0) || !Number.isSafeInteger(c1) || !Number.isSafeInteger(r0) || !Number.isSafeInteger(r1)) return null;
  const s = level.surfaces;
  const maxRise = options.maxRise ?? s.maxStep;
  const maxDrop = options.maxDrop ?? Infinity;
  const cols = level.cols, rows = level.rows;
  const blockOffsets = s.blockOffsets, blockMaxY = s.blockMaxY;
  const loop = loopTileParams(level, currentY);
  const kMin = loop ? -1 : 0, kMax = loop ? 1 : 0;
  let result = null;
  for (let r = r0; r <= r1; r++) {
    const minZ = oz + r * cell, maxZ = minZ + cell;
    for (let c = c0; c <= c1; c++) {
      const minX = ox + c * cell;
      if (!diskHitsRect(x, z, radius, minX, minZ, minX + cell, maxZ)) continue;
      const inBounds = c >= 0 && r >= 0 && c < cols && r < rows;
      const index = r * cols + c;
      for (let k = kMin; k <= kMax; k++) {
        const shift = loop ? (loop.base + k) * loop.periodY : 0;
        const node = supportInCell(level, c, r, currentY - shift, maxRise);
        if (node >= 0) {
          const y = s.heights[node] + shift;
          if (currentY - y <= maxDrop && (result === null || y > result)) result = y;
        }
        // A conservative cell can meet the front face of a stair before its top
        // triangle reaches that cell centre. Its local solid-interval top is the
        // same real step surface and must be considered before rejecting movement.
        if (blockOffsets && inBounds) {
          const riseLimit = currentY + maxRise + 1e-5;
          for (let i = blockOffsets[index], end = blockOffsets[index + 1]; i < end; i++) {
            const top = blockMaxY[i] + shift;
            if (top <= riseLimit && currentY - top <= maxDrop && (result === null || top > result)) result = top;
          }
        }
      }
    }
  }
  return result;
}

function canOccupySurface(level, x, z, radius, options) {
  const y = options.y ?? level.spawn?.y ?? 0;
  if (!Number.isFinite(y)) return false;
  const s = level.surfaces, height = options.height ?? (options.crouch ? s.crouchHeight : s.standingHeight);
  const cell = level.cell, ox = level.x0, oz = level.z0;
  const c0 = Math.floor((x - radius - ox) / cell), c1 = Math.floor((x + radius - ox) / cell);
  const r0 = Math.floor((z - radius - oz) / cell), r1 = Math.floor((z + radius - oz) / cell);
  if (!Number.isSafeInteger(c0) || !Number.isSafeInteger(c1) || !Number.isSafeInteger(r0) || !Number.isSafeInteger(r1)) return false;
  const cols = level.cols, rows = level.rows;
  const blockOffsets = s.blockOffsets, blockMinY = s.blockMinY, blockMaxY = s.blockMaxY;
  const loop = loopTileParams(level, y);
  const kMin = loop ? -1 : 0, kMax = loop ? 1 : 0;
  const flagMask = options.crouch ? 2 : 1;
  for (let r = r0; r <= r1; r++) {
    // Outside the authored collider bounds is air. A real gravity controller
    // must allow walking off a ledge and falling, including the stairs ending.
    if (r < 0 || r >= rows) continue;
    const minZ = oz + r * cell, maxZ = minZ + cell;
    for (let c = c0; c <= c1; c++) {
      if (c < 0 || c >= cols) continue;
      const minX = ox + c * cell;
      if (!diskHitsRect(x, z, radius, minX, minZ, minX + cell, maxZ)) continue;
      const index = r * cols + c;
      if (blockOffsets) {
        const start = blockOffsets[index], end = blockOffsets[index + 1];
        if (start < end) {
          for (let k = kMin; k <= kMax; k++) {
            const shift = loop ? (loop.base + k) * loop.periodY : 0;
            for (let i = start; i < end; i++) {
              if (height === 0) {
                if (blockMinY[i] + shift <= y + 1e-5 && blockMaxY[i] + shift >= y - 1e-5) return false;
              } else if (blockMaxY[i] + shift > y + .025 && blockMinY[i] + shift < y + height - .025) return false;
            }
          }
        }
        continue;
      }
      const node = supportInCell(level, c, r, y, .025);
      if (node >= 0) {
        if (s.ceilings[node] < y + height - .025) return false;
        if (height > 0 && !(s.flags[node] & flagMask)) return false;
      }
      // A floor/ceiling slab crossing the body blocks upward penetration even
      // when no lower floor exists in this column (for example, a bridge).
      for (let i = s.offsets[index], end = s.offsets[index + 1]; i < end; i++) {
        if (s.heights[i] > y + .025 && s.heights[i] < y + height - .025) return false;
      }
    }
  }
  return !hitsClosedDoor(level, x, z, radius, { ...options, y, height });
}

export function navigationPoint(level, nodeId) {
  if (!level.supportsLayers) {
    const c = nodeId % level.cols, r = Math.floor(nodeId / level.cols);
    return { x: (level.x0 || 0) + (c + .5) * level.cell, y: 0, z: (level.z0 || 0) + (r + .5) * level.cell, c, r, nodeId };
  }
  const index = level.surfaces.cells[nodeId], c = index % level.cols, r = Math.floor(index / level.cols);
  return { x: level.x0 + (c + .5) * level.cell, y: level.surfaces.nodeY?.[nodeId] ?? level.surfaces.heights[nodeId],
    z: level.z0 + (r + .5) * level.cell, c, r, nodeId };
}

export function navigationNeighbors(level, nodeId, includeDoors = true) {
  const s = level.surfaces, index = s.cells[nodeId], c = index % level.cols, r = Math.floor(index / level.cols), y = s.nodeY[nodeId];
  const result = [];
  for (const cell of [c > 0 ? index - 1 : -1, c + 1 < level.cols ? index + 1 : -1,
    r > 0 ? index - level.cols : -1, r + 1 < level.rows ? index + level.cols : -1]) {
    if (cell < 0) continue;
    for (let i = s.offsets[cell]; i < s.offsets[cell + 1]; i++) {
      if (!s.walkable[i] || Math.abs(s.nodeY[i] - y) > s.maxStep + 1e-4) continue;
      if (includeDoors && (level.dynamicDoors?.length || level.exitWalls?.length)) {
        const p = navigationPoint(level, i);
        if (hitsClosedDoor(level, p.x, p.z, PLAYER_RADIUS, { y: p.y })) continue;
      }
      result.push(i);
    }
  }
  return result;
}

const doorGridCache = new WeakMap();
const DOOR_CACHE_LIMIT = 8;

function appendClosedKey(key, list) {
  if (!list || !list.length) return key;
  for (let i = 0; i < list.length; i++) {
    const door = list[i];
    if (door.open) continue;
    key += '|' + (door.id ?? i);
    const bounds = doorBounds(door);
    for (let j = 0; j < bounds.length; j++) {
      const b = bounds[j];
      key += ':' + b.min[0] + ',' + b.min[2] + ',' + b.max[0] + ',' + b.max[2];
    }
  }
  return key;
}

function stampClosedList(grid, list, cell, ox, oz, cols, rows) {
  if (!list || !list.length) return;
  for (let i = 0; i < list.length; i++) {
    const door = list[i];
    if (door.open) continue;
    const bounds = doorBounds(door);
    for (let j = 0; j < bounds.length; j++) {
      const bound = bounds[j];
      const c0 = Math.max(0, Math.floor((bound.min[0] - PLAYER_RADIUS - ox) / cell));
      const c1 = Math.min(cols - 1, Math.floor((bound.max[0] + PLAYER_RADIUS - ox) / cell));
      const r0 = Math.max(0, Math.floor((bound.min[2] - PLAYER_RADIUS - oz) / cell));
      const r1 = Math.min(rows - 1, Math.floor((bound.max[2] + PLAYER_RADIUS - oz) / cell));
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        if (diskHitsRect(ox + (c + .5) * cell, oz + (r + .5) * cell, PLAYER_RADIUS, bound.min[0], bound.min[2], bound.max[0], bound.max[2])) {
          grid[r * cols + c] = 1;
        }
      }
    }
  }
}

// Keyed by the base Uint8Array so shallow level copies (e.g. per-monster
// unlocked-door views) reuse cached grids instead of slicing megabytes per call.
function pathGrid(level) {
  const base = level.navigationGrid || level.grid;
  let key = '';
  key = appendClosedKey(key, level.dynamicDoors);
  key = appendClosedKey(key, level.exitWalls);
  if (!key) return base;
  let bucket = doorGridCache.get(base);
  if (bucket) {
    const hit = bucket.get(key);
    if (hit) {
      // refresh recency in Map insertion order
      bucket.delete(key);
      bucket.set(key, hit);
      return hit;
    }
  } else {
    bucket = new Map();
    doorGridCache.set(base, bucket);
  }
  const grid = base.slice(), cell = level.cell || CELL, ox = level.x0 || 0, oz = level.z0 || 0;
  stampClosedList(grid, level.dynamicDoors, cell, ox, oz, level.cols, level.rows);
  stampClosedList(grid, level.exitWalls, cell, ox, oz, level.cols, level.rows);
  bucket.set(key, grid);
  if (bucket.size > DOOR_CACHE_LIMIT) bucket.delete(bucket.keys().next().value);
  return grid;
}

// A disk against the occupied grid squares. Testing only the four cardinal
// offsets misses diagonal corners; both server and browser use this exact test.
export function canOccupy(level, x, z, radius = PLAYER_RADIUS, options = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius) || radius < 0) return false;
  if (level.supportsLayers) return canOccupySurface(level, x, z, radius, options);
  const cell = level.cell || CELL, ox = level.x0 || 0, oz = level.z0 || 0;
  const c0 = Math.floor((x - radius - ox) / cell), c1 = Math.floor((x + radius - ox) / cell);
  const r0 = Math.floor((z - radius - oz) / cell), r1 = Math.floor((z + radius - oz) / cell);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    if (!wallAt(level, c, r, options)) continue;
    const nearX = Math.max(ox + c * cell, Math.min(x, ox + (c + 1) * cell));
    const nearZ = Math.max(oz + r * cell, Math.min(z, oz + (r + 1) * cell));
    if ((x - nearX) ** 2 + (z - nearZ) ** 2 <= radius ** 2 + 1e-10) return false;
  }
  return !hitsClosedDoor(level, x, z, radius);
}

// Substeps prevent tunnelling during slow frames. Resolve both axes on every
// step so a wall blocks its own axis while the player can still slide along it.
export function isUnderTable(level, player, tables = []) {
  const { x, z } = player, y = player.y || 0;
  const inside = tables.some(table => table.active !== false && (table.bounds?.length
    ? table.bounds.some(({ min, max }) => x >= min[0] && x <= max[0] && z >= min[2] && z <= max[2] &&
        y < max[1] && y + 1.7 > min[1])
    : Math.hypot(table.x - x, table.z - z) < (table.r || 1.2)));
  return inside && canOccupy(level, x, z, undefined, { y, crouch: true }) &&
    !canOccupy(level, x, z, undefined, { y });
}

export function moveWithCollision(level, from, to, radius = PLAYER_RADIUS, options = {}) {
  if (level.supportsLayers) return moveOnSurfaces(level, from, to, radius, options);
  let x = from.x, z = from.z;
  let blockedX = false, blockedZ = false;
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(to.x) || !Number.isFinite(to.z)) {
    return { x, z, blockedX: true, blockedZ: true };
  }
  const dx = to.x - x, dz = to.z - z;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / Math.min(0.06, (level.cell || CELL) / 4)));
  if (!Number.isFinite(steps) || steps > 4096) return { x, z, blockedX: true, blockedZ: true };
  for (let i = 0; i < steps; i++) {
    const nx = x + dx / steps;
    if (canOccupy(level, nx, z, radius, options)) x = nx; else blockedX = true;
    const nz = z + dz / steps;
    if (canOccupy(level, x, nz, radius, options)) z = nz; else blockedZ = true;
  }
  return { x, z, blockedX, blockedZ };
}

function moveOnSurfaces(level, from, to, radius, options) {
  let x = from.x, z = from.z, y = Number.isFinite(from.y) ? from.y : level.spawn.y;
  let vy = Number.isFinite(options.verticalVelocity) ? options.verticalVelocity : Number.isFinite(from.vy) ? from.vy : 0;
  const dt = Math.max(0, Math.min(.1, Number(options.dt) || 0)), stepHeight = options.stepHeight ?? level.surfaces.maxStep;
  let blockedX = false, blockedZ = false;
  const initialGround = groundAt(level, x, z, y, { radius, maxRise: .025 });
  let grounded = initialGround !== null && Math.abs(initialGround - y) < .06 && vy <= 0;
  const dx = to.x - x, dz = to.z - z;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / Math.min(.06, level.cell / 4)));
  if (!Number.isFinite(steps) || steps > 4096) return { x, y, z, vy, grounded, blockedX: true, blockedZ: true };
  const tryAxis = (nx, nz) => {
    const support = groundAt(level, nx, nz, y, { radius, maxRise: grounded ? stepHeight : .025 });
    let nextY = y;
    if (grounded && support !== null && support >= y - stepHeight && support <= y + stepHeight + 1e-5) nextY = support;
    if (!canOccupy(level, nx, nz, radius, { ...options, y: nextY })) return false;
    x = nx; z = nz; y = nextY;
    if (support === null || y - support > stepHeight) grounded = false;
    return true;
  };
  for (let i = 0; i < steps; i++) {
    if (!tryAxis(x + dx / steps, z)) blockedX = true;
    if (!tryAxis(x, z + dz / steps)) blockedZ = true;
  }
  const ground = groundAt(level, x, z, y, { radius, maxRise: .025 });
  if (ground !== null && Math.abs(y - ground) < .06 && vy <= 0) { y = ground; vy = 0; grounded = true; }
  else if (dt > 0) {
    grounded = false;
    vy -= (options.gravity ?? 18) * dt;
    const nextY = y + vy * dt;
    if (vy <= 0 && ground !== null && nextY <= ground) { y = ground; vy = 0; grounded = true; }
    else if (canOccupy(level, x, z, radius, { ...options, y: nextY })) y = nextY;
    else vy = 0;
  }
  return { x, y, z, vy, grounded, blockedX, blockedZ };
}

// A legal point beside a diagonal corner can occupy a cell whose centre is too
// close to the wall. Connect it to a nearby navigation centre only when the
// straight capsule segment is clear; never project a wall/void input through it.
function pathEndpoint(level, point, nav) {
  const at = cellOf(level, point.x, point.z);
  if (!nav || (at.c >= 0 && at.r >= 0 && at.c < level.cols && at.r < level.rows && nav[at.r * level.cols + at.c] === 0)) return at;
  if (!canOccupy(level, point.x, point.z)) return at;
  const cell = level.cell || CELL, ox = level.x0 || 0, oz = level.z0 || 0;
  let nearest = null, bestDistance = Infinity;
  for (let dr = -3; dr <= 3; dr++) for (let dc = -3; dc <= 3; dc++) {
    const c = at.c + dc, r = at.r + dr;
    if (c < 0 || r < 0 || c >= level.cols || r >= level.rows || nav[r * level.cols + c]) continue;
    const x = ox + (c + .5) * cell, z = oz + (r + .5) * cell;
    const distance = Math.hypot(x - point.x, z - point.z);
    if (distance >= bestDistance) continue;
    const steps = Math.max(1, Math.ceil(distance / Math.min(.06, cell / 4)));
    let clear = true;
    for (let i = 1; i <= steps; i++) if (!canOccupy(level, point.x + (x - point.x) * i / steps, point.z + (z - point.z) * i / steps)) { clear = false; break; }
    if (clear) { bestDistance = distance; nearest = { c, r }; }
  }
  return nearest || at;
}

function createAStarScratch() {
  return { size: 0, gen: 0, seen: null, closed: null, previous: null, cost: null, heapIds: [], heapCosts: [], heapPriorities: [] };
}

function prepareAStarScratch(scratch, count) {
  if (scratch.size < count) {
    scratch.size = count;
    scratch.gen = 1;
    scratch.seen = new Uint32Array(count);
    scratch.closed = new Uint32Array(count);
    scratch.previous = new Int32Array(count);
    scratch.cost = new Int32Array(count);
  } else {
    scratch.gen++;
    if (scratch.gen >= 0xfffffffe) {
      scratch.seen.fill(0);
      scratch.closed.fill(0);
      scratch.gen = 1;
    }
  }
  scratch.heapIds.length = 0;
  scratch.heapCosts.length = 0;
  scratch.heapPriorities.length = 0;
  return scratch;
}

const gridAStarScratch = createAStarScratch();
const layerAStarScratch = createAStarScratch();

// Four-connected A* with an admissible Manhattan heuristic. It has no arbitrary
// visit budget: long corridors in the grids must remain reachable.
export function findPath(level, from, to) {
  if (level.supportsLayers) return findLayerPath(level, from, to);
  if (!Number.isFinite(from.x) || !Number.isFinite(from.z) || !Number.isFinite(to.x) || !Number.isFinite(to.z)) return [];
  const { cols, rows } = level;
  const grid = pathGrid(level);
  const s = pathEndpoint(level, from, grid), g = pathEndpoint(level, to, grid);
  const blocked = (c, r) => c < 0 || r < 0 || c >= cols || r >= rows || grid[r * cols + c] !== 0;
  if (blocked(s.c, s.r) || blocked(g.c, g.r)) return [];
  if (s.c === g.c && s.r === g.r) return [{ c: g.c, r: g.r }];
  const count = cols * rows, start = s.r * cols + s.c, goal = g.r * cols + g.c;
  const scratch = prepareAStarScratch(gridAStarScratch, count);
  const { gen, seen, closed, previous, cost, heapIds, heapCosts, heapPriorities } = scratch;
  // Break f ties toward the goal; otherwise an empty room expands in a large
  // diamond even though a short straight path already exists.
  const priorityScale = cols + rows + 1;
  const push = (index, value) => {
    const c = index % cols, r = Math.floor(index / cols), h = Math.abs(c - g.c) + Math.abs(r - g.r);
    const priority = (value + h) * priorityScale + h;
    let n = heapIds.length;
    heapIds.push(index); heapCosts.push(value); heapPriorities.push(priority);
    while (n > 0) {
      const parent = (n - 1) >> 1;
      if (heapPriorities[parent] <= priority) break;
      heapIds[n] = heapIds[parent]; heapCosts[n] = heapCosts[parent]; heapPriorities[n] = heapPriorities[parent];
      n = parent;
    }
    heapIds[n] = index; heapCosts[n] = value; heapPriorities[n] = priority;
  };
  const pop = () => {
    const id = heapIds[0], queuedCost = heapCosts[0];
    const index = heapIds.pop(), value = heapCosts.pop(), priority = heapPriorities.pop();
    if (heapIds.length) {
      let n = 0;
      const len = heapIds.length;
      while (n * 2 + 1 < len) {
        let child = n * 2 + 1;
        if (child + 1 < len && heapPriorities[child + 1] < heapPriorities[child]) child++;
        if (heapPriorities[child] >= priority) break;
        heapIds[n] = heapIds[child]; heapCosts[n] = heapCosts[child]; heapPriorities[n] = heapPriorities[child];
        n = child;
      }
      heapIds[n] = index; heapCosts[n] = value; heapPriorities[n] = priority;
    }
    return [id, queuedCost];
  };
  seen[start] = gen; previous[start] = -1; cost[start] = 0; push(start, 0);
  while (heapIds.length) {
    const [current, queuedCost] = pop();
    if (closed[current] === gen || queuedCost !== cost[current]) continue;
    if (current === goal) {
      const path = [];
      for (let i = goal; i !== -1; i = previous[i]) path.push({ c: i % cols, r: Math.floor(i / cols) });
      return path.reverse();
    }
    closed[current] = gen;
    const c = current % cols, r = Math.floor(current / cols), nextCost = queuedCost + 1;
    for (const next of [c > 0 ? current - 1 : -1, c + 1 < cols ? current + 1 : -1,
      r > 0 ? current - cols : -1, r + 1 < rows ? current + cols : -1]) {
      if (next < 0 || grid[next] || closed[next] === gen) continue;
      if (seen[next] === gen && nextCost >= cost[next]) continue;
      seen[next] = gen; cost[next] = nextCost; previous[next] = current; push(next, nextCost);
    }
  }
  return [];
}

function layerEndpoint(level, point) {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.z)) return { node: -1, shift: 0 };
  const y = Number.isFinite(point.y) ? point.y : level.spawn.y, at = cellOf(level, point.x, point.z), s = level.surfaces;
  if (!canOccupy(level, point.x, point.z, PLAYER_RADIUS, { y })) return { node: -1, shift: 0 };
  const loop = loopTileParams(level, y);
  const kMin = loop ? -1 : 0, kMax = loop ? 1 : 0;
  let selected = -1, selectedShift = 0, best = Infinity;
  for (let dr = -3; dr <= 3; dr++) for (let dc = -3; dc <= 3; dc++) {
    const c = at.c + dc, r = at.r + dr;
    if (c < 0 || r < 0 || c >= level.cols || r >= level.rows) continue;
    const index = r * level.cols + c;
    for (let i = s.offsets[index], end = s.offsets[index + 1]; i < end; i++) {
      if (!s.walkable[i]) continue;
      for (let k = kMin; k <= kMax; k++) {
        const shift = loop ? (loop.base + k) * loop.periodY : 0;
        const ny = s.nodeY[i] + shift;
        if (Math.abs(ny - y) > s.maxStep + .05) continue;
        const p = navigationPoint(level, i), dy = ny - y;
        const score = (p.x - point.x) ** 2 + (p.z - point.z) ** 2 + dy * dy;
        if (score >= best || !canOccupy(level, p.x, p.z, PLAYER_RADIUS, { y: ny })) continue;
        selected = i; selectedShift = shift; best = score;
      }
    }
  }
  return { node: selected, shift: selectedShift };
}

function findLayerPath(level, from, to) {
  const startInfo = layerEndpoint(level, from), goalInfo = layerEndpoint(level, to);
  const start = startInfo.node, goal = goalInfo.node;
  if (start < 0 || goal < 0) return [];
  if (start === goal) {
    const p = navigationPoint(level, goal);
    return [{ c: p.c, r: p.r, y: p.y + startInfo.shift, nodeId: goal }];
  }
  const s = level.surfaces, count = s.heights.length, end = navigationPoint(level, goal);
  const scratch = prepareAStarScratch(layerAStarScratch, count);
  const { gen, seen, closed, previous, cost, heapIds, heapCosts, heapPriorities } = scratch;
  const maxStep = s.maxStep;
  const heuristic = i => {
    const p = navigationPoint(level, i);
    return Math.max(Math.abs(p.c - end.c) + Math.abs(p.r - end.r), Math.abs(p.y - end.y) / maxStep);
  };
  const push = (id, value) => {
    const h = heuristic(id), priority = value + h + h * 1e-7;
    let index = heapIds.length;
    heapIds.push(id); heapCosts.push(value); heapPriorities.push(priority);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (heapPriorities[parent] <= priority) break;
      heapIds[index] = heapIds[parent]; heapCosts[index] = heapCosts[parent]; heapPriorities[index] = heapPriorities[parent]; index = parent;
    }
    heapIds[index] = id; heapCosts[index] = value; heapPriorities[index] = priority;
  };
  const pop = () => {
    const id = heapIds[0], queued = heapCosts[0];
    const lastId = heapIds.pop(), value = heapCosts.pop(), priority = heapPriorities.pop();
    if (heapIds.length) {
      let index = 0;
      const len = heapIds.length;
      while (index * 2 + 1 < len) {
        let child = index * 2 + 1;
        if (child + 1 < len && heapPriorities[child + 1] < heapPriorities[child]) child++;
        if (heapPriorities[child] >= priority) break;
        heapIds[index] = heapIds[child]; heapCosts[index] = heapCosts[child]; heapPriorities[index] = heapPriorities[child]; index = child;
      }
      heapIds[index] = lastId; heapCosts[index] = value; heapPriorities[index] = priority;
    }
    return [id, queued];
  };
  seen[start] = gen; previous[start] = -1; cost[start] = 0; push(start, 0);
  const pathShift = startInfo.shift;
  while (heapIds.length) {
    const [current, queued] = pop();
    if (closed[current] === gen || cost[current] !== queued) continue;
    if (current === goal) {
      const path = [];
      for (let i = goal; i !== -1; i = previous[i]) {
        const p = navigationPoint(level, i);
        path.push({ c: p.c, r: p.r, y: p.y + pathShift, nodeId: i });
      }
      return path.reverse();
    }
    closed[current] = gen;
    const neighbors = navigationNeighbors(level, current), nextCost = queued + 1;
    for (let k = 0; k < neighbors.length; k++) {
      const next = neighbors[k];
      if (closed[next] === gen || (seen[next] === gen && cost[next] <= nextCost)) continue;
      seen[next] = gen; cost[next] = nextCost; previous[next] = current; push(next, nextCost);
    }
  }
  return [];
}

function rayHitsBarrierList(list, layered, ax, ay, az, bx, by, bz, ignoreDoor) {
  if (!list || !list.length) return false;
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  for (let i = 0; i < list.length; i++) {
    const door = list[i];
    if (door.open || door === ignoreDoor) continue;
    const raw = door.bounds;
    if (!raw) continue;
    const isArr = Array.isArray(raw);
    const len = isArr ? raw.length : 1;
    for (let j = 0; j < len; j++) {
      const bound = isArr ? raw[j] : raw;
      if (bound.trigger === true || !Array.isArray(bound.min) || !Array.isArray(bound.max)) continue;
      let lo = 0, hi = 1;
      if (Math.abs(dx) < 1e-12) { if (ax < bound.min[0] || ax > bound.max[0]) continue; }
      else { const t0 = (bound.min[0] - ax) / dx, t1 = (bound.max[0] - ax) / dx; lo = Math.max(lo, t0 < t1 ? t0 : t1); hi = Math.min(hi, t0 > t1 ? t0 : t1); if (lo > hi) continue; }
      if (layered) {
        if (Math.abs(dy) < 1e-12) { if (ay < bound.min[1] || ay > bound.max[1]) continue; }
        else { const t0 = (bound.min[1] - ay) / dy, t1 = (bound.max[1] - ay) / dy; lo = Math.max(lo, t0 < t1 ? t0 : t1); hi = Math.min(hi, t0 > t1 ? t0 : t1); if (lo > hi) continue; }
      }
      if (Math.abs(dz) < 1e-12) { if (az < bound.min[2] || az > bound.max[2]) continue; }
      else { const t0 = (bound.min[2] - az) / dz, t1 = (bound.max[2] - az) / dz; lo = Math.max(lo, t0 < t1 ? t0 : t1); hi = Math.min(hi, t0 > t1 ? t0 : t1); if (lo > hi) continue; }
      if (lo <= hi) return true;
    }
  }
  return false;
}

export function hasLineOfSight(level, a, b, options = {}) {
  if (!Number.isFinite(a.x) || !Number.isFinite(a.z) || !Number.isFinite(b.x) || !Number.isFinite(b.z)) return false;
  const offset = options.heightOffset ?? .9;
  const layered = !!level.supportsLayers;
  const ay = (a.y ?? level.spawn?.y ?? 0) + offset, by = (b.y ?? level.spawn?.y ?? 0) + offset;
  const ignoreDoor = options.ignoreDoor;
  if (rayHitsBarrierList(level.dynamicDoors, layered, a.x, ay, a.z, b.x, by, b.z, ignoreDoor) ||
      rayHitsBarrierList(level.exitWalls, layered, a.x, ay, a.z, b.x, by, b.z, ignoreDoor)) return false;
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / Math.min((level.cell || CELL) / 2, .2)));
  const dx = b.x - a.x, dy = by - ay, dz = b.z - a.z;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (solidAt(level, a.x + dx * t, a.z + dz * t,
      layered ? { y: ay + dy * t, height: 0, ignoreDoor } : { ignoreDoor })) return false;
  }
  return true;
}
