import { useI18n, t } from '../../i18n';

// The 2.1.3 ESM entry expects a default export that opentype.js 2 does not provide.
// Load its published browser build as a same-origin Vite asset in an isolated frame.
import browserRenderer from '/node_modules/dom-to-pptx/dist/dom-to-pptx.bundle.js?url';

// The model supplies markup, never executable code, URLs or a stylesheet. Parse
// into an inert template and copy only the layout vocabulary into a fresh tree.
const tags = new Set('section article div header footer main aside p h1 h2 h3 h4 span strong b em i u small br ul ol li blockquote sup sub hr'.split(' '));
const properties = new Set((
  'display position left right top bottom width height min-width max-width min-height max-height ' +
  'flex flex-grow flex-shrink flex-basis flex-direction flex-wrap align-items align-self justify-content justify-items ' +
  'grid-template-columns grid-template-rows grid-column grid-row gap row-gap column-gap ' +
  'padding margin border border-radius border-color border-width border-style background-color color ' +
  'font-size font-weight font-style text-decoration text-align line-height letter-spacing white-space vertical-align'
).split(' '));
const cssValue = /^[\w\s.%#,+()/-]+$/u;
const safeFunction = /^(?:rgb|rgba|hsl|hsla|repeat|minmax|calc)$/i;
const invalid = () => new Error(t('cards.invalidLayout'));

function copyStyle(destination: HTMLElement, source: HTMLElement) {
  const style = source.style;
  for (const key of style) {
    if (key === 'background') {
      if (style.backgroundColor) destination.style.backgroundColor = style.backgroundColor;
      continue;
    }
    if (!properties.has(key) && !/^(?:padding|margin|border)-(?:left|right|top|bottom)(?:-(?:width|color|style))?$/.test(key)) continue;
    const value = style.getPropertyValue(key);
    if (value.length > 256 || !cssValue.test(value) || /(?:url|var|attr|image|env|expression)\s*\(/i.test(value)) continue;
    if (Array.from(value.matchAll(/([\w-]+)\s*\(/g)).some(match => !safeFunction.test(match[1]))) continue;
    if (key.startsWith('grid-') && (/repeat\(\s*(?![1-9]\d?\s*,)/i.test(value) || /\b\d{5,}\b/.test(value))) throw invalid();
    if (key === 'position' && !['absolute', 'relative', 'static'].includes(value)) continue;
    if (key === 'display' && !['flex', 'grid', 'block', 'inline-block', 'inline'].includes(value)) continue;
    if (key === 'font-size' && !/^(?:[1-9]\d?|1\d\d)(?:\.\d+)?(?:px|pt)$/.test(value)) continue;
    destination.style.setProperty(key, value);
  }
}

export function safeSlide(html: string) {
  if (!html || html.length > 50000) throw invalid();
  const parser = document.createElement('template');
  parser.innerHTML = html;
  let count = 0;
  function copy(source: Node, target: HTMLElement, depth: number) {
    if (++count > 600 || depth > 18) throw invalid();
    if (source.nodeType === Node.TEXT_NODE) {
      target.append(document.createTextNode(source.nodeValue ?? ''));
      return;
    }
    if (!(source instanceof HTMLElement) || !tags.has(source.localName)) return;
    const child = document.createElement(source.localName);
    copyStyle(child, source);
    for (const item of source.childNodes) copy(item, child, depth + 1);
    target.append(child);
  }
  const page = document.createElement('section');
  const wrapper = parser.content.firstElementChild;
  if (wrapper instanceof HTMLElement && wrapper.localName === 'section' && parser.content.childElementCount === 1) {
    copyStyle(page, wrapper);
    for (const item of wrapper.childNodes) copy(item, page, 0);
  } else {
    for (const item of parser.content.childNodes) copy(item, page, 0);
  }
  if (!page.textContent.trim()) throw invalid();
  return page;
}

/** The only conversion surface is offscreen and independent of canvas zoom and skin. */
export async function renderSlides(html: string[], width = 1280, height = 720) {
  if (!html.length || html.length > 16 || width < 100 || height < 100 || width > 6000 || height > 6000) throw invalid();
  const clean = html.map(safeSlide);
  const stage = document.createElement('iframe');
  stage.inert = true;
  stage.tabIndex = -1;
  stage.setAttribute('aria-hidden', 'true');
  stage.style.cssText = 'position:fixed;left:-8000px;top:0;pointer-events:none;border:none;width:' + width + 'px;height:' + height + 'px';
  document.body.append(stage);
  try {
    const doc = stage.contentDocument!;
    const runtime = stage.contentWindow as Window & { domToPptx?: typeof import('dom-to-pptx') };
    const script = doc.createElement('script');
    script.src = browserRenderer;
    await new Promise<void>((resolve, reject) => {
      script.onload = () => resolve();
      script.onerror = () => reject(invalid());
      doc.head.append(script);
    });
    if (!runtime.domToPptx) throw invalid();
    const { exportToPptx } = runtime.domToPptx;
    const pages = clean.map(page => doc.importNode(page, true));
    const style = doc.createElement('style');
    style.textContent = '*{box-sizing:border-box;margin:0;padding:0}section{background:#fff;color:#172a40;font:26px/1.45 Arial,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere}h1{font-size:50px}h2{font-size:36px}h3{font-size:30px}ul,ol{padding-left:1.4em}';
    doc.head.append(style);
    for (const page of pages) {
      Object.assign(page.style, { position: 'relative', width: width + 'px', height: height + 'px',
        minWidth: '0', minHeight: '0', maxWidth: 'none', maxHeight: 'none', inset: 'auto', margin: '0', overflow: 'hidden' });
      doc.body.append(page);
    }
    await doc.fonts.ready;
    for (const page of pages) {
      if (page.scrollHeight > page.clientHeight + 2 || page.scrollWidth > page.clientWidth + 2) throw invalid();
      const bounds = page.getBoundingClientRect();
      for (const item of page.querySelectorAll('*')) {
        if (!item.textContent.trim()) continue;
        const box = item.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0 || box.left < bounds.left - 2 || box.top < bounds.top - 2
          || box.bottom > bounds.bottom + 2 || box.right > bounds.right + 2) throw invalid();
      }
    }
    const pptx = await exportToPptx(pages, {
      width: width / 96, height: height / 96, skipDownload: true, autoEmbedFonts: false,
      includePseudoElements: false, lang: useI18n.getState().lang === 'zh' ? 'zh-CN' : 'en-US',
    });
    return new Uint8Array(await pptx.arrayBuffer());
  } finally {
    stage.remove();
  }
}
