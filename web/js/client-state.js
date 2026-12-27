// Browser-independent state shared by the UI and its regression tests.
export class LevelSession {
  constructor() { this.stop(); }

  begin(message) {
    this.epoch++;
    this.revision = message.revision;
    this.levelIndex = message.levelIndex;
    this.loaded = false;
    this.running = false;
    this.snapshot = null;
    return this.epoch;
  }

  current(epoch) { return this.epoch === epoch && this.revision !== null; }

  acceptSnapshot(message) {
    if (this.revision === null || message.revision !== this.revision) return false;
    if (message.level !== undefined && message.level !== this.levelIndex) return false;
    this.snapshot = message;
    return this.loaded;
  }

  finish(epoch) {
    if (!this.current(epoch)) return false;
    this.loaded = true;
    return true;
  }

  run(message) {
    if (!this.loaded || message.revision !== this.revision) return false;
    this.running = true;
    return true;
  }

  stop() {
    this.epoch = (this.epoch || 0) + 1;
    this.revision = null;
    this.levelIndex = null;
    this.loaded = false;
    this.running = false;
    this.snapshot = null;
  }
}

// Compare a snapshot with the pose that produced it, never with a newer pose.
// Sent poses retain the correction offset already present at send time, so a
// repeated acknowledgement cannot apply the same correction twice.
export class PositionHistory {
  constructor() { this.reset(); }
  reset(keepSequence=false) {
    this.sequence=keepSequence?this.sequence:0;this.sent=new Map();this.last=null;
    this.offsetX=0;this.offsetZ=0;
  }
  record(pose) {
    const seq=++this.sequence;
    this.sent.set(seq,{...pose,offsetX:this.offsetX,offsetZ:this.offsetZ});
    if(this.sent.size>256)this.sent.delete(this.sent.keys().next().value);
    return seq;
  }
  reconcile(snapshot,current) {
    if(!Number.isInteger(snapshot.seq))return snapshot;
    if(this.last&&snapshot.seq<this.last.seq)return null;
    const pose=this.sent.get(snapshot.seq)||(this.last?.seq===snapshot.seq?this.last.pose:null);
    if(!pose)return {...snapshot,x:current.x,z:current.z};
    const offsetX=snapshot.x-pose.x+pose.offsetX,offsetZ=snapshot.z-pose.z+pose.offsetZ;
    const result={...snapshot,x:current.x+offsetX-this.offsetX,z:current.z+offsetZ-this.offsetZ};
    this.offsetX=offsetX;this.offsetZ=offsetZ;this.last={seq:snapshot.seq,pose};
    for(const seq of this.sent.keys())if(seq<=snapshot.seq)this.sent.delete(seq);
    return result;
  }
}

export function isTextEntry(element) {
  return !!element && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName || ''));
}

export function canAcceptInput(game, element) {
  return game.state === 'playing' && !game.dead && !game.paused && !game.inputSuppressed
    && (game.locked || game.touchActive) && !isTextEntry(element);
}

export function movementAxes(keys, touch, yaw) {
  let x = touch.x || 0, z = touch.y || 0;
  if (keys.has('KeyW')) z--;
  if (keys.has('KeyS')) z++;
  if (keys.has('KeyA')) x--;
  if (keys.has('KeyD')) x++;
  const divisor = Math.max(1, Math.hypot(x, z));
  x /= divisor; z /= divisor;
  return { x: x * Math.cos(yaw) + z * Math.sin(yaw), z: -x * Math.sin(yaw) + z * Math.cos(yaw) };
}
