const api = window.sidecar;
const byId = id => document.getElementById(id);
const message = byId('message');
const send = byId('send');
const items = byId('items');
const filters = [...document.querySelectorAll('[data-filter]')];
const cards = new Map();
const expanded = new Set();
const prepared = new Set();
const dateFormatter = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

let state;
let filter = 'recent';
let posting = false;
let transferring = false;
let dragging = 0;
let lastPhase;

function setFeedback(id, text, error = false) {
  const target = byId(id);
  target.textContent = text;
  target.hidden = !text;
  target.classList.toggle('error', error);
}

async function invoke(name, ...args) {
  const result = await api[name](...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value) element.textContent = value;
  return element;
}

function action(label, handler) {
  const button = node('button', '', label);
  button.type = 'button';
  button.addEventListener('click', handler);
  return button;
}

async function run(button, handler, feedback = 'feedback', busyLabel = '') {
  if (button.disabled) return;
  const previousLabel = button.textContent;
  button.disabled = true;
  if (busyLabel) button.textContent = busyLabel;
  setFeedback(feedback, '');
  try {
    await handler();
  } catch (error) {
    setFeedback(feedback, error.message, true);
  } finally {
    button.disabled = false;
    if (busyLabel) button.textContent = previousLabel;
  }
}

function fileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${Number((bytes / 1024 ** unit).toFixed(unit ? 1 : 0))} ${units[unit]}`;
}

function messageCard(item) {
  const card = node('article', 'item');
  card.dataset.kind = item.kind;
  const symbol = node('span', 'type-icon', item.attachment ? '' : item.kind === 'Link' ? '' : '');
  symbol.setAttribute('aria-hidden', 'true');
  card.append(symbol);
  const meta = node('div', 'item-meta');
  let title = item.kind === 'File' && category(item) === 'pdf' ? 'PDF' : item.kind;
  if (item.kind === 'Link') {
    try { title = new URL(item.text.trim()).hostname; } catch {}
  }
  const label = node('span', 'item-kind', title);
  const date = new Date(item.date * 1000);
  const time = node('time', '', dateFormatter.format(date));
  time.dateTime = date.toISOString();
  time.title = date.toLocaleString();
  meta.append(label, time);
  card.append(meta);
  const actions = node('div', 'item-actions');

  if (item.attachment) {
    const name = node('p', 'file-name', item.attachment.name);
    const size = fileSize(item.attachment.bytes);
    if (size) name.append(' ', node('span', 'file-size', size));
    card.append(name);
    if (state.prefs.photoPreviews && category(item) === 'photo' && !item.delivery) card.append(photoPreview(item));
    if (!item.delivery) {
      actions.append(action('Save', event => run(event.currentTarget, async () => {
        if (await invoke('save', item.id)) setFeedback('feedback', 'Attachment saved.');
      }, 'feedback', 'Saving…')));
      const dragAction = action(prepared.has(item.id) ? 'Drag out' : 'Prepare drag', event => {
        if (prepared.has(item.id)) {
          setFeedback('feedback', 'Drag this button into another app, or use Save.');
          return;
        }
        const button = event.currentTarget;
        void run(button, async () => {
          button.textContent = 'Preparing…';
          try {
            await invoke('prepare-drag', item.id);
            prepared.add(item.id);
            button.draggable = true;
            button.textContent = 'Drag out';
            setFeedback('feedback', 'Drag this button into another app.');
          } catch (error) {
            button.textContent = 'Prepare drag';
            throw error;
          }
        });
      });
      dragAction.draggable = prepared.has(item.id);
      dragAction.addEventListener('dragstart', event => {
        event.preventDefault();
        if (prepared.has(item.id)) api.drag(item.id);
      });
      actions.append(dragAction);
    }
  }
  if (item.text) {
    const text = node('p', 'item-text', item.text);
    const long = item.text.length > 150 || item.text.split('\n').length > 3;
    text.classList.toggle('clamp', long && !expanded.has(item.id));
    card.append(text);
    if (long) {
      const details = action(expanded.has(item.id) ? 'Show less' : 'Show more', event => {
        const open = !expanded.has(item.id);
        if (open) expanded.add(item.id);
        else expanded.delete(item.id);
        text.classList.toggle('clamp', !open);
        event.currentTarget.textContent = open ? 'Show less' : 'Show more';
        event.currentTarget.setAttribute('aria-expanded', String(open));
      });
      details.setAttribute('aria-expanded', String(expanded.has(item.id)));
      actions.append(details);
    }
    if (item.kind === 'Link') {
      actions.append(action('Open link', event => run(event.currentTarget, () => invoke('link', item.text.trim()))));
    }
    actions.append(action('Copy', event => run(event.currentTarget, async () => {
      await invoke('copy', item.text);
      setFeedback('feedback', 'Copied to clipboard.');
    })));
  }
  if (item.kind === 'Note') actions.append(action('Delete', event => run(event.currentTarget, () => invoke('delete-note', item.id))));
  if (item.delivery) {
    card.append(node('p', `delivery ${item.delivery}`, item.delivery === 'failed' ? 'Telegram couldn’t send this item.' : 'Sending…'));
  }
  if (!item.text && !item.attachment) card.append(node('p', 'item-text', 'Open Telegram to view this item.'));
  if (actions.childElementCount) card.append(actions);
  return card;
}

function category(item) {
  if (!item.attachment) return 'text';
  if (item.kind === 'Photo' || /\.(png|jpe?g|webp|gif|bmp|heic|avif|tiff?)$/i.test(item.attachment.name)) return 'photo';
  return item.kind === 'PDF' || /\.pdf$/i.test(item.attachment.name) ? 'pdf' : 'file';
}

function refreshFeed() {
  if (!state || state.phase !== 'ready') return;
  if (filter === 'notes' && !state.prefs.notes) filter = 'recent';
  if (filter === 'recent' && !state.prefs.recentTab) filter = 'text';
  document.querySelector('[data-filter="recent"]').hidden = !state.prefs.recentTab;
  const local = filter === 'notes';
  const visible = filter === 'recent'
    ? [...state.items,...state.notes].sort((a,b) => b.date-a.date || (Number(b.id)||0)-(Number(a.id)||0))
    : local ? state.notes : state.items.filter(item => category(item) === filter);
  document.querySelector('[data-filter="notes"]').hidden = !state.prefs.notes;
  byId('browse').hidden = local;
  byId('mic').hidden = local;
  document.querySelector('.drop-note').hidden = local;
  message.placeholder = local ? 'Write a local note…' : 'Send to your phone…';
  send.firstChild.textContent = local ? 'Save ' : 'Send ';
  const ids = new Set(visible.map(item => item.id));
  for (const [id, card] of cards) {
    if (!ids.has(id)) {
      discardPreview(card.element);
      card.element.remove();
      cards.delete(id);
    }
  }
  visible.forEach((item, index) => {
    const signature = JSON.stringify([item, state.prefs.photoPreviews && category(item) === 'photo']);
    const existing = cards.get(item.id);
    let element = existing?.element;
    if (!existing || existing.signature !== signature) {
      element = messageCard(item);
      if (existing) { discardPreview(existing.element); existing.element.replaceWith(element); }
      cards.set(item.id, { element, signature });
    }
    const date = new Date(item.date * 1000);
    const day = date.toDateString();
    if (!index || day !== new Date(visible[index - 1].date * 1000).toDateString()) {
      element.dataset.day = day === new Date().toDateString() ? 'Today' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    } else delete element.dataset.day;
    const current = items.children[index];
    if (current !== element) items.insertBefore(element, current || null);
  });
  syncControls();
  filters.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.filter === filter)));
  byId('empty').hidden = visible.length > 0;
  const names = { recent: 'recent items', text: 'links or text', photo: 'photos', pdf: 'PDFs', file: 'files', notes: 'notes' };
  byId('empty-title').textContent = 'No ' + names[filter] + ' yet';
  byId('empty-note').textContent = local ? 'Notes stay on this laptop.' : 'Share to Saved Messages on your phone.';
  byId('more').hidden = local || !state.hasMore;
}

function showAccount(show) {
  byId('account-panel').hidden = !show;
  byId('account-button').setAttribute('aria-expanded', String(show));
  setFeedback('account-feedback', '');
}

function syncControls() {
  send.disabled = posting || !message.value.trim();
  byId('browse').disabled = transferring;
  document.body.classList.toggle('can-drop', state?.phase === 'ready' && filter !== 'notes' && !transferring);
}

function render(next) {
  state = next;
  const ready = next.phase === 'ready';
  const phaseChanged = lastPhase !== next.phase;
  byId('onboarding').hidden = ready;
  byId('workspace').hidden = !ready;
  byId('setup-panel').hidden = next.phase !== 'setup';
  byId('start-pairing').hidden = !next.qrFirst;
  byId('setup-form').hidden = next.qrFirst;
  byId('setup-dev-note').hidden = next.qrFirst;
  byId('setup-description').textContent = next.qrFirst
    ? 'Use Telegram on your phone to link this laptop.'
    : 'Enter your Telegram app credentials, then scan a QR code with your phone.';
  byId('pair-panel').hidden = next.phase !== 'pair';
  byId('password-panel').hidden = next.phase !== 'password';
  byId('wait-panel').hidden = ready || ['setup', 'pair', 'password'].includes(next.phase);
  byId('wait-title').textContent = {
    connecting: 'Connecting to Telegram…', loading: 'Opening Saved Messages…', signingOut: 'Disconnecting…'
  }[next.phase] || 'Opening Sidecar…';
  byId('wait-back').hidden = !['connecting', 'loading'].includes(next.phase);
  byId('shortcut').hidden = !next.shortcutEnabled;
  byId('account-button').hidden = !ready || next.preview;
  if (!ready) showAccount(false);
  if (phaseChanged && !ready) {
    for (const card of cards.values()) discardPreview(card.element);
    cards.clear();
    prepared.clear();
    expanded.clear();
    filter = 'recent';
    items.replaceChildren();
    message.value = '';
    setFeedback('feedback', '');
  }
  const qr = byId('qr');
  if (next.qr && qr.getAttribute('src') !== next.qr) qr.src = next.qr;
  if (!next.qr) qr.removeAttribute('src');
  qr.hidden = !next.qr;
  byId('qr-wait').hidden = !!next.qr;
  byId('pair-retry').hidden = !!next.qr || !next.error;
  byId('password-hint').hidden = !next.hint;
  byId('password-hint').textContent = next.hint ? `Hint: ${next.hint}` : '';
  if (next.error || phaseChanged) setFeedback('setup-feedback', next.error, true);
  if (ready) {
    byId('account-name').textContent = next.account;
    byId('connection').textContent = next.preview ? 'Preview mode' : {
      online: 'Telegram connected', connecting: 'Connecting to Telegram', offline: 'Offline', syncing: 'Syncing with Telegram'
    }[next.connection];


    if (next.error) setFeedback('feedback', next.error, true);
    refreshFeed();
  }
  document.dispatchEvent(new Event('dock-render'));
  syncControls();
  lastPhase = next.phase;
}

byId('hide').addEventListener('click', () => invoke('hide'));
byId('portal').addEventListener('click', event => run(event.currentTarget, () => invoke('portal'), 'setup-feedback'));
for (const id of ['pair-back', 'password-back', 'wait-back']) {
  byId(id).addEventListener('click', event => run(event.currentTarget, () => invoke('reset-pair'), 'setup-feedback'));
}
for (const id of ['start-pairing', 'pair-retry']) {
  byId(id).addEventListener('click', event => run(event.currentTarget, () => invoke('pair-again'), 'setup-feedback'));
}
byId('setup-form').addEventListener('submit', event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type=submit]');
  void run(button, async () => {
    await invoke('setup', byId('api-id').value.trim(), byId('api-hash').value.trim());
    byId('api-hash').value = '';
  }, 'setup-feedback');
});
byId('password-form').addEventListener('submit', event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type=submit]');
  void run(button, async () => {
    const input = byId('password');
    await invoke('password', input.value);
    input.value = '';
  }, 'setup-feedback');
});
byId('account-button').addEventListener('click', () => showAccount(byId('account-panel').hidden));
byId('sign-out').addEventListener('click', event => run(event.currentTarget, () => invoke('sign-out'), 'account-feedback', 'Disconnecting…'));
byId('more').addEventListener('click', event => run(event.currentTarget, () => invoke('more'), 'feedback', 'Loading…'));
filters.forEach(button => button.addEventListener('click', () => {
  filter = button.dataset.filter;
  byId('feed-scroll').scrollTop = 0;
  refreshFeed();
}));
message.addEventListener('input', syncControls);
message.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.ctrlKey && !event.isComposing) {
    event.preventDefault();
    if (!send.disabled) byId('compose-form').requestSubmit();
  }
});
byId('compose-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled) return;
  const value = message.value;
  posting = true;
  syncControls();
  setFeedback('feedback', 'Sending…');
  try {
    const local = filter === 'notes';
    await invoke(local ? 'note' : 'send', value);
    if (message.value === value) message.value = '';
    filter = local ? 'notes' : filter === 'recent' ? 'recent' : 'text';
    refreshFeed();
    byId('feed-scroll').scrollTop = 0;
    setFeedback('feedback', local ? 'Saved on this laptop.' : state.preview ? 'Added to preview.' : 'Submitted to Telegram.');
  } catch (error) {
    setFeedback('feedback', error.message, true);
  } finally {
    posting = false;
    syncControls();
  }
});

function startTransfer() {
  transferring = true;
  syncControls();
  setFeedback('feedback', 'Adding files…');
}

function finishTransfer(result) {
  transferring = false;
  syncControls();
  if (!result.ok) {
    setFeedback('feedback', result.error, true);
    return;
  }
  const { count, errors } = result.value;
  if (count) {
    if (filter !== 'recent') filter = category(state.items[0] || {});
    refreshFeed();
    byId('feed-scroll').scrollTop = 0;
  }
  const resultText = count ? `${count} ${count === 1 ? 'file' : 'files'} ${state.preview ? 'added to preview' : 'submitted to Telegram'}.` : '';
  setFeedback('feedback', [resultText, ...errors].filter(Boolean).join(' '), errors.length > 0);
}

byId('browse').addEventListener('click', async () => {
  startTransfer();
  try {
    finishTransfer(await api.browse());
  } catch (error) {
    finishTransfer({ ok: false, error: error.message });
  }
});
function isFileDrop(event) {
  return event.dataTransfer?.types.includes('Files');
}
window.addEventListener('dragenter', event => {
  if (!isFileDrop(event)) return;
  event.preventDefault();
  if (!document.body.classList.contains('can-drop')) return;
  dragging += 1;
  byId('drop-overlay').hidden = false;
});
window.addEventListener('dragover', event => {
  if (!isFileDrop(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = document.body.classList.contains('can-drop') ? 'copy' : 'none';
});
window.addEventListener('dragleave', event => {
  if (isFileDrop(event)) dragging = Math.max(0, dragging - 1);
  if (!dragging) byId('drop-overlay').hidden = true;
});
window.addEventListener('drop', event => {
  event.preventDefault();
  dragging = 0;
  byId('drop-overlay').hidden = true;
});
window.addEventListener('sidecar-drop-start', startTransfer);
window.addEventListener('sidecar-drop-end', event => finishTransfer(JSON.parse(event.detail)));
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  if (!byId('account-panel').hidden) {
    showAccount(false);
    byId('account-button').focus();
  } else void invoke('hide');
});

api.onState(render);
invoke('get-state').then(render).catch(error => setFeedback('setup-feedback', error.message, true));
const photoTasks = new WeakMap();
const photoObserver = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    const task = photoTasks.get(target);
    if (!task) continue;
    if (isIntersecting && target.isConnected) task.load();
    else task.unload();
  }
}, { root: byId('feed-scroll'), rootMargin: '90px' });

function discardPreview(card) {
  const button = card.querySelector('.photo-thumb');
  if (!button) return;
  photoObserver.unobserve(button);
  photoTasks.get(button)?.unload();
  photoTasks.delete(button);
}
function photoPreview(item) {
  const button = node('button','photo-thumb');
  button.type = 'button';
  button.setAttribute('aria-label','Preview '+item.attachment.name);
  const picture = node('img');
  picture.alt = '';
  const hint = node('span','','Loading photo…');
  button.append(picture,hint);
  let serial = 0;
  let pending = false;
  const unload = () => {
    ++serial; pending = false;
    picture.removeAttribute('src'); hint.hidden = false; hint.textContent = 'Loading photo…';
  };
  const load = async () => {
    if (pending || picture.hasAttribute('src')) return;
    pending = true;
    const request = ++serial;
    try {
      const src = await invoke('thumbnail',item.id);
      if (request !== serial || !button.isConnected) return;
      picture.src = src; hint.hidden = true;
    } catch (error) {
      if (request === serial) hint.textContent = error.message + ' Click to retry.';
    } finally { if (request === serial) pending = false; }
  };
  photoTasks.set(button,{load,unload});
  photoObserver.observe(button);
  button.onclick = () => {
    if (!picture.hasAttribute('src')) { void load(); return; }
    byId('photo-name').textContent = item.attachment.name;
    byId('photo-large').alt = item.attachment.name;
    byId('photo-large').src = picture.src;
    byId('photo-dialog').showModal();
  };
  return button;
}
byId('photo-close').onclick = () => byId('photo-dialog').close();
byId('photo-dialog').addEventListener('close',() => byId('photo-large').removeAttribute('src'));

const historyBox = byId('history-dialog');
function historySelection() {
  byId('history-confirm').disabled = !byId('history-feed').checked && !byId('history-notes').checked;
}
byId('clear-open').onclick = () => {
  byId('history-range').value = 'hour';
  byId('history-feed').disabled = state.phase !== 'ready';
  byId('history-feed').checked = state.phase === 'ready';
  byId('history-notes').checked = false;
  byId('history-status').textContent = '';
  historySelection();
  historyBox.showModal();
};
byId('history-feed').onchange = historySelection;
byId('history-notes').onchange = historySelection;
byId('history-cancel').onclick = () => historyBox.close();
byId('history-confirm').onclick = async () => {
  byId('history-confirm').disabled = true;
  try {
    await invoke('clear-history',byId('history-range').value,byId('history-feed').checked,byId('history-notes').checked);
    historyBox.close(); byId('settings-dialog').close();
    setFeedback(state.phase === 'ready' ? 'feedback' : 'setup-feedback','Selected history cleared.');
  } catch(error) { byId('history-status').textContent = error.message; }
  finally { historySelection(); }
};
