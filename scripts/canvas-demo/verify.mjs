import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { validId } from '../../runtime/storage-library.cjs';
import { intendedContentHeight, recordedNodeWidth } from '../../src/lib/node-content-height.ts';

export function launchDemoBrowser() {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(p => p && existsSync(p));
  return chromium.launch({ executablePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
}

// Inspect only a local demo, in a fresh browser context. Never send the
// expected scene to the page or include node IDs, text or files in reports.
export async function verifyDemo(address, spec, selected) {
  const url = new URL(address);
  const token = url.pathname.match(/^\/preview\/([^/]+)$/)?.[1];
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password ||
      url.search || url.hash || (selected ? !validId(token) : url.pathname !== '/')) {
    throw new Error('请使用对应的 --live 命令输出的本机预览地址。');
  }
  const browser = await launchDemoBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await page.route('**/*', route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
    const result = await page.goto(address, { waitUntil: 'domcontentloaded' });
    if (!result?.ok() || page.url() !== address || !await page.locator('iframe[data-canvas-demo]').count()) {
      throw new Error('预览地址无效或服务已更换。');
    }
    const mounted = await page.locator('#spec').evaluate(el => JSON.stringify(JSON.parse(el.textContent)));
    if (mounted !== JSON.stringify(spec)) throw new Error('预览方案与命令不一致，请使用相同方案和来源参数。');
    await page.waitForFunction(() => {
      const status = document.getElementById('status');
      return status.hidden || status.textContent.includes('失败');
    });
    const info = await page.locator('#source').evaluate(el => ({ ...el.dataset }));
    if (await page.locator('#status').isVisible()) throw new Error('预览未能加载，无法确认画布来源。');
    if (selected && (info.source !== selected.source || info.revision !== selected.revision || info.origin !== selected.origin)) {
      throw new Error('预览的来源项目、清单首项或版本与当前读取结果不一致，请核对后重试。');
    }
    const frame = page.frames().find(f => f.url() === url.origin + '/canvas.html');
    if (!frame) throw new Error('未找到产品画布。');
    const state = await frame.evaluate(async () => {
      // Let the dock and the initial fit complete before measuring canvas units.
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      const { x, y, zoom } = window.__rf.getViewport();
      const dom = new Map(Array.from(document.querySelectorAll('.react-flow__node'), el => [el.dataset.id, el]));
      const nodes = window.__store.getState().nodes.map(node => {
        const el = dom.get(node.id);
        return { id: node.id, width: node.width, height: node.height, position: node.position,
          mountedWidth: el && el.getBoundingClientRect().width / zoom,
          mountedHeight: el && el.getBoundingClientRect().height / zoom,
          sideWidth: el?.querySelector('.side-chat-window')?.offsetWidth,
          sideOverride: node.data.sideChatWidth != null };
      });
      return { nodes, x, y, zoom, width: innerWidth, height: innerHeight };
    });
    const nodes = new Map(state.nodes.map(node => [node.id, node]));
    const scene = selected?.scene;
    const near = (value, target) => Math.abs(value - target) <= 1;
    const rendered = state.nodes.filter(n => n.mountedWidth > 0);
    if (!rendered.length) throw new Error('预览中没有可测量的节点。');
    for (const original of scene?.graph.nodes ?? spec.scene?.nodes ?? []) {
      const current = nodes.get(original.id);
      const width = recordedNodeWidth(original);
      if (!current || current.position.x !== original.position.x || current.position.y !== original.position.y ||
          (original.width && current.width !== original.width) || (width && current.mountedWidth && !near(current.mountedWidth, width))) {
        throw new Error('预览节点的位置或宽度与原画布不符。');
      }
      // A legacy card without height intent may shrink to its content.
      if (original.height && original.data && intendedContentHeight(original.data) === original.height &&
          current.height !== original.height) throw new Error('预览未保留节点指定的高度。');
    }
    if (scene?.center && (!spec.start || info.view === 'saved')) {
      const { x, y, zoom } = scene.center;
      if (info.view !== 'saved' || !near(state.x + x * zoom, state.width / 2) ||
          !near(state.y + y * zoom, state.height / 2) || Math.abs(state.zoom - zoom) > 0.0001) {
        throw new Error('预览没有恢复已保存的视角。');
      }
    }
    const report = { view: info.view, zoom: state.zoom, measuredNodes: rendered.length };
    if (!scene && spec.scene === 'conversation') {
      const expected = await frame.evaluate(async () => {
        const { buildQuestionDraft } = await import('/src/lib/question-draft.ts');
        const { node } = buildQuestionDraft({ nodes: [] }, {}, 'measure');
        return { width: node.width, height: node.height };
      });
      const root = nodes.get('walk'), next = nodes.get('journal');
      if (root?.width !== expected.width || root.height !== expected.height) throw new Error('起点尺寸不符合新建节点规则。');
      if (next?.width !== root.width || next.height !== expected.height) throw new Error('后续节点未继承起点尺寸。');
      if (root.sideOverride || !root.sideWidth) throw new Error('侧聊未挂载或使用了自定义宽度。');
      if (!near(root.mountedWidth, root.width) || !near(root.mountedHeight, root.height) ||
          (next.mountedWidth && (!near(next.mountedWidth, next.width) || !near(next.mountedHeight, next.height)))) {
        throw new Error('节点的实际显示尺寸与画布尺寸不一致。');
      }
      Object.assign(report, { width: root.width, height: root.height, childWidth: next.width, sideWidth: root.sideWidth });
    }
    return report;
  } finally {
    await browser.close();
  }
}
