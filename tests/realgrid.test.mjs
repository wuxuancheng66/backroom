import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildRealLevel } from '../shared/realgrid.js';
import * as physics from '../shared/levelgen.js';

function fixture({ width = 40, height = 30, spawn = {x: 13.125, z: -4.875}, file = 'level4' } = {}) {
  const grid = new Uint8Array(width * height).fill(1);
  // A small room and narrow, traversable corridor; the centre of the map is a wall.
  for (let r = 2; r <= 13; r++) for (let c = 2; c <= 12; c++) grid[r * width + c] = 0;
  for (let r = 10; r <= 13; r++) for (let c = 12; c <= 35; c++) grid[r * width + c] = 0;
  for (let r = 9; r <= 24; r++) for (let c = 27; c <= 35; c++) grid[r * width + c] = 0;
  const bytes = new Uint8Array(Math.ceil(grid.length / 8));
  grid.forEach((v, i) => { bytes[i >> 3] |= v << (7 - (i & 7)); });
  return { bytes, meta: { gridW: width, gridH: height, cell: .25, x0: 10, z0: -8, level: file, spawn } };
}

function sourceOptions(meta,dir) {
  return meta.navigation?.file ? {navigationBytes:fs.readFileSync(new URL(meta.navigation.file,dir))} : {};
}

test('a real room narrower than the previous 2.5m threshold still receives a safe spawn', () => {
  const {bytes,meta}=fixture();
  const l=buildRealLevel(bytes,meta,'REGRESSION');
  assert.equal(l.isWall(...l.spawnCell),0,'must not fall back to the blocked centre cell');
  assert.ok(physics.canOccupy(l,l.spawn.x,l.spawn.z));
  assert.ok(physics.findPath(l,l.spawn,l.exit).length > 4);
  assert.equal(l.def.file,'level4');
  assert.equal(l.level,3);
  assert.equal(l.fuses.length,4);
  for(const f of l.fuses) {
    const w={x:l.x0+(f.c+.5)*l.cell,z:l.z0+(f.r+.5)*l.cell};
    assert.ok(physics.canOccupy(l,w.x,w.z));
    assert.ok(physics.findPath(l,l.spawn,w).length);
  }
});

test('seeds deterministically place objectives only on maps with a fuse box', () => {
  const {bytes,meta}=fixture({file:'level2'});
  const a=buildRealLevel(bytes,meta,'SAME'),b=buildRealLevel(bytes,meta,'SAME');
  assert.equal(a.fuses.length,0);
  assert.deepEqual(a.spawn,b.spawn);
  assert.deepEqual(a.exit,b.exit);
  assert.equal(a.level,1);
});

test('malformed or entirely blocked data fails explicitly instead of spawning in a wall',()=>{
  assert.throws(()=>buildRealLevel(new Uint8Array(1),{gridW:20,gridH:20,cell:.25,x0:0,z0:0},'BAD'),/grid|格网|碰撞|length/i);
  assert.throws(()=>buildRealLevel(new Uint8Array(50).fill(255),{gridW:20,gridH:20,cell:.25,x0:0,z0:0},'BAD'),/walk|通行|出生|grid|格网/i);
});

test('the capsule catches diagonal corners missed by the old five-point probe',()=>{
  const grid=new Uint8Array(7*7);grid[3*7+3]=1;
  const l={cols:7,rows:7,cell:.25,x0:-1,z0:-1,grid,isWall(c,r){return c<0||r<0||c>=7||r>=7?1:grid[r*7+c];}};
  const x=-.25-.18,z=-.25-.18;
  assert.equal(physics.canOccupy(l,x,z,.26),false);
  assert.equal(physics.canOccupy(l,x-.05,z-.05,.26),true);
});

test('large frame movement cannot tunnel and retains sliding along a wall',()=>{
  const grid=new Uint8Array(12*12);for(let r=0;r<12;r++)grid[r*12+6]=1;
  const l={cols:12,rows:12,cell:.25,x0:10,z0:-8,grid,isWall(c,r){return c<0||r<0||c>=12||r>=12?1:grid[r*12+c];}};
  const p=physics.moveWithCollision(l,{x:11,z:-7},{x:12,z:-6.4},.26);
  assert.ok(p.x<11.25,JSON.stringify(p));
  assert.ok(p.z> -6.5,'blocked x must not stop the unblocked z axis');
  assert.equal(p.blockedX,true);
  assert.ok(physics.canOccupy(l,p.x,p.z,.26));
  assert.deepEqual(physics.moveWithCollision(l,{x:11,z:-7},{x:1e100,z:-7}),{x:11,z:-7,blockedX:true,blockedZ:true});
});

test('a long winding corridor stays reachable beyond an 8000-cell search budget',()=>{
  const cols=220,rows=220,grid=new Uint8Array(cols*rows).fill(1);
  for(let r=1;r<rows-1;r++) {
    if(r%2===1)for(let c=1;c<cols-1;c++)grid[r*cols+c]=0;
    else grid[r*cols+((r/2)%2 ? cols-2 : 1)]=0;
  }
  const l={cols,rows,cell:1,x0:-100,z0:-100,grid,isWall(c,r){return c<0||r<0||c>=cols||r>=rows?1:grid[r*cols+c];}};
  const path=physics.findPath(l,{x:-98.5,z:-98.5},{x:118.5,z:117.5});
  assert.ok(path.length>20000,'must not return no-path because of a visit cap');
  for(const {c,r} of path)assert.equal(grid[r*cols+c],0);
});

test('a legal player hugging a diagonal corner remains a reachable AI target',()=>{
  const cols=10,rows=10,grid=new Uint8Array(cols*rows);
  for(let c=0;c<cols;c++) {grid[c]=1;grid[(rows-1)*cols+c]=1;}
  for(let r=0;r<rows;r++) {grid[r*cols]=1;grid[r*cols+cols-1]=1;}
  grid[4*cols+4]=1;
  const l={cols,rows,cell:.25,x0:0,z0:0,grid,isWall(c,r){return c<0||r<0||c>=cols||r>=rows?1:grid[r*cols+c];}};
  l.navigationGrid=Uint8Array.from(grid,(_,i)=>physics.canOccupy(l,(i%cols+.5)*l.cell,(Math.floor(i/cols)+.5)*l.cell)?0:1);
  const target={x:.8,z:.8};
  assert.ok(physics.canOccupy(l,target.x,target.z));
  assert.equal(l.navigationGrid[3*cols+3],1,'cell centre is obstructed even though actual point is clear');
  assert.ok(physics.findPath(l,{x:1.75,z:1.75},target).length);
  assert.deepEqual(physics.findPath(l,{x:1.75,z:1.75},{x:1.125,z:1.125}),[],'wall input must never be projected through a wall');
});

test('opening a door updates movement, sight and pathfinding without welding it into the static grid',()=>{
  const cols=20,rows=9,grid=new Uint8Array(cols*rows).fill(1);
  for(let r=2;r<7;r++)for(let c=1;c<19;c++)grid[r*cols+c]=0;
  const l={cols,rows,cell:.25,x0:0,z0:0,grid,isWall(c,r){return c<0||r<0||c>=cols||r>=rows?1:grid[r*cols+c];},
    dynamicDoors:[{id:'door-a',open:false,bounds:[{min:[2.4,0,.5],max:[2.6,2,1.75],trigger:false}]}]};
  const a={x:1.5,z:1.125},b={x:3.5,z:1.125};
  assert.equal(physics.canOccupy(l,2.5,1.125),false);
  assert.equal(physics.hasLineOfSight(l,a,b),false);
  assert.deepEqual(physics.findPath(l,a,b),[]);
  l.dynamicDoors[0].open=true;
  assert.equal(physics.canOccupy(l,2.5,1.125),true);
  assert.equal(physics.hasLineOfSight(l,a,b),true);
  assert.ok(physics.findPath(l,a,b).length);
  l.dynamicDoors[0].open=false;
  assert.deepEqual(physics.findPath(l,a,b),[],'closing the same door invalidates its previous open path');
  l.dynamicDoors[0].bounds[0].min[0]=2.501;
  l.dynamicDoors[0].bounds[0].max[0]=2.502;
  assert.equal(physics.hasLineOfSight(l,a,b),false,'a thin closed door between sampling points still occludes sight');
  l.dynamicDoors[0].open=true;
  l.exitWalls=[{id:'inactive-exit-wall',open:false,bounds:[{min:[2.4,0,.5],max:[2.6,2,1.75],trigger:false}]}];
  assert.equal(physics.canOccupy(l,2.5,1.125),false,'opening an ordinary door does not remove an unselected exit wall');
  assert.deepEqual(physics.findPath(l,a,b),[]);
  l.exitWalls[0].open=true;
  assert.ok(physics.findPath(l,a,b).length,'only the selected exit activation removes its wall');
});

test('crouching collision is per actor and does not change another player standing beside a table',()=>{
  const cols=10,rows=10,grid=new Uint8Array(cols*rows),crouchGrid=grid.slice();
  grid[4*cols+4]=1;
  const l={cols,rows,cell:.5,x0:0,z0:0,grid,crouchGrid,isWall(c,r){return c<0||r<0||c>=cols||r>=rows?1:grid[r*cols+c];}};
  assert.equal(physics.canOccupy(l,2.25,2.25,.26),false);
  assert.equal(physics.canOccupy(l,2.25,2.25,.26,{crouch:true}),true);
  assert.equal(physics.canOccupy(l,2.25,2.25,.26),false,'standing player retains standing collision');
  const p=physics.moveWithCollision(l,{x:1.5,z:2.25},{x:2.25,z:2.25},.26,{crouch:true});
  assert.ok(Math.abs(p.x-2.25)<1e-6);
});

test('each rebuilt scene has a safe, reachable spawn, exit and required objectives',t=>{
  let checked=0;
  for (const def of physics.LEVELS) {
    const dir=new URL(`../web/rebuilt/${def.file}/`,import.meta.url);
    if(!fs.existsSync(new URL('scene.json',dir)))continue;
    checked++;
    const meta=JSON.parse(fs.readFileSync(new URL('scene.json',dir)));
    const l=buildRealLevel(fs.readFileSync(new URL('grid.bin',dir)),meta,'TAKEOVER',def.id,sourceOptions(meta,dir));
    // This assertion checks potential routes after the player opens doors.
    // Closed-door blocking and reopening are covered separately above.
    for(const door of l.dynamicDoors)door.open=true;
    assert.ok(physics.canOccupy(l,l.spawn.x,l.spawn.z),def.file+' spawn');
    if(l.exitRule.kind!=='fall-end') {
      assert.ok(physics.canOccupy(l,l.exit.x,l.exit.z,.26,{y:l.exit.y}),def.file+' exit');
      assert.ok(physics.findPath(l,l.spawn,l.exit).length,def.file+' route');
    } else {
      assert.equal(l.exit.y,l.exitRule.source.y);
      assert.equal(l.exitNode,null,'fall end is not projected to a standing node');
    }
    assert.equal(l.fuses.length,l.objective.collectibleTotal,def.file+' collectibles');
    assert.equal(l.objective.initialInserted+l.fuses.length,l.objective.required,def.file+' fuse box can be completed');
    if(def.file==='level4') {
      assert.equal(l.objective.required,4);
      assert.equal(l.objective.initialInserted,1);
      assert.equal(l.fuses.length,3);
      assert.deepEqual(l.objective.insertedSlots,[true,false,false,false]);
      assert.equal(l.exitRule.allPlayersRequired,true);
    }
    for(const f of l.fuses) {
      const p={x:l.x0+(f.c+.5)*l.cell,z:l.z0+(f.r+.5)*l.cell,...(l.supportsLayers?{y:f.anchor.y}:{})};
      assert.ok(physics.canOccupy(l,p.x,p.z),def.file+' fuse radius clearance');
      assert.ok(physics.findPath(l,l.spawn,p).length,def.file+' fuse route');
      if(f.authored) {
        assert.ok(f.projectionMeters <= 1.6,`${def.file}: original fuse (${f.x}, ${f.z}) is ${f.projectionMeters.toFixed(3)}m from reachable floor, beyond pickup distance`);
        assert.deepEqual(f.anchor,p);
      }
    }
    t.diagnostic(`${def.file}: ${l.navigation.componentCells} reachable cells, spawn projection ${l.navigation.spawnProjectionMeters ?? 'no original marker'}m`);
  }
  if(!checked)t.skip('等待同源场景与碰撞恢复数据，当前合成测试不代表原版关卡已验收');
});

test('original exit trigger volumes can actually be reached without moving the exits',t=>{
  const failures=[];
  let checked=0;
  for(const def of physics.LEVELS) {
    const dir=new URL(`../web/rebuilt/${def.file}/`,import.meta.url);
    if(!fs.existsSync(new URL('scene.json',dir)))continue;
    const meta=JSON.parse(fs.readFileSync(new URL('scene.json',dir)));
    const l=buildRealLevel(fs.readFileSync(new URL('grid.bin',dir)),meta,'TAKEOVER',def.id,sourceOptions(meta,dir));
    if(!l.exitRule.bounds.length||l.exitRule.kind==='fall-end')continue;
    checked++;
    let reachable=false;
    for(const i of l.supportsLayers?l.openNodes:l.openCells) {
      const p=l.supportsLayers?physics.navigationPoint(l,i):{x:l.x0+(i%l.cols+.5)*l.cell,z:l.z0+(Math.floor(i/l.cols)+.5)*l.cell,y:0};
      const {x,z,y}=p;
      if(l.exitRule.bounds.some(b=>x>=b.min[0]-physics.PLAYER_RADIUS&&x<=b.max[0]+physics.PLAYER_RADIUS&&
          z>=b.min[2]-physics.PLAYER_RADIUS&&z<=b.max[2]+physics.PLAYER_RADIUS&&
          (!l.supportsLayers || y+1.7>=b.min[1]&&y<=b.max[1]))) { reachable=true;break; }
    }
    if(!reachable)failures.push(`${def.file}/${l.exitRule.name}: original trigger cannot be touched from reachable floor (anchor projected ${l.navigation.exitProjectionMeters.toFixed(3)}m)`);
  }
  if(!checked)t.skip('源出口trigger数据尚未恢复');
  assert.deepEqual(failures,[]);
});
