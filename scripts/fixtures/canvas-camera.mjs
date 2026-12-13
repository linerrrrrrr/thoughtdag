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
