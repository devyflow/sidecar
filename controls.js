const palettes = {
  White: ['#ffffff','#2159ab'], Ember: ['#191a1d','#ffa477'], Ocean: ['#111e2b','#79beff'], Forest: ['#142219','#9fd5a1'],
  Orchid: ['#241b2d','#dcb3ff'], Slate: ['#1c2128','#b7ccdf'], Rose: ['#2a1c22','#ffa9bf'],
  Amber: ['#292218','#ffc77e'], Lagoon: ['#102526','#76dbd2'], Midnight: ['#16192b','#a6b1ff'],
  Moss: ['#202519','#c0d98a'], Plum: ['#291b2a','#e5a8e4'], Stone: ['#242320','#dad3c2']
};
const dialogBox = byId('settings-dialog');
const chooser = byId('theme');
for (const name of Object.keys(palettes)) chooser.add(new Option(name,name));
let slideIndex = 0;
let slideVersion = -1;
let slideRequest = 0;
let slideTimer;
let artConfig = '';
let loadingArt = false;
let recording = null;
let recorded = null;
let clipUrl = '';
let recordClock;
let recordStart;
let arming = false;
let recordGeneration = 0;
let clipSending = false;
const timeText = secs => Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2,'0');

function setOption(key,value) {
  return invoke('setting',key,value).catch(error => {
    byId('settings-error').textContent = error.message;
    updateControls();
  });
}
const flagControls = ['showPhoto','recentTab','photoPreviews','autoCopy','notes','startup'];
for (const key of flagControls) byId(key).onchange = event => setOption(key,event.target.checked);
for (const key of ['theme','accent','width','photoHeight','interval']) {
  byId(key).onchange = event => setOption(key, ['theme','accent'].includes(key) ? event.target.value : Number(event.target.value));
}
for (const key of ['width','photoHeight']) byId(key).oninput = event => {
  byId(key+'-label').value = event.target.value + ' px';
  if (key === 'photoHeight') document.body.style.setProperty('--photo-height',event.target.value+'px');
};
const shortcutInput = byId('shortcut-input');
const recordShortcut = byId('shortcut-record');
const shortcutStatus = byId('shortcut-status');
let capturingKeys = false;

function finishCapture() {
  capturingKeys = false;
  recordShortcut.textContent = 'Record keys';
  recordShortcut.setAttribute('aria-pressed','false');
}
recordShortcut.onclick = () => {
  if (capturingKeys) { finishCapture(); shortcutStatus.textContent = ''; return; }
  capturingKeys = true;
  recordShortcut.focus();
  recordShortcut.setAttribute('aria-pressed','true');
  recordShortcut.textContent = 'Listening…';
  shortcutStatus.textContent = 'Press a combination, or Esc to cancel. You can also type it above.';
};
recordShortcut.onblur = () => {
  if (capturingKeys) { finishCapture(); shortcutStatus.textContent = ''; }
};
recordShortcut.onkeydown = event => {
  if (!capturingKeys || event.key === 'Tab') return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') { finishCapture(); shortcutStatus.textContent = ''; return; }
  if (event.repeat || ['Control','Alt','Shift','Meta'].includes(event.key)) return;
  const modifiers = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Win'].filter(Boolean);
  let key = event.key.toUpperCase();
  if (event.code === 'Space') key = 'Space';
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(-1);
  if (!modifiers.length || !/^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space)$/.test(key)) {
    shortcutStatus.textContent = 'Use a modifier with a letter, number, function key or Space.';
    return;
  }
  shortcutInput.value = [...modifiers,key].join('+');
  finishCapture();
  shortcutStatus.textContent = 'Choose Save shortcut to apply.';
  byId('shortcut-save').focus();
};
byId('shortcut-form').onsubmit = async event => {
  event.preventDefault();
  const save = byId('shortcut-save');
  save.disabled = true;
  try {
    await invoke('setting','shortcut',shortcutInput.value);
    shortcutStatus.textContent = 'Shortcut saved.';
  } catch (error) { shortcutStatus.textContent = error.message; }
  finally { save.disabled = false; }
};
byId('options').onclick = () => {
  if (!state?.prefs) return;
  showAccount(false);
  shortcutInput.value = state.prefs.shortcut;
  shortcutStatus.textContent = !state.preview && state.activeShortcut !== state.prefs.shortcut
    ? (state.activeShortcut ? 'Currently using ' + state.activeShortcut + '. Your saved shortcut is unavailable.' : 'No shortcut is active. Choose a combination.')
    : '';
  dialogBox.showModal();
};
byId('done').onclick = () => dialogBox.close();
dialogBox.addEventListener('close',() => byId('options').focus());
for (const id of ['gallery-pick','choose-folder']) byId(id).onclick = async () => {
  try { await invoke('photo-folder'); }
  catch(error) { byId(dialogBox.open ? 'settings-error' : 'gallery-label').textContent = error.message; }
};

function scheduleSlide() {
  clearTimeout(slideTimer);
  const p = state?.prefs;
  if (p?.showPhoto && p.autoplay && p.count > 1 && !document.hidden && !loadingArt) {
    slideTimer = setTimeout(() => showSlide(slideIndex + 1),p.interval * 1000);
  }
}
async function showSlide(index) {
  const p = state?.prefs;
  if (!p?.showPhoto || !p.count || document.hidden) return;
  const request = ++slideRequest;
  clearTimeout(slideTimer);
  loadingArt = true;
  slideIndex = (index + p.count) % p.count;
  const image = byId('slide-image');
  try {
    const slide = await invoke('slide',slideIndex);
    if (request !== slideRequest || !slide) return;
    image.style.setProperty('--slide-height-factor', String(Math.max(1, slide.height / slide.width)));
    image.src = slide.src;
    image.alt = slide.name;
    image.hidden = false;
    byId('slide-name').textContent = slide.name;
  } catch {
    if (request === slideRequest) {
      image.hidden = true; image.removeAttribute('src');
      byId('slide-name').textContent = 'Photo unavailable';
    }
  } finally { if (request === slideRequest) { loadingArt = false; scheduleSlide(); } }
}
byId('previous').onclick = () => showSlide(slideIndex - 1);
byId('next').onclick = () => showSlide(slideIndex + 1);
byId('pause').onclick = () => setOption('autoplay',!state.prefs.autoplay);
document.addEventListener('visibilitychange',() => {
  clearTimeout(slideTimer);
  if (!document.hidden && state?.prefs.showPhoto) void showSlide(slideIndex);
});
for (const name of ['online','offline']) window.addEventListener(name,() => invoke('network').catch(()=>{}));

function accentInk(hex) {
  const [r,g,b] = hex.slice(1).match(/../g).map(n => parseInt(n,16)/255).map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4);
  return (0.2126*r+0.7152*g+0.0722*b)>0.179 ? '#111111' : '#ffffff';
}
function updateControls() {
  if (!state?.prefs) return;
  const p = state.prefs;
  const keys = byId('shortcut-keys');
  if (keys.dataset.combo !== state.activeShortcut) {
    keys.dataset.combo = state.activeShortcut;
    keys.replaceChildren(...state.activeShortcut.split('+').filter(Boolean).map(key => node('kbd','',key)));
  }
  const [bg,base] = palettes[p.theme] || palettes.Ember;
  const color = p.accent || base;
  document.documentElement.classList.toggle('light', p.theme === 'White');
  const style = document.documentElement.style;
  style.setProperty('--bg',bg); style.setProperty('--accent',color);
  style.setProperty('--on-accent',accentInk(color));
  style.setProperty('--focus', p.theme === 'White' ? (accentInk(color) === '#ffffff' ? color : '#24477c') : (accentInk(color)==='#ffffff' ? '#dcdce5' : color));
  style.setProperty('--raised',p.theme === 'White' ? '#f5f6f8' : 'color-mix(in srgb, '+bg+' 90%, white)');
  document.body.style.setProperty('--photo-height',p.photoHeight+'px');
  for (const key of flagControls) byId(key).checked = p[key];
  byId('startup').disabled = !p.startupAvailable;
  byId('startup').title = p.startupAvailable ? '' : 'Available in the installed Windows dock';
  for (const key of ['theme','width','photoHeight','interval']) if (document.activeElement !== byId(key)) byId(key).value = p[key];
  byId('accent').value = color;
  for (const key of ['width','photoHeight']) byId(key+'-label').value = p[key] + ' px';
  const apiLabel = state.preview ? 'Preview' : state.phase === 'ready' ? ({online:'Connected',offline:'Offline',syncing:'Syncing',connecting:'Connecting'}[state.connection] || 'Connecting') : state.phase === 'setup' ? 'Disconnected' : 'Pairing';
  byId('api-status').textContent = 'API · ' + apiLabel;
  byId('net-status').textContent = 'Internet · ' + p.internet;
  byId('api-status').classList.toggle('up',apiLabel==='Connected');
  byId('net-status').classList.toggle('up',p.internet==='Online');
  byId('gallery').hidden = !p.showPhoto;
  byId('gallery').classList.toggle('filled',!!p.count);
  byId('gallery-pick').hidden = !!p.count;
  byId('gallery-label').textContent = p.folder ? 'No photos · Choose folder' : 'Choose photo folder';
  byId('gallery-bar').hidden = !p.count;
  byId('folder-info').textContent = p.folder ? p.folder + ' · ' + p.count + ' photos' : 'No folder selected';
  byId('pause').textContent = p.autoplay ? 'Ⅱ' : '▷';
  byId('pause').setAttribute('aria-label',p.autoplay ? 'Pause slideshow' : 'Play slideshow');
  const config = [p.showPhoto,p.galleryVersion,p.interval,p.autoplay].join('/');
  if (config !== artConfig) {
    artConfig = config; clearTimeout(slideTimer);
    if (slideVersion !== p.galleryVersion || !p.showPhoto || !byId('slide-image').hasAttribute('src')) {
      ++slideRequest; loadingArt = false;
      if (slideVersion !== p.galleryVersion) slideIndex = 0;
      slideVersion = p.galleryVersion;
      byId('slide-image').hidden = true; byId('slide-image').removeAttribute('src');
      void showSlide(slideIndex);
    } else scheduleSlide();
  }
  if (state.phase !== 'ready' && (recording || arming || recorded)) clearRecording();
}
document.addEventListener('dock-render',updateControls);
updateControls();

function clearRecording() {
  ++recordGeneration;
  arming = false;
  if (recording) {
    recording.onstop = null;
    if (recording.state !== 'inactive') recording.stop();
    recording.stream.getTracks().forEach(track=>track.stop());
  }
  clearInterval(recordClock);
  recording = null; recorded = null;
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  clipUrl = '';
  const player = byId('listen');
  player.pause(); player.removeAttribute('src'); player.load();
  byId('rec-panel').hidden = true;
  byId('compose-form').hidden = false;
}
byId('mic').onclick = async () => {
  if (arming || recording || recorded) return;
  arming = true;
  const generation = ++recordGeneration;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({audio: {channelCount:1},video:false});
    if (generation !== recordGeneration || state.phase !== 'ready') { stream.getTracks().forEach(track=>track.stop()); return; }
    const mime = ['audio/mp4;codecs=mp4a.40.2','audio/webm;codecs=opus'].find(type=>MediaRecorder.isTypeSupported(type));
    if (!mime) throw Error('This device cannot encode an audio recording.');
    recording = new MediaRecorder(stream,{mimeType:mime,audioBitsPerSecond:64000});
    const chunks = [];
    recording.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recording.onerror = () => { clearRecording(); setFeedback('feedback','Recording failed. Check the microphone.',true); };
    recording.onstop = () => {
      clearInterval(recordClock);
      stream.getTracks().forEach(track=>track.stop());
      recording = null;
      recorded = { blob:new Blob(chunks,{type:mime}), duration:Math.round((Date.now()-recordStart)/1000), format:mime.includes('mp4')?'m4a':'webm' };
      clipUrl = URL.createObjectURL(recorded.blob);
      byId('listen').src = clipUrl; byId('listen').hidden = false;
      byId('stop-rec').hidden = true; byId('send-rec').hidden = false;
      byId('rec-time').textContent = 'Recording · '+timeText(recorded.duration);
    };
    recording.start(1000);
    recordStart = Date.now();
    byId('compose-form').hidden = true; byId('rec-panel').hidden = false;
    byId('listen').hidden = true; byId('stop-rec').hidden = false; byId('send-rec').hidden = true;
    byId('rec-time').textContent = 'Recording · 0:00';
    recordClock = setInterval(() => {
      const elapsed = Math.floor((Date.now()-recordStart)/1000);
      byId('rec-time').textContent = 'Recording · '+timeText(elapsed);
      if (elapsed >= 600 && recording?.state === 'recording') recording.stop();
    }, 500);
  } catch(error) {
    stream?.getTracks().forEach(track=>track.stop());
    clearRecording(); setFeedback('feedback',error.message,true);
  } finally { arming = false; }
};
byId('stop-rec').onclick = () => { if (recording?.state === 'recording') recording.stop(); };
byId('cancel-rec').onclick = () => { if (!clipSending) clearRecording(); };
byId('send-rec').onclick = async () => {
  if (!recorded || clipSending) return;
  clipSending = true;
  byId('send-rec').disabled = true;
  try {
    const clip = recorded;
    await invoke('recording',new Uint8Array(await clip.blob.arrayBuffer()),clip.format,clip.duration);
    clearRecording(); if (filter !== 'recent') filter='file'; refreshFeed();
    setFeedback('feedback',state.preview?'Audio added to preview.':'Audio submitted to Telegram.');
  } catch(error) { setFeedback('feedback',error.message,true); }
  finally { clipSending = false; byId('send-rec').disabled = false; }
};

