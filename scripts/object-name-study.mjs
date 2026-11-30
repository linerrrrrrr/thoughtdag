import assert from 'node:assert/strict';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const hash = data => createHash('sha256').update(data).digest('hex');
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const jsonText = value => JSON.stringify(value, null, 2) + '\n';
const writeJson = (file, value) => writeFile(file, jsonText(value), { flag: 'wx' });

function candidateIds(names, target) {
  const ids = Object.keys(names);
  assert.ok(ids.length === 6 && ids.includes(target), 'Register one target and five neighbors');
  for (const id of ids) {
    assert.match(id, /^[a-z][a-z0-9_-]*$/i);
    assert.ok(typeof names[id] === 'string' && names[id].trim() === names[id] && names[id].length);
  }
  assert.equal(new Set(Object.values(names)).size, ids.length, 'Candidate names must be distinct');
  return ids;
}

// A fresh permutation for each evaluator. Repeated forms also change the correct position.
function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; --i) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

async function snapshot(page, target, context, targetName) {
  context ??= target;
  await page.mouse.move(1, 1);
  await target.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const box = await target.boundingBox();
  const around = await context.boundingBox();
  const view = page.viewportSize();
  assert.ok(box && around && box.width > 0 && box.height > 0, 'Missing visual boundary');
  // A line occupies the ink of its route. A rectangular outline would also
  // surround labels and empty space. Sample only the segments visible on top.
  const route = await target.evaluate(el => {
    const path = el.matches('[data-graph-edge]') && el.querySelector('.react-flow__edge-path');
    if (!path) return null;
    const ctm = path.getScreenCTM(), length = path.getTotalLength(), runs = [];
    const steps = Math.max(2,Math.ceil(length * Math.hypot(ctm.a,ctm.b) / 2));
    let run;
    for (let i = 0; i <= steps; i++) {
      const p = path.getPointAtLength(length * i / steps).matrixTransform(ctm);
      if (!el.contains(el.ownerDocument.elementFromPoint(p.x,p.y))) { run = undefined; continue; }
      if (!run) { run = []; runs.push(run); }
      run.push({x:p.x,y:p.y});
    }
    return runs.filter(segment => segment.length > 1);
  });
  assert.equal(route ? route.length > 0 : await target.evaluate(el => {
    const r = el.getBoundingClientRect();
    return [0.1, 0.5, 0.9].some(fx => [0.1, 0.5, 0.9].some(fy =>
      el.contains(el.ownerDocument.elementFromPoint(r.left + fx * r.width, r.top + fy * r.height))));
  }), true, 'The candidate is covered by another surface');
  assert.equal(await page.locator('[data-workbench-pick-surface],[data-workbench-outline],.pi-details:visible').count(), 0,
    'Capture the product without inspector annotations');
  for (const label of await page.getByText(targetName, { exact: false }).all()) {
    assert.ok(!(await label.isVisible()), 'The product visibly prints the tested name in this scene');
  }
  // Keep the surrounding controls legible when inspecting a small part.
  const width = Math.min(view.width, Math.max(540, Math.ceil(around.width + 84)));
  const height = Math.min(view.height, Math.max(310, Math.ceil(around.height + 100)));
  const x = Math.round(Math.max(0, Math.min(view.width - width, around.x + (around.width - width) / 2)));
  const y = Math.round(Math.max(0, Math.min(view.height - height, around.y + (around.height - height) / 2)));
  const clip = { x, y, width, height };
  assert.ok(box.x >= x - 1 && box.y >= y - 1 && box.x + box.width <= x + width + 1 &&
    box.y + box.height <= y + height + 1, 'Candidate boundary is clipped');
  const png = await page.screenshot({ animations: 'disabled' });
  return { png: png.toString('base64'), box, clip, ...(route ? {route} : {}) };
}

// Only final pixels leave the renderer. No DOM, CSS selectors or object IDs reach the evaluator.
async function render(renderer, shots) {
  const png = await renderer.evaluate(async ({ shots, letters }) => {
    const many = shots.length > 1;
    const columns = many ? 2 : 1;
    const cellWidth = many ? 548 : 720, cellHeight = many ? 350 : 420;
    const canvas = document.createElement('canvas');
    canvas.width = columns * cellWidth;
    canvas.height = Math.ceil(shots.length / columns) * cellHeight;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f3f4f6';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const [i, { png, box, clip, route }] of shots.entries()) {
      const img = new Image();
      img.src = 'data:image/png;base64,' + png;
      await img.decode();
      const left = i % columns * cellWidth, top = Math.floor(i / columns) * cellHeight;
      const head = many ? 30 : 0, pad = 8;
      const scale = Math.min((cellWidth - 2 * pad) / clip.width, (cellHeight - head - 2 * pad) / clip.height);
      const x = left + (cellWidth - clip.width * scale) / 2;
      const y = top + head + (cellHeight - head - clip.height * scale) / 2;
      if (many) {
        ctx.fillStyle = '#172437';
        ctx.font = 'bold 22px sans-serif';
        ctx.fillText(letters[i], left + pad, top + 23);
      }
      ctx.drawImage(img, clip.x, clip.y, clip.width, clip.height, x, y, clip.width * scale, clip.height * scale);
      ctx.strokeStyle = '#ff3038';
      ctx.lineWidth = 3;
      if (route) {
        for (const points of route) {
          ctx.beginPath();
          ctx.moveTo(x + (points[0].x - clip.x)*scale,y + (points[0].y - clip.y)*scale);
          for (const point of points.slice(1)) {
            ctx.lineTo(x + (point.x - clip.x)*scale,y + (point.y - clip.y)*scale);
          }
          ctx.stroke();
        }
      } else {
        ctx.strokeRect(x + (box.x - clip.x) * scale + 1.5, y + (box.y - clip.y) * scale + 1.5,
          box.width * scale - 3, box.height * scale - 3);
      }
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }, { shots, letters });
  return Buffer.from(png, 'base64');
}

async function generate(caseFile, destination) {
  const spec = await readJson(caseFile);
  const ids = candidateIds(spec.names, spec.target);
  assert.ok(spec.states.length >= 2, 'Use at least two distinct UI states');
  assert.equal(new Set(spec.states.map(state => JSON.stringify(state))).size, spec.states.length);
  const { capture } = await import(pathToFileURL(resolve(dirname(caseFile), spec.capture)).href);
  const executablePath = process.env.CHROME_PATH ?? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
  const out = resolve(destination);
  assert.ok(!existsSync(out), 'Choose a new output directory');
  const browser = await chromium.launch({ executablePath });
  let stage;
  try {
    await mkdir(dirname(out), { recursive: true });
    stage = await mkdtemp(join(dirname(out), '.preparing-name-study-'));
    const blind = join(stage, 'blind'), scoring = join(stage, 'private');
    await mkdir(blind);
    await mkdir(scoring);
    const key = [], captures = [];
    const renderer = await browser.newPage();
    for (const state of spec.states) {
      const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 880 },
        reducedMotion: 'reduce', deviceScaleFactor: 1 });
      const base = process.env.STORYBOOK_URL ?? 'http://127.0.0.1:6007';
      // Keep the photographed UI stable when Storybook's dev server updates
      // during a run. The story's own application channels still operate.
      await context.routeWebSocket(url => url.host === new URL(base).host && url.pathname === '/' && url.searchParams.has('token'), () => {});
      const page = await context.newPage();
      // The case supplies real locators. Keep browser pixels and rectangles in the runner.
      const pixels = new Map();
      const handles = await capture(page, base, state, async (target, around) => {
        const handle = Symbol();
        pixels.set(handle, await snapshot(page, target, around, spec.names[spec.target]));
        return handle;
      }, ids);
      const url = page.url(), viewport = page.viewportSize();
      await context.close();
      assert.deepEqual(Object.keys(handles).sort(), [...ids].sort(), 'Both states need the same six candidates');
      assert.equal(new Set(Object.values(handles)).size, ids.length, 'A screenshot handle was reused');
      const shots = {}, originals = {}, distinct = new Set();
      const sceneDir = 'scene-' + (captures.length + 1);
      await mkdir(join(scoring, sceneDir));
      for (const id of ids) {
        const shot = pixels.get(handles[id]);
        assert.ok(shot, 'Use the snapshot of a real product element: ' + id);
        shots[id] = shot;
        const data = Buffer.from(shot.png, 'base64'), digest = hash(data);
        distinct.add(digest + JSON.stringify(shot.box));
        const file = sceneDir + '/' + id + '.png';
        await writeFile(join(scoring, file), data, { flag: 'wx' });
        originals[id] = { file, sha256: digest, box: shot.box, clip: shot.clip, ...(shot.route ? {route:shot.route} : {}) };
      }
      assert.equal(distinct.size, ids.length, 'Two options have identical pixels and boundaries');
      captures.push({ state, url, viewport, originals });
      for (const direction of ['forward', 'reverse']) {
        let previousPosition = -1;
        for (let repeat = 0; repeat < 2; repeat++) {
          let order;
          do { order = shuffle(ids); } while (order.indexOf(spec.target) === previousPosition);
          previousPosition = order.indexOf(spec.target);
          const question = randomUUID();
          const dir = join(blind, question);
          await mkdir(dir);
          const forward = direction === 'forward';
          const prompt = shots[spec.target].route
            ? (forward ? '哪一幅图用红色标出了「' + spec.names[spec.target] + '」？' : '哪个名称准确指代图中用红色标出的对象？')
            : (forward ? '哪个红框完整圈出了「' + spec.names[spec.target] + '」？' : '哪一个名称准确指代红框圈出的完整对象？');
          const task = { question, prompt, image: 'figure.png',
            choices: order.map((id, i) => forward ? letters[i] : letters[i] + '. ' + spec.names[id]),
            instructions: '只看本题题面。请选择一个字母，无法区分时填 ?。',
            response: { answers: [{ question, choice: '' }] } };
          const images = forward ? order.map(id => shots[id]) : [shots[spec.target]];
          const image = await render(renderer, images);
          await writeFile(join(dir, task.image), image);
          await writeJson(join(dir, 'task.json'), task);
          key.push({ question, state, direction, order, correct: letters[previousPosition],
            taskHash: hash(jsonText(task)), imageHash: hash(image) });
        }
      }
    }
    await writeJson(join(scoring, 'key.json'), { version: 2, target: spec.target, names: spec.names, captures, questions: key });
    await rename(stage, out);
    stage = undefined;
    console.log('盲题已保存到 ' + join(out, 'blind') + '（' + key.length + ' 个独立题包）。每位评测者只接收其分配的题包。');
  } finally {
    await browser.close();
    if (stage) await rm(stage, { recursive: true, force: true });
  }
}

async function verifyKey(key, keyFile) {
  assert.ok(key.version === undefined || key.version === 2, 'Unknown study format');
  assert.equal(key.version === 2, Object.hasOwn(key, 'captures'), 'Missing or inconsistent study version');
  const ids = candidateIds(key.names, key.target).sort();
  const seen = new Set(), scenes = new Map();
  const privateDir = dirname(resolve(keyFile));
  for (const q of key.questions) {
    assert.match(q.question, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.ok(!seen.has(q.question), 'Duplicate question in key');
    seen.add(q.question);
    assert.deepEqual([...q.order].sort(), ids, 'Incorrect candidate set in key');
    assert.equal(q.correct, letters[q.order.indexOf(key.target)], 'Incorrect answer in key');
    assert.equal(key.version === 2, Object.hasOwn(q, 'taskHash') && Object.hasOwn(q, 'imageHash'),
      'Missing or inconsistent evidence hashes');
    assert.ok(q.direction === 'forward' || q.direction === 'reverse');
    assert.ok(q.state && typeof q.state === 'object' && !Array.isArray(q.state));
    const scene = JSON.stringify(q.state);
    if (!scenes.has(scene)) scenes.set(scene, { forward: [], reverse: [] });
    scenes.get(scene)[q.direction].push(q.correct);
    if (key.version === 2) {
      const dir = join(privateDir, '..', 'blind', q.question);
      assert.deepEqual((await readdir(dir)).sort(), ['figure.png', 'task.json'], 'Unexpected files in blind packet');
      assert.equal(hash(await readFile(join(dir, 'task.json'))), q.taskHash, 'Question changed: ' + q.question);
      assert.equal(hash(await readFile(join(dir, 'figure.png'))), q.imageHash, 'Figure changed: ' + q.question);
    }
  }
  assert.ok(scenes.size >= 2, 'Incomplete study: at least two states are required');
  for (const { forward, reverse } of scenes.values()) {
    for (const positions of [forward, reverse]) {
      assert.ok(positions.length === 2 && new Set(positions).size === 2,
        'Each state needs two different answer positions in each direction');
    }
  }
  if (key.version === 2) {
    assert.deepEqual(key.captures.map(s => JSON.stringify(s.state)).sort(), [...scenes.keys()].sort());
    for (const [i, capture] of key.captures.entries()) {
      assert.deepEqual(Object.keys(capture.originals).sort(), ids);
      for (const id of ids) {
        const original = capture.originals[id];
        assert.equal(original.file, 'scene-' + (i + 1) + '/' + id + '.png');
        assert.equal(hash(await readFile(join(privateDir, original.file))), original.sha256,
          'Original screenshot changed: ' + original.file);
      }
    }
  }
}

async function grade(keyFile, answerFiles) {
  const key = await readJson(keyFile);
  await verifyKey(key, keyFile);
  const pending = new Map(key.questions.map(q => [q.question, q]));
  const results = [];
  for (const file of answerFiles) {
    const { answers } = await readJson(file);
    assert.ok(Array.isArray(answers), 'Expected an answers array');
    for (const { question, choice } of answers) {
      assert.ok(typeof choice === 'string' && /^[A-F?]$/.test(choice) && choice.length === 1,
        'Answer with exactly one option A–F or ?');
      const q = pending.get(question);
      assert.ok(q, 'Unknown or duplicate question: ' + question);
      pending.delete(question);
      results.push({ question, direction: q.direction, state: q.state, choice, passed: choice === q.correct });
    }
  }
  for (const q of pending.values()) results.push({ question: q.question, direction: q.direction, state: q.state, passed: false });
  const passed = results.every(r => r.passed);
  console.log(JSON.stringify({ passed, packetIntegrity: key.version === 2 ? 'verified' : 'legacy-without-hashes',
    correct: results.filter(r => r.passed).length, total: results.length, results }, null, 2));
  if (!passed) process.exitCode = 1;
}

const [command, ...args] = process.argv.slice(2);
if (command === 'generate' && args.length === 2) await generate(...args);
else if (command === 'grade' && args.length >= 2) await grade(args[0], args.slice(1));
else if (command === 'verify' && args.length === 1) {
  const key = await readJson(args[0]);
  await verifyKey(key, args[0]);
  console.log(key.version === 2 ? '已核对题型、候选、题面和原始截图。' : '已核对历史答题键。该批次未登记截图摘要。');
}
else {
  console.error('npm run study:object-name -- generate scripts/name-studies/agent-panel.json <new-directory>\n' +
    'npm run study:object-name -- verify <private/key.json>\n' +
    'npm run study:object-name -- grade <private/key.json> <answers.json> [more-answers.json ...]');
  process.exitCode = 2;
}
