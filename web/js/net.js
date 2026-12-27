// Room transport. A connection is ready only after the server assigns an identity.
export class Net {
  constructor() {
    this.handlers = new Map();
    this.connected = false;
    this.id = null;
    this.connecting = null;
  }

  connect() {
    if (this.connected) return Promise.resolve(this);
    if (this.connecting) return this.connecting;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    this.connecting = new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connecting = null;
        error ? reject(error) : resolve(this);
      };
      const timer = setTimeout(() => {
        finish(new Error('connection timeout'));
        ws.close();
      }, 8000);
      ws.onerror = () => finish(new Error('cannot reach server'));
      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (!message || typeof message.t !== 'string') return;
        if (message.t === 'hello') {
          this.id = message.id;
          this.connected = true;
          finish();
        }
        this.emit(message.t, message);
      };
      ws.onclose = () => {
        finish(new Error('connection closed'));
        if (this.ws !== ws) return;
        this.connected = false;
        this.id = null;
        this.emit('__close', {});
      };
    });
    return this.connecting;
  }

  emit(type, message) {
    for (const handler of this.handlers.get(type) || []) handler(message);
  }

  on(type, handler) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(handler);
    return this;
  }

  send(message) {
    if (!this.connected || this.ws?.readyState !== 1) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  createRoom(name, levelIndex = 0) { return this.send({ t: 'create', name, levelIndex }); }
  joinRoom(code, name) { return this.send({ t: 'join', code, name }); }
  start(seed) { return this.send({ t: 'start', seed }); }
  ready(revision) { return this.send({ t: 'ready', revision }); }
  state(state) { return this.send({ t: 'state', ...state }); }
  interact(revision, action = {}) { return this.send({ ...action, t: 'interact', revision }); }
  chat(text) { return this.send({ t: 'chat', text }); }
  leave() { return this.send({ t: 'leave' }); }
  rtc(to, data) { return this.send({ t: 'rtc', to, data }); }
  voice(pcm) { return this.ws?.bufferedAmount < 65536 && this.send({ t: 'voice', pcm }); }
}
