import { DollView } from 'pet://app/renderer/doll.js';
import { DollAudio } from 'pet://app/renderer/audio.js';

const wrap = document.getElementById('wrap');
const canvas = document.getElementById('c');
const view = new DollView(canvas);
const audio = new DollAudio();
view.onMotionEnd = (name) => window.petAPI.send({ type: 'motion-ended', motion: name });

let manifest = null;
let state = null;
let ignoring = true;
let drag = null;
let clickTimer = null;

fetch('pet://app/data/manifest.json')
  .then((r) => r.json())
  .then(async (m) => {
    manifest = m;
    await view.load(m);
  })
  .catch((err) => console.error('manifest load failed', err));

window.petAPI.onMessage((msg) => {
  switch (msg.type) {
    case 'state': {
      const prev = state;
      state = msg.state;
      if (!prev || prev.form !== state.form) view.setForm(state.form);
      break;
    }
    case 'play':
      view.playMotion(msg.motion);
      break;
    case 'face-override':
      view.setFaceOverride(msg.name);
      break;
    case 'voice-motion':
      if (manifest) audio.playMotionVoice(msg.motion, msg.pitch, manifest);
      break;
    case 'voice-main':
      audio.playMainVoice(msg.pitch);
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
