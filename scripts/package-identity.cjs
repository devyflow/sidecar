const fs = require('node:fs/promises');
const path = require('node:path');
const { readAppIdentity } = require('../app-identity.cjs');

module.exports = async function packageIdentity(context) {
  const identity = await readAppIdentity(context.packager.projectDir);
  if (!identity) return; // Unconfigured public builds use first-run setup.
  await fs.writeFile(path.join(context.appOutDir, 'resources', 'telegram-app.json'), JSON.stringify(identity));
};
