const { createHash } = require('node:crypto');
const path = require('node:path');

module.exports = function configureWindowsTaskbar(app, root, installedId) {
  let appId = installedId;
  let relaunchCommand = `"${process.execPath}"`;
  if (!app.isPackaged) {
    // A source pin belongs to its checkout. The Electron executable alone
    // would reopen the default app instead of this checkout's entry.
    const checkout = createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 16);
    appId += `.Source.${checkout}`;
    relaunchCommand += ` "${app.getAppPath()}"`;
  }
  app.setAppUserModelId(appId);
  return {
    appId,
    appIconPath: path.join(root, app.isPackaged ? 'dist' : 'public', 'favicon.ico'),
    relaunchCommand,
  };
};
