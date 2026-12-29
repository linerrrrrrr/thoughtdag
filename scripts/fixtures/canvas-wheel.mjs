import assert from 'node:assert/strict';

/** Sample in the page. Wheel events, frames and the reading-scale delay use
 * different clocks. A settle and a new gesture can fall between two paints. */
export async function sampleCanvasWheel(page, delta, createReader, selectors) {
  const reader = await page.evaluateHandle(createReader, selectors);
  let probe;
  try {
    probe = await reader.evaluateHandle(read => {
      const flow = document.querySelector('.react-flow');
      const state = { frames: [], wheels: [] };
      const pending = () => flow.hasAttribute('data-reading-zoom-pending');
      let gesture = -1;
      const measure = () => {
        state.frames.push({ ...read(), gesture, step: state.wheels.length, pending: pending(), time: performance.now() });
        state.id = requestAnimationFrame(measure);
      };
      const onWheel = event => {
        if (!event.ctrlKey) return;
        const time = performance.now();
        if (!pending()) gesture = state.wheels.length;
        state.wheels.push({ time, start: gesture === state.wheels.length ? read() : null });
      };
      window.addEventListener('wheel', onWheel, { capture: true, passive: true });
      state.stop = () => {
        window.removeEventListener('wheel', onWheel, true);
        cancelAnimationFrame(state.id);
      };
      measure();
      return state;
    });
    await page.keyboard.down('Control');
    try {
      // Wait for each real wheel step to reach a paint. The automation
      // protocol can otherwise coalesce or outrun frames on a busy renderer.
      for (let step = 1; step <= 4; step++) {
        await page.mouse.wheel(0, delta);
        await page.waitForFunction(({ probe, step }) =>
          probe.frames.some(frame => frame.step === step && frame.pending), { probe, step });
      }
    } finally { await page.keyboard.up('Control'); }
    await page.waitForFunction(p => {
      const last = p.frames.at(-1), moving = p.frames.findLast(frame => frame.pending);
      return moving && !last.pending && moving.zoom === last.zoom && last.time - moving.time >= 180;
    }, probe);
    const result = await probe.evaluate(({ frames, wheels }) => ({ frames, wheels }));
    const { frames, wheels } = result;
    assert.ok(wheels[0]?.start, 'Wheel sampling must start with a settled camera');
    assert.ok(new Set(frames.filter(frame => frame.pending).map(frame => frame.zoom)).size >= 3, 'Missing wheel steps');
    for (let i = 1; i < wheels.length; i++) {
      const elapsed = wheels[i].time - wheels[i - 1].time;
      if (wheels[i].start) assert.ok(elapsed >= 135, 'Reading reflow between wheel steps only ' + elapsed.toFixed(1) + 'ms apart');
    }
    return result;
  } catch (error) {
    if (probe) {
      const trace = await probe.evaluate(p => ({
        events: p.wheels.map(wheel => Math.round(wheel.time)),
        paints: p.frames.filter((f, i, all) => !i || f.pending !== all[i - 1].pending || f.step !== all[i - 1].step || f.zoom !== all[i - 1].zoom)
          .map(f => [Math.round(f.time), f.step, f.pending, f.zoom]),
      })).catch(() => null);
      console.error('Canvas wheel events and paints', trace);
    }
    throw error;
  } finally {
    if (probe) {
      await probe.evaluate(p => p.stop());
      await probe.dispose();
    }
    await reader.dispose();
  }
}
