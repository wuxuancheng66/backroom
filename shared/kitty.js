// Kitty's House rules.
// The server owns this state. Clients render snapshots and request interaction.
// Geometry, distance checks, current revision and player liveness remain the
// caller's responsibility, as for the other room-authoritative interactions.

export const KITTY_NATIVE_RULES = Object.freeze({
  requiredToys: 4, // InteractionHandler.HandleInteraction, State.kitty (12).
  maxWorldToys: 5, // h008.CheckGhostConditionsForSpawn: count < 5.
  lifetimeMs: 20_000, // Kitty.<Start>.MoveNext: WaitForSeconds(20).
  enableDelayMs: 2_000, // Both spawner Start coroutines wait 2s after room ready.
  toyProperty: 'Toy',
  kittyTimeProperty: 'TimeToKittySpawn',
  toyTimeProperty: 'TimeToToySpawn',
  evidence: Object.freeze({
    interaction: 'ev_b77ba70627d8d11b4466913e8122c790e0c9783afce522f22de1880e7c9b96dd',
    kittyCondition: 'ev_7eef91c95eceae17740e07aa3c4a5bffd988f900e2c49ecc8b4d8392060c8fe5',
    toyCondition: 'ev_5c626eb8e98627b9deb9930f890a64518f0cd7c3ee881bdf1c7fb10aff6cc456',
    kittyLifetime: 'ev_e01b0ac03fa86477a09078f73ddbe2a6b222ff34e97c628dd6291fc59de41a69',
    kittyInitialization: 'ev_4f92aeb3ec44dcdad0c28e52b3f6977078850e65b5d773b121b26e1e40f1c62a',
    toyInitialization: 'ev_1a798ffd0203fdca6f6cdedcfbcdda91e546ecfbc51d2f445b8b218090938578',
    pickupDestroy: 'ev_7bc34a3f64f028046bd4e82f769088d3b9e98a6ad4527e52a543ea941dfe20bf',
  }),
});

function seconds(value, field) {
  if (!Number.isFinite(value) || value < 0) throw new TypeError(`Invalid source ${field}`);
  return value * 1000;
}

function modelKey(prefab) {
  return prefab?.modelKey || (prefab?.sourceFile && prefab?.sourcePathId
    ? `${prefab.sourceFile}:${prefab.sourcePathId}` : null);
}

/** Existing deadlines survive a host migration or observer joining the room. */
export function createKittyState(sceneMeta, startedAt, existing = {}) {
  const puzzle = sceneMeta?.puzzle;
  if (puzzle?.type !== 'toys' || !puzzle.feedTarget?.spawner) throw new TypeError('Missing shipped Kitty scene rules');
  if (!Number.isFinite(startedAt)) throw new TypeError('Invalid level start time');
  const kittySource = puzzle.feedTarget.spawner;
  const toySource = puzzle.spawnRules;
  const kittyIntervalMs = seconds(kittySource.spawnTime, 'Kitty.spawnTime');
  const toyIntervalMs = seconds(toySource.spawnTime, 'KittyToy.spawnTime');
  const toyModels = [...new Set(puzzle.toys.map(modelKey).filter(Boolean))];
  if (!toyModels.length) throw new TypeError('Missing original toy prefab models');
  const deadline = (key, fallback) => Number.isFinite(existing[key]) && existing[key] >= 0 ? existing[key] : fallback;
  return {
    startedAt,
    enabledAt: startedAt + KITTY_NATIVE_RULES.enableDelayMs,
    nextKittyAt: deadline(KITTY_NATIVE_RULES.kittyTimeProperty, startedAt + seconds(kittySource.startTime, 'Kitty.startTime')),
    nextToyAt: deadline(KITTY_NATIVE_RULES.toyTimeProperty, startedAt + seconds(toySource.startTime, 'KittyToy.startTime')),
    kittyIntervalMs,
    toyIntervalMs,
    toyModels,
    kittyModel: puzzle.feedTarget.modelKey || modelKey(kittySource.kittyPrefab),
    toyCount: Math.max(0, Math.floor(Number(existing.Toy) || 0)),
    toys: new Map(),
    kitty: null,
    complete: false,
  };
}

function enabled(state, now, context) {
  return !state.complete && context.authority !== false && context.ready !== false
    && Number.isFinite(now) && now >= state.enabledAt;
}

export function canSpawnKitty(state, now, context = {}) {
  return enabled(state, now, context) && !state.kitty && !context.hostileExists && now >= state.nextKittyAt;
}

export function canSpawnKittyToy(state, now, context = {}) {
  return enabled(state, now, context) && state.toys.size < KITTY_NATIVE_RULES.maxWorldToys && now >= state.nextToyAt;
}

/** Retry requests until a real source waypoint passes the world's collision test. */
export function tickKitty(state, now, context = {}) {
  const events = [];
  if (!enabled(state, now, context)) return events;
  if (state.kitty && now >= state.kitty.expiresAt) {
    const id = state.kitty.id;
    state.kitty = null;
    state.nextKittyAt = now + state.kittyIntervalMs;
    events.push({ type: 'kitty-expired', id });
  }
  if (canSpawnKittyToy(state, now, context)) events.push({ type: 'spawn-toy', models: state.toyModels });
  if (canSpawnKitty(state, now, context)) events.push({ type: 'spawn-kitty', modelKey: state.kittyModel });
  return events;
}

function validPlacement(item) {
  return item?.id !== undefined && [item.x, item.y, item.z].every(Number.isFinite);
}

/** Call after a source waypoint has been validated; a failed placement changes no timer. */
export function commitKittySpawn(state, kind, item, now, context = {}) {
  if (!validPlacement(item)) return false;
  if (kind === 'toy') {
    if (!canSpawnKittyToy(state, now, context) || state.toys.has(item.id) || !state.toyModels.includes(item.modelKey)) return false;
    state.toys.set(item.id, { ...item });
    state.nextToyAt = now + state.toyIntervalMs;
    return true;
  }
  if (kind === 'kitty') {
    if (!canSpawnKitty(state, now, context) || (state.kittyModel && item.modelKey !== state.kittyModel)) return false;
    state.kitty = { ...item, expiresAt: now + KITTY_NATIVE_RULES.lifetimeMs };
    // Native OnFixedUpdate sets this on spawn. A natural timeout later replaces
    //
    state.nextKittyAt = now + state.kittyIntervalMs;
    return true;
  }
  return false;
}

/** Room property 'Toy' increments once per authoritative pickup, for everyone. */
export function collectKittyToy(state, id) {
  if (state.complete || !state.toys.delete(id)) return { ok: false, toyCount: state.toyCount };
  state.toyCount++;
  return { ok: true, toyCount: state.toyCount };
}

export function interactWithKitty(state, id, now, context = {}) {
  if (!enabled(state, now, context) || !state.kitty || state.kitty.id !== id) return { ok: false };
  if (now >= state.kitty.expiresAt) {
    tickKitty(state, now, context);
    return { ok: false, reason: 'expired' };
  }
  if (state.toyCount < KITTY_NATIVE_RULES.requiredToys) {
    state.kitty = null;
    //
    // It does not call OnAIDestroy or alter the already shared spawn deadline.
    return { ok: true, complete: false, reason: 'needs-toys', message: 'Kitty needs more toys', toyCount: state.toyCount };
  }
  state.complete = true;
  state.kitty = null;
  return { ok: true, complete: true, type: 'next-level', toyCount: state.toyCount };
}

export function kittySnapshot(state) {
  return {
    toyCount: state.toyCount,
    requiredToys: KITTY_NATIVE_RULES.requiredToys,
    toys: [...state.toys.values()].map((item) => ({ ...item })),
    kitty: state.kitty ? { ...state.kitty } : null,
    nextToyAt: state.nextToyAt,
    nextKittyAt: state.nextKittyAt,
    complete: state.complete,
  };
}
