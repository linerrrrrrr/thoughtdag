const $ = id => document.getElementById(id);
const spec = JSON.parse($('spec').textContent);
const frame = document.querySelector('iframe');
const navigation = document.querySelector('nav');
const standard = structuredClone(spec.variants);
let variants = standard;
const selected = new Map();
let current = spec.initial;
let camera;
document.title = $('title').textContent = spec.title;

function mark(parent, active) {
  for (const button of parent.children) button.setAttribute('aria-pressed', String(button === active));
}
function button(parent, text, action) {
  const el = document.createElement('button');
  el.textContent = text;
  el.onclick = action;
  parent.append(el);
  return el;
}
function fail(error) {
  $('status').hidden = false;
  $('status').textContent = '画布加载失败。' + (error?.message || String(error));
  console.error(error);
}

const shadowTokens = ['y', 'blur', 'opacity-light', 'opacity-dark'].map(key => '--node-shadow-' + key);
function shadowValues() {
  const { shadow } = variants[current];
  if (shadow !== 'auto') return shadow;
  const style = frame.contentWindow.getComputedStyle(frame.contentDocument.documentElement);
  return shadowTokens.map(key => parseFloat(style.getPropertyValue(key)));
}
// Optional pointer experiment. Observe the real scrollers without adding
// hit targets or changing their gutter, scrolling or text selection.
let stopEdgePreview;
function watchScrollEdges(distance) {
  const doc = frame.contentDocument;
  const controller = new AbortController();
  const options = { capture: true, passive: true, signal: controller.signal };
  let current;
  function show(next) {
    if (current === next) return;
    current?.removeAttribute('data-demo-scrollbar');
    next?.setAttribute('data-demo-scrollbar', '');
    current = next;
  }
  function move(event) {
    if (event.pointerType === 'touch') return;
    const node = event.target.closest?.('.react-flow__node');
    for (let el = event.target; node && el && el !== node; el = el.parentElement) {
      const vertical = el.scrollHeight > el.clientHeight;
      const horizontal = el.scrollWidth > el.clientWidth;
      if (!vertical && !horizontal) continue;
      const box = el.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom) continue;
      const style = frame.contentWindow.getComputedStyle(el);
      if ((vertical && box.right - event.clientX <= distance && /^(auto|scroll)$/.test(style.overflowY)) ||
          (horizontal && box.bottom - event.clientY <= distance && /^(auto|scroll)$/.test(style.overflowX))) return show(el);
    }
    show();
  }
  doc.addEventListener('pointermove', move, options);
  doc.addEventListener('pointerover', move, options);
  doc.documentElement.addEventListener('pointerleave', () => show(), { signal: controller.signal });
  frame.contentWindow.addEventListener('blur', () => show(), { signal: controller.signal });
  return () => { controller.abort(); show(); };
}
function apply() {
  $('snippet').hidden = true;
  $('copy').textContent = '复制方案';
  $('options').children[current].lastChild.textContent = variants[current].name;
  const { css = '', shadow, scrollbarEdge } = variants[current];
  stopEdgePreview?.();
  stopEdgePreview = scrollbarEdge ? watchScrollEdges(scrollbarEdge) : undefined;
  let style = '';
  if (Array.isArray(shadow)) {
    style = ':root[data-node-shadow] {--document-node-shadow:initial;' +
      shadowTokens.map((key, i) => key + ':' + shadow[i] + sliders[i].unit).join(';') + '}';
  }
  if (scrollbarEdge) style += '@media (hover:hover) and (forced-colors:none) {' +
    '.react-flow__node > *, .react-flow__node [data-demo-scrollbar] > * { --node-scroll-thumb: transparent !important; }' +
    '.react-flow__node [data-demo-scrollbar] { --node-scroll-thumb: color-mix(in srgb, var(--color-ink-faint) 72%, transparent) !important; }}';
  frame.contentDocument.getElementById('variant').textContent = style + '\n' + css;
}
function choose(index) {
  current = index;
  selected.set(variants, index);
  mark($('options'), $('options').children[index]);
  apply();
  camera?.variant?.(variants[current].key);
  if (variants.some(variant => variant.ruler)) camera?.ruler(variants[current].ruler);
  const shadow = shadowValues();
  $('tune').hidden = !shadow;
  $('sliders').hidden = !shadow || $('tune').getAttribute('aria-pressed') !== 'true';
  if (shadow) sliders.forEach(({ input, value, unit }, i) => {
    input.value = shadow[i];
    value.textContent = shadow[i] + unit;
  });
}
const sliders = [['下移', 12, 'px'], ['模糊', 36, 'px'], ['浅色浓度', 100, '%'], ['深色浓度', 100, '%']]
  .map(([name, max, unit], i) => {
    const label = document.createElement('label');
    label.textContent = name;
    const input = document.createElement('input');
    const value = document.createElement('output');
    input.type = 'range';
    input.max = max;
    input.oninput = () => {
      const values = shadowValues();
      values[i] = input.valueAsNumber;
      if (variants[current].shadow === 'auto') variants[current].name = '自定义';
      variants[current].shadow = values;
      value.textContent = input.value + unit;
      apply();
    };
    label.append(input, value);
    $('sliders').insertBefore(label, $('reset'));
    return { input, value, unit };
  });
$('tune').onclick = () => {
  $('tune').setAttribute('aria-pressed', String($('sliders').hidden));
  $('sliders').hidden = !$('sliders').hidden;
};
$('reset').onclick = () => {
  const source = variants === standard ? spec.variants : spec.darkVariants;
  variants[current] = structuredClone(source[current]);
  choose(current);
};
$('copy').onclick = async () => {
  const text = JSON.stringify({ ...variants[current], shadow: shadowValues() });
  try {
    await navigator.clipboard.writeText(text);
    $('copy').textContent = '已复制';
  } catch {
    $('snippet').hidden = false;
    $('snippet').value = text;
    $('snippet').select();
  }
};
$('hide').onclick = () => document.body.classList.add('canvas-only');
$('show').onclick = () => document.body.classList.remove('canvas-only');
$('theme').onclick = () => camera?.light(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

function ready(api, views) {
  if (camera) return;
  camera = api;
  if (spec.lighting === 'light' || spec.lighting === 'dark') camera.light(spec.lighting);
  choose(current);
  navigation.replaceChildren();
  const html = frame.contentDocument.documentElement;
  function syncTheme() {
    document.documentElement.dataset.theme = html.dataset.theme;
    $('theme').textContent = html.dataset.theme === 'dark' ? '浅色' : '深色';
    const choices = html.dataset.theme === 'dark' && darkVariants ? darkVariants : standard;
    if (choices !== variants) {
      variants = choices;
      renderOptions();
      choose(selected.get(variants) ?? 0);
    }
  }
  new MutationObserver(syncTheme).observe(html, { attributes: true, attributeFilter: ['data-theme'] });
  syncTheme();
  const stops = { '全图': undefined };
  for (const [name, ids] of [...Object.entries(views), ...Object.entries(spec.views ?? {})]) {
    if (Array.isArray(ids) && ids.some(api.visible)) stops[name] = ids.filter(api.visible);
  }
  for (const [name, ids] of Object.entries(stops)) {
    const target = button(navigation, name, () => {
      mark(navigation, target);
      camera.focus(ids);
    });
  }
  const requested = Object.hasOwn(stops, spec.start);
  const initial = requested ? spec.start : api.start ?? '全图';
  const keepView = spec.savedScene?.center && !requested;
  $('source').dataset.view = keepView ? 'saved' : initial === '全图' ? 'fit' : 'group';
  mark(navigation, keepView ? null : navigation.children[Object.keys(stops).indexOf(initial)]);
  requestAnimationFrame(() => {
    if (!keepView) camera.focus(stops[initial], 0);
    $('status').hidden = true;
  });
}

async function unpack(id) {
  const encoded = $(id).textContent;
  const data = Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded) : Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  $(id).remove();
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}
const darkVariants = spec.darkVariants && structuredClone(spec.darkVariants);
function renderOptions() {
  $('options').replaceChildren();
  $('options').hidden = variants.length <= 1;
  variants.forEach((variant, i) => {
    const option = button($('options'), variant.name, () => choose(i));
    const key = document.createElement('b');
    key.textContent = variant.key ?? String.fromCharCode(65 + i);
    if (variant.swatch) key.style.setProperty('--demo-swatch', variant.swatch);
    option.prepend(key);
  });
}
async function start() {
  const live = !$('runtime').textContent;
  if (spec.recordings?.length) {
    document.querySelector('header').hidden = true;
    navigation.hidden = true;
  }
  const files = await unpack('files');
  if (spec.followScene) {
    if (live) spec.savedScene = await followScene();
    const sample = spec.scene === 'conversation' ? '内置问答' : '内置观鸟样例';
    const label = { overview: '概览清单首项', legacy: '旧版演示画布', bundled: '项目内置概览',
      fallback: '未读到保存记录 · ' + sample }[spec.source];
    $('source').dataset.source = spec.source;
    $('source').textContent = (live ? '实时预览' : '离线快照') + ' · ' + label;
  }
  renderOptions();
  if (live) {
    const guide = spec.notebookGuide && await import('/scripts/canvas-demo/notebook-guide.js');
    window.mountCanvas = win => {
      mount(win, files, null);
      if (guide) guide.installNotebookGuide(win, navigation);
    };
    frame.src = '/canvas.html';
    return;
  }
  const loaded = new Promise(resolve => { frame.onload = resolve; });
  frame.srcdoc = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline' blob: data:; img-src data: blob:; font-src data: blob:; worker-src blob: data:; connect-src blob: data:; media-src blob: data:; frame-src blob: data:">
    <style id="product"></style><style id="variant"></style></head>
    <body data-type-surface="screen"><div id="root"></div></body></html>`;
  const [runtime] = await Promise.all([unpack('runtime'), loaded]);
  mount(frame.contentWindow, files, runtime);
}
function bootFrame(win, files, runtime) {
  // restoreVisualScene adds Office renditions to this map. A child preview
  // must never publish those pages back to its parent or a sibling frame.
  win.demoInput = win.frameElement?.overview ? { runtime, files: {} } : {
    runtime, files: { ...files }, scene: spec.scene,
    canvasName: spec.canvasName, savedScene: spec.savedScene, sideChats: spec.sideChats,
  };
  const script = win.document.createElement('script');
  script.textContent = $('offline').textContent;
  win.document.body.append(script);
}
function mount(win, files, runtime) {
  camera = null;
  win.demoError = fail;
  win.demoReady = ready;
  win.refreshDemo = () => choose(current);
  win.addEventListener('error', e => { if (!camera) fail(e.error || e.message); });
  win.previewCases = spec.recordings;
  if (spec.savedScene) win.demoScene = { read: () => structuredClone(spec.savedScene) };
  win.mountCanvas = child => bootFrame(child, files, runtime);
  win.launchPreviewFrame = child => {
    if (runtime) {
      child.onload = () => win.mountCanvas(child.contentWindow);
      child.srcdoc = frame.srcdoc;
    } else child.src = '/canvas.html';
  };
  bootFrame(win, files, runtime);
  apply();
}
async function followScene() {
  const endpoint = location.pathname + '/scene';
  const headers = { 'X-ThoughtDAG-Scene': '1' };
  const response = await fetch(endpoint, { headers });
  if (!response.ok) throw new Error('无法读取已保存的演示画布。');
  const { scene, revision, source, origin } = await response.json();
  spec.source = source;
  $('source').dataset.revision = revision;
  $('source').dataset.origin = origin;
  let refreshing = false;
  async function check() {
    if (refreshing || document.hidden || !camera) return;
    const busy = () => frame.contentDocument?.querySelector('[data-visual-playing]');
    if (busy()) return;
    refreshing = true;
    try {
      const next = await fetch(endpoint, { method: 'HEAD', headers });
      if (next.ok && next.headers.get('X-Scene-Revision') !== revision && !busy()) location.reload();
    } catch { /* Retry when the local host is available. */ }
    finally { refreshing = false; }
  }
  window.setInterval(check, 2000);
  document.addEventListener('visibilitychange', check);
  return scene;
}
start().catch(fail);
