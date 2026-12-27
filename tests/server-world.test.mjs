import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import {createGameServer} from '../server.mjs';
import {buildRealLevel} from '../shared/realgrid.js';
import {LEVELS,canOccupy,findPath,groundAt,hasLineOfSight,navigationPoint} from '../shared/levelgen.js';
import {interactionDistance} from '../shared/interactions.js';

class MemorySocket extends EventEmitter {
  readyState=1;bufferedAmount=0;messages=[];
  send(raw){this.messages.push(JSON.parse(raw));}
  receive(message){this.emit('message',JSON.stringify(message));}
  last(type,predicate=()=>true){return this.messages.findLast(m=>m.t===type&&predicate(m));}
}

function setup(t,actorCatalog={scenes:{}}) {
  let now=1_000_000;
  const app=createGameServer({now:()=>now,tickMs:1_000_000,quiet:true,actorCatalog,entityDelay:0});
  t.after(()=>app.close());
  const ws=new MemorySocket();app.wss.emit('connection',ws);
  const id=ws.last('hello').id;
  ws.receive({t:'create',name:'真实世界集成测试'});
  const room=app.rooms.get(ws.last('joined').code);room.seed='SOURCE-WORLD';
  const player=room.players.get(id);
  const start=file=>{
    app.startLevel(room,LEVELS.find(d=>d.file===file).id);
    const message=ws.last('level');
    ws.receive({t:'ready',revision:room.revision});
    assert.equal(room.state,'playing');
    return message;
  };
  return {app,ws,room,player,start,advance(ms,tick=true){now+=ms;if(tick)app.tickRoom(room);}};
}

test('real Kitty toys spawn at shipped points on tuned cadence, collect once and four toys advance only through friendly Kitty',t=>{
  const {room,player,ws,start,advance}=setup(t,{scenes:{level7:{actors:[]}}});start('level7');
  player.invuln=Infinity;
  advance(11999);assert.equal(room.kittyState.toys.size,0);
  for(let i=0;i<4;i++) {
    advance(i===0?1:18000);
    const toy=[...room.kittyState.toys.values()][0];
    assert.ok(toy,'source toy deadline must produce a visible object');
    assert.ok(room.puzzle.waypoints.some(p=>p.x===toy.x&&p.z===toy.z));
    Object.assign(player,{x:toy.x,y:0,z:toy.z});
    ws.receive({t:'interact',revision:room.revision-1});assert.equal(room.kittyState.toyCount,i);
    ws.receive({t:'interact',revision:room.revision});assert.equal(room.kittyState.toyCount,i+1);
    if(i===0) { ws.receive({t:'interact',revision:room.revision});assert.equal(room.kittyState.toyCount,i+1,'one world object cannot count twice'); }
  }
  assert.equal(room.levelIndex,6,'four toys alone do not auto-complete the scene');
  for(let i=0;i<80&&!room.kittyState.kitty;i++)advance(1000);
  const friendly=room.kittyState.kitty;assert.ok(friendly,'friendly Kitty must remain spawnable');
  Object.assign(player,{x:friendly.x,y:friendly.y,z:friendly.z});
  ws.receive({t:'interact',revision:room.revision});
  assert.equal(room.levelIndex,7);assert.equal(room.state,'loading');
});

test('native Kitty hostile retires and reschedules, leaving a gap for the friendly spawner',t=>{
  const catalog=JSON.parse(fs.readFileSync(new URL('../web/actors/manifest.json',import.meta.url)));
  const {room,player,start,advance}=setup(t,catalog);start('level7');player.invuln=Infinity;
  // setup's zero-delay override isolates lifecycle from the already tested timer.
  const enemy=room.entities[0];assert.equal(enemy.spawnRule.startTime,15);assert.equal(enemy.source.destroy.searchDistance,2);
  assert.equal(enemy.active,true);
  advance(16000);assert.equal(enemy.active,false);assert.equal(enemy.state,'gone');
  advance(15000);assert.equal(enemy.active,true);
  advance(16000);assert.equal(enemy.active,false);
  advance(3100);assert.ok(room.kittyState.kitty,'the generic permanent-hostile soft lock must not recur');
});

function clientCopy(message) {
  const dir=new URL(`../web${message.assetBase}/`,import.meta.url),meta=JSON.parse(fs.readFileSync(new URL('scene.json',dir)));
  return buildRealLevel(fs.readFileSync(new URL('grid.bin',dir)),meta,message.seed,message.levelIndex,
    {navigationBytes:meta.navigation?.file?fs.readFileSync(new URL(meta.navigation.file,dir)):undefined,
      crouchGridBytes:meta.crouchGridFile?fs.readFileSync(new URL(meta.crouchGridFile,dir)):undefined,exitIndex:message.exitIndex});
}

test('Level Fun starts inside the collider referenced by the original ReferenceHolder',t=>{
  const {room,start}=setup(t);
  const message=start('level4');
  const box=room.meta.markers.find(marker=>marker.go===4174).bounds[0];
  assert.ok(message.spawn.x>=box.min[0]&&message.spawn.x<=box.max[0]);
  assert.ok(message.spawn.z>=box.min[2]&&message.spawn.z<=box.max[2]);
  assert.ok(canOccupy(room.level,message.spawn.x,message.spawn.z,.26,{y:message.spawn.y}));
});

test('Fun source keys unlock shared doors and allow all three fuses to power the exit',t=>{
  const {app,room,player,start,ws,advance}=setup(t);
  const message=start('level4');
  assert.equal(message.keys.length,3);
  assert.equal(new Set(message.keys.map(key=>key.modelKey)).size,3);
  const teammate=new MemorySocket();app.wss.emit('connection',teammate);
  teammate.receive({t:'join',code:room.code});
  teammate.receive({t:'ready',revision:room.revision});
  const guest=room.players.get(teammate.last('hello').id);
  const approach=(target,range,door=null)=>{
    const [x,z]=door ? [0,2].map(i=>(target.bounds[0].min[i]+target.bounds[0].max[i])/2) : [target.x,target.z];
    const probes=[];
    for(const radius of [.55,1,1.5,2])for(let i=0;i<8;i++){
      const px=x+radius*Math.cos(i*Math.PI/4),pz=z+radius*Math.sin(i*Math.PI/4);
      const y=groundAt(room.level,px,pz,1);
      const stand={x:px,y,z:pz};
      if(y!==null&&canOccupy(room.level,px,pz,undefined,{y})&&Number.isFinite(interactionDistance(room.level,stand,target,range,null,door)))probes.push(stand);
    }
    return probes.find(stand=>findPath(room.level,room.level.spawn,stand).length);
  };
  const tap=(socket,actor,point)=>{
    const v=[point.x-actor.x,point.y-(actor.y+1.62),point.z-actor.z],d=Math.hypot(...v);
    socket.receive({t:'interact',revision:room.revision,aim:v.map(n=>n/d)});
  };
  const boxStand=approach(room.fusebox,2.4);assert.ok(boxStand,'fuse box is accessible before power');
  Object.assign(player,boxStand);
  tap(ws,player,room.fusebox);assert.match(ws.last('fx').msg,/3 fuse/);
  const panel=room.meta.markers.find(marker=>marker.go===4042);
  Object.assign(player,{x:panel.x,y:0,z:panel.z+1.6});
  tap(ws,player,{...panel,y:1.2});assert.match(ws.last('fx').msg,/Exit has no power/);
  for(const door of room.level.dynamicDoors) {
    const key=room.keys.find(key=>key.keyType+1===door.doorType);
    const stand=approach(door,2.2,door);assert.ok(stand,`reachable door ${door.id}`);
    const [x,y,z]=door.bounds[0].min.map((n,i)=>(n+door.bounds[0].max[i])/2);
    Object.assign(guest,stand);
    tap(teammate,guest,{x,y,z});
    assert.equal(door.open,false);
    assert.match(teammate.last('fx').msg,/Locked/);
    assert.ok(room.meta.keySpawns.points.some(p=>p.x===key.x&&p.z===key.z));
    const keyStand=approach(key,1.9);assert.ok(keyStand,'reachable original key');
    Object.assign(player,keyStand);
    tap(ws,player,key);
    assert.equal(key.taken,true);
    assert.equal(teammate.last('fx').kind,'key');
    tap(teammate,guest,{x,y,z});
    assert.equal(door.open,true,'teammate can use the shared key');
  }
  for(const fuse of room.fuses) {
    assert.ok(findPath(room.level,room.level.spawn,fuse.anchor).length,'fuse room is connected');
    const stand=approach(fuse,1.9);assert.ok(stand,'tabletop fuse is in reach');
    Object.assign(player,stand);
    tap(ws,player,fuse);
    assert.equal(fuse.taken,true);
  }
  Object.assign(player,boxStand);
  tap(ws,player,room.fusebox);
  assert.equal(room.inserted,4);
  assert.equal(room.exitOpen,true);
  const exit=room.level.exit;
  Object.assign(player,exit);Object.assign(guest,exit);
  advance(66);
  assert.equal(room.level.def.file,'level5');
  assert.equal(room.keys.length,0,'keys do not carry across levels');
});

test('Fun p009 patrols to an original ReferenceHolder point and starts a chase when it sees the player',t=>{
  const catalog=JSON.parse(fs.readFileSync(new URL('../web/actors/manifest.json',import.meta.url)));
  const {room,player,start,advance}=setup(t,catalog);
  start('level4');
  assert.equal(room.entities.filter(entity=>entity.active).length,3);
  const enemy=room.entities[0], spawn={x:enemy.x,z:enemy.z};
  player.invuln=Infinity;
  // Advance simulated room time while the player remains in the starting area.
  advance(200);
  const waypoint=enemy.goal;
  assert.ok(room.patrolWaypoints.includes(waypoint),'patrol is routed to an authored goal');
  for(let i=0;i<600&&Math.hypot(enemy.x-waypoint.x,enemy.z-waypoint.z)>2;i++)advance(200);
  assert.ok(Math.hypot(enemy.x-spawn.x,enemy.z-spawn.z)>8,'roaming must leave the spawn area');
  assert.ok(Math.hypot(enemy.x-waypoint.x,enemy.z-waypoint.z)<2,'the original waypoint is reachable');
  const visible = Array.from({length:16},(_,i)=>i*Math.PI/8).map(angle=>({
    x:enemy.x+4*Math.cos(angle), y:enemy.y, z:enemy.z+4*Math.sin(angle),
  })).find(p=>canOccupy(room.level,p.x,p.z,undefined,{y:p.y})&&hasLineOfSight(room.level,enemy,p));
  assert.ok(visible);
  Object.assign(player,visible,{invuln:0,st:0});
  advance(66);
  assert.equal(enemy.state,'chase');
  assert.equal(enemy.chaseId,player.id);
});

test('Fun p009 drops a player hidden beneath a real table and moves away',t=>{
  const catalog=JSON.parse(fs.readFileSync(new URL('../web/actors/manifest.json',import.meta.url)));
  const {room,player,start,advance}=setup(t,catalog);
  start('level4');
  const level=room.level, enemy=room.entities[0];
  const points=room.meta.tables.flatMap(table=>(table.bounds || []).flatMap(({min,max})=>{
    const points=[];
    for(let x=min[0]+.3;x<max[0]-.25;x+=.125)for(let z=min[2]+.3;z<max[2]-.25;z+=.125)
      if(canOccupy(level,x,z,undefined,{y:0,crouch:true})&&!canOccupy(level,x,z,undefined,{y:0}))points.push({x,y:0,z});
    return points;
  }));
  assert.ok(points.length);
  const hidden=points[0];
  const stand=Array.from({length:16},(_,i)=>i*Math.PI/8).map(a=>({x:hidden.x+2*Math.cos(a),y:0,z:hidden.z+2*Math.sin(a)}))
    .find(p=>canOccupy(level,p.x,p.z,undefined,{y:0}));
  assert.ok(stand);
  Object.assign(player,hidden,{st:3,invuln:0});
  Object.assign(enemy,stand,{chaseId:player.id,state:'chase',switchAt:Infinity,followUntil:Infinity});
  advance(66);
  assert.equal(enemy.chaseId,null);
  assert.equal(enemy.state,'roam');
  for(let i=0;i<25;i++)advance(66);
  assert.ok(Math.hypot(enemy.x-stand.x,enemy.z-stand.z)>1);
  assert.equal(player.alive,true);
});

test('native pursuit holds its target, can hand off to another player, and a missed swing does not hit',t=>{
  const catalog=JSON.parse(fs.readFileSync(new URL('../web/actors/manifest.json',import.meta.url)));
  const {app,room,player,start,advance}=setup(t,catalog);
  start('level1');
  const guest=new MemorySocket();app.wss.emit('connection',guest);
  guest.receive({t:'join',code:room.code});guest.receive({t:'ready',revision:room.revision});
  const teammate=room.players.get(guest.last('hello').id);
  const enemy=room.entities[0], spawn={...room.level.spawn,y:0};
  const direction=[[1,0],[-1,0],[0,1],[0,-1]].find(([dx,dz])=>{
    const end={x:spawn.x+dx*7,y:0,z:spawn.z+dz*7};
    return canOccupy(room.level,end.x,end.z)&&hasLineOfSight(room.level,spawn,end);
  });
  assert.ok(direction);
  const [dx,dz]=direction;
  const at=distance=>({x:spawn.x+dx*distance,y:0,z:spawn.z+dz*distance});
  Object.assign(enemy,at(6),{active:true,chaseId:null});
  player.invuln=0;teammate.invuln=Infinity;
  advance(66);
  assert.equal(enemy.chaseId,player.id);
  Object.assign(teammate,at(2),{invuln:0});
  advance(66);
  assert.equal(enemy.chaseId,player.id,'an immediate closer player does not steal the target');
  advance(2000);
  assert.equal(enemy.chaseId,teammate.id);
  assert.equal(enemy.pursuit,2);
  player.invuln=Infinity;
  Object.assign(teammate,at(3.9));
  Object.assign(enemy,at(4.8),{path:[]});
  advance(66);
  assert.equal(enemy.state,'attack');assert.equal(teammate.alive,true);
  Object.assign(teammate,at(6));
  advance(450);
  assert.equal(teammate.alive,true,'moving beyond the active swing avoids damage');
  advance(500);
  assert.notEqual(enemy.state,'attack');
});

test('a monster can route through an unlocked door without opening a keyed door early',t=>{
  const catalog=JSON.parse(fs.readFileSync(new URL('../web/actors/manifest.json',import.meta.url)));
  const {room,player,start,advance}=setup(t,catalog);
  start('level4');
  player.invuln=Infinity;
  const enemy=room.entities[0], door=room.level.dynamicDoors.find(d=>d.doorType===1);
  const [x,,z]=door.bounds[0].min.map((v,i)=>(v+door.bounds[0].max[i])/2);
  const a={x:x-.72,y:0,z}, b={x:x+.72,y:0,z};
  assert.ok([a,b].every(p=>canOccupy(room.level,p.x,p.z,undefined,{y:p.y})));
  for(const other of room.entities.slice(1))Object.assign(other,{active:false,state:'gone',spawnAt:Infinity});
  const approach=()=>Object.assign(enemy,a,{active:true,state:'roam',goal:b,patrolOrder:[b],patrolIndex:0,
    patrolFailed:false,path:[],pathAge:0});
  approach();
  for(let i=0;i<6;i++)advance(66);
  assert.equal(door.open,false);
  room.keys.find(key=>key.keyType===0).taken=true;
  approach();
  for(let i=0;i<20&&enemy.x<x+.3;i++)advance(66);
  assert.equal(door.open,true);
  assert.ok(enemy.x>x+.3,'monster and door state advance together');
});

test('Level 0 abandons a blocked patrol destination and resumes moving along a nearby source route',t=>{
  const catalog=JSON.parse(fs.readFileSync(new URL('../web/actors/manifest.json',import.meta.url)));
  const {room,player,start,advance}=setup(t,catalog);
  start('level1');
  player.invuln=Infinity;
  const enemy=room.entities[0];
  const point=room.actorWaypoints.find(p=>Math.abs(p.x-6.04)<.1&&Math.abs(p.z-40.04)<.1);
  Object.assign(enemy,point,{y:0,active:true,path:[],pathAge:0,goal:{x:1e6,y:0,z:1e6}});
  for(let i=0;i<30;i++)advance(66);
  assert.ok(Math.hypot(enemy.x-point.x,enemy.z-point.z)>1);
  assert.ok(room.patrolWaypoints.includes(enemy.goal) || room.actorWaypoints.includes(enemy.goal));
});

test('server real loader preserves native feetY through ready snapshots and five-second respawns',t=>{
  const {app,ws,room,player,start,advance}=setup(t);
  const metrics=[];
  for(const file of ['level3','level5','level6','level7','level8','level9']) {
    const began=performance.now(),rss=process.memoryUsage().rss,message=start(file);
    metrics.push({file,startMs:Math.round(performance.now()-began),rssDeltaMB:+((process.memoryUsage().rss-rss)/2**20).toFixed(1)});
    assert.equal(room.level.supportsLayers,true,file+' must use real CSR');
    assert.deepEqual([player.x,player.y,player.z],[message.spawn.x,message.spawn.y,message.spawn.z]);
    const snap=ws.last('snap',m=>m.revision===room.revision),p=snap.players.find(p=>p.id===player.id);
    assert.ok(Math.abs(p.y-message.spawn.y)<.001,file+' snapshot must contain feet, not eye height');
    player.x=message.spawn.x+4;player.y=message.spawn.y+10;player.z=message.spawn.z+4;
    player.alive=false;player.deathAt=1;
    advance(5001);
    const respawn=ws.last('fx',m=>m.kind==='respawn'&&m.revision===room.revision);
    assert.deepEqual(respawn.spawn,message.spawn);
    assert.deepEqual([player.x,player.y,player.z],[message.spawn.x,message.spawn.y,message.spawn.z]);
    assert.equal(player.vy,0);
    assert.ok(canOccupy(room.level,player.x,player.z,.26,{y:player.y}));
  }
  t.diagnostic(JSON.stringify(metrics));
});

test('server level payload rebuilds the same original exit index and activation root on the client',t=>{
  const {room,start}=setup(t);
  for(const file of ['level1','level2','level6']) {
    const message=start(file),client=clientCopy(message);
    assert.equal(client.exitIndex,room.level.exitIndex,file+' source array index');
    assert.equal(client.activationRoot,room.level.activationRoot,file+' activation root');
    assert.equal(message.exit.activationRoot,room.level.activationRoot);
    assert.deepEqual(client.exitRule.bounds,room.exitRule.bounds);
    assert.deepEqual(client.exitWalls.map(w=>[w.exitRoot,w.open]),room.level.exitWalls.map(w=>[w.exitRoot,w.open]));
    assert.ok(room.level.exitWalls.filter(w=>w.open).every(w=>w.exitRoot===room.level.activationRoot));
  }
});

test('neutral input under an actual Fun table preserves crouch rather than trapping the standing capsule',t=>{
  const {ws,room,player,start,advance}=setup(t);start('level4');
  // A serialized collider pivot can be beside the visible table, so use an
  // actual capsule-valid cell beneath its source bounds, not the pivot itself.
  let table;
  for(const t of room.meta.tables)for(const b of t.bounds||[])for(let x=b.min[0]+.26;x<b.max[0]-.26&&!table;x+=.125)for(let z=b.min[2]+.26;z<b.max[2]-.26&&!table;z+=.125)
    if(canOccupy(room.level,x,z,.26,{y:0,crouch:true})&&!canOccupy(room.level,x,z,.26,{y:0,crouch:false}))table={x,z};
  assert.ok(table,'a real table must have different crouching and standing headroom');
  player.x=table.x;player.z=table.z;player.y=0;player.st=3;
  advance(66,false);
  ws.receive({t:'state',revision:room.revision,x:player.x,z:player.z,yaw:0,st:0});
  assert.equal(player.st,3,'neutral st=0 is not permission to stand through a table');
  assert.equal(ws.last('correction').st,3);
  assert.ok(canOccupy(room.level,player.x,player.z,.26,{y:player.y,crouch:true}));
});

test('real -2000 ending catches a fast swept fall even when both sample endpoints miss the trigger',t=>{
  const {ws,room,player,start,advance}=setup(t);start('level9');
  player.x=20;player.z=20;player.y=-1990;player.vy=-270;
  const before=player.y;
  advance(66,false);
  ws.receive({t:'state',revision:room.revision,x:20,z:20,yaw:0,st:0});
  assert.ok(before>-1997.8863&&player.y<-2000.5,'this fixture must cross the thin original trigger between ticks');
  assert.equal(room.state,'won');
  assert.ok(ws.last('win'));
  start('level9');player.x=600;player.z=20;player.y=-1990;player.vy=-270;
  advance(66,false);
  ws.receive({t:'state',revision:room.revision,x:600,z:20,yaw:0,st:0});
  assert.equal(room.state,'playing','falling outside the original trigger XZ bounds must not win');
});

test('server gravity continues while a falling real-world player sends no movement packets',t=>{
  const {room,player,start,advance}=setup(t);start('level9');
  player.x=20;player.z=20;player.y=40;player.vy=0;
  advance(66);
  assert.ok(player.y<40,'server tick must integrate gravity instead of freezing the player when the tab stops sending states');
});

test('AI keeps a target on another real floor instead of considering matching XZ an arrived goal',t=>{
  const file='level6',catalog={scenes:{[file]:{actors:[{prefab:'integration-probe'}]}}};
  const {room,player,start,advance}=setup(t,catalog);start(file);player.invuln=Infinity;
  const s=room.level.surfaces;
  let pair;
  for(let cell=0;cell<room.level.cols*room.level.rows&&!pair;cell++) {
    const candidates=[];
    for(let i=s.offsets[cell];i<s.offsets[cell+1];i++)if(s.walkable[i])candidates.push(i);
    if(candidates.length>1)for(const a of candidates)for(const b of candidates)if(Math.abs(s.nodeY[a]-s.nodeY[b])>3){pair=[navigationPoint(room.level,a),navigationPoint(room.level,b)];break;}
  }
  assert.ok(pair,'real Poolrooms must contain at least two stacked walkable floors');
  const e=room.entity;
  Object.assign(e,pair[0],{goal:pair[1],pathAge:0,spawnAt:0,path:[]});
  const original=e.goal;
  advance(66);
  assert.equal(e.goal,original,'same XZ on another layer is not arrival');
});

test('AI consumes the Y coordinate of actual navigation steps and snapshots its feet',t=>{
  const {room,player,ws,start,advance}=setup(t,{scenes:{level6:{actors:[{prefab:'integration-probe'}]}}});start('level6');player.invuln=Infinity;
  const route=findPath(room.level,room.level.spawn,room.level.exit);
  const index=route.findIndex((n,i)=>i>0&&Math.abs(n.y-route[i-1].y)>.1);
  assert.ok(index>0,'source route should contain a real height step');
  const previous=route[index-1],next=route[index],from=navigationPoint(room.level,previous.nodeId),goal=navigationPoint(room.level,next.nodeId),e=room.entity;
  Object.assign(e,from,{goal,path:[next],pathAge:999,spawnAt:0,vy:0});
  for(let i=0;i<6&&e.path.length;i++)advance(66);
  assert.ok(Math.abs(e.y-goal.y)<.06,JSON.stringify({from,goal,e:{x:e.x,y:e.y,z:e.z}}));
  assert.ok(canOccupy(room.level,e.x,e.z,.26,{y:e.y}));
  const snap=ws.last('snap').entities.find(actor=>actor.id===e.id);
  assert.ok(Math.abs(snap.y-e.y)<.001);
});
