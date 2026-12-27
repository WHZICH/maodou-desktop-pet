import { DollView } from 'pet://app/renderer/doll.js';
import { DollAudio } from 'pet://app/renderer/audio.js';

const wrap = document.getElementById('wrap');
const canvas = document.getElementById('c');
const view = new DollView(canvas);
const audio = new DollAudio();
view.onMotionEnd = (name) => window.petAPI.send({ type: 'motion-ended', motion: name });

let state = null;
let ignoring = true;
let drag = null;
let clickTimer = null;
let travelAnim = null;
let pendingVoice = null;

function travelOffset(t, tr) {
  if (t <= 0) return 0;
  if (t >= tr.T) return tr.D;
  const accel = tr.v / tr.e;
  if (t < tr.e1) return 0.5 * accel * t * t;
  if (t > tr.T - tr.e1) {
    const r = tr.T - t;
    return tr.D - 0.5 * accel * r * r;
  }
  const peakS = 0.5 * accel * tr.e1 * tr.e1;
  return peakS + accel * tr.e1 * (t - tr.e1);
}

// 用 rAF 逐帧驱动窗口位置，跟随显示器刷新率，窗口移动更顺滑
function travelTick(tr) {
  if (travelAnim !== tr) return;
  const t = (Date.now() - tr.start) / 1000;
  const s = travelOffset(t, tr);
  const nx = Math.round(tr.x + tr.nx * s);
  const ny = Math.round(tr.y + tr.ny * s);
  if (nx !== tr.lastX || ny !== tr.lastY) {
    tr.lastX = nx;
    tr.lastY = ny;
    window.petAPI.send({ type: 'travel-move', x: nx, y: ny });
  }
  if (t >= tr.T) {
    travelAnim = null;
    return;
  }
  requestAnimationFrame(() => travelTick(tr));
}

view.load()
  .then(() => {
    if (pendingVoice) {
      const v = pendingVoice;
      pendingVoice = null;
      audio.playMotionVoice(v.motion, v.pitch, view.manifests[v.species], v.species);
    }
  })
  .catch((err) => console.error('asset load failed', err));

window.petAPI.onMessage((msg) => {
  switch (msg.type) {
    case 'state': {
      const prev = state;
      state = msg.state;
      if (!prev || prev.species !== state.species) view.setSpecies(state.species);
      if (!prev || prev.form !== state.form) view.setForm(state.form);
      break;
    }
    case 'play':
      view.playMotion(msg.motion, msg.dir);
      break;
    case 'face-override':
      view.setFaceOverride(msg.name);
      break;
    case 'voice-motion':
      if (view.loaded && view.manifests[msg.species]) {
        audio.playMotionVoice(msg.motion, msg.pitch, view.manifests[msg.species], msg.species);
      } else {
        pendingVoice = msg;
      }
      break;
    case 'voice-main':
      audio.playMainVoice(msg.pitch, msg.species);
      break;
    case 'reset-view':
      view.resetView();
      break;
    case 'travel-start':
      if (msg.travel) {
        const tr = msg.travel;
        travelAnim = tr;
        tr.lastX = tr.x;
        tr.lastY = tr.y;
        requestAnimationFrame(() => travelTick(tr));
      }
      break;
    case 'travel-stop':
      travelAnim = null;
      break;
    default:
      break;
  }
});

window.petAPI.send({ type: 'hello' });

function setIgnore(v) {
  if (ignoring === v) return;
  ignoring = v;
  window.petAPI.send({ type: 'ignore-mouse', ignore: v });
}

window.addEventListener('mousedown', (e) => {
  if (drag) return;
  if (e.button !== 0 && e.button !== 2) return;
  if (!view.hitTest(e.clientX, e.clientY)) return;
  drag = { button: e.button, sx: e.screenX, sy: e.screenY, px: e.clientX, py: e.clientY, moved: false };
});

window.addEventListener('mousemove', (e) => {
  if (drag) {
    if (!drag.moved && Math.hypot(e.screenX - drag.sx, e.screenY - drag.sy) > 4) {
      drag.moved = true;
      wrap.classList.add('dragging');
      if (drag.button === 0) window.petAPI.send({ type: 'drag-start', x: drag.sx, y: drag.sy });
    }
    if (!drag.moved) return;
    if (drag.button === 2) {
      view.orbitBy(e.clientX - drag.px, e.clientY - drag.py);
    } else {
      window.petAPI.send({ type: 'drag-move', x: e.screenX, y: e.screenY });
    }
    drag.px = e.clientX;
    drag.py = e.clientY;
    return;
  }
  setIgnore(!view.hitTest(e.clientX, e.clientY));
});

window.addEventListener('mouseup', (e) => {
  if (!drag || e.button !== drag.button) return;
  const d = drag;
  drag = null;
  wrap.classList.remove('dragging');
  if (d.button === 0) {
    if (d.moved) window.petAPI.send({ type: 'drag-end' });
    else if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
      window.petAPI.send({ type: 'open-panel' });
    } else {
      clickTimer = setTimeout(() => {
        clickTimer = null;
        window.petAPI.send({ type: 'poke' });
      }, 230);
    }
    return;
  }
  if (d.moved) return;
  window.petAPI.send({ type: 'context-menu' });
});

window.addEventListener('wheel', (e) => {
  if (!view.hitTest(e.clientX, e.clientY)) return;
  e.preventDefault();
  view.zoomBy(e.deltaY);
}, { passive: false });

window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

window.addEventListener('mouseleave', () => {
  if (!drag) setIgnore(true);
});
