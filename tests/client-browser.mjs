// Browser smoke test against a running local test server and Chrome's CDP port.
// Uses an isolated incognito context; existing browser tabs are untouched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Conn } from '../tools/cdp.mjs';
const origin = process.env.GAME_ORIGIN || 'http://127.0.0.1:8788';
const cdp = process.env.CDP_ORIGIN || 'http://127.0.0.1:9333';
const version = await (await fetch(`${cdp}/json/version`, { signal: AbortSignal.timeout(5000) })).json();
const browser = await new Conn(version.webSocketDebuggerUrl).open();
const { browserContextId } = await browser.send('Target.createBrowserContext');
const pages = [], exceptions = [];
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
async function wait(page, expression, label, timeout = Number(process.env.LOAD_TIMEOUT_MS || 120000)) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await page.eval(expression);
    if (value && !value.error) return value;
    await delay(150);
  }
  throw new Error(`Timeout ${label}: ${JSON.stringify({page:await page.eval("({state:window.__game?.state,toast:document.querySelector('#toast')?.textContent,load:document.querySelector('#descend-name')?.textContent})"),pending:[...(page.assetRequests?.values()||[])].slice(0,8),failures:page.assetFailures})}`);
}
async function page(url=origin) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId, background: true });
  const list = await (await fetch(`${cdp}/json/list`)).json();
  const target = list.find(target => target.id === targetId);
  const connection = await new Conn(target.webSocketDebuggerUrl).open();
  pages.push(connection);
  await connection.send('Page.enable');
  await connection.send('Runtime.enable');
  await connection.send('Network.enable');connection.assetRequests=new Map();connection.assetFailures=[];
  await connection.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  connection.ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if(message.method==='Network.requestWillBeSent')connection.assetRequests.set(message.params.requestId,message.params.request.url);
    if(message.method==='Network.loadingFinished'||message.method==='Network.loadingFailed')connection.assetRequests.delete(message.params.requestId);
    if(message.method==='Network.loadingFailed'&&!message.params.canceled)connection.assetFailures.push(message.params.errorText);
    if(message.method==='Network.responseReceived'&&message.params.response.status>=400)connection.assetFailures.push({status:message.params.response.status,url:message.params.response.url});
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  });
  await connection.send('Page.navigate', { url });
  await wait(connection, '!!window.__game && !!window.__net', 'boot');
  return connection;
}
try {
  const host = await page();
  await host.eval("document.querySelector('#name-input').value='Alpha';document.querySelectorAll('.level-card')[0].click();document.querySelector('#btn-create').click();1");
  const code = await wait(host, "document.querySelector('#room-code').textContent !== '----' && document.querySelector('#room-code').textContent", 'room');
  const guest = await page(origin+'/?room='+code);
  await wait(guest,`!document.querySelector('#mode-panel').classList.contains('hidden') && document.querySelector('#code-input').value===${JSON.stringify(code)}`,'invite opens multiplayer panel');
  await guest.eval(`document.querySelector('#name-input').value='DifferentName';document.querySelector('#btn-join').click();1`);
  await wait(guest, "__net.id && document.querySelectorAll('.slot.filled').length===2", 'guest joined');
  const teammates=[host,guest];
  for(let i=2;i<Number(process.env.PLAYERS||2);i++) {
    const teammate=await page();
    await teammate.eval(`document.querySelector('#name-input').value='Player${i+1}';document.querySelector('#code-input').value=${JSON.stringify(code)};document.querySelector('#btn-join').click();1`);
    await wait(teammate,`document.querySelectorAll('.slot.filled').length===${i+1}`,'additional teammate');
    teammates.push(teammate);
  }
  await host.eval("document.querySelector('#btn-start').click();1");
  await Promise.all(teammates.map((teammate,i)=>wait(teammate,"__game.state==='playing'",'player '+(i+1)+' run')));
  const state = async page => page.eval('({pos:[__game.pos.x,__game.pos.z],index:__game.levelIndex,revision:__game.revision,meshes:__game.levelGroup.children.length,source:__game.levelGroup.userData.source,lights:__game.panelLights.length,exit:__game.levelBuilt.exitGroup.visible,sends:__stateSends})');
  const a = await state(host), b = await state(guest);
  assert.equal(a.source, 'batch-v3');
  assert.equal(a.index, 0); assert.equal(b.index, 0);
  assert.equal(a.revision, b.revision);
  for(const teammate of teammates.slice(2)) {
    const current=await state(teammate);assert.equal(current.revision,a.revision);
    assert.ok(Math.hypot(current.pos[0]-a.pos[0],current.pos[1]-a.pos[1])<.1);
  }
  assert.ok(Math.hypot(a.pos[0]-b.pos[0],a.pos[1]-b.pos[1])<0.1, 'everyone shares the authoritative spawn');
  assert.equal(a.lights, 0); assert.equal(a.exit, true);
  assert.equal(await host.eval(`(()=>{let meshes=0;for(const remote of __game.remotes.values())remote.group.traverse(o=>{if(o.isMesh)meshes++});return meshes>=4})()`),true,'teammates use actual nonempty original Hazmat meshes');
  const sourceAudio = await host.eval(`(async()=>{
    __game.audio.init();__game.audio.master.gain.value=0;
    __game.audio.setSourceLevel('level1',__game.actorLibrary.catalog);
    const name=__game.actorLibrary.catalog.footsteps.normal[0],buffer=await __game.audio.sourceBuffer(name);
    return {name,duration:buffer?.duration};
  })()`);
  assert.ok(sourceAudio.duration>0,'original footsteps must actually decode');
  const monsterRegression=await host.eval(`(async()=>{
    const T=await import('/vendor/three.module.js'),{loadSourceModel}=await import('/js/actors.js'),{AudioEngine}=await import('/js/audio.js');
    const source=await loadSourceModel('/actors/p001/actor.json'),body=source.create();body.position.set(30,0,40);body.updateMatrixWorld(true);
    const center=new T.Box3().setFromObject(body,true).getCenter(new T.Vector3());
    const sound=new AudioEngine();sound.ctx=__game.audio.ctx;sound.master=__game.audio.master;sound.sourceCatalog=__game.actorLibrary.catalog;
    const clip=sound.sourceCatalog.prefabs.p001.audio.find(a=>a.object==='ScareAudio').clip;await sound.sourceBuffer(clip);
    sound.syncOriginalActors([{id:'probe',prefab:'p001',st:'chase',x:1,y:0,z:0}],{x:0,y:0,z:0});await new Promise(r=>setTimeout(r,0));
    const started=[...sound.sourceLoops.keys()].some(k=>k.startsWith('actor:'));
    sound.stopActorSounds();
    return {centerError:Math.hypot(center.x-30,center.z-40),started,stopped:sound.sourceLoops.size===0&&sound.pendingLoops.size===0};
  })()`);
  assert.ok(monsterRegression.centerError<.1,JSON.stringify(monsterRegression));
  assert.equal(monsterRegression.started,true);assert.equal(monsterRegression.stopped,true);
  // Exercise the fallback with an oscillator, never navigator.getUserMedia.
  for (const connection of [host,guest]) assert.equal(await connection.eval(`(async()=>{
    const {Voice}=await import('/js/voice.js');window.__testVoice=new Voice(__net);
    __testVoice.ctx=new AudioContext();await __testVoice.ctx.resume();__testVoice.on=true;
    window.__voiceFrames=0;__net.on('voice',()=>__voiceFrames++);return true;
  })()`),true);
  assert.equal(await host.eval(`(async()=>{
    const ctx=__testVoice.ctx;await ctx.audioWorklet.addModule('/js/voice-capture.js');
    window.__probeOsc=ctx.createOscillator();window.__probeCapture=new AudioWorkletNode(ctx,'backroom-voice-capture');
    const silent=ctx.createGain();silent.gain.value=0;__probeOsc.frequency.value=440;
    __probeCapture.port.onmessage=({data})=>__net.voice(btoa(String.fromCharCode(...new Uint8Array(data))));
    __probeOsc.connect(__probeCapture);__probeCapture.connect(silent);silent.connect(ctx.destination);__probeOsc.start();return true;
  })()`),true);
  await wait(guest,'__voiceFrames>=5','synthetic WSS voice');
  const voiceResult=await guest.eval(`({frames:__voiceFrames,relay:[...__testVoice.peers.values()].some(p=>!!p.relayGain&&p.relayEnd>0)})`);
  assert.equal(voiceResult.relay,true,'PCM must reach the receiving audio graph');
  await host.eval('__probeOsc.stop();__probeCapture.disconnect();__testVoice.disable();1');
  await guest.eval('__testVoice.disable();1');
  await host.eval('__game.locked=true;__game.setPaused(false);1');
  await host.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 });
  await delay(500);
  await host.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 });
  const moved = await state(host);
  assert.ok(Math.hypot(moved.pos[0]-a.pos[0],moved.pos[1]-a.pos[1])>0.1, 'W moves the player');
  const image = await host.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('/private/tmp/backroom-client-level0.png', Buffer.from(image.data, 'base64'));
  await host.eval('__game.locked=true;__game.setPaused(false);1');
  await host.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyT', key: 't', windowsVirtualKeyCode: 84 });
  await host.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyT', key: 't', windowsVirtualKeyCode: 84 });
  await wait(host, "document.activeElement?.id==='quick-chat'", 'chat focus');
  const crouch = await host.eval('__game.crouch');
  await host.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyC', key: 'c', windowsVirtualKeyCode: 67 });
  await host.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyC', key: 'c', windowsVirtualKeyCode: 67 });
  assert.equal(await host.eval('__game.crouch'), crouch, 'typing does not crouch');
  await host.eval("document.querySelector('#btn-quit').click();1");
  const sends = await host.eval('__stateSends');
  await delay(250);
  assert.equal(await host.eval('__stateSends'), sends, 'leaving stops player packets');
  assert.equal(await host.eval('__game.state'), 'menu');
  const maps = [];
  const levelCount = await host.eval("document.querySelectorAll('.level-card').length");
  const skip = new Set((process.env.SKIP_LEVELS ?? '').split(',').filter(Boolean).map(Number));
  for (let index = 1; index < levelCount; index++) {
    if (skip.has(index)) continue;
    const start = Date.now();
    await host.eval(`document.querySelectorAll('.level-card')[${index}].click();document.querySelector('#btn-solo').click();1`);
    await wait(host, `__game.state==='playing' && __game.levelIndex===${index}`, 'map '+index);
    const current = await host.eval('({index:__game.levelIndex,name:__game.levelData.def.name,source:__game.levelGroup.userData.source,meshes:__game.levelGroup.children.length,sceneRoots:__game.scene.children.length,doorCount:__game.levelBuilt.doors.length})');
    assert.equal(current.index, index);
    assert.equal(current.source, 'batch-v3');
    maps.push({ ...current, loadMs:Date.now()-start });
    console.log(JSON.stringify({mapLoaded:index,name:current.name,loadMs:Date.now()-start}));
    if(index===6) {
      const rendered=await host.eval(`(()=>{
        const p=__game.levelData.puzzle;
        __game.setKitty({toys:[{id:'visual-toy',modelKey:p.toys[0].modelKey,x:p.waypoints[0].x,y:p.waypoints[0].y,z:p.waypoints[0].z}],kitty:{id:'visual-kitty',modelKey:p.feedTarget.modelKey,x:p.waypoints[1].x,y:0,z:p.waypoints[1].z}});
        const result={count:__game.kittyObjects.size,source:[...__game.kittyObjects.values()].every(o=>!!o.userData.source)};
        __game.setKitty(null);return result;
      })()`);
      assert.deepEqual(rendered,{count:2,source:true},'original toy and friendly Kitty models render from snapshot IDs');
    }
    if (index===levelCount-1) assert.equal(current.name, '9223372036854775807');
    await host.eval("document.querySelector('#btn-quit').click();1");
  }
  assert.ok(maps.every(map=>map.sceneRoots===maps[0].sceneRoots), 'switching maps does not leak scene roots');
  console.log(JSON.stringify({ maps }));
  assert.equal(exceptions.length, 0, exceptions.join('\n'));
  console.log(JSON.stringify({ pass: true, origin, players:teammates.length, room: code, host: a, guest: b, movement: moved, sourceAudio, monsterRegression, voiceResult, consoleExceptions: exceptions.length }));
} finally {
  for (const page of pages) page.close();
  await browser.send('Target.disposeBrowserContext', { browserContextId });
  browser.close();
}
process.exit(0);
