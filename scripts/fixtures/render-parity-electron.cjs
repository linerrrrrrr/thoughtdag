// Run the checkout's real desktop main, preload and local server. This isolated
// test process must never claim the user's thoughtdag:// protocol association.
const { app } = require('electron');
app.setAsDefaultProtocolClient = () => false;
app.on('browser-window-created', (_event, window) => {
  window.setFocusable(false);
  window.webContents.setBackgroundThrottling(false);
  window.on('show', () => window.hide());
});
require('../../desktop/main.js');
