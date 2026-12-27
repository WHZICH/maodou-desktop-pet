import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const LOOP_MOTIONS = new Set([
  'Idle', 'Run', 'Walk', 'Relax', 'SleepStand', 'Stun',
  'Skill1Loop', 'Skill2Loop1', 'Skill2Loop2', 'Skill3Loop',
]);

export const MOTION_FACE = { Show: 'SleepStand' };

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
    this.manifest = null;
    this.clips = new Map();
    this.current = 'Idle';
    this.currentClip = 'Idle';
    this.currentAction = null;
    this.actions = new Set();
    this.queue = [];
    this.faceOverride = null;
    this.faceTrack = null;
    this.pendingMotion = null;
    this.pendingDir = null;
    this.onMotionEnd = null;
    this.yaw = 0;
    this.targetYaw = 0;
    this.rotCenter = null;
    this.faceStart = 0;
    this.eyeFrame = 0;
    this.mouthFrame = 0;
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

  async load(manifest) {
    this.manifest = manifest;
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync('pet://app/assets/models/maodou.glb');
    this.model = gltf.scene;
    this.scene.add(this.model);

    const idleClip = gltf.animations.find((a) => a.name === 'Idle') || gltf.animations[0];
    idleClip.name = 'Idle';
    const pelvisTrack = idleClip.tracks.find((t) => t.name === 'Bip001.position');
    const pelvisBase = pelvisTrack ? pelvisTrack.values.slice(0, 3) : null;
    neutralizeRootMotion(idleClip, pelvisBase);
    this.clips.set('Idle', idleClip);

    const extras = manifest.motions.filter((m) => m.key && m.name !== 'Idle');
    await Promise.all(extras.map(async (m) => {
      try {
        const g = await loader.loadAsync(`pet://app/assets/anims/${m.name}.glb`);
        const clip = g.animations && g.animations[0];
        if (clip) {
          clip.name = m.name;
          neutralizeRootMotion(clip, pelvisBase);
          this.clips.set(m.name, clip);
        }
      } catch (err) {
        console.warn('anim load failed', m.name, err);
      }
    }));

    const texLoader = new THREE.TextureLoader();
    this.textures = { normal: {}, shiny: {} };
    const jobs = [];
    for (const form of ['normal', 'shiny']) {
      for (const part of ['By', 'Es', 'Mh']) {
        jobs.push(texLoader.loadAsync(`pet://app/assets/textures/${form}_${part}.png`).then((tex) => {
          tex.flipY = false;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 4;
          if (part !== 'By') {
            tex.generateMipmaps = false;
            tex.minFilter = THREE.LinearFilter;
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
          }
          this.textures[form][part] = tex;
        }));
      }
    }
    await Promise.all(jobs);

    this.mats = {};
    this.model.traverse((o) => {
      if (!o.isMesh) return;
      const src = Array.isArray(o.material) ? o.material[0] : o.material;
      const name = (src && src.name) || '';
      const part = name.endsWith('_By') ? 'By' : name.endsWith('_Es') ? 'Es' : 'Mh';
      o.frustumCulled = false;
      o.material = this._makeMaterial(part);
      this.mats[part] = o.material;
    });

    this.eyeTex = this.mats.Es.map;
    this.mouthTex = this.mats.Mh.map;

    this.mixer = new THREE.AnimationMixer(this.model);
    this.mixer.addEventListener('finished', (e) => this._onActionFinished(e));

    this.loaded = true;
    this.playMotion(this.pendingMotion || 'Idle', this.pendingDir);
    this.pendingMotion = null;
    this.pendingDir = null;
    this.mixer.update(0);
    this._fitCamera();
    this._applyYaw();
    this._loop();
  }

  _makeMaterial(part) {
    const map = this.textures[this.form][part];
    if (part === 'By') {
      return new THREE.MeshStandardMaterial({ map, roughness: 0.9, metalness: 0 });
    }
    return new THREE.MeshBasicMaterial({ map, alphaTest: 0.3333 });
  }

  _fitCamera() {
    this.model.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    this.model.traverse((o) => {
      if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
      const pos = o.geometry.attributes.position;
      const step = Math.max(1, Math.floor(pos.count / 900));
      for (let i = 0; i < pos.count; i += step) {
        o.getVertexPosition(i, v);
        v.applyMatrix4(o.matrixWorld);
        box.expandByPoint(v);
      }
    });
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const margin = 1.1;
    const distH = ((size.y * margin) / 2) / Math.tan(vFov / 2);
    const distW = ((size.x * margin) / 2) / (Math.tan(vFov / 2) * this.camera.aspect);
    const dist = Math.max(distH, distW) + size.z / 2;
    this.viewCenter.copy(center);
    this.rotCenter = { x: center.x - this.model.position.x, z: center.z - this.model.position.z };
    this.baseDist = dist;
    this._updateCamera();
    this.camera.updateProjectionMatrix();
  }

  _applyYaw() {
    if (!this.model) return;
    const cs = Math.cos(this.yaw);
    const sn = Math.sin(this.yaw);
    this.model.rotation.y = this.yaw;
    const c = this.rotCenter;
    if (c) {
      // 绕身体中轴旋转，避免转身时在窗口里左右偏移
      this.model.position.set(c.x - (c.x * cs + c.z * sn), 0, c.z - (-c.x * sn + c.z * cs));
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
    this.zoom = Math.max(0.45, Math.min(2.6, this.zoom * Math.exp(-deltaY * 0.0012)));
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
    if (!this.loaded) {
      this.pendingMotion = name;
      this.pendingDir = dir || null;
      return;
    }
    this.targetYaw = (name === 'Walk' || name === 'Run') && dir ? Math.atan2(dir.dx, dir.dy || 0) : 0;
    const skill = SKILL_MOTIONS[name];
    if (skill) {
      if (!skill.parts.every(([part]) => this.clips.has(part))) return;
      this.current = name;
      this.queue = skill.parts.slice(1);
      this._startClip(skill.parts[0][0], skill.parts[0][1]);
      return;
    }
    if (!this.clips.has(name)) return;
    this.current = name;
    this.queue = [];
    this._startClip(name, LOOP_MOTIONS.has(name) ? Infinity : 1);
  }

  // plays: 1 = 播一次定格, Infinity = 无限循环, >1 = 循环指定遍数
  _startClip(clipName, plays) {
    const clip = this.clips.get(clipName);
    if (!clip) return;
    const action = this.mixer.clipAction(clip);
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
    for (const other of this.actions) {
      if (other !== action) other.fadeOut(0.16);
    }
    action.fadeIn(0.16);
    action.play();
    this.actions.add(action);
    this.currentAction = action;
    this.currentClip = clipName;
    this._startFace(this.faceOverride || this._faceKeyFor(clipName), !!this.faceOverride);
  }

  _onActionFinished(e) {
    if (e.action !== this.currentAction) return;
    if (LOOP_MOTIONS.has(this.current)) return;
    if (this.queue.length) {
      const [part, plays] = this.queue.shift();
      this._startClip(part, plays);
      return;
    }
    if (this.onMotionEnd) this.onMotionEnd(this.current);
    this.playMotion('Idle');
  }

  _faceKeyFor(motion) {
    const key = MOTION_FACE[motion] || motion;
    return this.manifest.face[key] ? key : 'Idle';
  }

  setFaceOverride(name) {
    this.faceOverride = name || null;
    if (!this.loaded) return;
    this._startFace(this.faceOverride || this._faceKeyFor(this.currentClip), !!this.faceOverride);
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
    const track = this.manifest.face[key] || this.manifest.face.Idle;
    this.faceTrack = hold
      ? { eye: this._steadyTrack(track.eye), mouth: this._steadyTrack(track.mouth) }
      : track;
    this.faceStart = performance.now();
    this.eyeFrame = 0;
    this.mouthFrame = 0;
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
    if (eye !== this.eyeFrame) {
      this.eyeFrame = eye;
      const n = Math.max(1, Math.min(8, eye | 0)) - 1;
      this.eyeTex.offset.set((n % 2) * 0.5, Math.floor(n / 2) * 0.25);
    }
    if (mouth !== this.mouthFrame) {
      this.mouthFrame = mouth;
      const n = Math.max(1, Math.min(8, mouth | 0)) - 1;
      this.mouthTex.offset.set((n % 2) * 0.5, Math.floor(n / 2) * 0.25);
    }
  }

  setForm(form) {
    if (form !== 'normal' && form !== 'shiny') return;
    if (this.form === form) return;
    this.form = form;
    if (!this.loaded) return;
    for (const part of ['By', 'Es', 'Mh']) {
      const mat = this.mats[part];
      mat.map = this.textures[form][part];
      mat.needsUpdate = true;
    }
    this.eyeTex = this.mats.Es.map;
    this.mouthTex = this.mats.Mh.map;
    this.eyeFrame = 0;
    this.mouthFrame = 0;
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
      if (this.loaded) {
        this.mixer.update(dt);
        if (this.yaw !== this.targetYaw) {
          const diff = Math.atan2(Math.sin(this.targetYaw - this.yaw), Math.cos(this.targetYaw - this.yaw));
          if (Math.abs(diff) < 0.002) this.yaw = this.targetYaw;
          else this.yaw += diff * (1 - Math.exp(-dt * 14));
          this._applyYaw();
        }
        if (this.faceTrack) {
          const t = performance.now() - this.faceStart;
          this._setFaceFrames(this._frameAt(this.faceTrack.eye, t), this._frameAt(this.faceTrack.mouth, t));
        }
      }
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }
}
