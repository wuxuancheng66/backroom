import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { EventEmitter } from 'node:events';
import { createGameServer } from '../server.mjs';
import { LEVELS, canOccupy } from '../shared/levelgen.js';

const memoryTransport = process.env.TEST_TRANSPORT === 'memory';

function fixture(index) {
  const cols = 30, rows = 30, cell = 1, x0 = -100, z0 = -50;
  const grid = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (!r || !c || r === rows - 1 || c === cols - 1 || c === 10 && r >= 4 && r <= 9) grid[r * cols + c] = 1;
  const spawn = { x: -94.5, z: -44.5 }, exit = { x: -76.5, z: -26.5 };
  const fuses = index === 3 ? [{ c: 5, r: 6, x: -94.5, z: -43.9 }, { c: 6, r: 5, x: -93.9, z: -44.5 }, { c: 6, r: 6, x: -93.9, z: -43.9 }] : [];
  const level = { def: LEVELS[index], level: index, cols, rows, cell, x0, z0, grid, navigationGrid: grid,
    isWall: (c, r) => c < 0 || r < 0 || c >= cols || r >= rows ? 1 : grid[r * cols + c],
    isNavigable: (c, r) => c > 0 && r > 0 && c < cols - 1 && r < rows - 1 && !grid[r * cols + c],
    openCells: [...grid.keys()].filter(i => !grid[i]), spawn, exit, fuses,
    objective: { required: index === 3 ? 4 : 0, initialInserted: index === 3 ? 1 : 0, collectibleTotal: fuses.length },
    fuseBox: index === 3 ? { x: -86.5, z: -44.5 } : null };
  const puzzle = LEVELS[index].file === 'level8' ? { type: 'passcode', terminal: { ...spawn, go: 58 }, notes: [0,1,2].map(i => ({ index: i, x: spawn.x + i * 4, y: 0, z: spawn.z + 3 })) } : undefined;
  return { level, meta: { puzzle }, assetBase: `/rebuilt/${LEVELS[index].file}` };
}

class Peer {
  constructor(ws) {
    this.ws = ws; this.messages = []; this.waiters = [];
    ws.on('message', raw => { const m = JSON.parse(raw); this.messages.push(m); for (const fn of [...this.waiters]) fn(m); });
  }
  send(message) { this.ws.send(JSON.stringify(message)); }
  wait(type, predicate = () => true) {
    const existing = this.messages.find(m => m.t === type && predicate(m));
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error(`未收到 ${type}`)); }, 3000);
      const cleanup = () => { clearTimeout(timer); this.waiters = this.waiters.filter(f => f !== listener); };
      const listener = m => { if (m.t === type && predicate(m)) { cleanup(); resolve(m); } };
      this.waiters.push(listener);
    });
  }
}

async function setup(t, levelIndex = 0) {
  let now = 10000;
  const actorCatalog = { scenes: Object.fromEntries(LEVELS.map(d => [d.file, { actors: [{ prefab: 'regression' }] }])) };
  const app = createGameServer({ levelLoader: fixture, actorCatalog, now: () => now, tickMs: 1_000_000, quiet: true });
  const port = memoryTransport ? null : await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const connect = async () => {
    let peer;
    if (memoryTransport) {
      const client = new EventEmitter(), socket = new EventEmitter();
      socket.readyState = 1; socket.bufferedAmount = 0;
      socket.send = raw => client.emit('message', raw);
      client.send = raw => socket.emit('message', raw);
      peer = new Peer(client);
      app.wss.emit('connection', socket);
    } else peer = new Peer(new WebSocket(`ws://127.0.0.1:${port}/ws`));
    peer.id = (await peer.wait('hello')).id; return peer;
  };
  const host = await connect(); host.send({ t: 'create', name: '房主甲', levelIndex });
  const joined = await host.wait('joined');
  const room = app.rooms.get(joined.code);
  const advance = ms => { now += ms; app.tickRoom(room); };
  const start = async peers => {
    host.send({ t: 'start', seed: 'REGRESSION' });
    const m = await host.wait('level');
    for (const peer of peers) peer.send({ t: 'ready', revision: m.revision });
    await host.wait('run', x => x.revision === m.revision);
    return m;
  };
  return { app, port, host, room, connect, advance, start };
}

test('四人房间按房间号加入，姓名不同；全员载入后同点出生', async t => {
  const { host, room, connect, advance } = await setup(t);
  const guest = await connect(); guest.send({ t: 'join', code: room.code, name: '另一位玩家' }); await guest.wait('joined');
  host.send({ t: 'start' }); const level = await host.wait('level');
  assert.equal(room.state, 'loading');
  host.send({ t: 'state', revision: level.revision, x: 100, z: 100, yaw: 0, st: 2 });
  host.send({ t: 'ready', revision: level.revision });
  // 用协议回执作屏障，验证尚未就绪者确实阻止开局。
  host.send({ t: 'chat', text: 'loaded' }); await host.wait('chat');
  assert.equal(room.state, 'loading');
  guest.send({ t: 'ready', revision: level.revision }); await guest.wait('run');
  advance(66);
  const positions = [...room.players.values()].map(p => [p.x, p.z]);
  assert.deepEqual(positions, Array(2).fill([level.spawn.x, level.spawn.z]));
  assert.ok([...room.players.values()].every(p => p.alive && canOccupy(room.level, p.x, p.z)));
});

test('合成语音帧只转发同房队友，拒绝坏帧并限制速率', async t => {
  const {host,connect,room}=await setup(t),guest=await connect(),outsider=await connect();
  guest.send({t:'join',code:room.code,name:'语音接收测试'});await guest.wait('joined');
  outsider.send({t:'create',name:'其他房间'});await outsider.wait('joined');
  const pcm=Buffer.alloc(640).toString('base64');
  host.send({t:'voice',pcm:'bad'});host.send({t:'voice',pcm});
  const frame=await guest.wait('voice');assert.equal(frame.from,host.id);assert.equal(frame.pcm,pcm);
  for(let i=0;i<80;i++)host.send({t:'voice',pcm});
  host.send({t:'chat',text:'voice-barrier'});await guest.wait('chat');
  assert.equal(guest.messages.filter(m=>m.t==='voice').length,75);
  assert.equal(outsider.messages.filter(m=>m.t==='voice').length,0);
});

test('迟加入在当前合法出生点，不能从世界原点发状态；房主离开自动移交', async t => {
  const { host, room, connect, start } = await setup(t);
  const level = await start([host]);
  const guest = await connect(); guest.send({ t: 'join', code: room.code, name: '迟加入' });
  await guest.wait('level');
  const p = room.players.get(guest.id);
  assert.equal(p.x, level.spawn.x); assert.equal(p.z, level.spawn.z); assert.equal(p.alive, false);
  guest.send({ t: 'state', revision: level.revision, x: 0, z: 0, yaw: 0, st: 1 });
  guest.send({ t: 'ready', revision: level.revision }); await guest.wait('run');
  assert.equal(p.x, level.spawn.x);
  host.send({ t: 'leave' }); await guest.wait('lobby', m => m.hostId === guest.id);
  assert.equal(room.hostId, guest.id);
});

test('大坐标传送、穿墙与旧关卡消息不会污染权威位置', async t => {
  const { host, room, start, advance } = await setup(t);
  const level = await start([host]), p = room.players.get(host.id);
  host.send({ t: 'state', revision: level.revision - 1, x: 0, z: 0, yaw: 0, st: 2 });
  host.send({ t: 'chat', text: 'barrier' }); await host.wait('chat');
  assert.equal(p.x, level.spawn.x);
  host.send({ t: 'state', revision: level.revision, x: 1e9, z: 1e9, yaw: 0, st: 2 });
  await host.wait('correction'); assert.ok(Math.hypot(p.x - level.spawn.x, p.z - level.spawn.z) < 0.5);
  p.x = -90.4; p.z = -44.5; advance(700);
  host.send({ t: 'state', revision: level.revision, x: -88, z: -44.5, yaw: 0, st: 2 });
  await host.wait('correction', m => m.x < -90);
  assert.ok(p.x < -90.25); assert.ok(canOccupy(room.level, p.x, p.z));
});

test('原版Fun四槽已插一支：世界坐标拾取三支，在电闸插入才开出口', async t => {
  const { host, room, start } = await setup(t, 3);
  const level = await start([host]);
  assert.equal(level.fuses.length, 3); assert.equal(level.objective.required, 4); assert.equal(level.inserted, 1); assert.equal(room.exitOpen, false);
  for (let i = 1; i <= 3; i++) { host.send({ t: 'interact', revision: level.revision }); await host.wait('fx', m => m.kind === 'fuse' && m.taken === i); }
  assert.equal(room.exitOpen, false); assert.equal(room.players.get(host.id).fuseCount, 3);
  room.players.get(host.id).x = room.fusebox.x;
  room.players.get(host.id).z = room.fusebox.z;
  host.send({ t: 'interact', revision: level.revision }); await host.wait('fx', m => m.kind === 'exitOpen');
  assert.equal(room.inserted, 4); assert.equal(room.exitOpen, true);
});

test('断线只返还该玩家携带物，不回收已插入或队友道具', async t => {
  const { host, room, connect, start } = await setup(t, 3);
  const guest = await connect(); guest.send({ t: 'join', code: room.code }); await guest.wait('joined');
  const level = await start([host, guest]);
  host.send({ t: 'interact', revision: level.revision }); await host.wait('fx', m => m.kind === 'fuse');
  const first = room.fuses.find(f => f.owner === host.id); assert.ok(first);
  guest.send({ t: 'interact', revision: level.revision }); await guest.wait('fx', m => m.kind === 'fuse' && m.by === guest.id);
  host.send({ t: 'leave' }); await guest.wait('lobby', m => m.hostId === guest.id);
  assert.equal(first.taken, false);
  assert.equal(room.fuses.filter(f => f.owner === guest.id && f.taken).length, 1);
});

test('怪物接触后不能继续走；五秒后复活到服务端出生点', async t => {
  const { host, room, start, advance } = await setup(t);
  const level = await start([host]), p = room.players.get(host.id);
  room.entity.x = p.x; room.entity.z = p.z; room.entity.spawnAt = 0; room.entity.pathAge = 999;
  advance(3000); await host.wait('fx', m => m.kind === 'death');
  assert.equal(p.alive, false);
  const deathPosition = [p.x, p.z];
  host.send({ t: 'state', revision: level.revision, x: -92, z: -42, yaw: 0, st: 2 });
  host.send({ t: 'chat', text: 'dead-barrier' }); await host.wait('chat');
  assert.deepEqual([p.x, p.z], deathPosition);
  room.entity.spawnAt = Infinity; advance(5000);
  const revived = await host.wait('fx', m => m.kind === 'respawn');
  assert.deepEqual(revived.spawn, level.spawn); assert.equal(p.alive, true); assert.equal(p.x, level.spawn.x);
});

test('恶意或损坏HTTP/WS输入不崩服；地图名与资源路径一一对应', async t => {
  const { app, host, port, room, start } = await setup(t, LEVELS.findIndex(d => d.file === 'level8'));
  const base = `http://127.0.0.1:${port}`;
  const status = async url => {
    if (!memoryTransport) return (await fetch(base + url)).status;
    return new Promise(resolve => {
      let code;
      app.server.emit('request', { url, method: 'GET' }, { writeHead(value) { code = value; }, end() { resolve(code); } });
    });
  };
  assert.equal(await status('/%ZZ'), 400);
  assert.equal(await status('/shared/%2e%2e%2fserver.mjs'), 403);
  host.ws.send('null'); host.ws.send('[]'); host.ws.send('{');
  const m = await start([host]); assert.equal(m.assetBase, '/rebuilt/level8'); assert.equal(m.def.file, 'level8');
  assert.equal(await status('/health'), 200); assert.equal(room.state, 'playing');
});

test('四人上限与房主开始权限在服务端生效', async t => {
  const { host, room, connect } = await setup(t);
  const guests = [];
  for (let i = 0; i < 3; i++) {
    const peer = await connect(); peer.send({ t: 'join', code: room.code, name: `同名也可${i}` });
    await peer.wait('joined'); guests.push(peer);
  }
  const extra = await connect(); extra.send({ t: 'join', code: room.code });
  await extra.wait('error', m => m.msg.includes('已满'));
  assert.equal(room.players.size, 4);
  guests[0].send({ t: 'start' }); await guests[0].wait('error', m => m.msg.includes('房主'));
  assert.equal(room.state, 'lobby');
  host.send({ t: 'start' }); assert.equal((await host.wait('level')).revision, 1);
});

test('原规则要求全员到出口；切图递增revision并重新等待所有人载入', async t => {
  const { host, room, connect, start, advance } = await setup(t);
  const guest = await connect(); guest.send({ t: 'join', code: room.code }); await guest.wait('joined');
  const level = await start([host, guest]);
  Object.assign(room.players.get(host.id), room.level.exit);
  advance(66); assert.equal(room.revision, level.revision); assert.equal(room.exitWaiting, 1);
  Object.assign(room.players.get(guest.id), room.level.exit);
  advance(66); const next = await host.wait('level', m => m.revision > level.revision);
  assert.equal(next.levelIndex, 1); assert.equal(room.state, 'loading');
  host.send({ t: 'ready', revision: level.revision });
  host.send({ t: 'chat', text: 'old-ready' }); await host.wait('chat');
  assert.equal(room.players.get(host.id).readyRevision, null);
  host.send({ t: 'ready', revision: next.revision }); guest.send({ t: 'ready', revision: next.revision });
  await host.wait('run', m => m.revision === next.revision);
  assert.equal(room.state, 'playing');
});

test('原门开闭同步碰撞；关门不能把玩家夹进阻挡体', async t => {
  const { host, room, start, advance } = await setup(t);
  const level = await start([host]);
  const door = { id: 39, x: -94.5, z: -42.5, open: false, canClose: true, bounds: [{ min: [-95.5, 0, -42.6], max: [-93.5, 2, -42.4], trigger: false }] };
  room.level.dynamicDoors = [door];
  assert.equal(canOccupy(room.level, door.x, door.z), false);
  host.send({ t: 'interact', revision: level.revision }); await host.wait('fx', m => m.kind === 'door' && m.open);
  assert.equal(canOccupy(room.level, door.x, door.z), true);
  Object.assign(room.players.get(host.id), { x: door.x, z: door.z });
  host.send({ t: 'interact', revision: level.revision }); host.send({ t: 'chat', text: 'inside' }); await host.wait('chat');
  assert.equal(door.open, true);
  Object.assign(room.players.get(host.id), level.spawn);
  host.send({ t: 'interact', revision: level.revision }); await host.wait('fx', m => m.kind === 'door' && !m.open);
  advance(66); assert.equal(door.open, false);
  const snap = await host.wait('snap', m => m.doors?.some(d => d.id === 39 && !d.open));
  assert.equal(snap.doors[0].id, 39);
});

test('The End 保留三位纸条密码谜题，不再靠近控制器坐标就通关', async t => {
  const index = LEVELS.findIndex(def => def.file === 'level8');
  const { host, room, start, advance } = await setup(t, index);
  const level = await start([host]);
  assert.equal(room.exitOpen, false, '密码验证成功之前不能把终关当作步入式出口');
  assert.equal(level.puzzle.type, 'passcode');
  assert.match(room.passcode, /^[1-9]\d{2}$/);
  assert.ok(Number(room.passcode) < 999);
  Object.assign(room.players.get(host.id), room.level.exit);
  advance(66); assert.equal(room.levelIndex, index, '未验证密码不能自动切图');
  Object.assign(room.players.get(host.id), room.puzzle.terminal);
  host.send({ t: 'interact', revision: level.revision }); await host.wait('puzzle', m => m.kind === 'keypad');
  host.send({ t: 'interact', action: 'code', value: '000', revision: level.revision });
  await host.wait('codeResult', m => m.ok === false); assert.equal(room.levelIndex, index);
  host.send({ t: 'interact', action: 'code', value: room.passcode, revision: level.revision });
  await host.wait('codeResult', m => m.ok === true);
  await host.wait('level', m => m.revision > level.revision);
  assert.equal(room.levelIndex, index + 1);
});

test('correction 回传 seq；声源与语音 RMS 门限及死亡静默隔离', async t => {
  const { host, room, start, advance } = await setup(t);
  const level = await start([host]), p = room.players.get(host.id);
  host.send({ t: 'state', revision: level.revision, seq: 77, x: 1e6, z: 1e6, yaw: 0, st: 2, torch: 1 });
  const corr = await host.wait('correction');
  assert.equal(corr.seq, 77);
  // Silent PCM buffer produces zero noise in snapshot
  const silent = Buffer.alloc(640).toString('base64');
  host.send({ t: 'voice', pcm: silent });
  host.send({ t: 'chat', text: 'voice-silent-barrier' });
  await host.wait('chat', m => m.text === 'voice-silent-barrier');
  advance(66);
  let snap = await host.wait('snap', m => m.players.find(pl => pl.id === host.id)?.torch === 1);
  assert.equal(snap.players.find(pl => pl.id === host.id).noise, 0);
  // Loud PCM buffer raises noise level while alive
  const loudBuf = Buffer.alloc(640);
  for (let i = 0; i < 320; i++) loudBuf.writeInt16LE(i % 2 ? 12000 : -12000, i * 2);
  host.send({ t: 'voice', pcm: loudBuf.toString('base64') });
  host.send({ t: 'chat', text: 'voice-loud-barrier' });
  await host.wait('chat', m => m.text === 'voice-loud-barrier');
  advance(66);
  snap = await host.wait('snap', m => (m.players.find(pl => pl.id === host.id)?.noise ?? 0) > 0.3);
  assert.ok(snap.players.find(pl => pl.id === host.id).noise > 0.3);
  assert.equal(snap.players.find(pl => pl.id === host.id).torch, 1);
  // Dead players do not emit monster-attracting voice noise
  p.alive = false; p.deathAt = room.lastTick; p.noisePeak = 0; p.noiseAt = 0;
  host.send({ t: 'voice', pcm: loudBuf.toString('base64') });
  host.send({ t: 'chat', text: 'voice-dead-barrier' });
  await host.wait('chat', m => m.text === 'voice-dead-barrier');
  advance(66);
  snap = await host.wait('snap', m => m.players.find(pl => pl.id === host.id)?.alive === 0);
  assert.equal(snap.players.find(pl => pl.id === host.id).noise, 0);
});

test('资源gzip传输保持内容一致，ETag按编码区分并正确返回304', async t => {
  if (memoryTransport) return t.skip('此项需要真实HTTP传输；test:network验证');
  const { port } = await setup(t);
  const url = `http://127.0.0.1:${port}/shared/levelgen.js`;
  const compressed = await fetch(url, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.equal(compressed.headers.get('vary'), 'Accept-Encoding');
  const gzipTag = compressed.headers.get('etag');
  const text = await compressed.text();
  const plain = await fetch(url, { headers: { 'accept-encoding': 'identity' } });
  assert.notEqual(plain.headers.get('etag'), gzipTag);
  assert.equal(await plain.text(), text, '浏览器透明解压后的数据必须等同原资源');
  const cached = await fetch(url, { headers: { 'accept-encoding': 'gzip', 'if-none-match': gzipTag } });
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), '');
});
