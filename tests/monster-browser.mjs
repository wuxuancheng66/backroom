// Exercise real rendering, real sound decoding and real room snapshots in an
// isolated server/browser context. No user room, microphone or tabs are used.
import assert from 'node:assert/strict';
import {createGameServer} from '../server.mjs';
import {canOccupy,hasLineOfSight} from '../shared/levelgen.js';
import {Conn} from '../tools/cdp.mjs';

let now=1000000;
const app=createGameServer({now:()=>now,tickMs:1000000,entityDelay:0,quiet:true});
const port=await app.listen(0,'127.0.0.1');
const cdp=process.env.CDP_ORIGIN||'http://127.0.0.1:9333';
let browser,page,browserContextId;
const errors=[];
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(expression,label,timeout=30000) {
  const until=Date.now()+timeout;
  while(Date.now()<until) {const value=await page.eval(expression);if(value&&!value.error)return value;await delay(30)}
  throw new Error('Timeout '+label+': '+JSON.stringify(await page.eval('({state:__game?.state,toast:document.querySelector("#toast")?.textContent})')));
}
async function tick() {now+=66;app.tickRoom(room);await delay(66)}
let room;
try {
  const version=await(await fetch(cdp+'/json/version')).json();browser=await new Conn(version.webSocketDebuggerUrl).open();
  ({browserContextId}=await browser.send('Target.createBrowserContext'));
  const {targetId}=await browser.send('Target.createTarget',{url:'about:blank',browserContextId,background:true});
  const target=(await(await fetch(cdp+'/json/list')).json()).find(t=>t.id===targetId);
  page=await new Conn(target.webSocketDebuggerUrl).open();
  await page.send('Page.enable');await page.send('Runtime.enable');await page.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  page.ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)});
  await page.send('Page.navigate',{url:'http://127.0.0.1:'+port});await wait('!!window.__game','boot');
  await page.eval("document.querySelector('#name-input').value='怪物回归';document.querySelector('#btn-solo').click();1");
  await wait("__game.state==='playing'",'source level');
  room=[...app.rooms.values()][0];const player=[...room.players.values()][0],enemy=room.entities[0];player.invuln=0;
  const audio=await page.eval(`(async()=>{
    __game.audio.init();__game.audio.master.gain.value=0;
    __game.audio.setSourceLevel('level1',__game.actorLibrary.catalog);
    const clip=__game.actorLibrary.catalog.prefabs.p001.audio.find(a=>a.object==='ScareAudio').clip;
    const buffer=await __game.audio.sourceBuffer(clip);return {clip,duration:buffer?.duration};
  })()`);assert.ok(audio.duration>0);
  Object.assign(enemy,{active:false,state:'gone',spawnAt:Infinity});await tick();
  await wait("__game.entities.get('1')?.group.visible===false",'despawn');
  const start=[[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dz])=>({x:player.x+dx*6,y:player.y,z:player.z+dz*6}))
    .find(p=>canOccupy(room.level,p.x,p.z,.26,{y:p.y})&&hasLineOfSight(room.level,p,player));assert.ok(start);
  Object.assign(enemy,start,{active:true,state:'roam',bornAt:now,spawnAt:0,path:[],pathAge:0,chaseId:null});await tick();
  await wait("__game.entities.get('1')?.state==='chase'",'chase');
  await wait("[...__game.audio.sourceLoops.keys()].some(k=>k.startsWith('actor:'))",'decoded chase loop');
  const alignment=await page.eval(`(async()=>{
    const T=await import('/vendor/three.module.js'),a=__game.entities.get('1');a.group.updateMatrixWorld(true);
    const center=new T.Box3().setFromObject(a.group,true).getCenter(new T.Vector3());
    const motion=a.group.userData.motion,arm=a.group.getObjectByName('TT R UpperArm');
    const before=arm.quaternion.clone();
    for(let i=0;i<5;i++)__game.updateActors(.032);
    return {count:__game.entities.size,visible:[center.x,center.z],authority:[a.target.x,a.target.z],
      error:Math.hypot(center.x-a.target.x,center.z-a.target.z),rootError:a.group.position.distanceTo(a.target),
      clip:motion.actions.get('chase').getClip().name,movedBone:before.angleTo(arm.quaternion)};
  })()`);assert.equal(alignment.count,1);
  assert.ok(alignment.error<.7&&alignment.rootError<.12,JSON.stringify(alignment));
  assert.equal(alignment.clip,'Zombie Run');assert.ok(alignment.movedBone>.01);
  player.invuln=Infinity;enemy.chaseId=null;await tick();
  await wait("__game.entities.get('1')?.state==='roam'",'chase ended');
  await wait("![...__game.audio.sourceLoops.keys(),...__game.audio.pendingLoops.keys()].some(k=>k.startsWith('actor:'))",'chase audio stopped');
  player.invuln=0;
  let steps=0;
  let swung=false;
  for(;steps<50&&player.alive;steps++){
    await tick();
    if(!swung&&enemy.state==='attack'&&player.alive) {
      await wait("__game.entities.get('1').group.userData.motion.state==='attack'",'visible attack windup');
      swung=true;
    }
  }
  assert.equal(swung,true);
  assert.equal(player.alive,false);assert.ok(Math.hypot(enemy.x-player.x,enemy.z-player.z)<1.05);
  await wait('__game.dead','death');
  assert.equal(await page.eval("[...__game.audio.sourceLoops.keys(),...__game.audio.pendingLoops.keys()].some(k=>k.startsWith('actor:'))"),false);
  await page.eval("document.querySelector('#btn-quit').click();1");
  await page.eval("document.querySelectorAll('.level-card')[3].click();document.querySelector('#btn-solo').click();1");
  await wait("__game.state==='playing'&&__game.levelIndex===3",'Fun');
  room=[...app.rooms.values()].find(room=>room.levelIndex===3);
  const partyPlayer=[...room.players.values()][0], party=room.entities[0];
  for(const entity of room.entities)Object.assign(entity,{active:false,state:'gone',spawnAt:Infinity});
  await tick();
  const partyStart=Array.from({length:16},(_,i)=>i*Math.PI/8).map(angle=>({
    x:partyPlayer.x+Math.cos(angle)*5,y:partyPlayer.y,z:partyPlayer.z+Math.sin(angle)*5,
  })).find(p=>canOccupy(room.level,p.x,p.z,.26,{y:p.y})&&hasLineOfSight(room.level,p,partyPlayer));
  assert.ok(partyStart);
  Object.assign(party,partyStart,{active:true,state:'roam',path:[],pathAge:0,chaseId:null});
  partyPlayer.invuln=0;
  await tick();
  await wait("[...__game.audio.sourceLoops.entries()].some(([k,v])=>k.includes('evil-laugh')&&!v.source.loop)",'original p009 discovery one-shot');
  await page.eval("window.__laugh=[...__game.audio.sourceLoops.entries()].find(([k])=>k.includes('evil-laugh'))[1].source;1");
  await tick();await tick();
  assert.equal(await page.eval("[...__game.audio.sourceLoops.entries()].find(([k])=>k.includes('evil-laugh'))[1].source===window.__laugh"),true);
  partyPlayer.invuln=Infinity;
  await tick();
  await wait("![...__game.audio.sourceLoops.keys()].some(k=>k.includes('evil-laugh'))",'discovery stopped on pursuit end');
  assert.equal(await page.eval("[...__game.audio.sourceLoops.keys()].some(k=>k.includes('Happy Birthday'))"),true);
  assert.equal(errors.length,0,errors.join('\n'));
  console.log(JSON.stringify({pass:true,alignment,audio,chaseEnded:true,deathStoppedAudio:true,partyDiscoveryOnce:true,steps,consoleExceptions:errors.length}));
}finally {
  page?.close();if(browserContextId)await browser.send('Target.disposeBrowserContext',{browserContextId});browser?.close();await app.close();
}
process.exit(0);
