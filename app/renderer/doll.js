import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { SPECIES, DEFAULT_SPECIES, speciesInfo } from './species.js';

const LOOP_MOTIONS = new Set([
  'Idle', 'Run', 'Walk', 'Relax', 'SleepStand', 'Stun',
  'Skill1Loop', 'Skill2Loop1', 'Skill2Loop2', 'Skill3Loop',
]);

export const MOTION_FACE = {
  daer: { Show: 'Happy' },
  maodou: { Show: 'SleepStand' },
  xueying: { Show: 'Happy' },
  bingling: { Show: 'Happy' },
};

export function motionFace(species, motion) {
  return (MOTION_FACE[species] || {})[motion] || null;
}

// 技能分动作按 起手 → 释放(循环两遍) → [衔接 → 释放(两遍)] → 收招 串成一个连贯动作
export const SKILL_MOTIONS = {
  Skill1: { label: '技能一', parts: [['Skill1Start', 1], ['Skill1Loop', 2], ['Skill1End', 1]] },
  Skill2: { label: '技能二', parts: [['Skill2Start', 1], ['Skill2Loop1', 2], ['Skill2Trans', 1], ['Skill2Loop2', 2], ['Skill2End', 1]] },
  Skill3: { label: '技能三', parts: [['Skill3Start', 1], ['Skill3Loop', 2], ['Skill3End', 1]] },
};

// Clips carry in-game root/pelvis displacement (lunges, long jumps) far larger than
// the pet window; keep the doll roughly in place while leaving limb/ear motion intact.
const PELVIS_LIMIT = { x: 0.15, z: 0.15, up: 0.3, down: 0.15 };

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function neutralizeRootMotion(clip, pelvisBase) {
  for (const track of clip.tracks) {
    if (track.name === 'Root.position') {
      const [x, y, z] = track.values;
      for (let i = 0; i < track.values.length; i += 3) {
        track.values[i] = x;
        track.values[i + 1] = y;
        track.values[i + 2] = z;
      }
    } else if (track.name === 'Bip001.position' && pelvisBase) {
      const [bx, by, bz] = pelvisBase;
      for (let i = 0; i < track.values.length; i += 3) {
        track.values[i] = bx + clamp(track.values[i] - bx, -PELVIS_LIMIT.x, PELVIS_LIMIT.x);
        track.values[i + 1] = by + clamp(track.values[i + 1] - by, -PELVIS_LIMIT.down, PELVIS_LIMIT.up);
        track.values[i + 2] = bz + clamp(track.values[i + 2] - bz, -PELVIS_LIMIT.z, PELVIS_LIMIT.z);
      }
    }
  }
}

export class DollView {
  constructor(canvas) {
    this.canvas = canvas;
    this.loaded = false;
    this.form = 'normal';
    this.species = null;
    this.rigs = new Map();
    this.manifests = {};
    this.rig = null;
    this.current = 'Idle';
    this.currentDir = null;
    this.faceOverride = null;
    this.pendingMotion = null;
    this.pendingDir = null;
    this.pendingSpecies = null;
    this.onMotionEnd = null;
    this.yaw = 0;
    this.targetYaw = 0;
    this.rotCenter = null;
    this._lastTime = performance.now();

    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(26, 1, 0.05, 30);
    this.camera.position.set(0, 0.4, 2.8);
    this.viewCenter = new THREE.Vector3();
    this.baseDist = 2.8;
    this.orbit = { theta: 0, phi: 0 };
    this.zoom = 1;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xd6c6e2, 1.45));
    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(0.9, 2.4, 2.8);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xdfe8ff, 0.75);
    fill.position.set(-1.8, 0.9, 1.9);
    this.scene.add(fill);
    const rim = new THREE.DirectionalLight(0xfff0d0, 0.55);
    rim.position.set(-0.4, 1.6, -2.2);
    this.scene.add(rim);

    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(canvas);
    this._resize();
  }

  _resize() {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    if (this._w !== undefined && Math.abs(w - this._w) <= 4 && Math.abs(h - this._h) <= 4) return;
    this._w = w;
    this._h = h;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  async load() {
    await Promise.all(SPECIES.map(async (sp) => {
      const manifest = await fetch(sp.manifest).then((r) => r.json());
      this.manifests[sp.id] = manifest;
      const rig = await this._loadRig(sp, manifest);
      this.rigs.set(sp.id, rig);
    }));

    const startMotion = this.pendingMotion || 'Idle';
    const startDir = this.pendingDir || null;
    this.pendingMotion = null;
    this.pendingDir = null;
    this.current = startMotion;
    this.currentDir = (startMotion === 'Walk' || startMotion === 'Run') && startDir ? startDir : null;
    this.loaded = true;

    this._activateSpecies(this.pendingSpecies || DEFAULT_SPECIES);
    this.pendingSpecies = null;
    this._loop();
  }

  async _loadRig(sp, manifest) {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(`pet://app/assets/models/${sp.model}.glb`);
    const model = gltf.scene;
    model.visible = false;
    this.scene.add(model);

    const idleClip = gltf.animations.find((a) => a.name === 'Idle') || gltf.animations[0];
    idleClip.name = 'Idle';
    const pelvisTrack = idleClip.tracks.find((t) => t.name === 'Bip001.position');
    const pelvisBase = pelvisTrack ? pelvisTrack.values.slice(0, 3) : null;
    neutralizeRootMotion(idleClip, pelvisBase);
    const clips = new Map();
    clips.set('Idle', idleClip);

    const extras = manifest.motions.filter((m) => m.key && m.name !== 'Idle');
    await Promise.all(extras.map(async (m) => {
      try {
        const g = await loader.loadAsync(`pet://app/assets/anims/${sp.id}/${m.name}.glb`);
        const clip = g.animations && g.animations[0];
        if (clip) {
          clip.name = m.name;
          neutralizeRootMotion(clip, pelvisBase);
          clips.set(m.name, clip);
        }
      } catch (err) {
        console.warn('anim load failed', sp.id, m.name, err);
      }
    }));

    const parts = [];
    for (const group of ['materials', 'shinyMaterials']) {
      for (const matName of Object.keys(manifest[group] || {})) {
        const suffix = matName.slice(matName.lastIndexOf('_') + 1);
        if (suffix && !parts.includes(suffix)) parts.push(suffix);
      }
    }
    const matParts = parts.length ? parts : ['By', 'Es', 'Mh'];

    const texLoader = new THREE.TextureLoader();
    const textures = { normal: {}, shiny: {} };
    const jobs = [];
    for (const form of ['normal', 'shiny']) {
      for (const part of matParts) {
        jobs.push(texLoader.loadAsync(`pet://app/assets/textures/${sp.id}_${form}_${part}.png`).then((tex) => {
          tex.flipY = false;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 4;
          if (!part.startsWith('By')) {
            tex.generateMipmaps = false;
            tex.minFilter = THREE.LinearFilter;
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
          } else {
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.RepeatWrapping;
          }
          textures[form][part] = tex;
        }));
      }
    }
    await Promise.all(jobs);

    const mats = {};
    const meshes = {};
    const bakedFaces = {};
    model.traverse((o) => {
      if (!o.isMesh) return;
      const src = Array.isArray(o.material) ? o.material[0] : o.material;
      const name = (src && src.name) || '';
      const suffix = name.slice(name.lastIndexOf('_') + 1);
      const part = matParts.includes(suffix) ? suffix : 'Mh';
      o.frustumCulled = false;
      o.material = this._makeMaterial(part, textures[this.form][part]);
      mats[part] = o.material;
      meshes[part] = o;
      const ranges = this._splitBakedFrames(o.geometry);
      if (ranges) bakedFaces[part] = ranges;
    });

    const mixer = new THREE.AnimationMixer(model);
    const rig = {
      id: sp.id,
      info: sp,
      model,
      manifest,
      clips,
      mixer,
      actions: new Set(),
      textures,
      mats,
      meshes,
      bakedFaces,
      eyeTex: mats.Es.map,
      mouthTex: mats.Mh.map,
      currentAction: null,
      currentClip: 'Idle',
      queue: [],
      faceTrack: null,
      faceStart: 0,
      eyeFrame: 0,
      mouthFrame: 0,
    };
    mixer.addEventListener('finished', (e) => this._onActionFinished(e, rig));
    return rig;
  }

  _makeMaterial(part, map) {
    if (part.startsWith('By')) {
      return new THREE.MeshStandardMaterial({ map, roughness: 0.9, metalness: 0 });
    }
    return new THREE.MeshBasicMaterial({ map, alphaTest: 0.3333 });
  }

  // 部分精灵（如雪影冰灵）把整套表情帧烘焙进同一网格，用顶点色 G 通道区分帧
  _splitBakedFrames(geometry) {
    const color = geometry.getAttribute('color');
    const index = geometry.index;
    if (!color || !index) return null;
    const keyAt = (i) => Math.round(color.getY(i) * 255);
    const keys = new Set();
    for (let i = 0; i < color.count; i++) keys.add(keyAt(i));
    if (keys.size < 2) return null;
    const sorted = [...keys].sort((a, b) => a - b);
    const frameOf = new Map(sorted.map((k, i) => [k, i]));
    const buckets = sorted.map(() => []);
    for (let t = 0; t < index.count; t += 3) {
      const a = index.getX(t);
      const bucket = buckets[frameOf.get(keyAt(a))];
      if (bucket) bucket.push(a, index.getX(t + 1), index.getX(t + 2));
    }
    const merged = [];
    const ranges = buckets.map((bucket) => {
      const range = { start: merged.length, count: bucket.length };
      for (let i = 0; i < bucket.length; i++) merged.push(bucket[i]);
      return range;
    });
    const IndexArray = color.count <= 65535 ? Uint16Array : Uint32Array;
    geometry.setIndex(new THREE.BufferAttribute(IndexArray.from(merged), 1));
    return ranges;
  }

  _selectBakedFrame(rig, part, frame) {
    const ranges = rig.bakedFaces && rig.bakedFaces[part];
    const mesh = rig.meshes && rig.meshes[part];
    if (!ranges || !mesh) return false;
    const range = ranges[clamp((frame | 0) - 1, 0, ranges.length - 1)];
    if (!range) return false;
    mesh.geometry.setDrawRange(range.start, range.count);
    return true;
  }

  _applyForm(rig) {
    for (const part of Object.keys(rig.mats)) {
      const mat = rig.mats[part];
      const tex = rig.textures[this.form][part];
      if (!mat || !tex) continue;
      mat.map = tex;
      mat.needsUpdate = true;
    }
    rig.eyeTex = rig.mats.Es.map;
    rig.mouthTex = rig.mats.Mh.map;
    rig.eyeFrame = 0;
    rig.mouthFrame = 0;
  }

  _activateSpecies(id) {
    const info = speciesInfo(id);
    const rig = this.rigs.get(info.id);
    if (!rig || this.rig === rig) return;
    if (this.rig) {
      const old = this.rig;
      old.model.visible = false;
      old.mixer.stopAllAction();
      old.actions.clear();
      old.currentAction = null;
      old.queue = [];
      old.faceTrack = null;
    }
    this.rig = rig;
    this.species = rig.id;
    this.manifest = rig.manifest;
    this._applyForm(rig);
    rig.model.visible = true;
    const box = this._measureIdleBox(rig);
    this._fitCamera(box);
    this.playMotion(this.current, this.currentDir);
    if (rig.currentAction) rig.currentAction.setEffectiveWeight(1);
    rig.mixer.update(0);
    this._applyYaw();
  }

  setSpecies(id) {
    const info = speciesInfo(id);
    if (!this.loaded) {
      this.pendingSpecies = info.id;
      return;
    }
    if (this.species === info.id) return;
    this._activateSpecies(info.id);
  }

  _measureIdleBox(rig) {
    const clip = rig.clips.get('Idle');
    const action = rig.mixer.clipAction(clip);
    action.reset();
    action.setEffectiveWeight(1);
    action.play();
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    const samples = 8;
    for (let s = 0; s < samples; s++) {
      action.time = (clip.duration * s) / samples;
      rig.mixer.update(0);
      rig.model.updateMatrixWorld(true);
      rig.model.traverse((o) => {
        if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
        const pos = o.geometry.attributes.position;
        const step = Math.max(1, Math.floor(pos.count / 2500));
        for (let i = 0; i < pos.count; i += step) {
          o.getVertexPosition(i, v);
          v.applyMatrix4(o.matrixWorld);
          box.expandByPoint(v);
        }
      });
    }
    rig.mixer.stopAllAction();
    rig.actions.clear();
    rig.currentAction = null;
    return box;
  }

  _fitCamera(idleBox) {
    const model = this.rig.model;
    if (idleBox.isEmpty()) return;
    model.updateMatrixWorld(true);
    const bindBox = new THREE.Box3();
    const v = new THREE.Vector3();
    model.traverse((o) => {
      if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
      const pos = o.geometry.attributes.position;
      const step = Math.max(1, Math.floor(pos.count / 900));
      for (let i = 0; i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        bindBox.expandByPoint(v);
      }
    });
    // 中心取 Idle 实际站姿，尺寸沿用绑定姿态以保持各精灵原有取景大小
    const center = idleBox.getCenter(new THREE.Vector3());
    const size = bindBox.isEmpty() ? idleBox.getSize(new THREE.Vector3()) : bindBox.getSize(new THREE.Vector3());
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const margin = 1.1;
    const distH = ((size.y * margin) / 2) / Math.tan(vFov / 2);
    const distW = ((size.x * margin) / 2) / (Math.tan(vFov / 2) * this.camera.aspect);
    const dist = Math.max(distH, distW) + size.z / 2;
    this.viewCenter.copy(center);
    this.rotCenter = { x: center.x - model.position.x, z: center.z - model.position.z };
    this.baseDist = dist;
    this.maxZoom = 1;
    this.zoom = Math.min(this.zoom, this.maxZoom);
    this._updateCamera();
    this.camera.updateProjectionMatrix();
  }

  _applyYaw() {
    const model = this.rig && this.rig.model;
    if (!model) return;
    const cs = Math.cos(this.yaw);
    const sn = Math.sin(this.yaw);
    model.rotation.y = this.yaw;
    const c = this.rotCenter;
    if (c) {
      // 绕身体中轴旋转，避免转身时在窗口里左右偏移
      model.position.set(c.x - (c.x * cs + c.z * sn), 0, c.z - (-c.x * sn + c.z * cs));
    }
  }

  _updateCamera() {
    const d = this.baseDist / this.zoom;
    const { theta, phi } = this.orbit;
    const cp = Math.cos(phi);
    this.camera.position.set(
      this.viewCenter.x + d * Math.sin(theta) * cp,
      this.viewCenter.y + d * Math.sin(phi),
      this.viewCenter.z + d * Math.cos(theta) * cp,
    );
    this.camera.lookAt(this.viewCenter);
  }

  orbitBy(dx, dy) {
    if (!this.loaded) return;
    const lim = 1.0;
    this.orbit.theta -= dx * 0.008;
    this.orbit.phi = Math.max(-lim, Math.min(lim, this.orbit.phi + dy * 0.008));
    this._updateCamera();
  }

  zoomBy(deltaY) {
    if (!this.loaded) return;
    this.zoom = Math.max(0.45, Math.min(this.maxZoom || 2.6, this.zoom * Math.exp(-deltaY * 0.0012)));
    this._updateCamera();
  }

  resetView() {
    this.orbit.theta = 0;
    this.orbit.phi = 0;
    this.zoom = 1;
    this.targetYaw = 0;
    this.yaw = 0;
    if (this.loaded) this._applyYaw();
    this._updateCamera();
  }

  playMotion(name, dir) {
    if (!this.loaded || !this.rig) {
      this.pendingMotion = name;
      this.pendingDir = dir || null;
      return;
    }
    const rig = this.rig;
    const skill = SKILL_MOTIONS[name];
    if (skill) {
      if (!skill.parts.every(([part]) => rig.clips.has(part))) return;
      this.current = name;
      this.currentDir = null;
      this.targetYaw = 0;
      rig.queue = skill.parts.slice(1);
      this._startClip(skill.parts[0][0], skill.parts[0][1]);
      return;
    }
    if (!rig.clips.has(name)) return;
    this.current = name;
    this.currentDir = (name === 'Walk' || name === 'Run') && dir ? dir : null;
    this.targetYaw = this.currentDir ? Math.atan2(dir.dx, dir.dy || 0) : 0;
    rig.queue = [];
    this._startClip(name, LOOP_MOTIONS.has(name) ? Infinity : 1);
  }

  // plays: 1 = 播一次定格, Infinity = 无限循环, >1 = 循环指定遍数
  _startClip(clipName, plays) {
    const rig = this.rig;
    if (!rig) return;
    const clip = rig.clips.get(clipName);
    if (!clip) return;
    const action = rig.mixer.clipAction(clip);
    action.reset();
    action.enabled = true;
    action.setEffectiveTimeScale(1);
    action.setEffectiveWeight(1);
    if (plays === Infinity) {
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;
    } else if (plays > 1) {
      action.setLoop(THREE.LoopRepeat, plays);
      action.clampWhenFinished = true;
    } else {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
    }
    for (const other of rig.actions) {
      if (other !== action) other.fadeOut(0.16);
    }
    action.fadeIn(0.16);
    action.play();
    rig.actions.add(action);
    rig.currentAction = action;
    rig.currentClip = clipName;
    this._startFace(this.faceOverride || this._faceKeyFor(clipName), !!this.faceOverride);
  }

  _onActionFinished(e, rig) {
    if (rig !== this.rig) return;
    if (e.action !== rig.currentAction) return;
    if (LOOP_MOTIONS.has(this.current)) return;
    if (rig.queue.length) {
      const [part, plays] = rig.queue.shift();
      this._startClip(part, plays);
      return;
    }
    if (this.onMotionEnd) this.onMotionEnd(this.current);
    this.playMotion('Idle');
  }

  _faceKeyFor(motion) {
    const key = motionFace(this.rig.id, motion) || motion;
    return this.rig.manifest.face[key] ? key : 'Idle';
  }

  setFaceOverride(name) {
    this.faceOverride = name || null;
    if (!this.loaded || !this.rig) return;
    this._startFace(this.faceOverride || this._faceKeyFor(this.rig.currentClip), !!this.faceOverride);
  }

  _steadyTrack(keys) {
    if (!keys || !keys.length) return null;
    const end = keys[keys.length - 1][0];
    const spans = new Map();
    for (let i = 0; i < keys.length; i++) {
      const [start, frame] = keys[i];
      const next = i + 1 < keys.length ? keys[i + 1][0] : end;
      if (next > start) spans.set(frame, (spans.get(frame) || 0) + (next - start));
    }
    let best = keys[0][1];
    let bestSpan = -1;
    for (const [frame, span] of spans) {
      if (span > bestSpan) {
        bestSpan = span;
        best = frame;
      }
    }
    return [[0, best]];
  }

  _startFace(key, hold = false) {
    const rig = this.rig;
    const face = rig.manifest.face;
    const track = face[key] || face.Idle;
    rig.faceTrack = hold
      ? { eye: this._steadyTrack(track.eye), mouth: this._steadyTrack(track.mouth) }
      : track;
    rig.faceStart = performance.now();
    rig.eyeFrame = 0;
    rig.mouthFrame = 0;
  }

  _frameAt(keys, t) {
    if (!keys || !keys.length) return 1;
    const end = keys[keys.length - 1][0];
    const tt = end > 0 ? t % end : t;
    let f = keys[0][1];
    for (const [ms, fr] of keys) {
      if (tt >= ms) f = fr; else break;
    }
    return f;
  }

  _setFaceFrames(eye, mouth) {
    const rig = this.rig;
    if (!rig) return;
    if (eye !== rig.eyeFrame) {
      rig.eyeFrame = eye;
      const n = Math.max(1, Math.min(8, eye | 0));
      if (this._selectBakedFrame(rig, 'Es', n)) {
        rig.eyeTex.offset.set(0, 0);
      } else {
        const k = n - 1;
        rig.eyeTex.offset.set((k % 2) * 0.5, Math.floor(k / 2) * 0.25);
      }
    }
    if (mouth !== rig.mouthFrame) {
      rig.mouthFrame = mouth;
      const n = Math.max(1, Math.min(8, mouth | 0));
      if (this._selectBakedFrame(rig, 'Mh', n)) {
        rig.mouthTex.offset.set(0, 0);
      } else {
        const k = n - 1;
        rig.mouthTex.offset.set((k % 2) * 0.5, Math.floor(k / 2) * 0.25);
      }
    }
  }

  setForm(form) {
    if (form !== 'normal' && form !== 'shiny') return;
    if (this.form === form) return;
    this.form = form;
    if (!this.loaded || !this.rig) return;
    this._applyForm(this.rig);
  }

  hitTest(clientX, clientY) {
    if (!this.loaded) return false;
    const rect = this.canvas.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return false;
    const gl = this.renderer.getContext();
    const sx = Math.round((clientX - rect.left) * (this.canvas.width / rect.width));
    const sy = Math.round((clientY - rect.top) * (this.canvas.height / rect.height));
    const buf = new Uint8Array(4);
    gl.readPixels(sx, this.canvas.height - 1 - sy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf[3] > 24;
  }

  _loop() {
    const tick = () => {
      requestAnimationFrame(tick);
      const now = performance.now();
      const dt = Math.min((now - this._lastTime) / 1000, 0.05);
      this._lastTime = now;
      const rig = this.rig;
      if (this.loaded && rig) {
        rig.mixer.update(dt);
        if (this.yaw !== this.targetYaw) {
          const diff = Math.atan2(Math.sin(this.targetYaw - this.yaw), Math.cos(this.targetYaw - this.yaw));
          if (Math.abs(diff) < 0.002) this.yaw = this.targetYaw;
          else this.yaw += diff * (1 - Math.exp(-dt * 14));
          this._applyYaw();
        }
        if (rig.faceTrack) {
          const t = performance.now() - rig.faceStart;
          this._setFaceFrames(this._frameAt(rig.faceTrack.eye, t), this._frameAt(rig.faceTrack.mouth, t));
        }
      }
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }
}
