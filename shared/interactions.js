import { hasLineOfSight } from './levelgen.js';

const axes = ['x', 'y', 'z'];

export function interactionAim(value) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) return null;
  const length = Math.hypot(...value);
  if (length < .95 || length > 1.05) return null;
  return value.map(n => n / length);
}

function hitBounds(origin, aim, min, max, range) {
  let enter = 0, leave = range;
  for (const [i, axis] of axes.entries()) {
    if (Math.abs(aim[i]) < 1e-6) {
      if (origin[axis] < min[i] || origin[axis] > max[i]) return null;
      continue;
    }
    const a = (min[i] - origin[axis]) / aim[i], b = (max[i] - origin[axis]) / aim[i];
    enter = Math.max(enter, Math.min(a, b)); leave = Math.min(leave, Math.max(a, b));
    if (enter > leave) return null;
  }
  return Object.fromEntries(axes.map((axis, i) => [axis, origin[axis] + aim[i] * enter]));
}

export function interactionDistance(level, player, target, range, aim = null, door = null) {
  const origin = { x: player.x, y: (player.y || 0) + (player.st === 3 ? level.crouchEye ?? 1.02 : 1.62), z: player.z };
  const point = [target.x, target.y ?? (player.y || 0) + .9, target.z];
  const bounds = Array.isArray(target.bounds) && target.bounds.length ? target.bounds : [
    { min: point.map(n => n - .26), max: point.map(n => n + .26) },
  ];
  const world = door ? { ...level, dynamicDoors: level.dynamicDoors.filter(other => other !== door) } : level;
  let best = Infinity;
  for (const { min, max } of bounds) {
    const hit = aim ? hitBounds(origin, aim, min.map(n => n - .10), max.map(n => n + .10), range)
      : Object.fromEntries(axes.map((axis, i) => [axis, Math.max(min[i], Math.min(max[i], origin[axis]))]));
    if (!hit) continue;
    const d = Math.hypot(hit.x - origin.x, hit.y - origin.y, hit.z - origin.z);
    if (d > range || d >= best) continue;
    // Stop at the near face of solid props and wall-mounted controls.
    const fraction = Math.max(0, 1 - .14 / Math.max(d, .001));
    const front = Object.fromEntries(axes.map(axis => [axis, origin[axis] + (hit[axis] - origin[axis]) * fraction]));
    if (hasLineOfSight(world, origin, front, { heightOffset: 0 })) best = d;
  }
  return best;
}
