import assert from 'node:assert/strict';

/** Observe intermediate camera states, including the microtask before the next
 * animation frame. Waiting for the editor to catch up would hide the regression. */
export async function measureOfficeCanvasMotion(page, attachmentId) {
  // Establish the starting position once. No geometry waits are allowed after
  // a gesture begins: every intermediate camera state belongs in the trace.
  await page.waitForFunction(id => {
    const host = document.querySelector(`[data-office-document="${id}"][data-office-ready="true"] [data-office-host]`);
    const root = document.querySelector(`[data-office-frame="${id}"]`);
    if (!host || !root || root.hidden) return false;
    const h = host.getBoundingClientRect(), f = root.getBoundingClientRect();
    return Math.max(Math.abs(h.left - f.left), Math.abs(h.top - f.top),
      Math.abs(h.width - f.width), Math.abs(h.height - f.height)) < 2;
  }, attachmentId);
  await page.evaluate(id => {
    const viewport = document.querySelector('.react-flow__viewport');
    const root = document.querySelector(`[data-office-frame="${id}"]`);
    const iframe = root?.querySelector('iframe');
    if (!viewport || !root || !iframe) throw new Error('An open canvas document is required');
    let frame = 0;
    const samples = [];
    const record = source => {
      const host = document.querySelector(`[data-office-document="${id}"][data-office-ready="true"] [data-office-host]`);
      const h = host?.getBoundingClientRect(), f = root.getBoundingClientRect();
      const visible = !!h && h.width > 0 && h.height > 0 && !root.hidden
        && getComputedStyle(root).visibility !== 'hidden' && f.width > 0 && f.height > 0;
      samples.push({ phase: window.__officeMotion.phase, source,
        camera: viewport.style.transform, visible,
        sameFrame: iframe.isConnected && root.querySelector('iframe') === iframe,
        delta: h ? Math.max(Math.abs(h.left - f.left), Math.abs(h.top - f.top),
          Math.abs(h.width - f.width), Math.abs(h.height - f.height)) : null,
        host: h ? [h.left, h.top, h.width, h.height] : null,
        editor: [f.left, f.top, f.width, f.height] });
    };
    const tick = () => { record('animation-frame'); frame = requestAnimationFrame(tick); };
    const changes = new MutationObserver(() => record('camera-change'));
    changes.observe(viewport, { attributes: true, attributeFilter: ['style'] });
    window.__officeMotion = { phase: 'initial', samples, stop() {
      cancelAnimationFrame(frame); changes.disconnect(); record('final');
      return samples;
    } };
    record('initial');
    frame = requestAnimationFrame(tick);
  }, attachmentId);

  const phase = name => page.evaluate(value => { window.__officeMotion.phase = value; }, name);
  const nextFrame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  const backgroundPoint = async () => {
    const point = await page.evaluate(() => {
      const box = document.querySelector('.react-flow').getBoundingClientRect();
      for (const horizontal of [.88, .78, .65, .5]) for (const vertical of [.5, .65, .8, .3]) {
        const x = box.left + box.width * horizontal, y = box.top + box.height * vertical;
        if (document.elementFromPoint(x, y)?.matches('.react-flow__pane')) return { x, y };
      }
      return null;
    });
    assert.ok(point, 'A real canvas background target must remain available for navigation');
    return point;
  };
  let samples;
  try {
    await phase('wheel');
    const point = await backgroundPoint();
    await page.mouse.move(point.x, point.y);
    await page.keyboard.down('Control');
    try {
      for (const delta of [45, 45, 45, -45, -45, -45]) {
        await page.mouse.wheel(0, delta);
        await nextFrame();
      }
    } finally { await page.keyboard.up('Control'); }

    await phase('pan');
    const start = await backgroundPoint();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down({ button: 'middle' });
    try {
      for (let step = 1; step <= 12; step++) {
        await page.mouse.move(start.x - step * 6, start.y + Math.sin(step / 12 * Math.PI) * 30);
        await nextFrame();
      }
    } finally { await page.mouse.up({ button: 'middle' }); }

    await phase('animation');
    await page.evaluate(async () => {
      const before = window.__rf.getViewport();
      await window.__rf.setViewport({ x: before.x + 45, y: before.y + 25, zoom: before.zoom * .78 }, { duration: 300 });
      await window.__rf.setViewport(before, { duration: 300 });
    });
    await nextFrame();
  } finally {
    samples = await page.evaluate(() => {
      const samples = window.__officeMotion.stop();
      delete window.__officeMotion;
      return samples;
    });
  }
  const phases = Object.fromEntries(['wheel', 'pan', 'animation'].map(name => {
    const items = samples.filter(sample => sample.phase === name);
    return [name, { samples: items.length, cameras: new Set(items.map(item => item.camera)).size,
      maxDelta: Math.max(0, ...items.map(item => item.delta ?? Infinity)) }];
  }));
  return { phases, samples: samples.length, maxDelta: Math.max(...samples.map(sample => sample.delta ?? Infinity)),
    invisible: samples.filter(sample => !sample.visible).length,
    replacedFrames: samples.filter(sample => !sample.sameFrame).length,
    worst: [...samples].sort((a, b) => (b.delta ?? Infinity) - (a.delta ?? Infinity)).slice(0, 5), trace: samples };
}

export function assertOfficeCanvasMotion(result, statePreservingMove) {
  for (const [phase, sample] of Object.entries(result.phases)) {
    assert.ok(sample.cameras >= 4, `${phase} must exercise several intermediate camera positions`);
  }
  assert.equal(result.replacedFrames, 0, 'Navigating the canvas cannot replace or disconnect the live editor');
  assert.equal(result.invisible, 0, 'The open document remains visible throughout canvas navigation');
  if (statePreservingMove) assert.ok(result.maxDelta <= 2,
    `The document must follow its host in every sampled camera state, not just after motion (max error ${result.maxDelta}px)`);
}
