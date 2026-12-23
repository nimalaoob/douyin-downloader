/* Douzy Personal — Electron main process.
 *
 * Responsibilities:
 *  - single-instance lock, per-user data dir (<userData>/config.yml, .cookies.json, douzy.db)
 *  - spawn the Python sidecar (desktop/server/app.py) on a free loopback port with
 *    a per-launch bearer token, wait for its {"event":"listening"} line
 *  - create the app window (renderer = built React UI)
 *  - QR login window on partition "persist:douyin-login": captures the cookie jar
 *    once a *fresh* login is detected and POSTs it to the sidecar
 *  - IPC surface for native dialogs, opening folders/files, window chrome
 */
'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu, protocol } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DOUYIN_URL = 'https://www.douyin.com/';
const LOGIN_PARTITION = 'persist:douyin-login';
const REQUIRED_COOKIES = ['sessionid_ss', 'ttwid', 'passport_csrf_token'];
const FRESH_LOGIN_COOKIES = ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'];
const CAPTURE_SETTLE_MS = 400;

// Custom "app://" scheme so the renderer is served with a real origin (file://
// blocks ES module scripts and stylesheets under CORS rules).
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

app.setName('Douzy Personal');
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

const isDev = !app.isPackaged;
let mainWindow = null;
let loginWindow = null;
let sidecar = null;
let sidecarInfo = null; // { port, token }
let sidecarReady = null; // Promise<{port, token}>
let sidecarLog = null;

function userDataDir() {
  return app.getPath('userData');
}

function ensureDataDir() {
  const dir = userDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const logs = path.join(dir, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  return dir;
}

function logMain(message) {
  try {
    const dir = ensureDataDir();
    const line = `[${new Date().toISOString()}] ${message}\n`;
    fs.appendFileSync(path.join(dir, 'logs', 'main.log'), line, 'utf8');
  } catch (_) { /* ignore */ }
}

// ------------------------------------------------------------------ sidecar
function sidecarCommand() {
  const dir = ensureDataDir();
  const configPath = path.join(dir, 'config.yml');
  if (app.isPackaged) {
    const exe = path.join(process.resourcesPath, 'sidecar', 'douzy-sidecar.exe');
    return { cmd: exe, args: ['--serve', '--serve-host', '127.0.0.1', '--serve-port', '0', '--config', configPath], cwd: path.dirname(exe) };
  }
  // Development: use the repo's venv python, run the module from the repo root.
  const repoRoot = path.resolve(__dirname, '..', '..');
  const venvPython = process.platform === 'win32'
    ? path.join(repoRoot, '.venv', 'Scripts', 'python.exe')
    : path.join(repoRoot, '.venv', 'bin', 'python');
  const python = fs.existsSync(venvPython) ? venvPython : (process.platform === 'win32' ? 'python' : 'python3');
  return { cmd: python, args: ['-u', '-m', 'desktop.server.app', '--serve', '--serve-host', '127.0.0.1', '--serve-port', '0', '--config', configPath], cwd: repoRoot };
}

function startSidecar() {
  if (sidecarReady) return sidecarReady;
  const dir = ensureDataDir();
  const token = crypto.randomBytes(24).toString('hex');
  const { cmd, args, cwd } = sidecarCommand();
  sidecarLog = fs.createWriteStream(path.join(dir, 'logs', 'sidecar.log'), { flags: 'a' });
  logMain(`spawn sidecar: ${cmd} ${args.join(' ')} (cwd=${cwd})`);
  const env = { ...process.env, DOUYIN_SIDECAR_TOKEN: token, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' };
  try {
    sidecar = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    logMain(`spawn sidecar failed: ${err}`);
    return Promise.reject(err);
  }
  sidecarReady = new Promise((resolve, reject) => {
    let buffer = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('sidecar startup timeout'));
    }, 180000);
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      sidecarLog.write(text);
      if (settled) return;
      buffer += text;
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg && msg.event === 'listening' && msg.port) {
            settled = true;
            clearTimeout(timer);
            sidecarInfo = { port: msg.port, token };
            resolve(sidecarInfo);
            return;
          }
        } catch (_) { /* not a protocol line */ }
      }
    };
    sidecar.stdout.on('data', onData);
    sidecar.stderr.on('data', (chunk) => { sidecarLog.write(chunk.toString('utf8')); });
    sidecar.on('exit', (code, signal) => {
      logMain(`sidecar exited code=${code} signal=${signal}`);
      sidecar = null;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`sidecar exited early (code=${code})`));
      }
    });
    sidecar.on('error', (err) => {
      logMain(`sidecar error: ${err}`);
      if (!settled) { settled = true; clearTimeout(timer); reject(err); }
    });
  });
  sidecarReady.catch((err) => {
    logMain(`sidecar startup failed: ${err && err.message}`);
  });
  return sidecarReady;
}

function stopSidecar() {
  if (!sidecar) return;
  try { sidecar.kill(); } catch (_) { /* ignore */ }
  sidecar = null;
}

// ------------------------------------------------------------------- window
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#F9F7F2',
    title: 'Douzy Personal',
    autoHideMenuBar: true,
    frame: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  // Diagnostics for the packaged build: surface renderer load failures, console
  // errors and a one-line probe proving React actually mounted into #root.
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => logMain(`renderer fail-load code=${code} desc=${desc} url=${url}`));
  mainWindow.webContents.on('console-message', (...args) => {
    const first = args[0];
    const evt = first && typeof first === 'object' && 'level' in first
      ? first
      : { level: args[1], message: args[2], line: args[3], sourceId: args[4] };
    const lvl = String(evt.level);
    if (lvl === 'error' || lvl === '3') {
      logMain(`renderer console error: ${String(evt.message || '').slice(0, 500)} (${evt.sourceId || ''}:${evt.line || 0})`);
    }
  });
  mainWindow.webContents.on('did-finish-load', async () => {
    try {
      const probe = await mainWindow.webContents.executeJavaScript(
        "(() => { const r = document.getElementById('root'); return { href: location.href, title: document.title, rootChildren: r ? r.children.length : -1, textLength: r ? (r.innerText || '').length : 0 }; })()"
      );
      logMain(`renderer loaded: ${JSON.stringify(probe)}`);
    } catch (err) {
      logMain(`renderer probe error: ${err && err.message}`);
    }
  });
  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadURL('app://bundle/index.html');
  }
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ------------------------------------------------------------- login window
function chromeUserAgent() {
  const platformToken = process.platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36`;
}

function mergeCookieArrays(...arrs) {
  const best = new Map();
  for (const arr of arrs) {
    for (const c of arr) {
      const prev = best.get(c.name);
      if (!prev || (c.expirationDate ?? 0) >= (prev.expirationDate ?? 0)) best.set(c.name, c);
    }
  }
  const out = {};
  for (const [k, v] of best) out[k] = v.value;
  return out;
}

function ensureLoginSession() {
  const sess = session.fromPartition(LOGIN_PARTITION);
  sess.setUserAgent(chromeUserAgent());
  sess.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'openExternal') return callback(false);
    callback(true);
  });
  return sess;
}

async function collectCookies(sess) {
  const [a, b, c] = await Promise.all([
    sess.cookies.get({ domain: '.douyin.com' }),
    sess.cookies.get({ domain: '.iesdouyin.com' }),
    sess.cookies.get({ domain: 'www.douyin.com' }),
  ]);
  return mergeCookieArrays(a, b, c);
}

function hasRequired(cookies) {
  return REQUIRED_COOKIES.every((k) => !!cookies[k]);
}

function hasFresh(cookies, snapshot) {
  return FRESH_LOGIN_COOKIES.some((name) => !!cookies[name] && cookies[name] !== (snapshot[name] ?? ''));
}

async function postCookiesToSidecar(cookies) {
  const info = sidecarInfo || await sidecarReady;
  const r = await fetch(`http://127.0.0.1:${info.port}/api/v1/cookies`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${info.token}` },
    body: JSON.stringify({ cookies }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`POST /cookies failed: ${r.status}`);
}

async function openLoginWindow() {
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.focus();
    return { completed: false, alreadyOpen: true };
  }
  const sess = ensureLoginSession();
  const ua = chromeUserAgent();
  const initialSnapshot = collectCookies(sess)
    .then((c) => { const o = {}; for (const n of FRESH_LOGIN_COOKIES) o[n] = c[n] ?? ''; return o; })
    .catch(() => null);

  const win = new BrowserWindow({
    width: 560,
    height: 800,
    parent: mainWindow || undefined,
    modal: false,
    title: '登录抖音',
    autoHideMenuBar: true,
    webPreferences: { partition: LOGIN_PARTITION, nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  loginWindow = win;
  win.webContents.setUserAgent(ua);

  let captured = false;
  let settled = false;
  let settleTimer = null;
  let inFlight = null;

  const cleanup = () => {
    if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
    try { sess.cookies.off('changed', listener); } catch (_) { /* ignore */ }
  };
  const finish = (result) => {
    if (settled) return;
    settled = true;
    cleanup();
    if (!win.isDestroyed()) win.close();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('login:result', result);
  };

  const doCapture = async (requireFresh) => {
    const cookies = await collectCookies(sess);
    if (captured || settled || !hasRequired(cookies)) return;
    if (requireFresh) {
      const snapshot = await initialSnapshot;
      if (!snapshot || !hasFresh(cookies, snapshot)) return;
    }
    captured = true;
    try {
      await postCookiesToSidecar(cookies);
    } catch (err) {
      captured = false;
      logMain(`login: cookie post failed ${err}`);
      return;
    }
    logMain(`login: session captured cookies=${Object.keys(cookies).length} path=${requireFresh ? 'fresh' : 'close'}`);
    finish({ completed: true });
  };
  const captureNow = (requireFresh) => {
    if (settled) return Promise.resolve();
    if (!inFlight) {
      inFlight = doCapture(requireFresh).catch((e) => logMain(`login: capture error ${e}`)).finally(() => { if (!captured) inFlight = null; });
    }
    return inFlight;
  };

  const listener = () => {
    if (captured || settled) return;
    void (async () => {
      const cookies = await collectCookies(sess);
      if (captured || settled || !hasRequired(cookies)) return;
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => { settleTimer = null; void captureNow(true); }, CAPTURE_SETTLE_MS);
    })();
  };
  sess.cookies.on('changed', listener);

  let closeFallback = false;
  win.on('closed', () => {
    loginWindow = null;
    cleanup();
    if (settled || closeFallback) return;
    closeFallback = true;
    void (async () => {
      await captureNow(false);
      if (!captured) await captureNow(false);
      if (!settled) { settled = true; if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('login:result', { completed: captured }); }
    })();
  });
  win.loadURL(DOUYIN_URL, { userAgent: ua }).catch((err) => {
    if (settled) return;
    logMain(`login: load failed ${err}`);
    settled = true; cleanup();
    if (!win.isDestroyed()) win.destroy();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('login:result', { completed: false, error: String(err) });
  });
  return { completed: false, opened: true };
}

async function logoutDouyin() {
  const sess = session.fromPartition(LOGIN_PARTITION);
  try { await sess.clearStorageData(); await sess.clearCache(); } catch (_) { /* ignore */ }
  try {
    const info = sidecarInfo || await sidecarReady;
    await fetch(`http://127.0.0.1:${info.port}/api/v1/cookies`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${info.token}` }, signal: AbortSignal.timeout(5000),
    });
  } catch (_) { /* ignore */ }
  return { ok: true };
}

// ----------------------------------------------------------- path helpers
// History rows and task records store the download root the engine used.
// Older rows may hold a relative path (or a relative download root); anchor
// those to the sidecar's current `path` setting so Explorer can open them.
async function sidecarDownloadRoot() {
  try {
    const info = sidecarInfo || await sidecarReady;
    const r = await fetch(`http://127.0.0.1:${info.port}/api/v1/settings`, {
      headers: { Authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return '';
    const body = await r.json();
    const raw = body && body.settings && typeof body.settings.path === 'string' ? body.settings.path.trim() : '';
    return raw;
  } catch (_) {
    return '';
  }
}

async function resolveUserPath(p) {
  let raw = typeof p === 'string' ? p.trim() : '';
  if (!raw || raw.includes('\0')) return '';
  raw = raw.replace(/^"(.*)"$/, '$1');
  let target;
  if (path.isAbsolute(raw)) {
    target = path.normalize(raw);
  } else {
    let root = await sidecarDownloadRoot();
    if (!root) root = path.join(userDataDir(), 'Downloaded');
    if (!path.isAbsolute(root)) root = path.resolve(userDataDir(), root);
    target = path.resolve(root, raw);
  }
  if (fs.existsSync(target)) return target;
  // Older rows can hold a relative path (0.1.0 stored `str(save_dir)` for a
  // relative `path: ./Downloaded/`). Try the directories that relative path
  // may have been resolved against back then before reporting it missing.
  const candidates = [target];
  const rawAbs = path.isAbsolute(raw) ? target : null;
  const bases = [];
  try { bases.push(path.join(process.resourcesPath, 'sidecar')); } catch (_) { /* ignore */ }
  try { bases.push(path.dirname(process.execPath)); } catch (_) { /* ignore */ }
  try { bases.push(userDataDir()); } catch (_) { /* ignore */ }
  try { bases.push(process.cwd()); } catch (_) { /* ignore */ }
  for (const base of bases) {
    if (!base) continue;
    const candidate = rawAbs || path.resolve(base, raw);
    if (candidate && !candidates.includes(candidate)) {
      candidates.push(candidate);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return target;
}

const MEDIA_EXTS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.flv', '.ts', '.mp3', '.m4a', '.aac', '.wav', '.flac', '.jpg', '.jpeg', '.png', '.webp', '.gif']);

function pickMediaInDir(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return null; }
  const files = [];
  for (const ent of entries) {
    if (ent.isFile()) {
      const ext = path.extname(ent.name).toLowerCase();
      if (MEDIA_EXTS.has(ext)) {
        const full = path.join(dir, ent.name);
        let mtime = 0;
        try { mtime = fs.statSync(full).mtimeMs; } catch (_) { /* ignore */ }
        files.push({ full, ext, mtime });
      }
    }
  }
  if (!files.length) return null;
  // prefer the video file (newest) over sidecar assets such as covers/audio
  const videos = files.filter((f) => f.ext !== '.jpg' && f.ext !== '.jpeg' && f.ext !== '.png' && f.ext !== '.webp' && f.ext !== '.gif' && f.ext !== '.mp3' && f.ext !== '.m4a' && f.ext !== '.aac' && f.ext !== '.wav' && f.ext !== '.flac');
  const pool = videos.length ? videos : files;
  pool.sort((a, b) => b.mtime - a.mtime);
  return pool[0].full;
}

async function openTarget(p) {
  if (!p || !String(p).trim()) return { ok: false, error: '路径为空：该记录没有保存路径' };
  let target;
  try { target = await resolveUserPath(p); } catch (_) { target = ''; }
  if (!target) return { ok: false, error: '路径无效' };
  let stat = null;
  try { stat = fs.statSync(target); } catch (_) { stat = null; }
  if (!stat) return { ok: false, error: `路径不存在：${target}`, path: target };
  try {
    const err = await shell.openPath(target);
    if (err) return { ok: false, error: `打开失败：${err}`, path: target };
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, error: `打开失败：${String((err && err.message) || err)}`, path: target };
  }
}

async function revealTarget(p) {
  if (!p || !String(p).trim()) return { ok: false, error: '路径为空：该记录没有保存路径' };
  let target;
  try { target = await resolveUserPath(p); } catch (_) { target = ''; }
  if (!target) return { ok: false, error: '路径无效' };
  let stat = null;
  try { stat = fs.statSync(target); } catch (_) { stat = null; }
  if (!stat) return { ok: false, error: `路径不存在：${target}`, path: target };
  try {
    if (stat.isDirectory()) {
      // select the folder itself inside its parent; fall back to opening it
      shell.showItemInFolder(target);
      const parent = path.dirname(target);
      if (!fs.existsSync(parent)) {
        const err = await shell.openPath(target);
        if (err) return { ok: false, error: `无法在文件夹中显示：${err}`, path: target };
      }
    } else {
      shell.showItemInFolder(target);
    }
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, error: `无法在文件夹中显示：${String((err && err.message) || err)}`, path: target };
  }
}

async function openMediaTarget(p) {
  if (!p || !String(p).trim()) return { ok: false, error: '路径为空：该记录没有保存路径' };
  let target;
  try { target = await resolveUserPath(p); } catch (_) { target = ''; }
  if (!target) return { ok: false, error: '路径无效' };
  let stat = null;
  try { stat = fs.statSync(target); } catch (_) { stat = null; }
  if (!stat) return { ok: false, error: `文件不存在：${target}`, path: target };
  let file = target;
  if (stat.isDirectory()) {
    const picked = pickMediaInDir(target);
    if (!picked) return { ok: false, error: '该文件夹里没有可播放的视频文件', path: target };
    file = picked;
  }
  try {
    const err = await shell.openPath(file);
    if (err) return { ok: false, error: `调用默认播放器失败：${err}`, path: file };
    return { ok: true, path: file };
  } catch (err) {
    return { ok: false, error: `调用默认播放器失败：${String((err && err.message) || err)}`, path: file };
  }
}

// ---------------------------------------------------------------------- IPC
function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    dataDir: userDataDir(),
    packaged: app.isPackaged,
  }));

  ipcMain.handle('sidecar:info', async () => {
    const info = await sidecarReady;
    return { port: info.port, token: info.token, baseUrl: `http://127.0.0.1:${info.port}` };
  });

  ipcMain.handle('dialog:chooseFolder', async (_evt, defaultPath) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: defaultPath || app.getPath('downloads'),
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('shell:openPath', async (_evt, p) => {
    return openTarget(p);
  });
  ipcMain.handle('shell:showItemInFolder', async (_evt, p) => {
    return revealTarget(p);
  });
  ipcMain.handle('shell:openMedia', async (_evt, p) => {
    return openMediaTarget(p);
  });
  ipcMain.handle('shell:openExternal', (_evt, url) => {
    if (/^https?:\/\//i.test(String(url || ''))) shell.openExternal(url);
    return true;
  });

  ipcMain.handle('login:open', () => openLoginWindow());
  ipcMain.handle('login:logout', () => logoutDouyin());

  ipcMain.handle('window:minimize', () => { if (mainWindow) mainWindow.minimize(); });
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', () => { if (mainWindow) mainWindow.close(); });
  ipcMain.handle('window:isMaximized', () => (mainWindow ? mainWindow.isMaximized() : false));
}

// --------------------------------------------------------------------- boot
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function registerAppProtocol() {
  // Serve the built renderer from ui/dist (inside app.asar when packaged).
  // Reading with fs keeps asar support; net.fetch(file://) does not read asar.
  const distDir = path.join(__dirname, '..', 'ui', 'dist');
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.map': 'application/json; charset=utf-8',
  };
  protocol.handle('app', (request) => {
    try {
      const url = new URL(request.url);
      let rel = decodeURIComponent(url.pathname);
      if (!rel || rel === '/') rel = '/index.html';
      const target = path.normalize(path.join(distDir, rel));
      if (target !== distDir && !target.startsWith(distDir + path.sep)) {
        return new Response('forbidden', { status: 403 });
      }
      let body;
      try {
        body = fs.readFileSync(target);
      } catch (err) {
        logMain(`app:// 404 ${rel}`);
        return new Response('not found', { status: 404 });
      }
      const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
      return new Response(body, { status: 200, headers: { 'Content-Type': type, 'Cache-Control': 'no-cache' } });
    } catch (err) {
      logMain(`app:// error ${err && err.message}`);
      return new Response(String(err), { status: 500 });
    }
  });
}

app.whenReady().then(async () => {
  ensureDataDir();
  Menu.setApplicationMenu(null);
  registerAppProtocol();
  registerIpc();
  createMainWindow();
  try {
    await startSidecar();
  } catch (err) {
    logMain(`boot: sidecar not ready: ${err && err.message}`);
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  stopSidecar();
});
