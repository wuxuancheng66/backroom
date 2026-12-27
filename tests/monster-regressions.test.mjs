import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import * as THREE from '../web/vendor/three.module.js';
import {loadSourceModel} from '../web/js/actors.js';
import {AudioEngine} from '../web/js/audio.js';
import {Game} from '../web/js/game.js';
import {createGameServer} from '../server.mjs';
import {canOccupy,findPath,hasLineOfSight} from '../shared/levelgen.js';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
function audioFixture() {
  const audio=new AudioEngine(),sources=[];
  audio.ctx={currentTime:0,state:'running',
    createBufferSource(){const s={connect(){},disconnect(){},start(){this.started=true},stop(){this.stopped=true}};sources.push(s);return s},
    createGain(){return {gain:{value:0,cancelScheduledValues(){},setValueAtTime(value){this.value=value},setTargetAtTime(value){this.value=value}},connect(){},disconnect(){}}}};
  audio.master={};
  audio.humGain=audio.ctx.createGain();
  audio.sourceCatalog={audio:{chase:'chase.ogg'},prefabs:{p001:{audio:[{clip:'chase',object:'ScareAudio',loop:true,volume:1}]}}};
  return {audio,sources};
}
const chasing=[{id:1,prefab:'p001',st:'chase',x:1,y:0,z:0}];

test('p009 plays the original non-looping discovery laugh once per pursuit',async()=>{
  const {audio,sources}=audioFixture();
  const catalog=JSON.parse(fs.readFileSync(new URL('../web/actors/manifest.json',import.meta.url)));
  const laugh=catalog.prefabs.p009.audio.find(entry=>entry.object==='ScareAudio').clip;
  audio.sourceCatalog=catalog;
  audio.sourceBuffer=async name=>({name});
  const party={...chasing[0],prefab:'p009',pursuit:1};
  const player={x:0,y:0,z:0};
  audio.syncOriginalActors([party],player);
  audio.syncOriginalActors([party],player);
  await flush();
  assert.equal(sources.filter(s=>s.buffer?.name===laugh&&s.started&&!s.loop).length,1);
  audio.syncOriginalActors([party],player);
  await flush();
  assert.equal(sources.filter(s=>s.buffer?.name===laugh).length,1,'snapshots must not replay the discovery');
  audio.syncOriginalActors([{...party,st:'roam'}],player);
  audio.syncOriginalActors([{...party,pursuit:2}],player);
  await flush();
  assert.equal(sources.filter(s=>s.buffer?.name===laugh&&s.started&&!s.loop).length,2);
});

test('Fun ambience starts after late audio unlock and its original PartyMusic fades without the 30m cutoff',async()=>{
  const {audio,sources}=audioFixture(),ctx=audio.ctx;
  const catalog=JSON.parse(fs.readFileSync(new URL('../web/actors/manifest.json',import.meta.url)));
  audio.ctx=null;
  audio.setSourceLevel('level4',catalog);
  audio.sourceBuffer=async()=>({});
  audio.ctx=ctx;
  audio.resume();audio.resume();
  await flush();
  const ambient=[...audio.sourceLoops].find(([key])=>key.startsWith('ambient:'))?.[1];
  assert.equal(ambient?.gain.gain.value,1);
  assert.equal(sources.length,1,'unlock must not start duplicate ambience');
  const party=[{id:1,prefab:'p009',st:'roam',x:60,y:0,z:0}];
  audio.syncOriginalActors(party,{x:0,y:0,z:0});await flush();
  const song=[...audio.sourceLoops].find(([key])=>key.startsWith('actor:'))?.[1];
  assert.ok(song.gain.gain.value>0);
  audio.syncOriginalActors(party,{x:58,y:0,z:0});
  assert.ok(song.gain.gain.value>.4);
  audio.setSourceLevel('level6',catalog);await flush();
  assert.equal(audio.sourceLoops.size,0,'Poolrooms has no source autoplay ambience');
  assert.ok(sources.every(source=>source.stopped));
});

test('ending a chase while its sound decodes cannot start a late repeating chase loop',async()=>{
  const {audio,sources}=audioFixture();let finish;
  audio.sourceBuffer=()=>new Promise(resolve=>{finish=resolve});
  audio.syncOriginalActors(chasing,{x:0,y:0,z:0});
  audio.syncOriginalActors([{...chasing[0],st:'roam'}],{x:0,y:0,z:0});
  finish({});await flush();
  assert.equal(sources.filter(s=>s.started&&!s.stopped).length,0,'an obsolete decode must not resurrect a chase loop');
});

test('a dead local player hears no repeating monster chase even if the room still reports chase',async()=>{
  const {audio,sources}=audioFixture();audio.sourceBuffer=async()=>({});
  const game=Object.assign(Object.create(Game.prototype),{audio,pos:new THREE.Vector3(),entities:new Map(),actorGroup:new THREE.Group(),
    actorLibrary:{create:()=>new THREE.Group()},dead:false});
  game.setEntities(chasing);await flush();assert.equal(sources.filter(s=>s.started&&!s.stopped).length,1);
  game.dead=true;game.setEntities(chasing);await flush();
  assert.equal(sources.filter(s=>s.started&&!s.stopped).length,0,'death must end the local chase audio');
});

test('ending and restarting the same chase during decode starts exactly the currently owned loop',async()=>{
  const {audio,sources}=audioFixture();let finish;
  const buffer=new Promise(resolve=>{finish=resolve});audio.sourceBuffer=()=>buffer;
  audio.syncOriginalActors(chasing,{x:0,y:0,z:0});
  audio.syncOriginalActors([],{x:0,y:0,z:0});
  audio.syncOriginalActors(chasing,{x:0,y:0,z:0});
  finish({});await flush();
  assert.equal(sources.filter(s=>s.started&&!s.stopped).length,1);
  audio.syncOriginalActors([],{x:0,y:0,z:0});
  assert.equal(sources.filter(s=>s.started&&!s.stopped).length,0);
  assert.equal(audio.pendingLoops.size,0);
});

test('visible original creature body stays at the same world position as its authoritative attack body',async t=>{
  const previous=globalThis.fetch;
  globalThis.fetch=async url=>{
    const bytes=fs.readFileSync(new URL('../web'+url,import.meta.url));
    return {ok:true,json:async()=>JSON.parse(bytes),arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
  };
  t.after(()=>{globalThis.fetch=previous});
  const model=await loadSourceModel('/actors/p001/actor.json');
  const game=Object.assign(Object.create(Game.prototype),{audio:{syncOriginalActors(){}},pos:new THREE.Vector3(),entities:new Map(),remotes:new Map(),actorGroup:new THREE.Group(),
    actorLibrary:{create:()=>model.create()},levelBuilt:null});
  game.setEntities([{id:1,prefab:'p001',st:'chase',x:30,y:0,z:40}]);
  game.updateActors(.016);game.actorGroup.updateMatrixWorld(true);
  const actor=game.entities.get('1'),box=new THREE.Box3().setFromObject(actor.group,true),center=box.getCenter(new THREE.Vector3());
  t.diagnostic(JSON.stringify({server:[30,0,40],visibleCenter:center.toArray(),bounds:[box.min.toArray(),box.max.toArray()]}));
  assert.ok(Math.hypot(center.x-30,center.z-40)<2,'a visible monster metres away from its attack origin causes invisible deaths and apparent clones');
  const visible=actor.group.position.clone();
  game.setEntities([{id:1,prefab:'p001',st:'chase',x:30.3,y:0,z:40}]);
  game.updateActors(.1);game.actorGroup.updateMatrixWorld(true);
  assert.equal(game.entities.size,1,'repeated snapshots do not create another creature instance');
  assert.ok(actor.group.position.x>visible.x,'a chasing visual must actually advance with its authority');
});

test('a despawned monster reappears at its new spawn without a visible ghost travelling from the old one',()=>{
  const game=Object.assign(Object.create(Game.prototype),{audio:{syncOriginalActors(){}},pos:new THREE.Vector3(),entities:new Map(),remotes:new Map(),actorGroup:new THREE.Group(),
    actorLibrary:{create:()=>new THREE.Group()},levelBuilt:null});
  game.setEntities([{id:1,prefab:'p001',st:'chase',x:30,y:0,z:40}]);game.updateActors(.016);
  game.setEntities([{id:1,prefab:'p001',st:'gone',x:30,y:0,z:40}]);
  game.setEntities([{id:1,prefab:'p001',st:'roam',x:60,y:0,z:40}]);
  const actor=game.entities.get('1');
  assert.equal(game.entities.size,1);assert.equal(actor.group.visible,true);
  assert.ok(actor.group.position.distanceTo(new THREE.Vector3(60,0,40))<.001,'spawn must replace the old visual pose before becoming visible');
});

test('Level 0 creature visibly pursues a player along a real corridor and kills only after reaching them',t=>{
  let now=1000000;
  const app=createGameServer({now:()=>now,tickMs:1000000,quiet:true,entityDelay:0});t.after(()=>app.close());
  const ws=new EventEmitter();ws.readyState=1;ws.bufferedAmount=0;const messages=[];ws.send=raw=>messages.push(JSON.parse(raw));
  app.wss.emit('connection',ws);ws.emit('message',JSON.stringify({t:'create',name:'追逐回归'}));
  const room=app.rooms.get(messages.find(m=>m.t==='joined').code),player=[...room.players.values()][0];room.seed='CHASE-REGRESSION';
  app.startLevel(room,0);ws.emit('message',JSON.stringify({t:'ready',revision:room.revision}));player.invuln=0;
  const enemy=room.entities[0];
  const candidates=[[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dz])=>({x:player.x+dx*6,y:player.y,z:player.z+dz*6}));
  const start=candidates.find(p=>canOccupy(room.level,p.x,p.z,.26,{y:p.y})&&hasLineOfSight(room.level,p,player));
  assert.ok(start,'actual source spawn must have a visible reachable corridor');
  const acrossWall = Array.from({length:32},(_,i)=>i*Math.PI/16).map(angle=>({
    x:player.x+8*Math.cos(angle), y:player.y, z:player.z+8*Math.sin(angle),
  })).find(p=>canOccupy(room.level,p.x,p.z,.26,{y:p.y})&&!hasLineOfSight(room.level,p,player));
  assert.ok(acrossWall);
  Object.assign(enemy,acrossWall,{active:true,state:'roam',bornAt:now,path:[],pathAge:0,chaseId:null});
  player.st=2;
  now+=66;app.tickRoom(room);
  assert.equal(enemy.state,'roam','running behind an authored wall must not create a direct chase target');
  player.st=0;
  Object.assign(enemy,start,{yaw:Math.atan2(player.x-start.x,player.z-start.z),active:true,state:'roam',alert:'calm',suspicion:0,investigatePos:null,investigateArrivedAt:null,bornAt:now,spawnAt:0,path:[],pathAge:0,chaseId:null});
  const game=Object.assign(Object.create(Game.prototype),{audio:{syncOriginalActors(){}},pos:new THREE.Vector3(player.x,player.y,player.z),entities:new Map(),remotes:new Map(),actorGroup:new THREE.Group(),
    actorLibrary:{create:()=>new THREE.Group()},levelBuilt:null});
  let previous=6,ticks=0,windup=0;
  for(;ticks<50&&player.alive;ticks++) {
    now+=66;app.tickRoom(room);
    const snapshot=messages.findLast(m=>m.t==='snap');game.setEntities(snapshot.entities);
    for(let frame=0;frame<4;frame++)game.updateActors(.0165);
    const distance=Math.hypot(enemy.x-player.x,enemy.z-player.z);
    assert.ok(['chase','attack'].includes(enemy.state));
    if(enemy.state==='chase')assert.ok(distance<previous-.01,'a visible target must be pursued');
    else {
      windup++;
      if(windup===1) assert.equal(player.alive,true,'entering attack range starts a swing before damage');
    }
    assert.ok(previous-distance<.4,'the attack origin cannot teleport towards the player');
    assert.ok(game.entities.get('1').pos.distanceTo(new THREE.Vector3(enemy.x,enemy.y||0,enemy.z))<.6,'rendered motion stays close to the attack origin');
    if(distance>1.05)assert.equal(player.alive,true,'no kill while the actual actor is still out of reach');
    previous=distance;
  }
  assert.equal(player.alive,false,'the monster must reach the real player and attack');
  assert.ok(windup>=5,'the chase must allow a reaction interval before contact damage');
  assert.ok(previous<1.05);t.diagnostic(JSON.stringify({ticks,contactDistance:previous}));
});

test('noise investigates behind walls without wall-hack chase, behind-back sight stays blind, and lost LOS tracks lastKnownPos',t=>{
  let now=2000000;
  const app=createGameServer({now:()=>now,tickMs:1000000,quiet:true,entityDelay:0});t.after(()=>app.close());
  const ws=new EventEmitter();ws.readyState=1;ws.bufferedAmount=0;const messages=[];ws.send=raw=>messages.push(JSON.parse(raw));
  app.wss.emit('connection',ws);ws.emit('message',JSON.stringify({t:'create',name:'感知回归'}));
  const room=app.rooms.get(messages.find(m=>m.t==='joined').code),player=[...room.players.values()][0];room.seed='PERCEPTION-TEST';
  app.startLevel(room,0);ws.emit('message',JSON.stringify({t:'ready',revision:room.revision}));player.invuln=0;
  const enemy=room.entities[0];
  const behindWall=Array.from({length:32},(_,i)=>i*Math.PI/16).map(angle=>({
    x:player.x+6*Math.cos(angle), y:player.y, z:player.z+6*Math.sin(angle),
  })).find(p=>canOccupy(room.level,p.x,p.z,.26,{y:p.y})&&!hasLineOfSight(room.level,p,player)&&findPath(room.level,p,player).length>0);
  assert.ok(behindWall);
  Object.assign(enemy,behindWall,{active:true,state:'roam',alert:'calm',suspicion:0,investigatePos:null,bornAt:now,path:[],pathAge:0,chaseId:null});
  // Loud PCM voice attracts monster into investigate (alert), NOT direct wall-hack chase.
  const loud=Buffer.alloc(640);
  for(let i=0;i<320;i++)loud.writeInt16LE(i%2?14000:-14000,i*2);
  ws.emit('message',JSON.stringify({t:'voice',pcm:loud.toString('base64')}));
  now+=66;app.tickRoom(room);
  assert.equal(enemy.state,'roam','noise behind wall must keep safe roam animation state');
  assert.equal(enemy.alert,'investigate');
  assert.ok(enemy.suspicion>0.3);
  const snap=messages.findLast(m=>m.t==='snap').entities.find(e=>e.id===enemy.id);
  assert.equal(snap.alert,'investigate');
  assert.equal(typeof snap.suspicion,'number');
  assert.equal(snap.targetId,null);
  // Behind-back at 6m (> approachDistance 4.5m) stays blind.
  const openDir=[[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dz])=>({x:player.x+dx*6,y:player.y,z:player.z+dz*6}))
    .find(p=>canOccupy(room.level,p.x,p.z,.26,{y:p.y})&&hasLineOfSight(room.level,p,player));
  assert.ok(openDir);
  const facingAway=Math.atan2(openDir.x-player.x,openDir.z-player.z);
  Object.assign(enemy,openDir,{yaw:facingAway,active:true,state:'roam',alert:'calm',suspicion:0,investigatePos:null,investigateArrivedAt:null,chaseId:null,path:[],pathAge:0});
  now+=66;app.tickRoom(room);
  assert.equal(enemy.chaseId,null,'player 6m directly behind monster must not be spotted');
  // Turn toward player: spots them, emits fx spotted, tracks integer pursuit.
  enemy.yaw=Math.atan2(player.x-openDir.x,player.z-openDir.z);
  now+=66;app.tickRoom(room);
  assert.equal(enemy.chaseId,player.id);
  assert.ok(enemy.pursuit>=1);
  assert.ok(messages.some(m=>m.t==='fx'&&m.kind==='spotted'&&m.targetId===player.id));
  const chaseSnap=messages.findLast(m=>m.t==='snap').entities.find(e=>e.id===enemy.id);
  assert.equal(typeof chaseSnap.pursuit,'number');
  assert.equal(chaseSnap.targetId,player.id);
  assert.equal(chaseSnap.alert,'chase');
  // Break LOS by moving behind wall: after trackUntil expires, switches to investigate at lastKnownPos (not live spot).
  const lastSeen={x:player.x,y:player.y,z:player.z};
  Object.assign(player,behindWall);
  now+=2200;app.tickRoom(room);
  assert.equal(enemy.chaseId,null);
  assert.equal(enemy.alert,'investigate');
  assert.ok(Math.hypot(enemy.investigatePos.x-lastSeen.x,enemy.investigatePos.z-lastSeen.z)<.5);
});
