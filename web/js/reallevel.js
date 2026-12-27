// Loads level geometry (level1 = Level 0, baked static batches).
import * as THREE from '../vendor/three.module.js';
import { limitImageLoad } from './asset-limit.js';


// per-vertex lightmap sampling is coarse; flip with ?lm=1 to compare against the dynamic rig
const USE_LIGHTMAP = !/[?&]lm=0/.test(typeof location !== 'undefined' ? location.search : '');  // baked lighting by default

const MAT_STYLE = {
  m001: { tex: 't004', color: 0xf3e7c2, rough: 0.92, emis: 0x120f08, emisI: 0.6 },
  m040: { tex: 't154', color: 0xf7ebc4, rough: 0.9, emis: 0x141007, emisI: 0.5 },
  m041: { tex: 't154', color: 0xe8dcb4, rough: 0.9 },
  m042: { tex: 't154', color: 0xd9cda6, rough: 0.9 },
  m039: { tex: 't141', color: 0x7d6f4e, rough: 0.85 },
  m200: { tex: 't141', color: 0x6a5334, rough: 0.8 },
  m033: { tex: 't171', color: 0xe6e2d6, rough: 1.0, emis: 0x4a4331, emisI: 0.95 },
  m030: { tex: 't026', color: 0xffffff, rough: 0.4, emis: 0xfff0b0, emisI: 3.2 },
  m035: { tex: 't062', color: 0x8a7550, rough: 1 },
  m038: { tex: 't141', color: 0x8b8b84, rough: 0.7, metal: 0.4 },
  m037: { tex: 't141', color: 0x7b6b4a, rough: 0.8 },
  m055: { color: 0x6b6b6b, rough: 1 },
  'x002': { color: 0x050505, rough: 1 },
};

const texCache = new Map();
function tex(name) {
  if (!texCache.has(name)) {
    const t = new THREE.TextureLoader().load(`/tex/${name}.png`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    texCache.set(name, t);
  }
  return texCache.get(name);
}

export async function fetchRealLevel(base = '/level1v2') {
  const res = await fetch(`${base}/scene.json`);
  if (!res.ok) return null;
  return res.json();
}

// Builds the Level 0 render meshes (baked static batches + instanced props) and lights.
const WALL_MATS = new Set(['m001','m040','m041','m042','m039']);

export async function buildRealScene(sceneData, spawnPoint, base = '/level1v2', onProgress = () => {}) {
  if (sceneData.source === 'batch-v3') {
    return buildRestoredScene(sceneData, base, onProgress);
  }
  const group = new THREE.Group();
  const matCache = new Map();
  const material = (name) => {
    if (matCache.has(name)) return matCache.get(name);
    const style = MAT_STYLE[name] || {};
    const d = (sceneData.materials || {})[name] || {};
    const texName = style.tex || d.tex;
    const c = d.color || [1, 1, 1, 1];
    const m = new THREE.MeshStandardMaterial({
      map: texName ? tex(texName) : null,
      color: style.color ? new THREE.Color(style.color) : new THREE.Color(c[0], c[1], c[2]),
      roughness: style.rough ?? 0.92,
      metalness: style.metal ?? 0,
      emissive: style.emis ?? 0x000000,
      emissiveIntensity: style.emisI ?? 0,
      side: THREE.DoubleSide,
    });
    matCache.set(name, m);
    return m;
  };

  const entries = Object.entries(sceneData.meshes);
  const geos = new Map();
  // per-mesh: baked meshes carry vertex colours from the Bakery lightmap, props stay layout 1
  await Promise.all(entries.map(async ([name, m]) => {
    const buf = await (await fetch(`${base}/${m.file}?v=${sceneData.stamp || 3}`)).arrayBuffer();
    const f = new Float32Array(buf);
    const n = m.count;
    const baked = m.layout === 2;          // 11-float layout, parsed regardless of the material choice
    const g = new THREE.BufferGeometry();
    if (baked) {
      const stride = 11;                     // pos3 nrm3 uv2 col3
      for (let i = 0; i < n; i++) { /* layout is flat */ }
      const a = new Float32Array(buf);
      const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3);
      const uv = new Float32Array(n * 2), col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const o = i * stride;
        pos[i*3] = a[o]; pos[i*3+1] = a[o+1]; pos[i*3+2] = a[o+2];
        nrm[i*3] = a[o+3]; nrm[i*3+1] = a[o+4]; nrm[i*3+2] = a[o+5];
        uv[i*2] = a[o+6]; uv[i*2+1] = a[o+7];
        col[i*3] = a[o+8]; col[i*3+1] = a[o+9]; col[i*3+2] = a[o+10];
      }
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, n * stride * 4), 1));
    } else {
      g.setAttribute('position', new THREE.BufferAttribute(f.subarray(0, n * 3), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(f.subarray(n * 3, n * 6), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(f.subarray(n * 6, n * 8), 2));
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, n * 8 * 4), 1));
    }
    g.computeBoundingSphere();
    geos.set(name, g);
  }));

  // baked batches: identity transform, one material per mesh
  const propNames = new Set((sceneData.instances || []).map(i => i.m));
  const batchMat = new Map();
  for (const [n, m] of Object.entries(sceneData.meshes)) if (m.mat) batchMat.set(n, m.mat);
  for (const [name, m] of entries) {
    if (propNames.has(name)) continue;      // instanced props are handled below
    const g = geos.get(name);
    if (!g) continue;
    const matName = batchMat.get(name) || 'Material';
    let mat = material(matName);
    if (m.layout === 2 && USE_LIGHTMAP) {
      // baked level: albedo * lightmap, no dynamic lights
      mat = new THREE.MeshBasicMaterial({
        map: mat.map,
        color: new THREE.Color(0xffffff),
        vertexColors: true,
        side: THREE.DoubleSide,
        toneMapped: true,
      });
      mat.color.multiplyScalar(1.75);   // calibrated against the store screenshots (mean 0.386)
    }
    const mesh = new THREE.Mesh(g, mat);
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }

  // props: instanced per (mesh, material) — disabled until their transforms are trustworthy
  const byPair = new Map();
  //
  const hasProps = !!(sceneData.instances && sceneData.instances[0] && sceneData.instances[0].mat);
  const PROPS_OFF = true;   // the batches already contain the trim pieces; instancing them again z-fights   // baseboard trims: baked into the batches already, instancing adds artefacts
  const camAt = spawnPoint || sceneData.spawn || { x: 0, z: 0 };
  let dropped = 0;
  for (const inst of (PROPS_OFF ? [] : sceneData.instances)) {
    const M = inst.M;
    const sx = Math.hypot(M[0], M[1], M[2]);
    const sy = Math.hypot(M[4], M[5], M[6]);
    const sz = Math.hypot(M[8], M[9], M[10]);
    if (!isFinite(sx + sy + sz) || sx < 0.05 || sy < 0.05 || sz < 0.05) { dropped++; continue; }
    if (Math.abs(M[12]) > 300 || Math.abs(M[14]) > 300 || Math.abs(M[13]) > 60) { dropped++; continue; }
    const geo = geos.get(inst.m);
    let ok = true;
    if (geo) {
      if (!geo.boundingBox) geo.computeBoundingBox();
      const bb = geo.boundingBox;
      const size = new THREE.Vector3().subVectors(bb.max, bb.min);
      const scaled = new THREE.Vector3(size.x * sx, size.y * sy, size.z * sz);
      if (scaled.x > 400 || scaled.y > 400 || scaled.z > 400) ok = false;    // only true outliers
      const centre = new THREE.Vector3().addVectors(bb.max, bb.min).multiplyScalar(0.5).applyMatrix4(new THREE.Matrix4().fromArray(M));
      const half = scaled.clone().multiplyScalar(0.5);
      const inside = Math.abs(camAt.x - centre.x) < half.x + 0.4 && Math.abs(camAt.z - centre.z) < half.z + 0.4 && centre.y - half.y < 2.2;
      if (inside) ok = false;                       // would swallow the player
    }
    if (!ok) { dropped++; continue; }
    const key = inst.m + '|' + ((sceneData.meshes[inst.m] || {}).mat || 'Material');
    if (!byPair.has(key)) byPair.set(key, []);
    byPair.get(key).push(M);
  }
  if (!PROPS_OFF) console.info(`props: ${sceneData.instances.length - dropped} placed, ${dropped} rejected`);
  for (const [key, mats] of byPair) {
    const [meshName, matName] = key.split('|');
    const g = geos.get(meshName);
    if (!g) continue;
    const im = new THREE.InstancedMesh(g, material(matName), mats.length);
    const m4 = new THREE.Matrix4();
    mats.forEach((M, i) => { m4.fromArray(M); im.setMatrixAt(i, m4); });
    im.instanceMatrix.needsUpdate = true;
    group.add(im);
  }

  // ---- spawn: nearest point to the authored SpawnArea with real clearance (wall-vertex hash)
  const BUCKET = 2, buckets = new Map();
  for (const [name, m] of entries) {
    if (!WALL_MATS.has(m.mat)) continue;
    const g = geos.get(name);
    if (!g) continue;
    const p = g.attributes.position.array;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      if (y < 0.25 || y > 2.2) continue;
      const k = `${Math.floor(x / BUCKET)}:${Math.floor(z / BUCKET)}`;
      let b = buckets.get(k); if (!b) { b = []; buckets.set(k, b); }
      b.push(x, z);
    }
  }
  const clearanceAt = (x, z) => {
    const bx = Math.floor(x / BUCKET), bz = Math.floor(z / BUCKET);
    let best = 9;
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      const b = buckets.get(`${bx + dx}:${bz + dz}`);
      if (!b) continue;
      for (let i = 0; i < b.length; i += 2) {
        const d = Math.hypot(b[i] - x, b[i + 1] - z);
        if (d < best) best = d;
      }
    }
    return best;
  };
  let pick = { x: spawnPoint.x, z: spawnPoint.z, score: -1 };
  for (let r = 0; r <= 8; r++) {
    for (let a = 0; a < (r === 0 ? 1 : 16); a++) {
      const x = spawnPoint.x + Math.cos(a / 16 * Math.PI * 2) * r * 0.6;
      const z = spawnPoint.z + Math.sin(a / 16 * Math.PI * 2) * r * 0.6;
      const c = clearanceAt(x, z);
      if (c > pick.score) pick = { x, z, score: c };
      if (c >= 2.2) { r = 99; break; }
    }
  }

  return { group, lights: sceneData.lights || [], spawn: null };   // spawn comes from the shared grid builder
}

// Static-batch ranges exported directly from the scene. TEXCOORD1 in
// a  static batch already contains the atlas transform: applying it a
// second time samples another room's lighting. Keep it intact, per pixel.
async function buildRestoredScene(sceneData, base, onProgress) {
  // View-space beam adds light to the baked scene only while the torch is on.
  const torch = { value: 0 };
  const minimumLight = { value: sceneData.level === 'level4' ? 0.045 : 0 };
  const imageKeys = new Set();
  for(const mesh of Object.values(sceneData.meshes||{})) {
    if(mesh.lightmap)imageKeys.add('lm:'+mesh.lightmap);
    const file=sceneData.materials[mesh.mat]?.texture;if(file)imageKeys.add('tex:'+file);
  }
  const total=Object.keys(sceneData.meshes||{}).length+imageKeys.size;
  let finished=0;
  const progress=()=>onProgress(++finished,total);
  const group = new THREE.Group();
  group.name = `restored-${sceneData.level}`;
  const textures = new Map();
  const textureLoads = [];
  const materials = new Map();
  const doorGroups = new Map();
  const exitGroups = new Map();
  const exitWallGroups = new Map();
  const subgroup = (map, id, name) => {
    if (!map.has(id)) {
      const value = new THREE.Group();
      value.name = `${name}-${id}`;
      group.add(value);
      map.set(id, value);
    }
    return map.get(id);
  };
  for (const def of sceneData.doors || []) {
    const door = new THREE.Group();
    door.name = `door-${def.go}`;
    door.position.set(def.x, def.y, def.z);
    door.userData.definition = def;
    (def.activationRoot === undefined ? group : subgroup(exitGroups, def.activationRoot, 'exit')).add(door);
    doorGroups.set(def.go, door);
  }
  const texture = (file, lightmap = false) => {
    const key = `${lightmap ? 'lm' : 'tex'}:${file}`;
    if (textures.has(key)) return textures.get(key);
    const value = new THREE.Texture();
    const pending = limitImageLoad(() => new THREE.ImageLoader().loadAsync(`${base}/${file}`))
      .then(image => { value.image = image; value.needsUpdate = true; progress(); return value; });
    // Observe failures immediately while geometry is still downloading. The
    //
    pending.catch(() => {});
    textureLoads.push(pending);
    value.userData.ownedByObject = true;
    // The  atlases carry m_ColorSpace=1, just like _MainTex; raw normal
    // maps carry 0. Decode the gamma-encoded dLDR atlas before the linear-space
    // 4.59 multiplier. Treating it as raw linear data lifts every dark region.
    value.colorSpace = lightmap && sceneData.lightmapColorSpace === 'linear'
      ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    value.wrapS = value.wrapT = lightmap ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    value.anisotropy = lightmap ? 2 : 8;
    if (lightmap) value.channel = 1;
    textures.set(key, value);
    return value;
  };
  const material = (mesh) => {
    const key = `${mesh.mat}|${mesh.lightmap || ''}`;
    if (materials.has(key)) return materials.get(key);
    const def = sceneData.materials[mesh.mat];
    if (!def) throw new Error(`Missing material: ${mesh.mat}`);
    const color = def.color || [1, 1, 1, 1];
    const value = new THREE.MeshBasicMaterial({
      name: def.name,
      color: new THREE.Color(color[0], color[1], color[2]),
      map: def.texture ? texture(def.texture) : null,
      lightMap: mesh.lightmap ? texture(mesh.lightmap, true) : null,
      lightMapIntensity: sceneData.lightmapIntensity ?? 4.59,
      alphaTest: def.alphaTest ? def.cutoff ?? 0.5 : 0,
      side: THREE.DoubleSide,
    });
    value.customProgramCacheKey = () => 'backroom-baked-torch';
    value.onBeforeCompile = shader => {
      shader.uniforms.playerTorch = torch;
      shader.uniforms.minimumRoomLight = minimumLight;
      shader.vertexShader = 'varying vec3 vTorchView;\n' + shader.vertexShader.replace(
        '#include <project_vertex>', '#include <project_vertex>\nvTorchView = mvPosition.xyz;');
      shader.fragmentShader = 'uniform float playerTorch;\nuniform float minimumRoomLight;\nvarying vec3 vTorchView;\n' +
        shader.fragmentShader.replace('#include <opaque_fragment>', `
          outgoingLight = max(outgoingLight, diffuseColor.rgb * minimumRoomLight);
          if (playerTorch > 0.0) {
            float distanceToEye = max(length(vTorchView), 0.001);
            float cone = smoothstep(0.90, 0.98, -vTorchView.z / distanceToEye);
            float falloff = (1.0 - smoothstep(8.0, 26.0, distanceToEye)) /
              (1.0 + 0.04 * distanceToEye * distanceToEye);
            outgoingLight += diffuseColor.rgb * vec3(1.0, 0.93, 0.80) * (playerTorch * cone * falloff);
          }
          #include <opaque_fragment>`);
    };
    //
    // albedo rather than acquiring the old moving pool of artificial lights.
    if (!mesh.lightmap) value.color.multiplyScalar(0.65);
    materials.set(key, value);
    return value;
  };
  try {
    const entries = Object.entries(sceneData.meshes || {});
    let next = 0;
    const load = async () => {
      while (next < entries.length) {
        const [name, meta] = entries[next++];
        const response = await fetch(`${base}/${meta.file}`);
        if (!response.ok) throw new Error(`Scene geometry ${response.status}: ${meta.file}`);
        const buffer = await response.arrayBuffer();
        const vertexBytes = meta.count * 10 * Float32Array.BYTES_PER_ELEMENT;
        if (meta.layout !== 3 || buffer.byteLength !== vertexBytes + meta.tris * 3 * Uint32Array.BYTES_PER_ELEMENT) {
          throw new Error(`Invalid scene geometry layout: ${meta.file}`);
        }
        const vertices = new THREE.InterleavedBuffer(new Float32Array(buffer, 0, meta.count * 10), 10);
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(vertices, 3, 0));
        geometry.setAttribute('normal', new THREE.InterleavedBufferAttribute(vertices, 3, 3));
        geometry.setAttribute('uv', new THREE.InterleavedBufferAttribute(vertices, 2, 6));
        geometry.setAttribute('uv1', new THREE.InterleavedBufferAttribute(vertices, 2, 8));
        geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(buffer, vertexBytes), 1));
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        const mesh = new THREE.Mesh(geometry, material(meta));
        mesh.name = name;
        mesh.matrixAutoUpdate = false;
        const door = meta.dynamicDoor === undefined ? null : doorGroups.get(meta.dynamicDoor);
        const parent = door || (meta.runtimeExitRoot !== undefined
          ? subgroup(exitGroups, meta.runtimeExitRoot, 'exit')
          : meta.hiddenByExitRoot !== undefined
            ? subgroup(exitWallGroups, meta.hiddenByExitRoot, 'exit-wall') : group);
        parent.add(mesh);
        progress();
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, entries.length) }, load));
    await Promise.all(textureLoads);
  } catch (error) {
    group.traverse((object) => { if (object.geometry) object.geometry.dispose(); });
    for (const value of materials.values()) value.dispose();
    for (const value of textures.values()) value.dispose();
    throw error;
  }
  group.userData.source = sceneData.source;
  group.userData.stats = sceneData.stats;
  group.userData.staticLighting = true;
  const doors = (sceneData.doors || []).map((def) => ({
    id: def.go,
    group: doorGroups.get(def.go),
    closedRotation: 0,
    openRotation: -(def.targetRotation || 90) * Math.PI / 180,
    definition: def,
  }));
  const selectExit = (id) => {
    for (const [root, value] of exitGroups) value.visible = root === id;
    for (const [root, value] of exitWallGroups) value.visible = root !== id;
    group.userData.activeExitRoot = id;
  };
  selectExit(sceneData.activeExitRoot ?? sceneData.exits?.find((entry) => entry.activationRoot !== undefined)?.activationRoot);
  return { group, lights: [], spawn: null, staticLighting: true, doorGroups, doors, exitGroups, exitWallGroups, selectExit, torch };
}
