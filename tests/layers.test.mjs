import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildRealLevel,selectSourceExit} from '../shared/realgrid.js';
import * as physics from '../shared/levelgen.js';

function fixture({cols=12,rows=12,surfaces=()=>[0,4],ceilings=y=>y+3,spawn={x:3.5,y:0,z:3.5}}={}) {
  const offsets=new Uint32Array(cols*rows+1),heights=[],tops=[],flags=[];
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++) {
    const i=r*cols+c; offsets[i]=heights.length;
    if(c&&r&&c<cols-1&&r<rows-1)for(const y of surfaces(c,r)) {heights.push(y);tops.push(ceilings(y));flags.push(3);}
  }
  offsets[cols*rows]=heights.length;
  const n=heights.length,byteOffsets={offsets:0,heights:offsets.byteLength,ceilings:offsets.byteLength+n*4,flags:offsets.byteLength+n*8};
  const bytes=new Uint8Array(offsets.byteLength+n*9);
  bytes.set(new Uint8Array(offsets.buffer));bytes.set(new Uint8Array(new Float32Array(heights).buffer),byteOffsets.heights);
  bytes.set(new Uint8Array(new Float32Array(tops).buffer),byteOffsets.ceilings);bytes.set(flags,byteOffsets.flags);
  const grid=new Uint8Array(Math.ceil(cols*rows/8));
  const meta={gridW:cols,gridH:rows,x0:0,z0:0,cell:1,level:'level2',spawn,spawnGroundY:spawn.y,
    navigation:{version:1,gridW:cols,gridH:rows,x0:0,z0:0,cell:1,surfaceCount:n,byteOffsets,standingHeight:1.7,crouchHeight:.98,maxStep:.46,heightSpace:'absolute-world'}};
  return buildRealLevel(grid,meta,'LAYERS',physics.LEVELS.find(d=>d.file===meta.level).id,{navigationBytes:bytes});
}

test('overlapping floors preserve current height instead of choosing a global highest or lowest floor',()=>{
  const l=fixture();
  assert.equal(l.supportsLayers,true);
  assert.equal(l.nativeWorldY,true);
  assert.equal(physics.groundAt(l,3.5,3.5,0),0);
  assert.equal(physics.groundAt(l,3.5,3.5,4),4);
  assert.deepEqual(physics.findPath(l,{x:3.5,y:0,z:3.5},{x:3.5,y:4,z:3.5}),[],'disconnected upper floor is not the same navigation node');
  assert.equal(physics.moveWithCollision(l,{x:3.5,y:4,z:3.5},{x:5.5,z:3.5},.26,{dt:1/60}).y,4);
});

test('movement climbs actual stair surfaces and falls under gravity without snapping to the floor',()=>{
  const l=fixture({surfaces:c=>[Math.min(.9,Math.max(0,(c-3)*.3))],ceilings:()=>8});
  const climbed=physics.moveWithCollision(l,{x:2.5,y:0,z:3.5},{x:7.5,z:3.5},.26,{dt:.016});
  assert.ok(Math.abs(climbed.y-.9)<1e-5,JSON.stringify(climbed));
  assert.ok(physics.findPath(l,{x:2.5,y:0,z:3.5},{x:7.5,y:.9,z:3.5}).some(n=>n.y>.5));
  let fall=physics.moveWithCollision(l,{x:2.5,y:3,z:3.5},{x:2.5,z:3.5},.26,{dt:.1});
  assert.ok(fall.y<3&&fall.y>0,'gravity advances gradually');
  for(let i=0;i<30;i++)fall=physics.moveWithCollision(l,fall,{x:fall.x,z:fall.z},.26,{dt:.1,verticalVelocity:fall.vy});
  assert.equal(fall.grounded,true);
  assert.ok(Math.abs(fall.y)<1e-5);
});

test('real native-height scenes use authored spawn XZ and nearby supported ground',()=>{
  const checked=new Set();
  for(const def of physics.LEVELS) {
    const dir=new URL(`../web/rebuilt/${def.file}/`,import.meta.url);
    if(!fs.existsSync(new URL('scene.json',dir)))continue;
    const meta=JSON.parse(fs.readFileSync(new URL('scene.json',dir)));
    if(!meta.navigation?.file)continue;
    checked.add(def.file);
    const l=buildRealLevel(fs.readFileSync(new URL('grid.bin',dir)),meta,'LAYERS',def.id,
      {navigationBytes:fs.readFileSync(new URL(meta.navigation.file,dir))});
    assert.equal(l.supportsLayers,true,def.file+' must decode native layers');
    assert.ok(Math.hypot(l.spawn.x-meta.spawn.x,l.spawn.z-meta.spawn.z)<=.27,def.file+' must not move the authored spawn many metres away');
    assert.ok(Math.abs(l.spawn.y-meta.spawnGroundY)<=.47,def.file+' must use the collider-supported spawn floor');
    assert.ok(physics.canOccupy(l,l.spawn.x,l.spawn.z,.26,{y:l.spawn.y}),def.file+' capsule spawn');
    assert.ok(l.openNodes.length,def.file+' native nodes');
  }
  assert.deepEqual(['level3','level5','level6','level7','level8','level9'].filter(file=>!checked.has(file)),[],
    'every scene with an incorrect flat spawn needs original supported height data, including Pipe Dreams and Level !');
});

test('source exit selection respects the original serialized index and exclusive bounds',()=>{
  for(const file of ['level1','level2','level6']) {
    const meta=JSON.parse(fs.readFileSync(new URL(`../web/rebuilt/${file}/scene.json`,import.meta.url)));
    const selection=meta.exitSelection;
    assert.ok(selection);
    for(let i=selection.randomMin;i<selection.randomMaxExclusive;i++) {
      const selected=selectSourceExit(meta,'RULES',i),candidate=selection.candidates.find(c=>c.originalIndex===i);
      assert.equal(selected.exitIndex,i);
      assert.equal(selected.activationRoot,candidate.activationRoot);
      assert.ok(candidate.exits.includes(selected.exit.go));
    }
    assert.throws(()=>selectSourceExit(meta,'RULES',selection.randomMaxExclusive),/range/i);
    for(let seed=0;seed<30;seed++) {
      const a=selectSourceExit(meta,'S'+seed),b=selectSourceExit(meta,'S'+seed);
      assert.equal(a.exitIndex,b.exitIndex);
      assert.ok(a.exitIndex>=selection.randomMin&&a.exitIndex<selection.randomMaxExclusive);
    }
  }
});

function loadSource(file,exitIndex) {
  const dir=new URL(`../web/rebuilt/${file}/`,import.meta.url),meta=JSON.parse(fs.readFileSync(new URL('scene.json',dir)));
  const level=buildRealLevel(fs.readFileSync(new URL('grid.bin',dir)),meta,'ACTUAL-MOVEMENT',physics.LEVELS.find(d=>d.file===file).id,
    {navigationBytes:fs.readFileSync(new URL(meta.navigation.file,dir)),exitIndex});
  return {meta,level};
}

function replayRoute(level,route,shift=0) {
  let pose={...level.spawn,y:level.spawn.y+shift,vy:0};
  for(let i=0;i<route.length;i++) {
    const node=route[i],target={x:level.x0+(node.c+.5)*level.cell,z:level.z0+(node.r+.5)*level.cell};
    const next=physics.moveWithCollision(level,pose,target,.26,{dt:.04,verticalVelocity:pose.vy});
    assert.ok(Math.hypot(next.x-target.x,next.z-target.z)<.015,`movement blocked at route node ${i}/${route.length}: ${JSON.stringify({pose,node,next})}`);
    assert.ok(Math.abs(next.y-(node.y+shift))<level.surfaces.maxStep+.05,`wrong floor at node ${i}`);
    pose=next;
  }
  return pose;
}

test('all three original Poolrooms exit routes can be walked up and down with the actual capsule',()=>{
  for(const exitIndex of [0,1,2]) {
    const {level}=loadSource('level6',exitIndex),route=physics.findPath(level,level.spawn,level.exit);
    assert.ok(route.length>100);
    const pose=replayRoute(level,route);
    assert.equal(level.exitIndex,exitIndex);
    assert.ok(level.navigation.exitProjectionMeters<.5,'original exit is not relocated');
    assert.ok(level.exitRule.bounds.some(b=>pose.x>=b.min[0]-.26&&pose.x<=b.max[0]+.26&&pose.z>=b.min[2]-.26&&pose.z<=b.max[2]+.26&&pose.y+1.7>=b.min[1]&&pose.y<=b.max[1]),'walked feet/body must enter original exit trigger');
  }
});

test('real 110m stairs preserve floors across repeated 100m tiles and retain the -2000 fall ending',()=>{
  const {level,meta}=loadSource('level9');
  let high=null,low=null;
  for(const id of level.openNodes) { const p=physics.navigationPoint(level,id);if(!high||p.y>high.y)high=p;if(!low||p.y<low.y)low=p; }
  assert.ok(high.y-low.y>100,'the layer graph must not collapse the staircase to one floor');
  const route=physics.findPath(level,level.spawn,high);
  assert.ok(route.length>1000);
  for(const shift of [0,100,-100]) {
    const pose=replayRoute(level,route,shift);
    assert.ok(Math.abs(pose.y-high.y-shift)<.05);
  }
  assert.equal(level.exitRule.kind,'fall-end');
  assert.equal(level.exit.y,-2000);
  assert.equal(level.exitNode,null);
  assert.deepEqual(level.exitRule.bounds,meta.loop.oneTimeEndGame[0].bounds);
  let falling={x:20,y:level.spawn.y,z:20,vy:0},crossed=false;
  assert.equal(physics.groundAt(level,20,20,falling.y),null,'outside the tower is air, not an invisible boundary wall');
  for(let i=0;i<200&&falling.y>-2003;i++) {
    const next=physics.moveWithCollision(level,falling,{x:20,z:20},.26,{dt:.1,verticalVelocity:falling.vy});
    if(falling.y+1.7>=-2000.5&&next.y<=-1997.8863)crossed=true;
    falling=next;
  }
  assert.ok(crossed&&falling.y<-2000,'gravity must reach the real ending height without spawning onto a repeated fake ground plane');
});
