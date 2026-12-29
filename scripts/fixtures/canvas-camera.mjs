/** Wait out the delayed recenter of newly added cards before applying a
 * test camera. A restored project may already be centered. */
export async function waitForInitialCamera(page) {
  const tracker = await page.evaluateHandle(() => ({ previous: '', since: performance.now() }));
  try {
    await page.waitForFunction(tracker => {
      const canvas = document.querySelector('.react-flow');
      const camera = JSON.stringify(window.__rf.getViewport());
      const now = performance.now();
      if (!canvas || canvas.hasAttribute('data-reading-zoom-pending') || camera !== tracker.previous) {
        tracker.since = now;
        tracker.previous = camera;
      }
      return now - tracker.since >= 180;
    }, tracker);
  } finally { await tracker.dispose(); }
}

// Set the sample's camera only after the initial fit. The requested viewport
// may equal the default one, in which case setting it earlier has no effect.
export async function setInitialCamera(page, viewport) {
  await waitForInitialCamera(page);
  await page.evaluate(view => window.__rf.setViewport(view, { duration: 0 }), viewport);
  await page.waitForFunction(view => {
    const flow = document.querySelector('.react-flow');
    const actual = window.__rf.getViewport();
    return flow && !flow.hasAttribute('data-reading-zoom-pending')
      && Object.keys(view).every(key => Math.abs(view[key] - actual[key]) < .001);
  }, viewport);
}
