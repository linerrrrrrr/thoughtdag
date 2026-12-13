const { BrowserWindow, screen } = require('electron');
const path = require('node:path');

function boundsAt(point, contentHeight) {
  const area = screen.getDisplayNearestPoint(point).workArea;
  const gap = Math.min(16, Math.floor(Math.min(area.width, area.height) / 4));
  const width = Math.min(400, area.width - gap * 2);
  const height = Math.min(560, area.height - gap * 2, Math.ceil(contentHeight));
  return { width, height, x: area.x + area.width - width - gap, y: area.y + area.height - height - gap };
}

// One reminder per live canvas window. Only the canvas owns the queue and
// decides whether a reply still applies to a running request.
module.exports = function attachWaitingPopup(owner, showWindow, closing) {
  const page = owner.webContents;
  let pending = null;
  let handled = null;
  let popup = null;
  let ready = false;
  let timeout;
  let flashing = false;

  function inBackground() {
    return !owner.isDestroyed() && !closing() && (!owner.isFocused() || !owner.isVisible() || owner.isMinimized());
  }

  function stopAlert() {
    clearTimeout(timeout);
    if (flashing && !owner.isDestroyed()) owner.flashFrame(false);
    flashing = false;
  }

  function dispose() {
    stopAlert();
    const previous = popup;
    popup = null;
    ready = false;
    if (previous && !previous.isDestroyed()) previous.destroy();
  }

  function reset() {
    pending = null;
    handled = null;
    dispose();
  }

  function forward(action) {
    if (!pending || pending.token === handled || action?.token !== pending.token || closing() || page.isDestroyed()) return;
    if (!['open', 'dismiss', 'draft', 'answer'].includes(action.type)) return;
    if (action.type !== 'draft') handled = action.token;
    page.send('waiting:action', action);
    if (action.type === 'open') {
      dispose();
      showWindow();
    }
  }

  function flash() {
    if (pending && pending.token !== handled && inBackground() && !flashing) {
      owner.flashFrame(true);
      flashing = true;
    }
  }

  function createPopup() {
    const url = new URL('/', page.getURL()).href;
    const notice = new BrowserWindow({
      ...boundsAt(screen.getCursorScreenPoint(), 240),
      show: false, frame: false, alwaysOnTop: true, skipTaskbar: true,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      backgroundColor: pending.theme === 'dark' ? '#171B22' : '#F4F5F7',
      webPreferences: {
        preload: path.join(__dirname, 'waiting-preload.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true,
        // The first measurement must arrive while the window is still hidden.
        backgroundThrottling: false,
      },
    });
    popup = notice;
    const contents = notice.webContents;
    if (process.platform === 'darwin') notice.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    else notice.setMenu(null);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', event => event.preventDefault());
    contents.on('will-redirect', event => event.preventDefault());

    let point;
    let height = 0;
    function position() {
      if (notice === popup && point) notice.setBounds(boundsAt(point, height));
    }
    screen.on('display-removed', position);
    screen.on('display-metrics-changed', position);
    notice.on('closed', () => {
      screen.off('display-removed', position);
      screen.off('display-metrics-changed', position);
      if (notice === popup) dispose();
    });
    notice.on('close', () => {
      if (notice === popup && notice.isVisible() && pending) forward({ type: 'dismiss', token: pending.token });
    });

    const trusted = event => notice === popup && event.senderFrame === contents.mainFrame &&
      event.senderFrame.url === url && pending && pending.token !== handled;
    contents.ipc.on('waiting:ready', event => {
      if (!trusted(event)) return;
      ready = true;
      contents.send('waiting:request', pending);
    });
    contents.ipc.on('waiting:resize', (event, token, size) => {
      if (!trusted(event) || token !== pending.token || !Number.isFinite(size) || size <= 0 || !inBackground()) return;
      try {
        stopAlert();
        if (!notice.isVisible()) point = screen.getCursorScreenPoint();
        height = size;
        position();
        if (!notice.isVisible()) notice.showInactive();
      } catch { failed(); }
    });
    contents.ipc.on('waiting:action', (event, action) => {
      if (trusted(event) && notice.isVisible()) forward(action);
    });

    function failed() {
      if (notice !== popup) return;
      dispose();
      flash();
    }
    contents.once('render-process-gone', failed);
    notice.loadURL(url).catch(failed);
  }

  function showIfNeeded() {
    if (!pending || pending.token === handled || !inBackground() || popup) return;
    try {
      createPopup();
      timeout = setTimeout(flash, 10_000);
    } catch {
      dispose();
      flash();
    }
  }

  page.ipc.on('waiting:set', (event, next) => {
    if (event.senderFrame !== page.mainFrame || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(event.senderFrame.url)) return;
    if (next === null) return reset();
    if (typeof next?.token !== 'string' || !next.token || typeof next.request?.id !== 'string') return;
    if (pending?.token !== next.token) {
      handled = null;
      stopAlert();
      // Never show the previous question while the next one is being measured.
      if (popup) {
        popup.hide();
        timeout = setTimeout(flash, 10_000);
      }
    }
    pending = next;
    if (ready && pending.token !== handled) popup.webContents.send('waiting:request', pending);
    showIfNeeded();
  });
  owner.on('blur', showIfNeeded);
  owner.on('minimize', showIfNeeded);
  owner.on('hide', showIfNeeded);
  owner.on('focus', () => {
    if (pending && popup?.isVisible()) forward({ type: 'dismiss', token: pending.token });
    dispose();
  });
  page.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) reset();
  });
  page.on('render-process-gone', reset);
  owner.on('closed', reset);
};
