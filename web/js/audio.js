// Source-linked audio takes precedence on restored maps. The legacy procedural
// scene keeps its synthesized effects as a fallback.
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.humGain = null;
    this.ambGain = null;
    this.lastStep = 0;
    this.buffers = new Map();
    this.sourceLoops = new Map();
    this.pendingLoops = new Map();
    this.discoveryCues = new Map();
    this.actorLastPos = new Map();
    this.actorStepAt = new Map();
    this.audioEpoch = 0;
    this.heartNode = null;
    this.heartFilter = null;
    this.heartGain = null;
    this.heartPending = false;
    this.heartTimer = 0;
    this.droneGain = null;
    this.droneFilter = null;
    this.droneOscA = null;
    this.droneOscB = null;
    this.lastBreathAt = 0;
    this.lastSpottedAt = 0;
    this.lastHeartUpdate = 0;
    this.lastDroneUpdate = 0;
  }

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(this.ctx.destination);

    // noise buffer reused everywhere
    const len = this.ctx.sampleRate * 2;
    this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    this.startHum();
    this.startDrone();
    this.startSourceAmbience();
  }

  startDrone() {
    if (!this.ctx || this.droneGain) return;
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 120;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const a = ctx.createOscillator();
    a.type = 'sawtooth';
    a.frequency.value = 41;
    const b = ctx.createOscillator();
    b.type = 'triangle';
    b.frequency.value = 43.2;
    const bg = ctx.createGain();
    bg.gain.value = 0.65;
    a.connect(filter);
    b.connect(bg);
    bg.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    a.start();
    b.start();
    this.droneOscA = a;
    this.droneOscB = b;
    this.droneFilter = filter;
    this.droneGain = gain;
  }

  resume() {
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      void this.ctx.resume().catch(() => {});
    }
    this.startSourceAmbience();
  }

  async sourceBuffer(name) {
    const file = this.sourceCatalog?.audio[name];
    if (!file || !this.ctx) return null;
    if (!this.buffers.has(name)) this.buffers.set(name, (async () => {
      const response = await fetch('/actors/' + file);
      if (!response.ok) throw new Error(`Original audio ${response.status}: ${name}`);
      return this.ctx.decodeAudioData(await response.arrayBuffer());
    })().catch(error => { this.buffers.delete(name); console.warn(error.message); return null; }));
    return this.buffers.get(name);
  }

  async playOriginal(name, volume = 1, loopKey = null, repeat = !!loopKey, pan = null) {
    if (!this.ctx || !this.enabled || !this.sourceCatalog?.audio[name]) return false;
    const epoch = this.audioEpoch;
    if (loopKey && this.sourceLoops.has(loopKey)) return true;
    if (loopKey && this.pendingLoops.has(loopKey)) return true;
    const request = loopKey ? {} : null;
    if (loopKey) this.pendingLoops.set(loopKey,request);
    const buffer = await this.sourceBuffer(name);
    // A decoded buffer may arrive after chase end, death or another chase of
    // the same actor. Only the currently owned request may start its loop.
    if (loopKey && this.pendingLoops.get(loopKey) !== request) return true;
    if (loopKey) this.pendingLoops.delete(loopKey);
    if (!buffer || !this.enabled || epoch !== this.audioEpoch) return true;
    if (loopKey && this.sourceLoops.has(loopKey)) return true;
    const source = this.ctx.createBufferSource(), gain = this.ctx.createGain();
    source.buffer = buffer; source.loop = repeat;
    gain.gain.value = volume;
    const panner = pan !== null && this.ctx.createStereoPanner?.();
    source.connect(gain);
    if (panner) {
      panner.pan.value = pan;
      gain.connect(panner); panner.connect(this.master);
    } else gain.connect(this.master);
    source.start();
    if (loopKey) this.sourceLoops.set(loopKey, { source, gain, panner });
    source.onended = () => {
      source.disconnect(); gain.disconnect();
      if (panner) panner.disconnect();
      if(loopKey && this.sourceLoops.get(loopKey)?.source === source)this.sourceLoops.delete(loopKey);
    };
    return true;
  }

  stopOriginal(key, fadeSeconds = 0.08) {
    this.pendingLoops.delete(key);
    const item = this.sourceLoops.get(key);
    if (!item) return;
    this.sourceLoops.delete(key);
    try {
      if (this.ctx && fadeSeconds > 0 && item.gain?.gain?.setTargetAtTime) {
        const now = this.ctx.currentTime || 0;
        item.gain.gain.cancelScheduledValues?.(now);
        item.gain.gain.setTargetAtTime(0.0001, now, Math.max(0.015, fadeSeconds * 0.35));
        item.source.stop(now + fadeSeconds);
      } else {
        item.source.stop();
      }
    } catch {}
  }

  stopSourceLevel() {
    this.audioEpoch++;
    this.sourceLevel = null;
    this.discoveryCues.clear();
    this.pendingLoops.clear();
    this.actorLastPos.clear();
    this.actorStepAt.clear();
    this.stopHeartbeat();
    this.updateTension(0, false, false);
    for (const key of [...this.sourceLoops.keys()]) this.stopOriginal(key, 0.06);
  }

  stopActorSounds() {
    this.discoveryCues.clear();
    this.actorLastPos.clear();
    this.actorStepAt.clear();
    this.stopHeartbeat();
    for(const key of new Set([...this.sourceLoops.keys(),...this.pendingLoops.keys()]))
      if(key.startsWith('actor:'))this.stopOriginal(key, 0.06);
  }

  setSourceLevel(file, catalog) {
    this.stopSourceLevel(); this.sourceCatalog = catalog; this.sourceLevel = file;
    this.startSourceAmbience();
  }

  startSourceAmbience() {
    if (!this.ctx || !this.sourceLevel || !this.enabled) return;
    const now = this.ctx.currentTime;
    this.humGain.gain.cancelScheduledValues(now);
    const ambient = this.sourceCatalog?.scenes[this.sourceLevel]?.audio.filter(a =>
      a.loop && a.enabled !== false && a.playOnAwake !== false && /ambience|siren/i.test(a.clip)) || [];
    // Poolrooms (level6) lacks an authored ambience track; keep a subtle low room hum instead of dead silence.
    this.humGain.gain.setValueAtTime(ambient.length ? 0 : 0.035, now);
    for (const entry of ambient) void this.playOriginal(entry.clip, entry.volume, 'ambient:' + entry.clip);
  }

  syncOriginalActors(states, self, yaw = 0, opts = {}) {
    if (!this.sourceCatalog || !this.ctx) return;
    const active = new Set();
    const following = new Set();
    const hidden = !!opts.hidden;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    for (const actor of states) {
      if (actor.st === 'idle' || actor.st === 'gone') {
        this.actorLastPos.delete(actor.id);
        continue;
      }
      const dx = actor.x - self.x, dz = actor.z - self.z;
      const horizDist = Math.hypot(dx, dz);
      const distance = Math.hypot(dx, dz, (actor.y || 0) - (self.y || 0));
      const panBase = (dx * cosY - dz * sinY) / Math.max(1, horizDist);

      // Spatialized monster footsteps for nearby moving entities.
      const prev = this.actorLastPos.get(actor.id);
      if (prev) {
        const moved = Math.hypot(actor.x - prev.x, actor.z - prev.z);
        const lastStep = this.actorStepAt.get(actor.id) || 0;
        const chasingMove = actor.st === 'chase' || actor.alert === 'chase';
        const interval = chasingMove ? 340 : 620;
        if (moved > 0.06 && distance < 26 && nowMs - lastStep >= interval) {
          this.actorStepAt.set(actor.id, nowMs);
          this.playActorStep(distance, panBase, chasingMove, hidden);
        }
      }
      this.actorLastPos.set(actor.id, { x: actor.x, z: actor.z });

      const entries = this.sourceCatalog.prefabs[actor.prefab]?.audio || [];
      const chasing = actor.following ?? (actor.st === 'chase' || actor.alert === 'chase');
      const investigating = actor.alert === 'investigate';
      if (chasing) following.add(actor.id);
      for (const entry of entries) {
        const discovery = entry.object === 'ScareAudio';
        if (entry.enabled === false || (discovery ? !chasing : !entry.loop)) continue;
        const pursuitKey = Number.isInteger(actor.pursuit) ? actor.pursuit : (actor.pursuit ? 1 : 0);
        const key = 'actor:' + actor.id + ':' + (discovery && !entry.loop ? pursuitKey + ':' : '') + entry.clip;
        active.add(key);
        const min = entry.minDistance ?? 0, max = entry.maxDistance ?? 30;
        const attenuation = entry.rolloffMode === 0 ? min / Math.max(min, distance, .001)
          : Math.max(0, Math.min(1, (max - distance) / Math.max(.001, max - min)));
        const blend = entry.spatialBlend ?? 1;
        let volume = (1 - blend + blend * attenuation) * entry.volume;
        if (hidden) volume *= 0.65;
        else if (investigating && !chasing) volume *= 0.55;
        const pan = blend * panBase;
        if (entry.loop || (this.enabled && this.discoveryCues.get(actor.id) !== key)) {
          if (!entry.loop) this.discoveryCues.set(actor.id, key);
          void this.playOriginal(entry.clip, volume, key, entry.loop, pan);
        }
        const sound = this.sourceLoops.get(key);
        sound?.gain.gain.setTargetAtTime(volume, this.ctx.currentTime, .1);
        sound?.panner?.pan.setTargetAtTime(pan, this.ctx.currentTime, .1);
      }
    }
    for (const id of this.discoveryCues.keys()) if (!following.has(id)) this.discoveryCues.delete(id);
    for (const key of new Set([...this.sourceLoops.keys(),...this.pendingLoops.keys()]))
      if (key.startsWith('actor:') && !active.has(key)) this.stopOriginal(key, 0.22);
  }

  playActorStep(distance, pan, chasing, hidden) {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const falloff = Math.max(0, 1 - distance / 26);
    const vol = falloff * falloff * (chasing ? 0.24 : 0.14) * (hidden ? 0.85 : 1);
    if (vol < 0.01) return;
    const o = this.ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(chasing ? 102 : 76, now);
    o.frequency.exponentialRampToValueAtTime(34, now + 0.11);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = hidden ? 240 : chasing ? 650 : 380;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(vol, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    o.connect(lp);
    lp.connect(g);
    const panner = this.ctx.createStereoPanner?.();
    if (panner) {
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(panner);
      panner.connect(this.master);
    } else g.connect(this.master);
    o.onended = () => {
      o.disconnect(); lp.disconnect(); g.disconnect();
      panner?.disconnect();
    };
    o.start(now);
    o.stop(now + 0.17);
  }

  noise(gain = 0.1) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf; src.loop = true;
    const g = this.ctx.createGain(); g.gain.value = gain;
    src.connect(g); return { src, g };
  }

  startHum() {
    const ctx = this.ctx;
    const g = ctx.createGain(); g.gain.value = 0.0;
    g.connect(this.master);
    this.humGain = g;
    for (const [f, type, amp] of [[60, 'sine', 0.06], [120, 'sawtooth', 0.035], [240, 'triangle', 0.012]]) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
      const og = ctx.createGain(); og.gain.value = amp;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
      o.connect(og); og.connect(lp); lp.connect(g); o.start();
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.13 + Math.random() * 0.2;
      const lg = ctx.createGain(); lg.gain.value = amp * 0.35;
      lfo.connect(lg); lg.connect(og.gain); lfo.start();
    }
    const n = this.noise(0.02);
    const bp = this.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3200; bp.Q.value = 0.7;
    n.src.connect(bp); bp.connect(g); n.src.start();
  }

  setLevel(style) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const target = style === 'lobby' ? 0.11 : style === 'fun' ? 0.09 : style === 'garage' ? 0.06 : 0.05;
    this.humGain.gain.cancelScheduledValues(now);
    this.humGain.gain.linearRampToValueAtTime(target, now + 1.5);
  }

  step(running, surface = 'carpet') {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    if (now - this.lastStep < (running ? 0.28 : 0.42)) return;
    this.lastStep = now;
    const clips = this.sourceCatalog?.footsteps[this.sourceLevel === 'level6' ? 'water' : 'normal'];
    if (clips?.length) { void this.playOriginal(clips[Math.floor(Math.random()*clips.length)], running ? .7 : .45); return; }
    const n = this.noise(0);
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = surface === 'concrete' ? 1400 : 520;
    bp.Q.value = surface === 'concrete' ? 1.1 : 0.8;
    const g = this.ctx.createGain();
    const vol = (running ? 0.14 : 0.075);
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(vol, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    n.src.connect(bp); bp.connect(g); g.connect(this.master);
    n.src.start(now); n.src.stop(now + 0.2);
  }

  click() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const n = this.noise(0), hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 2200;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.10, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    n.src.connect(hp); hp.connect(g); g.connect(this.master);
    n.src.start(now); n.src.stop(now + 0.06);
  }

  chime(up = true) {
    if (!this.ctx) return;
    if (up && this.sourceCatalog?.audio?.s040) { void this.playOriginal('s040', 1); return; }
    const now = this.ctx.currentTime;
    const freqs = up ? [523, 659, 784] : [784, 659, 523];
    freqs.forEach((f, i) => {
      const o = this.ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = f;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0, now + i * 0.07);
      g.gain.linearRampToValueAtTime(0.10, now + i * 0.07 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.5);
      o.connect(g); g.connect(this.master);
      o.start(now + i * 0.07); o.stop(now + i * 0.07 + 0.55);
    });
  }

  stopHeartbeat() {
    this.heartPending = false;
    const now = this.ctx?.currentTime || 0;
    if (this.heartGain && this.ctx) {
      this.heartGain.gain.cancelScheduledValues?.(now);
      this.heartGain.gain.setTargetAtTime?.(0, now, 0.06);
    }
    if (this.heartNode) {
      const node = this.heartNode;
      this.heartNode = null;
      this.heartGain = null;
      this.heartFilter = null;
      try { node.stop(now + 0.16); } catch {}
    }
  }

  // Single-instance looping heartbeat (prevents overlapping s021 one-shots).
  async updateHeartbeat(intensity = 0, { chasing = false, hidden = false, exhausted = false, dt = 0.016 } = {}) {
    if (!this.ctx || !this.enabled) return;
    const clamped = Math.max(0, Math.min(1, intensity));
    const now = this.ctx.currentTime;
    if (clamped <= 0.03 && !exhausted) {
      if (this.heartGain) this.heartGain.gain.setTargetAtTime(0, now, 0.14);
      if (this.heartNode && now - this.lastHeartUpdate > 1.2) this.stopHeartbeat();
      return;
    }
    this.lastHeartUpdate = now;
    const effective = Math.max(clamped, exhausted ? 0.34 : 0);
    const rate = chasing ? 1.25 + effective * 0.3 : 0.88 + effective * 0.35;
    const gainTarget = effective * (hidden ? 0.30 : chasing ? 0.48 : 0.36);
    const cutoff = hidden ? 360 : chasing ? 2800 : 1200;

    if (this.sourceCatalog?.audio?.s021) {
      if (this.heartNode && this.heartGain) {
        this.heartGain.gain.setTargetAtTime(gainTarget, now, 0.09);
        if (this.heartFilter) this.heartFilter.frequency.setTargetAtTime(cutoff, now, 0.12);
        this.heartNode.playbackRate?.setTargetAtTime(rate, now, 0.15);
        return;
      }
      if (this.heartPending) return;
      this.heartPending = true;
      const epoch = this.audioEpoch;
      const buffer = await this.sourceBuffer('s021');
      this.heartPending = false;
      if (!buffer || !this.enabled || epoch !== this.audioEpoch || this.heartNode) return;
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.playbackRate.value = rate;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = cutoff;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.001;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      source.onended = () => {
        source.disconnect(); filter.disconnect(); gain.disconnect();
        if (this.heartNode === source) { this.heartNode = null; this.heartGain = null; this.heartFilter = null; }
      };
      source.start();
      gain.gain.setTargetAtTime(gainTarget, this.ctx.currentTime, 0.09);
      this.heartNode = source;
      this.heartFilter = filter;
      this.heartGain = gain;
      return;
    }

    // Fallback procedural single-threaded heartbeat pulse.
    this.heartTimer -= dt;
    if (this.heartTimer <= 0) {
      this.heartTimer = Math.max(0.36, 1.15 - effective * 0.72);
      this.heart(effective * (hidden ? 0.55 : 1));
    }
  }

  updateTension(level = 0, hidden = false, exhausted = false) {
    if (!this.ctx || !this.droneGain) return;
    const now = this.ctx.currentTime;
    if (now - this.lastDroneUpdate < 0.05) return;
    this.lastDroneUpdate = now;
    const t = Math.max(0, Math.min(1, level));
    const gainTarget = this.enabled ? t * t * (hidden ? 0.09 : 0.14) : 0;
    this.droneGain.gain.setTargetAtTime(gainTarget, now, 0.14);
    if (this.droneFilter) {
      this.droneFilter.frequency.setTargetAtTime(hidden ? 95 : 110 + t * 240, now, 0.15);
    }
    if (exhausted && this.enabled && now - this.lastBreathAt > 1.75) {
      this.lastBreathAt = now;
      this.playBreath(0.085);
    }
  }

  playBreath(volume = 0.08) {
    if (!this.ctx || !this.enabled || !this.noiseBuf) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(520, now);
    bp.frequency.exponentialRampToValueAtTime(340, now + 0.55);
    bp.Q.value = 1.6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(volume, now + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    src.connect(bp); bp.connect(g); g.connect(this.master);
    src.onended = () => { src.disconnect(); bp.disconnect(); g.disconnect(); };
    src.start(now); src.stop(now + 0.65);
  }

  spotted() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    if (now - this.lastSpottedAt < 4.5) return;
    this.lastSpottedAt = now;
    for (const [f, endF, amp] of [[155, 118, 0.16], [233, 184, 0.09]]) {
      const o = this.ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f, now);
      o.frequency.exponentialRampToValueAtTime(endF, now + 0.48);
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1400, now);
      lp.frequency.exponentialRampToValueAtTime(280, now + 0.5);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0, now);
      g.gain.linearRampToValueAtTime(amp, now + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
      o.connect(lp); lp.connect(g); g.connect(this.master);
      o.onended = () => { o.disconnect(); lp.disconnect(); g.disconnect(); };
      o.start(now); o.stop(now + 0.58);
    }
  }

  denied() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(140, now);
    o.frequency.exponentialRampToValueAtTime(92, now + 0.12);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 420;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    o.connect(lp); lp.connect(g); g.connect(this.master);
    o.onended = () => { o.disconnect(); lp.disconnect(); g.disconnect(); };
    o.start(now); o.stop(now + 0.16);
  }

  heart(strength = 1) {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    for (const [t, a] of [[0, 0.16], [0.22, 0.10]]) {
      const o = this.ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(58, now + t);
      o.frequency.exponentialRampToValueAtTime(36, now + t + 0.16);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0, now + t);
      g.gain.linearRampToValueAtTime(a * strength, now + t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + t + 0.28);
      o.connect(g); g.connect(this.master);
      o.start(now + t); o.stop(now + t + 0.3);
    }
  }

  growl() {
    if (!this.ctx) return;
    if (this.sourceCatalog) return; // Chase sounds follow the actual prefab.
    const now = this.ctx.currentTime;
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(72, now); o.frequency.linearRampToValueAtTime(44, now + 0.9);
    const lfo = this.ctx.createOscillator(); lfo.frequency.value = 14;
    const lg = this.ctx.createGain(); lg.gain.value = 8; lfo.connect(lg); lg.connect(o.frequency);
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(0.12, now + 0.1);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.1);
    o.connect(lp); lp.connect(g); g.connect(this.master);
    o.start(now); o.stop(now + 1.2); lfo.start(now); lfo.stop(now + 1.2);
  }

  stinger() {
    if (!this.ctx) return;
    if (this.sourceCatalog?.audio['s006']) { void this.playOriginal('s006', 1); return; }
    const now = this.ctx.currentTime;
    const n = this.noise(0);
    const bp = this.ctx.createBiquadFilter(); bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1800, now); bp.frequency.exponentialRampToValueAtTime(200, now + 0.8);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.4, now); g.gain.exponentialRampToValueAtTime(0.001, now + 1.1);
    n.src.connect(bp); bp.connect(g); g.connect(this.master);
    n.src.start(now); n.src.stop(now + 1.2);
    const o = this.ctx.createOscillator(); o.type = 'square';
    o.frequency.setValueAtTime(180, now); o.frequency.exponentialRampToValueAtTime(40, now + 0.7);
    const og = this.ctx.createGain(); og.gain.setValueAtTime(0.16, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
    o.connect(og); og.connect(this.master); o.start(now); o.stop(now + 0.9);
  }

  pop() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const n = this.noise(0);
    const bp = this.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 2;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    n.src.connect(bp); bp.connect(g); g.connect(this.master);
    n.src.start(now); n.src.stop(now + 0.14);
  }

  portal() {
    if (!this.ctx) return;
    if (this.sourceCatalog) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < 4; i++) {
      const o = this.ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(220 + i * 55, now);
      o.frequency.exponentialRampToValueAtTime(880 + i * 110, now + 1.2);
      const g = this.ctx.createGain(); g.gain.setValueAtTime(0, now);
      g.gain.linearRampToValueAtTime(0.05, now + 0.2);
      g.gain.exponentialRampToValueAtTime(0.001, now + 1.4);
      o.connect(g); g.connect(this.master);
      o.start(now + i * 0.05); o.stop(now + 1.5);
    }
  }

  setEnabled(v) {
    this.enabled = v;
    if (this.master) this.master.gain.value = v ? 0.9 : 0;
    if (v) this.resume();
  }
}
