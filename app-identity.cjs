const fs = require('node:fs/promises');
const path = require('node:path');

async function readAppIdentity(directory, packaged = false) {
  const env = process.env;
  let data;
  if (!packaged && (env.SIDECAR_TELEGRAM_API_ID || env.SIDECAR_TELEGRAM_API_HASH)) {
    data = { apiId: env.SIDECAR_TELEGRAM_API_ID, apiHash: env.SIDECAR_TELEGRAM_API_HASH };
  } else {
    const filename = packaged ? 'telegram-app.json' : 'telegram-app.local.json';
    let raw;
    try { raw = await fs.readFile(path.join(directory, filename), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { throw Error('The Sidecar Telegram app configuration is invalid JSON.'); }
  }
  const id = String(data?.apiId ?? '').trim();
  const apiId = Number(id);
  const apiHash = String(data?.apiHash ?? '').trim();
  if (!/^\d+$/.test(id) || !Number.isInteger(apiId) || apiId < 1 || apiId > 2147483647 || !/^[a-f\d]{32}$/i.test(apiHash)) {
    throw Error('The publisher must configure a valid Telegram API ID and hash for Sidecar.');
  }
  return { apiId, apiHash };
}

module.exports = { readAppIdentity };
