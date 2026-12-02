const { EventEmitter } = require('node:events');
const { mkdir, stat, copyFile } = require('node:fs/promises');
const path = require('node:path');
const QRCode = require('qrcode');
const tdl = require('tdl');
const { getTdjson } = require('prebuilt-tdlib');

const HISTORY_BATCH = 40;
const MAX_FILE_BYTES = 2 * 1024 ** 3;
let libraryConfigured = false;

const mediaTypes = {
  messageDocument: ['File', 'document', 'document'],
  messageVideo: ['Video', 'video', 'video', 'mp4'],
  messageAudio: ['Audio', 'audio', 'audio', 'mp3'],
  messageAnimation: ['Animation', 'animation', 'animation', 'mp4'],
  messageVoiceNote: ['Voice note', 'voice_note', 'voice', 'ogg'],
  messageVideoNote: ['Video note', 'video_note', 'video', 'mp4'],
  messageSticker: ['Sticker', 'sticker', 'sticker', 'webp']
};

function photoFile(photo) {
  return photo.sizes.reduce((largest, size) =>
    !largest || size.width * size.height > largest.width * largest.height ? size : largest, null)?.photo;
}

function attachmentOf({ id, content }) {
  if (content._ === 'messagePhoto') return { kind: 'Photo', file: photoFile(content.photo), name: `Photo-${id}.jpg` };
  const type = mediaTypes[content._];
  if (!type) return null;
  const [kind, property, fileProperty, extension] = type;
  const data = content[property];
  return {
    kind: data.mime_type === 'application/pdf' ? 'PDF' : data.mime_type?.startsWith('image/') && kind === 'File' ? 'Photo' : kind,
    file: data[fileProperty],
    name: data.file_name || `${kind}-${id}${extension ? '.' + extension : ''}`
  };
}

function viewMessage(message) {
  const { id, date, content, sending_state: sending } = message;
  const text = (content.text || content.caption)?.text || '';
  const media = attachmentOf(message);
  let kind = media?.kind || (content._ === 'messageText' ? 'Text' : 'Message');
  if (kind === 'Text' && /^https?:\/\/[^\s]+$/i.test(text.trim())) kind = 'Link';
  return {
    id, date, kind, text,
    attachment: media?.file ? { name: media.name, bytes: media.file.size || media.file.expected_size } : null,
    delivery: sending?._ === 'messageSendingStatePending' ? 'sending' : sending ? 'failed' : ''
  };
}

function userError(error) {
  const message = error?.message ?? '';
  if (message.includes('API_ID_INVALID')) return 'Telegram rejected the API ID or API hash. Check the values and try again.';
  if (message.includes('PASSWORD_HASH_INVALID')) return 'That password did not match. Try again.';
  if (message.includes('FLOOD_WAIT') || error?.code === 429) return 'Telegram is limiting requests. Wait a little and try again.';
  return message || 'Something went wrong. Try again.';
}

class TelegramDock extends EventEmitter {
  constructor(root) {
    super();
    this.root = root;
    this.state = { phase: 'setup', connection: 'connecting', error: '', items: [], hasMore: true };
    this.messages = new Map();
    this.replacedIds = new Set();
  }

  publish(patch) {
    Object.assign(this.state, patch);
    this.emit('state', this.state);
  }

  fail(error) {
    this.publish({ error: userError(error) });
  }

  async start(config) {
    if (this.client) return;
    this.publish({ phase: 'connecting', error: '' });
    const database = path.join(this.root, 'database');
    const files = path.join(this.root, 'media');
    await mkdir(database, { recursive: true });
    await mkdir(files, { recursive: true });
    if (!libraryConfigured) {
      const library = getTdjson().replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
      tdl.configure({ tdjson: library, verbosityLevel: 0 });
      libraryConfigured = true;
    }
    const client = tdl.createClient({
      apiId: config.apiId,
      apiHash: config.apiHash,
      databaseDirectory: database,
      filesDirectory: files,
      databaseEncryptionKey: config.key,
      tdlibParameters: {
        use_file_database: true,
        use_chat_info_database: true,
        use_message_database: true,
        use_secret_chats: false,
        device_model: 'Sidecar for Windows',
        application_version: '1.0.0'
      }
    });
    this.client = client;
    client.on('update', update => this.update(client, update).catch(error => {
      if (client === this.client && this.state.phase !== 'signingOut') this.fail(error);
    }));
    client.on('error', error => {
      if (client === this.client && this.state.phase !== 'signingOut') this.fail(error);
    });
  }

  async update(client, update) {
    if (client !== this.client) return;
    if (update._ === 'updateAuthorizationState') {
      await this.authorize(client, update.authorization_state);
      return;
    }
    if (update._ === 'updateConnectionState') {
      const connection = {
        connectionStateReady: 'online', connectionStateWaitingForNetwork: 'offline',
        connectionStateUpdating: 'syncing'
      }[update.state._] || 'connecting';
      if (connection !== this.state.connection) this.publish({ connection });
    }
    if (!this.chatId) return;
    const { message, old_message_id: oldId } = update;
    switch (update._) {
      case 'updateNewMessage':
      case 'updateMessageSendSucceeded':
      case 'updateMessageSendFailed':
        if (message.chat_id !== this.chatId) break;
        if (update._ === 'updateMessageSendSucceeded') {
          const audio = this.messages.get(oldId)?.content.audio?.audio || message.content.audio?.audio;
          if (audio?.local?.path) this.emit('recording-delivered',audio.local.path);
        }
        if (oldId && oldId !== message.id) {
          this.replacedIds.add(oldId);
          this.messages.delete(oldId);
        }
        const fresh = update._ === 'updateNewMessage' && !message.sending_state && !this.messages.has(message.id);
        this.addMessage(message);
        // Bound automatic growth while the dock sits in the tray. Older items
        // remain available from Telegram through the history control.
        if (fresh && this.messages.size > Math.max(160, this.historyBudget || 0) + 40) {
          const newest = [...this.messages.keys()].sort((a,b) => b-a).slice(0, Math.max(160,this.historyBudget || 0));
          this.messages = new Map(newest.map(id => [id,this.messages.get(id)]));
          this.cursor = newest.at(-1);
          this.state.hasMore = true;
        }
        if (this.replacedIds.size > 1024) this.replacedIds.delete(this.replacedIds.values().next().value);
        this.publishItems();
        if (fresh) this.emit('arrival', viewMessage(message));
        break;
      case 'updateMessageContent': {
        if (update.chat_id !== this.chatId) break;
        const existing = this.messages.get(update.message_id);
        if (existing) {
          this.addMessage({ ...existing, content: update.new_content });
          this.publishItems();
        }
        break;
      }
      case 'updateDeleteMessages':
        if (update.chat_id !== this.chatId || update.from_cache) break;
        for (const id of update.message_ids) {
          this.replacedIds.add(id);
          this.messages.delete(id);
        }
        this.publishItems();
        break;
    }
  }

  async authorize(client, auth) {
    const version = (this.authVersion || 0) + 1;
    this.authVersion = version;
    switch (auth._) {
      case 'authorizationStateWaitPhoneNumber':
        this.publish({ phase: 'pair', qr: '', error: '' });
        await client.invoke({ _: 'requestQrCodeAuthentication', other_user_ids: [] });
        break;
      case 'authorizationStateWaitOtherDeviceConfirmation': {
        const qr = await QRCode.toDataURL(auth.link, { width: 240, margin: 3, errorCorrectionLevel: 'M' });
        if (version === this.authVersion && client === this.client) this.publish({ phase: 'pair', qr, error: '' });
        break;
      }
      case 'authorizationStateWaitPassword':
        this.publish({ phase: 'password', qr: '', hint: auth.password_hint || '', error: '' });
        break;
      case 'authorizationStateReady': {
        this.publish({ phase: 'loading', qr: '', error: '' });
        const me = await client.invoke({ _: 'getMe' });
        const chat = await client.invoke({ _: 'createPrivateChat', user_id: me.id, force: true });
        if (version !== this.authVersion || client !== this.client) return;
        this.chatId = chat.id;
        this.publish({ phase: 'ready', account: [me.first_name, me.last_name].filter(Boolean).join(' ') });
        await this.loadMore();
        break;
      }
      case 'authorizationStateLoggingOut':
        this.publish({ phase: 'signingOut', qr: '', error: '', items: [] });
        break;
      case 'authorizationStateClosed':
        this.client = null;
        this.chatId = null;
        this.cursor = 0;
        this.historyBudget = 0;
        this.messages.clear();
        this.replacedIds.clear();
        this.publish({ phase: 'setup', qr: '', items: [], account: '', hasMore: true, connection: 'connecting' });
        break;
    }
  }

  addMessage(message, replace = true) {
    if (!message?.content || this.replacedIds.has(message.id)) return;
    if (replace || !this.messages.has(message.id)) this.messages.set(message.id, message);
  }

  publishItems(patch = {}) {
    const items = [...this.messages.values()]
      .sort((a, b) => b.date - a.date || b.id - a.id)
      .map(viewMessage);
    this.publish({ items, ...patch });
  }

  async loadMore() {
    const client = this.requireChat();
    if (this.loadingHistory || !this.state.hasMore) return;
    this.loadingHistory = true;
    try {
      const cursor = this.cursor || 0;
      const result = await client.invoke({
        _: 'getChatHistory', chat_id: this.chatId, from_message_id: cursor,
        offset: 0, limit: HISTORY_BATCH, only_local: false
      });
      if (client !== this.client || this.state.phase !== 'ready') return;
      const history = result.messages.filter(message => message?.id && (!cursor || message.id < cursor));
      for (const message of history) this.addMessage(message, false);
      this.historyBudget = Math.max(this.historyBudget || 0, this.messages.size);
      if (history.length) this.cursor = history[history.length - 1].id;
      this.publishItems({ hasMore: history.length > 0, error: '' });
    } finally {
      this.loadingHistory = false;
    }
  }

  requireChat() {
    if (!this.client || !this.chatId || this.state.phase !== 'ready') throw new Error('Connect to Telegram first.');
    return this.client;
  }

  async send(content) {
    const client = this.requireChat();
    const message = await client.invoke({ _: 'sendMessage', chat_id: this.chatId, input_message_content: content });
    if (client === this.client && this.state.phase === 'ready') {
      this.addMessage(message, false);
      this.publishItems();
    }
  }

  sendText(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Enter some text first.');
    if (text.length > 4096) throw new Error('Keep the note to 4,096 characters or fewer.');
    return this.send({ _: 'inputMessageText', text: { _: 'formattedText', text, entities: [] } });
  }

  async sendFile(file) {
    const details = await stat(file);
    if (!details.isFile()) throw new Error('Choose a file instead of a folder.');
    if (details.size > MAX_FILE_BYTES) throw new Error('Choose a file of 2 GB or less.');
    await this.send({
      _: 'inputMessageDocument',
      document: { _: 'inputDocument', document: { _: 'inputFileLocal', path: file }, disable_content_type_detection: true }
    });
  }

  attachment(id) {
    this.requireChat();
    const message = this.messages.get(id);
    const view = message && viewMessage(message);
    if (!view?.attachment) throw new Error('That attachment is no longer available.');
    return view.attachment;
  }

  async download(id, forPreview = false) {
    const client = this.requireChat();
    this.attachment(id);
    const message = this.messages.get(id);
    let { file, kind, name } = attachmentOf(message);
    if (forPreview) {
      if (kind !== 'Photo' && !/\.(jpe?g|png|gif|webp|bmp|avif|heic|tiff?)$/i.test(name)) throw Error('This item has no photo preview.');
      if (message.content.photo) {
        const sizes = [...message.content.photo.sizes].sort((a,b) => Math.max(a.width,a.height)-Math.max(b.width,b.height));
        file = (sizes.find(s => Math.max(s.width,s.height) >= 480) || sizes.at(-1)).photo;
      } else if (message.content.document?.thumbnail?.file) {
        file = message.content.document.thumbnail.file;
      } else if ((file.size || file.expected_size) > 16 * 1024 * 1024 && !file.local?.is_downloading_completed) {
        throw Error('Save this large image to view the original.');
      }
    }
    const result = await client.invoke({
      _: 'downloadFile', file_id: file.id, priority: 24, offset: 0, limit: 0, synchronous: true
    });
    if (client !== this.client || this.state.phase !== 'ready') throw new Error('Reconnect to download this file.');
    if (!result.local?.is_downloading_completed || !result.local.path) throw new Error('The download did not complete.');
    return result.local.path;
  }

  async save(id, destination) {
    await copyFile(await this.download(id), destination);
  }

  async signOut() {
    if (!this.client) return;
    await this.client.invoke({ _: 'logOut' });
  }

  async close() {
    await this.client?.close();
  }
}

module.exports = { TelegramDock, userError };
