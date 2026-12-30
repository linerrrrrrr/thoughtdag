/** The rendered PDF page and its proposed resize must use the same column. */
export function pdfPageWidth(column: number) {
  return Math.max(160, Math.min(900, column - 32));
}

/** Use the full sheet stack for vertical distances. Rounding the viewport
 * height to CSS pixels magnifies errors on distant pages at fractional zoom. */
export function pdfStackScale(stack: HTMLElement | null) {
  return stack?.offsetHeight ? stack.getBoundingClientRect().height / stack.offsetHeight : 0;
}

/** Fit the authored page, excluding the iframe's own previous height. A
 * speculative width must leave the live page's zoom and selection intact. */
export function fitHtmlPage(frame: HTMLIFrameElement, preview = false) {
  const doc = frame.contentDocument;
  const column = frame.clientWidth;
  if (!doc?.body || !doc.defaultView || !column) return;
  const body = doc.body;
  const previous = body.style.getPropertyValue('--document-fit-zoom');
  const fitted = body.hasAttribute('data-fit-to-column');
  try {
    delete body.dataset.fitToColumn;
    const style = doc.defaultView.getComputedStyle(body);
    const width = body.getBoundingClientRect().left + Math.max(body.scrollWidth, body.offsetWidth)
      + (parseFloat(style.marginRight) || 0);
    if (width > column + 2) {
      body.style.setProperty('--document-fit-zoom', String(column / width));
      body.dataset.fitToColumn = '';
    }
    const zoom = parseFloat(style.zoom) || 1;
    const bounds = body.getBoundingClientRect();
    const bottom = Math.max(bounds.bottom, bounds.top + body.scrollHeight * zoom)
      + (parseFloat(style.marginBottom) || 0) * zoom;
    return Math.max(40, Math.ceil(bottom) + 2);
  } finally {
    if (preview) {
      body.style.setProperty('--document-fit-zoom', previous);
      body.toggleAttribute('data-fit-to-column', fitted);
    }
  }
}

function readingHeight(viewport: HTMLElement) {
  const content = viewport.firstElementChild;
  // Loading notices, streamed replacements and live editors are temporary.
  if (!(content instanceof HTMLElement) || !content.matches(
    '.markdown-body, [data-file-text-preview], [data-link-text], img, [data-html-pages], .pdf-document-pages, [data-document-rich-body]',
  )) return;
  if (content instanceof HTMLImageElement && !content.naturalWidth) return;
  let height = content.offsetHeight;
  if (!height) return;
  // Embedded documents refit asynchronously after a width change. Include
  // the new page heights while keeping the existing captions and gaps.
  if (content.hasAttribute('data-html-pages')) {
    const frames = content.querySelectorAll<HTMLIFrameElement>('iframe[data-html-material]');
    if (!frames.length) return;
    for (const frame of frames) {
      if (!frame.hasAttribute('data-html-loaded')) return;
      if (frame.clientWidth === Number(frame.dataset.htmlWidth)) continue;
      const next = fitHtmlPage(frame, true);
      if (!next) return;
      height += next - frame.offsetHeight;
    }
  } else if (content.classList.contains('pdf-document-pages')) {
    const pages = content.querySelectorAll<HTMLElement>('[data-pdf-page]');
    if (!pages.length) return;
    const width = pdfPageWidth(viewport.offsetWidth) * (Number(content.dataset.pdfZoom ?? 100) / 100);
    for (const page of pages) {
      if (!page.hasAttribute('data-pdf-sized')) return;
      const current = parseFloat(page.style.width);
      if (!current) return;
      height += parseFloat(page.style.height) * (width / current - 1);
    }
  }
  return height * (content.currentCSSZoom || 1) / (viewport.currentCSSZoom || 1);
}

/** Replace only the scrollable windows with their natural contents. Reading
 * scrollHeight on an oversized window would count its empty tail as prose.
 * Keep the windows mounted and their scroll positions intact throughout. */
export function measureMaterialContentHeight(root: HTMLElement | null, shortHeight: number, width?: number) {
  if (!root?.isConnected || root.dataset.nodeDetailLevel !== 'full') return;
  const bodies = root.querySelectorAll<HTMLElement>('.material-content [data-content-body]');
  if (!bodies.length) return;
  const previousWidth = root.style.width;
  const previousHeight = root.style.height;
  const shellWidth = root.style.getPropertyValue('--node-shell-width');
  const reflow = width !== undefined && Math.abs(root.offsetWidth - width) > .5;
  const short = root.dataset.materialShort;
  const tight = root.dataset.materialTight;
  const region = bodies[0].closest<HTMLElement>('.material-content')!;
  // Below the short-card threshold the title moves into the header. Use a
  // temporary copy of just that label to measure the regular row, leaving
  // every interactive element and embedded document in place.
  const title = short ? root.querySelector('.material-header:not(.material-file-header) .material-node-name')
    : region.querySelector<HTMLElement>(':scope > .material-node-name');
  const probe = short && title ? title.cloneNode(true) as HTMLElement : undefined;
  let hiddenTitle: HTMLElement | undefined;
  const rootZoom = root.currentCSSZoom || 1;
  const read = () => {
    // A regular header plus its title can exceed the entire starting height.
    // Give the fixed rows room before subtracting the available viewport.
    if (short && bodies[0].clientHeight === 0) root.style.height = `${shortHeight + 1}px`;
    let height = root.offsetHeight;
    for (const body of bodies) {
      const natural = readingHeight(body);
      if (!natural) return;
      height += (natural - body.clientHeight) * (body.currentCSSZoom || 1) / rootZoom;
    }
    return Math.ceil(height);
  };
  try {
    if (reflow) {
      root.style.width = `${width}px`;
      root.style.setProperty('--node-shell-width', root.style.width);
    }
    if (short) delete root.dataset.materialShort;
    if (tight) delete root.dataset.materialTight;
    if (probe) region.prepend(probe);
    const regular = read();
    if (!regular || regular > shortHeight) return regular;
    root.dataset.materialShort = 'true';
    probe?.remove();
    if (!short && title instanceof HTMLElement) {
      hiddenTitle = title;
      hiddenTitle.style.display = 'none';
    }
    const compact = read();
    if (!compact || compact > 160) return compact;
    root.dataset.materialTight = 'true';
    return read();
  } finally {
    probe?.remove();
    hiddenTitle?.style.removeProperty('display');
    if (short) root.dataset.materialShort = short;
    else delete root.dataset.materialShort;
    if (tight) root.dataset.materialTight = tight;
    else delete root.dataset.materialTight;
    if (root.style.height !== previousHeight) root.style.height = previousHeight;
    if (reflow) {
      root.style.width = previousWidth;
      root.style.setProperty('--node-shell-width', shellWidth);
    }
  }
}
