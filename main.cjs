const {
  app, BrowserWindow, Menu, Tray, globalShortcut, screen, ipcMain,
  clipboard, shell, dialog, safeStorage, nativeImage, powerMonitor
} = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { TelegramDock, userError } = require('./telegram.cjs');

const { Preferences, defaultShortcut } = require('./preferences.cjs');
const { readAppIdentity } = require('./app-identity.cjs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
let prefs;
let pin;
const preview = process.argv.includes('--preview');
const assets = path.join(__dirname, 'assets');
const index = path.join(__dirname, 'index.html');
const pageURL = pathToFileURL(index).href;
const iconPath = path.join(assets, 'sidecar.png');
const trayIcon = path.join(assets, 'tray.png');
const portal = 'https://my.telegram.org/apps';

let dock;
let tray;
let telegram;
let configPath;
let appIdentity;
let telegramConfig;
let quitting = false;
let manuallyHidden = false;
let settingUp = false;
let activeShortcut = '';
const dragFiles = new Map();

const demoDate = Math.floor(Date.now() / 1000);
const demoItems = [
  { id: 4, date: demoDate, kind: 'Photo', text: '', attachment: { name: 'Pairing sketch.png', source: path.join(assets,'pairing.png') } },
  { id: 3, date: demoDate - 90, kind: 'Link', text: 'https://telegram.org/blog/saved-messages-2-0' },
  { id: 2, date: demoDate - 420, kind: 'Text', text: 'Pick up the contact sheets on Friday. Ask for the matte finish.' },
  { id: 1, date: demoDate - 1320, kind: 'File', text: '', attachment: { name: 'sidecar-notes.txt', bytes: 95 } }
];
const demoNote = 'Sidecar preview attachment.\nShare to Telegram Saved Messages to add your own notes to the dock.\n';
let demoId = 4;

function state() {
  const shortcutEnabled = Boolean(activeShortcut);
  const base = preview
    ? { phase: 'ready', connection: 'online', account: '', error: '', items: demoItems, hasMore: false, preview, shortcutEnabled }
    : { ...telegram.state, preview, shortcutEnabled };
  const account = preview ? 'preview' : telegram.chatId;
  const items = base.items.filter(item => !prefs.hidden(account,item));
  const earliest = base.items.at(-1);
  const pastHistory = earliest && (prefs.history[account] || []).some(r => r.from === 0 && r.to > earliest.date);
  return { ...base, items, hasMore: base.hasMore && !pastHistory, activeShortcut, qrFirst: Boolean(appIdentity), prefs: prefs.summary(), notes: prefs.values.notes ? prefs.notes : [] };
}

function pushState() {
  if (dock && !dock.isDestroyed()) dock.webContents.send('dock:state', state());
}

function placeDock() {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const gap = 16;
  const width = Math.min(prefs.values.width, workArea.width - gap * 2);
  const height = Math.min(prefs.values.height, workArea.height - gap * 2);
  dock.setBounds({
    width, height, x: workArea.x + workArea.width - width - gap,
    y: workArea.y + workArea.height - height - gap
  });
}

function showDock() {
  manuallyHidden = false;
  placeDock();
  dock.showInactive();
}

function hideDock() {
  manuallyHidden = true;
  dock.hide();
}

function toggleDock() {
  if (!manuallyHidden) hideDock();
  else showDock();
}

function normalizeShortcut(input) {
  const parts = typeof input === 'string' ? input.toLowerCase().split('+').map(s => s.trim()) : [];
  const key = parts.pop() || '';
  const modifiers = ['Ctrl','Alt','Shift','Win'].filter(m => parts.includes(m.toLowerCase()));
  if (!modifiers.length || modifiers.length !== parts.length || !/^(?:[a-z0-9]|f(?:[1-9]|1[0-9]|2[0-4])|space)$/.test(key)) {
    throw Error('Use Ctrl, Alt, Shift or Win with a letter, number, function key or Space.');
  }
  return [...modifiers, key === 'space' ? 'Space' : key.toUpperCase()].join('+');
}

function accelerator(shortcut) {
  return shortcut.replace(/\bWin\b/, 'Super');
}

function changeShortcut(input) {
  const next = normalizeShortcut(input);
  const previous = prefs.values.shortcut;
  const needsRegistration = !preview && next !== activeShortcut;
  if (needsRegistration && !globalShortcut.register(accelerator(next), toggleDock)) {
    throw Error('Windows could not assign that shortcut. Try another combination.');
  }
  try {
    prefs.values.shortcut = next;
    prefs.persist();
  } catch (error) {
    prefs.values.shortcut = previous;
    if (needsRegistration) globalShortcut.unregister(accelerator(next));
    throw error;
  }
  if (needsRegistration) {
    if (activeShortcut) globalShortcut.unregister(accelerator(activeShortcut));
    activeShortcut = next;
  }
  return next;
}

function register(name, handler) {
  ipcMain.handle(`dock:${name}`, async (event, ...args) => {
    try {
      assertDock(event);
      return { ok: true, value: await handler(...args) };
    } catch (error) {
      return { ok: false, error: userError(error) };
    }
  });
}

function assertDock(event) {
  if (event.sender !== dock.webContents || event.senderFrame?.url !== pageURL) throw new Error('Invalid request.');
}

function addDemo(item) {
  demoItems.unshift({ id: ++demoId, date: Math.floor(Date.now() / 1000), ...item });
  pushState();
}

async function readConfig() {
  try {
    const encrypted = await fs.readFile(configPath);
    return JSON.parse(safeStorage.decryptString(encrypted));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw Error('Windows could not read your saved Telegram settings.');
  }
}

async function saveConfig(config) {
  if (!safeStorage.isEncryptionAvailable()) throw Error('Windows credential encryption is unavailable.');
  const temporary = configPath + '.new';
  await fs.writeFile(temporary, safeStorage.encryptString(JSON.stringify(config)));
  await fs.rename(temporary, configPath);
  telegramConfig = config;
  return config;
}

async function connectTelegram() {
  if (preview || settingUp || telegram.client) return;
  settingUp = true;
  try {
    telegramConfig ??= await readConfig();
    // Keep the app identity and database key for any existing local session.
    if (!telegramConfig && appIdentity) {
      await saveConfig({ ...appIdentity, key: randomBytes(32).toString('base64') });
    }
    if (telegramConfig) await telegram.start(telegramConfig);
  } catch (error) {
    telegram.publish({ phase: 'setup', qr: '', error: userError(error) });
  } finally {
    settingUp = false;
  }
}

async function configure(id, hash) {
  if (preview || appIdentity || settingUp || telegram.client) return;
  const apiId = Number(id);
  const apiHash = typeof hash === 'string' ? hash.trim() : '';
  if (!/^\d+$/.test(id) || !Number.isInteger(apiId) || apiId < 1 || apiId > 2147483647 || !/^[a-f\d]{32}$/i.test(apiHash)) {
    throw new Error('Enter the numeric API ID and 32-character API hash from Telegram.');
  }
  settingUp = true;
  try {
    const old = await readConfig().catch(() => null);
    const config = await saveConfig({ apiId, apiHash, key: old?.key || randomBytes(32).toString('base64') });
    await telegram.start(config);
  } catch (error) {
    telegram.publish({ phase: 'setup' });
    throw error;
  } finally {
    settingUp = false;
  }
}

function safeName(name) {
  const clean = path.win32.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  return !clean || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean) ? 'Telegram-' + (clean || 'attachment') : clean;
}

function fileFor(id) {
  if (!Number.isSafeInteger(id)) throw new Error('Invalid attachment.');
  if (!preview) return telegram.attachment(id);
  const attachment = demoItems.find(item => item.id === id)?.attachment;
  if (!attachment) throw new Error('That preview attachment is unavailable.');
  return attachment;
}

async function demoSource(id, destination) {
  const attachment = fileFor(id);
  if (attachment.source) await fs.copyFile(attachment.source, destination);
  else await fs.writeFile(destination, demoNote, 'utf8');
}

async function uploadFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > 20 || !files.every(file => typeof file === 'string' && path.isAbsolute(file))) {
    throw new Error('Choose up to 20 files at a time.');
  }
  const errors = [];
  for (const file of files) {
    try {
      if (!preview) await telegram.sendFile(file);
      else {
        const info = await fs.stat(file);
        if (!info.isFile()) throw new Error('Choose a file instead of a folder.');
        addDemo({ kind: 'File', text: '', attachment: { name: path.basename(file), bytes: info.size, source: file } });
      }
    } catch (error) {
      errors.push(`${path.basename(file)}: ${userError(error)}`);
    }
  }
  return { count: files.length - errors.length, errors };
}

function installHandlers() {
  register('get-state', state);
  register('setting', (key,value) => {
    if (key === 'shortcut') changeShortcut(value);
    else prefs.set(key,value);
    if (key === 'width' || key === 'height') placeDock();
    pushState();
  });
  register('clear-history', (range,feed,notes) => {
    prefs.clearHistory(preview ? 'preview' : telegram.chatId, preview ? demoItems : telegram.state.items,range,feed,notes);
    pushState();
  });
  register('thumbnail', async id => {
    const attachment = fileFor(id);
    let image;
    if (preview && attachment.source === path.join(assets,'pairing.png')) {
      image = nativeImage.createFromBuffer(await fs.readFile(attachment.source));
    } else {
      const source = preview ? attachment.source : await telegram.download(id,true);
      if (!source) throw Error('No photo preview available.');
      image = await nativeImage.createThumbnailFromPath(source,{width:640,height:480});
    }
    if (image.isEmpty()) throw Error('Unable to preview this photo.');
    return image.toDataURL();
  });
  register('note', text => { prefs.addNote(text); pushState(); });
  register('delete-note', id => { prefs.notes = prefs.notes.filter(note => note.id !== id); prefs.persist(); pushState(); });
  register('photo-folder', async () => {
    const picked = await dialog.showOpenDialog(dock, { title: 'Choose a folder of photos', properties: ['openDirectory'] });
    if (picked.canceled) return;
    await prefs.loadFolder(picked.filePaths[0]);
    prefs.persist(); pushState();
  });
  register('slide', index => prefs.slide(index));
  register('network', async () => { const old = prefs.internet; await prefs.probe(); if (old !== prefs.internet) pushState(); });
  register('recording', async (bytes, format, seconds) => {
    if (!preview) telegram.requireChat();
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 12*1024*1024 || !['m4a','webm'].includes(format)) throw Error('Invalid recording.');
    const directory = path.join(app.getPath('userData'), 'recordings');
    await fs.mkdir(directory, { recursive: true });
    const name = 'Recording-' + Date.now() + '.' + format;
    const filename = path.join(directory, name);
    await fs.writeFile(filename, bytes);
    try {
      if (preview) addDemo({ kind: 'Audio', text: '', attachment: { name, source: filename, bytes: bytes.length } });
      else await telegram.send({ _: 'inputMessageAudio', audio: { _: 'inputAudio', audio: { _: 'inputFileLocal', path: filename }, title: 'Laptop recording', duration: Math.max(1, Math.min(600, Number(seconds) || 1)) } });
    } catch (error) { await fs.unlink(filename).catch(() => {}); throw error; }
  });
  register('setup', configure);
  register('portal', () => shell.openExternal(portal));
  register('pair-again', async () => {
    if (telegram.state.phase === 'setup') {
      await connectTelegram();
      return;
    }
    if (telegram.state.phase === 'pair' && !telegram.state.qr) {
      await telegram.client?.invoke({ _: 'requestQrCodeAuthentication', other_user_ids: [] });
    }
  });
  register('reset-pair', async () => {
    if (!['pair', 'password', 'connecting', 'loading'].includes(telegram.state.phase)) return;
    await telegram.close();
    telegram.publish({ phase: 'setup', error: '' });
  });
  register('password', async value => {
    if (telegram.state.phase !== 'password' || typeof value !== 'string' || !value) throw new Error('Enter your Telegram password.');
    await telegram.client.invoke({ _: 'checkAuthenticationPassword', password: value });
  });
  register('sign-out', async () => {
    if (telegram.state.phase !== 'ready') return;
    await telegram.signOut();
    dragFiles.clear();
  });
  register('more', () => telegram.loadMore());
  register('hide', hideDock);
  register('copy', value => {
    if (typeof value !== 'string') throw new Error('There is nothing to copy.');
    return clipboard.writeText(value);
  });
  register('link', value => {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only web links can be opened.');
    return shell.openExternal(url.href);
  });
  register('send', async value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 4096) throw new Error('Enter a note of up to 4,096 characters.');
    if (!preview) return telegram.sendText(value);
    addDemo({ kind: /^https?:\/\/\S+$/i.test(value.trim()) ? 'Link' : 'Text', text: value });
  });
  register('upload', uploadFiles);
  register('browse', async () => {
    const result = await dialog.showOpenDialog(dock, { title: 'Send to Saved Messages', properties: ['openFile', 'multiSelections'] });
    return result.canceled ? { count: 0, errors: [] } : uploadFiles(result.filePaths);
  });
  register('save', async id => {
    const { name } = fileFor(id);
    const result = await dialog.showSaveDialog(dock, {
      title: 'Save Telegram attachment',
      defaultPath: path.join(app.getPath('downloads'), safeName(name))
    });
    if (result.canceled || !result.filePath) return false;
    if (preview) await demoSource(id, result.filePath);
    else await telegram.save(id, result.filePath);
    return true;
  });
  register('prepare-drag', async id => {
    const { name } = fileFor(id);
    const dir = path.join(app.getPath('temp'), 'Sidecar', String(id) + '-' + randomBytes(6).toString('hex'));
    await fs.mkdir(dir, { recursive: true });
    const destination = path.join(dir, safeName(name));
    if (preview) await demoSource(id, destination);
    else await telegram.save(id, destination);
    dragFiles.set(id, destination);
  });
  ipcMain.on('dock:drag', (event, id) => {
    try {
      assertDock(event);
      fileFor(id);
      const file = dragFiles.get(id);
      if (file) event.sender.startDrag({ file, icon: nativeImage.createFromPath(iconPath).resize({ width: 40, height: 40 }) });
    } catch {
      // The attachment may have been removed between preparation and the drag.
    }
  });
}

if (preview) app.setName('Sidecar Dock Preview');
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (dock) showDock(); });
  app.whenReady().then(async () => {
    app.setAppUserModelId('app.sidecar.dock');
    const data = app.getPath('userData');
    configPath = path.join(data, 'telegram-settings.bin');
    await fs.mkdir(data, { recursive: true });
    prefs = new Preferences(data, preview);
    if (preview) {
      if (!prefs.previewEpoch) { prefs.previewEpoch = demoDate; prefs.persist(); }
      for (const item of demoItems) item.date += prefs.previewEpoch - demoDate;
    }
    prefs.login(prefs.values.startup);
    if (prefs.values.folder) await prefs.loadFolder(prefs.values.folder).catch(() => {});
    telegram = new TelegramDock(path.join(data, 'telegram'));
    if (!preview) {
      const identityDir = app.isPackaged ? process.resourcesPath : __dirname;
      try { appIdentity = await readAppIdentity(identityDir, app.isPackaged); }
      catch (error) { telegram.fail(error); }
    }
    telegram.on('state', () => {
      if (telegram.state.phase !== 'ready') { prefs.lastCopiedId = 0; ++prefs.copyVersion; }
      pushState();
    });
    telegram.on('recording-delivered', async filename => {
      const expected = path.join(app.getPath('userData'), 'recordings');
      if (path.dirname(filename) === expected && /^Recording-\d+\.(m4a|webm)$/.test(path.basename(filename))) {
        await fs.unlink(filename).catch(() => {});
      }
    });
    telegram.on('arrival', item => { if (!prefs.hidden(telegram.chatId,item)) prefs.copyNew(item, telegram).catch(error => telegram.fail(error)); });
    await fs.mkdir(data, { recursive: true });
    installHandlers();
    dock = new BrowserWindow({
      title: 'Sidecar', icon: iconPath, show: false, frame: false,
      resizable: true, minWidth: 208, minHeight: 430, maxWidth: 800, maxHeight: 1200, skipTaskbar: true, minimizable: false, maximizable: false, fullscreenable: false,
      backgroundColor: '#191a1d',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    dock.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    dock.webContents.on('will-navigate', event => event.preventDefault());
    dock.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(contents === dock.webContents && contents.getURL() === pageURL && permission === 'media'
        && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio');
    });
    const pinPath = path.join(assets, 'DesktopPin.exe').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    pin = spawn(pinPath, [dock.getNativeWindowHandle().readBigUInt64LE().toString(), String(process.pid)], { windowsHide: true, stdio: ['ignore','pipe','ignore'] });
    createInterface({ input: pin.stdout }).on('line', surface => {
      if (surface === 'desktop' && !quitting && !manuallyHidden && (!dock.isVisible() || dock.isMinimized())) {
        dock.showInactive();
      }
    });
    pin.on('error', error => telegram.fail(error));
    dock.on('resized', () => {
      const { width, height } = dock.getBounds();
      Object.assign(prefs.values, { width,height }); prefs.persist(); pushState();
    });
    const updateInternet = async () => { const old = prefs.internet; await prefs.probe(); if (old !== prefs.internet) pushState(); };
    void updateInternet();
    setInterval(updateInternet, 60000).unref();
    powerMonitor.on('resume', updateInternet);
    dock.on('close', event => {
      if (!quitting) {
        event.preventDefault();
        hideDock();
      }
    });
    dock.once('ready-to-show', showDock);
    tray = new Tray(trayIcon);
    tray.setToolTip('Sidecar');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show Sidecar', click: showDock },
      { label: 'Hide Sidecar', click: hideDock },
      { type: 'separator' },
      { label: 'Quit Sidecar', click: () => app.quit() }
    ]));
    tray.on('click', toggleDock);
    if (!preview) {
      for (const candidate of new Set([prefs.values.shortcut, defaultShortcut, 'Ctrl+Alt+Space'])) {
        try {
          const combo = normalizeShortcut(candidate);
          if (globalShortcut.register(accelerator(combo), toggleDock)) { activeShortcut = combo; break; }
        } catch { /* Try the fallback if a saved shortcut cannot be registered. */ }
      }
    }
    screen.on('display-metrics-changed', () => { if (dock.isVisible()) placeDock(); });
    powerMonitor.on('resume', () => { if (dock.isVisible()) placeDock(); });
    if (appIdentity) telegram.publish({ phase: 'connecting' });
    await dock.loadFile(index);
    if (preview) return;
    if (appIdentity || !telegram.state.error) await connectTelegram();
  }).catch(error => {
    if (dock) telegram.fail(error);
    else {
      dialog.showErrorBox('Sidecar could not start', userError(error));
      app.exit(1);
    }
  });

  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    pin?.kill();
    globalShortcut.unregisterAll();
    const timeout = setTimeout(() => app.exit(0), 2500);
    Promise.resolve(telegram?.close()).catch(() => {}).finally(() => {
      clearTimeout(timeout);
      app.quit();
    });
  });
}
