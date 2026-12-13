const { createHash } = require('node:crypto');
const { existsSync } = require('node:fs');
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

// Windows prefers a matching Start Menu shortcut over the window's relaunch
// icon. Electron's toast activator can leave one pointing at the bare host.
module.exports.repairSourceShortcut = function repairSourceShortcut(app, shell, details) {
  const file = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk');
  if (!existsSync(file)) return;
  try {
    const link = shell.readShortcutLink(file);
    if (link.appUserModelId !== details.appId || !link.toastActivatorClsid ||
        link.target.toLowerCase() !== process.execPath.toLowerCase() || link.args || link.icon) return;

    // Preserve the host, working directory, AppID and toast CLSID so Electron
    // keeps this link on subsequent notification registrations.
    const updated = shell.writeShortcutLink(file, 'update', {
      args: `"${app.getAppPath()}"`,
      icon: details.appIconPath,
      iconIndex: 0,
      description: details.relaunchDisplayName,
    });
    if (!updated) console.warn('Could not update the Windows taskbar shortcut');
  } catch (error) {
    // A locked or unreadable Start Menu link must not prevent startup.
    console.warn('Could not repair the Windows taskbar shortcut', error);
  }
};
