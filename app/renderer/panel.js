import { DollView, motionFace, SKILL_MOTIONS } from 'pet://app/renderer/doll.js';
import { DollAudio } from 'pet://app/renderer/audio.js';
import { speciesInfo } from 'pet://app/renderer/species.js';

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
const facePin = document.getElementById('facePin');
const pitch = document.getElementById('pitch');
const pitchChip = document.getElementById('pitchChip');
const formChipText = document.getElementById('formChipText');
const formAvatar = document.getElementById('formAvatar');
const avatarPicker = document.getElementById('avatarPicker');
const petName = document.getElementById('petName');
const petNameText = document.getElementById('petNameText');
const petTag = document.getElementById('petTag');
const speciesPicker = document.getElementById('speciesPicker');
const toneLow = document.getElementById('toneLow');
const toneHigh = document.getElementById('toneHigh');
const loadingEl = document.getElementById('loading');

const view = new DollView(canvas);
const audio = new DollAudio();
view.onMotionEnd = (name) => window.petAPI.send({ type: 'motion-ended', motion: name });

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
  const info = speciesInfo(s.species);
  view.setSpecies(info.id);
  view.setForm(s.form);
  document.querySelectorAll('.species-option').forEach((o) => {
    const on = o.dataset.species === info.id;
    o.classList.toggle('active', on);
    o.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const formKey = s.form === 'shiny' ? 'shiny' : 'normal';
  document.querySelectorAll('.avatar-option').forEach((o) => {
    o.hidden = o.dataset.form !== formKey;
    const on = o.dataset.species === info.id && o.dataset.form === formKey;
    o.classList.toggle('active', on);
    o.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.tab[data-form]').forEach((t) => {
    t.classList.toggle('active', t.dataset.form === s.form);
  });
  petNameText.textContent = info.name;
  petTag.textContent = info.tag || '';
  petTag.hidden = !info.tag;
  formChipText.textContent = s.form === 'normal' ? '普通' : '异色';
  const avatarSrc = `pet://app/assets/avatars/${info.id}_${s.form === 'shiny' ? 'shiny' : 'normal'}.png`;
  if (formAvatar.getAttribute('src') !== avatarSrc) formAvatar.src = avatarSrc;
  if (motionSel.value !== s.motion) motionSel.value = s.motion;
  const faceVal = s.faceOverride || motionFace(s.species, s.motion) || '';
  if (faceSel.value !== faceVal) faceSel.value = faceVal;
  facePin.checked = !!s.facePinned;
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

facePin.addEventListener('change', () => {
  if (!state) return;
  if (!facePin.checked) {
    window.petAPI.send({ type: 'set-face-pin', pinned: false });
    return;
  }
  let name = faceSel.value;
  if (!name) {
    const manifest = view.manifests[state.species];
    const key = motionFace(state.species, state.motion) || state.motion;
    name = manifest && manifest.face && manifest.face[key] ? key : 'Idle';
    if (![...faceSel.options].some((o) => o.value === name)) name = 'Idle';
  }
  window.petAPI.send({ type: 'set-face-pin', pinned: true, name });
});

function setSpeciesMenu(open) {
  speciesPicker.classList.toggle('open', open);
  petName.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function setAvatarMenu(open) {
  avatarPicker.classList.toggle('open', open);
  formAvatar.setAttribute('aria-expanded', open ? 'true' : 'false');
}

petName.addEventListener('click', (e) => {
  e.stopPropagation();
  setAvatarMenu(false);
  setSpeciesMenu(!speciesPicker.classList.contains('open'));
});

formAvatar.addEventListener('click', (e) => {
  e.stopPropagation();
  setSpeciesMenu(false);
  setAvatarMenu(!avatarPicker.classList.contains('open'));
});

formAvatar.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    setSpeciesMenu(false);
    setAvatarMenu(!avatarPicker.classList.contains('open'));
  }
});

document.querySelectorAll('.avatar-option').forEach((o) => {
  o.addEventListener('click', () => {
    setAvatarMenu(false);
    if (!state) return;
    if (state.species !== o.dataset.species) window.petAPI.send({ type: 'set-species', species: o.dataset.species });
    if (state.form !== o.dataset.form) window.petAPI.send({ type: 'set-form', form: o.dataset.form });
  });
});

petName.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    setSpeciesMenu(!speciesPicker.classList.contains('open'));
  }
});

document.querySelectorAll('.species-option').forEach((o) => {
  o.addEventListener('click', () => {
    setSpeciesMenu(false);
    if (state && state.species === o.dataset.species) return;
    window.petAPI.send({ type: 'set-species', species: o.dataset.species });
  });
});

document.addEventListener('click', (e) => {
  if (!speciesPicker.contains(e.target)) setSpeciesMenu(false);
  if (!avatarPicker.contains(e.target)) setAvatarMenu(false);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    setSpeciesMenu(false);
    setAvatarMenu(false);
  }
});

document.querySelectorAll('.tab[data-form]').forEach((t) => {
  t.addEventListener('click', () => window.petAPI.send({ type: 'set-form', form: t.dataset.form }));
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
  window.petAPI.send({ type: 'poke' });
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
    case 'voice-motion': {
      const m = view.manifests[msg.species];
      if (m) audio.playMotionVoice(msg.motion, msg.pitch, m, msg.species);
      break;
    }
    case 'voice-main':
      audio.playMainVoice(msg.pitch, msg.species);
      break;
    default:
      break;
  }
});

window.__test = {
  play: (name) => window.petAPI.send({ type: 'play-motion', name }),
  setForm: (form) => window.petAPI.send({ type: 'set-form', form }),
  setSpecies: (species) => window.petAPI.send({ type: 'set-species', species }),
};

view.load()
  .then(() => {
    buildSelects(view.manifests[view.species]);
    loadingEl.style.display = 'none';
    if (state) applyState(state);
  })
  .catch((err) => {
    console.error('panel init failed', err);
    loadingEl.textContent = '加载失败：' + err.message;
  });

function fitPanel() {
  const page = document.querySelector('.page');
  const top = document.querySelector('.topbar');
  const cs = getComputedStyle(page);
  const gap = parseFloat(cs.rowGap) || 0;
  let h = top.offsetHeight + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  [...page.children].forEach((c, i) => { h += c.offsetHeight + (i ? gap : 0); });
  window.petAPI.send({ type: 'resize-panel', height: Math.ceil(h) });
}

fitPanel();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitPanel);

window.petAPI.send({ type: 'hello' });
