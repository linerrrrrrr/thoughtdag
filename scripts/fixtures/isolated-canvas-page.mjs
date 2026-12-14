// Canvas fixtures may replace the entire graph. Never let a test connect to the
// host database, even when APP_URL points at a normal development server.
export async function newIsolatedCanvasPage(context) {
  const reason = 'Canvas test stopped. Local disk storage is blocked. Point APP_URL at a separate Vite server started with --mode test.';
  const stop = () => {
    console.error(reason);
    return context.close({ reason });
  };
  await context.route('**/__thoughtdag_storage**', async route => {
    // The normal host-version probe needs a missing endpoint to select IndexedDB.
    await route.fulfill({ status: 404, body: '' });
    if (route.request().method() !== 'GET') await stop();
  });
  context.on('console', message => {
    // A disk-required build reports this before importing the app or its stores.
    if (message.type() === 'error' && message.text().startsWith('[thoughtdag] local storage could not be opened:')) {
      void stop();
    }
  });
  return context.newPage();
}
