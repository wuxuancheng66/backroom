// Runs only after the player explicitly enables voice. 16 kHz mono PCM is a
// small room-only fallback when direct WebRTC cannot cross the peers' NATs.
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super(); this.phase = 0; this.sum = 0; this.count = 0;
    this.samples = new Int16Array(320); this.offset = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const value of input) {
      this.sum += value; this.count++; this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.samples[this.offset++] = Math.round(Math.max(-1,Math.min(1,this.sum/this.count))*32767);
      this.sum = 0; this.count = 0;
      if (this.offset === this.samples.length) {
        this.port.postMessage(this.samples.buffer, [this.samples.buffer]);
        this.samples = new Int16Array(320); this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('backroom-voice-capture', VoiceCapture);
