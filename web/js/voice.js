// Proximity voice over WebRTC. Each incoming stream has one distance-controlled audio path.
export class Voice {
  constructor(net) {
    this.net = net;
    this.peers = new Map();
    this.stream = null;
    this.on = false;
    this.ctx = null;
    this.epoch = 0;
    this.micLevel = 0;
    this._relayBytes = new Uint8Array(640);
    this._relaySamples = new Int16Array(this._relayBytes.buffer);
    net.on('rtc', (message) => this.onSignal(message.from, message.data));
    net.on('voice', (message) => this.onRelay(message.from, message.pcm));
  }

  async enable() {
    if (this.on) return true;
    const epoch = ++this.epoch;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false,
      });
      if (epoch !== this.epoch) {
        for (const track of stream.getTracks()) track.stop();
        return false;
      }
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      await this.ctx.resume();
      this.stream = stream;
      this.on = true;
      // The game's HTTPS/WSS link also carries audio when a direct peer path
      // is unavailable. No TURN account or open inbound UDP port is needed.
      try {
        await this.ctx.audioWorklet.addModule('/js/voice-capture.js');
        if (epoch !== this.epoch) return false;
        this.captureSource = this.ctx.createMediaStreamSource(stream);
        this.capture = new AudioWorkletNode(this.ctx, 'backroom-voice-capture');
        this.capture.port.onmessage = ({data}) => {
          if (!this.on || epoch !== this.epoch) return;
          const samples = new Int16Array(data);
          let sumSq = 0;
          for (let i = 0; i < samples.length; i++) {
            const v = samples[i] / 32768;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / Math.max(1, samples.length));
          const level = Math.min(1, rms * 4.5);
          this.micLevel = level > this.micLevel ? level : this.micLevel * 0.72 + level * 0.28;
          const bytes = new Uint8Array(data);
          let bin = '';
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
          this.net.voice(btoa(bin));
        };
        this.captureMute = this.ctx.createGain(); this.captureMute.gain.value = 0;
        this.captureSource.connect(this.capture); this.capture.connect(this.captureMute); this.captureMute.connect(this.ctx.destination);
      } catch (error) { console.warn('Voice relay unavailable:', error.message); }
      return this.on && epoch === this.epoch;
    } catch {
      if (stream) for (const track of stream.getTracks()) track.stop();
      this.ctx?.close()?.catch?.(() => {});
      this.ctx = null;
      return false;
    }
  }

  disable() {
    this.epoch++;
    this.on = false;
    this.micLevel = 0;
    if (this.capture) { this.capture.port.onmessage = null; this.capture.disconnect(); }
    this.captureSource?.disconnect(); this.captureMute?.disconnect();
    this.capture = this.captureSource = this.captureMute = null;
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    if (this.stream) for (const track of this.stream.getTracks()) track.stop();
    this.stream = null;
    this.ctx?.close()?.catch?.(() => {});
    this.ctx = null;
  }

  peerFor(id) {
    if (this.peers.has(id)) return this.peers.get(id);
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    const entry = { pc, id, gain: null, source: null, makingOffer: false, ignoreOffer: false, ice: [] };
    this.peers.set(id, entry);
    if (this.stream) for (const track of this.stream.getTracks()) pc.addTrack(track, this.stream);
    pc.onicecandidate = (event) => { if (event.candidate && this.on) this.net.rtc(id, { ice: event.candidate }); };
    pc.ontrack = (event) => {
      if (!this.on || !this.ctx || !event.streams[0] || entry.source) return;
      entry.source = this.ctx.createMediaStreamSource(event.streams[0]);
      entry.gain = this.ctx.createGain();
      entry.gain.gain.value = 0;
      entry.panner = this.ctx.createStereoPanner?.() || null;
      entry.source.connect(entry.gain);
      if (entry.panner) {
        entry.gain.connect(entry.panner);
        entry.panner.connect(this.ctx.destination);
      } else entry.gain.connect(this.ctx.destination);
    };
    return entry;
  }

  onRelay(from, pcm) {
    if (!this.on || !this.ctx || from === this.net.id || typeof pcm !== 'string') return;
    const peer = this.peerFor(from);
    // Never play a second copy while the direct WebRTC audio path works.
    if (peer.pc.connectionState === 'connected' && peer.source) return;
    const raw = atob(pcm);
    if (raw.length !== 640) return;
    const bytes = this._relayBytes, samples = this._relaySamples;
    for (let i = 0; i < 640; i++) bytes[i] = raw.charCodeAt(i);
    const buffer = this.ctx.createBuffer(1, samples.length, 16000), channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    if (!peer.relayGain) {
      peer.relayGain = this.ctx.createGain();
      peer.relayGain.gain.value = 0;
      peer.relayPanner = this.ctx.createStereoPanner?.() || null;
      if (peer.relayPanner) {
        peer.relayGain.connect(peer.relayPanner);
        peer.relayPanner.connect(this.ctx.destination);
      } else peer.relayGain.connect(this.ctx.destination);
    }
    const source = this.ctx.createBufferSource(); source.buffer = buffer; source.connect(peer.relayGain);
    const now = this.ctx.currentTime;
    const start = Math.max(now+.025, Math.min(peer.relayEnd || 0, now+.25));
    peer.relayEnd = start + buffer.duration;
    source.onended = () => source.disconnect(); source.start(start);
  }

  async offerTo(id) {
    if (!this.on || id === this.net.id) return;
    const entry = this.peerFor(id);
    const { pc } = entry;
    if (entry.makingOffer || pc.signalingState !== 'stable') return;
    try {
      entry.makingOffer = true;
      await pc.setLocalDescription(await pc.createOffer());
      if (this.on) this.net.rtc(id, { sdp: pc.localDescription });
    } catch {} finally { entry.makingOffer = false; }
  }

  async onSignal(from, data) {
    if (!this.on || !data || from === this.net.id) return;
    const entry = this.peerFor(from), { pc } = entry;
    try {
      if (data.sdp) {
        const collision = data.sdp.type === 'offer' && (entry.makingOffer || pc.signalingState !== 'stable');
        const polite = Number(this.net.id) > Number(from);
        entry.ignoreOffer = collision && !polite;
        if (entry.ignoreOffer) return;
        if (collision && pc.signalingState !== 'stable') await pc.setLocalDescription({ type: 'rollback' });
        await pc.setRemoteDescription(data.sdp);
        for (const ice of entry.ice.splice(0)) await pc.addIceCandidate(ice);
        if (data.sdp.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer());
          if (this.on) this.net.rtc(from, { sdp: pc.localDescription });
        }
      } else if (data.ice && !entry.ignoreOffer) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.ice);
        else entry.ice.push(data.ice);
      }
    } catch {}
  }

  closePeer(id) {
    const entry = this.peers.get(id);
    if (!entry) return;
    this.peers.delete(id);
    entry.source?.disconnect();
    entry.gain?.disconnect();
    entry.panner?.disconnect();
    entry.relayGain?.disconnect();
    entry.relayPanner?.disconnect();
    entry.pc.close();
  }

  tick(positions, selfPos, selfYaw = 0) {
    if (!this.on || !this.ctx) return;
    const cosY = Math.cos(selfYaw), sinY = Math.sin(selfYaw);
    for (const [id, peer] of this.peers) {
      const position = positions.get(id);
      const dx = position && Number.isFinite(position.x) ? position.x - selfPos.x : 0;
      const dz = position && Number.isFinite(position.z) ? position.z - selfPos.z : 0;
      const dy = position ? (position.y || 0) - (selfPos.y || 0) : 0;
      const distance = position ? (Number.isFinite(position.x) && Number.isFinite(position.z)
        ? Math.hypot(dx, dz, dy) : 0) : Infinity;
      const attenuation = Math.max(0, 1 - distance / 20);
      const targetGain = Math.min(1, attenuation * attenuation * 1.6);
      const pan = Math.max(-1, Math.min(1, (dx * cosY - dz * sinY) / Math.max(1, Math.hypot(dx, dz))));
      for (const gain of [peer.gain, peer.relayGain]) gain?.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.08);
      for (const panner of [peer.panner, peer.relayPanner]) panner?.pan.setTargetAtTime(pan, this.ctx.currentTime, 0.08);
    }
  }

  removePeer(id) { this.closePeer(id); }
}
