// 房间与游戏进度由服务端管理；客户端和服务端共用真实场景的胶囊碰撞。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomInt } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { LEVELS, canOccupy, moveWithCollision, findPath, hasLineOfSight } from './shared/levelgen.js';
import { buildRealLevel } from './shared/realgrid.js';
import * as navigation from './shared/levelgen.js';
import { interactionAim, interactionDistance } from './shared/interactions.js';
import {
  monsterDistance, monsterSight, monsterTravel, turnMonster,
  monsterBalance, monsterAttackTiming, monsterSpawnDelay,
  computePcmRms, movementNoise, evaluateNoiseHearing,
} from './shared/monsters.js';
import { createKittyState, tickKitty, commitKittySpawn, collectKittyToy, interactWithKitty, kittySnapshot } from './shared/kitty.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.glb': 'model/gltf-binary' };
const COLORS = [0x8fd6ff, 0xffd166, 0xb6a6ff, 0x8ef0b2];
MIME['.webp'] = 'image/webp';
MIME['.ttf'] = 'font/ttf';
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const clean = (s, max = 16) => String(s ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
const KEY_COLORS = ['red', 'blue', 'green', 'iron'];
const MAX_ROOMS = 128;
const SNAP_HEARTBEAT_MS = 500;
const LOADING_SNAP_MS = 1000;
const NOISE_DECAY_MS = 1400;
const VOICE_RMS_GATE = 0.035;
const VOICE_NOISE_COOLDOWN_MS = 400;
const MOVE_NOISE_COOLDOWN_MS = 280;
const SPOTTED_COOLDOWN_MS = 4000;
const POSTURE_MAX_SPEED = [3.6, 3.6, 5.65, 1.95];

function allowToken(player, key, now, capacity, refillPerSec) {
  let bucket = player._limits?.[key];
  if (!bucket) {
    if (!player._limits) player._limits = {};
    bucket = { tokens: capacity, at: now };
    player._limits[key] = bucket;
  }
  const elapsed = Math.max(0, (now - bucket.at) / 1000);
  bucket.at = now;
  bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * refillPerSec);
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

function recordPlayerNoise(player, level, now) {
  if (!player || level <= 0) return;
  const current = playerNoiseValue(player, now);
  if (level >= current) {
    player.noisePeak = Math.min(1, level);
    player.noiseAt = now;
  }
}

function playerNoiseValue(player, now) {
  if (!player?.noisePeak || !player.noiseAt) return 0;
  const age = Math.max(0, now - player.noiseAt);
  if (age >= NOISE_DECAY_MS) return 0;
  return +(player.noisePeak * (1 - age / NOISE_DECAY_MS)).toFixed(2);
}

function filterReachablePoints(level, points) {
  if (!Array.isArray(points) || !points.length) return [];
  const valid = [];
  for (const point of points) {
    if (!point || !finite(point.x) || !finite(point.z)) continue;
    const y = level.supportsLayers ? navigation.groundAt(level, point.x, point.z, point.y) : 0;
    if (!finite(y) || !canOccupy(level, point.x, point.z, undefined, { y })) continue;
    valid.push(point);
  }
  return valid;
}

function goalKey(goal) {
  return goal ? `${Math.round(goal.x * 2)}:${Math.round((goal.y || 0) * 2)}:${Math.round(goal.z * 2)}` : '';
}

function readLevel(index, seed) {
  const def = LEVELS[index];
  if (!def) throw new Error('未知关卡');
  const candidates = [`web/rebuilt/${def.file}`, index === 0 ? 'web/level1v2' : `web/levels/${def.file}`];
  const dir = candidates.find(d => fs.existsSync(path.join(ROOT, d, 'scene.json')));
  if (!dir) throw new Error(`${def.name} 的场景资源尚未就绪`);
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'scene.json'), 'utf8'));
  const bytes = fs.readFileSync(path.join(ROOT, dir, 'grid.bin'));
  const crouchGridBytes = meta.crouchGridFile ? fs.readFileSync(path.join(ROOT, dir, meta.crouchGridFile)) : undefined;
  const navigationBytes = meta.navigation?.file ? fs.readFileSync(path.join(ROOT, dir, meta.navigation.file)) : undefined;
  const level = buildRealLevel(bytes, meta, seed, index, { crouchGridBytes, navigationBytes });
  const expected = level.objective?.collectibleTotal ?? def.fuses;
  if (expected && level.fuses.length !== expected) throw new Error(`${def.name} 缺少可达的保险丝`);
  return { level, meta, assetBase: '/' + dir.slice(4) };
}

export function createGameServer(options = {}) {
  const web = path.join(ROOT, 'web');
  const rawLevelLoader = options.levelLoader || readLevel;
  const levelCache = new Map();
  function levelLoader(index, seed) {
    const key = index + ':' + seed;
    const hit = levelCache.get(key);
    if (hit) return hit;
    const built = rawLevelLoader(index, seed);
    levelCache.set(key, built);
    if (levelCache.size > 16) levelCache.delete(levelCache.keys().next().value);
    return built;
  }
  const clock = options.now || Date.now;
  const rooms = new Map();
  let nextId = 1;
  const actorFile = path.join(ROOT, 'web/actors/manifest.json');
  const actorCatalog = options.actorCatalog ?? (fs.existsSync(actorFile) ? JSON.parse(fs.readFileSync(actorFile, 'utf8')) : null);

  function send(p, msg) { if (p.ws.readyState === 1 && p.ws.bufferedAmount < 1024 * 1024) p.ws.send(JSON.stringify(msg)); }
  function broadcast(room, msg) { for (const p of room.players.values()) send(p, msg); }
  function lobbyPayload(room) {
    return { t: 'lobby', code: room.code, hostId: room.hostId, state: room.state, levelIndex: room.levelIndex, seed: room.seed,
      players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, color: p.color, ready: p.readyRevision === room.revision, alive: +p.alive })) };
  }
  function objective(room) {
    if (room.endTriggers?.length) return { type: 'endgame', exitOpen: false };
    if (room.puzzle?.type === 'toys') return { type: 'toys', collected: room.kittyState?.toyCount || 0, required: 4, exitOpen: false };
    const notesList = room.puzzle?.type === 'passcode' ? [...room.discoveredNotes].sort((a, b) => a - b) : undefined;
    if (room.puzzle?.type === 'passcode') return {
      type: 'passcode', required: 3, collected: room.discoveredNotes.size, notes: notesList,
      terminal: room.puzzle.terminal, exitOpen: false,
    };
    return { type: room.fuses?.length ? 'fusebox' : 'exit', collected: room.fuses?.filter(f => f.taken).length || 0,
      required: room.required || 0, collectibleTotal: room.fuses?.length || 0, inserted: room.inserted || 0, exitOpen: !!room.exitOpen,
      keysFound: room.keys.filter(key => key.taken).length, keyTotal: room.keys.length,
      fusebox: room.fusebox || null, exit: room.level?.exit || null, waitingForPlayers: room.exitWaiting || 0 };
  }
  function levelPayload(room) {
    return { t: 'level', levelIndex: room.levelIndex, revision: room.revision, seed: room.seed, assetBase: room.assetBase,
      spawn: room.level.spawn, exitIndex: room.level.exitIndex,
      exit: { ...room.level.exit, activationRoot: room.level.activationRoot ?? room.exitRule?.activationRoot }, startedAt: room.startedAt, def: { ...LEVELS[room.levelIndex] },
      fuses: room.fuses, keys: room.keys, doors: doorStates(room), puzzle: sanitizePuzzle(room.puzzle),
      exitOpen: room.exitOpen, inserted: room.inserted, objective: objective(room), total: LEVELS.length };
  }
  // the digits are handed out one note at a time by the interact handler, never in bulk
  function sanitizePuzzle(puzzle) {
    if (!puzzle || !Array.isArray(puzzle.notes)) return puzzle;
    return { ...puzzle, notes: puzzle.notes.map(({ value, ...rest }) => rest) };
  }
  function doorStates(room) { return (room.level?.dynamicDoors || []).map(d => ({ id: d.id, open: !!d.open })); }
  function snapshot(room) {
    const now = clock();
    const obj = objective(room);
    const notesList = room.puzzle?.type === 'passcode' ? [...room.discoveredNotes].sort((a, b) => a - b) : undefined;
    return { t: 'snap', revision: room.revision, phase: room.state, time: now, level: room.levelIndex,
      players: [...room.players.values()].map(p => {
        const entry = {
          id: p.id, name: p.name, color: p.color,
          x: +p.x.toFixed(3), y: +(p.y || 0).toFixed(3), z: +p.z.toFixed(3),
          yaw: +p.yaw.toFixed(4), st: p.st, seq: p.lastInputSeq || 0,
          alive: +p.alive, ready: p.readyRevision === room.revision, fuseCount: p.fuseCount,
          torch: p.torch ? 1 : 0, noise: playerNoiseValue(p, now),
        };
        if (notesList) entry.notes = notesList;
        return entry;
      }),
      ent: room.entity ? entityState(room.entity, now) : null,
      entities: (room.entities || []).map(entity => entityState(entity, now)),
      kitty: room.kittyState ? kittySnapshot(room.kittyState) : null,
      fuses: room.fuses.map(f => +f.taken), keys: room.keys.map(key => +key.taken),
      doors: doorStates(room), exitOpen: room.exitOpen, inserted: room.inserted, objective: obj };
  }
  function snapshotSignature(snap) {
    return JSON.stringify({
      r: snap.revision, p: snap.phase, l: snap.level,
      pl: snap.players.map(p => [p.id, p.x, p.y, p.z, p.yaw, p.st, p.seq, p.alive, p.ready, p.fuseCount, p.torch, p.noise, p.notes?.length || 0]),
      en: snap.entities.map(e => [e.id, e.x, e.y, e.z, e.st, e.alert, e.suspicion, e.targetId, e.active, e.yaw, e.following, e.pursuit, e.swing]),
      f: snap.fuses, k: snap.keys, d: snap.doors, ex: snap.exitOpen, i: snap.inserted,
      o: [snap.objective?.collected, snap.objective?.inserted, snap.objective?.exitOpen, snap.objective?.waitingForPlayers, snap.objective?.keysFound],
      kt: snap.kitty ? [snap.kitty.toyCount, snap.kitty.toys.length, snap.kitty.kitty?.id || null] : null,
    });
  }
  function entityState(entity, now = clock()) {
    const following = entity.chaseId != null;
    const alert = following ? 'chase' : entity.alert || 'calm';
    return {
      id: entity.id, prefab: entity.prefab,
      x: +entity.x.toFixed(3), y: +((entity.y || 0).toFixed(3)), z: +entity.z.toFixed(3),
      st: entity.state, active: !!entity.active, yaw: +((entity.yaw ?? 0).toFixed(4)),
      following, pursuit: entity.pursuit || 0, swing: !!entity.swing,
      alert, suspicion: +((entity.suspicion || 0).toFixed(2)), targetId: entity.chaseId ?? null,
      attackAge: entity.attack ? (now - entity.attack.beganAt) / 1000 : undefined,
    };
  }
  function emitNoise(room, source, now) {
    if (!room || room.state !== 'playing' || !source || !(source.radius > 0)) return;
    if (source.playerId != null) {
      const owner = room.players.get(source.playerId);
      if (owner) recordPlayerNoise(owner, source.level ?? Math.min(1, source.radius / 16), now);
    }
    for (const entity of room.entities || []) {
      if (!entity.active || entity.state === 'attack' || !entity.source?.control) continue;
      if (entity.chaseId != null) continue;
      const score = evaluateNoiseHearing(room.level, entity, source);
      if (score <= 0) continue;
      const nextSuspicion = Math.min(0.95, Math.max(entity.suspicion || 0, 0.35 + score * 0.65));
      const balance = monsterBalance(entity);
      const shouldReplace = entity.alert !== 'investigate' || !entity.investigatePos ||
        score >= (entity.investigateScore || 0) * 0.85 || now >= (entity.investigateUntil || 0) - 1000;
      if (!shouldReplace) {
        entity.suspicion = nextSuspicion;
        continue;
      }
      entity.alert = 'investigate';
      entity.suspicion = nextSuspicion;
      entity.investigateScore = score;
      entity.investigatePos = { x: source.x, y: source.y || 0, z: source.z };
      entity.investigateTargetId = source.playerId ?? null;
      entity.investigateUntil = now + balance.investigateSec * 1000;
      entity.investigateArrivedAt = null;
      entity.path = [];
      entity.pathAge = 0;
    }
  }
  function newRoom() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code;
    do { code = Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join(''); } while (rooms.has(code));
    const room = { code, hostId: null, state: 'lobby', players: new Map(), seed: Math.random().toString(36).slice(2, 10).toUpperCase(),
      levelIndex: 0, startIndex: 0, revision: 0, level: null, fuses: [], keys: [], inserted: 0, exitOpen: false, entity: null, entities: [], startedAt: 0, lastTick: 0 };
    rooms.set(code, room);
    return room;
  }
  function center(level, index) { return { x: level.x0 + (index % level.cols + 0.5) * level.cell, z: level.z0 + (Math.floor(index / level.cols) + 0.5) * level.cell }; }
  function chooseRoam(room, far = 0) {
    const level = room.level, pool = level.supportsLayers ? level.openNodes : level.openCells;
    if (!pool?.length) return level.spawn;
    let point = level.spawn;
    for (let i = 0; i < 60; i++) {
      const index = pool[randomInt(pool.length)];
      point = level.supportsLayers ? navigation.navigationPoint(level, index) : center(level, index);
      if (Math.hypot(point.x - level.spawn.x, point.z - level.spawn.z) >= far) break;
    }
    return point;
  }
  function keyForDoor(room, door) { return room.keys.find(key => key.keyType + 1 === door.doorType); }
  function updateDoor(room, door, open, byPlayer = null) {
    door.open = open;
    room._monsterLevel = null;
    for (const entity of room.entities) entity.pathAge = 0;
    broadcast(room, { t: 'fx', revision: room.revision, kind: 'door', id: door.id, open });
    if (byPlayer && room.state === 'playing') {
      const bound = door.bounds?.[0];
      const dx = finite(door.x) ? door.x : bound ? (bound.min[0] + bound.max[0]) * 0.5 : byPlayer.x;
      const dy = finite(door.y) ? door.y : bound ? bound.min[1] : byPlayer.y || 0;
      const dz = finite(door.z) ? door.z : bound ? (bound.min[2] + bound.max[2]) * 0.5 : byPlayer.z;
      emitNoise(room, { x: dx, y: dy, z: dz, radius: 12, weight: 0.72, level: 0.78, kind: 'door', playerId: byPlayer.id }, clock());
    }
  }
  function monsterPath(room, entity, goal) {
    const level = room.level;
    if (!goal || !finite(goal.x) || !finite(goal.z)) return [];
    if (!entity.source.control || !level.dynamicDoors?.length) return findPath(level, entity, goal).slice(1);
    let keyMask = '';
    for (const door of level.dynamicDoors) {
      const key = keyForDoor(room, door);
      keyMask += door.open ? 'O' : (!key || key.taken) ? 'U' : 'L';
    }
    if (!room._monsterLevel || room._monsterDoorMask !== keyMask) {
      const doors = level.dynamicDoors.map(door => {
        const key = keyForDoor(room, door);
        return !door.open && (!key || key.taken) ? { ...door, open: true } : door;
      });
      room._monsterLevel = { ...level, dynamicDoors: doors };
      room._monsterDoorMask = keyMask;
    }
    return findPath(room._monsterLevel, entity, goal).slice(1);
  }
  function openDoorOnRoute(room, entity, goal) {
    if (!entity.source.control) return false;
    const level = room.level;
    const blockedGoal = goal && !canOccupy(level, goal.x, goal.z, undefined, { y: goal.y });
    for (const door of level.dynamicDoors || []) {
      const key = keyForDoor(room, door);
      if (door.open || (key && !key.taken) || !finite(interactionDistance(level, entity, door, 1.6, null, door))) continue;
      if (blockedGoal) {
        const otherDoors = level.dynamicDoors.filter(other => other !== door);
        if (!canOccupy({ ...level, dynamicDoors: otherDoors }, goal.x, goal.z, undefined, { y: goal.y })) continue;
      }
      updateDoor(room, door, true);
      return true;
    }
    return false;
  }
  function planPatrol(room, entity) {
    const level = room.level;
    const now = clock();
    const isBlocked = (goal) => {
      const until = entity.blockedGoals?.get(goalKey(goal));
      if (!until) return false;
      if (now >= until) { entity.blockedGoals.delete(goalKey(goal)); return false; }
      return true;
    };
    const authored = entity.patrolOrder || [];
    for (let i = 0; i < Math.min(6, authored.length); i++) {
      const goal = authored[entity.patrolIndex++ % authored.length];
      if (!goal || isBlocked(goal) || monsterDistance(entity, goal) < 2) continue;
      const path = monsterPath(room, entity, goal);
      if (path.length) return { goal, path };
    }
    const radius = level.def.file === 'level1' ? 36 : 22;
    const candidates = [];
    for (const point of room.actorWaypoints) {
      if (isBlocked(point)) continue;
      const distance = Math.hypot(point.x - entity.x, point.z - entity.z, (point.y || 0) - (entity.y || 0));
      if (distance >= 4 && distance <= radius) candidates.push({ point, distance });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    const pool = candidates.slice(0, 8);
    if (pool.length > 1) {
      const start = randomInt(pool.length);
      for (let i = 0; i < Math.min(4, pool.length); i++) {
        const { point } = pool[(start + i) % pool.length];
        const path = monsterPath(room, entity, point);
        if (path.length && path.length * level.cell < radius * 1.6) return { goal: point, path };
      }
    } else if (pool.length === 1) {
      const path = monsterPath(room, entity, pool[0].point);
      if (path.length) return { goal: pool[0].point, path };
    }
    const startAngle = randomInt(8);
    for (const distance of [6, 3]) for (let i = 0; i < 8; i++) {
      const angle = (startAngle + i) * Math.PI / 4;
      const point = { x: entity.x + Math.cos(angle) * distance, y: entity.y || 0, z: entity.z + Math.sin(angle) * distance };
      if (isBlocked(point) || !canOccupy(level, point.x, point.z, undefined, { y: point.y }) || !hasLineOfSight(level, entity, point)) continue;
      const path = findPath(level, entity, point).slice(1);
      if (path.length && path.length * level.cell < 18) return { goal: point, path };
    }
    return { goal: null, path: [] };
  }
  function markerPoint(meta, matcher) {
    const marker = (meta.markers || []).find(m => m.active !== false && matcher.test(m.name || ''));
    return marker && finite(marker.x) && finite(marker.z) ? { x: marker.x, z: marker.z } : null;
  }
  function preparePuzzle(meta) {
    const source = meta.puzzle;
    if (source?.type === 'toys') { createKittyState(meta, 0); return { puzzle: source, passcode: null }; }
    if (source?.type !== 'passcode') return { puzzle: null, passcode: null };
    if (!source.terminal || ![source.terminal.x, source.terminal.z].every(finite)) throw new Error('密码终端的原场景数据不完整');
    // 原 x003 的整数上界不包含999。
    const passcode = String(randomInt(100, 999));
    const positions = (source.spawnPoints || []).map(p => ({ ...p }));
    const notes = (source.notes || []).map((note, id) => {
      const position = finite(note.x) && finite(note.z) ? note : positions.length ? positions.splice(randomInt(positions.length), 1)[0] : null;
      if (!position) throw new Error('密码纸条缺少原生成位置');
      return { ...note, ...position, id, index: note.index, value: note.index < 3 ? passcode[note.index] : '' };
    });
    if (![0, 1, 2].every(index => notes.some(note => note.index === index))) throw new Error('密码谜题缺少三份数字线索');
    return { puzzle: { ...source, notes }, passcode };
  }
  function prepareKeys(level, source) {
    if (!source) return [];
    const points = [...source.points];
    return source.prefabs.map(({ keyType, modelKey }, id) => {
      while (points.length) {
        const [point] = points.splice(randomInt(points.length), 1);
        // Keep the original tabletop position. Find a standing spot on its
        // reachable side while all matching doors are still locked.
        for (const radius of [0, .5, 1]) for (let i = 0; i < (radius ? 8 : 1); i++) {
          const angle = i * Math.PI / 4;
          const x = point.x + Math.cos(angle) * radius, z = point.z + Math.sin(angle) * radius;
          const y = level.supportsLayers ? navigation.groundAt(level, x, z, point.y) : 0;
          const stand = { x, y, z };
          if (y === null || !canOccupy(level, x, z, undefined, { y }) ||
              !finite(interactionDistance(level, stand, point, 1.9)) || !findPath(level, level.spawn, stand).length) continue;
          return { ...point, id, keyType, modelKey, taken: false };
        }
      }
      throw new Error(`没有可以拾取${KEY_COLORS[keyType]}钥匙的原场景位置`);
    });
  }
  function startLevel(room, index) {
    // 所有验证先完成；坏资源不能把房间留在半切图状态。
    const loaded = levelLoader(index, room.seed);
    // the cached level is shared: copy it shallowly and clone the door records that get toggled
    const level = Object.assign(Object.create(Object.getPrototypeOf(loaded.level)), loaded.level, {
      dynamicDoors: (loaded.level.dynamicDoors || []).map(door => ({ ...door })),
    });
    level.crouchEye = loaded.meta?.crouch?.eyeHeight;
    if (!canOccupy(level, level.spawn.x, level.spawn.z, undefined, { y: level.spawn.y || 0 })) throw new Error('关卡出生位置不可通行');
    const collectibleTotal = level.objective?.collectibleTotal ?? LEVELS[index].fuses;
    if (collectibleTotal && level.fuses.length !== collectibleTotal) throw new Error('关卡保险丝目标不完整');
    const puzzleState = preparePuzzle(loaded.meta || {});
    for (const door of level.dynamicDoors || []) door.open = !!(door.open ?? door.initiallyOpen);
    const keys = prepareKeys(level, loaded.meta?.keySpawns);
    room.levelIndex = index; room.level = level; room.meta = loaded.meta || {}; room.assetBase = loaded.assetBase;
    room.revision++; room.state = 'loading'; room.startedAt = 0; room.lastTick = clock(); room.exitWaiting = 0;
    room.fuses = level.fuses.map(f => ({ ...f, x: f.x ?? level.x0 + (f.c + 0.5) * level.cell, z: f.z ?? level.z0 + (f.r + 0.5) * level.cell, taken: false, owner: null, inserted: false }));
    room.keys = keys;
    room.required = level.objective?.required ?? LEVELS[index].fuses;
    room.inserted = level.objective?.initialInserted ?? 0; room.exitOpen = room.inserted >= room.required;
    Object.assign(room, puzzleState); room.discoveredNotes = new Set();
    room.kittyState = null; room.nextPuzzleObjectId = 1;
    if (room.puzzle) room.exitOpen = false;
    room.fusebox = room.fuses.length ? level.fuseBox || room.meta.fuseBoxes?.[0] || room.meta.fusebox || markerPoint(room.meta, /^FuseBox(?:Handler)?$|fuse.?box|electric.*box/i) : null;
    // 数据缺失时保持可检验的玩法闭环，明确使用出口作交付点，不伪称是原电闸位置。
    if (room.fuses.length && !room.fusebox) room.fusebox = { ...level.exit, fallback: true };
    room.exitRule = level.exitRule || room.meta.exits?.[0] || {};
    room.allPlayersRequired = room.exitRule.allPlayersRequired ?? room.meta.allPlayersRequired ?? true;
    room.endTriggers = (room.meta.loop?.oneTimeEndGame || []).flatMap(trigger => trigger.bounds || []);
    if (room.endTriggers.length) room.exitOpen = false;
    const sceneActors = actorCatalog?.scenes?.[LEVELS[index].file];
    const actors = sceneActors?.actors ?? (LEVELS[index].file === 'level9' ? [] : [{ prefab: 'legacy' }]);
    const rawActorWaypoints = sceneActors?.waypoints || [];
    const rawPatrolWaypoints = sceneActors?.patrolWaypoints || [];
    const validActorWaypoints = filterReachablePoints(level, rawActorWaypoints);
    const validPatrolWaypoints = filterReachablePoints(level, rawPatrolWaypoints);
    room.actorWaypoints = validActorWaypoints.length ? validActorWaypoints : rawActorWaypoints;
    room.patrolWaypoints = validPatrolWaypoints.length ? validPatrolWaypoints : rawPatrolWaypoints;
    if (room.patrolWaypoints.length < 4 && validActorWaypoints.length) {
      const seen = new Set(room.patrolWaypoints.map(goalKey));
      for (const wp of validActorWaypoints) {
        const k = goalKey(wp);
        if (!seen.has(k)) { seen.add(k); room.patrolWaypoints.push(wp); }
      }
    }
    room._monsterLevel = null;
    room.lastSnapAt = 0;
    room.lastSnapSig = '';
    const spawnerSlots = new Map();
    room.entities = actors.flatMap(actor => Array.from({ length: Math.max(1, Math.min(16, actor.count || 1)) }, (_, slot) => {
      const spawner = actor.spawn?.objectId;
      if (spawner != null) {
        slot = spawnerSlots.get(spawner) ?? 0;
        spawnerSlots.set(spawner, slot + 1);
      }
      return { ...chooseRoam(room, 18), prefab: actor.prefab, source: actorCatalog?.prefabs?.[actor.prefab] || {},
        spawnRule: actor.spawn, slot, state: 'idle', alert: 'calm', suspicion: 0, active: false, spawnAt: Infinity,
        path: [], pathAge: 0, chaseId: null, lastSeenAt: 0, lastKnownPos: null, trackUntil: 0,
        investigatePos: null, investigateUntil: 0, investigateArrivedAt: null, investigateScore: 0,
        investigateTargetId: null, stuckTicks: 0, blockedGoals: new Map(), spawnRetries: 0, lastSpottedAt: 0 };
    }));
    room.entities.forEach((entity, index) => { entity.id = index + 1; });
    room.entity = room.entities[0] || null;
    for (const p of room.players.values()) resetPlayer(room, p);
    broadcast(room, levelPayload(room));
    broadcast(room, lobbyPayload(room));
  }
  function resetPlayer(room, p) {
    p.x = room.level.spawn.x; p.z = room.level.spawn.z; p.y = room.level.spawn.y || 0; p.vy = 0; p.yaw = 0; p.st = 0; p.alive = false;
    p.readyRevision = null; p.fuseCount = 0; p.lastInputSeq = 0; p.lastStateAt = clock(); p.lastPhysicsAt = clock(); p.deathAt = null; p.invuln = 0;
    p.torch = 0; p.noisePeak = 0; p.noiseAt = 0; p.lastMoveNoiseAt = 0; p.lastVoiceNoiseAt = 0; p.moveBudget = 0.25;
  }
  function beginWhenReady(room) {
    if (room.state !== 'loading' || !room.players.size || [...room.players.values()].some(p => p.readyRevision !== room.revision)) return;
    const now = clock();
    room.state = 'playing'; room.startedAt = now; room.lastTick = now;
    for (const entity of room.entities) {
      const delay = options.entityDelay ?? monsterSpawnDelay(entity, 25000);
      entity.spawnAt = now + delay;
      if (now >= entity.spawnAt) activateEntity(room, entity, now);
    }
    if (room.puzzle?.type === 'toys') {
      const kittyRules = options.kittyRules === false ? null : (options.kittyRules || { startTime: 12, spawnTime: 18 });
      const meta = kittyRules ? {
        ...room.meta,
        puzzle: {
          ...room.meta.puzzle,
          spawnRules: { ...room.meta.puzzle.spawnRules, ...kittyRules },
        },
      } : room.meta;
      room.kittyState = createKittyState(meta, room.startedAt);
    }
    for (const p of room.players.values()) { p.alive = true; p.lastStateAt = now; p.lastPhysicsAt = now; p.invuln = now + 2500; p.moveBudget = 0.25; }
    broadcast(room, { t: 'run', revision: room.revision, startedAt: room.startedAt });
    broadcast(room, lobbyPayload(room));
    const snap = snapshot(room);
    room.lastSnapAt = now;
    room.lastSnapSig = snapshotSignature(snap);
    broadcast(room, snap);
  }
  function correct(room, p, reason) {
    send(p, { t: 'correction', revision: room.revision, x: p.x, y: p.y || 0, z: p.z, yaw: p.yaw, st: p.st, seq: p.lastInputSeq || 0, reason });
  }
  function applyState(room, p, m) {
    if (room.state !== 'playing' || p.readyRevision !== room.revision || !p.alive || m.revision !== room.revision) return;
    if (Number.isSafeInteger(m.seq) && m.seq > 0) p.lastInputSeq = m.seq;
    if (![m.x, m.z, m.yaw].every(finite)) return correct(room, p, 'invalid');
    if (m.torch !== undefined) p.torch = m.torch ? 1 : 0;
    let posture = Number.isInteger(m.st) && m.st >= 0 && m.st <= 3 ? m.st : 0;
    if (p.st === 3 && posture !== 3 && !canOccupy(room.level, p.x, p.z, undefined, { y: p.y || 0, crouch: false })) posture = 3;
    const now = clock();
    const dt = Math.min(0.8, Math.max(0.016, (now - p.lastStateAt) / 1000));
    const speedLimit = POSTURE_MAX_SPEED[posture] ?? 5.65;
    // Burst tolerance refills over time instead of granting +0.25m on every packet.
    p.moveBudget = Math.min(0.35, (p.moveBudget ?? 0.25) + dt * 0.5);
    const maxTravel = speedLimit * dt + p.moveBudget;
    p.lastStateAt = now;
    let dx = m.x - p.x, dz = m.z - p.z;
    const distance = Math.hypot(dx, dz);
    const clamped = distance > maxTravel;
    if (clamped) {
      dx *= maxTravel / distance;
      dz *= maxTravel / distance;
      p.moveBudget = 0;
    } else if (distance > speedLimit * dt) {
      p.moveBudget = Math.max(0, p.moveBudget - (distance - speedLimit * dt));
    }
    const before = { x: p.x, y: p.y || 0, z: p.z };
    const physicsDt = Math.min(.1, Math.max(0, (now - (p.lastPhysicsAt ?? now)) / 1000));
    p.lastPhysicsAt = now;
    const moved = moveWithCollision(room.level, p, { x: p.x + dx, z: p.z + dz }, undefined, { crouch: posture === 3, dt: physicsDt, verticalVelocity: p.vy || 0 });
    const actualMoved = Math.hypot(moved.x - p.x, moved.z - p.z);
    p.x = moved.x; p.z = moved.z;
    if (room.level.supportsLayers) { p.y = moved.y; p.vy = moved.vy; }
    p.yaw = ((m.yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    p.st = posture;
    const actualSpeed = Math.min(speedLimit, actualMoved / dt);
    const teleportAttempt = distance > speedLimit * dt + 2;
    const noiseInfo = movementNoise(posture, actualSpeed);
    if (!teleportAttempt && noiseInfo.radius > 0 && now - (p.lastMoveNoiseAt || 0) >= MOVE_NOISE_COOLDOWN_MS) {
      p.lastMoveNoiseAt = now;
      emitNoise(room, { x: p.x, y: p.y || 0, z: p.z, radius: noiseInfo.radius, weight: noiseInfo.weight, level: noiseInfo.level, kind: 'step', playerId: p.id }, now);
    }
    if (clamped || posture !== m.st || Math.hypot(p.x - m.x, p.z - m.z) > 0.12) correct(room, p, 'collision');
    checkEndTriggers(room, p, before);
  }
  function interact(room, p, m) {
    if (room.state !== 'playing' || !p.alive || p.readyRevision !== room.revision || m.revision !== room.revision) return;
    const now = clock();
    if (!allowToken(p, 'interact', now, 12, 6)) return;
    const aim = interactionAim(m.aim);
    if (m.aim != null && !aim) return;
    const distance = (target, range, door = null) => interactionDistance(room.level, p, target, range, aim, door);
    const hint = msg => send(p, { t: 'fx', revision: room.revision, kind: 'interactionHint', msg });
    if (m.action === 'code') {
      const terminal = room.puzzle?.terminal;
      if (!terminal || !finite(interactionDistance(room.level, p, terminal, 2.4))) return;
      if (typeof m.value !== 'string' || m.value.length > 16) return;
      if (!allowToken(p, 'code', now, 5, 1.25)) {
        return hint('Keypad locked briefly — try again');
      }
      const ok = m.value === room.passcode;
      send(p, { t: 'codeResult', revision: room.revision, ok });
      if (ok) completeLevel(room);
      else emitNoise(room, { x: terminal.x, y: terminal.y || 0, z: terminal.z, radius: 18, weight: 0.9, level: 0.95, kind: 'alarm', playerId: p.id }, now);
      return;
    }

    const candidates = [];
    const add = (kind, object, range, door = null) => {
      if (!object) return;
      const d = distance(object, range, door);
      if (finite(d)) candidates.push({ kind, object, d });
    };
    for (const toy of room.kittyState?.toys.values() || []) add('toy', toy, 2);
    add('kitty', room.kittyState?.kitty, 2);
    add('terminal', room.puzzle?.terminal, 2.4);
    for (const note of room.puzzle?.notes || []) add('note', note, 2.4);
    for (const door of room.level.dynamicDoors || []) add('door', door, 2.2, door);
    for (const key of room.keys) if (!key.taken) add('key', key, 1.9);
    for (const fuse of room.fuses) if (!fuse.taken) add('fuse', fuse, 1.9);
    add('fusebox', room.fusebox, 2.4);
    const hit = candidates.sort((a, b) => a.d - b.d)[0];
    if (!hit) {
      if (!room.exitOpen && room.fusebox && finite(distance(room.exitRule.source || room.level.exit, 2.4))) {
        return hint(`Exit has no power · Insert ${room.required - room.inserted} more fuse(s) at the fuse box`);
      }
      return hint(aim ? 'Aim at a nearby door or item' : 'No reachable door or item nearby');
    }

    const { kind, object } = hit;
    if (kind === 'toy') {
      const result = collectKittyToy(room.kittyState, object.id);
      if (result.ok) {
        broadcast(room, { t: 'fx', revision: room.revision, kind: 'toy', toyCount: result.toyCount, by: p.id });
        emitNoise(room, { x: p.x, y: p.y || 0, z: p.z, radius: 7, weight: 0.45, level: 0.45, kind: 'pickup', playerId: p.id }, now);
      }
    } else if (kind === 'kitty') {
      const result = interactWithKitty(room.kittyState, object.id, now);
      if (result.complete) completeLevel(room);
      else if (result.ok) send(p, { t: 'fx', revision: room.revision, kind: 'needsToys', msg: result.message, toyCount: result.toyCount });
    } else if (kind === 'terminal') {
      send(p, { t: 'puzzle', kind: 'keypad', revision: room.revision });
    } else if (kind === 'note') {
      if (object.index < 3) room.discoveredNotes.add(object.index);
      send(p, { t: 'note', revision: room.revision, index: object.index, value: object.value });
    } else if (kind === 'door') {
      const door = object;
      const key = keyForDoor(room, door);
      if (!door.open && key && !key.taken) return hint(`Locked · Find the ${KEY_COLORS[key.keyType]} key`);
      if (door.open && door.canClose === false) return hint('This door stays open');
      const nextOpen = !door.open;
      if (!nextOpen) {
        const closedLevel = { ...room.level, dynamicDoors: room.level.dynamicDoors.map(d => d === door ? { ...d, open: false } : d) };
        if ([...room.players.values()].some(actor => actor.alive && !canOccupy(closedLevel, actor.x, actor.z, undefined, { y: actor.y || 0, crouch: actor.st === 3 }))) return hint('Doorway is blocked');
      }
      updateDoor(room, door, nextOpen, p);
    } else if (kind === 'key') {
      object.taken = true;
      room._monsterLevel = null;
      broadcast(room, { t: 'fx', revision: room.revision, kind: 'key', index: object.id, color: KEY_COLORS[object.keyType], by: p.id });
      emitNoise(room, { x: p.x, y: p.y || 0, z: p.z, radius: 7, weight: 0.45, level: 0.45, kind: 'pickup', playerId: p.id }, now);
    } else if (kind === 'fusebox') {
      if (room.exitOpen) return hint('Power restored · The exit is open');
      if (!p.fuseCount) return hint(`Power off · ${room.required - room.inserted} fuse(s) still needed`);
      for (const f of room.fuses) if (f.owner === p.id && f.taken && !f.inserted) { f.inserted = true; f.owner = null; room.inserted++; }
      p.fuseCount = 0;
      broadcast(room, { t: 'fx', revision: room.revision, kind: 'fuseInserted', inserted: room.inserted, total: room.required, by: p.id });
      emitNoise(room, { x: p.x, y: p.y || 0, z: p.z, radius: 10, weight: 0.65, level: 0.68, kind: 'fusebox', playerId: p.id }, now);
      if (room.inserted >= room.required) { room.exitOpen = true; broadcast(room, { t: 'fx', revision: room.revision, kind: 'exitOpen' }); }
    } else if (kind === 'fuse') {
      object.taken = true; object.owner = p.id; p.fuseCount++;
      broadcast(room, { t: 'fx', revision: room.revision, kind: 'fuse', index: room.fuses.indexOf(object), by: p.id, taken: room.fuses.filter(f => f.taken).length, total: room.fuses.length });
      emitNoise(room, { x: p.x, y: p.y || 0, z: p.z, radius: 7, weight: 0.45, level: 0.45, kind: 'pickup', playerId: p.id }, now);
    }
  }
  function killPlayer(room, p) {
    if (!p.alive) return;
    p.alive = false; p.deathAt = clock(); p.st = 0;
    // 死亡掉落仍可取得；不让随身保险丝永久消失造成软锁。
    p.fuseCount = 0;
    for (const f of room.fuses) if (f.owner === p.id && !f.inserted) { f.taken = false; f.owner = null; }
    broadcast(room, { t: 'fx', revision: room.revision, kind: 'death', id: p.id, reason: 'entity' });
  }
  function respawn(room, p) {
    p.x = room.level.spawn.x; p.z = room.level.spawn.z; p.y = room.level.spawn.y || 0; p.vy = 0; p.alive = true; p.deathAt = null;
    p.st = 0; p.invuln = clock() + 2500; p.lastStateAt = clock(); p.lastPhysicsAt = clock();
    broadcast(room, { t: 'fx', revision: room.revision, kind: 'respawn', id: p.id, spawn: room.level.spawn });
  }
  function completeLevel(room) {
    if (room.state !== 'playing') return;
    if (room.levelIndex + 1 >= LEVELS.length) {
      room.state = 'won'; broadcast(room, { t: 'win', revision: room.revision }); broadcast(room, lobbyPayload(room));
      return;
    }
    try { startLevel(room, room.levelIndex + 1); }
    catch (error) { room.state = 'lobby'; broadcast(room, { t: 'error', msg: error.message }); broadcast(room, lobbyPayload(room)); }
  }
  function checkEndTriggers(room, p, previous = p) {
    if (!p.alive || room.state !== 'playing') return;
    for (const bounds of room.endTriggers || []) {
      let enter = 0, leave = 1;
      for (const [axis, index] of [['x', 0], ['y', 1], ['z', 2]]) {
        const from = previous[axis] || 0, to = p[axis] || 0, delta = to - from;
        const low = bounds.min[index] - (axis === 'y' ? 1.6 : .26), high = bounds.max[index] + (axis === 'y' ? 0 : .26);
        if (Math.abs(delta) < 1e-9) { if (from < low || from > high) { enter = 2; break; } }
        else { const a = (low - from) / delta, b = (high - from) / delta; enter = Math.max(enter, Math.min(a, b)); leave = Math.min(leave, Math.max(a, b)); }
      }
      if (enter <= leave && enter <= 1 && leave >= 0) { completeLevel(room); return; }
    }
  }
  function tickKittyRoom(room, now, alive) {
    if (!room.kittyState) return;
    const context = { authority: true, ready: true, hostileExists: room.entities.some(e => e.active) };
    for (const event of tickKitty(room.kittyState, now, context)) {
      if (!['spawn-toy', 'spawn-kitty'].includes(event.type)) continue;
      const kind = event.type === 'spawn-toy' ? 'toy' : 'kitty';
      const source = kind === 'toy' ? room.puzzle : room.puzzle.feedTarget.spawner;
      const points = source.waypoints || [];
      for (let i = 0; i < points.length; i++) {
        const point = points[(i + room.nextPuzzleObjectId) % points.length];
        const ground = room.level.supportsLayers ? navigation.groundAt(room.level, point.x, point.z, point.y) : 0;
        if (!finite(ground) || !canOccupy(room.level, point.x, point.z, undefined, { y: ground })) continue;
        if (alive.some(p => Math.hypot(p.x - point.x, p.z - point.z) < (source.spawnDistanceFromPlayer || room.puzzle.spawnRules?.spawnDistanceFromPlayer || 1))) continue;
        const item = { id: `${kind}-${room.nextPuzzleObjectId}`, x: point.x, y: kind === 'toy' ? point.y : ground, z: point.z,
          modelKey: kind === 'toy' ? event.models[randomInt(event.models.length)] : event.modelKey };
        if (commitKittySpawn(room.kittyState, kind, item, now, context)) { room.nextPuzzleObjectId++; break; }
      }
    }
  }
  function activateEntity(room, e, now) {
    const source = e.spawnRule;
    if (source?.isKitty && room.kittyState?.kitty) { e.spawnAt = now + 15000; return false; }
    const alive = [...room.players.values()].filter(p => p.alive && p.readyRevision === room.revision);
    const candidates = source?.position ? [source.position] : source?.waypoints?.length ? source.waypoints : room.actorWaypoints;
    if (candidates?.length) {
      let point;
      const relaxLos = source?.kind === 'h001' && (e.spawnRetries || 0) >= 8;
      const relaxDist = source?.kind === 'h001' && (e.spawnRetries || 0) >= 14;
      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[(i + e.slot) % candidates.length];
        const ground = room.level.supportsLayers ? navigation.groundAt(room.level, candidate.x, candidate.z, candidate.y) : 0;
        if (!finite(ground) || !canOccupy(room.level, candidate.x, candidate.z, undefined, { y: ground })) continue;
        const minDist = relaxDist ? Math.min(8, source.minDistance || 0) : (source?.minDistance || 0);
        if (source?.kind === 'h001' && alive.some(p => Math.hypot(p.x - candidate.x, p.z - candidate.z, (p.y || 0) - ground) < minDist)) continue;
        if (source?.kind === 'h001' && !relaxDist && alive.length && !alive.some(p => Math.hypot(p.x - candidate.x, p.z - candidate.z, (p.y || 0) - ground) <= source.waypointSearchRadius)) continue;
        const position = { x: candidate.x, y: ground, z: candidate.z };
        if (source?.kind === 'h001' && !relaxLos &&
            alive.some(p => monsterDistance(position, p) <= 45 && hasLineOfSight(room.level, position, p))) continue;
        point = position; break;
      }
      if (!point) { e.spawnRetries = (e.spawnRetries || 0) + 1; e.spawnAt = now + 400; return false; }
      Object.assign(e, point);
    }
    e.active = true; e.state = 'roam'; e.alert = 'calm'; e.suspicion = 0; e.bornAt = now; e.path = []; e.pathAge = 0; e.vy = 0;
    e.spawnRetries = 0; e.stuckTicks = 0; e.blockedGoals = new Map();
    e.lastKnownPos = null; e.trackUntil = 0; e.investigatePos = null; e.investigateUntil = 0; e.investigateArrivedAt = null;
    const firstPlayer = source?.kind === 'h001' && alive.length ? alive[randomInt(alive.length)] : null;
    if (firstPlayer) {
      e.goal = { x: firstPlayer.x, y: firstPlayer.y, z: firstPlayer.z };
      e.yaw = Math.atan2(firstPlayer.x - e.x, firstPlayer.z - e.z);
    } else {
      e.goal = null;
      e.yaw = 0;
    }
    e.patrolOrder = [...room.patrolWaypoints];
    for (let i = e.patrolOrder.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [e.patrolOrder[i], e.patrolOrder[j]] = [e.patrolOrder[j], e.patrolOrder[i]];
    }
    e.patrolIndex = 0;
    e.speed = 0;
    e.attack = null;
    e.patrolFailed = false;
    return true;
  }
  function retireEntity(e, now) {
    e.active = false; e.state = 'gone'; e.alert = 'calm'; e.suspicion = 0; e.path = []; e.chaseId = null;
    e.attack = null; e.lastKnownPos = null; e.trackUntil = 0; e.investigatePos = null; e.investigateUntil = 0;
    e.investigateArrivedAt = null; e.stuckTicks = 0;
    e.spawnAt = e.spawnRule?.kind === 'h001' ? now + e.spawnRule.spawnTime * 1000 : Infinity;
  }
  function canTarget(room, player, now) {
    if (!player?.alive || now < player.invuln) return false;
    return player.st !== 3 || !navigation.isUnderTable(room.level, player, room.level.tables || room.meta.tables);
  }
  function chooseMonsterTarget(room, entity, eligible, now) {
    const rule = entity.source.control;
    const balance = monsterBalance(entity);
    const previous = eligible.find(player => player.alive && player.id === entity.chaseId);
    if (rule && previous && now < entity.switchAt) {
      if (monsterSight(room.level, entity, previous, monsterDistance(entity, previous))) {
        entity.lastKnownPos = { x: previous.x, y: previous.y || 0, z: previous.z };
        entity.lastSeenAt = now;
        entity.trackUntil = now + balance.lastKnownTrackSec * 1000;
        entity.seenThisTick = true;
      } else {
        entity.seenThisTick = false;
      }
      return previous;
    }
    entity.seenThisTick = false;
    let target = null, best = Infinity;
    for (const player of eligible) {
      if (!player.alive) continue;
      const distance = monsterDistance(entity, player);
      if (distance >= best) continue;
      const seen = rule ? monsterSight(room.level, entity, player, distance) :
        distance < (player.st === 2 ? 26 : player.st === 1 ? 13 : 0) ||
        distance < 18 && hasLineOfSight(room.level, entity, player);
      if (!seen) continue;
      // Discourage dog-piling onto the same player when another monster is already chasing them closely.
      if (rule && player !== previous && eligible.length > 1 && room.entities.some(other => other !== entity &&
          other.active && other.chaseId === player.id && monsterDistance(other, player) < 14)) continue;
      target = player; best = distance;
    }
    if (target) {
      entity.seenThisTick = true;
      entity.lastKnownPos = { x: target.x, y: target.y || 0, z: target.z };
      entity.lastSeenAt = now;
      entity.switchAt = now + (rule ? balance.lockSeconds : 0) * 1000;
      entity.trackUntil = now + (rule ? balance.lastKnownTrackSec : 4) * 1000;
      return target;
    }
    // No LOS: keep short chase momentum toward lastKnownPos only (no 17s wall-hack).
    if (previous && now < entity.trackUntil) return previous;
    if (rule && previous && entity.lastKnownPos) {
      entity.alert = 'investigate';
      entity.suspicion = 0.7;
      entity.investigateScore = 0.85;
      entity.investigatePos = { ...entity.lastKnownPos };
      entity.investigateTargetId = previous.id;
      entity.investigateUntil = now + balance.investigateSec * 1000;
      entity.investigateArrivedAt = null;
    }
    return null;
  }
  function inAttackReach(room, entity, player) {
    return Math.abs((entity.y || 0) - (player.y || 0)) < .8 &&
      Math.hypot(entity.x - player.x, entity.z - player.z) <= 1 &&
      hasLineOfSight(room.level, entity, player);
  }
  function tickMonsterAttack(room, entity, eligible, now) {
    const attack = entity.attack;
    if (!attack) return false;
    const victim = eligible.find(player => player.id === attack.target && player.alive);
    if (!victim) entity.chaseId = null;
    if (!attack.resolved && now >= attack.hitAt) {
      attack.resolved = true;
      const inFront = victim && (victim.x - entity.x) * Math.sin(entity.yaw) +
        (victim.z - entity.z) * Math.cos(entity.yaw) >= -.05;
      if (victim?.alive && inFront && inAttackReach(room, entity, victim)) {
        killPlayer(room, victim);
        entity.chaseId = null;
        entity.alert = 'calm';
        entity.suspicion = 0;
        entity.lastKnownPos = null;
        if (entity.spawnRule?.isKitty) retireEntity(entity, now);
      }
    }
    if (!entity.active || now < attack.endsAt) return true;
    entity.attack = null;
    entity.pathAge = 0;
    return false;
  }
  function tickRoom(room) {
    if (!room.level || !['loading', 'playing'].includes(room.state)) return;
    const now = clock(), elapsed = Math.min(0.2, Math.max(0, (now - room.lastTick) / 1000)); room.lastTick = now;
    if (room.state === 'loading') {
      if (now - (room.lastSnapAt || 0) >= LOADING_SNAP_MS) {
        room.lastSnapAt = now;
        broadcast(room, snapshot(room));
      }
      return;
    }
    for (const p of room.players.values()) if (p.readyRevision === room.revision && !p.alive && p.deathAt !== null && now - p.deathAt >= 5000) respawn(room, p);
    const alive = [...room.players.values()].filter(p => p.alive && p.readyRevision === room.revision);
    // Gravity belongs to the room clock, including when a background tab stops
    // sending input. Share the timestamp with applyState to avoid integrating
    // the same interval twice when a packet and a tick arrive together.
    if (room.level.supportsLayers) for (const p of alive) {
      const before = { x: p.x, y: p.y, z: p.z };
      const dt = Math.min(.1, Math.max(0, (now - (p.lastPhysicsAt ?? now)) / 1000));
      p.lastPhysicsAt = now;
      const moved = moveWithCollision(room.level, p, p, undefined, { crouch: p.st === 3, dt, verticalVelocity: p.vy || 0 });
      p.y = moved.y; p.vy = moved.vy;
      checkEndTriggers(room, p, before);
      if (room.state !== 'playing') return;
    }
    tickKittyRoom(room, now, alive);
    for (const p of alive) { checkEndTriggers(room, p); if (room.state !== 'playing') return; }
    if (room.exitOpen && alive.length) {
      const bounds = room.exitRule.bounds || [];
      const arrived = alive.filter(p => bounds.length
        ? bounds.some(b => b.trigger && p.x >= b.min[0] && p.x <= b.max[0] && p.z >= b.min[2] && p.z <= b.max[2] && (!room.level.supportsLayers || (p.y + 1.6 >= b.min[1] && p.y <= b.max[1])))
        : Math.hypot(p.x - room.level.exit.x, p.z - room.level.exit.z) < 2 && hasLineOfSight(room.level, p, room.level.exit));
      room.exitWaiting = arrived.length;
      // count the players who can actually be at the exit this revision; a player who never
      // became ready (slow load, background tab) used to make this unreachable and soft-lock the room
      const required = room.allPlayersRequired ? Math.max(1, alive.length) : 1;
      if (arrived.length >= required) {
        completeLevel(room);
        return;
      }
    }
    const eligible = alive.filter(player => canTarget(room, player, now));
    // Also emit ambient running noise if a player holds st=2 without new packets (e.g. steady state).
    for (const p of eligible) {
      if (p.st === 2 && now - (p.lastMoveNoiseAt || 0) >= MOVE_NOISE_COOLDOWN_MS && now - (p.lastStateAt || 0) < 250) {
        p.lastMoveNoiseAt = now;
        emitNoise(room, { x: p.x, y: p.y || 0, z: p.z, radius: 13, weight: 0.78, level: 0.85, kind: 'step', playerId: p.id }, now);
      }
    }
    for (const e of room.entities || []) {
      if (!alive.length) continue;
      if (!e.active) {
        if (e.spawnRule?.onTrigger && !e.triggered) {
          const trigger = room.meta.interactions?.find(v => v.go === e.spawnRule.objectId);
          if (trigger?.bounds?.some(b => b.trigger && alive.some(p => p.x >= b.min[0] && p.x <= b.max[0] && p.z >= b.min[2] && p.z <= b.max[2] && p.y + 1.6 >= b.min[1] && p.y <= b.max[1]))) { e.triggered = true; e.spawnAt = now; }
        }
        if (now < e.spawnAt || !activateEntity(room, e, now)) continue;
      }
      if (tickMonsterAttack(room, e, eligible, now)) continue;
      const target = chooseMonsterTarget(room, e, eligible, now);
      const previousTarget = e.chaseId;
      e.chaseId = target?.id ?? null;
      e.state = target ? 'chase' : 'roam';
      if (target) {
        e.alert = 'chase';
        e.suspicion = 1;
        e.investigatePos = null;
        e.investigateArrivedAt = null;
        if (previousTarget !== e.chaseId) {
          e.path = [];
          e.pathAge = 0;
          e.goal = null;
          e.pursuit = (e.pursuit || 0) + 1;
          if (e.seenThisTick && now - (e.lastSpottedAt || 0) >= SPOTTED_COOLDOWN_MS) {
            e.lastSpottedAt = now;
            send(target, { t: 'fx', revision: room.revision, kind: 'spotted', by: e.id, targetId: target.id });
          }
        }
      } else {
        if (previousTarget !== null) {
          e.path = [];
          e.pathAge = 0;
          e.goal = null;
        }
        // Clear investigation if the investigated player is now hidden under a table.
        if (e.alert === 'investigate' && e.investigateTargetId != null) {
          const hiddenPlayer = room.players.get(e.investigateTargetId);
          if (hiddenPlayer && hiddenPlayer.alive && !canTarget(room, hiddenPlayer, now)) {
            e.alert = 'calm';
            e.suspicion = 0;
            e.investigatePos = null;
            e.investigateTargetId = null;
            e.investigateArrivedAt = null;
            e.path = [];
            e.pathAge = 0;
          }
        }
        if (e.alert === 'investigate' && (!e.investigatePos || now >= (e.investigateUntil || 0))) {
          e.alert = 'calm';
          e.suspicion = 0;
          e.investigatePos = null;
          e.investigateTargetId = null;
          e.investigateArrivedAt = null;
          e.path = [];
          e.pathAge = 0;
        } else if (e.alert !== 'investigate') {
          e.alert = 'calm';
          e.suspicion = Math.max(0, (e.suspicion || 0) - elapsed * 0.25);
        }
      }
      if (target && e.source.control && e.seenThisTick && inAttackReach(room, e, target)) {
        // The RPC stops the NavMeshAgent and turns to its target.
        // Damage is checked during the swing, against the current capsule.
        e.yaw = Math.atan2(target.x - e.x, target.z - e.z);
        e.state = 'attack';
        e.alert = 'chase';
        e.speed = 0;
        e.swing = (e.swing || 0) + 1;
        const { durationMs, hitAtMs } = monsterAttackTiming(e);
        e.attack = { target: target.id, beganAt: now, hitAt: now + hitAtMs,
          endsAt: now + durationMs, resolved: false };
        continue;
      }
      const destroy = e.source.destroy;
      if (destroy && !target && e.alert !== 'investigate' && now >= e.bornAt + destroy.enableAfterSeconds * 1000 &&
          !alive.some(p => Math.hypot(p.x - e.x, p.z - e.z, (p.y || 0) - (e.y || 0)) <= destroy.searchDistance)) {
        retireEntity(e, now); continue;
      }
      const investigating = !target && e.alert === 'investigate' && e.investigatePos;
      if (investigating) {
        const distToNoise = Math.hypot(e.investigatePos.x - e.x, e.investigatePos.z - e.z, (e.investigatePos.y || 0) - (e.y || 0));
        if (distToNoise < 1.25 || e.investigateArrivedAt != null) {
          if (e.investigateArrivedAt == null) {
            e.investigateArrivedAt = now;
            e.path = [];
            e.speed = 0;
          }
          // Look left and right while searching the last heard/seen spot.
          const sweep = Math.sin((now - e.investigateArrivedAt) / 450) * 1.1;
          e.yaw = (e.yaw ?? 0) + Math.atan2(Math.sin(sweep * elapsed), Math.cos(sweep * elapsed));
          if (now - e.investigateArrivedAt >= 2600) {
            e.alert = 'calm';
            e.suspicion = 0;
            e.investigatePos = null;
            e.investigateTargetId = null;
            e.investigateArrivedAt = null;
            e.pathAge = 0;
          }
          continue;
        }
      }
      // Chase uses lastKnownPos when LOS is broken (no wall-hack tracking).
      let chaseGoal = null;
      if (target) {
        chaseGoal = e.seenThisTick || !e.lastKnownPos ? target : e.lastKnownPos;
      }
      const desiredGoal = chaseGoal || (investigating ? e.investigatePos : e.goal);
      e.pathAge -= elapsed;
      const targetMoved = chaseGoal && (!e.pathTarget || monsterDistance(e.pathTarget, chaseGoal) > .65);
      if (e.pathAge <= 0 && (targetMoved || !e.path.length)) {
        e.pathAge = chaseGoal ? .25 : investigating ? .4 : .7;
        if (investigating) {
          e.path = monsterPath(room, e, e.investigatePos);
          e.pathTarget = null;
          if (!e.path.length) {
            e.alert = 'calm';
            e.suspicion = 0;
            e.investigatePos = null;
            e.investigateTargetId = null;
            Object.assign(e, planPatrol(room, e));
          }
        } else if (!chaseGoal && (!e.goal || e.patrolFailed ||
            Math.hypot(e.x - e.goal.x, e.z - e.goal.z, (e.y || 0) - (e.goal.y || 0)) < 1)) {
          Object.assign(e, planPatrol(room, e));
        } else {
          e.path = monsterPath(room, e, desiredGoal);
          e.pathTarget = chaseGoal ? { x: chaseGoal.x, y: chaseGoal.y || 0, z: chaseGoal.z } : null;
        }
        e.patrolFailed = !chaseGoal && !investigating && !e.path.length;
      }
      const startX = e.x, startZ = e.z;
      const moveMode = chaseGoal ? 'chase' : investigating ? 'investigate' : 'roam';
      let travel = monsterTravel(e, moveMode, elapsed);
      let blockedThisTick = false;
      while (travel > 0 && e.path.length) {
        const step = e.path[0], goal = { ...center(room.level, step.r * room.level.cols + step.c), y: step.y ?? e.y ?? 0 };
        const d = Math.hypot(goal.x - e.x, goal.z - e.z, goal.y - (e.y || 0));
        if (d < 0.001) { e.path.shift(); continue; }
        const amount = Math.min(d, travel), moved = moveWithCollision(room.level, e, { x: e.x + (goal.x - e.x) * amount / d, z: e.z + (goal.z - e.z) * amount / d }, undefined, { dt: elapsed * amount / Math.max(travel, .001), verticalVelocity: e.vy || 0 });
        const actual = Math.hypot(e.x - moved.x, e.z - moved.z, room.level.supportsLayers ? (e.y || 0) - moved.y : 0);
        e.x = moved.x; e.z = moved.z;
        if (room.level.supportsLayers) { e.y = moved.y; e.vy = moved.vy; }
        travel -= amount;
        if (actual < amount * 0.5) {
          blockedThisTick = true;
          if (openDoorOnRoute(room, e, goal)) break;
          e.stuckTicks = (e.stuckTicks || 0) + 1;
          if (e.stuckTicks === 1 && d > 0.01) {
            // Try a brief lateral nudge to slip past a doorway lip or corner.
            const px = -(goal.z - e.z) / d, pz = (goal.x - e.x) / d;
            const side = e.id % 2 ? 1 : -1;
            for (const s of [side, -side]) {
              const nx = e.x + px * s * 0.25, nz = e.z + pz * s * 0.25;
              if (canOccupy(room.level, nx, nz, undefined, { y: e.y || 0 })) { e.x = nx; e.z = nz; break; }
            }
          } else {
            e.speed = 0;
            e.path = [];
            e.pathAge = 0.05;
            if (e.stuckTicks >= 3) {
              e.stuckTicks = 0;
              if (investigating) {
                e.alert = 'calm'; e.suspicion = 0; e.investigatePos = null; e.investigateTargetId = null;
              } else if (!chaseGoal && e.goal) {
                if (!e.blockedGoals) e.blockedGoals = new Map();
                e.blockedGoals.set(goalKey(e.goal), now + 6000);
                e.patrolFailed = true;
              }
            }
          }
          break;
        }
        if (d <= amount + 0.001) e.path.shift();
      }
      if (!blockedThisTick) e.stuckTicks = 0;
      turnMonster(e, e.x - startX, e.z - startZ, elapsed);
      if (!e.source.control) for (const p of eligible) {
        if (p.alive && monsterDistance(e, p) < 1.05 && hasLineOfSight(room.level, p, e)) killPlayer(room, p);
      }
    }
    const snap = snapshot(room);
    const sig = snapshotSignature(snap);
    if (sig !== room.lastSnapSig || now - (room.lastSnapAt || 0) >= SNAP_HEARTBEAT_MS) {
      room.lastSnapSig = sig;
      room.lastSnapAt = now;
      broadcast(room, snap);
    }
  }
  function leaveRoom(p) {
    const room = p.room;
    if (!room) return;
    // 带走的道具归还，确保断线不会让队友无法通关。
    for (const f of room.fuses) if (f.owner === p.id && !f.inserted) { f.taken = false; f.owner = null; }
    room.players.delete(p.id); p.room = null;
    if (!room.players.size) { rooms.delete(room.code); return; }
    if (room.hostId === p.id) room.hostId = room.players.keys().next().value;
    beginWhenReady(room); broadcast(room, lobbyPayload(room));
  }

  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('method not allowed'); }
    if (req.url?.split('?')[0] === '/health') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ app: 'backroom', ok: true, version: '2.3.0', rooms: rooms.size, levels: LEVELS.map(d => ({ name: d.name, file: d.file, rebuilt: fs.existsSync(path.join(web, 'rebuilt', d.file, 'scene.json')) })) }));
    }
    let decoded;
    try { decoded = decodeURIComponent((req.url || '/').split('?')[0]); } catch { res.writeHead(400); return res.end('bad URL'); }
    if (decoded.includes('\0')) { res.writeHead(400); return res.end('bad URL'); }
    const shared = decoded.startsWith('/shared/');
    const base = shared ? path.join(ROOT, 'shared') : web;
    const relative = shared ? decoded.slice('/shared/'.length) : decoded.replace(/^\/+/, '') || 'index.html';
    const full = path.resolve(base, relative);
    if (full !== base && !full.startsWith(base + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
    fs.stat(full, (error, stat) => {
      if (error || !stat.isFile()) { res.writeHead(404); return res.end('not found'); }
      const gzip = stat.size > 1024 && /\.(?:bin|json|js|mjs|html|css)$/.test(full) && /\bgzip\b/.test(req.headers?.['accept-encoding'] || '');
      const etag = `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}${gzip ? '-gz' : ''}"`;
      if (req.headers?.['if-none-match'] === etag) {
        res.writeHead(304, { etag, vary: 'Accept-Encoding', 'cache-control': 'private, no-cache' });
        return res.end();
      }
      const headers = { 'content-type': MIME[path.extname(full)] || 'application/octet-stream',
        etag, vary: 'Accept-Encoding', 'cache-control': 'private, no-cache', 'cross-origin-opener-policy': 'same-origin', 'x-content-type-options': 'nosniff' };
      if (gzip) headers['content-encoding'] = 'gzip'; else headers['content-length'] = stat.size;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(full); stream.on('error', () => res.destroy());
      if (gzip) { const encoder = createGzip({ level: 4 }); encoder.on('error', () => res.destroy()); stream.pipe(encoder).pipe(res); }
      else stream.pipe(res);
    });
  });
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
  wss.on('connection', ws => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    const id = nextId++;
    const player = { id, ws, name: `Guest${id}`, color: COLORS[(id - 1) % COLORS.length], room: null, x: 0, z: 0, yaw: 0, st: 0, alive: false, readyRevision: null, fuseCount: 0, lastStateAt: clock(), deathAt: null };
    send(player, { t: 'hello', id, protocol: 2 });
    ws.on('error', () => {});
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.t !== 'string') return;
      try {
        if (m.t === 'create') {
          if (rooms.size >= MAX_ROOMS && !player.room) return send(player, { t: 'error', msg: '服务器房间已满，请稍后再试' });
          leaveRoom(player); const room = newRoom();
          room.startIndex = finite(m.levelIndex) ? Math.max(0, Math.min(LEVELS.length - 1, Math.floor(m.levelIndex))) : 0; room.levelIndex = room.startIndex;
          player.room = room; player.name = clean(m.name) || player.name; room.players.set(id, player); room.hostId = id;
          send(player, { t: 'joined', you: id, code: room.code, host: true }); broadcast(room, lobbyPayload(room)); return;
        }
        if (m.t === 'join') {
          const room = rooms.get(clean(m.code).toUpperCase());
          if (!room) return send(player, { t: 'error', msg: '找不到该房间' });
          if (room.players.size >= 4 && player.room !== room) return send(player, { t: 'error', msg: '房间已满（最多4人）' });
          if (player.room === room) return send(player, { t: 'joined', you: id, code: room.code, host: room.hostId === id });
          leaveRoom(player); player.room = room; player.name = clean(m.name) || player.name; room.players.set(id, player);
          if (room.level) resetPlayer(room, player);
          send(player, { t: 'joined', you: id, code: room.code, host: room.hostId === id }); broadcast(room, lobbyPayload(room));
          if (room.level) send(player, levelPayload(room));
          return;
        }
        const room = player.room;
        if (!room) return;
        switch (m.t) {
          case 'start':
            if (room.hostId !== id) return send(player, { t: 'error', msg: '只有房主可以开始' });
            if (['playing', 'loading'].includes(room.state)) return send(player, { t: 'error', msg: '游戏已经开始' });
            if (typeof m.seed === 'string' && m.seed.length <= 40) room.seed = m.seed;
            startLevel(room, room.startIndex); break;
          case 'ready':
            if (!room.level || m.revision !== room.revision || player.readyRevision === room.revision) return;
            player.readyRevision = room.revision;
            if (room.state === 'loading') beginWhenReady(room);
            else if (room.state === 'playing') { player.alive = true; player.lastStateAt = clock(); player.lastPhysicsAt = clock(); player.invuln = clock() + 5000; send(player, { t: 'run', revision: room.revision, startedAt: room.startedAt }); }
            else if (room.state === 'won') send(player, { t: 'win', revision: room.revision });
            broadcast(room, lobbyPayload(room)); break;
          case 'state': applyState(room, player, m); break;
          case 'interact': interact(room, player, m); break;
          case 'chat': {
            if (!allowToken(player, 'chat', clock(), 5, 2)) break;
            const text = clean(m.text, 220); if (text) broadcast(room, { t: 'chat', id, name: player.name, text }); break;
          }
          case 'rtc': {
            if (!allowToken(player, 'rtc', clock(), 40, 40)) break;
            const peer = room.players.get(m.to); if (peer && peer !== player) send(peer, { t: 'rtc', from: id, data: m.data }); break;
          }
          case 'voice': {
            // Fixed 20ms / 16kHz mono chunks; reject oversized or malformed
            // data before relaying. Audio is neither stored nor logged.
            if (typeof m.pcm !== 'string' || m.pcm.length !== 856 || !/^[A-Za-z0-9+/]+==$/.test(m.pcm)) break;
            const pcmBuffer = Buffer.from(m.pcm, 'base64');
            if (pcmBuffer.length !== 640) break;
            const now = clock();
            if (!player.voiceWindow || now - player.voiceWindow.at >= 1000) player.voiceWindow = { at: now, count: 0 };
            if (++player.voiceWindow.count > 75) break;
            if (room.state === 'playing' && player.alive && player.readyRevision === room.revision) {
              const rms = computePcmRms(pcmBuffer);
              if (rms > VOICE_RMS_GATE) {
                const norm = Math.min(1, (rms - VOICE_RMS_GATE) / 0.28);
                const radius = 7 + norm * 9;
                const weight = 0.4 + norm * 0.55;
                recordPlayerNoise(player, 0.35 + norm * 0.65, now);
                if (now - (player.lastVoiceNoiseAt || 0) >= VOICE_NOISE_COOLDOWN_MS) {
                  player.lastVoiceNoiseAt = now;
                  emitNoise(room, { x: player.x, y: player.y || 0, z: player.z, radius, weight, level: 0.35 + norm * 0.65, kind: 'voice', playerId: player.id }, now);
                }
              }
            }
            for (const peer of room.players.values()) if (peer !== player) send(peer, { t: 'voice', from: id, pcm: m.pcm });
            break;
          }
          case 'leave': leaveRoom(player); send(player, { t: 'left' }); break;
        }
      } catch (error) { send(player, { t: 'error', msg: clean(error.message, 180) }); }
    });
    ws.on('close', () => leaveRoom(player));
  });
  const timer = setInterval(() => {
    for (const room of rooms.values()) {
      try { tickRoom(room); } catch (error) { console.error(`tickRoom(${room.code}) failed:`, error); }
    }
  }, options.tickMs || 66);
  timer.unref();
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      if (ws.readyState === 1) ws.ping();
    }
  }, 25000);
  heartbeat.unref();
  return {
    server, wss, rooms, tickRoom, startLevel,
    async listen(port = options.port ?? Number(process.env.PORT || 8787), host = options.host ?? process.env.HOST ?? '0.0.0.0') {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
      const actualPort = server.address().port;
      if (!options.quiet) {
        console.log(`BACKROOM — http://localhost:${actualPort}`);
        for (const address of Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal)) console.log(`LAN http://${address.address}:${actualPort}`);
      }
      return actualPort;
    },
    async close() { clearInterval(timer); clearInterval(heartbeat); for (const client of wss.clients) client.terminate(); await new Promise(resolve => wss.close(resolve)); if (server.listening) await new Promise(resolve => server.close(resolve)); rooms.clear(); },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await createGameServer().listen();
