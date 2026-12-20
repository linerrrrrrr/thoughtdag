import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { withInteractionApp } from './fixtures/interaction-app.mjs';
import { measureCanvasPanEdit } from './measure-canvas-pan-edit.mjs';

const output = 'local-tests/canvas-alignment';
const source = '.react-flow__node[data-id="pan-edit-0-0"]';
const target = '.react-flow__node[data-id="pan-edit-0-1"]';
const editor = `${source} [data-canvas-question-editor]`;
const p95 = values => values.toSorted((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const samples = [];

await withInteractionApp(async (page, settle) => {
  await measureCanvasPanEdit(page);
  const unchanged = await page.evaluate(() => {
    const graph = window.__store.getState();
    return { nodes: graph.nodes.length, edges: graph.edges.length, position: graph.nodes[0].position, width: graph.nodes[0].width };
  });
  assert.equal(unchanged.nodes, 288);
  assert.equal(unchanged.edges, 276);
  const idleFrameMs = await page.evaluate(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    let previous = await frame();
    const times = [];
    for (let i = 0; i < 24; i++) {
      const now = await frame(); times.push(now - previous); previous = now;
    }
    return times.toSorted((a, b) => a - b)[12];
  });
  for (let run = 0; run <= 7; run++) for (const gesture of ['move', 'resize']) {
    for (const assisted of run % 2 ? [true, false] : [false, true]) {
      await page.evaluate(async source => {
        window.__store.getState().setSelectedNodeId('pan-edit-0-0');
        window.__canvasEditing.getState().reset();
        await window.__rf.setViewport({ x: 140, y: 150, zoom: 1 }, { duration: 0 });
        document.querySelector(source)?.focus();
      }, source);
      await settle();
      const visibleNodes = await page.locator('.react-flow__node').evaluateAll(nodes => nodes.filter(node => {
        const box = node.getBoundingClientRect();
        return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
      }).length);
      const contour = gesture === 'move' ? `${source} .drag-handle` : `${source} [data-node-resize][data-resize-edge="right"]`;
      const handle = page.locator(contour).first();
      const box = await handle.boundingBox();
      let at, owns;
      for (const [x, y] of gesture === 'move' ? [[.6, .6], [.4, .5], [.7, .5]] : [[.5, .72], [.5, .26], [.5, .65]]) {
        at = { x: box.x + box.width * x, y: box.y + box.height * y };
        await page.mouse.move(at.x, at.y); await settle();
        owns = await handle.evaluate((el, { x, y }) => {
          const hit = document.elementFromPoint(x, y);
          return el.contains(hit) && (el.hasAttribute('data-resize-edge') || !hit.closest('.nodrag'));
        }, at);
        if (owns) break;
      }
      assert.equal(owns, true, `${gesture} must start on its painted handle`);
      await page.mouse.down();
      await page.mouse.move(at.x + 18, at.y, { steps: 3 }); await settle();
      const current = await page.locator(source).boundingBox(), reference = await page.locator(target).boundingBox();
      const captureAt = at.x + 18 + reference.x - current.x - current.width - 4;
      await page.mouse.move(captureAt, at.y); await settle();
      const nearTarget = await page.locator(source).boundingBox();
      const gap = reference.x - nearTarget.x - nearTarget.width;
      assert.ok(gap >= 3 && gap <= 5, `${gesture} starts 4 client pixels from a reference; measured ${gap}`);
      await page.evaluate(() => {
        window.alignmentSample = {};
        let frame, last;
        const intervals = [];
        const measure = now => { if (last !== undefined) intervals.push(now - last); last = now; frame = requestAnimationFrame(measure); };
        const observer = new MutationObserver(() => {
          if (!document.querySelector('[data-alignment-axis="x"]')) return;
          window.alignmentSample.visibleAt = performance.now();
          observer.disconnect();
        });
        window.addEventListener('keydown', event => {
          if (event.key === 'Control') window.alignmentSample.keyAt = event.timeStamp;
        }, { once: true, capture: true });
        observer.observe(document.querySelector('.react-flow__viewport-portal'), { childList: true, subtree: true });
        window.beginAlignmentFrames = () => { frame = requestAnimationFrame(measure); };
        window.endAlignmentFrames = () => { cancelAnimationFrame(frame); observer.disconnect(); return intervals; };
        window.addEventListener('pointerup', () => {
          const start = performance.now();
          requestAnimationFrame(() => requestAnimationFrame(() => { window.alignmentSample.releaseMs = performance.now() - start; }));
        }, { once: true, capture: true });
      });
      if (assisted) {
        await page.keyboard.down('Control');
        await page.waitForFunction(() => window.alignmentSample.visibleAt !== undefined && window.alignmentSample.keyAt !== undefined);
      }
      await page.evaluate(() => window.beginAlignmentFrames());
      await page.mouse.move(captureAt + 18, at.y, { steps: 18 });
      await page.mouse.move(captureAt - 9, at.y, { steps: 18 });
      const frames = await page.evaluate(() => window.endAlignmentFrames());
      if (assisted) await page.keyboard.up('Control');
      await page.mouse.up(); await settle();
      await page.waitForFunction(() => window.alignmentSample.releaseMs !== undefined);
      const timing = await page.evaluate(() => {
        const { visibleAt, keyAt, releaseMs } = window.alignmentSample;
        return { releaseMs, captureMs: visibleAt !== undefined ? visibleAt - keyAt : undefined };
      });
      assert.ok(frames.length >= 12, 'The drag must include painted motion frames');
      await page.evaluate(() => { performance.mark('alignment-return'); window.__store.getState().undo(); });
      await page.locator(editor).evaluate(el => {
        el.addEventListener('input', event => {
          if (!event.isTrusted) throw Error('Expected trusted input after undo');
          requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('alignment-edit')));
        }, { once: true });
      });
      await page.locator(editor).click(); await page.keyboard.press('x');
      const marker = await page.waitForFunction(() => {
        const edit = performance.getEntriesByName('alignment-edit').at(-1);
        const undo = performance.getEntriesByName('alignment-return').at(-1);
        return edit && edit.startTime > undo.startTime && edit.startTime - undo.startTime;
      });
      const resumeMs = await marker.jsonValue(); await marker.dispose();
      const currentNode = await page.evaluate(() => window.__store.getState().nodes[0]);
      assert.deepEqual(currentNode.position, unchanged.position);
      assert.equal(currentNode.width, unchanged.width);
      await page.locator(editor).press('Escape');
      if (run) samples.push({ run, gesture, assisted, visibleNodes, idleFrameMs, frameP95Ms: p95(frames), frames: frames.length,
        slowFrames: frames.filter(ms => ms > 2 * idleFrameMs + .1).length, resumeMs, ...timing });
    }
  }
}, undefined, { viewport: { width: 1680, height: 1000 } });

const summary = ['move', 'resize'].flatMap(gesture => [false, true].map(assisted => {
  const cases = samples.filter(sample => sample.gesture === gesture && sample.assisted === assisted);
  return { gesture, assisted, frameP95Ms: median(cases.map(item => item.frameP95Ms)), releaseMs: median(cases.map(item => item.releaseMs)),
    slowFrames: median(cases.map(item => item.slowFrames)), resumeMs: median(cases.map(item => item.resumeMs)),
    captureMs: assisted ? median(cases.map(item => item.captureMs)) : undefined };
}));
await mkdir(output, { recursive: true });
await writeFile(`${output}/gesture-perf.json`, JSON.stringify({ nodes: 288, edges: 276, selectionSize: 1, zoom: 1,
  viewport: { width: 1680, height: 1000 }, samples, summary }, null, 2) + '\n');
console.table(summary);
