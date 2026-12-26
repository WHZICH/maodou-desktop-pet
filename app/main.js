const { app, BrowserWindow, ipcMain, protocol, Menu, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const APP_DIR = __dirname;
const SHOT = process.argv.includes('--shot');

protocol.registerSchemesAsPrivileged([
  { scheme: 'pet', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.mp3': 'audio/mpeg',
  '.ttf': 'font/ttf',
};

const POKE_MOTIONS = ['Happy', 'Show', 'CallOut', 'Shock', 'Anger', 'Sad', 'Fear', 'Attack1', 'Attack2'];

const IDLE_SLEEP_MS = 60000;
const AMBIENT_IDLE_MS = 8000;
const AMBIENT_MIN_MS = 18000;
const AMBIENT_MAX_MS = 40000;
const AMBIENT_MOTIONS = ['Walk', 'Run', 'Show', 'Attack1', 'Attack2', 'Skill1', 'Skill2', 'Skill3'];
const AMBIENT_HOLD_MS = { Walk: 2500, Run: 2300 };
const RELAX_HOLD_MS = 6400;

let petWin = null;
let panelWin = null;
let dragOrigin = null;
let pendingNext = null;
let returnTimer = null;
let lastInteraction = Date.now();
let lastIdleTrigger = Date.now();
let lastAmbient = Date.now();
let ambientGap = randomAmbientGap();
let firstPokePending = true;
let startupPlayed = false;

const state = {
  form: 'normal',
  motion: 'Idle',
  faceOverride: null,
  pitch: 0,
  pinned: true,
};

function alive(w) {
  return w && !w.isDestroyed();
}

function sendTo(w, msg) {
  if (alive(w)) w.webContents.send('main-msg', msg);
}

function broadcast(msg) {
  for (const w of [petWin, panelWin]) sendTo(w, msg);
}

function pushState() {
  broadcast({ type: 'state', state });
}

function randomAmbientGap() {
  return AMBIENT_MIN_MS + Math.random() * (AMBIENT_MAX_MS - AMBIENT_MIN_MS);
}

function touch() {
  lastInteraction = Date.now();
}

function playMotion(name, senderWin, opts = {}) {
  if (!name) return;
  clearTimeout(returnTimer);
  returnTimer = null;
  pendingNext = opts.next || null;
  state.motion = name;
  state.faceOverride = null;
  broadcast({ type: 'face-override', name: null });
  pushState();
  broadcast({ type: 'play', motion: name });
  sendTo(senderWin, { type: 'voice-motion', motion: name, pitch: state.pitch });
  if (opts.holdMs) {
    returnTimer = setTimeout(() => {
      returnTimer = null;
      if (state.motion !== name) return;
      state.motion = 'Idle';
      pushState();
      broadcast({ type: 'play', motion: 'Idle' });
    }, opts.holdMs);
  }
}

function onPoke(win) {
  touch();
  if (state.motion === 'SleepStand') {
    playMotion('Shock', win, { next: 'Anger' });
    return;
  }
  if (firstPokePending) {
    firstPokePending = false;
    if (Math.random() < 0.5) playMotion('Happy', win);
    else playMotion('Relax', win, { holdMs: RELAX_HOLD_MS });
    return;
  }
  playMotion(POKE_MOTIONS[Math.floor(Math.random() * POKE_MOTIONS.length)], win);
}

function triggerTick() {
  const now = Date.now();
  if (state.motion !== 'Idle') return;
  const idleFor = now - lastInteraction;
  if (idleFor >= IDLE_SLEEP_MS) {
    if (now - lastIdleTrigger >= IDLE_SLEEP_MS) {
      lastIdleTrigger = now;
      playMotion(Math.random() < 0.5 ? 'SleepStand' : 'Sad', petWin);
    }
    return;
  }
  if (idleFor >= AMBIENT_IDLE_MS && now - lastAmbient >= ambientGap) {
    lastAmbient = now;
    ambientGap = randomAmbientGap();
    const pick = AMBIENT_MOTIONS[Math.floor(Math.random() * AMBIENT_MOTIONS.length)];
    playMotion(pick, petWin, { holdMs: AMBIENT_HOLD_MS[pick] || 0 });
  }
}

function setForm(form) {
  if (form !== 'normal' && form !== 'shiny') return;
  state.form = form;
  pushState();
}

function togglePin() {
  state.pinned = !state.pinned;
  if (alive(petWin)) petWin.setAlwaysOnTop(state.pinned, 'screen-saver');
  pushState();
}

function popupPetMenu(win) {
  const menu = Menu.buildFromTemplate([
    { label: '详情', click: () => ensurePanel() },
    { label: '随机动作', click: () => { touch(); playMotion(POKE_MOTIONS[Math.floor(Math.random() * POKE_MOTIONS.length)], petWin); } },
    { type: 'separator' },
    { label: '切换形态（普通 / 异色）', click: () => setForm(state.form === 'normal' ? 'shiny' : 'normal') },
    { label: state.pinned ? '取消置顶' : '置顶显示', click: () => togglePin() },
    { type: 'separator' },
    { label: '退出桌宠', click: () => app.quit() },
  ]);
  menu.popup({ window: win });
}

function createPetWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const W = 300;
  const H = 320;
  petWin = new BrowserWindow({
    width: W,
    height: H,
    x: workArea.x + workArea.width - W - 40,
    y: workArea.y + workArea.height - H - 24,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    title: '帽兜娃娃',
    webPreferences: {
      preload: path.join(APP_DIR, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  petWin.setAlwaysOnTop(state.pinned, 'screen-saver');
  petWin.setIgnoreMouseEvents(true, { forward: true });
  petWin.loadURL('pet://app/renderer/pet.html');
  petWin.on('closed', () => { petWin = null; });
}

function createPanelWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const W = 432;
  const H = Math.min(848, workArea.height - 30);
  panelWin = new BrowserWindow({
    width: W,
    height: H,
    x: Math.round(workArea.x + (workArea.width - W) / 2),
    y: Math.round(workArea.y + (workArea.height - H) / 2),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: true,
    fullscreenable: false,
    show: false,
    title: '帽兜娃娃 · 炫彩详情',
    webPreferences: {
      preload: path.join(APP_DIR, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  panelWin.loadURL('pet://app/renderer/panel.html');
  panelWin.once('ready-to-show', () => panelWin && panelWin.show());
  panelWin.on('closed', () => { panelWin = null; });
}

function ensurePanel() {
  if (!alive(panelWin)) {
    createPanelWindow();
  } else {
    if (panelWin.isMinimized()) panelWin.restore();
    panelWin.show();
    panelWin.focus();
  }
}

function registerProtocol() {
  protocol.handle('pet', async (request) => {
    try {
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.pathname);
      const filePath = path.normalize(path.join(APP_DIR, rel));
      if (!filePath.startsWith(APP_DIR)) return new Response('forbidden', { status: 403 });
      const data = await fs.promises.readFile(filePath);
      const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      return new Response(data, { headers: { 'content-type': type, 'cache-control': 'no-cache' } });
    } catch (err) {
      return new Response('not found', { status: 404 });
    }
  });
}

function registerIpc() {
  ipcMain.on('renderer-msg', (event, msg) => {
    if (!msg || typeof msg.type !== 'string') return;
    const win = BrowserWindow.fromWebContents(event.sender);
    switch (msg.type) {
      case 'hello':
        if (!startupPlayed) {
          startupPlayed = true;
          playMotion('CallOut', petWin);
        }
        sendTo(win, { type: 'state', state });
        sendTo(win, { type: 'play', motion: state.motion });
        break;
      case 'play-motion':
        touch();
        playMotion(msg.name, win);
        break;
      case 'poke':
        onPoke(win);
        break;
      case 'set-face': {
        touch();
        state.faceOverride = msg.name || null;
        pushState();
        broadcast({ type: 'face-override', name: state.faceOverride });
        break;
      }
      case 'motion-ended':
        if (state.motion === msg.motion) {
          if (pendingNext) {
            playMotion(pendingNext, petWin);
          } else {
            state.motion = 'Idle';
            pushState();
          }
        }
        break;
      case 'set-form':
        touch();
        setForm(msg.form);
        break;
      case 'set-pitch': {
        touch();
        const v = Math.max(-100, Math.min(100, Math.round(Number(msg.value) || 0)));
        state.pitch = v;
        pushState();
        break;
      }
      case 'listen-voice':
        touch();
        sendTo(win, { type: 'voice-main', pitch: state.pitch });
        break;
      case 'open-panel':
        ensurePanel();
        break;
      case 'close-panel':
        if (alive(panelWin)) panelWin.close();
        break;
      case 'minimize-panel':
        if (alive(panelWin)) panelWin.minimize();
        break;
      case 'drag-start':
        if (alive(petWin)) {
          const [wx, wy] = petWin.getPosition();
          const [ww, wh] = petWin.getSize();
          dragOrigin = { x: msg.x, y: msg.y, wx, wy, ww, wh };
        }
        break;
      case 'drag-move':
        if (dragOrigin && alive(petWin)) {
          petWin.setBounds({
            x: Math.round(dragOrigin.wx + msg.x - dragOrigin.x),
            y: Math.round(dragOrigin.wy + msg.y - dragOrigin.y),
            width: dragOrigin.ww,
            height: dragOrigin.wh,
          });
        }
        break;
      case 'drag-end':
        dragOrigin = null;
        break;
      case 'ignore-mouse':
        if (alive(petWin)) petWin.setIgnoreMouseEvents(!!msg.ignore, { forward: true });
        break;
      case 'context-menu':
        if (alive(petWin)) popupPetMenu(petWin);
        break;
      case 'toggle-pin':
        togglePin();
        break;
      case 'quit':
        app.quit();
        break;
      default:
        break;
    }
  });
}

async function runShot() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shotsDir = path.join(APP_DIR, '..', '_scan', 'shots');
  fs.mkdirSync(shotsDir, { recursive: true });
  const save = async (win, name) => {
    if (!alive(win)) return;
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(shotsDir, name), img.toPNG());
  };
  await wait(4500);
  await save(panelWin, 'panel_idle.png');
  await save(petWin, 'pet_idle.png');
  if (alive(panelWin)) {
    await panelWin.webContents.executeJavaScript(`window.__test && window.__test.play('Happy')`);
    await wait(650);
    await save(panelWin, 'panel_happy.png');
    await save(petWin, 'pet_happy.png');
    await panelWin.webContents.executeJavaScript(`window.__test && window.__test.setForm('shiny')`);
    await wait(900);
    await save(panelWin, 'panel_shiny.png');
    await panelWin.webContents.executeJavaScript(`window.__test && window.__test.play('Anger')`);
    await wait(700);
    await save(panelWin, 'panel_anger_shiny.png');
  }
  await wait(100);
  app.quit();
}

const gotLock = SHOT || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => { ensurePanel(); });
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.whenReady().then(() => {
    registerProtocol();
    registerIpc();
    createPetWindow();
    createPanelWindow();
    setInterval(triggerTick, 1000);
    if (SHOT) runShot();
  });
  app.on('window-all-closed', () => app.quit());
}
