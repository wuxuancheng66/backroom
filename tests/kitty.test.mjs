import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createKittyState, canSpawnKitty, canSpawnKittyToy, commitKittySpawn,
  collectKittyToy, interactWithKitty, tickKitty, kittySnapshot,
} from '../shared/kitty.js';

const scene = JSON.parse(fs.readFileSync(new URL('../web/rebuilt/level7/scene.json', import.meta.url)));
const start = 1_000_000;
function make() { return createKittyState(scene, start); }
function spawnToy(state, id, time) {
  return commitKittySpawn(state, 'toy', { id, x: -18, y: 0, z: 15, modelKey: state.toyModels[id % state.toyModels.length] }, time);
}
function spawnKitty(state, time = start + 50_000) {
  return commitKittySpawn(state, 'kitty', { id: 'friendly', x: -19, y: 0, z: 15, modelKey: state.kittyModel }, time);
}

test('uses real source start times and preserves existing room deadlines on ownership changes', () => {
  const state = make();
  assert.equal(state.nextToyAt, start + 30_000);
  assert.equal(state.nextKittyAt, start + 50_000);
  assert.equal(state.kittyIntervalMs, 30_000);
  assert.equal(state.toyIntervalMs, 40_000);
  const migrated = createKittyState(scene, start, { TimeToKittySpawn: start + 77_000, TimeToToySpawn: start + 66_000, Toy: 3 });
  assert.equal(migrated.nextKittyAt, start + 77_000);
  assert.equal(migrated.nextToyAt, start + 66_000);
  assert.equal(migrated.toyCount, 3);
});

test('authority, ready barrier, hostile exclusion and original world-toy cap gate spawning', () => {
  const state = make();
  assert.equal(canSpawnKitty(state, start + 50_000, { authority: false }), false);
  assert.equal(canSpawnKitty(state, start + 50_000, { ready: false }), false);
  assert.equal(canSpawnKitty(state, start + 50_000, { hostileExists: true }), false);
  for (let i = 0; i < 5; i++) assert.equal(spawnToy(state, i, start + 30_000 + i * 40_000), true);
  assert.equal(canSpawnKittyToy(state, start + 500_000), false);
  assert.deepEqual(collectKittyToy(state, 1), { ok: true, toyCount: 1 });
  assert.equal(canSpawnKittyToy(state, start + 500_000), true);
});

test('friendly Kitty expires after 20s and natural disappearance schedules a new 30s wait', () => {
  const state = make();
  assert.equal(spawnKitty(state), true);
  assert.equal(state.kitty.expiresAt, start + 70_000);
  assert.equal(state.nextKittyAt, start + 80_000);
  assert.equal(tickKitty(state, start + 69_999).some((e) => e.type === 'kitty-expired'), false);
  assert.equal(tickKitty(state, start + 70_000).some((e) => e.type === 'kitty-expired'), true);
  assert.equal(state.nextKittyAt, start + 100_000);
  assert.equal(canSpawnKitty(state, start + 99_999), false);
  assert.equal(canSpawnKitty(state, start + 100_000), true);
});

test('underfeeding hides Kitty without turning collected-toy count into a made-up consumption mechanic', () => {
  const state = make();
  spawnKitty(state);
  const result = interactWithKitty(state, 'friendly', start + 55_000);
  assert.equal(result.message, 'Kitty needs more toys');
  assert.equal(result.complete, false);
  assert.equal(state.kitty, null);
  assert.equal(state.nextKittyAt, start + 80_000);
  assert.equal(state.toyCount, 0);
  assert.equal(interactWithKitty(state, 'friendly', start + 55_000).ok, false);
});

test('four unique authoritative toy pickups plus actual friendly Kitty interaction advance the room', () => {
  const state = make();
  for (let i = 0; i < 4; i++) {
    assert.equal(spawnToy(state, i, start + 30_000 + i * 40_000), true);
    assert.equal(collectKittyToy(state, i).ok, true);
    assert.equal(collectKittyToy(state, i).ok, false);
  }
  assert.equal(state.toyCount, 4);
  assert.equal(state.complete, false);
  assert.equal(spawnKitty(state, start + 151_000), true);
  const result = interactWithKitty(state, 'friendly', start + 152_000);
  assert.equal(result.complete, true);
  assert.equal(result.type, 'next-level');
  assert.equal(state.toyCount, 4);
  assert.deepEqual(tickKitty(state, start + 900_000), []);
});

test('failed placements do not consume a timer, duplicate IDs do not create inventory, snapshots are isolated', () => {
  const state = make();
  assert.equal(commitKittySpawn(state, 'toy', { id: 4, x: NaN, y: 0, z: 0, modelKey: state.toyModels[0] }, start + 30_000), false);
  assert.equal(state.nextToyAt, start + 30_000);
  assert.equal(spawnToy(state, 4, start + 30_000), true);
  assert.equal(spawnToy(state, 4, start + 70_000), false);
  const snapshot = kittySnapshot(state);
  snapshot.toys[0].x = 999;
  assert.equal(state.toys.get(4).x, -18);
});
