import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import TurndownService from 'turndown';
import { gfm } from '@joplin/turndown-plugin-gfm';

// Only package the published reports and their local assets. The demo must
// work without network access, including when opened as a standalone file.
function report(slug) {
  const source = readFileSync(`website/research/${slug}/zh/index.html`, 'utf8');
  const page = new JSDOM(source);
  const doc = page.window.document;
  const url = doc.querySelector('link[rel=canonical]').href;
  const title = doc.querySelector('article h1').textContent.trim();
  const style = doc.createElement('style');
  style.textContent = readFileSync('website/assets/research-pages.css', 'utf8');
  doc.querySelector('link[rel=stylesheet]').replaceWith(style);
  doc.querySelector('link[rel=icon]')?.remove();
  for (const link of doc.querySelectorAll('a[href]:not([href^="#"])')) {
    link.href = new URL(link.getAttribute('href'), url).href;
  }
  const figures = new Map();
  for (const img of doc.images) {
    const name = img.getAttribute('src').split('/').pop();
    if (!/^[\w-]+\.(png|svg)$/.test(name)) throw new Error(`Unexpected report asset: ${name}`);
    const type = name.endsWith('.png') ? 'image/png' : 'image/svg+xml';
    const bytes = readFileSync('website/assets/' + name);
    const content = bytes.toString('base64');
    img.src = `data:${type};base64,${content}`;
    figures.set(name, { name, type, content, size: bytes.length, extractedText: img.alt });
  }
  const html = page.serialize();
  // Use the article and figure descriptions for the text channel, never image bytes.
  for (const img of [...doc.images]) img.replaceWith(img.alt);
  const text = new TurndownService({ headingStyle: 'atx' }).use(gfm).turndown(doc.querySelector('article'));
  page.window.close();
  return { url, title, html, text, figures };
}

export function researchMaterials() {
  const cost = report('agent-turn-tokens');
  const repair = report('context-repair-pilot-v2');
  const results = JSON.stringify(JSON.parse(readFileSync('benchmark/runs/turn-cost/2026-10-27.json', 'utf8')), null, 2);
  const file = (id, displayName, attachment) => ({
    stepKind: 'file', displayName, attachments: [{ id, ...attachment }],
  });
  return {
    html: file('turn-cost-report', cost.title, {
      name: 'agent-turn-tokens.html', type: 'text/html', content: cost.html,
      size: Buffer.byteLength(cost.html), extractedText: cost.text,
    }),
    web: {
      stepKind: 'link', displayName: repair.title, linkTitle: repair.title, linkUrl: repair.url,
      linkSnapshotHtml: repair.html, question: repair.text,
    },
    composition: file('turn-cost-chart', 'Agent 单轮 token 构成', cost.figures.get('turn-cost-composition-zh.png')),
    strategies: file('context-repair-chart', '三种上下文修复策略的修复率', repair.figures.get('context-repair-strategies-zh.png')),
    results: file('turn-cost-results', 'Agent 单轮 token 统计', {
      name: '2026-10-27.json', type: 'application/json', size: Buffer.byteLength(results), content: results,
    }),
    benchmark: {
      stepKind: 'markdown', displayName: '上下文干预基准测试', question: readFileSync('benchmark/README.md', 'utf8'),
    },
  };
}
