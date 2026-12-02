const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { app, nativeImage, net, clipboard, ClipboardItem } = require('electron');
const themes = ['Ember','Ocean','Forest','Orchid','Slate','Rose','Amber','Lagoon','Midnight','Moss','Plum','Stone','White'];
const photographic = /\.(jpe?g|png|bmp|webp|gif)$/i;
const defaultShortcut = 'Ctrl+Shift+Space';
const defaults = { shortcut: defaultShortcut, theme: 'Ember', accent: '', width: 418, height: 678, photoHeight: 112, interval: 10, folder: '', autoplay: true, showPhoto: true, recentTab: true, photoPreviews: true, notes: false, autoCopy: true, startup: true };
class Preferences {
  constructor(directory, preview) {
    this.file = path.join(directory, 'dock.json');
    this.directory = directory;
    this.preview = preview;
    let data = {};
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    this.values = { ...defaults, ...data.values };
    this.notes = Array.isArray(data.notes) ? data.notes : [];
    this.history = data.history || {};
    this.previewEpoch = data.previewEpoch;
    this.files = [];
    this.internet = 'Checking';
    this.copyVersion = 0;
    this.lastCopiedId = 0;
    this.galleryVersion = 0;
  }
  persist() {
    const temp = this.file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify({ values: this.values, notes: this.notes, history:this.history, previewEpoch:this.previewEpoch }));
    fs.renameSync(temp, this.file);
  }
  hidden(account, item) {
    return (this.history[account] || []).some(({from,to,edge}) =>
      item.date >= from && (item.date < to || (item.date === to && item.id <= edge)));
  }
  clearHistory(account, items, range, feed, notes) {
    const durations = { quarter:900, hour:3600, day:86400, week:604800, month:2419200, all:Infinity };
    if (!Object.hasOwn(durations,range) || typeof feed !== 'boolean' || typeof notes !== 'boolean' || !(feed || notes)) throw Error('Choose what to clear.');
    const to = Math.floor(Date.now()/1000);
    const from = Math.max(0,to-durations[range]);
    const previousHistory = this.history;
    const previousNotes = this.notes;
    if (feed) {
      if (!account) throw Error('Connect your account first.');
      const edge = items.reduce((max,item) => item.date === to ? Math.max(max,item.id) : max,0);
      const ranges = (this.history[account] || []).filter(r => r.from < from || r.to > to || (r.to === to && r.edge > edge));
      this.history = { ...this.history, [account]: [...ranges,{from,to,edge}] };
      ++this.copyVersion;
    }
    if (notes) this.notes = this.notes.filter(n => n.date < from || n.date > to);
    try { this.persist(); }
    catch (error) { this.history = previousHistory; this.notes = previousNotes; throw error; }
  }
  async loadFolder(folder) {
    const version = ++this.galleryVersion;
    let files = [];
    if (folder) {
      const entries = await fs.promises.readdir(folder, { withFileTypes: true });
      files = entries.filter(e => e.isFile() && photographic.test(e.name)).map(e => e.name).sort((a,b) => a.localeCompare(b, undefined, { numeric: true }));
    }
    if (version !== this.galleryVersion) return;
    this.files = files;
    this.values.folder = folder;
  }
  summary() {
    return { ...this.values, folder: path.basename(this.values.folder), count: this.files.length, galleryVersion: this.galleryVersion, themes, internet: this.internet, startupAvailable: app.isPackaged && !this.preview };
  }
  set(key, value) {
    const limits = { width: [208,800], height: [430,1200], photoHeight: [60,340], interval: [2,120] };
    if (Object.hasOwn(limits,key)) {
      const [min,max] = limits[key];
      if (!Number.isInteger(value) || value < min || value > max) throw Error('Choose a value in range.');
    } else if (key === 'theme') {
      if (!themes.includes(value)) throw Error('Unknown theme.');
      this.values.accent = '';
    } else if (key === 'accent') {
      if (!/^#[0-9a-f]{6}$/i.test(value)) throw Error('Choose a valid color.');
    } else if (!['autoplay','showPhoto','recentTab','photoPreviews','notes','autoCopy','startup'].includes(key) || typeof value !== 'boolean') throw Error('Unknown setting.');
    if (key === 'startup') this.login(value);
    if (key === 'autoCopy') ++this.copyVersion;
    this.values[key] = value;
    this.persist();
  }
  login(enabled) {
    if (app.isPackaged && !this.preview) app.setLoginItemSettings({ openAtLogin: enabled, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, name: 'SidecarDock' });
  }
  async probe() {
    if (this.probing) return;
    this.probing = true;
    try {
      const response = await net.fetch('https://connectivitycheck.gstatic.com/generate_204', { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000) });
      this.internet = response.status === 204 ? 'Online' : 'Unreachable';
    } catch { this.internet = net.isOnline() ? 'Unreachable' : 'Offline'; }
    finally { this.probing = false; }
  }
  async slide(index) {
    if (!Number.isInteger(index) || !this.files[index]) return null;
    const name = this.files[index];
    const image = await nativeImage.createThumbnailFromPath(path.join(this.values.folder, name), { width: 760, height: 520 });
    if (image.isEmpty()) throw Error('Windows could not preview this image.');
    const { width, height } = image.getSize();
    return { name, width, height, src: image.toDataURL() };
  }
  async copyNew(item, telegram) {
    if (!this.values.autoCopy || this.lastCopiedId >= item.id) return;
    this.lastCopiedId = item.id;
    const version = ++this.copyVersion;
    const client = telegram.client;
    const photo = item.kind === 'Photo' || photographic.test(item.attachment?.name || '');
    if (photo) {
      const filename = await telegram.download(item.id);
      if (version !== this.copyVersion || telegram.client !== client || telegram.state.phase !== 'ready') return;
      const img = nativeImage.createFromPath(filename);
      if (img.isEmpty()) throw Error('Windows could not copy this photo.');
      const png = new Blob([img.toPNG()], { type: 'image/png' });
      await clipboard.write([new ClipboardItem({ 'image/png': png })]);
    } else if (!item.attachment && item.text) await clipboard.writeText(item.text);
  }
  addNote(text) {
    if (!this.values.notes || typeof text !== 'string' || !text.trim() || text.length > 4096) throw Error('Enter a note of up to 4,096 characters.');
    this.notes.unshift({ id: randomUUID(), date: Math.floor(Date.now()/1000), text, kind: 'Note' });
    this.persist();
  }
}
module.exports = { Preferences, defaultShortcut };

