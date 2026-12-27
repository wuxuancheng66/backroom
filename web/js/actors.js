// Original prefab geometry, skin bindings and controller motion tracks.
import * as THREE from '../vendor/three.module.js';
import { limitImageLoad } from './asset-limit.js';

const resources = new Map();
let catalogPromise;
async function json(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Asset ${response.status}: ${url}`);
  return response.json();
}
export function releaseUnusedSourceModels(keepFiles = new Set()) {
  for (const [file, promise] of [...resources.entries()]) {
    if (keepFiles.has(file)) continue;
    resources.delete(file);
    Promise.resolve(promise).then(model => model?.dispose?.()).catch(() => {});
  }
}

export function loadActorCatalog() {
  if (!catalogPromise) catalogPromise = json('/actors/manifest.json').catch(error => { catalogPromise = null; throw error; });
  return catalogPromise;
}

export async function loadSourceModel(file) {
  if (resources.has(file)) return resources.get(file);
  const promise = loadModel(file).catch(error => { resources.delete(file); throw error; });
  resources.set(file, promise);
  return promise;
}
async function loadModel(file) {
  const data = await json(file), base = file.slice(0, file.lastIndexOf('/') + 1);
  const textureLoader = new THREE.TextureLoader();
  const textures = new Map(), materials = new Map();
  const materialEntries = await Promise.all(Object.entries(data.materials || {}).map(async ([key, definition]) => {
    let map = null;
    if (definition.texture) {
      const path = base + definition.texture;
      if (!textures.has(path)) textures.set(path, limitImageLoad(() => textureLoader.loadAsync(path)));
      map = await textures.get(path);
      map.colorSpace = THREE.SRGBColorSpace;
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      if (definition.tile) {
        map.repeat.set(definition.tile[0], definition.tile[1]);
        map.offset.set(definition.tile[2], definition.tile[3]);
      }
    }
    const c = definition.color || [1, 1, 1, 1];
    const material = new THREE.MeshStandardMaterial({ name: definition.name, map,
      color: new THREE.Color(c[0], c[1], c[2]), roughness: definition.roughness ?? 0.8,
      metalness: definition.metalness ?? 0, side: THREE.DoubleSide });
    material.userData.sharedActor = true;
    return [key, material];
  }));
  for (const [key, material] of materialEntries) materials.set(key, material);
  const geometries = await Promise.all((data.meshes || []).map(async mesh => {
    const response = await fetch(base + mesh.file);
    if (!response.ok) throw new Error(`Model geometry ${response.status}: ${mesh.file}`);
    const bytes = await response.arrayBuffer();
    const vertexBytes = mesh.vertices * mesh.stride * 4;
    if (mesh.stride !== 16 || bytes.byteLength !== vertexBytes + mesh.indices * 4) throw new Error('Invalid source model layout');
    const interleaved = new THREE.InterleavedBuffer(new Float32Array(bytes, 0, mesh.vertices * mesh.stride), mesh.stride);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(interleaved, 3, 0));
    geometry.setAttribute('normal', new THREE.InterleavedBufferAttribute(interleaved, 3, 3));
    geometry.setAttribute('uv', new THREE.InterleavedBufferAttribute(interleaved, 2, 6));
    if (mesh.bones.length) {
      geometry.setAttribute('skinWeight', new THREE.InterleavedBufferAttribute(interleaved, 4, 8));
      geometry.setAttribute('skinIndex', new THREE.InterleavedBufferAttribute(interleaved, 4, 12));
    }
    geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(bytes, vertexBytes), 1));
    mesh.submeshes.forEach((submesh, index) => geometry.addGroup(submesh.start, submesh.count, index));
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    geometry.userData.sharedActor = true;
    return geometry;
  }));
  return {
    data,
    dispose() {
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials.values()) material.dispose();
      for (const texPromise of textures.values()) {
        Promise.resolve(texPromise).then(t => t?.dispose?.()).catch(() => {});
      }
      materials.clear();
      textures.clear();
    },
    create() {
      const group = new THREE.Group(); group.name = data.name;
      const nodes = new Map();
      for (const definition of data.nodes) {
        const node = definition.bone ? new THREE.Bone() : new THREE.Group();
        node.name = definition.name;
        // Serialized prefab roots can retain their editor placement (creature
        // has a 13m offset). Runtime spawn coordinates replace that translation;
        //
        node.position.fromArray(definition.parent === null ? [0,0,0] : definition.position);
        node.quaternion.fromArray(definition.quaternion);
        node.scale.fromArray(definition.scale);
        node.visible = definition.active !== false;
        nodes.set(definition.id, node);
      }
      for (const definition of data.nodes) (nodes.get(definition.parent) || group).add(nodes.get(definition.id));
      const skinned = [];
      data.meshes.forEach((definition, index) => {
        const material = definition.submeshes.map(submesh => materials.get(submesh.material));
        const mesh = definition.bones.length
          ? new THREE.SkinnedMesh(geometries[index], material)
          : new THREE.Mesh(geometries[index], material);
        mesh.name = definition.name;
        (nodes.get(definition.node) || group).add(mesh);
        if (definition.bones.length) skinned.push([mesh, definition]);
      });
      group.updateMatrixWorld(true);
      for (const [mesh, definition] of skinned) {
        const bones = definition.bones.map(id => nodes.get(id));
        if (bones.some(bone => !bone)) throw new Error('Source skin references a missing bone');
        const inverses = definition.bindposes.map(matrix => new THREE.Matrix4().fromArray(matrix));
        mesh.bind(new THREE.Skeleton(bones, inverses), new THREE.Matrix4());
      }
      group.userData.animationStatus = data.animationStatus;
      group.userData.source = data.source;
      group.userData.nodesById = nodes;
      return group;
    },
  };
}

export class ActorLibrary {
  constructor() { this.models = new Map(); this.motions = new Map(); this.scene = null; }
  async loadScene(file) {
    const catalog = await loadActorCatalog();
    this.catalog = catalog;
    this.scene = catalog.scenes[file] || { actors: [], audio: [] };
    const needed = new Set(this.scene.actors.map(actor => actor.prefab));
    await Promise.all(this.scene.actors.map(async actor => {
      if (!this.models.has(actor.prefab)) {
        const definition = catalog.prefabs[actor.prefab];
        const [model, motion] = await Promise.all([
          loadSourceModel('/actors/' + definition.file),
          definition.motion ? json('/actors/' + definition.motion) : null,
        ]);
        this.models.set(actor.prefab, model);
        if (motion) this.motions.set(actor.prefab, motion);
      }
    }));
    // Release unused prefabs from earlier levels to keep GPU memory bounded across long runs.
    for (const prefab of [...this.models.keys()]) {
      if (needed.has(prefab)) continue;
      const definition = catalog.prefabs[prefab];
      const model = this.models.get(prefab);
      this.models.delete(prefab);
      this.motions.delete(prefab);
      if (definition?.file) resources.delete('/actors/' + definition.file);
      model?.dispose?.();
    }
    if(catalog.player && !this.player) this.player=await loadSourceModel('/actors/'+catalog.player.file);
    if(catalog.player && !this.player.data.meshes.length)throw new Error('Original player body is empty');
    return this.scene;
  }
  create(prefab) {
    const source = this.models.get(prefab);
    if (!source) throw new Error(`Actor prefab was not loaded: ${prefab}`);
    const group = source.create();
    const motion = this.motions.get(prefab);
    if (motion) {
      const mixer = new THREE.AnimationMixer(group), actions = new Map();
      for (const [state, clip] of Object.entries(motion)) {
        const tracks = clip.tracks.map(track => {
          const node = group.userData.nodesById.get(track.node);
          return new THREE.QuaternionKeyframeTrack(node.uuid + '.quaternion', track.times, track.values);
        });
        const action = mixer.clipAction(new THREE.AnimationClip(clip.name, clip.duration, tracks));
        action.timeScale = clip.speed;
        if (state === 'attack') { action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true; }
        actions.set(state, action);
      }
      group.userData.motion = { mixer, actions, state: null, swing: null };
      group.userData.animationStatus = 'controller clips mapped onto the prefab';
    }
    return group;
  }
  defaultPrefab() { return this.scene?.actors[0]?.prefab; }
}
