const { app, BrowserWindow, ipcMain, protocol, Menu, screen, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const APP_DIR = __dirname;
const SHOT = process.argv.includes('--shot');
const ICON_DIR = path.join(APP_DIR, 'assets', 'icons');

const SPECIES_IDS = ['daer', 'maodou', 'xueying', 'bingling'];

function petIcon(species, form) {
  const sp = SPECIES_IDS.includes(species) ? species : 'daer';
  return path.join(ICON_DIR, `${sp}_${form === 'shiny' ? 'shiny' : 'normal'}.ico`);
}

const iconCache = new Map();

function iconImage(species, form) {
  const file = petIcon(species, form);
  let img = iconCache.get(file);
  if (!img) {
    img = nativeImage.createFromPath(file);
    if (img.isEmpty()) img = file;
    else iconCache.set(file, img);
  }
  return img;
}

const PIN_ICON_PS = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$exe = $env:PET_EXE",
  "$icon = $env:PET_ICON + ',0'",
  "$changed = @()",
  "if ($env:PIN_DIR -and (Test-Path -LiteralPath $env:PIN_DIR)) {",
  "  $wsh = New-Object -ComObject WScript.Shell",
  "  Get-ChildItem -LiteralPath $env:PIN_DIR -Filter *.lnk | ForEach-Object {",
  "    $lnk = $wsh.CreateShortcut($_.FullName)",
  "    if ($lnk.TargetPath -and ($lnk.TargetPath -ieq $exe) -and ($lnk.IconLocation -ne $icon)) {",
  "      $lnk.IconLocation = $icon",
  "      $lnk.Save()",
  "      $changed += $_.FullName",
  "    }",
  "  }",
  "}",
  "if ($changed.Count -gt 0) {",
  "  Add-Type -Name PinNotifier -Namespace PetIcon -MemberDefinition @'",
  '[DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern void SHChangeNotify(int change, uint flags, IntPtr item1, IntPtr item2);',
  "'@",
  "  foreach ($lnkPath in $changed) {",
  "    $p = [Runtime.InteropServices.Marshal]::StringToHGlobalUni($lnkPath)",
  "    try {",
  "      [PetIcon.PinNotifier]::SHChangeNotify(1, 0x1005, $p, $p)",
  "      [PetIcon.PinNotifier]::SHChangeNotify(0x2000, 0x1005, $p, [IntPtr]::Zero)",
  "    } finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($p) }",
  "  }",
  "}",
].join('\n');

let pinIconBusy = false;
let pinIconQueued = false;
let pinIconTimer = null;

function schedulePinnedIconSync() {
  clearTimeout(pinIconTimer);
  pinIconTimer = setTimeout(() => {
    pinIconTimer = null;
    syncPinnedIcon();
  }, 120);
}

function syncPinnedIcon() {
  if (process.platform !== 'win32') return;
  if (pinIconBusy) {
    pinIconQueued = true;
    return;
  }
  pinIconBusy = true;
  const icon = petIcon(state.species, state.form);
  const pinnedDir = path.join(app.getPath('appData'), 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(PIN_ICON_PS, 'utf16le').toString('base64');
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    pinIconBusy = false;
    if (pinIconQueued) {
      pinIconQueued = false;
      syncPinnedIcon();
    }
  };
  try {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
      env: { ...process.env, PET_EXE: process.execPath, PET_ICON: icon, PIN_DIR: pinnedDir },
      windowsHide: true,
      stdio: 'ignore',
    });
    child.on('error', done);
    child.on('exit', done);
  } catch {
    done();
  }
}

function refreshIcons() {
  const img = iconImage(state.species, state.form);
  if (alive(panelWin)) panelWin.setIcon(img);
  if (alive(petWin)) {
    petWin.setIcon(img);
    // Windows 任务栏常缓存已有的按钮图标，重建一次任务栏按钮确保未固定时跟随切换
    petWin.setSkipTaskbar(true);
    petWin.setSkipTaskbar(false);
  }
  schedulePinnedIconSync();
}

app.setAppUserModelId('com.maodou.pet');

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

const POKE_MOTIONS = ['Happy', 'Show', 'CallOut', 'Shock', 'Anger', 'Sad', 'Fear', 'Relax', 'Attack1', 'Attack2'];
const STUN_CLICK_COUNT = 3;
const STUN_CLICK_GAP_MS = 1200;
const STUN_HOLD_MS = 3000;

const IDLE_SLEEP_MS = 60000;
const AMBIENT_IDLE_MS = 8000;
const AMBIENT_MIN_MS = 18000;
const AMBIENT_MAX_MS = 40000;
const AMBIENT_MOTIONS = ['Walk', 'Run', 'Show', 'Attack1', 'Attack2', 'Skill1', 'Skill2', 'Skill3'];
// 行走/奔跑播放时让桌宠窗口沿随机方向平滑移动一段距离（屏幕坐标：x 向右，y 向下）
const TRAVEL_MOTIONS = {
  Walk: { speed: 115, rampMs: 400, durationMs: 2500, minRoom: 60 },
  Run: { speed: 480, rampMs: 350, durationMs: 2300, minRoom: 160 },
};
const TRAVEL_DIRS = [
  { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 },
  { x: 1, y: 1 }, { x: 1, y: -1 }, { x: -1, y: 1 }, { x: -1, y: -1 },
];
const RELAX_HOLD_MS = 6400;

let petWin = null;
let panelWin = null;
let dragOrigin = null;
let pendingNext = null;
let returnTimer = null;
let activeDir = null;
let travel = null;
let petSize = null;
let noWander = false;
let lastInteraction = Date.now();
let lastIdleTrigger = Date.now();
let lastAmbient = Date.now();
let ambientGap = randomAmbientGap();
let pokeStreak = 0;
let lastPokeAt = 0;
let firstPokePending = true;
let startupPlayed = false;

const state = {
  species: 'maodou',
  form: 'normal',
  motion: 'Idle',
  faceOverride: null,
  facePinned: false,
  pitch: 0,
  pinned: true,
};

const APPEARANCE_FILE = 'appearance.json';

function loadAppearance() {
  try {
    const file = path.join(app.getPath('userData'), APPEARANCE_FILE);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (SPECIES_IDS.includes(saved.species)) state.species = saved.species;
    if (saved.form === 'normal' || saved.form === 'shiny') state.form = saved.form;
    if (saved.facePinned === true && typeof saved.faceOverride === 'string' && saved.faceOverride) {
      state.facePinned = true;
      state.faceOverride = saved.faceOverride;
    }
  } catch {}
}

function saveAppearance() {
  try {
    const file = path.join(app.getPath('userData'), APPEARANCE_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const data = { species: state.species, form: state.form };
    if (state.facePinned && state.faceOverride) {
      data.facePinned = true;
      data.faceOverride = state.faceOverride;
    }
    fs.writeFileSync(file, JSON.stringify(data));
  } catch {}
}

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

function planTravel(name) {
  const cfg = TRAVEL_MOTIONS[name];
  if (!cfg || !alive(petWin)) return { dir: null, holdMs: cfg ? cfg.durationMs : 0, anim: null };
  if (!petSize) {
    const b0 = petWin.getBounds();
    petSize = { width: b0.width, height: b0.height };
  }
  const b = petWin.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const room = {
    left: Math.max(0, b.x - wa.x),
    right: Math.max(0, wa.x + wa.width - petSize.width - b.x),
    up: Math.max(0, b.y - wa.y),
    down: Math.max(0, wa.y + wa.height - petSize.height - b.y),
  };
  const options = [];
  for (const d of TRAVEL_DIRS) {
    const len = Math.hypot(d.x, d.y);
    const nx = d.x / len;
    const ny = d.y / len;
    let space = Infinity;
    if (nx > 0) space = Math.min(space, room.right / nx);
    else if (nx < 0) space = Math.min(space, room.left / -nx);
    if (ny > 0) space = Math.min(space, room.down / ny);
    else if (ny < 0) space = Math.min(space, room.up / -ny);
    if (space >= cfg.minRoom) options.push({ nx, ny, space });
  }
  if (!options.length) return { dir: null, holdMs: cfg.durationMs, anim: null };
  const pick = options[Math.floor(Math.random() * options.length)];
  const v = cfg.speed;
  const e = cfg.rampMs / 1000;
  const wanted = Math.max(0, (cfg.durationMs / 1000 - e) * v);
  const D = Math.min(wanted, pick.space);
  let e1;
  let T;
  if (D >= v * e) {
    e1 = e;
    T = D / v + e;
  } else {
    // 距离太短时退化为三角形加减速，避免窗口冲过头
    e1 = Math.sqrt((D * e) / v);
    T = 2 * e1;
  }
  return {
    dir: { dx: pick.nx, dy: pick.ny },
    holdMs: Math.round(T * 1000) + 30,
    anim: { x: b.x, y: b.y, nx: pick.nx, ny: pick.ny, D, T, e, e1, v, start: Date.now() },
  };
}

function stopTravel() {
  if (travel) {
    travel = null;
    sendTo(petWin, { type: 'travel-stop' });
  }
}

function startTravel(anim) {
  stopTravel();
  if (!anim || !alive(petWin)) return;
  travel = { width: petSize.width, height: petSize.height };
  sendTo(petWin, { type: 'travel-start', travel: anim });
}

function playMotion(name, senderWin, opts = {}) {
  if (!name) return;
  stopTravel();
  clearTimeout(returnTimer);
  returnTimer = null;
  let dir = null;
  let holdMs = opts.holdMs || 0;
  if (name === 'Relax' && !holdMs) holdMs = RELAX_HOLD_MS;
  let plan = null;
  if (TRAVEL_MOTIONS[name]) {
    if (noWander) {
      holdMs = TRAVEL_MOTIONS[name].durationMs;
    } else {
      plan = planTravel(name);
      dir = plan.dir;
      holdMs = plan.holdMs;
    }
  }
  pendingNext = opts.next || (name === 'Walk' ? 'Show' : null);
  state.motion = name;
  if (!state.facePinned) {
    state.faceOverride = null;
    broadcast({ type: 'face-override', name: null });
  }
  activeDir = dir;
  pushState();
  broadcast({ type: 'play', motion: name, dir });
  sendTo(senderWin, { type: 'voice-motion', motion: name, pitch: state.pitch, species: state.species });
  if (plan) startTravel(plan.anim);
  if (holdMs) {
    returnTimer = setTimeout(() => {
      returnTimer = null;
      if (state.motion !== name) return;
      stopTravel();
      if (pendingNext) {
        const next = pendingNext;
        pendingNext = null;
        playMotion(next, petWin);
        return;
      }
      state.motion = 'Idle';
      activeDir = null;
      pushState();
      broadcast({ type: 'play', motion: 'Idle', dir: null });
    }, holdMs);
  }
}

function onPoke(win) {
  touch();
  const now = Date.now();
  pokeStreak = now - lastPokeAt <= STUN_CLICK_GAP_MS ? pokeStreak + 1 : 1;
  lastPokeAt = now;
  if (state.motion === 'SleepStand') {
    pokeStreak = 0;
    playMotion('Shock', win, { next: 'Anger' });
    return;
  }
  if (pokeStreak >= STUN_CLICK_COUNT) {
    pokeStreak = 0;
    playMotion('Stun', win, { holdMs: STUN_HOLD_MS });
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
    const cfg = TRAVEL_MOTIONS[pick];
    playMotion(pick, petWin, { holdMs: cfg ? cfg.durationMs : 0 });
  }
}

function setForm(form) {
  if (form !== 'normal' && form !== 'shiny') return;
  state.form = form;
  saveAppearance();
  refreshIcons();
  pushState();
}

function setSpecies(species) {
  if (!SPECIES_IDS.includes(species)) return;
  state.species = species;
  saveAppearance();
  refreshIcons();
  pushState();
}

function togglePin() {
  state.pinned = !state.pinned;
  if (alive(petWin)) petWin.setAlwaysOnTop(state.pinned, 'screen-saver');
  pushState();
}

function setNoWander(v) {
  noWander = !!v;
  if (!noWander) return;
  stopTravel();
  if (state.motion === 'Walk' || state.motion === 'Run') {
    clearTimeout(returnTimer);
    returnTimer = null;
    pendingNext = null;
    state.motion = 'Idle';
    activeDir = null;
    pushState();
    broadcast({ type: 'play', motion: 'Idle', dir: null });
  }
}

function popupPetMenu(win) {
  const menu = Menu.buildFromTemplate([
    { label: '详情', click: () => ensurePanel() },
    { label: '随机动作', click: () => { touch(); playMotion(POKE_MOTIONS[Math.floor(Math.random() * POKE_MOTIONS.length)], petWin); } },
    { label: noWander ? '允许乱动' : '不许乱动！', click: () => setNoWander(!noWander) },
    { type: 'separator' },
    { label: '切换形态（普通 / 异色）', click: () => setForm(state.form === 'normal' ? 'shiny' : 'normal') },
    { label: '一键更正视角', click: () => { touch(); broadcast({ type: 'reset-view' }); } },
    { label: state.pinned ? '取消置顶' : '置顶显示', click: () => togglePin() },
    { type: 'separator' },
    { label: '退出桌宠', click: () => app.quit() },
  ]);
  menu.popup({ window: win });
}

function createPetWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const W = 480;
  const H = 512;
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
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    icon: petIcon(state.species, state.form),
    title: '毛豆桌宠',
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
    skipTaskbar: true,
    icon: petIcon(state.species, state.form),
    title: '毛豆桌宠',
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
        sendTo(win, { type: 'face-override', name: state.faceOverride });
        sendTo(win, { type: 'play', motion: state.motion, dir: activeDir });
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
        if (!state.faceOverride) state.facePinned = false;
        saveAppearance();
        pushState();
        broadcast({ type: 'face-override', name: state.faceOverride });
        break;
      }
      case 'set-face-pin': {
        touch();
        if (msg.pinned) {
          const name = msg.name || state.faceOverride;
          if (!name) break;
          state.facePinned = true;
          state.faceOverride = name;
        } else {
          state.facePinned = false;
        }
        saveAppearance();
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
            activeDir = null;
            pushState();
          }
        }
        break;
      case 'set-form':
        touch();
        setForm(msg.form);
        break;
      case 'set-species':
        touch();
        setSpecies(msg.species);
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
        sendTo(win, { type: 'voice-main', pitch: state.pitch, species: state.species });
        break;
      case 'open-panel':
        ensurePanel();
        break;
      case 'resize-panel':
        if (alive(panelWin)) {
          const b = panelWin.getBounds();
          const wa = screen.getDisplayMatching(b).workArea;
          const h = Math.max(480, Math.min(Math.round(Number(msg.height) || b.height), wa.height));
          if (h !== b.height) {
            const y = Math.min(wa.y + wa.height - h, Math.max(wa.y, Math.round(b.y + (b.height - h) / 2)));
            panelWin.setBounds({ x: b.x, y, width: b.width, height: h });
          }
        }
        break;
      case 'close-panel':
        if (alive(panelWin)) panelWin.close();
        break;
      case 'minimize-panel':
        if (alive(panelWin)) panelWin.minimize();
        break;
      case 'travel-move':
        if (travel && alive(petWin)) {
          petWin.setBounds({
            x: Math.round(Number(msg.x) || 0),
            y: Math.round(Number(msg.y) || 0),
            width: travel.width,
            height: travel.height,
          });
        }
        break;
      case 'drag-start':
        stopTravel();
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
      case 'reset-view':
        touch();
        broadcast({ type: 'reset-view' });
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
    loadAppearance();
    createPetWindow();
    createPanelWindow();
    syncPinnedIcon();
    setInterval(triggerTick, 1000);
    if (SHOT) runShot();
  });
  app.on('window-all-closed', () => app.quit());
}
