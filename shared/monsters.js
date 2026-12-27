import { hasLineOfSight } from './levelgen.js';

// GameManager in level0 (MonoBehaviour 1628), followed by AIManager's
// constants for Kitty and Floaty. Custom-speed prefabs override these.
const sourceSpeeds = [[4, 5], [2, 3.5], [2, 3.5], [6, 10], [2, 3]];

// Balanced runtime tuning keyed by prefab. Preserves each monster's role while
// fixing 1000m back-eye vision, 17s wall-hack pursuit, and unfair insta-kills.
export const MONSTER_BALANCE = Object.freeze({
  p001: { patrolSpeed: 3.0, chaseSpeed: 4.2, searchDistance: 26, approachDistance: 4.5, fieldOfView: 185, lockSeconds: 2.0, lastKnownTrackSec: 1.6, investigateSec: 4.5, spawnDelayMs: 25000, minHitMs: 460 },
  p010: { patrolSpeed: 2.3, chaseSpeed: 3.9, searchDistance: 24, approachDistance: 4.5, fieldOfView: 175, lockSeconds: 2.0, lastKnownTrackSec: 1.5, investigateSec: 4.5, spawnDelayMs: 25000, minHitMs: 460 },
  p009: { patrolSpeed: 2.2, chaseSpeed: 3.7, searchDistance: 22, approachDistance: 4.5, fieldOfView: 185, lockSeconds: 2.0, lastKnownTrackSec: 1.4, investigateSec: 4.0, spawnDelayMs: 0, minHitMs: 460 },
  p003: { patrolSpeed: 3.6, chaseSpeed: 4.3, searchDistance: 28, approachDistance: 5.0, fieldOfView: 185, lockSeconds: 2.0, lastKnownTrackSec: 1.8, investigateSec: 4.5, spawnDelayMs: 0, minHitMs: 480 },
  p007: { patrolSpeed: 3.6, chaseSpeed: 4.3, searchDistance: 28, approachDistance: 5.0, fieldOfView: 185, lockSeconds: 2.0, lastKnownTrackSec: 1.8, investigateSec: 4.5, spawnDelayMs: 0, minHitMs: 480 },
  p008: { patrolSpeed: 3.6, chaseSpeed: 4.3, searchDistance: 28, approachDistance: 5.0, fieldOfView: 185, lockSeconds: 2.0, lastKnownTrackSec: 1.8, investigateSec: 4.5, spawnDelayMs: 0, minHitMs: 480 },
  p002: { patrolSpeed: 2.8, chaseSpeed: 4.0, searchDistance: 28, approachDistance: 4.5, fieldOfView: 175, lockSeconds: 2.0, lastKnownTrackSec: 1.6, investigateSec: 4.5, spawnDelayMs: 25000, minHitMs: 460 },
  p005: { patrolSpeed: 4.0, chaseSpeed: 5.8, searchDistance: 22, approachDistance: 4.0, fieldOfView: 175, lockSeconds: 2.0, lastKnownTrackSec: 1.2, investigateSec: 3.5, spawnDelayMs: 15000, minHitMs: 460 },
  p004: { patrolSpeed: 2.0, chaseSpeed: 3.2, searchDistance: 9, approachDistance: 3.0, fieldOfView: 150, lockSeconds: 2.0, lastKnownTrackSec: 1.2, investigateSec: 3.5, spawnDelayMs: 0, minHitMs: 460 },
});

const DEFAULT_BALANCE = Object.freeze({
  searchDistance: 24,
  approachDistance: 4.5,
  fieldOfView: 175,
  lockSeconds: 2.0,
  lastKnownTrackSec: 1.5,
  investigateSec: 4.0,
  spawnDelayMs: 25000,
  minHitMs: 460,
});

export function monsterBalance(entityOrPrefab) {
  const prefab = typeof entityOrPrefab === 'string' ? entityOrPrefab : entityOrPrefab?.prefab;
  return MONSTER_BALANCE[prefab] || DEFAULT_BALANCE;
}

export function monsterSpeed(entity, mode) {
  const balance = MONSTER_BALANCE[entity.prefab];
  const source = entity.source || {};
  const chasing = mode === true || mode === 'chase';
  const investigating = mode === 'investigate';
  const patrol = balance?.patrolSpeed ?? (source.customSpeed ? source.patrolSpeed : sourceSpeeds[source.aiType]?.[0] ?? 2);
  const chase = balance?.chaseSpeed ?? (source.customSpeed ? source.chaseSpeed : sourceSpeeds[source.aiType]?.[1] ?? 4.5);
  if (chasing) return chase;
  if (investigating) return patrol + (chase - patrol) * 0.45;
  return patrol;
}

export function monsterTravel(entity, mode, dt) {
  if (!entity.path.length) { entity.speed = 0; return 0; }
  const target = monsterSpeed(entity, mode);
  const acceleration = entity.source?.agent?.acceleration;
  if (!acceleration) return target * dt;
  const current = entity.speed || 0;
  const ramp = Math.min(dt, Math.abs(target - current) / acceleration);
  entity.speed = current + Math.sign(target - current) * acceleration * ramp;
  return (current + entity.speed) * .5 * ramp + entity.speed * (dt - ramp);
}

export function monsterAttackTiming(entity) {
  const balance = monsterBalance(entity);
  const rawDuration = (entity.source?.attackSeconds ?? 1.362) * 1000;
  const hitAtMs = Math.max(balance.minHitMs, Math.min(520, rawDuration * 0.58));
  const durationMs = Math.max(rawDuration, hitAtMs + 180);
  return { durationMs, hitAtMs };
}

export function monsterSpawnDelay(entity, fallbackDelay = 25000) {
  const source = entity.spawnRule;
  if (source?.kind === 'h006') return source.atStart ? 0 : Infinity;
  if (source?.kind === 'h001') {
    const balance = MONSTER_BALANCE[entity.prefab];
    if (balance && Number.isFinite(balance.spawnDelayMs)) {
      return Math.min(source.startTime * 1000, balance.spawnDelayMs);
    }
    return source.startTime * 1000;
  }
  return fallbackDelay;
}

export function monsterDistance(entity, player) {
  return Math.hypot(entity.x - player.x, (entity.y || 0) - (player.y || 0), entity.z - player.z);
}

export function turnMonster(entity, dx, dz, elapsed) {
  if (Math.hypot(dx, dz) < .001) return;
  const aim = Math.atan2(dx, dz);
  const yaw = entity.yaw ?? aim;
  const delta = Math.atan2(Math.sin(aim - yaw), Math.cos(aim - yaw));
  const limit = (entity.source?.agent?.angularSpeed ?? 360) * Math.PI / 180 * elapsed;
  const next = yaw + Math.sign(delta) * Math.min(Math.abs(delta), limit);
  entity.yaw = Math.atan2(Math.sin(next), Math.cos(next));
}

export function monsterSight(level, entity, player, distance) {
  const rule = entity.source?.control;
  if (!rule) return false;
  const balance = monsterBalance(entity);
  const crouch = player.st === 3;
  const maxSearch = Math.min(rule.searchDistance ?? balance.searchDistance, balance.searchDistance) * (crouch ? 0.65 : 1);
  if (distance > maxSearch) return false;
  const approach = Math.min(rule.approachDistance ?? balance.approachDistance, balance.approachDistance) * (crouch ? 0.6 : 1);
  const fov = Math.min(rule.fieldOfView ?? balance.fieldOfView, balance.fieldOfView);
  const yaw = entity.yaw || 0;
  const dx = player.x - entity.x, dz = player.z - entity.z;
  const horizontal = Math.hypot(dx, dz);
  const inCone = horizontal < 0.001 || dx * Math.sin(yaw) + dz * Math.cos(yaw) >= horizontal * Math.cos(fov * Math.PI / 360);
  if (distance > approach && !inCone) return false;
  const [x, y, z] = rule.eye;
  const eye = {
    x: entity.x + x * Math.cos(yaw) + z * Math.sin(yaw),
    y: (entity.y || 0) + y,
    z: entity.z + z * Math.cos(yaw) - x * Math.sin(yaw),
  };
  const body = { x: player.x, y: (player.y || 0) + (crouch ? .56 : .9), z: player.z };
  return hasLineOfSight(level, eye, body, { heightOffset: 0 });
}

export function computePcmRms(buffer) {
  if (!buffer || buffer.length < 2) return 0;
  const samples = buffer.length >> 1;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const sample = buffer.readInt16LE(i * 2) / 32768;
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / samples);
}

// Compute footsteps / movement noise from authoritative speed so a client
// cannot dodge hearing by reporting st=0 while sprinting.
export function movementNoise(posture, actualSpeed) {
  if (posture === 3 && actualSpeed <= 2.15) return { radius: 0, weight: 0, level: 0, effectiveSt: 3 };
  if (actualSpeed >= 3.5) return { radius: 13, weight: 0.78, level: 0.85, effectiveSt: 2 };
  if (actualSpeed >= 0.7) return { radius: 5.5, weight: 0.35, level: 0.35, effectiveSt: 1 };
  return { radius: 0, weight: 0, level: 0, effectiveSt: posture === 3 ? 3 : 0 };
}

export function effectiveNoiseRadius(level, source, listener) {
  let radius = source.radius || 0;
  if (radius <= 0) return 0;
  const dy = Math.abs((source.y || 0) - (listener.y || 0));
  if (dy > 3.5) radius *= 0.55;
  if (!hasLineOfSight(level, listener, source)) radius *= 0.62;
  return radius;
}

export function evaluateNoiseHearing(level, entity, noise) {
  if (!entity.source?.control || !noise || !(noise.radius > 0)) return 0;
  const distance = monsterDistance(entity, noise);
  if (distance > noise.radius) return 0;
  const effective = effectiveNoiseRadius(level, noise, entity);
  if (distance > effective) return 0;
  const falloff = 1 - distance / Math.max(0.001, effective);
  return Math.max(0, (noise.weight ?? 0.5) * (0.35 + 0.65 * falloff));
}
