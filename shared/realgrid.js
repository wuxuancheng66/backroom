// Real scene navigation. Geometry, walls and markers must use the same world
// coordinate system; the exporter supplies walls plus the missing-floor mask.
import { LEVELS, hashString, mulberry32, canOccupy, PLAYER_RADIUS, groundAt, navigationPoint, navigationNeighbors } from './levelgen.js';

export function selectSourceExit(meta, seed, explicitIndex) {
  const exits = (Array.isArray(meta.exits) ? meta.exits : meta.exit ? [meta.exit] : []).filter(e => Number.isFinite(e.x) && Number.isFinite(e.z));
  const selection = meta.exitSelection;
  if (selection?.candidates?.length) {
    const lo = selection.randomMin, hi = selection.randomMaxExclusive;
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || hi <= lo) throw new Error('Invalid source exit selection range');
    const rnd = mulberry32(hashString(`${seed}|${meta.level || ''}|exitSelection`));
    const exitIndex = explicitIndex ?? lo + Math.floor(rnd() * (hi - lo));
    if (!Number.isInteger(exitIndex) || exitIndex < lo || exitIndex >= hi) throw new Error('Exit index lies outside the original game selection range');
    const candidate = selection.candidates.find(c => c.originalIndex === exitIndex);
    if (!candidate) throw new Error('Selected original exit template is missing');
    const exit = exits.find(e => e.activationRoot === candidate.activationRoot || candidate.exits?.includes(e.go));
    if (!exit) throw new Error('Selected exit template has no restored trigger');
    return { exit, exitIndex, activationRoot: candidate.activationRoot, property: selection.property };
  }
  const exitIndex = explicitIndex ?? 0;
  if (exits.length && (!Number.isInteger(exitIndex) || exitIndex < 0 || exitIndex >= exits.length)) throw new Error('Invalid exit index');
  const exit = exits[exitIndex] || null;
  return { exit, exitIndex: exit ? exitIndex : null, activationRoot: exit?.activationRoot ?? null, property: null };
}

function sourceExitWalls(meta, selection) {
  return (meta.exitWalls || []).map(wall => ({ ...wall, id: `exit-wall-${wall.go}`, kind: 'exit-wall', open: wall.exitRoot === selection.activationRoot }));
}

export function buildRealLevel(gridBytes, meta, seed, requestedIndex, options = {}) {
  const { gridW: cols, gridH: rows, cell, x0, z0 } = meta;
  const count = cols * rows;
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 3 || rows < 3 ||
      count > 20_000_000 || ![cell, x0, z0].every(Number.isFinite) || cell <= 0 ||
      !gridBytes || gridBytes.length < Math.ceil(count / 8)) {
    throw new Error('Invalid collision grid dimensions or byte length');
  }
  let levelIndex = requestedIndex;
  if (!Number.isInteger(levelIndex)) {
    levelIndex = Number.isInteger(meta.levelIndex) ? meta.levelIndex :
      LEVELS.findIndex(def => def.file === (meta.level || meta.file));
  }
  if (levelIndex < 0 || levelIndex >= LEVELS.length) levelIndex = 0;
  const def = LEVELS[levelIndex];
  const rnd = mulberry32(hashString(String(seed) + '|' + def.file));
  const fuseBoxes = Array.isArray(meta.fuseBoxes) ? meta.fuseBoxes : [];
  const fuseBox = fuseBoxes.find(box => box.active !== false) || fuseBoxes[0] || null;
  const required = Number.isInteger(fuseBox?.slots) ? fuseBox.slots : def.fuses;
  const insertedSlots = Array.from({ length: required }, (_, i) => !!fuseBox?.insertedSlots?.[i]);
  const initialInserted = insertedSlots.filter(Boolean).length;
  const fuseSource = Array.isArray(meta.fuseSpawns) ? meta.fuseSpawns : Array.isArray(meta.fuses) ? meta.fuses : null;
  const authoredFuses = fuseSource?.filter(f => Number.isFinite(f.x) && Number.isFinite(f.z)) || [];
  const collectibleTotal = fuseSource ? authoredFuses.length : Math.max(0, required - initialInserted);
  if (fuseSource && collectibleTotal + initialInserted !== required) {
    throw new Error(`${def.name}: source fuse spawns (${collectibleTotal}) plus initially inserted slots (${initialInserted}) do not match the fuse box (${required})`);
  }
  const objective = { required, initialInserted, inserted: initialInserted, collected: 0, collectibleTotal, insertedSlots };
  const exitSelection = selectSourceExit(meta, seed, options.exitIndex);
  if (meta.navigation) {
    // Layered scenes enforce standing/crouch clearance from exact 3D blockOffsets
    // and crouchHeight intervals; any flat crouchGridFile is intentionally ignored.
    if (!options.navigationBytes) throw new Error(`${def.name}: layered scene requires navigationBytes; a flat grid cannot represent its floors`);
    return buildLayeredLevel(meta, options.navigationBytes, { def, levelIndex, rnd, objective, fuseBox, authoredFuses, collectibleTotal, exitSelection });
  }
  const grid = new Uint8Array(count);
  for (let i = 0; i < count; i++) grid[i] = (gridBytes[i >> 3] >> (7 - (i & 7))) & 1;
  const isWall = (c, r) => c < 0 || r < 0 || c >= cols || r >= rows ? 1 : grid[r * cols + c];
  const level = { def, level: levelIndex, cols, rows, cell, x0, z0, wallH: 4, grid, isWall, real: true, objective, fuseBox };
  const toWorld = i => ({ x: x0 + (i % cols + .5) * cell, z: z0 + (Math.floor(i / cols) + .5) * cell });
  const authoredSpawn = meta.spawn && Number.isFinite(meta.spawn.x) && Number.isFinite(meta.spawn.z) ? meta.spawn : null;
  const target = authoredSpawn || { x: x0 + cols * cell / 2, z: z0 + rows * cell / 2 };

  // Clearance is measured against the actual blocked cells, not an arbitrarily
  // large 2.5m spawn radius that excluded every corridor in several scenes.
  const clearance = new Int32Array(count).fill(-1);
  const queue = new Int32Array(count);
  let tail = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    if (grid[i] || c === 0 || r === 0 || c === cols - 1 || r === rows - 1) {
      clearance[i] = 0;
      queue[tail++] = i;
    }
  }
  for (let head = 0; head < tail; head++) {
    const i = queue[head], c = i % cols, r = Math.floor(i / cols);
    for (const ni of [c > 0 ? i - 1 : -1, c + 1 < cols ? i + 1 : -1, r > 0 ? i - cols : -1, r + 1 < rows ? i + cols : -1]) {
      if (ni < 0 || clearance[ni] !== -1) continue;
      clearance[ni] = clearance[i] + 1;
      queue[tail++] = ni;
    }
  }

  // Navigation uses capsule-clear cell centres. Rendering/physics keeps the raw
  // wall mask so the player's radius is not applied a second time.
  const navigationGrid = new Uint8Array(count).fill(1);
  for (let i = 0; i < count; i++) {
    if (grid[i]) continue;
    const p = toWorld(i);
    if (canOccupy(level, p.x, p.z)) navigationGrid[i] = 0;
  }
  const component = new Int32Array(count).fill(-1), components = [];
  const borderMargin = Math.ceil(PLAYER_RADIUS / cell);
  for (let first = 0; first < count; first++) {
    if (navigationGrid[first] || component[first] !== -1) continue;
    const id = components.length;
    component[first] = id; queue[0] = first; tail = 1;
    let touchesBorder = false, nearest = first, nearestDistance = Infinity;
    for (let head = 0; head < tail; head++) {
      const i = queue[head], c = i % cols, r = Math.floor(i / cols), p = toWorld(i);
      if (c < borderMargin || r < borderMargin || c >= cols - borderMargin || r >= rows - borderMargin) touchesBorder = true;
      const d = Math.hypot(p.x - target.x, p.z - target.z);
      if (d < nearestDistance) { nearestDistance = d; nearest = i; }
      for (const ni of [c > 0 ? i - 1 : -1, c + 1 < cols ? i + 1 : -1, r > 0 ? i - cols : -1, r + 1 < rows ? i + cols : -1]) {
        if (ni < 0 || navigationGrid[ni] || component[ni] !== -1) continue;
        component[ni] = id; queue[tail++] = ni;
      }
    }
    components.push({ id, size: tail, touchesBorder, nearest, nearestDistance });
  }
  // A component reaching the grid edge in a legacy wall-only export is usually
  // the void outside the building. Never put the exit at its farthest corner.
  const playable = components.filter(c => !c.touchesBorder && c.size >= Math.max(16, (def.fuses + 2) * 3));
  if (!playable.length) throw new Error(`${def.name}: collision grid has no capsule-clear walkable room; restore floor/collider data first`);
  let main = playable.reduce((best, c) => c.size > best.size ? c : best);
  if (authoredSpawn) {
    const atSpawn = playable.reduce((best, c) => c.nearestDistance < best.nearestDistance ? c : best);
    if (atSpawn.nearestDistance <= Math.max(cell * 2, PLAYER_RADIUS * 2)) main = atSpawn;
  }
  const openCells = [];
  for (let i = 0; i < count; i++) {
    if (component[i] !== main.id) navigationGrid[i] = 1;
    else openCells.push(i);
  }
  level.navigationGrid = navigationGrid;
  level.isNavigable = (c, r) => c >= 0 && r >= 0 && c < cols && r < rows && navigationGrid[r * cols + c] === 0;
  level.openCells = openCells;
  level.clearance = clearance;

  let spawnIndex = main.nearest;
  if (!authoredSpawn) {
    const comfortable = Math.ceil((PLAYER_RADIUS + .45) / cell);
    let bestScore = Infinity;
    for (const i of openCells) {
      const p = toWorld(i);
      const score = Math.hypot(p.x - target.x, p.z - target.z) + Math.max(0, comfortable - clearance[i]) * cell * 10;
      if (score < bestScore) { bestScore = score; spawnIndex = i; }
    }
  }
  const spawnCell = [spawnIndex % cols, Math.floor(spawnIndex / cols)];
  let spawn = toWorld(spawnIndex);
  if (authoredSpawn && Math.floor((authoredSpawn.x - x0) / cell) === spawnCell[0] &&
      Math.floor((authoredSpawn.z - z0) / cell) === spawnCell[1] && canOccupy(level, authoredSpawn.x, authoredSpawn.z)) {
    spawn = { x: authoredSpawn.x, z: authoredSpawn.z };
  }
  if (Number.isFinite(authoredSpawn?.yaw)) spawn.yaw = authoredSpawn.yaw;

  const distance = new Int32Array(count).fill(-1);
  distance[spawnIndex] = 0; queue[0] = spawnIndex; tail = 1;
  for (let head = 0; head < tail; head++) {
    const i = queue[head], c = i % cols, r = Math.floor(i / cols);
    for (const ni of [c > 0 ? i - 1 : -1, c + 1 < cols ? i + 1 : -1, r > 0 ? i - cols : -1, r + 1 < rows ? i + cols : -1]) {
      if (ni < 0 || navigationGrid[ni] || distance[ni] !== -1) continue;
      distance[ni] = distance[i] + 1; queue[tail++] = ni;
    }
  }
  let exitIndex = spawnIndex;
  for (const i of openCells) if (distance[i] > distance[exitIndex]) exitIndex = i;
  // Exit-room templates begin inactive and are enabled by h010.
  // Keep them eligible; activeInHierarchy is not their runtime selection rule.
  const authoredExit = exitSelection.exit;
  if (authoredExit) {
    let nearest = Infinity;
    for (const i of openCells) {
      const p = toWorld(i), d = Math.hypot(p.x - authoredExit.x, p.z - authoredExit.z);
      if (d < nearest) { nearest = d; exitIndex = i; }
    }
  }
  const far = distance[exitIndex];
  const fuses = [];
  const used = new Set([spawnIndex, exitIndex]);
  for (let k = 0; k < collectibleTotal; k++) {
    let index;
    if (authoredFuses[k]) {
      let nearest = Infinity;
      for (const i of openCells) {
        if (i === spawnIndex || fuses.some(f => f.r * cols + f.c === i)) continue;
        const p = toWorld(i), d = Math.hypot(p.x - authoredFuses[k].x, p.z - authoredFuses[k].z);
        if (d < nearest) { nearest = d; index = i; }
      }
    } else {
      let pool = openCells.filter(i => distance[i] >= Math.max(2, far * .2) && !used.has(i) &&
        fuses.every(f => Math.hypot((i % cols - f.c) * cell, (Math.floor(i / cols) - f.r) * cell) >= 2.5));
      if (!pool.length) pool = openCells.filter(i => distance[i] > 0 && !used.has(i));
      if (!pool.length) pool = openCells.filter(i => i !== spawnIndex && !fuses.some(f => f.r * cols + f.c === i));
      index = pool[Math.floor(rnd() * pool.length)];
    }
    if (index === undefined) throw new Error(`${def.name}: not enough reachable cells for all fuse objectives`);
    used.add(index);
    const anchor = toWorld(index);
    fuses.push({
      c: index % cols, r: Math.floor(index / cols), taken: false,
      anchor,
      ...(authoredFuses[k] ? {
        x: authoredFuses[k].x, y: authoredFuses[k].y, z: authoredFuses[k].z,
        authored: true, projectionMeters: Math.hypot(anchor.x - authoredFuses[k].x, anchor.z - authoredFuses[k].z),
      } : { x: anchor.x, z: anchor.z, authored: false }),
    });
  }
  const exitRule = authoredExit ? {
    name: authoredExit.name, allPlayersRequired: !!authoredExit.allPlayersRequired,
    initiallyActive: authoredExit.active !== false, bounds: authoredExit.bounds || [],
    source: authoredExit, exitIndex: exitSelection.exitIndex, activationRoot: exitSelection.activationRoot,
  } : { allPlayersRequired: false, initiallyActive: required === 0, bounds: [], source: null };
  // Build the potential navigation component before closing runtime doors. A
  // closed door must not permanently erase the room and objectives behind it.
  const dynamicDoors = (Array.isArray(meta.doors) ? meta.doors : []).map((door, i) => ({
    ...door, id: door.id ?? door.go ?? `door-${i}`, open: !!door.open,
  }));
  let crouchGrid;
  if (options.crouchGridBytes) {
    if (options.crouchGridBytes.length < Math.ceil(count / 8)) throw new Error('Invalid crouch collision grid byte length');
    crouchGrid = new Uint8Array(count);
    for (let i = 0; i < count; i++) crouchGrid[i] = (options.crouchGridBytes[i >> 3] >> (7 - (i & 7))) & 1;
  }
  return {
    ...level, spawnCell, exitCell: [exitIndex % cols, Math.floor(exitIndex / cols)], fuses,
    spawn, exit: toWorld(exitIndex), exitRule, dynamicDoors, exitIndex: exitSelection.exitIndex,
    activationRoot: exitSelection.activationRoot, exitWalls: sourceExitWalls(meta, exitSelection), ...(crouchGrid ? { crouchGrid } : {}),
    navigation: {
      componentCells: main.size, components: components.length,
      authoredSpawn: !!authoredSpawn, authoredExit: !!authoredExit,
      spawnProjectionMeters: authoredSpawn ? Math.hypot(spawn.x - authoredSpawn.x, spawn.z - authoredSpawn.z) : null,
      exitProjectionMeters: authoredExit ? Math.hypot(toWorld(exitIndex).x - authoredExit.x, toWorld(exitIndex).z - authoredExit.z) : null,
    },
  };
}

function buildLayeredLevel(meta, input, rules) {
  const n = meta.navigation, cols = n.gridW, rows = n.gridH, count = cols * rows, size = n.surfaceCount;
  if (n.version !== 1 || n.heightSpace !== 'absolute-world' || !Number.isInteger(size) || size < 1 || size > 20_000_000 ||
      !Number.isInteger(cols) || !Number.isInteger(rows) || count > 20_000_000 || cols < 3 || rows < 3 ||
      ![n.cell, n.x0, n.z0].every(Number.isFinite) || n.cell <= 0) throw new Error('Invalid layered navigation metadata');
  // avoid copying a 50 MB+ buffer: view it directly when it already covers its ArrayBuffer
  const view = input instanceof Uint8Array ? input : new Uint8Array(input);
  const raw = view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
    ? view.buffer
    : view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
  const o = n.byteOffsets;
  for (const [name, bytes] of [['offsets', (count + 1) * 4], ['heights', size * 4], ['ceilings', size * 4], ['flags', size]]) {
    if (!Number.isInteger(o?.[name]) || o[name] < 0 || o[name] + bytes > raw.byteLength || (name !== 'flags' && o[name] % 4)) throw new Error('Invalid layered navigation byte offsets');
  }
  const offsets = new Uint32Array(raw, o.offsets, count + 1), heights = new Float32Array(raw, o.heights, size);
  const ceilings = new Float32Array(raw, o.ceilings, size), flags = new Uint8Array(raw, o.flags, size);
  if (offsets[0] !== 0 || offsets[count] !== size) throw new Error('Invalid layered navigation CSR offsets');
  const cells = new Uint32Array(size), grid = new Uint8Array(count).fill(1);
  for (let cell = 0; cell < count; cell++) {
    if (offsets[cell] > offsets[cell + 1] || offsets[cell + 1] > size) throw new Error('Non-monotonic layered navigation offsets');
    for (let i = offsets[cell]; i < offsets[cell + 1]; i++) {
      if (!Number.isFinite(heights[i]) || Number.isNaN(ceilings[i])) throw new Error('Invalid navigation surface height');
      cells[i] = cell;
      if (flags[i] & 1) grid[cell] = 0;
    }
  }
  const surfaces = { offsets, heights, ceilings, flags, cells, standingHeight: n.standingHeight || 1.7,
    crouchHeight: n.crouchHeight || .98, maxStep: n.maxStep || .46, nodeY: new Float32Array(size), walkable: new Uint8Array(size) };
  surfaces.minHeight = Infinity; surfaces.maxHeight = -Infinity;
  for (const y of heights) { surfaces.minHeight = Math.min(surfaces.minHeight, y); surfaces.maxHeight = Math.max(surfaces.maxHeight, y); }
  if (Number.isInteger(n.blockerCount) && n.blockerCount >= 0) {
    for (const [name, bytes] of [['blockOffsets', (count + 1) * 4], ['blockMinY', n.blockerCount * 4], ['blockMaxY', n.blockerCount * 4]]) {
      if (!Number.isInteger(o[name]) || o[name] < 0 || o[name] % 4 || o[name] + bytes > raw.byteLength) throw new Error('Invalid navigation blocker offsets');
    }
    surfaces.blockOffsets = new Uint32Array(raw, o.blockOffsets, count + 1);
    surfaces.blockMinY = new Float32Array(raw, o.blockMinY, n.blockerCount);
    surfaces.blockMaxY = new Float32Array(raw, o.blockMaxY, n.blockerCount);
    if (surfaces.blockOffsets[0] !== 0 || surfaces.blockOffsets[count] !== n.blockerCount) throw new Error('Invalid blocker CSR length');
  }
  const level = { def: rules.def, level: rules.levelIndex, real: true, supportsLayers: true, nativeWorldY: true,
    cols, rows, cell: n.cell, x0: n.x0, z0: n.z0, wallH: 4, grid, surfaces, objective: rules.objective, fuseBox: rules.fuseBox,
    isWall(c, r) { return c < 0 || r < 0 || c >= cols || r >= rows ? 1 : grid[r * cols + c]; } };
  for (let i = 0; i < size; i++) {
    const index = cells[i], x = n.x0 + (index % cols + .5) * n.cell, z = n.z0 + (Math.floor(index / cols) + .5) * n.cell;
    const y = groundAt(level, x, z, heights[i], { maxRise: surfaces.maxStep });
    surfaces.nodeY[i] = y ?? heights[i];
    if ((surfaces.blockOffsets || flags[i] & 1) && y !== null && Math.abs(y - heights[i]) <= surfaces.maxStep + 1e-4 && canOccupy(level, x, z, PLAYER_RADIUS, { y })) surfaces.walkable[i] = 1;
  }
  const authoredSpawn = meta.spawn;
  if (!authoredSpawn || ![authoredSpawn.x, authoredSpawn.z].every(Number.isFinite)) throw new Error('Layered scenes require an authored spawn');
  const targetY = Number.isFinite(meta.spawnGroundY) ? meta.spawnGroundY : authoredSpawn.y;
  let start = -1, bestScore = Infinity;
  for (let i = 0; i < size; i++) {
    if (!surfaces.walkable[i]) continue;
    const p = navigationPoint(level, i), score = (p.x - authoredSpawn.x) ** 2 + (p.z - authoredSpawn.z) ** 2 + 6 * (p.y - targetY) ** 2;
    if (score < bestScore) { bestScore = score; start = i; }
  }
  if (start < 0) throw new Error(`${rules.def.name}: no capsule-clear layered spawn surface`);
  const startPoint = navigationPoint(level, start);
  if (Math.hypot(startPoint.x - authoredSpawn.x, startPoint.z - authoredSpawn.z) > Math.max(.75, n.cell * 2) ||
      Math.abs(startPoint.y - targetY) > surfaces.maxStep + .05) throw new Error(`${rules.def.name}: authored spawn has no nearby supported capsule surface`);
  let spawn = { x: startPoint.x, y: startPoint.y, z: startPoint.z };
  const sourceGround = groundAt(level, authoredSpawn.x, authoredSpawn.z, targetY, { maxRise: surfaces.maxStep });
  if (sourceGround !== null && Math.abs(sourceGround - targetY) <= surfaces.maxStep + .05 && canOccupy(level, authoredSpawn.x, authoredSpawn.z, PLAYER_RADIUS, { y: sourceGround })) {
    spawn = { x: authoredSpawn.x, y: sourceGround, z: authoredSpawn.z };
  }
  if (Number.isFinite(authoredSpawn.yaw)) spawn.yaw = authoredSpawn.yaw;
  level.spawn = spawn;
  const distance = new Int32Array(size).fill(-1), queue = new Int32Array(size);
  queue[0] = start; distance[start] = 0; let tail = 1;
  for (let head = 0; head < tail; head++) {
    const current = queue[head];
    for (const next of navigationNeighbors(level, current, false)) {
      if (distance[next] !== -1) continue;
      distance[next] = distance[current] + 1; queue[tail++] = next;
    }
  }
  const openNodes = queue.slice(0, tail), seenCells = new Uint8Array(count), openCells = [];
  const navigationGrid = new Uint8Array(count).fill(1);
  for (const i of openNodes) { const cell = cells[i]; navigationGrid[cell] = 0; if (!seenCells[cell]) { seenCells[cell] = 1; openCells.push(cell); } }
  level.openNodes = openNodes; level.openCells = openCells; level.navigationGrid = navigationGrid;
  level.isNavigable = (c, r) => c >= 0 && r >= 0 && c < cols && r < rows && navigationGrid[r * cols + c] === 0;
  let farthest = start;
  for (const i of openNodes) if (distance[i] > distance[farthest]) farthest = i;
  const chooseAnchor = (target, used = new Set(), bodyTarget = true) => {
    let result = -1, best = Infinity;
    const targetHeight = Number.isFinite(target.y) ? target.y - (bodyTarget ? .9 : 0) : spawn.y;
    for (const i of openNodes) {
      if (used.has(i)) continue;
      const p = navigationPoint(level, i), dy = p.y - targetHeight;
      const score = (p.x - target.x) ** 2 + (p.z - target.z) ** 2 + dy * dy;
      if (score < best) { best = score; result = i; }
    }
    return result;
  };
  const fallEnd = meta.loop?.oneTimeEndGame?.find(e => e.script === 'h004') || null;
  const authoredExit = fallEnd || rules.exitSelection.exit;
  const exitNode = fallEnd ? null : authoredExit ? chooseAnchor(authoredExit) : farthest;
  if (!fallEnd && exitNode < 0) throw new Error('No reachable layered exit anchor');
  const exit = fallEnd ? { x: fallEnd.x, y: fallEnd.y, z: fallEnd.z, c: null, r: null } : navigationPoint(level, exitNode), used = new Set(exitNode !== null ? [start, exitNode] : [start]), fuses = [];
  for (let k = 0; k < rules.collectibleTotal; k++) {
    const source = rules.authoredFuses[k];
    let node;
    if (source) {
      node = chooseAnchor(source, new Set([start, ...fuses.map(f => f.nodeId)]));
    } else {
      const pool = [];
      for (let idx = 0; idx < openNodes.length; idx++) {
        const candidate = openNodes[idx];
        if (!used.has(candidate)) pool.push(candidate);
      }
      node = pool.length ? pool[Math.floor(rules.rnd() * pool.length)] : openNodes[Math.floor(rules.rnd() * openNodes.length)];
    }
    if (node < 0) throw new Error('No reachable layered objective anchor');
    used.add(node);
    const anchor = navigationPoint(level, node);
    fuses.push({ c: anchor.c, r: anchor.r, nodeId: node, taken: false, anchor: { x: anchor.x, y: anchor.y, z: anchor.z },
      x: source?.x ?? anchor.x, y: source?.y ?? anchor.y + .9, z: source?.z ?? anchor.z, authored: !!source,
      ...(source ? { projectionMeters: Math.hypot(anchor.x - source.x, anchor.z - source.z) } : {}) });
  }
  const exitRule = authoredExit ? { name: authoredExit.name, allPlayersRequired: !!authoredExit.allPlayersRequired,
    initiallyActive: authoredExit.active !== false, bounds: authoredExit.bounds || [], source: authoredExit,
    exitIndex: rules.exitSelection.exitIndex, activationRoot: rules.exitSelection.activationRoot, kind: fallEnd ? 'fall-end' : 'walk-in' } :
    { allPlayersRequired: false, initiallyActive: rules.objective.required === 0, bounds: [], source: null };
  const dynamicDoors = (meta.doors || []).map((door, i) => ({ ...door, id: door.id ?? door.go ?? `door-${i}`, open: !!door.open }));
  return { ...level, fuses, exit: { x: exit.x, y: exit.y, z: exit.z }, exitRule, dynamicDoors, exitNode: fallEnd ? null : exitNode,
    loop: meta.loop || null, exitReachable: fallEnd ? null : distance[exitNode] >= 0,
    spawnCell: [startPoint.c, startPoint.r], exitCell: [exit.c, exit.r], exitIndex: rules.exitSelection.exitIndex,
    activationRoot: rules.exitSelection.activationRoot, exitWalls: sourceExitWalls(meta, rules.exitSelection),
    navigation: { componentCells: openCells.length, componentNodes: tail, components: null, authoredSpawn: true, authoredExit: !!authoredExit,
      spawnProjectionMeters: Math.hypot(spawn.x - authoredSpawn.x, spawn.z - authoredSpawn.z),
      spawnHeightDifference: spawn.y - targetY,
      exitProjectionMeters: authoredExit ? Math.hypot(exit.x - authoredExit.x, exit.z - authoredExit.z) : null } };
}
