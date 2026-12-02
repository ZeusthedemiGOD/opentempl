// OpenTempl desktop. Serves the built editor from a private tavla:// origin so
// designs saved in IndexedDB stay put between launches, and opens .tavla files.
const { app, BrowserWindow, protocol, net, shell, Menu, session } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const os = require('node:os');

const NVIDIA_CHAT = 'https://integrate.api.nvidia.com/v1/chat/completions';
const NVIDIA_MODELS = 'https://integrate.api.nvidia.com/v1/models';
const KEY_FILE = path.join(os.homedir(), '.config', 'opentempl', 'nvidia.key');

function envValue(file, name) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!match || match[1] !== name) continue;
      let value = match[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      return value;
    }
  } catch {
    /* no env file */
  }
  return '';
}

function nvidiaKey() {
  if (process.env.NVIDIA_API_KEY) return process.env.NVIDIA_API_KEY;
  const files = [path.join(__dirname, '..', '..', '.env'), path.join(__dirname, '..', '..', '..', '.env')];
  for (const file of files) {
    const value = envValue(file, 'NVIDIA_API_KEY');
    if (value) return value;
  }
  try {
    return fs.readFileSync(KEY_FILE, 'utf8').trim() || '';
  } catch {
    return '';
  }
}

function dataDir() {
  return process.env.OPENTEMPL_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'opentempl');
}

function chatFile(designId) {
  const id = String(designId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  if (!id) return '';
  return path.join(dataDir(), 'chats', `${id}.jsonl`);
}

function archiveTurn(designId, turn) {
  const file = chatFile(designId);
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(turn)}\n`);
  } catch {
    /* the archive is a best effort copy */
  }
}

function readChat(designId) {
  const file = chatFile(designId);
  if (!file) return [];
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function archiveExchange(designId, model, messages, body) {
  if (!designId) return;
  const list = Array.isArray(messages) ? messages : [];
  const lastUser = [...list].reverse().find((item) => item && item.role === 'user');
  const content = lastUser && typeof lastUser.content === 'string' ? lastUser.content : '';
  if (content) archiveTurn(designId, { at: Date.now(), role: 'user', text: content, model });
  const reply = body && body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content;
  if (typeof reply === 'string' && reply.trim()) archiveTurn(designId, { at: Date.now(), role: 'assistant', text: reply, model });
}

protocol.registerSchemesAsPrivileged([
  // The scheme keeps its old name on purpose: IndexedDB is keyed by origin, and a new one would hide saved designs.
  { scheme: 'tavla', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const APP_DIR = path.join(__dirname, 'app');
let win = null;
let pendingFile = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#EDEDF0',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 17 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.loadURL('tavla://app/index.html');
  // Links leave the app for the real browser, and only web and mail links: a design
  // could otherwise point the system at a file or a custom scheme.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (external(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('tavla://app/')) return;
    e.preventDefault();
    if (external(url)) shell.openExternal(url);
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.webContents.on('did-finish-load', () => {
    if (pendingFile) openFile(pendingFile);
  });
}

function external(url) {
  try {
    return ['https:', 'http:', 'mailto:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function openFile(file) {
  if (!win) {
    pendingFile = file;
    return;
  }
  const bytes = fs.readFileSync(file);
  win.webContents.send('tavla:open-file', { name: path.basename(file), bytes });
  pendingFile = null;
}

app.on('open-file', (e, file) => {
  e.preventDefault();
  openFile(file);
});

app.whenReady().then(() => {
  // The editor needs the clipboard for copy and paste and fullscreen for presenting; nothing else.
  const allowed = new Set(['clipboard-sanitized-write', 'clipboard-read', 'fullscreen']);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(allowed.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  protocol.handle('tavla', async (req) => {
    const { pathname } = new URL(req.url);
    const upstream = async (url, init) => {
      let lastError;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          return await net.fetch(url, init);
        } catch (cause) {
          lastError = cause;
          if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        }
      }
      throw lastError;
    };
    if (pathname === '/api/nvidia/status') {
      const out = { configured: !!nvidiaKey() || !!req.headers.get('authorization'), server: !!nvidiaKey(), defaultModel: process.env.NVIDIA_DEFAULT_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b' };
      return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (pathname === '/api/nvidia') {
      if (req.method !== 'POST') return new Response('Use POST', { status: 405 });
      const key = nvidiaKey();
      if (!key) return new Response(JSON.stringify({ error: { message: 'NVIDIA is not configured. Set NVIDIA_API_KEY.' } }), { status: 401, headers: { 'content-type': 'application/json' } });
      const raw = await req.text();
      let payload = {};
      try {
        payload = JSON.parse(raw);
      } catch {
        return new Response(JSON.stringify({ error: { message: 'The design request is not valid.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      const response = await upstream(NVIDIA_CHAT, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${key}`,
        },
        body: raw,
      });
      const text = await response.text();
      if (response.ok) {
        try {
          archiveExchange(payload.designId, payload.model, payload.messages, JSON.parse(text));
        } catch {
          /* the archive is a best effort copy */
        }
      }
      return new Response(text, { status: response.status, headers: { 'content-type': 'application/json' } });
    }
    if (pathname === '/api/nvidia/models') {
      if (req.method !== 'GET') return new Response('Use GET', { status: 405 });
      const key = nvidiaKey();
      const response = await upstream(NVIDIA_MODELS, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
      });
      return new Response(response.body, { status: response.status, headers: { 'content-type': 'application/json' } });
    }
    const cloudOrigin = (process.env.OPENTEMPL_CLOUD_ORIGIN || '').replace(/\/+$/, '');
    if (cloudOrigin && (pathname.startsWith('/api/session') || pathname.startsWith('/api/auth') || pathname.startsWith('/api/cloud'))) {
      const search = new URL(req.url).search;
      const headers = { accept: 'application/json' };
      const cookie = req.headers.get('cookie');
      if (cookie) headers.cookie = cookie;
      const contentType = req.headers.get('content-type');
      if (contentType) headers['content-type'] = contentType;
      let body;
      if (req.method === 'POST' || req.method === 'PUT') body = await req.text();
      const response = await upstream(`${cloudOrigin}${pathname}${search}`, { method: req.method, headers, body });
      const outHeaders = { 'content-type': response.headers.get('content-type') || 'application/json' };
      const setCookie = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
      if (setCookie.length) outHeaders['set-cookie'] = setCookie.map((value) => value.replace(/;\s*Secure/gi, ''));
      return new Response(response.body, { status: response.status, headers: outHeaders });
    }
    if (pathname.startsWith('/api/chats/')) {
      if (req.method !== 'GET') return new Response('Use GET', { status: 405 });
      const designId = decodeURIComponent(pathname.slice('/api/chats/'.length));
      return new Response(JSON.stringify({ designId, turns: readChat(designId) }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const target = path.normalize(path.join(APP_DIR, decodeURIComponent(pathname)));
    if (!target.startsWith(APP_DIR + path.sep)) return new Response('Not found', { status: 404 });
    const file = fs.existsSync(target) && fs.statSync(target).isFile() ? target : path.join(APP_DIR, 'index.html');
    return net.fetch(pathToFileURL(file).toString());
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
      { role: 'windowMenu' },
    ]),
  );
  createWindow();
  const arg = process.argv.find((a) => /\.(opentempl|tavla|pptx|pdf)$/i.test(a));
  if (arg) openFile(arg);
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
