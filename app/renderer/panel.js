import { DollView, MOTION_FACE, SKILL_MOTIONS } from 'pet://app/renderer/doll.js';
import { DollAudio } from 'pet://app/renderer/audio.js';

const FACE_PRESETS = [
  ['Idle', '平和 · 默认'],
  ['Happy', '开心'],
  ['Anger', '生气'],
  ['Sad', '难过'],
  ['Fear', '害怕'],
  ['Shock', '惊讶'],
  ['SleepStand', '睡觉'],
];

const MOTION_ORDER = [
  'Idle', 'Anger', 'Fear', 'Happy', 'Relax', 'Sad', 'Shock', 'Show', 'CallOut',
  'Run', 'Walk', 'SleepStand', 'Stun', 'Attack1', 'Attack2',
  'Skill1', 'Skill2', 'Skill3',
];

const canvas = document.getElementById('stage');
const motionSel = document.getElementById('motionSel');
const faceSel = document.getElementById('faceSel');
const pitch = document.getElementById('pitch');
const pitchChip = document.getElementById('pitchChip');
const formChipText = document.getElementById('formChipText');
const formAvatar = document.getElementById('formAvatar');
const toneLow = document.getElementById('toneLow');
const toneHigh = document.getElementById('toneHigh');
const loadingEl = document.getElementById('loading');

const view = new DollView(canvas);
const audio = new DollAudio();
view.onMotionEnd = (name) => window.petAPI.send({ type: 'motion-ended', motion: name });

let manifest = null;
let state = null;
let selectsBuilt = false;

function updatePitchUI(v) {
  pitchChip.textContent = v === 0 ? '原声 0' : `音调 ${v > 0 ? '+' : ''}${v}`;
  toneLow.classList.toggle('on', v <= -96);
  toneHigh.classList.toggle('on', v >= 96);
}

function buildSelects(m) {
  const skillOfPart = new Map();
  for (const [name, skill] of Object.entries(SKILL_MOTIONS)) {
    for (const [part] of skill.parts) skillOfPart.set(part, name);
  }
  const entries = new Map();
  for (const mo of m.motions) {
    const skillName = skillOfPart.get(mo.name);
    if (skillName) {
      if (!entries.has(skillName)) entries.set(skillName, SKILL_MOTIONS[skillName].label);
      continue;
    }
    entries.set(mo.name, mo.label);
  }
  const ordered = [
    ...MOTION_ORDER.filter((n) => entries.has(n)),
    ...[...entries.keys()].filter((n) => !MOTION_ORDER.includes(n)),
  ];
  motionSel.innerHTML = '';
  for (const name of ordered) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = entries.get(name);
    motionSel.appendChild(opt);
  }
  faceSel.innerHTML = '';
  for (const [key, label] of FACE_PRESETS) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = label;
    faceSel.appendChild(opt);
  }
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = '跟随动作';
  faceSel.appendChild(auto);
  selectsBuilt = true;
}

function applyState(s) {
  state = s;
  view.setForm(s.form);
  if (!selectsBuilt) return;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.form === s.form));
  formChipText.textContent = s.form === 'normal' ? '普通' : '异色';
  const avatarForm = s.form === 'shiny' ? 'shiny' : 'normal';
  if (formAvatar.dataset.form !== avatarForm) {
    formAvatar.dataset.form = avatarForm;
    formAvatar.src = `pet://app/assets/avatars/${avatarForm}.png`;
  }
  if (motionSel.value !== s.motion) motionSel.value = s.motion;
  const faceVal = s.faceOverride || MOTION_FACE[s.motion] || '';
  if (faceSel.value !== faceVal) faceSel.value = faceVal;
  if (document.activeElement !== pitch) {
    pitch.value = s.pitch;
    updatePitchUI(s.pitch);
  }
}

motionSel.addEventListener('change', () => {
  window.petAPI.send({ type: 'play-motion', name: motionSel.value });
});

faceSel.addEventListener('change', () => {
  window.petAPI.send({ type: 'set-face', name: faceSel.value || null });
});

document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => window.petAPI.send({ type: 'set-form', form: t.dataset.form }));
});

document.getElementById('compareBtn').addEventListener('click', () => {
  const next = state && state.form === 'shiny' ? 'normal' : 'shiny';
  window.petAPI.send({ type: 'set-form', form: next });
});

pitch.addEventListener('input', () => {
  const v = Number(pitch.value);
  updatePitchUI(v);
  window.petAPI.send({ type: 'set-pitch', value: v });
});

document.getElementById('listenBtn').addEventListener('click', () => {
  window.petAPI.send({ type: 'listen-voice' });
});

document.getElementById('closeBtn').addEventListener('click', () => window.petAPI.send({ type: 'close-panel' }));

canvas.addEventListener('click', (e) => {
  if (!view.hitTest(e.clientX, e.clientY)) return;
  window.petAPI.send({ type: 'play-motion', name: motionSel.value || 'Idle' });
});

window.petAPI.onMessage((msg) => {
  switch (msg.type) {
    case 'state':
      applyState(msg.state);
      break;
    case 'play':
      view.playMotion(msg.motion, msg.dir);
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

window.__test = {
  play: (name) => window.petAPI.send({ type: 'play-motion', name }),
  setForm: (form) => window.petAPI.send({ type: 'set-form', form }),
};

fetch('pet://app/data/manifest.json')
  .then((r) => r.json())
  .then(async (m) => {
    manifest = m;
    buildSelects(m);
    await view.load(m);
    loadingEl.style.display = 'none';
    if (state) applyState(state);
  })
  .catch((err) => {
    console.error('panel init failed', err);
    loadingEl.textContent = '加载失败：' + err.message;
  });

window.petAPI.send({ type: 'hello' });
