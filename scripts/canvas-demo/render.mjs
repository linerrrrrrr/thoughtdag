import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { installPreviewTransport } from '../../src/lib/visual-transport.ts';
import { createSceneStore, demoStorage } from './scene-store.mjs';

const dir = dirname(fileURLToPath(import.meta.url));
const read = name => readFileSync(join(dir, name), 'utf8');
const json = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const cache = resolve('node_modules/.cache/thoughtdag-demo');

function fingerprint(inputs) {
  const hash = createHash('sha256');
  for (const path of inputs) {
    const files = path.endsWith('/') ? readdirSync(path, { recursive: true, withFileTypes: true })
      .filter(item => item.isFile()).map(item => join(item.parentPath, item.name)).sort() : [path];
    for (const file of files) {
      if (!existsSync(file)) return null;
      hash.update(file).update(readFileSync(file));
    }
  }
  return hash.digest('hex');
}

async function cached(key, inputs, build) {
  const path = join(cache, key);
  const stamp = fingerprint(inputs());
  if (stamp && existsSync(path)) {
    const value = readFileSync(path);
    if (value.toString('ascii', 0, stamp.length) === stamp) return value.subarray(stamp.length);
  }
  const value = gzipSync(JSON.stringify(await build()), { level: 6 });
  const next = fingerprint(inputs());
  if (next) writeFileSync(path, Buffer.concat([Buffer.from(next), value]));
  return value;
}

async function runtime() {
  const manifest = join(cache, 'inputs.json');
  // Include the source tree for new modules, workers and Tailwind candidates.
  // Rollup supplies the other project assets and imports, even outside src.
  const inputs = () => [
    'src/', 'runtime/design-system/', 'package.json', 'package-lock.json', 'scripts/vite-rendering.ts', join(dir, 'bundle.mjs'),
    ...(existsSync(manifest) ? json(manifest) : [manifest]),
  ];
  return cached('app', inputs, async () => {
    const { runtime, dependencies } = await (await import('./bundle.mjs')).bundle();
    writeFileSync(manifest, JSON.stringify(dependencies.filter(file => !file.startsWith('src/'))));
    return runtime;
  });
}

async function pages(scene) {
  const files = {};
  if (scene === 'gallery') {
    const { researchMaterials } = await import('./research-materials.mjs');
    files.research = researchMaterials();
  } else if (scene === 'wetlands') {
    for (const id of ['pdf', 'docx', 'xlsx', 'pptx']) {
      files[id] = readFileSync('src/assets/canvas-example/' + id + '.pdf', 'base64');
    }
  }
  return gzipSync(JSON.stringify(files));
}

function preset(input) {
  if (input === 'saved') return {};
  if (input === 'shadows') return JSON.parse(read('shadows.json'));
  if (input === 'gallery' || input === 'wetlands') return { scene: input };
  if (/\.css$/i.test(input)) return {
    title: '样式对比', initial: 1,
    variants: [{ name: '当前' }, { name: '新方案', css: readFileSync(input, 'utf8') }],
  };
  return json(input);
}

function specification(input, values) {
  const spec = preset(input);
  spec.followScene = !values.canvas && !values.scene && !spec.scene;
  delete spec.savedScene;
  spec.scene = values.scene ?? spec.scene ?? 'wetlands';
  spec.start = values.start ?? spec.start;
  if (values.canvas) {
    // Only the graph is needed. Leave project identifiers, logs and prompt queues out.
    const { name, nodes, edges } = json(values.canvas);
    spec.scene = { nodes, edges };
    spec.canvasName = name || basename(values.canvas, '.thoughtdag.json');
  }
  if (!['wetlands', 'gallery'].includes(spec.scene) &&
      !(Array.isArray(spec.scene?.nodes) && spec.scene.nodes.length && Array.isArray(spec.scene.edges))) {
    throw new Error('scene 需要是 wetlands、gallery 或带 nodes 和 edges 的画布对象。');
  }
  spec.canvasName ??= spec.followScene ? '演示画布' : spec.scene === 'gallery' ? '节点组合全景' : spec.scene === 'wetlands' ? '东岸观鸟路线' : '示例画布';
  spec.title ??= spec.canvasName;
  spec.variants ??= [{ name: '当前样式' }];
  spec.initial ??= 0;
  if (!Array.isArray(spec.variants) || !spec.variants[spec.initial] || !spec.variants.every(v =>
    typeof v?.name === 'string' && (v.css == null || typeof v.css === 'string') &&
    (v.shadow == null || v.shadow === 'auto' || (Array.isArray(v.shadow) && v.shadow.length === 4 && v.shadow.every(Number.isFinite))))) {
    throw new Error('variants 中每项需要 name，可附加 css 字符串或四个阴影数值。initial 从 0 开始。');
  }
  return spec;
}

async function page(spec, live) {
  const [app, files] = await Promise.all([live ? null : runtime(), pages(spec.scene)]);
  const slots = {
    SPEC: JSON.stringify(spec).replaceAll('<', '\\u003c'), RUNTIME: app?.toString('base64') ?? '', FILES: files.toString('base64'),
    MODE: live ? '实时预览' : '离线样例',
    CURSORS: readFileSync('runtime/design-system/cursors.css', 'utf8'),
    OFFLINE: installPreviewTransport.toString() + '\n' + read('offline.js'), CONTROLS: read('controls.js'),
  };
  return read('shell.html').replace(/@@([A-Z]+)@@/g, (_, key) => slots[key]);
}

async function render() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    out: { type: 'string' }, scene: { type: 'string' }, canvas: { type: 'string' }, start: { type: 'string' },
    live: { type: 'boolean' }, replay: { type: 'boolean' }, list: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.list || values.help) {
    console.log('npm run -s demo -- [saved|wetlands|gallery|shadows|chapters|改动.css|方案.json] [--live | --out 文件.html] [--scene gallery | --canvas 画布.thoughtdag.json] [--start 文档组]\n' +
      '默认使用概览画布清单首项。wetlands 内置文档   gallery 工作台选例   shadows 阴影对比   --live 跟随源码和清单首项，否则生成离线 HTML\n' +
      'chapters --live 用两本样书比较非数字章节标尺，地址加 #compare 查看并排方案\n' +
      '--live --replay 仅在本机实时预览中回放本机项目历史回答');
    return;
  }
  if (positionals.length > 1 || (values.canvas && values.scene) || (values.live && values.out)) throw new Error('请用 --help 查看参数。');
  const [input = 'saved'] = positionals;
  if (values.replay && (!values.live || !['saved', 'wetlands'].includes(input) || values.canvas || values.scene)) {
    throw new Error('本机回放仅用于独立实时演示，请运行 npm run -s demo -- --live --replay');
  }
  if (input === 'chapters') {
    if (!values.live || values.canvas || values.scene) throw new Error('请用 npm run -s demo -- chapters --live 打开章节对比。');
    const spec = await (await import('./chapters/prepare.mjs')).chapterSpec();
    const { serve } = await import('./live.mjs');
    if (values.start && !Object.hasOwn(spec.views, values.start)) throw new Error('请选择「字母混排」或「无编号标题」。');
    spec.start = values.start ?? spec.start;
    return serve(() => page(spec, true), [], { chapters: true });
  }
  const spec = specification(input, values);
  const scenes = spec.followScene ? createSceneStore(demoStorage() ?? {}) : undefined;
  mkdirSync(cache, { recursive: true });
  if (values.live) {
    const { serve } = await import('./live.mjs');
    if (values.replay) {
      const { recordings } = await import('./local-recordings.mjs');
      spec.recordings = recordings();
      spec.title = '视觉方案 · 本机回放';
      if (!spec.recordings.length) throw new Error('没有找到可回放的本机回答。');
      return serve(() => page({ ...spec, followScene: !!scenes }, true), [], { scenes, localHistory: true });
    }
    const watch = [values.canvas, input === 'shadows' ? join(dir, 'shadows.json') : /\.(css|json)$/i.test(input) && input];
    return serve(() => {
      const current = specification(input, values);
      current.followScene &&= !!scenes;
      return page(current, true);
    }, watch.filter(Boolean), { scenes });
  }
  if (scenes) spec.savedScene = (await scenes.read()).scene;
  const suffix = values.canvas ? '-' + basename(values.canvas, '.thoughtdag.json') : values.scene ? '-' + values.scene : '';
  const output = resolve(values.out ?? join('local-tests/canvas-demos', basename(input, extname(input)) + suffix + '.html'));
  if (!/\.html?$/i.test(output)) throw new Error('--out 需要使用 .html 文件名。');
  const html = await page(spec, false);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, html);
  console.log(pathToFileURL(output).href);
}
render().catch(error => { console.error(error.message.slice(0, 700)); process.exitCode = 1; });
