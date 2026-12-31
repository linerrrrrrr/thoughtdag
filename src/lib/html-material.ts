// HTML materials: parse → sanitize (no script execution) → slide detection
// → Markdown with tdag-page markers, all in the browser. The extracted
// Markdown is the ONLY thing a model ever sees; raw source serves the
// canvas and reader original views. Heavy converters load lazily — non-HTML users
// never pay for them (same pattern as mammoth for .docx).

import cursorStyles from '../../runtime/design-system/cursors.css?raw';
import documentTypography from '../design-system/typography-document.css?raw';
import { figureLabel, rasterData } from './answer-assets';
import { chatImageReader } from '../../runtime/chat-media.mjs';
import { canvasTextExtensions, viewableExtensions } from '../../runtime/local-file-types.json';

export interface HtmlExtraction {
  markdown: string;
  numPages?: number;
  title?: string;
}

export interface ReaderPage {
  page: number | null;
  srcdoc: string;
  images?: (string | null)[];
  scriptOnly?: 'inline' | 'external';
}

export interface HtmlSourceOptions {
  /** Set for fetched web pages: relative URLs get absolutized against it and
   *  external stylesheets survive (a saved page without its CSS is a wall of
   *  unstyled text). Managed local files resolve images through their binding. */
  baseUrl?: string;
}

async function sanitize(source: string, opts?: HtmlSourceOptions, extractText = false) {
  const { default: DOMPurify } = await import('dompurify');
  const clean = DOMPurify.sanitize(source, {
    WHOLE_DOCUMENT: true,
    // Keep TeX annotations only in the detached converter. Unwrapping them
    // into a visible MathML text node would duplicate the presentation.
    ADD_TAGS: extractText ? ['style', 'annotation'] : ['style'],
    ADD_FORBID_CONTENTS: ['annotation'],
    // scripts/handlers go regardless; meta/base close off URL rebasing.
    // link stays only for remote snapshots (filtered to stylesheets below)
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'base', 'meta', ...(opts?.baseUrl ? [] : ['link'])],
  });
  const doc = new DOMParser().parseFromString(clean, 'text/html');
  if (opts?.baseUrl) rebaseUrls(doc, opts.baseUrl);
  // Capture the report before another conversion can replace the sanitizer's
  // diagnostic list. Authorization never depends on this count.
  const removedLinks = DOMPurify.removed.filter(item => 'attribute' in item
    && item.attribute?.name === 'href' && item.from.nodeName === 'A').length;
  // A hint for an otherwise empty local page, never permission to execute.
  let scriptOnly: ReaderPage['scriptOnly'];
  if (!extractText && !opts?.baseUrl && !hasSubstance(doc.body) && !doc.body.querySelector('input,button,select,textarea')) {
    for (const item of DOMPurify.removed) {
      if (!('element' in item) || item.element.nodeName !== 'SCRIPT') continue;
      const script = item.element as HTMLScriptElement;
      if (!/^(?:module|(?:text|application)\/(?:java|ecma)script)?$/i.test(script.type.trim())) continue;
      if (script.hasAttribute('src')) scriptOnly = 'external';
      else if (script.textContent?.trim()) { scriptOnly = 'inline'; break; }
    }
  }
  return { doc, removedLinks, scriptOnly };
}

/** Make a fetched page renderable away from home: absolutize the URLs the
 *  reader will actually dereference, keep only stylesheet links, drop
 *  srcset (relative candidates would override the fixed src). */
function rebaseUrls(doc: Document, baseUrl: string): void {
  doc.querySelectorAll('link').forEach((l) => {
    const href = l.getAttribute('href');
    const a = href ? webSourceUrl(href, baseUrl) : null;
    if ((l.getAttribute('rel') ?? '').toLowerCase() !== 'stylesheet' || !a) l.remove();
    else l.setAttribute('href', a);
  });
  for (const [sel, attr] of [['img', 'src'], ['source', 'src'], ['video', 'poster'], ['a', 'href']] as const) {
    doc.querySelectorAll(`${sel}[${attr}]`).forEach((el) => {
      const v = el.getAttribute(attr);
      if (attr !== 'href' && v && /^data:image\//i.test(v)) return;
      const a = v ? webSourceUrl(v, baseUrl) : null;
      if (a) el.setAttribute(attr, a);
      else el.removeAttribute(attr);
    });
  }
  doc.querySelectorAll('img[srcset], source[srcset]').forEach((el) => el.removeAttribute('srcset'));
}

export function webSourceUrl(value: string, baseUrl?: string): string | null {
  try {
    const url = new URL(value, baseUrl);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

async function makeTurndown() {
  const [{ default: TurndownService }, gfmMod] = await Promise.all([
    import('turndown'),
    import('@joplin/turndown-plugin-gfm'),
  ]);
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', hr: '---' });
  td.use(gfmMod.gfm);
  td.remove(['style', 'script', 'noscript', 'title']);
  return td;
}

/** The visual document body accepts basic text styling and local embedded images.
 * It never retains active elements, CSS resources, or remote image loads. */
export async function sanitizeDocumentHtml(source: string): Promise<string> {
  const { default: DOMPurify } = await import('dompurify');
  const clean = DOMPurify.sanitize(source, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'base', 'meta', 'link', 'input', 'button'],
  });
  const doc = new DOMParser().parseFromString(clean, 'text/html');
  const properties = ['font-family', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'text-align', 'color', 'background-color', 'width', 'height', 'margin-left', 'line-height'];
  const length = /^(?:0|(?:\d+(?:\.\d+)?|\.\d+)(?:px|pt|pc|em|rem|cm|mm|in|%))$/i;
  const lineHeight = /^(?:normal|(?:\d+(?:\.\d+)?|\.\d+)(?:px|pt|pc|em|rem|cm|mm|in|%)?)$/i;
  for (const element of doc.body.querySelectorAll<HTMLElement>('[style]')) {
    const styles = properties.flatMap(property => {
      const value = element.style.getPropertyValue(property);
      if (property === 'margin-left' && !length.test(value)) return [];
      if (property === 'line-height' && !lineHeight.test(value)) return [];
      return value && !/(?:url\s*\(|expression\s*\(|var\s*\(|@|[<>])/i.test(value) ? [`${property}: ${value}`] : [];
    });
    element.removeAttribute('style');
    if (styles.length) element.setAttribute('style', styles.join('; '));
  }
  for (const image of doc.body.querySelectorAll('img')) {
    image.removeAttribute('srcset');
    if (!/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(image.getAttribute('src') ?? '')) {
      image.replaceWith(doc.createTextNode(image.getAttribute('alt') ?? ''));
    }
  }
  return doc.body.innerHTML;
}

/** Converted documents are already the complete body, so do not run article
 * extraction or deck detection. Image bytes stay in the original document. */
export async function documentHtmlToMarkdown(source: string): Promise<string> {
  const { doc } = await sanitize(source);
  const td = await makeTurndown();
  td.addRule('document-image-label', {
    filter: 'img',
    replacement: (_content, node) => {
      const alt = (node as HTMLImageElement).getAttribute('alt')?.trim();
      return alt ? `\n\n[Image: ${alt}]\n\n` : '';
    },
  });
  return td.turndown(doc.body?.innerHTML ?? '').trim();
}

function hasSubstance(el: Element): boolean {
  return (el.textContent ?? '').trim().length > 0 || !!el.querySelector('img,svg,canvas,video');
}

/** Deck heuristics, conservative → generic. Returns slide elements in
 *  document order, or null when the file reads as one continuous page.
 *  Known false positive: an article embedding a ≥2-item ".slide" carousel
 *  reads as a deck — degraded (sectioned) but not broken. */
export function detectSlides(doc: Document): Element[] | null {
  // reveal-style structure; nested sections are vertical stacks — flatten
  const reveal = Array.from(doc.querySelectorAll('.reveal .slides > section'));
  if (reveal.length >= 2) {
    const flat: Element[] = [];
    for (const s of reveal) {
      const nested = Array.from(s.children).filter((c) => c.tagName === 'SECTION');
      if (nested.length > 0) flat.push(...nested);
      else flat.push(s);
    }
    return flat;
  }
  // generic decks: the largest same-parent sibling group whose class names
  // say slide/page ("slide-3" yes, "slides"/"slideshow" wrappers no)
  const groups = new Map<Element, Element[]>();
  for (const el of Array.from(doc.body?.querySelectorAll('[class]') ?? [])) {
    const cls = el.getAttribute('class') ?? '';
    if (!/(?:^|[\s_-])(?:slide|page)(?:[\s_-]|$)/i.test(cls)) continue;
    if (!hasSubstance(el)) continue;
    const parent = el.parentElement;
    if (!parent) continue;
    const g = groups.get(parent) ?? [];
    g.push(el);
    groups.set(parent, g);
  }
  let best: Element[] | null = null;
  for (const g of groups.values()) if (g.length >= 2 && (!best || g.length > best.length)) best = g;
  if (best) return best;
  // plain sectioned decks: repeated top-level sections
  const sections = Array.from(doc.querySelectorAll('body > section')).filter(hasSubstance);
  if (sections.length >= 3) return sections;
  return null;
}

/** The extraction pipeline: deck → per-slide Markdown with tdag-page
 *  markers (the same markers PDF extraction uses, so the text view's page
 *  sections and p.N provenance ride for free); article → Defuddle main
 *  content, falling back to a boilerplate-stripped body conversion. */
export async function extractHtmlMaterial(source: string, opts?: HtmlSourceOptions): Promise<HtmlExtraction> {
  const { doc } = await sanitize(source, opts, true);
  return extractDocument(doc, opts);
}

async function extractDocument(doc: Document, opts?: HtmlSourceOptions, answer = false): Promise<HtmlExtraction> {
  const td = await makeTurndown();

  // A completed answer includes the whole report. The reader's page
  // heuristic can omit an introduction or appendix outside those pages.
  const slides = answer ? null : detectSlides(doc);
  const structured = answer || (!opts?.baseUrl && doc.querySelector('math, thead, figure'));
  // A rendered formula and its TeX alternative describe one expression.
  // Use the original TeX, before Markdown escaping or whitespace folding.
  td.addRule('mathml-tex', {
    filter: node => node.localName === 'math' || node.classList.contains('katex'),
    replacement: (content, node) => {
      const element = node as Element;
      const tex = element.querySelector('annotation[encoding="application/x-tex" i]')?.textContent?.trim();
      if (!tex) return content;
      const display = element.getAttribute('display') === 'block' || !!element.closest('.katex-display');
      return display ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`;
    },
  });
  if (!opts?.baseUrl && !answer) {
    // The model channel carries a caption, never image bytes or URLs
    // resolved against the app's own origin.
    for (const img of doc.querySelectorAll('img')) {
      const alt = img.getAttribute('alt')?.trim().replace(/\s+/g, ' ');
      const caption = img.closest('figure')?.querySelector('figcaption')?.textContent?.trim().replace(/\s+/g, ' ');
      img.replaceWith(alt && alt !== caption ? alt : '');
    }
  }
  if (slides) {
    const parts = slides.map(
      (s, i) => `<!-- tdag-page:${i + 1} -->\n\n${td.turndown((s.cloneNode(true) as Element).outerHTML).trim()}`,
    );
    return { markdown: parts.join('\n\n').trim(), numPages: slides.length, title: doc.title || undefined };
  }

  let title = doc.title || undefined;
  // A local report is already a complete document. Article extraction
  // otherwise treats table rows named "header" as site navigation.
  if (structured) {
    doc.body.querySelectorAll('nav').forEach(el => el.remove());
    // Some documents supply a separate accessible transcript after a
    // visual math copy. Keep other visible text, including aria-hidden captions.
    for (const visual of doc.body.querySelectorAll('[aria-hidden="true"]')) {
      const transcript = visual.nextElementSibling;
      if (visual.querySelector('math') && transcript?.matches('[class*="transcript" i], .sr-only, .visually-hidden')
        && transcript.textContent?.trim()) visual.remove();
    }
    return { markdown: td.turndown(doc.body).trim(), title };
  }
  let contentHtml: string | null = null;
  try {
    const { default: Defuddle } = await import('defuddle');
    const res = new Defuddle(doc.cloneNode(true) as Document).parse();
    // an over-aggressive extraction is worse than none — fall through
    if (res?.content && res.content.replace(/<[^>]+>/g, ' ').trim().length > 40) {
      contentHtml = res.content;
      if (res.title) title = res.title;
    }
  } catch {
    /* fall through to the body conversion */
  }
  if (contentHtml == null && doc.body) {
    const body = doc.body.cloneNode(true) as HTMLElement;
    body.querySelectorAll('script,style,noscript,nav,header,footer,aside').forEach((n) => n.remove());
    contentHtml = body.innerHTML;
  }
  return { markdown: contentHtml ? td.turndown(contentHtml).trim() : '', title };
}

/** Convert a saved report locally, independently of the model's text-only
 * view. Keep figures out of the answer text and retain relative document
 * links without trusting an HTML base URL or opening any linked file. */
export async function extractHtmlAnswer(source: string, read: ReadImages) {
  const { validCanvasPath } = await import('./canvas-file-layout');
  const { doc, removedLinks } = await sanitize(source, undefined, true);
  doc.body.querySelectorAll('nav').forEach(el => el.remove());
  const images = await localImages(doc, read);
  const figures: string[] = [];
  const seen = new Map<string, number>();
  let omittedImages = 0, omittedLinks = removedLinks, localLinks = 0;
  // Match the native HTML reader's per-document budget, including inline data.
  let remaining = Math.ceil(16 * 1024 * 1024 / 3) * 4;
  for (const img of [...doc.images]) {
    const value = img.getAttribute('src')?.replace(/\s+/g, '') ?? images?.[Number(img.dataset.tdagImage)];
    let index = value ? seen.get(value) : undefined;
    if (index === undefined && figures.length < 64 && value && value.length <= remaining && rasterData(value)) {
      index = figures.push(value) - 1;
      seen.set(value, index);
      remaining -= value.length;
    }
    if (index === undefined) {
      omittedImages++;
      img.replaceWith(img.alt || '');
    } else {
      img.setAttribute('src', figureLabel(index));
    }
  }
  const extensions = new Set([...viewableExtensions, ...canvasTextExtensions]);
  for (const link of doc.body.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href')!.trim();
    if (/^(?:https?:\/\/|mailto:|#)/i.test(href)) continue;
    let path = '';
    try { path = decodeURIComponent(href.split(/[?#]/, 1)[0]).replace(/^(?:\.\/)+/, ''); }
    catch { /* A malformed path keeps only the label. */ }
    if (!validCanvasPath(path) || path.startsWith('~/') || /(?:^|\/)\.thoughtdag\//i.test(path)
      || !extensions.has(path.split('.').at(-1)!.toLowerCase())) {
      omittedLinks++;
      link.removeAttribute('href');
    } else {
      localLinks++;
      link.setAttribute('href', path.split('/').map(encodeURIComponent).join('/').replace(/\(/g, '%28').replace(/\)/g, '%29'));
    }
  }
  const { markdown } = await extractDocument(doc, undefined, true);
  return { markdown, figures, localLinks, omittedImages, omittedLinks };
}

// ── reader pages: sanitized HTML rendered per page in same-origin,
// script-less iframes (selection readable, styles isolated, nothing runs) ──

const BASE_CSS = [
  ':root{color-scheme:light}',
  'html{margin:0;padding:0}html,body{overflow-x:hidden}',
  '::highlight(thoughtdag-ink){background-color:var(--tdag-ink,Mark);color:var(--tdag-ink-text,MarkText)}',
  '::highlight(ruler-destination){background-color:rgb(107 92 231 / 16%)}',
  'html[data-tdag-pen] a{pointer-events:none!important}',
  // Import only the pen rule. Native control and canvas rules must stay out of authored pages.
  cursorStyles.match(/^html\[data-tdag-pen\][^{]*\{[^{}]*\}/m)?.[0] ?? '',
  // Decks often suppress selection for slide gestures. Here they are static
  // reading surfaces, so a passage must be selectable before turning on the pen.
  'html[data-type-surface] body,html[data-type-surface] body :not(button,input,textarea,select,option){user-select:text!important}',
  // ancestor shells exist so the deck's descendant selectors still match a
  // detached slide; their own sizing/positioning must not (they were built
  // for a stage, we render a scroll)
  '[data-tdag-shell]{position:static !important;transform:none !important;width:auto !important;height:auto !important;min-height:0 !important;max-height:none !important;overflow:visible !important;display:block !important;margin:0 !important;padding:0 !important}',
  '[data-tdag-slide]{display:block !important;visibility:visible !important;opacity:1 !important;position:relative !important;inset:auto !important;transform:none !important;margin:0 auto !important}',
].join('\n');

function escapeAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function shellWrap(el: Element, inner: string): string {
  const tag = el.tagName.toLowerCase();
  const attrs = ['class', 'id', 'style']
    .map((a) => {
      const v = el.getAttribute(a);
      return v ? ` ${a}="${escapeAttr(v)}"` : '';
    })
    .join('');
  return `<${tag}${attrs} data-tdag-shell>${inner}</${tag}>`;
}

// Automatically displayed previews and offline exports use only embedded assets.
const embeddedPagePolicy = "default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:; base-uri 'none'; form-action 'none'";

export const htmlPreviewEscape = 'thoughtdag:html-preview-escape';

// Only built on an explicit click. The outer sandbox also constrains guest
// navigations. Neither frame shares an origin with the app or the other frame.
export function interactiveHtmlDocument(source: string, label: string, linkHash?: string): string {
  const head = (frames: string) => `<!doctype html><html data-type-surface="document-frame"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${embeddedPagePolicy}; script-src 'unsafe-inline'; worker-src 'none'; frame-src ${frames}">
    <meta name="referrer" content="no-referrer"><style>${documentTypography}</style>`;
  // srcdoc inherits the application's base URL. Set the initial hash before
  // a report reads it and keep its own in-page links inside the guest.
  const navigation = linkHash === undefined ? '' : `<script>
    (() => {
      const hash = ${JSON.stringify(linkHash).replaceAll('<', '\\u003c')};
      if (hash.startsWith('#')) history.replaceState(null, '', 'about:srcdoc' + hash);
      addEventListener('click', e => {
        const anchor = e.target.closest?.('a[href^="#"]');
        if (!anchor || e.defaultPrevented) return;
        e.preventDefault();
        location.hash = anchor.getAttribute('href');
      });
      addEventListener('keydown', e => {
        if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented ||
            document.querySelector('dialog[open], :popover-open')) return;
        parent.parent.postMessage('${htmlPreviewEscape}', '*');
      });
    })();
  </script>`;
  const guest = head("'none'") + navigation + source;
  return head('about:') + '<style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block}</style></head><body>' +
    '<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" aria-label="' + escapeAttr(label) +
    '" srcdoc="' + escapeAttr(guest).replaceAll('<', '&lt;') + '"></iframe></body></html>';
}

function pageDoc(styles: string, bodyHtml: string, bodyClass: string | null, bodyStyle: string | null, embeddedOnly = false, slide = false): string {
  const policy = embeddedOnly ? `<meta http-equiv="Content-Security-Policy" content="${embeddedPagePolicy}">` : '';
  const cls = bodyClass ? ` class="${escapeAttr(bodyClass)}"` : '';
  const bst = bodyStyle ? ` style="${escapeAttr(bodyStyle)}"` : '';
  // A standalone article keeps its authored margins. A detached slide still
  // normalizes the surrounding stage to the reader's page coordinates.
  const reset = 'body{margin:0;padding:0}';
  return `<!doctype html><html data-type-surface="document-frame"><head><meta charset="utf-8">${policy}<style>${reset}</style>${styles}<style>${slide ? reset : ''}\n${BASE_CSS}\n${documentTypography}</style></head><body${cls}${bst}>${bodyHtml}</body></html>`;
}

/** A passive chat preview has no working directory, links or active form
 * controls. Apply the same offline document policy as an embedded material. */
export async function chatHtmlDocument(source: string) {
  const { doc } = await sanitize(source);
  const image = chatImageReader();
  const styles = Array.from(doc.querySelectorAll('style'), el => {
    el.remove();
    return el.outerHTML;
  }).join('\n');
  for (const el of doc.querySelectorAll('audio,video,source,track,foreignObject,animate,animateTransform,set,noscript')) el.remove();
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of ['href', 'xlink:href', 'srcset', 'poster', 'autofocus', 'contenteditable', 'tabindex', 'target', 'download']) el.removeAttribute(attr);
    if (el.hasAttribute('src')) {
      const src = el.localName === 'img' && image(el.getAttribute('src'));
      if (src) el.setAttribute('src', src);
      else el.removeAttribute('src');
    }
    if (el.matches('button,input,select,textarea')) el.setAttribute('disabled', '');
  }
  if (!doc.body.textContent?.trim() && !doc.body.querySelector('svg,img[src],table,hr,button,input')) return;
  const zoomCursor = cursorStyles.match(/^\[data-cursor="zoom-in"\][^{]*\{[^{}]*\}/m)?.[0] ?? '';
  return pageDoc(styles + '<style>' + zoomCursor + '</style>', doc.body.innerHTML, doc.body.getAttribute('class'), doc.body.getAttribute('style'), true);
}

type ReadImages = (paths: string[]) => Promise<(string | null)[]>;

// Resolve filenames, not URLs. The host independently checks the document
// binding and every path component. Nothing is saved in the HTML or graph.
async function localImages(doc: Document, read: ReadImages) {
  const images = new Map<string, number>();
  doc.querySelectorAll('img[srcset], picture source[srcset]').forEach(el => el.removeAttribute('srcset'));
  for (const img of doc.images) {
    img.removeAttribute('data-tdag-image');
    const src = img.getAttribute('src')?.trim();
    if (!src || /^data:image\//i.test(src)) continue;
    img.removeAttribute('src');
    let path: string;
    try { path = decodeURIComponent(src.split(/[?#]/, 1)[0]).replace(/^(?:\.\/)+/, ''); }
    catch { continue; }
    if (!/\.(png|jpe?g|gif|webp)$/i.test(path) || /[:\\]/.test(path) ||
        path.split('/').some(part => !part || part === '.' || part === '..') || path.length > 4096) continue;
    if (!images.has(path) && images.size < 64) images.set(path, images.size);
    const index = images.get(path);
    if (index !== undefined) img.dataset.tdagImage = String(index);
  }
  if (!images.size) return;
  return read([...images.keys()]).catch(() => undefined);
}

export async function buildReaderPages(source: string, opts?: HtmlSourceOptions & {
  embeddedOnly?: boolean; readImages?: ReadImages;
}): Promise<ReaderPage[]> {
  const { doc, scriptOnly } = await sanitize(source, opts);
  // A drag starting on a link selects text in a reading surface. A click
  // still follows the host's normal link policy when the pen is off.
  for (const el of doc.querySelectorAll('a[href], [draggable]')) el.setAttribute('draggable', 'false');
  // Keep potentially large image data out of serialized srcdoc, including
  // when the same resource is used repeatedly across a slide deck.
  const images = !opts?.baseUrl && opts?.readImages ? await localImages(doc, opts.readImages) : undefined;
  const styles = Array.from(doc.querySelectorAll('style, link[rel="stylesheet" i]')).map((s) => s.outerHTML).join('\n');
  const bodyClass = doc.body?.getAttribute('class');
  const bodyStyle = doc.body?.getAttribute('style');
  const slides = detectSlides(doc);
  if (!slides) {
    return [{ page: null, images, scriptOnly, srcdoc: pageDoc(styles, doc.body?.innerHTML ?? '', bodyClass, bodyStyle, opts?.embeddedOnly) }];
  }
  return slides.map((slide, i) => {
    const copy = slide.cloneNode(true) as Element;
    copy.setAttribute('data-tdag-slide', '');
    let html = copy.outerHTML;
    for (let anc = slide.parentElement; anc && anc !== doc.body && anc.tagName !== 'HTML'; anc = anc.parentElement) {
      html = shellWrap(anc, html);
    }
    return { page: i + 1, images, srcdoc: pageDoc(styles, html, bodyClass, bodyStyle, opts?.embeddedOnly, true) };
  });
}
