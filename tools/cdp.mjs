// Minimal CDP driver: node cdp.mjs <cmd> ...
const PORT = process.env.CDP_PORT || 9333;
const base = `http://127.0.0.1:${PORT}`;

async function j(path, opts) {
  const r = await fetch(base + path, opts);
  const t = await r.text();
  try { return JSON.parse(t); } catch { return t; }
}

export async function newTab(url) {
  const r = await j(`/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  return r;
}

export class Conn {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 0; this.pending = new Map(); this.events = []; }
  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) { const {res, rej} = this.pending.get(msg.id); this.pending.delete(msg.id); msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result); }
      else this.events.push(msg);
    };
    return this;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, {res, rej});
      this.ws.send(JSON.stringify({id, method, params}));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, 60000);
    });
  }
  async eval(expr, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) return { error: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '') };
    return r.result?.value;
  }
  async sleep(ms) { await new Promise(r => setTimeout(r, ms)); }
  close() { try { this.ws.close(); } catch {} }
}

export async function connectTab(urlIncludes) {
  const list = await j('/json/list');
  const t = list.find(x => x.type === 'page' && (!urlIncludes || x.url.includes(urlIncludes))) || list.find(x => x.type === 'page');
  if (!t) throw new Error('no page target');
  const c = await new Conn(t.webSocketDebuggerUrl).open();
  await c.send('Page.enable').catch(()=>{});
  await c.send('Runtime.enable').catch(()=>{});
  return { conn: c, target: t, list };
}
