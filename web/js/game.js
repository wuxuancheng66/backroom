// First-person engine: renderer, corridor lighting rig, player controller, actors.
import * as THREE from '../vendor/three.module.js';
import { generateLevel, CELL, WALL_H, solidAt, canOccupy, isUnderTable, moveWithCollision } from '../../shared/levelgen.js';
import { buildLevel, buildEntity } from './levelview.js';
import { buildRealScene } from './reallevel.js';
import { AudioEngine } from './audio.js';
import { canAcceptInput, movementAxes, PositionHistory } from './client-state.js';
import { ActorLibrary, loadSourceModel, releaseUnusedSourceModels } from './actors.js';

const EYE = 1.62, CROUCH_EYE = 1.02, RADIUS = 0.26;
//
const WALK = 3.2, RUN = 5.4, CROUCH = 1.8;
const ACCEL = 14, FRICTION = 11;
const BASE_FOV = 76;
const KEY_COLOR_NAMES = ['red', 'blue', 'green', 'iron'];

export function mapEntityMotionState(state, distance) {
  if (state === 'attack') return 'attack';
  if (distance < 0.018) return 'idle';
  if (state === 'investigate' || state === 'search' || state === 'alert') return 'roam';
  if (state === 'chase' || state === 'roam') return state;
  return 'roam';
}

export class Game {
  constructor(container) {
    this.container = container;
    this.audio = new AudioEngine();
    this.clock = new THREE.Clock();
    this.keys = new Set();
    this.positionHistory = new PositionHistory();
    this.touchMove = { x: 0, y: 0 };
    this.touchRun = false;
    this.touchActive = false;
    this.inputSuppressed = false;
    this._loadVersion = 0;
    this.yaw = 0; this.pitch = 0;
    this.pos = new THREE.Vector3(0, 0, 0);
    this.vel = new THREE.Vector3();
    this._tmpAim = new THREE.Vector3();
    this._tmpLoopNeeded = new Set();
    this.verticalVelocity = 0;
    this.stamina = 100;
    this.exhausted = false;
    this.staminaCooldown = 0;
    this.eyeHeight = EYE;
    this.currentFov = BASE_FOV;
    this.crouch = false;
    this.bob = 0; this.stepAccum = 0;
    this.flashlightOn = false;
    this.remotes = new Map();
    this.entities = new Map();
    this.kittyObjects = new Map();
    this.kittySnapshot = null;
    this.puzzleModels = new Map();
    this.actorLibrary = new ActorLibrary();
    this.entityTarget = { x: 0, z: 0, st: 'idle' };
    this.entityPos = { x: 0, z: 0 };
    this.tension = 0;
    this.closestEntityDist = Infinity;
    this.closestEntityAlert = 'calm';
    this.chasingMe = false;
    this.selfId = null;
    this.shake = 0;
    this.localNoise = 0;
    this.serverNoise = null;
    this.micLevel = 0;
    this.noiseSpike = 0;
    this.lastHudAt = 0;
    this.lastHudSig = '';
    this.lastPromptAt = 0;
    this.interactPrompt = null;
    this.fuseTaken = [];
    this.keyTaken = [];
    this.carriedFuses = 0;
    this.exitOpen = false;
    this.state = 'idle';
    this.hidden = false;
    this.heartTimer = 0;
    this.levelData = null;
    this.hud = () => { };
    this.onLocalState = () => { };
    this.onEvent = () => { };
    this.dead = false;
    this.paused = false;
    this.initRenderer();
  }

  initRenderer() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.container.appendChild(this.renderer.domElement);
    this.canvas = this.renderer.domElement;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(76, window.innerWidth / window.innerHeight, 0.05, 220);
    this.camera.rotation.order = 'YXZ';

    this.ambient = new THREE.AmbientLight(0x6d6244, 0.55);
    this.scene.add(this.ambient);
    this.hemi = new THREE.HemisphereLight(0xfff0c0, 0x241d10, 0.30);
    this.scene.add(this.hemi);

    this.flash = new THREE.SpotLight(0xfff2cc, 0, 26, Math.PI / 7, 0.55, 1.4);
    this.flash.position.set(0, 0, 0);
    this.flashTarget = new THREE.Object3D();
    this.camera.add(this.flash);
    this.camera.add(this.flashTarget);
    this.flash.target = this.flashTarget;
    this.flashTarget.position.set(0, 0, -5);
    this.scene.add(this.camera);

    this.playerLight = new THREE.PointLight(0xffe9c0, 6, 11, 2);
    this.playerLight.position.set(0, 0.35, 0);
    this.camera.add(this.playerLight);

    // dynamic light rig: a handful of point lights repositioned onto nearby ceiling panels
    this.rig = [];
    for (let i = 0; i < 12; i++) {
      const l = new THREE.SpotLight(0xffffff, 0, 18, Math.PI / 5.2, 0.45, 1.5);
      const tgt = new THREE.Object3D();
      this.scene.add(tgt);
      l.target = tgt;
      l.userData.tgt = tgt;
      this.scene.add(l); this.rig.push(l);
    }
    this.rigTimer = 0;

    this.actorGroup = new THREE.Group();
    this.scene.add(this.actorGroup);

    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    this.canvas.addEventListener('click', () => {
      if (this.state !== 'playing' || this.dead) return;
      if (this.locked) this.interactAt(innerWidth / 2, innerHeight / 2);
      else this.requestLook();
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      this.keys.clear();
      this.onLockChange?.(this.locked);
    });
    window.addEventListener('blur', () => this.resetInput());
    document.addEventListener('mousemove', (e) => {
      if (!canAcceptInput(this, document.activeElement)) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch -= e.movementY * 0.0022;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch));
    });
  }

  resize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  onKey(e, down) {
    const k = e.code;
    if (!down) { this.keys.delete(k); return; }
    if (!canAcceptInput(this, e.target) || !canAcceptInput(this, document.activeElement)) return;
    if (!['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight', 'KeyC', 'KeyF', 'KeyE'].includes(k)) return;
    e.preventDefault();
    this.keys.add(k);
    if (e.repeat) return;
    if (k === 'KeyF') this.toggleFlashlight();
    if (k === 'KeyC') this.toggleCrouch();
    if (k === 'KeyE') this.interact();
  }

  resetInput() {
    this.keys.clear();
    this.touchMove = { x: 0, y: 0 };
    this.touchRun = false;
    this.vel.set(0, 0, 0);
  }

  requestLook() {
    try { this.canvas.requestPointerLock?.()?.catch?.(() => {}); } catch {}
  }

  beginLoading() {
    this.positionHistory.reset();
    this.audio.stopSourceLevel();
    this._loadVersion++;
    this.state = 'loading';
    this.paused = false;
    this.dead = false;
    this.exhausted = false;
    this.staminaCooldown = 0;
    this.tension = 0;
    this.chasingMe = false;
    this.closestEntityDist = Infinity;
    this.closestEntityAlert = 'calm';
    this.shake = 0;
    this.interactPrompt = null;
    this.lastHudSig = '';
    this.inputSuppressed = false;
    this.resetInput();
    this.clearActors();
  }

  stopRun() {
    this.audio.stopSourceLevel();
    this._loadVersion++;
    this.state = 'menu';
    this.paused = false;
    this.dead = false;
    this.exhausted = false;
    this.staminaCooldown = 0;
    this.tension = 0;
    this.chasingMe = false;
    this.closestEntityDist = Infinity;
    this.closestEntityAlert = 'calm';
    this.shake = 0;
    this.interactPrompt = null;
    this.localNoise = 0;
    this.serverNoise = null;
    this.micLevel = 0;
    this.lastHudSig = '';
    if (this.currentFov !== BASE_FOV) {
      this.currentFov = BASE_FOV;
      this.camera.fov = BASE_FOV;
      this.camera.updateProjectionMatrix();
    }
    this.resetInput();
    this.clearActors();
    document.exitPointerLock?.();
  }

  clearLevel() {
    for (const tile of this.loopTiles?.values() || []) tile.removeFromParent();
    this.loopTiles?.clear?.();
    this.loopTiles = new Map();
    this.loopSources = [];
    this.loopDefinition = null;
    this.fuseTaken = [];
    this.keyTaken = [];
    this.kittySnapshot = null;
    this.interactPrompt = null;
    for (const object of [this.levelGroup, this.dynamicLevelGroup, this.entityMesh]) {
      if (!object) continue;
      this.scene.remove(object);
      disposeTree(object, this.entityGeometry);
    }
    this.levelGroup = null;
    this.dynamicLevelGroup = null;
    this.entityMesh = null;
    this.levelBuilt = null;
  }

  reconcilePlayer(player, force = false) {
    if (!player) return;
    this.dead = player.alive === 0;
    if (player.st === 3 && !this.crouch && this.levelData && !canOccupy(this.levelData, player.x, player.z, RADIUS, { y: player.y || 0 })) this.crouch = true;
    if (Number.isFinite(player.noise)) this.serverNoise = player.noise;
    if (Number.isInteger(player.fuseCount)) this.carriedFuses = player.fuseCount;
    if (this.dead) { this.resetInput(); this.audio.stopActorSounds?.(); }
    const authoritative = player;
    if(force)this.positionHistory?.reset(true);
    else if(this.positionHistory) {
      player=this.positionHistory.reconcile(player,this.pos);
      if(!player)return;
    }
    const feetY = this.levelData?.supportsLayers && Number.isFinite(player.y) ? player.y : 0;
    if (Number.isFinite(player.x) && Number.isFinite(player.z)
      && (force || Math.hypot(player.x - this.pos.x, player.z - this.pos.z) > (Number.isInteger(player.seq)?0.001:0.8) || Math.abs(feetY - this.pos.y) > 0.4)) {
      const replay = !force && Number.isInteger(player.seq) && this.levelData
        ? moveWithCollision(this.levelData,{x:authoritative.x,y:feetY,z:authoritative.z},player,RADIUS,{crouch:this.crouch,dt:0}) : player;
      this.pos.set(replay.x, this.levelData?.supportsLayers && Number.isFinite(replay.y) ? replay.y : feetY, replay.z);
      this.vel.set(0, 0, 0);
      this.verticalVelocity = 0;
      this.camera.position.set(this.pos.x, this.pos.y + (this.crouch ? (this.crouchEye ?? CROUCH_EYE) : EYE), this.pos.z);
    }
  }

  toggleFlashlight() {
    if (!canAcceptInput(this, document.activeElement)) return;
    this.flashlightOn = !this.flashlightOn;
    this.audio.click();
    this.flash.intensity = this.flashlightOn ? 55 : 0;
    if (this.levelBuilt?.torch) this.levelBuilt.torch.value = this.flashlightOn ? 2.4 : 0;
    this.onEvent({ kind: 'flashlight', on: this.flashlightOn });
  }

  toggleCrouch() {
    if (!canAcceptInput(this, document.activeElement)) return;
    if (!this.crouch || !this.levelData || canOccupy(this.levelData, this.pos.x, this.pos.z, RADIUS, { y: this.pos.y })) {
      this.crouch = !this.crouch;
    }
  }

  interact(aim) {
    if (!canAcceptInput(this, document.activeElement)) return;
    this.noiseSpike = Math.min(1, this.noiseSpike + 0.35);
    this.onEvent({ kind: 'interact', aim });
  }

  interactCenter() {
    if (!canAcceptInput(this, document.activeElement)) return;
    this._tmpAim.set(0, 0, -1).applyEuler(this.camera.rotation);
    this.interact(this._tmpAim.toArray());
  }

  interactAt(clientX, clientY) {
    const view = this.canvas.getBoundingClientRect();
    this._tmpAim.set(
      (2 * (clientX - view.left) / view.width - 1) / this.camera.projectionMatrix.elements[0],
      (1 - 2 * (clientY - view.top) / view.height) / this.camera.projectionMatrix.elements[5], -1
    ).normalize().applyEuler(this.camera.rotation);
    this.interact(this._tmpAim.toArray());
  }

  // ---------------------------------------------------------------- level
  loadLevel(levelIndex, seed, spawn, opts = {}) {
    this.clearLevel();
    this.crouchEye = CROUCH_EYE;
    this.levelIndex = levelIndex;
    const level = generateLevel(levelIndex, seed);
    this.levelData = level;
    const built = buildLevel(level, level.def);
    this.levelGroup = built.group;
    this.levelBuilt = built;
    this.scene.add(this.levelGroup);
    this.panelLights = built.lights;

    const def = level.def;
    this.scene.fog = new THREE.Fog(def.fog, def.fogNear, def.fogFar);
    this.scene.background = new THREE.Color(def.fog);
    this.ambient.color.setHex(def.ambient);
    this.ambient.intensity = def.ambientI;
    this.hemi.intensity = def.style === 'garage' ? 0.5 : 0.28;
    for (const l of this.rig) { l.color.setHex(def.lightColor); l.distance = def.lightDist; l.intensity = def.lightI; }
    this.playerLight.color.setHex(def.lightColor);
    this.playerLight.intensity = def.style === 'pipes' ? 11 : def.style === 'garage' ? 7 : 6;
    this.playerLight.distance = def.style === 'pipes' ? 13 : 11;

    this.pos.set(spawn.x, 0, spawn.z);
    this.yaw = opts.yaw ?? this.openestYaw(level, spawn);
    this.pitch = 0;
    this.vel.set(0, 0, 0);
    this.stamina = 100; this.dead = false; this.crouch = false;
    this.audio.setLevel(def.style);
    this.audio.portal();
    this.rigTimer = 0;

    // entity visual
    if (this.entityMesh) { this.scene.remove(this.entityMesh); disposeTree(this.entityMesh); }
    this.entityMesh = buildEntity(def.style);
    this.entityMesh.visible = false;
    this.scene.add(this.entityMesh);
    this.entityPos = { x: level.exit.x, z: level.exit.z };
    this.entityTarget = { x: level.exit.x, z: level.exit.z, st: 'idle' };

    // exit + fuse visuals reset
    built.exitGroup.visible = false;
    for (const f of built.fuseMeshes) f.visible = true;
    this.state = 'playing';
    return level;
  }

  // ---------------------------------------------------------------- level
  async loadRealLevel(level, sceneMeta, base = '/level1v2') {
    const version = ++this._loadVersion;
    this.state = 'loading';
    this.resetInput();
    const nextModelEntries = Object.entries(sceneMeta.puzzleModels || {});
    const keepModelKeys = new Set(nextModelEntries.map(([key]) => key));
    const keepModelFiles = new Set();
    if (this.actorLibrary.catalog?.player?.file) keepModelFiles.add('/actors/' + this.actorLibrary.catalog.player.file);
    const [built] = await Promise.all([
      buildRealScene(sceneMeta, level.spawn, base, (done,total) => {
        if(version===this._loadVersion)this.onLoadProgress?.(done,total);
      }),
      this.actorLibrary.loadScene(level.def.file).then(scene => {
        for (const actor of scene.actors || []) {
          const file = this.actorLibrary.catalog?.prefabs?.[actor.prefab]?.file;
          if (file) keepModelFiles.add('/actors/' + file);
        }
        return scene;
      }),
      Promise.all(nextModelEntries.map(async ([key, model]) => {
        keepModelFiles.add(model.file);
        this.puzzleModels.set(key, await loadSourceModel(model.file));
      })),
    ]);
    if (version !== this._loadVersion) {
      disposeTree(built.group);
      return null;
    }
    for (const key of [...this.puzzleModels.keys()]) {
      if (!keepModelKeys.has(key)) this.puzzleModels.delete(key);
    }
    releaseUnusedSourceModels(keepModelFiles);
    built.selectExit?.(level.exit.activationRoot ?? level.exitRule?.source?.activationRoot);
    this.clearLevel();
    this.levelIndex = level.level;
    this.levelData = level;
    this.crouchEye = Number.isFinite(sceneMeta.crouch?.eyeHeight) ? sceneMeta.crouch.eyeHeight : CROUCH_EYE;
    this.levelGroup = built.group;
    this.scene.add(this.levelGroup);
    if (!level.supportsLayers && Number.isFinite(sceneMeta.floorY)) this.levelGroup.position.y = -sceneMeta.floorY;
    this.dynamicLevelGroup = new THREE.Group();
    this.scene.add(this.dynamicLevelGroup);
    //
    for (const note of level.puzzle?.notes || []) {
      const model = this.puzzleModels.get(note.modelKey);
      if (!model) continue;
      const item = model.create();
      item.position.set(note.x, note.y || 0, note.z);
      item.userData.noteIndex = note.index;
      this.dynamicLevelGroup.add(item);
    }
    this.loopDefinition = sceneMeta.loop || null;
    this.loopSources = (sceneMeta.loop?.meshKeys || []).map(key => this.levelGroup.getObjectByName(key)).filter(Boolean);
    this.loopTiles = new Map();

    // Original lightmaps stay fixed in world space. Do not add invented light panels.
    this.realLights = null;
    this.panelLights = [];
    for (const light of this.rig) light.intensity = 0;
    const def = level.def;
    this.scene.fog = new THREE.Fog(def.fog, def.fogNear, def.fogFar);
    this.scene.background = new THREE.Color(def.fog);
    this.ambient.color.setHex(def.ambient);
    const restored = sceneMeta.source === 'batch-v3';
    this.ambient.intensity = restored ? 0.75 : 0.0;
    this.hemi.intensity = restored ? 0.25 : 0.0;
    // Only the player's explicitly enabled torch follows them.
    this.playerLight.intensity = 0;

    const spawn = level.spawn;
    const feetY = level.supportsLayers && Number.isFinite(spawn.y) ? spawn.y : 0;
    this.pos.set(spawn.x, feetY, spawn.z);
    this.verticalVelocity = 0;
    this.yaw = Number.isFinite(spawn.yaw) ? spawn.yaw : this.openestYaw(level, spawn);
    this.pitch = 0;
    this.camera.position.set(spawn.x, feetY + EYE, spawn.z);
    this.camera.rotation.set(0, this.yaw, 0);
    this.stamina = 100;
    this.exhausted = false;
    this.staminaCooldown = 0;
    this.eyeHeight = EYE;
    this.dead = false;
    this.crouch = false;
    this.exitOpen = false;
    this.bob = 0;
    this.netAccum = 0;
    this.audio.setLevel(def.style);
    this.rigTimer = 0;

    const exitGroup = new THREE.Group();
    exitGroup.position.set(level.exit.x, (level.exit.y ?? 0) - (level.supportsLayers ? 0 : sceneMeta.floorY || 0), level.exit.z);
    const exitRing = new THREE.Mesh(
      new THREE.RingGeometry(0.95, 1.25, 36),
      new THREE.MeshBasicMaterial({ color: 0x9be7ff, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false })
    );
    exitRing.rotation.x = -Math.PI / 2;
    exitRing.position.y = 0.06;
    exitGroup.add(exitRing);
    const exitBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.85, 1.15, 2.8, 24, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x6fd8ff, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false })
    );
    exitBeam.position.y = 1.45;
    exitGroup.add(exitBeam);
    exitGroup.visible = false;
    this.dynamicLevelGroup.add(exitGroup);
    const fuseSource = sceneMeta.pickupModels?.fuse;
    const fuseModel = fuseSource && this.puzzleModels.get(
      `${fuseSource.source.file}:${fuseSource.source.pathId}`);
    const fuseMeshes = fuseModel ? level.fuses.map(fuse => {
      const mesh = fuseModel.create();
      const baseY = (fuse.y ?? 0) - (level.supportsLayers ? 0 : sceneMeta.floorY || 0);
      mesh.position.set(fuse.x, baseY, fuse.z);
      mesh.userData.baseY = baseY;
      this.dynamicLevelGroup.add(mesh);
      return mesh;
    }) : built.fuseMeshes || [];
    const keyMeshes = (level.keys || []).map(key => {
      const mesh = this.puzzleModels.get(key.modelKey)?.create();
      if (!mesh) throw new Error('Original key model is unavailable');
      const baseY = key.y - (level.supportsLayers ? 0 : sceneMeta.floorY || 0);
      mesh.position.set(key.x, baseY, key.z);
      mesh.userData.baseY = baseY;
      mesh.visible = !key.taken;
      this.dynamicLevelGroup.add(mesh);
      return mesh;
    });
    const tableMarkers = Array.isArray(sceneMeta.markers)
      ? sceneMeta.markers.filter(marker => marker.active && /table/i.test(marker.name))
      : sceneMeta.markers?.tables || [];
    const tables = sceneMeta.tables || built.tables || tableMarkers.map(marker => ({
      x: marker.x, z: marker.z, r: marker.radius || 1.0,
    }));
    this.levelBuilt = { exitGroup, fuseMeshes, keyMeshes, torch: built.torch, props: { tables, balloons: [] },
      doorGroups: built.doorGroups || new Map(), doors: built.doors || [],
      doorDefinitions: sceneMeta.doors || [], doorTargets: new Map() };
    if (built.torch) built.torch.value = this.flashlightOn ? 2.4 : 0;

    this.entityMesh = null;
    this.audio.setSourceLevel(level.def.file, this.actorLibrary.catalog);
    this.entityPos = { x: level.exit.x, y: level.exit.y || 0, z: level.exit.z };
    this.entityTarget = { x: level.exit.x, y: level.exit.y || 0, z: level.exit.z, st: 'idle' };
    // The server's run message releases the loading barrier for everyone together.
    return level;
  }

  setFuses(takenArr) {
    this.fuseTaken = takenArr || [];
    if (!this.levelBuilt) return;
    this.levelBuilt.fuseMeshes.forEach((m, i) => { m.visible = !takenArr[i]; });
  }

  setKeys(taken) {
    this.keyTaken = taken || [];
    this.levelBuilt?.keyMeshes?.forEach((mesh, index) => { mesh.visible = !taken[index]; });
  }

  updateLoopTiles() {
    const loop = this.loopDefinition;
    if (!loop?.periodY || !this.loopSources?.length || !this.dynamicLevelGroup) return;
    const center = Math.floor((this.pos.y - (loop.baseY || 0)) / loop.periodY);
    const needed = this._tmpLoopNeeded;
    needed.clear();
    for (let i = -2; i <= 2; i++) needed.add(center + i);
    for (const source of this.loopSources) source.visible = needed.has(0);
    for (const [index, group] of this.loopTiles) {
      if (!needed.has(index)) { group.removeFromParent(); this.loopTiles.delete(index); }
    }
    for (const index of needed) {
      if (index === 0 || this.loopTiles.has(index)) continue;
      const group = new THREE.Group();
      group.position.y = index * loop.periodY;
      for (const source of this.loopSources) {
        const clone = source.clone(true);
        clone.visible = true;
        group.add(clone);
      }
      this.dynamicLevelGroup.add(group);
      this.loopTiles.set(index, group);
    }
  }

  setDoors(states = []) {
    if (!this.levelData || !this.levelBuilt) return;
    for (const state of states) {
      const id = String(state.id);
      const dynamic = this.levelData.dynamicDoors?.find(door => String(door.id ?? door.go) === id);
      if (dynamic) dynamic.open = !!state.open;
      const definition = this.levelBuilt.doorDefinitions?.find(door => String(door.go) === id);
      const group = this.levelBuilt.doorGroups?.get(Number(state.id)) || this.levelBuilt.doorGroups?.get(state.id);
      if (!definition || !group) continue;
      const pose = this.levelBuilt.doors.find(door => String(door.id) === id);
      const openRotation = pose?.openRotation ?? -(definition.targetRotation ?? 90) * Math.PI / 180;
      const closedRotation = pose?.closedRotation ?? 0;
      const angle = state.open ? openRotation : closedRotation;
      this.levelBuilt.doorTargets.set(id, { group, angle,
        speed: Math.abs(openRotation - closedRotation) / Math.max(0.1, definition.duration || 0.5) });
    }
  }

  setExitOpen(open) {
    this.exitOpen = !!open;
    if (!this.levelBuilt) return;
    if (open && !this.levelBuilt.exitGroup.visible) this.audio.chime(true);
    this.levelBuilt.exitGroup.visible = open;
  }

  // ---------------------------------------------------------------- net actors
  syncRemote(players, selfId) {
    this.selfId = selfId;
    const seen = new Set();
    for (const p of players) {
      if (p.id === selfId) continue;
      seen.add(p.id);
      let a = this.remotes.get(p.id);
      if (!a) { a = this.makeAvatar(p); this.remotes.set(p.id, a); this.actorGroup.add(a.group); }
      a.target.set(p.x, p.y || 0, p.z);
      a.targetYaw = p.yaw + (a.group.userData.originalPlayer ? Math.PI : 0);
      a.alive = p.alive === 1;
      a.group.visible = a.alive && Math.hypot(p.x - this.pos.x, p.z - this.pos.z) > 0.35;
      a.st = p.st;
      if (a.group.userData.torchCone) a.group.userData.torchCone.intensity = p.torch === 0 ? 0 : 6;
    }
    for (const [id, a] of this.remotes) {
      if (!seen.has(id)) { this.actorGroup.remove(a.group); disposeTree(a.group); this.remotes.delete(id); }
    }
  }

  makeAvatar(p) {
    const g = new THREE.Group();
    if (this.levelData?.real && this.actorLibrary.player) {
      g.add(this.actorLibrary.player.create());
      g.userData.originalPlayer = true;
    } else {
    const base = new THREE.Color(p.color ?? 0x8fd6ff);
    const jacket = new THREE.MeshStandardMaterial({ color: base.clone().multiplyScalar(0.72), roughness: 0.78 });
    const skin = new THREE.MeshStandardMaterial({ color: 0x4a3d33, roughness: 0.9 });
    const pants = new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 0.9 });

    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.215, 0.5, 5, 12), jacket);
    torso.position.y = 1.12; g.add(torso);
    const hips = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.18, 0.22), pants);
    hips.position.y = 0.83; g.add(hips);
    for (const s of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.62, 4, 8), pants);
      leg.position.set(s * 0.1, 0.45, 0); g.add(leg);
    }
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.185, 16, 12), skin);
    head.position.y = 1.62; head.scale.set(0.92, 1.05, 0.95); g.add(head);
    for (const s of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.52, 4, 8), jacket);
      arm.position.set(s * 0.275, 1.09, 0.01);
      arm.rotation.z = s * 0.09;
      g.add(arm);
      g.userData['arm' + (s > 0 ? 'R' : 'L')] = arm;
    }
    // shoulder torch
    const torch = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.2, 8), new THREE.MeshStandardMaterial({ color: 0x2b2f33, metalness: 0.6, roughness: 0.4 }));
    torch.position.set(0.245, 1.28, 0.14); torch.rotation.x = Math.PI / 2.3; g.add(torch);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.045, 12), new THREE.MeshBasicMaterial({ color: 0xfff2c4 }));
    lens.position.set(0.245, 1.29, 0.24); g.add(lens);
    const cone = new THREE.SpotLight(0xfff2c4, 6, 9, Math.PI / 7, 0.6, 1.5);
    cone.position.set(0.245, 1.28, 0.2);
    const ct = new THREE.Object3D(); ct.position.set(0.245, 1.0, 4); g.add(ct);
    cone.target = ct; g.add(cone);
    g.userData.torchCone = cone;
    }

    // name tag
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, 256, 64);
    ctx.font = 'bold 28px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = 8;
    ctx.fillStyle = 'rgba(255,250,220,0.95)';
    ctx.fillText((p.name || 'Guest').slice(0, 14), 128, 42);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    tex.userData.ownedByObject = true;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, transparent: true, depthTest: true, depthWrite: false, alphaTest: 0.05,
    }));
    sprite.scale.set(1.15, 0.29, 1); sprite.position.y = 1.98; g.add(sprite);
    g.userData.tag = sprite;

    return {
      group: g, target: new THREE.Vector3(), pos: new THREE.Vector3().copy(this.pos),
      targetYaw: 0, alive: true, st: 0, phase: Math.random() * 6.28,
    };
  }

  setEntity(e) {
    if (this.levelData?.real && this.actorLibrary.defaultPrefab()) {
      return this.setEntities(e ? [{ ...e, id: 'legacy', prefab: e.prefab || this.actorLibrary.defaultPrefab() }] : []);
    }
    if (!e) { this.entityTarget = null; return; }
    this.entityTarget = { x: e.x, y: e.y || 0, z: e.z, st: e.st };
  }

  setEntities(states = [], selfId = this.selfId) {
    if (selfId !== undefined && selfId !== null) this.selfId = selfId;
    this.audio.syncOriginalActors(this.dead ? [] : states, this.pos, this.yaw, { hidden: this.hidden });
    const seen = new Set();
    for (const state of states) {
      const id = String(state.id);
      seen.add(id);
      let actor = this.entities.get(id);
      if (actor && actor.prefab !== state.prefab) {
        this.actorGroup.remove(actor.group);
        disposeTree(actor.group);
        this.entities.delete(id);
        actor = null;
      }
      if (!actor) {
        const group = this.actorLibrary.create(state.prefab);
        group.position.set(state.x,state.y || 0,state.z);
        actor = { group, prefab: state.prefab, target: new THREE.Vector3(state.x, state.y || 0, state.z),
          pos: new THREE.Vector3(state.x, state.y || 0, state.z), state: state.st };
        this.entities.set(id, actor);
        this.actorGroup.add(group);
      }
      actor.target.set(state.x, state.y || 0, state.z);
      const active=state.st !== 'idle' && state.st !== 'gone';
      if(active && (actor.state === 'idle' || actor.state === 'gone')) {
        actor.pos.copy(actor.target);
        actor.group.position.copy(actor.target);
      }
      actor.state = state.st;
      actor.alert = state.alert || (state.st === 'chase' ? 'chase' : 'calm');
      actor.suspicion = Number.isFinite(state.suspicion) ? state.suspicion : 0;
      actor.targetId = state.targetId ?? null;
      actor.yaw = state.yaw;
      actor.swing = state.swing;
      actor.attackAge = state.attackAge;
      actor.group.visible = active;
    }
    for (const [id, actor] of this.entities) {
      if (seen.has(id)) continue;
      this.actorGroup.remove(actor.group);
      disposeTree(actor.group);
      this.entities.delete(id);
    }
    let closest = null, distance = Infinity, bestAlert = 'calm', chasingMe = false;
    for (const state of states) {
      if (state.st === 'idle' || state.st === 'gone') continue;
      const next = Math.hypot(state.x-this.pos.x,(state.y||0)-this.pos.y,state.z-this.pos.z);
      const alert = state.alert || (state.st === 'chase' ? 'chase' : 'calm');
      const targetsSelf = state.targetId != null && this.selfId != null && String(state.targetId) === String(this.selfId);
      if (targetsSelf && (alert === 'chase' || state.st === 'chase')) chasingMe = true;
      else if (state.targetId == null && (state.st === 'chase' || state.following) && next < 24) chasingMe = true;
      if (next < distance) {
        distance = next;
        closest = { ...state, alert, chasingYou: targetsSelf || (state.targetId == null && state.st === 'chase') };
        bestAlert = alert;
      }
    }
    if (chasingMe && !this.chasingMe && distance < 22 && !this.hidden && !this.dead) {
      this.triggerSpotted();
    }
    this.entityTarget = closest;
    this.closestEntityDist = distance;
    this.closestEntityAlert = bestAlert;
    this.chasingMe = chasingMe;
  }

  setKitty(snapshot) {
    this.kittySnapshot = snapshot || null;
    const items = snapshot ? [...snapshot.toys, ...(snapshot.kitty ? [snapshot.kitty] : [])] : [];
    const seen = new Set(items.map(item => String(item.id)));
    for (const [id, object] of this.kittyObjects) if (!seen.has(id)) {
      object.removeFromParent(); disposeTree(object); this.kittyObjects.delete(id);
    }
    for (const item of items) {
      const id = String(item.id);
      if (this.kittyObjects.has(id)) continue;
      const model = this.puzzleModels.get(item.modelKey);
      if (!model) continue;
      const object = model.create();
      object.position.set(item.x, item.y, item.z);
      this.dynamicLevelGroup?.add(object);
      this.kittyObjects.set(id, object);
    }
  }

  // ---------------------------------------------------------------- loop
  start() {
    if (this.raf) return;
    const loop = () => { this.raf = requestAnimationFrame(loop); this.tick(); };
    loop();
  }

  tick() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    if (typeof document !== 'undefined' && document.hidden) return;
    if (this.state === 'menu') {
      this.yaw += 0.054 * dt;
      this.camera.position.set(this.pos.x, 1.7, this.pos.z);
      this.camera.rotation.y = this.yaw;
      this.camera.rotation.x = -0.03;
      this.camera.rotation.z = 0;
    }
    if (this.state === 'playing' && !this.paused && !this.dead) this.update(dt);
    else if (this.dead && this.shake > 0.001) {
      this.shake = Math.max(0, this.shake - dt * 1.8);
      this.camera.rotation.z = (Math.random() - 0.5) * this.shake * 0.12;
      this.camera.rotation.x = this.pitch + (Math.random() - 0.5) * this.shake * 0.08;
    }
    this.updateActors(dt);
    this.updateLoopTiles();
    this.updateLights(dt);
    this.renderer.render(this.scene, this.camera);
  }

  setMicLevel(level) {
    this.micLevel = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  }

  update(dt) {
    if (this.state !== 'playing' || this.dead || this.paused) return;
    if (!canAcceptInput(this, document.activeElement)) this.resetInput();
    const def = this.levelData?.def;
    const shiftHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const wantsRun = shiftHeld || this.touchRun;
    const wish = movementAxes(this.keys, this.touchMove, this.yaw);
    const wishX = wish.x, wishZ = wish.z;
    const moving = wishX !== 0 || wishZ !== 0;

    // Sprint hysteresis + brief recovery delay to avoid stuttering at 1% stamina.
    const canSprint = !this.crouch && !this.exhausted && this.stamina > 0.5;
    const running = wantsRun && moving && canSprint;
    const speedCap = this.crouch ? CROUCH : running ? RUN : WALK;
    const accel = moving ? ACCEL : FRICTION;
    this.vel.x += (wishX * speedCap - this.vel.x) * Math.min(1, accel * dt);
    this.vel.z += (wishZ * speedCap - this.vel.z) * Math.min(1, accel * dt);

    if (running) {
      this.stamina = Math.max(0, this.stamina - 21 * dt);
      this.staminaCooldown = 0.55;
      if (this.stamina <= 0.5) {
        this.exhausted = true;
        this.staminaCooldown = 1.0;
      }
    } else if (this.staminaCooldown > 0) {
      this.staminaCooldown = Math.max(0, this.staminaCooldown - dt);
    } else {
      const regen = this.crouch ? 16 : 13;
      this.stamina = Math.min(100, this.stamina + regen * dt);
      if (this.exhausted && this.stamina >= 22) this.exhausted = false;
    }

    const moved = moveWithCollision(this.levelData, this.pos,
      { x: this.pos.x + this.vel.x * dt, y: this.pos.y, z: this.pos.z + this.vel.z * dt }, RADIUS,
      { crouch: this.crouch, dt, verticalVelocity: this.verticalVelocity });
    this.pos.x = moved.x;
    this.pos.z = moved.z;
    this.pos.y = Number.isFinite(moved.y) ? moved.y : 0;
    this.verticalVelocity = moved.vy || 0;
    this.grounded = moved.grounded ?? true;
    if (moved.blockedX) this.vel.x = 0;
    if (moved.blockedZ) this.vel.z = 0;

    // hiding under tables
    this.hidden = this.crouch && isUnderTable(this.levelData, this.pos, this.levelBuilt?.props.tables);

    // Smooth eye height transition + subtle dynamic FOV
    const targetEye = this.crouch ? (this.crouchEye ?? CROUCH_EYE) : EYE;
    this.eyeHeight += (targetEye - this.eyeHeight) * Math.min(1, 1 - Math.exp(-12 * dt));
    const spd = Math.hypot(this.vel.x, this.vel.z);
    const targetFov = this.hidden ? BASE_FOV - 4 : running && spd > 3.6 ? BASE_FOV + 5 : BASE_FOV;
    this.currentFov += (targetFov - this.currentFov) * Math.min(1, 1 - Math.exp(-8 * dt));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    // head bob + footsteps
    if (spd > 0.4) {
      this.bob += dt * (spd * 2.1);
      this.stepAccum += spd * dt;
      if (this.stepAccum > (this.crouch ? 1.15 : 0.95)) {
        this.stepAccum = 0;
        this.audio.step(spd > 3.4, def?.style === 'garage' ? 'concrete' : 'carpet');
      }
    } else this.bob += dt * (this.exhausted ? 1.8 : 0.65);

    this.shake = Math.max(0, this.shake - dt * 2.2);
    const chaseTremor = this.chasingMe ? Math.min(1, this.tension) * 0.012 : 0;
    const bobAmp = spd > 0.4 ? (this.crouch ? 0.022 : running ? 0.048 : 0.032) : (this.exhausted ? 0.014 : 0.005);
    const bobY = Math.sin(this.bob * 2) * bobAmp;
    this.camera.position.set(this.pos.x, this.pos.y + this.eyeHeight + bobY, this.pos.z);
    this.camera.rotation.y = this.yaw + (Math.random() - 0.5) * this.shake * 0.045;
    this.camera.rotation.x = this.pitch + (Math.random() - 0.5) * (this.shake * 0.035 + chaseTremor);
    this.camera.rotation.z = Math.sin(this.bob) * (running ? 0.0065 : 0.0035) + (Math.random() - 0.5) * (this.shake * 0.04 + chaseTremor);

    // Noise estimator (prefers authoritative server noise when present)
    this.noiseSpike = Math.max(0, this.noiseSpike - dt * 1.4);
    const moveNoise = this.crouch ? (spd > 0.35 ? 0.14 : 0.03) : running && spd > 3.3 ? 0.92 : spd > 0.35 ? 0.42 : 0.02;
    const estimatedNoise = Math.max(moveNoise, this.micLevel * 0.95, this.noiseSpike);
    const targetNoise = this.serverNoise != null ? Math.max(this.serverNoise, this.micLevel * 0.9) : estimatedNoise;
    this.localNoise += (targetNoise - this.localNoise) * Math.min(1, dt * 8);

    // Continuous tension & single-instance heartbeat (works on ALL real levels, not just entityMesh!)
    let targetTension = 0;
    const activeTarget = this.entityTarget && this.entityTarget.st !== 'idle' && this.entityTarget.st !== 'gone';
    if (activeTarget) {
      const d = Math.hypot(this.entityTarget.x - this.pos.x, (this.entityTarget.y || 0) - this.pos.y, this.entityTarget.z - this.pos.z);
      this.closestEntityDist = d;
      const prox = Math.max(0, Math.min(1, (26 - d) / 23));
      const alert = this.entityTarget.alert || (this.entityTarget.st === 'chase' ? 'chase' : 'calm');
      const susp = Number.isFinite(this.entityTarget.suspicion) ? this.entityTarget.suspicion : 0;
      const mult = this.chasingMe ? 1.18 : alert === 'chase' ? 0.62 : alert === 'investigate' ? (0.58 + susp * 0.32) : 0.46;
      targetTension = Math.min(1, prox * mult);
      if (this.hidden && d < 12) targetTension = Math.max(targetTension, Math.min(0.88, (12 - d) / 10));
      if (!this.levelData?.real && d < 12 && !this.hidden && Math.random() < dt * 0.55) this.audio.growl();
    } else {
      this.closestEntityDist = Infinity;
    }
    this.tension += (targetTension - this.tension) * Math.min(1, 1 - Math.exp(-3.8 * dt));
    const heartIntensity = this.tension > 0.06 ? this.tension : 0;
    this.audio.updateHeartbeat(heartIntensity, { chasing: this.chasingMe, hidden: this.hidden, exhausted: this.exhausted, dt });
    this.audio.updateTension(this.tension, this.hidden, this.exhausted);

    // Throttled interaction prompt & HUD updates
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastPromptAt > 85) {
      this.lastPromptAt = nowMs;
      this.interactPrompt = this.getInteractPrompt();
    }
    const promptKey = this.interactPrompt ? `${this.interactPrompt.kind}:${this.interactPrompt.extra || ''}:${this.interactPrompt.locked ? 1 : 0}` : '';
    const sig = `${this.hidden ? 1 : 0}|${this.crouch ? 1 : 0}|${this.flashlightOn ? 1 : 0}|${this.exhausted ? 1 : 0}|${this.chasingMe ? 1 : 0}|${this.closestEntityAlert}|${promptKey}`;
    if (sig !== this.lastHudSig || nowMs - this.lastHudAt >= 50) {
      this.lastHudSig = sig;
      this.lastHudAt = nowMs;
      this.hud({
        stamina: this.stamina, speed: spd, crouch: this.crouch,
        hidden: this.hidden, flashlight: this.flashlightOn,
        exhausted: this.exhausted, level: this.levelIndex,
        tension: this.tension, alert: this.closestEntityAlert,
        chasingMe: this.chasingMe, closestDist: this.closestEntityDist,
        noise: this.localNoise, micLevel: this.micLevel,
        prompt: this.interactPrompt,
      });
    }

    this.netAccum = (this.netAccum || 0) + dt;
    if (this.netAccum > 1 / 15) {
      this.netAccum = 0;
      const st = this.crouch ? 3 : spd > 3.2 ? 2 : spd > 0.35 ? 1 : 0;
      this.onLocalState({ x: this.pos.x, y: this.pos.y, z: this.pos.z, yaw: this.yaw, st });
    }
  }

  getInteractPrompt() {
    const level = this.levelData;
    if (!level || this.dead || this.paused || this.state !== 'playing') return null;
    const fx = -Math.sin(this.yaw) * Math.cos(this.pitch);
    const fy = Math.sin(this.pitch);
    const fz = -Math.cos(this.yaw) * Math.cos(this.pitch);
    const eyeY = this.pos.y + this.eyeHeight;
    let best = null;
    const check = (kind, obj, range, extra = '', locked = false) => {
      if (!obj || !Number.isFinite(obj.x) || !Number.isFinite(obj.z)) return;
      const ty = Number.isFinite(obj.y) ? obj.y : (level.supportsLayers ? this.pos.y : 1.0);
      const dx = obj.x - this.pos.x;
      const dy = ty - eyeY;
      const dz = obj.z - this.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > range || Math.abs((obj.y ?? this.pos.y) - this.pos.y) > 2.2) return;
      const len3 = Math.max(0.001, Math.hypot(dx, dy, dz));
      const dot = (dx * fx + dy * fy + dz * fz) / len3;
      if (d > 1.0 && dot < 0.45) return;
      const score = d - dot * 0.4;
      if (!best || score < best.score) best = { kind, extra, locked, score };
    };
    for (const toy of this.kittySnapshot?.toys || []) check('toy', toy, 2.2);
    if (this.kittySnapshot?.kitty) check('kitty', this.kittySnapshot.kitty, 2.4);
    if (level.puzzle?.terminal) check('terminal', level.puzzle.terminal, 2.5);
    for (const note of level.puzzle?.notes || []) check('note', note, 2.4);
    const fuses = level.fuses || [];
    for (let i = 0; i < fuses.length; i++) {
      if (this.fuseTaken[i] || fuses[i].taken) continue;
      check('fuse', fuses[i], 2.1);
    }
    const keys = level.keys || [];
    for (let i = 0; i < keys.length; i++) {
      if (this.keyTaken[i] || keys[i].taken) continue;
      const color = KEY_COLOR_NAMES[keys[i].keyType] || 'iron';
      check('key', keys[i], 2.1, color);
    }
    for (const door of level.dynamicDoors || []) {
      const reqKey = keys.find(k => k.keyType + 1 === door.doorType);
      const reqIdx = reqKey ? keys.indexOf(reqKey) : -1;
      const locked = !door.open && !!reqKey && !this.keyTaken[reqIdx] && !reqKey.taken;
      const color = reqKey ? (KEY_COLOR_NAMES[reqKey.keyType] || 'iron') : '';
      check('door', door, 2.4, door.open ? 'open' : (locked ? color : 'closed'), locked);
    }
    const box = level.fuseBox;
    if (box) check('fusebox', box, 2.6, this.exitOpen ? 'powered' : String(this.carriedFuses));
    if (!best && !this.exitOpen && fuses.length && level.exit) {
      check('exitLocked', level.exit, 2.6, '', true);
    }
    return best ? { kind: best.kind, extra: best.extra, locked: best.locked } : null;
  }

  openestYaw(level, spawn) {
    let best = 0, bestYaw = 0;
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      let d = 0;
      const dx = -Math.sin(yaw), dz = -Math.cos(yaw);
      for (let t = 0.5; t < 9; t += 0.5) {
        if (solidAt(level, spawn.x + dx * t, spawn.z + dz * t, { y: spawn.y || 0 })) break;
        d = t;
      }
      if (d > best) { best = d; bestYaw = yaw; }
    }
    return bestYaw;
  }

  collides(x, z) {
    if (!this.levelData) return false;
    return !canOccupy(this.levelData, x, z, RADIUS, { crouch: this.crouch, y: this.pos.y });
  }

  updateActors(dt) {
    for (const target of this.levelBuilt?.doorTargets?.values() || []) {
      const distance = target.angle - target.group.rotation.y;
      target.group.rotation.y += Math.sign(distance) * Math.min(Math.abs(distance), target.speed * dt);
    }
    for (const actor of this.entities?.values() || []) {
      const dx = actor.target.x - actor.pos.x, dz = actor.target.z - actor.pos.z;
      actor.pos.lerp(actor.target, Math.min(1, dt * 10));
      actor.group.position.copy(actor.pos);
      const distance = Math.hypot(dx, dz), angle = actor.yaw ?? (distance > .005 ? Math.atan2(dx, dz) : actor.group.rotation.y);
      const turn = angle - actor.group.rotation.y;
      actor.group.rotation.y += Math.atan2(Math.sin(turn), Math.cos(turn)) * Math.min(1, dt * 14);
      const motion = actor.group.userData.motion;
      if (!motion) continue;
      if (!actor.group.visible) {
        if (motion.state) motion.mixer.stopAllAction();
        motion.state = null;
        continue;
      }
      const phase = mapEntityMotionState(actor.state, distance);
      if (phase !== motion.state || (phase === 'attack' && motion.swing !== actor.swing)) {
        const previous = motion.actions.get(motion.state);
        const next = motion.actions.get(phase) || motion.actions.get('roam') || motion.actions.get('idle') || motion.actions.values().next().value;
        if (next) {
          next.reset().fadeIn(.09).play();
          if (previous && previous !== next) previous.fadeOut(.09);
          if (phase === 'attack') next.time = Math.min(next.getClip().duration, (actor.attackAge || 0) * next.timeScale);
        }
        motion.state = phase;
        motion.swing = actor.swing;
      }
      motion.mixer.update(dt);
    }
    for (const a of this.remotes.values()) {
      a.pos.lerp(a.target, Math.min(1, dt * 12));
      a.group.position.set(a.pos.x, a.pos.y, a.pos.z);
      let dy = a.targetYaw - a.group.rotation.y;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      a.group.rotation.y += dy * Math.min(1, dt * 12);
      a.phase += dt * (a.st === 2 ? 11 : a.st === 1 ? 7 : 0);
      const swing = a.st > 0 ? Math.sin(a.phase) * (a.st === 2 ? 0.6 : 0.35) : 0;
      if (a.group.userData.armL) a.group.userData.armL.rotation.x = swing;
      if (a.group.userData.armR) a.group.userData.armR.rotation.x = -swing;
      a.group.position.y = a.pos.y + (a.st > 0 ? Math.abs(Math.sin(a.phase)) * 0.035 : 0);
      const tag = a.group.userData.tag;
      if (tag) {
        const d = a.pos.distanceTo(this.pos);
        tag.visible = d > 1.6 && d < 22;
        tag.material.opacity = Math.min(1, (22 - d) / 6);
      }
    }
    // entity smoothing
    if (this.entityMesh && this.entityTarget) {
      this.entityPos.x += (this.entityTarget.x - this.entityPos.x) * Math.min(1, dt * 6);
      this.entityPos.y = (this.entityPos.y || 0) + ((this.entityTarget.y || 0) - (this.entityPos.y || 0)) * Math.min(1, dt * 6);
      this.entityPos.z += (this.entityTarget.z - this.entityPos.z) * Math.min(1, dt * 6);
      const d = Math.hypot(this.entityPos.x - this.pos.x, this.entityPos.z - this.pos.z);
      this.entityMesh.position.set(this.entityPos.x, this.entityPos.y, this.entityPos.z);
      this.entityMesh.visible = this.entityTarget.st !== 'idle' || d < 30;
      this.entityMesh.rotation.y = Math.atan2(this.pos.x - this.entityPos.x, this.pos.z - this.entityPos.z);
    }
    if (this.levelBuilt) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const t = now / 1000;
      for (const b of this.levelBuilt.props?.balloons || []) {
        b.mesh.position.y = b.baseY + Math.sin(now / 900 + b.phase) * 0.09;
        b.mesh.rotation.z = Math.sin(now / 1400 + b.phase) * 0.12;
      }
      if (this.levelBuilt.fuseMeshes) {
        for (let i = 0; i < this.levelBuilt.fuseMeshes.length; i++) {
          const m = this.levelBuilt.fuseMeshes[i];
          if (!m.visible) continue;
          m.rotation.y = t * 1.1 + i;
          const baseY = m.userData.baseY ?? 1.05;
          m.position.y = baseY + Math.sin(t * 2.2 + i) * 0.06;
        }
      }
      if (this.levelBuilt.keyMeshes) {
        for (let i = 0; i < this.levelBuilt.keyMeshes.length; i++) {
          const m = this.levelBuilt.keyMeshes[i];
          if (!m.visible) continue;
          m.rotation.y = t * 1.3 + i;
          if (m.userData.baseY !== undefined) m.position.y = m.userData.baseY + Math.sin(t * 2.4 + i) * 0.04;
        }
      }
      if (this.levelBuilt.exitGroup?.visible && this.levelBuilt.exitGroup.children[0]) {
        const ring = this.levelBuilt.exitGroup.children[0];
        const pulse = 1 + Math.sin(t * 3.2) * 0.08;
        ring.scale.set(pulse, pulse, 1);
      }
      if (this.levelBuilt.exitGroup?.visible && this.levelBuilt.exitGroup.children[1]) {
        this.levelBuilt.exitGroup.children[1].rotation.z = t * 0.6;
      }
    }
  }

  updateLights(dt) {
    if (this.levelData?.real) return;
    if (!this.rig || !this.rig.length) return;   // baked lighting: static, never follows the player
    this.rigTimer -= dt;
    if (this.rigTimer <= 0 && this.realLights?.length) {
      this.rigTimer = 0.15;
      const p = this.pos;
      const near = this.realLights
        .map(l => ({ l, d: (l.x - p.x) ** 2 + (l.z - p.z) ** 2 }))
        .sort((a, b) => a.d - b.d)
        .slice(0, this.rig.length);
      for (let i = 0; i < this.rig.length; i++) {
        const s = near[i], light = this.rig[i];
        if (!s) { light.intensity = 0; continue; }
        light.position.set(s.l.x, Math.max(1.6, s.l.y), s.l.z);
        light.userData.tgt.position.set(s.l.x, 0, s.l.z);
        light.color.setRGB(s.l.color[0], s.l.color[1], s.l.color[2]);
        light.angle = Math.max(0.25, (s.l.spot || 30) * Math.PI / 180 / 2);
        light.distance = Math.max(6, (s.l.range || 9) * 1.25);
        light.intensity = (s.l.intensity || 1) * 26;
      }
      return;
    }
    if (this.rigTimer <= 0 && this.panelLights?.length) {
      this.rigTimer = 0.25;
      const p = this.pos;
      const sorted = this.panelLights
        .map(l => ({ l, d: (l.x - p.x) ** 2 + (l.z - p.z) ** 2 }))
        .sort((a, b) => a.d - b.d)
        .slice(0, this.rig.length);
      for (let i = 0; i < this.rig.length; i++) {
        const s = sorted[i];
        const light = this.rig[i];
        if (!s) { light.intensity = 0; continue; }
        light.position.set(s.l.x, (s.l.y || WALL_H) - 0.05, s.l.z);
        light.userData.tgt.position.set(s.l.x, 0, s.l.z);
        light.angle = Math.PI / 3.4;
        light.distance = 18;
        const flick = 0.9 + Math.sin(performance.now() * 0.004 + (s.l.flicker || 0) * 10) * 0.08;
        light.intensity = (this.levelData.def.lightI || 30) * 0.62 * flick;
      }
    }
  }

  // ---------------------------------------------------------------- fx
  triggerSpotted() {
    this.shake = Math.max(this.shake || 0, 0.55);
    this.audio?.spotted?.();
    this.onEvent?.({ kind: 'spotted' });
  }

  flashHit() {
    this.shake = 1.0;
    this.audio?.stinger?.();
    this.onEvent?.({ kind: 'jumpscare' });
  }

  setPaused(v) {
    const pausing = v && !this.paused;
    this.paused = v;
    if (v) this.resetInput();
    if (pausing && this.state === 'playing' && !this.dead) {
      this.onLocalState({ x: this.pos.x, y: this.pos.y, z: this.pos.z, yaw: this.yaw, st: this.crouch ? 3 : 0 });
    }
    if (v) document.exitPointerLock?.();
  }

  clearActors() {
    this.audio.stopActorSounds?.();
    this.setKitty(null);
    for (const [, a] of this.remotes) { this.actorGroup.remove(a.group); disposeTree(a.group); }
    this.remotes.clear();
    for (const actor of this.entities?.values() || []) {
      this.actorGroup.remove(actor.group);
      disposeTree(actor.group);
    }
    this.entities?.clear();
  }
}

function disposeTree(obj, sharedGeometry = null) {
  const geometries = new Set(), materials = new Set(), textures = new Set();
  obj.traverse?.((o) => {
    if (o.geometry && o.geometry !== sharedGeometry && !o.geometry.userData?.sharedActor) geometries.add(o.geometry);
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (!m.userData?.sharedActor) materials.add(m);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  // Level texture loaders own their caches; disposing a shared map corrupts the next level.
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value?.isTexture && value.userData?.ownedByObject) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) texture.dispose();
}
