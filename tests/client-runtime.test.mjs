import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Game, mapEntityMotionState } from '../web/js/game.js';
import { AudioEngine } from '../web/js/audio.js';
import { LevelSession, movementAxes, PositionHistory } from '../web/js/client-state.js';
import { Net } from '../web/js/net.js';

const event = (code, target = null, repeat = false) => ({ code, target, repeat, preventDefault() {} });
test('delayed snapshots preserve newer walking input and repeated acknowledgements do not double-correct',()=>{
  const h=new PositionHistory(),first=h.record({x:.3,z:0});h.record({x:.6,z:0});
  let current={x:1.6,z:0};
  current=h.reconcile({seq:first,x:.3,z:0},current);assert.equal(current.x,1.6,'network delay alone must not pull the player back');
  const next=h.record({x:current.x,z:0});
  current=h.reconcile({seq:next,x:1.2,z:0},current);assert.ok(Math.abs(current.x-1.2)<1e-8);
  current=h.reconcile({seq:next,x:1.2,z:0},current);assert.ok(Math.abs(current.x-1.2)<1e-8,'apply collision correction once');
  const later=h.record({x:1.5,z:0});
  assert.equal(h.reconcile({seq:later,x:1.5,z:0},{x:1.8,z:0}).x,1.8);
  assert.equal(h.reconcile({seq:first,x:.3,z:0},current),null,'obsolete acknowledgements cannot undo new state');
});
function inputGame() {
  const game = Object.create(Game.prototype);
  Object.assign(game, { state: 'playing', locked: true, dead: false, paused: false, keys: new Set(), crouch: false,
    flashlightOn: false, audio: { click() {} }, flash: {}, onEvent() {} });
  return game;
}

test('typing C/F/E in chat does not crouch, toggle a lamp or interact', () => {
  globalThis.document = { activeElement: { tagName: 'INPUT' } };
  const game = inputGame();
  let interactions = 0; game.onEvent = () => interactions++;
  for (const key of ['KeyC', 'KeyF', 'KeyE']) game.onKey(event(key, document.activeElement), true);
  assert.equal(game.crouch, false);
  assert.equal(game.flashlightOn, false);
  assert.equal(interactions, 0);
  assert.equal(game.keys.size, 0);
});

test('holding a toggle key changes it once; keyup clears it even after losing lock', () => {
  globalThis.document = { activeElement: null };
  const game = inputGame();
  game.onKey(event('KeyC'), true);
  game.onKey(event('KeyC', null, true), true);
  assert.equal(game.crouch, true);
  game.locked = false;
  game.onKey(event('KeyC'), false);
  assert.equal(game.keys.has('KeyC'), false);
});

test('dead, paused and loading players cannot move through keyboard input', () => {
  globalThis.document = { activeElement: null };
  for (const changes of [{ dead: true }, { paused: true }, { state: 'loading' }, { locked: false }]) {
    const game = Object.assign(inputGame(), changes);
    game.onKey(event('KeyW'), true);
    assert.equal(game.keys.size, 0);
  }
});

test('movement follows camera yaw, preserves analog input and caps diagonals', () => {
  assert.deepEqual(movementAxes(new Set(['KeyW']), { x: 0, y: 0 }, 0), { x: 0, z: -1 });
  const rotated = movementAxes(new Set(['KeyW']), { x: 0, y: 0 }, Math.PI / 2);
  assert.ok(Math.abs(rotated.x + 1) < 1e-9 && Math.abs(rotated.z) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...Object.values(movementAxes(new Set(['KeyW', 'KeyD']), {}, 0))) - 1) < 1e-9);
  assert.equal(movementAxes(new Set(), { x: 0.2, y: 0 }, 0).x, 0.2);
});

test('early snapshots survive loading and obsolete level callbacks cannot start a new map', () => {
  const session = new LevelSession();
  const first = session.begin({ revision: 4, levelIndex: 3 });
  const snapshot = { revision: 4, level: 3, exitOpen: true, fuses: [1, 1, 1, 1] };
  assert.equal(session.acceptSnapshot(snapshot), false);
  assert.equal(session.finish(first), true);
  assert.equal(session.snapshot, snapshot);
  assert.equal(session.run({ revision: 4 }), true);
  const second = session.begin({ revision: 5, levelIndex: 6 });
  assert.equal(session.finish(first), false);
  assert.equal(session.acceptSnapshot(snapshot), false);
  assert.equal(session.run({ revision: 4 }), false);
  assert.equal(session.finish(second), true);
  session.stop();
  assert.equal(session.run({ revision: 5 }), false);
});

test('rapid play clicks share one socket and wait for hello before returning an identity', async () => {
  const sockets = [];
  class Socket {
    constructor() { this.readyState = 0; sockets.push(this); }
    send(value) { this.sent = JSON.parse(value); }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  globalThis.WebSocket = Socket;
  globalThis.location = { protocol: 'http:', host: 'localhost:8788' };
  const net = new Net();
  const first = net.connect();
  const second = net.connect();
  assert.equal(first, second);
  assert.equal(sockets.length, 1);
  const socket = sockets[0];
  socket.readyState = 1; socket.onopen?.();
  assert.equal(net.connected, false);
  socket.onmessage({ data: JSON.stringify({ t: 'hello', id: 8 }) });
  await first;
  assert.equal(net.id, 8);
  net.ready(4);
  assert.deepEqual(socket.sent, { t: 'ready', revision: 4 });
  socket.close();
  assert.equal(net.connected, false);
});

test('pausing sends a single stationary state so the server stops sprinting noise', () => {
  globalThis.document = { activeElement: null };
  const game = inputGame(), states = [];
  Object.assign(game, { pos: { x: 4, y: 2, z: 8 }, camera: { position: { y: 1.62 } }, vel: { set() {} },
    onLocalState: state => states.push(state), yaw: 0.2 });
  game.setPaused(true);
  game.setPaused(true);
  assert.deepEqual(states, [{ x: 4, y: 2, z: 8, yaw: 0.2, st: 0 }]);
  assert.equal(game.keys.size, 0);
});

test('authoritative door updates change collision and animate the original pivot', () => {
  const game = Object.create(Game.prototype), group = { rotation: { y: 0 } };
  Object.assign(game, { remotes: new Map(), levelData: { dynamicDoors: [{ id: 39, open: false }] },
    levelBuilt: { doorDefinitions: [{ go: 39, duration: 0.5, targetRotation: 90 }],
      doors: [{ id: 39, openRotation: -Math.PI / 2, closedRotation: 0 }],
      doorGroups: new Map([[39, group]]), doorTargets: new Map() } });
  game.setDoors([{ id: 39, open: true }]);
  assert.equal(game.levelData.dynamicDoors[0].open, true);
  game.updateActors(0.25);
  assert.ok(Math.abs(group.rotation.y + Math.PI / 4) < 1e-9);
  game.updateActors(0.25);
  assert.equal(group.rotation.y, -Math.PI / 2);
  game.setDoors([{ id: 39, open: false }]);
  game.updateActors(0.5);
  assert.equal(group.rotation.y, 0);
});

test('client source files contain no corrupted replacement identifiers', () => {
  const jsDir = path.resolve(import.meta.dirname, '../web/js');
  const files = fs.readdirSync(jsDir).filter(f => f.endsWith('.js'));
  for (const file of files) {
    const content = fs.readFileSync(path.join(jsDir, file), 'utf8');
    for (const bad of ["'t204'", "'t200'", 't122tMenu', 't122t when', 'audio.pickupitem', "'t159:'"]) {
      assert.equal(content.includes(bad), false, `${file} must not contain ${bad}`);
    }
  }
});

test('mapEntityMotionState and updateActors safely handle investigate/alert/unknown states', () => {
  assert.equal(mapEntityMotionState('investigate', 1.0), 'roam');
  assert.equal(mapEntityMotionState('search', 1.0), 'roam');
  assert.equal(mapEntityMotionState('alert', 1.0), 'roam');
  assert.equal(mapEntityMotionState('unknown_state', 1.0), 'roam');
  assert.equal(mapEntityMotionState('roam', 0.01), 'idle');
  assert.equal(mapEntityMotionState('attack', 0.0), 'attack');

  const played = [];
  const makeAction = (name) => ({
    reset() { return this; },
    fadeIn() { return this; },
    fadeOut() { return this; },
    play() { played.push(name); return this; },
    getClip() { return { duration: 1 }; },
    timeScale: 1,
  });
  const motion = {
    actions: new Map([['idle', makeAction('idle')], ['roam', makeAction('roam')], ['chase', makeAction('chase')]]),
    mixer: { update() {}, stopAllAction() {} },
    state: null,
    swing: null,
  };
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    remotes: new Map(),
    entities: new Map([['1', {
      group: { visible: true, position: { copy() {} }, rotation: { y: 0 }, userData: { motion } },
      target: { x: 1, y: 0, z: 0, lerp() {} },
      pos: { x: 0, y: 0, z: 0, lerp() {} },
      state: 'investigate',
    }]]),
    levelBuilt: null,
  });
  assert.doesNotThrow(() => game.updateActors(0.05));
  assert.deepEqual(played, ['roam']);
});

test('AudioEngine uses normal footsteps, s040 pickup, and keeps heartbeat single-instance', async () => {
  const audio = new AudioEngine();
  const played = [];
  audio.ctx = {
    currentTime: 10,
    createGain: () => ({ gain: { value: 1, setValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} }, connect() {}, disconnect() {} }),
    createBiquadFilter: () => ({ type: '', frequency: { value: 0, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
    createBufferSource: () => ({
      buffer: null, loop: false, playbackRate: { value: 1, setTargetAtTime() {} },
      connect() {}, disconnect() {}, start() {}, stop() {}, onended: null,
    }),
  };
  audio.master = {};
  audio.sourceCatalog = {
    footsteps: { normal: ['s009'], water: ['s028'] },
    audio: { s040: 'pickup.ogg', s021: 'heart.ogg' },
  };
  audio.sourceLevel = 'level1';
  audio.playOriginal = async (name) => { played.push(name); return true; };
  audio.sourceBuffer = async (name) => ({ name, duration: 1 });

  audio.step(false, 'carpet');
  audio.chime(true);
  assert.deepEqual(played, ['s009', 's040']);

  await Promise.all([
    audio.updateHeartbeat(0.8, { chasing: true }),
    audio.updateHeartbeat(0.9, { chasing: true }),
  ]);
  assert.ok(audio.heartNode, 'heartbeat loop should be created once');
  audio.stopActorSounds();
  assert.equal(audio.heartNode, null);
  assert.equal(audio.sourceLoops.size, 0);
  assert.equal(audio.pendingLoops.size, 0);
});

test('getInteractPrompt predicts nearby fuses, locked doors, and powered fusebox accurately', () => {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    state: 'playing', dead: false, paused: false,
    pos: { x: 0, y: 0, z: 0 }, eyeHeight: 1.62, yaw: 0, pitch: 0,
    fuseTaken: [false], keyTaken: [false], carriedFuses: 1, exitOpen: false,
    levelData: {
      supportsLayers: false,
      fuses: [{ x: 0, y: 1, z: -1.4 }],
      keys: [{ x: 5, y: 1, z: 0, keyType: 0 }],
      dynamicDoors: [{ id: 1, x: 0, y: 1, z: -1.8, open: false, doorType: 1 }],
      fuseBox: { x: 0, y: 1, z: -2.2 },
    },
  });
  assert.equal(game.getInteractPrompt().kind, 'fuse');
  game.fuseTaken = [true];
  const doorPrompt = game.getInteractPrompt();
  assert.equal(doorPrompt.kind, 'door');
  assert.equal(doorPrompt.locked, true);
  assert.equal(doorPrompt.extra, 'red');
  game.levelData.dynamicDoors = [];
  const boxPrompt = game.getInteractPrompt();
  assert.equal(boxPrompt.kind, 'fusebox');
  assert.equal(boxPrompt.extra, '1');
});

test('setEntities tracks targetId to distinguish chasing self vs teammate and fires spotted once', () => {
  const events = [];
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    selfId: 7, dead: false, hidden: false,
    pos: { x: 0, y: 0, z: 0 }, yaw: 0,
    actorGroup: { add() {}, remove() {} },
    actorLibrary: { create: () => ({ position: { set() {}, copy() {} }, visible: true, userData: {} }) },
    entities: new Map(),
    audio: { syncOriginalActors() {}, spotted() {} },
    shake: 0,
    onEvent: (e) => events.push(e.kind),
    chasingMe: false,
  });
  game.setEntities([{ id: 1, prefab: 'p001', x: 10, y: 0, z: 0, st: 'chase', alert: 'chase', targetId: 99 }]);
  assert.equal(game.chasingMe, false);
  assert.equal(events.includes('spotted'), false);

  game.setEntities([{ id: 1, prefab: 'p001', x: 10, y: 0, z: 0, st: 'chase', alert: 'chase', targetId: 7 }]);
  assert.equal(game.chasingMe, true);
  assert.deepEqual(events, ['spotted']);

  game.setEntities([{ id: 1, prefab: 'p001', x: 9, y: 0, z: 0, st: 'chase', alert: 'chase', targetId: 7 }]);
  assert.deepEqual(events, ['spotted'], 'spotted must fire once per chase start');
});
