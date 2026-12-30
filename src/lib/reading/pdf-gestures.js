// Coordinate one active lens and reading frame across mounted PDF surfaces.
// The owning React views register explicitly. No polling or document-wide DOM scans.
import { compact, recordKey } from './model';
import { appendPdfActivity, pdfActivity, pdfProgress, savePdfProgress, selectionCheckpoint } from './records';
import { watchSelection } from './native-selection';
import { readPdfTextSelection } from '../pdf-text-selection';
import { createPath, observeSelections } from './observed-gap';
import { createCursor } from './pdf-lens';

const q = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const geom = (el) => el.getBoundingClientRect();
const px = (n) => Math.round(100 * n) / 100 + 'px';

export function createGestureEngine({ pref, save, canRecord, language }) {
  const hooks = new AbortController();
  const on = (target, event, fn) =>
    target.addEventListener(event, fn, { capture: true, passive: false, signal: hooks.signal });
  const session = crypto.randomUUID().slice(0, 12);
  let eventId = 0;
  let batch = null;
  function paused(v) {
    return !canRecord(v.book);
  }
  function journal(v, kind, meta = {}, at = Date.now()) {
    if (!v || paused(v)) return;
    const event = [[v.book.key, at, session, ++eventId], { kind, surface: v.detail ? 'detail' : 'node', ...meta }];
    if (batch) batch.push(event);
    else appendPdfActivity(v.book.source, [event]);
  }
  function saveProgress(v, change) {
    if (!paused(v)) savePdfProgress(v.book.source, change);
  }
  const guide = document.createElement('div');
  guide.dataset.focusGuide = '';
  guide.hidden = true;
  guide.setAttribute('aria-hidden', 'true');
  for (const [s, dir] of Object.entries({
    n: 'height',
    s: 'height',
    w: 'width',
    e: 'width',
    nw: 'diagonal',
    ne: 'antidiagonal',
    sw: 'antidiagonal',
    se: 'diagonal',
  })) {
    const g = document.createElement('i');
    g.dataset.side = s;
    g.dataset.cursor =
      dir === 'height'
        ? 'resize-height'
        : dir === 'width'
          ? 'resize-width'
          : dir === 'diagonal'
            ? 'resize-diagonal'
            : 'resize-antidiagonal';
    if (s.length === 2) g.className = 'diag';
    guide.append(g);
  }
  document.body.append(guide);
  const svg = (d) =>
    '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.55" aria-hidden="true"><path d="' +
    d +
    '"/></svg>';
  const copyFor = (zh, en) => (language === 'en' ? en : zh);
  const variants = [
    ['四角', 'Corners'],
    ['细框', 'Outline'],
    ['浅底', 'Tint'],
    ['双线', 'Lines'],
  ];
  const badges = [
    'M7 4H3v4M13 4h4v4M3 12v4h4M17 12v4h-4',
    'M3 4h14v12H3Z',
    'M3 7h14M3 10h14M3 13h14',
    'M3 4h14M3 16h14',
  ];
  let variant = clamp(Math.trunc(pref('style', 0)) || 0, 0, variants.length - 1);
  let keysSuspended = false;
  let active = null,
    box = null,
    rect = null,
    following = null,
    resize = null,
    press = null,
    hideTimer,
    frameRequest = 0;
  const views = new Map();
  const cursor = createCursor(
    {
      get active() {
        return active;
      },
      get box() {
        return box;
      },
      get rect() {
        return rect;
      },
      get press() {
        return press;
      },
      get eventId() {
        return eventId;
      },
    },
    {
      pref,
      save,
      saveProgress,
      clamp,
      blocked,
      guide,
      visible,
      pageAt,
      geom,
      q,
      all,
      copyFor,
      svg,
      focus,
      views,
      on,
      indexPage,
      appendSlice,
      session,
      saveSelection,
      journal,
      settle,
      activate,
      position,
      stop,
      finishMove,
      end,
      setAid,
      inSelection,
      tip,
      scheduleSample,
    }
  );
  const gaps = observeSelections({ visible, layersInRect, indexPage, journal, paused, blocked, guide });
  const detailView = () => [...views.values()].find((v) => v.detail && v.el.isConnected);
  const viewAt = (target) => views.get(target?.closest?.('[data-pdf-document]'));
  const inStats = (target) =>
    target?.closest?.(
      '[data-history-card],[data-review-controls],[data-heat-map],[data-reading-popup],[data-reading-slot],.side-chat-rail'
    );
  // Capture runs before the card's own handlers, including overview jumps.
  function suspendForStats() {
    if (!active) return;
    keysSuspended = true;
    pauseReading();
  }
  function inSelection() {
    return window.getSelection()?.isCollapsed === false;
  }
  function ignoreKeys(el) {
    return !!el?.closest?.(
      'input,textarea,select,[contenteditable=true],[role=menu],[role=combobox],[role=textbox],[role=listbox],.side-chat-rail,.side-chat-window'
    );
  }
  function blocked() {
    return (
      !!q('[role=alertdialog],[role=menu],[role=listbox],[data-pdf-comment-editor],[data-editor-frame]:focus-within') ||
      all('[role=dialog]').some((m) => m.getClientRects().length && !m.contains(active?.view) && !m.contains(active?.waveGroup))
    );
  }

  function hide() {
    guide.removeAttribute('data-on');
    clearTimeout(hideTimer);
  }
  function wake() {
    if (!active?.enabled || guide.hidden) return;
    guide.setAttribute('data-on', '');
    clearTimeout(hideTimer);
    if (!resize) hideTimer = setTimeout(hide, 1300);
  }
  function release() {
    following = press = resize = null;
    guide.removeAttribute('data-follow');
    guide.removeAttribute('data-resize');
    guide.removeAttribute('data-selecting');
  }
  function focus(v) {
    if (!v?.view.isConnected) return;
    if (active === v && box && !v.dirty && !guide.hidden && !blocked()) return;
    if (active !== v) {
      gaps.cancel();
      cursor.leave(active);
      end();
      release();
      hide();
      stop();
      finishMove();
      camera.disconnect();
      if (!v.detail) {
        for (const host of [v.el.closest('.react-flow__node'), v.el.closest('.react-flow__viewport')]) {
          if (host) camera.observe(host, { attributes: true, attributeFilter: ['style'] });
        }
      }
      active = v;
      box = rect = null;
      v.interacted = false;
      v.selectionPass = null;
      guide.toggleAttribute('data-detail', v.detail);
    }
    layout();
  }
  function focusBody(v) {
    if (v?.view.isConnected) {
      keysSuspended = false;
      v.view.tabIndex = -1;
      v.view.style.outline = 'none';
      v.view.focus({ preventScroll: true });
    }
  }

  // A document remembers the preferred aid. Only the surface with the open card activates it.
  function setAid(v, mode) {
    if (!v.reviewing) return;
    gaps.cancel();
    if (active !== v) focus(v);
    cursor.pause();
    const start = mode === 'wave' ? cursor.origin(v) : null;
    const resumeFrame = v.wave && mode === 'guide' && !v.reanchor;
    end();
    release();
    stop();
    finishMove();
    v.selectionPass = null;
    v.interacted = false;
    v.book.aid = mode;
    saveProgress(v, { aid: mode });
    if (mode !== 'off' && !q('[data-pdf-mode="read"][aria-pressed="true"]', v.el))
      q('[data-pdf-mode="read"]', v.el)?.click();
    sync(v);
    v.dirty = true;
    layout();
    if (v.enabled) {
      if (resumeFrame) cursor.toFrame(v);
      wake();
      activate(v, 'guide');
      settle();
    }
    if (v.wave) cursor.start(v, start);
  }

  function createTools(v) {
    const group = document.createElement('div');
    group.dataset.readingTools = '';
    group.className = 'text-control';
    const section = (parent, cls, label) => {
      const el = document.createElement('div');
      el.className = cls;
      el.setAttribute('role', 'group');
      el.setAttribute('aria-label', label);
      parent.append(el);
      return el;
    };
    const btn = (parent, name, label, html, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pdf-document-tool text-control';
      b.dataset.action = name;
      b.setAttribute('aria-label', label);
      b.dataset.tooltip = label;
      b.innerHTML = html;
      b.onpointerdown = (e) => e.stopPropagation();
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = (e) => {
        e.stopPropagation();
        if (!v.reviewing) return;
        focus(v);
        fn(e);
        sync(v);
        focusBody(v);
      };
      parent.append(b);
      return b;
    };
    const aids = section(group, 'pdf-reading-aids', copyFor('辅助阅读', 'Reading aids'));
    const frameName = copyFor('聚焦框', 'Focus frame');
    const frame = section(aids, 'pdf-reading-frame', frameName);
    const frameLabel = svg('M2 5h16v10H2zM5 10h10') + '<span>' + frameName + '</span>';
    v.toggle = btn(frame, 'guide', copyFor('显示或关闭聚焦框', 'Toggle focus frame'), frameLabel, () => {
      setAid(v, v.enabled ? 'off' : 'guide');
    });
    v.styleBtn = btn(frame, 'style', copyFor('切换聚焦框样式', 'Change focus frame style'), '', () => {
      variant = (variant + 1) % variants.length;
      save('style', variant);
      if (!v.enabled) setAid(v, 'guide');
      for (const other of views.values()) sync(other);
      layout();
      wake();
      activate(v, 'guide');
      settle();
    });
    const lens = svg('M15 8.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM13.2 13.2 18 18M6 11l2.5-5.5L11 11M7 9.5h3');
    v.waveSlot = section(aids, 'pdf-reading-wave', copyFor('逐字镜', 'Text lens'));
    v.waveBtn = btn(
      v.waveSlot,
      'wave',
      copyFor('逐字镜 · ← → 推进', 'Text lens · ← → to move'),
      lens + '<span>' + copyFor('逐字镜', 'Text lens') + '</span>',
      () => setAid(v, v.wave ? 'off' : 'wave')
    );

    v.tools = group;
    cursor.mount(v);
  }
  function sync(v) {
    v.enabled = v.reviewing && v.book.aid === 'guide';
    v.wave = v.reviewing && v.book.aid === 'wave';
    if (!v.tools) return;
    if (!v.wave) v.el.removeAttribute('data-wave-position');
    v.toggle.setAttribute('aria-pressed', String(v.enabled));
    v.waveBtn.setAttribute('aria-pressed', String(v.wave));
    v.el.toggleAttribute('data-wave', v.wave);
    cursor.controls(v);
    const label = copyFor('切换聚焦框样式', 'Change focus frame style') + ' · ' + copyFor(...variants[variant]);
    if (v.styleBtn.dataset.tooltip !== label) {
      v.styleBtn.dataset.tooltip = label;
      v.styleBtn.setAttribute('aria-label', label);
      v.styleBtn.innerHTML = svg(badges[variant]);
    }
  }
  const resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const v = viewAt(entry.target);
      if (v) v.dirty = true;
    }
    queue();
  });
  const camera = new MutationObserver(() => {
    if (active && !active.detail) queue();
  });
  function mount({ el, source, project, detail, onSelection, zoom }) {
    const key = recordKey(source);
    const sibling = [...views.values()].find((w) => w.book.project === project && w.book.key === key);
    const progress = pdfProgress(source) ?? {};
    const book = sibling?.book ?? {
      project,
      key,
      source,
      id: source.nodeId,
      file: source.fileId,
      aid: progress.aid ?? 'guide',
      bookmark: progress.bookmark,
    };
    const view = q('.pdf-page-viewport', el);
    const sc = view.closest('[data-reader-body]') || view;
    const v = {
      book,
      el,
      view,
      detail,
      sc,
      zoom,
      lastX: sc.scrollLeft,
      onSelection,
      dirty: true,
      reviewing: false,
      enabled: false,
      wave: false,
      shape: book.shape,
    };
    views.set(el, v);
    cursor.install(v);
    resizeObserver.observe(view);
    if (sc !== view) resizeObserver.observe(sc);
    const observer = new MutationObserver((entries) => {
      if (active !== v) return;
      if (
        entries.some(
          (entry) =>
            entry.type === 'attributes' ||
            entry.target.matches('.tdag-textlayer') ||
            [...entry.addedNodes, ...entry.removedNodes].some((n) =>
              n.matches?.(
                '.tdag-textlayer,[data-clip-overlay],.pdf-document-pages,[data-pdf-page],canvas.pdf-document-canvas'
              )
            )
        )
      )
        queue();
    });
    observer.observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-pressed', 'data-clip-overlay', 'data-pdf-sized', 'data-pdf-zoom'],
    });
    if (detail || el.contains(document.activeElement)) focus(v);
    queue();
    return () => {
      observer.disconnect();
      v.releaseSelection?.();
      clearTimeout(v.timer);
      clearTimeout(v.sampleTimer);
      resizeObserver.unobserve(view);
      if (sc !== view) resizeObserver.unobserve(sc);
      if (active === v) {
        deactivate();
        if (detail) {
          const canvas = [...views.values()].find((other) => other.book === book && !other.detail);
          if (canvas?.el.isConnected) focus(canvas);
        }
      }
      views.delete(el);
      el.removeAttribute('data-wave');
      el.removeAttribute('data-wave-position');
      if (v.reviewing) el.removeAttribute('data-heat');
    };
  }
  function deactivate() {
    if (!active) return;
    pauseReading();
    cursor.leave(active);
    camera.disconnect();
    active = box = rect = null;
    guide.hidden = true;
  }
  function scaleBox(v) {
    const { view, sc } = v;
    if (!sc.offsetHeight || !sc.offsetWidth) {
      v.factor = v.factorX = 1;
      return;
    }
    const pages = q('.pdf-document-pages', view);
    v.zoom = Number(pages?.dataset.pdfZoom || 100) / 100;
    const b = geom(sc);
    v.factor = b.height / Math.max(1, sc.offsetHeight);
    v.factorX = b.width / Math.max(1, sc.offsetWidth);
  }
  function visible(v) {
    const r = geom(v.sc),
      a = geom(v.view);
    const top = Math.max(1, r.top, a.top, geom(q('.pdf-document-controls', v.el)).bottom);
    const bottom = Math.min(innerHeight - 1, r.top + v.sc.clientHeight * v.factor, a.bottom);
    const dock = !v.detail && q('[data-reader-docked]');
    const l = Math.max(1, r.left, a.left, dock ? geom(dock).right : 0),
      right = Math.min(innerWidth - 1, r.left + v.sc.clientWidth * v.factorX, a.right);
    if (!Number.isFinite(bottom - top + right - l) || bottom - top < 46 || right - l < 70) return;
    return { left: l, right, top, bottom, width: right - l, height: bottom - top };
  }
  // The live PDF mounts cheap wrappers for every page. Search by height, then inspect only hit pages.
  function pageAt(v, y) {
    const last = v.currentPage;
    if (last?.isConnected) {
      const b = geom(last);
      if (b.top <= y && y <= b.bottom) return last;
    }
    const list = v.sheets?.isConnected ? v.sheets : (v.sheets = q('.pdf-document-pages', v.view));
    if (!list?.children.length) return;
    let l = 0,
      h = list.children.length - 1;
    while (l < h) {
      const i = (l + h) >> 1;
      if (geom(list.children[i]).bottom < y) l = i + 1;
      else h = i;
    }
    v.currentPage = q('[data-pdf-page]', list.children[l]);
    return v.currentPage;
  }
  function* layersInRect(v, r) {
    const first = pageAt(v, r.top);
    for (let wrap = first?.parentElement; wrap; wrap = wrap.nextElementSibling) {
      if (geom(wrap).top >= r.bottom) break;
      const layer = q('.tdag-textlayer', wrap);
      if (layer) yield layer;
    }
  }

  // Use the native PDF tool's anchor calculation, cache and zoom limits.
  function stepZoom(v, dir) {
    const sel = dir === 0 ? '[data-page-reset]' : dir > 0 ? '[data-page-plus]' : '[data-page-minus]';
    const button = q(sel, v.el);
    if (!button || button.disabled) return;
    cursor.pause();
    end();
    stop();
    release();
    button.click();
    v.dirty = true;
    queue();
  }
  function queue() {
    if (frameRequest) return;
    frameRequest = requestAnimationFrame(() => {
      frameRequest = 0;
      layout();
    });
  }
  function layout() {
    try {
      layoutGuide();
    } finally {
      cursor.layout(active);
    }
  }
  function layoutGuide() {
    for (const v of views.values())
      if (v.el.isConnected && (v === active || v.dirty || !v.factor)) {
        scaleBox(v);
        v.dirty = false;
      }
    const v = active;
    if (!v || !v.el.isConnected || blocked() || q('[data-pdf-region-layer][data-clip-overlay]', v.el)) {
      end();
      hide();
      release();
      box = null;
      guide.hidden = true;
      return;
    }
    const a = visible(v);
    if (!a) {
      box = null;
      guide.hidden = true;
      end();
      return;
    }
    const page = pageAt(v, a.top + a.height * 0.4);
    if (!page) {
      box = null;
      guide.hidden = true;
      end();
      return;
    }
    const paper = geom(page);
    if (paper.width < 50) return;
    const left = Math.max(a.left + 5, paper.left + 4),
      right = Math.min(a.right - 5, paper.right - 4);
    if (right - left < 50) {
      box = null;
      guide.hidden = true;
      end();
      return;
    }
    const pitch = paper.width * (v.linePitch ?? 0.033);
    if (!v.linePitch) {
      const rows = all('.tdag-textlayer span', page)
        .filter((s) => s.textContent.trim())
        .slice(0, 24)
        .map(geom);
      const steps = rows
        .slice(1)
        .map((row, i) => row.top - rows[i].top)
        .filter((step) => step > paper.width * 0.012 && step < paper.width * 0.08)
        .sort((a, b) => a - b);
      if (steps.length) v.linePitch = steps[Math.floor(steps.length / 2)] / paper.width;
    }
    const newBox = { l: left, r: right, t: a.top + 6, b: a.bottom - 6, pitch, area: a };
    const canShow = v.enabled && !!q('[data-pdf-mode=read][aria-pressed=true]', v.el);
    const was = guide.hidden;
    const changed = !box || ['l', 'r', 't', 'b', 'pitch'].some((k) => Math.abs(box[k] - newBox[k]) > 0.45);
    if (changed) end();
    box = newBox;
    if (!canShow) {
      if (!guide.hidden) {
        end();
        hide();
        if (!press) release();
      }
      guide.hidden = true;
      if (changed && !press) settle();
      return;
    }
    if (!v.shape) {
      if (!q('.tdag-textlayer span', page) && !v.awaited) {
        guide.hidden = true;
        if (!v.timer)
          v.timer = setTimeout(() => {
            v.awaited = true;
            queue();
          }, 750);
        return;
      }
      let y = a.top + a.height * 0.36;
      const line = all('.tdag-textlayer span', page).find((el) => {
        if (!el.textContent.trim()) return false;
        const r = geom(el);
        return (
          r.y + r.height * 0.5 > a.top + pitch * 0.7 &&
          r.y + r.height * 0.5 < Math.min(a.bottom - pitch * 0.7, a.top + a.height * 0.65) &&
          r.width > paper.width * 0.28
        );
      });
      if (line) {
        const r = geom(line);
        y = r.y + r.height * 0.5;
      }

      v.shape = { x: 0.5, y: clamp((y - box.t) / (box.b - box.t), 0.05, 0.95), width: 0.86, height: 1.13 };
    }
    if ((!resize && !following) || !rect || changed) {
      const s = v.shape,
        bw = right - left,
        bh = box.b - box.t;
      const w = clamp(bw * s.width, Math.min(45, bw), bw),
        h = clamp(s.height * pitch, Math.min(14, bh), bh);
      rect = {
        left: clamp(left + bw * s.x - w / 2, left, right - w),
        top: clamp(box.t + bh * s.y - h / 2, box.t, box.b - h),
        w,
        h,
      };
    }
    paint();
    if (was || changed) settle();
  }
  function paint() {
    if (!box || !rect) return;
    const z = document.body.currentCSSZoom || 1;
    guide.dataset.style = String(variant);
    Object.assign(guide.style, {
      left: px(rect.left / z),
      top: px(rect.top / z),
      width: px(rect.w / z),
      height: px(rect.h / z),
    });
    guide.hidden = false;
  }
  function remember() {
    if (!active || !rect || !box) return;
    const { l, r, t, b, pitch } = box,
      { left, top, w, h } = rect;
    active.shape = {
      x: (left + w / 2 - l) / (r - l),
      y: (top + h / 2 - t) / (b - t),
      width: w / (r - l),
      height: h / pitch,
    };
    active.book.shape = active.shape;
  }
  // A navigation records actual movement, never an implied read of the skipped text.
  let navigation = null,
    navTimeout = 0;
  function activate(v, reason) {
    v.interacted = true;
    v.cause = reason;
    v.until = performance.now() + 30000;
    v.selectionPass = null;
  }
  function position(v) {
    if (!v?.view.isConnected || !box) return;
    const a = box.area;
    const y = v.enabled && !guide.hidden && rect ? rect.top + rect.h * 0.5 : a.top + a.height * 0.5;
    const page = pageAt(v, y);
    if (!page) return;
    const b = geom(page);
    if (y < b.top || y > b.bottom || !b.height) return;
    return [Number(page.dataset.page), Math.round((10000 * (y - b.top)) / b.height)];
  }
  function finishMove() {
    clearTimeout(navTimeout);
    if (!navigation) return;
    const { v, at, from, dir, unit, n, initial } = navigation;
    navigation = null;
    const delta = Math.round(v.sc.scrollTop - initial);
    if (!delta) return;
    journal(v, 'navigate', { dir, unit, n, from, to: active === v ? position(v) : undefined, delta }, at);
  }
  function arm(v, unit, dir) {
    if (navigation && (navigation.v !== v || navigation.dir !== dir || navigation.unit !== unit)) finishMove();
    if (!navigation) navigation = { v, at: Date.now(), from: position(v), initial: v.sc.scrollTop, dir, unit, n: 0 };
    navigation.n++;
    clearTimeout(navTimeout);
    navTimeout = setTimeout(finishMove, 195);
  }
  let moving = 0,
    goal = 0;
  function stop() {
    if (moving) cancelAnimationFrame(moving);
    moving = 0;
  }
  function distance(v) {
    const scale = v.factor || 1;
    const density = (v.sc.currentCSSZoom || 1) * (window.devicePixelRatio || 1);
    return Math.max(1, Math.round((box.pitch / scale) * density) / density);
  }
  function key(e) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || !['ArrowDown', 'PageDown', ' '].includes(e.key))
      gaps.cancel();
    const v = active;
    if (inStats(e.target)) return;
    if (
      keysSuspended ||
      !v ||
      !v.el.isConnected ||
      e.isComposing ||
      e.defaultPrevented ||
      e.altKey ||
      ignoreKeys(e.target) ||
      blocked() ||
      q('[data-pdf-comment-editor],[data-pdf-region-layer][data-clip-overlay]') ||
      resize ||
      press
    )
      return;
    // Leave canvas shortcuts to the canvas, and all editor keys to the focused field.
    if (!v.el.contains(e.target) && !(v.detail && e.target === document.body)) return;
    if (v.reviewing && cursor.key(v, e)) return;
    if (e.ctrlKey || e.metaKey) {
      if (!['=', '+', '-', '0'].includes(e.key) || !document.hasFocus()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === '0') stepZoom(v, 0);
      else stepZoom(v, e.key === '-' ? -1 : 1);
      return;
    }
    if (!v.reviewing || e.shiftKey || !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key) || !box) return;
    if (e.target?.closest?.('button:not(.pdf-document-tool),[role=slider],[role=spinbutton],video,audio')) return;
    if (
      !v.detail &&
      e.target !== document.body &&
      !v.el.contains(e.target) &&
      !e.target?.closest?.('.react-flow__node')
    )
      return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cursor.navigation(v);
    const dir = e.key.endsWith('Down') ? 1 : -1;
    const step = distance(v),
      count = e.key.startsWith('Page') ? Math.max(1, Math.floor(box.area.height / (step * v.factor)) - 1) : 1;
    const sc = v.sc,
      from = sc.scrollTop;
    const nextGoal = clamp((moving ? goal : from) + dir * step * count, 0, sc.scrollHeight - sc.clientHeight);
    if (nextGoal === (moving ? goal : from)) return;
    end();
    activate(v, 'key');
    arm(v, e.key.startsWith('Page') ? 'page' : 'line', dir);
    goal = nextGoal;
    stop();
    const at = performance.now(),
      ms = matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 92;
    const frame = (t) => {
      if (!sc.isConnected || active !== v) {
        moving = 0;
        return;
      }
      const f = ms ? clamp((t - at) / ms, 0, 1) : 1;
      sc.scrollTop = from + (goal - from) * (1 - (1 - f) ** 3);
      if (f < 1) moving = requestAnimationFrame(frame);
      else {
        moving = 0;
        settle();
      }
    };
    moving = requestAnimationFrame(frame);
  }
  on(window, 'keydown', key);
  on(document, 'focusin', (e) => {
    if (inStats(e.target)) return suspendForStats();
    const v = viewAt(e.target);
    if (v) {
      keysSuspended = !v.view.contains(e.target);
      focus(v);
    } else if (active && !guide.contains(e.target)) {
      keysSuspended = true;
      pauseReading();
    }
  });
  on(window, 'wheel', (e) => {
    const v = viewAt(e.target) || (guide.contains(e.target) ? active : null);
    if (v !== active || e.deltaY < 0 || e.deltaX || e.ctrlKey || e.metaKey) gaps.cancel();
    if (inStats(e.target)) return suspendForStats();
    if (e.target.closest?.('.side-chat-window')) return;
    const controls = e.target.closest?.('.pdf-document-controls');
    if (controls && controls.scrollHeight > controls.clientHeight) return;
    if (!v || e.altKey || blocked()) return;
    keysSuspended = false;
    if (active !== v) focus(v);
    cursor.navigation(v);
    stop();
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      stepZoom(v, (e.deltaY || e.deltaX) < 0 ? 1 : -1);
    } else {
      if (e.deltaY) {
        end();
        activate(v, 'wheel');
        arm(v, 'wheel', Math.sign(e.deltaY));
        settle();
      }
      if (guide.contains(e.target) && box) {
        e.preventDefault();
        e.stopImmediatePropagation();
        v.sc.scrollBy(e.deltaX, (e.deltaY * (e.deltaMode === 1 ? box.pitch : 1)) / (v.factor || 1));
      }
    }
    wake();
  });
  on(document, 'scroll', (e) => {
    if (e.target !== active?.sc) return;
    gaps.scroll();
    end();
    // Vertical movement leaves the guide fixed. Relayout only if the paper moves horizontally.
    if (active.lastX !== active.sc.scrollLeft) {
      active.lastX = active.sc.scrollLeft;
      queue();
    }
    if (navigation) {
      clearTimeout(navTimeout);
      navTimeout = setTimeout(finishMove, 145);
    }
    if (!moving) settle();
  });
  const inside = (x, y) => rect && x > rect.left && x < rect.left + rect.w && y > rect.top && y < rect.top + rect.h;
  let mouseX, mouseY;
  on(window, 'pointermove', (e) => {
    if (e.pointerType !== 'mouse' || (e.clientX === mouseX && e.clientY === mouseY && !e.movementX && !e.movementY))
      return;
    mouseX = e.clientX;
    mouseY = e.clientY;
    if (resize) {
      if (e.pointerId !== resize.id || !box) return;
      const { start, side, x, y } = resize,
        dx = mouseX - x,
        dy = mouseY - y;
      const right = start.left + start.w,
        bottom = start.top + start.h;
      const l = side.includes('w') ? clamp(start.left + dx, box.l, right - Math.min(start.w, 40)) : start.left;
      const t = side.includes('n') ? clamp(start.top + dy, box.t, bottom - Math.min(start.h, 14)) : start.top;
      const r = side.includes('e') ? clamp(right + dx, l + Math.min(start.w, 40), box.r) : right;
      const b = side.includes('s') ? clamp(bottom + dy, t + Math.min(start.h, 14), box.b) : bottom;
      rect = { left: l, top: t, w: r - l, h: b - t };
      paint();
      return;
    }
    const v = viewAt(e.target);
    if (!v || inStats(e.target) || press || (active?.wave && active !== v) || (!v.detail && detailView() && active !== v))
      return;
    if (v !== active && !press && !e.buttons && !following && v.enabled) focus(v);
    if (active !== v || guide.hidden) return;
    wake();
    if (!following || e.buttons || press || !v.view.contains(e.target) || !rect || !box) return;
    end();
    activate(v, 'guide');
    rect.left = clamp(e.clientX - following.dx, box.l, box.r - rect.w);
    rect.top = clamp(e.clientY - following.dy, box.t, box.b - rect.h);
    paint();
    settle();
  });
  on(window, 'pointerdown', (e) => {
    if (inStats(e.target)) return suspendForStats();
    const prior = gaps.take(viewAt(e.target));
    if (e.pointerType !== 'mouse' || e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.target.closest?.('[data-wave-tools]')) return;
    cursor.beforePointer(e);
    const grip = e.target.closest?.('[data-focus-guide] [data-side]');
    if (grip && box && rect && !guide.hidden) {
      e.preventDefault();
      e.stopImmediatePropagation();
      end();
      stop();
      resize = { id: e.pointerId, side: grip.dataset.side, x: e.clientX, y: e.clientY, start: { ...rect }, grip };
      grip.setPointerCapture(e.pointerId);
      guide.setAttribute('data-resize', '');
      wake();
      return;
    }
    const v = viewAt(e.target);
    if (!v) {
      if (following) remember();
      if (!e.target.closest?.('[data-material-reader],[data-focus-guide]')) keysSuspended = true;
      if (active) active.interacted = false;
      release();
      end();
      if (!e.target.closest?.('[data-reader-resize],[data-material-reader],[role=menu]') && !detailView()) {
        deactivate();
      }
      return;
    }
    keysSuspended = false;
    if (!v.view.contains(e.target) || blocked() || e.target.closest('button,input,textarea,a')) return;
    focus(v);
    stop();
    end();
    finishMove();
    const mode = q('[data-pdf-mode][aria-pressed=true]', v.el)?.dataset.pdfMode;
    if (!['read', 'highlight'].includes(mode)) return;
    // A second drag inside the previous range must start a new selection,
    // not a native drag-and-drop operation on the existing text.
    const previous = getSelection();
    if (
      e.target.closest('.tdag-textlayer') &&
      previous?.rangeCount &&
      !previous.isCollapsed &&
      v.view.contains(previous.getRangeAt(0).commonAncestorContainer)
    )
      previous.removeAllRanges();
    activate(v, 'pointer');
    wake();
    press = {
      id: e.pointerId,
      v,
      x: e.clientX,
      y: e.clientY,
      time: performance.now(),
      mode,
      can: !guide.hidden && (!!following || inside(e.clientX, e.clientY)),
      body: !!e.target.closest('.tdag-textlayer'),
      prior,
      checkpoint: mode === 'read' && !paused(v) ? selectionCheckpoint(v.book.source) : null,
      path: createPath(),
    };
    if (v.reviewing) cursor.pointer(v, e, press);
    guide.setAttribute('data-selecting', '');
  });
  on(window, 'pointerup', (e) => {
    if (resize?.id === e.pointerId) {
      if (resize.grip.hasPointerCapture(e.pointerId)) resize.grip.releasePointerCapture(e.pointerId);
      remember();
      release();
      wake();
      focusBody(active);
      activate(active, 'guide');
      settle();
      return;
    }
    if (press?.id !== e.pointerId) return;
    end();
    const { v, can, body, x, y, time, mode, hit, prior, path, checkpoint } = press;
    press = null;
    guide.removeAttribute('data-selecting');
    if (v !== active) return;
    const click = Math.hypot(x - e.clientX, y - e.clientY) < 3 && e.detail < 2 && performance.now() - time < 520;
    if (mode === 'highlight') return;
    if (click && can && inside(e.clientX, e.clientY) && !inSelection()) {
      if (following) {
        remember();
        release();
      } else {
        following = { dx: x - rect.left, dy: y - rect.top };
        guide.setAttribute('data-follow', '');
      }
      activate(v, 'guide');
      focusBody(v);
    } else if (click && body && !inSelection() && hit) {
      cursor.click(v, hit);
    } else if (body && inSelection() && !paused(v)) {
      const sel = getSelection();
      if (v.view.contains(sel.anchorNode) && v.view.contains(sel.focusNode)) {
        const range = sel.getRangeAt(0),
          parts = readPdfTextSelection(v.view, range);
        // Persist one selection together with all of its inferred/revisited spans.
        const events = (batch = []);
        try {
          const pass = saveSelection(v, parts, range, 'drag', time);
          if (pass) {
            const forward = sel.anchorNode === range.startContainer && sel.anchorOffset === range.startOffset;
            gaps.commit(v, v.lastPass, prior, path.finish(), forward);
          }
        } finally {
          batch = null;
          if (events.length) appendPdfActivity(v.book.source, events);
        }
        if (checkpoint && events.length) {
          const undo = checkpoint();
          v.releaseSelection?.();
          v.releaseSelection = watchSelection(() => () => {
            undo?.();
            v.selectionPass = v.lastPass = null;
            gaps.cancel();
          }, () => !sel.isCollapsed && sel.getRangeAt(0) === range);
        }
      }
    }
    if (!inSelection()) focusBody(v);
    cursor.layout(v);
    wake();
    if (v.cause === 'guide') settle();
    else v.interacted = false;
  });
  on(window, 'pointercancel', () => {
    if (resize) rect = resize.start;
    release();
    queue();
    settle();
  });
  function pauseReading() {
    gaps.cancel();
    cursor.pause();
    end();
    stop();
    finishMove();
    hide();
    release();
    if (active) {
      active.interacted = false;
      active.selectionPass = null;
    }
  }

  // Blurring a card button while starting a text selection is not a window blur.
  on(window, 'blur', (e) => {
    if (e.target === window) pauseReading();
  });
  on(window, 'resize', gaps.cancel);
  on(document, 'compositionstart', gaps.cancel);
  on(document, 'beforeinput', gaps.cancel);
  on(document, 'visibilitychange', () => {
    if (document.hidden) pauseReading();
    else queue();
  });
  on(window, 'resize', queue);
  // Compact PDF offsets are page-relative. Access only mounted text layers, never all PDF pages.
  const cachedPages = new WeakMap();
  function indexPage(layer) {
    const last = layer.lastElementChild,
      n = layer.childElementCount;
    const cached = cachedPages.get(layer);
    if (cached && cached.last === last && cached.n === n) return cached;
    let text = '';
    const spans = [],
      nodes = new Map();
    for (const span of all('span', layer)) {
      const node = span.firstChild;
      if (node?.nodeType !== Node.TEXT_NODE || !node.length) continue;
      const value = compact(node.data);
      if (!value) continue;
      const entry = { span, node, start: text.length };
      spans.push(entry);
      nodes.set(node, entry);
      text += value;
    }
    const page = Number(layer.closest('[data-pdf-page]')?.dataset.page);
    const idx = { n, last, page, spans, nodes, text };
    cachedPages.set(layer, idx);
    return idx;
  }
  function localPosition(entry, offset) {
    return entry.start + compact(entry.node.data.slice(0, offset)).length;
  }
  function appendSlice(list, page, start, to) {
    if (to <= start) return;
    const last = list.at(-1);
    if (last && last[0] === page && last[2] === start) last[2] = to;
    else list.push([page, start, to]);
  }
  function selectedSlices(v, parts, range) {
    const slices = [];
    const layers = all('.tdag-textlayer', v.view);
    for (const part of parts) {
      const layer = layers.find((el) => +el.closest('[data-pdf-page]').dataset.page === part.page);
      if (!layer) continue;
      const idx = indexPage(layer);
      const text = compact(part.text || '');
      if (!text) continue;
      const node = range && idx.nodes.get(range.startContainer);
      let from = node ? localPosition(node, range.startOffset) : idx.text.indexOf(text);
      if (from < 0 || !idx.text.startsWith(text, from) || (!node && idx.text.indexOf(text, from + 1) !== -1)) {
        const a = part.rects?.[0],
          b = part.rects?.at(-1);
        if (a && b)
          slices.push([part.page, null, null, a.map((u) => Math.round(u * 1e4)), b.map((u) => Math.round(u * 1e4))]);
      } else appendSlice(slices, idx.page, from, from + text.length);
    }
    return slices;
  }
  function saveSelection(v, parts, range, kind, time, existing, explicit) {
    const spans = explicit || selectedSlices(v, parts, range);
    if (!spans.length) return;
    const old = v.lastPass;
    const same =
      kind === 'pen' &&
      old &&
      ['drag', 'select'].includes(old.kind) &&
      JSON.stringify(spans) === old.serial &&
      v.selectionPass === old;
    if (!same) {
      const pass = existing || session + '-' + (eventId + 1);
      journal(v, kind, {
        pass,
        spans,
        ...(existing ? { update: true } : {}),
        ...(time != null ? { gestureMs: Math.round(performance.now() - time) } : {}),
      });
      v.lastPass = { kind, pass, spans, serial: JSON.stringify(spans) };
    } else journal(v, 'annotate', { pass: old.pass });
    v.selectionPass = v.lastPass;
    // Retain the pass for annotation deduplication, never a post-release clock.
    v.interacted = false;
    return v.lastPass.pass;
  }
  function annotate(root, pages, range) {
    const v = views.get(root);
    if (!v || paused(v)) return;
    end();
    if (pages.some((p) => p.text)) saveSelection(v, pages, range, 'pen', null);
    else
      for (const { page, rects } of pages)
        journal(v, 'region', { page, rects: rects.map((r) => r.map((x) => Math.round(x * 1e4))) });
    if (v === active) settle();
  }
  // Endpoint dwell follows the moving end of a live selection, including reversed drags.
  function tip(v) {
    const sel = getSelection();
    if (!sel?.rangeCount || sel.isCollapsed || !v.view.contains(sel.anchorNode) || !v.view.contains(sel.focusNode))
      return;
    const node = sel.focusNode;
    const layer = node?.parentElement?.closest('.tdag-textlayer');
    if (!layer) return;
    const idx = indexPage(layer),
      part = idx.nodes.get(node);
    if (!part) return;
    const range = sel.getRangeAt(0);
    const reverse = node === range.startContainer && sel.focusOffset === range.startOffset;
    const i = localPosition(part, sel.focusOffset) - (reverse ? 0 : 1);
    if (i < 0 || i >= idx.text.length) return;
    const from = i > 0 && /[\uDC00-\uDFFF]/.test(idx.text[i]) ? i - 1 : i;
    return [idx.page, from, from + (idx.text.codePointAt(from) > 65535 ? 2 : 1)];
  }
  on(document, 'selectionchange', () => {
    if (press?.body && press.v === active) {
      const s = getSelection();
      if (!s || (press.node === s.focusNode && press.offset === s.focusOffset)) return;
      press.node = s.focusNode;
      press.offset = s.focusOffset;
      end();
      if (!s.isCollapsed) {
        const span = tip(active);
        if (span && press.mode === 'read') {
          press.index = indexPage(s.focusNode.parentElement.closest('.tdag-textlayer'));
          press.path.move(span, performance.now(), press.index);
        }
        activate(active, 'drag');
        settle();
      }
    } else if (active?.selectionPass && !inSelection() && active.selectionPass.kind !== 'pen') {
      end();
      active.selectionPass = null;
      active.interacted = false;
    }
  });
  function frameSlices(v) {
    const r = geom(guide),
      slices = [],
      range = document.createRange();
    if (!r.width) return [];
    for (const layer of layersInRect(v, r)) {
      const region = geom(layer);
      if (region.bottom <= r.top || region.top >= r.bottom || region.left >= r.right || region.right <= r.left)
        continue;
      const idx = indexPage(layer);
      if (!idx.lines || idx.width !== region.width || idx.height !== region.height) {
        idx.width = region.width;
        idx.height = region.height;
        idx.lines = idx.spans
          .map((entry) => {
            const b = geom(entry.span);
            return {
              entry,
              x: b.left - region.left,
              hi: b.right - region.left,
              y: (b.top + b.bottom) * 0.5 - region.top,
            };
          })
          .sort((a, b) => a.y - b.y);
      }
      let loLine = 0,
        hiLine = idx.lines.length;
      while (loLine < hiLine) {
        const mid = (loLine + hiLine) >> 1;
        if (idx.lines[mid].y + region.top < r.top) loLine = mid + 1;
        else hiLine = mid;
      }
      for (let i = loLine; i < idx.lines.length; i++) {
        const item = idx.lines[i],
          y = item.y + region.top;
        if (y >= r.bottom) break;
        const entry = item.entry,
          node = entry.node;
        const bounds = { left: item.x + region.left, right: item.hi + region.left };
        if (bounds.right <= r.left || bounds.left >= r.right) continue;
        const x = (Math.max(r.left, bounds.left) + Math.min(r.right, bounds.right)) / 2;
        let hit = document.elementFromPoint(x, y);
        if (guide.contains(hit)) hit = document.elementsFromPoint(x, y).find((el) => !guide.contains(el));
        if (!hit || !layer.contains(hit)) continue;
        const at = (pos) => {
          let i = 0,
            j = node.length;
          while (i < j) {
            const mid = (i + j) >> 1;
            range.setStart(node, mid);
            range.setEnd(node, mid + 1);
            const glyph = range.getBoundingClientRect();
            if ((glyph.left + glyph.right) * 0.5 < pos) i = mid + 1;
            else j = mid;
          }
          return i;
        };
        const lo = bounds.left < r.left ? at(r.left) : 0,
          hi = bounds.right > r.right ? at(r.right) : node.length;
        appendSlice(slices, idx.page, localPosition(entry, lo), localPosition(entry, hi));
      }
    }
    // Preserve document order for ligatures and superscripts on one baseline.
    if (slices.length < 2) return slices;
    const sorted = [];
    for (const [p, a, b] of slices.sort((l, r) => l[0] - r[0] || l[1] - r[1])) appendSlice(sorted, p, a, b);
    return sorted;
  }
  let pending, hold, checkpoint;
  // A running interval is shown only in the review snapshot. Its completed
  // duration is committed once by end() or the lens checkpoint.
  function sample(v) {
    if (!v.reviewing || paused(v) || v !== active) return;
    if (hold?.view === v) {
      const ms = holdDuration(hold);
      if (ms >= 180) return { at: hold.at, event: { kind: hold.kind, ...hold.meta, ms } };
    }
    return cursor.sample(v);
  }
  function scheduleSample(v) {
    if (!v.reviewing || v.sampleTimer || paused(v)) return;
    v.sampleTimer = setTimeout(() => {
      v.sampleTimer = 0;
      if (!v.el.isConnected || !sample(v)) return;
      v.el.dispatchEvent(new Event('pdf-reading-sample'));
      scheduleSample(v);
    }, 760);
  }
  function holdDuration(interval) {
    return Math.round(clamp(Math.min(performance.now(), interval.until) - interval.since, 0, 30000));
  }
  function end() {
    clearTimeout(pending);
    clearTimeout(checkpoint);
    if (!hold) return;
    const old = hold;
    hold = null;
    const ms = holdDuration(old);
    if (old.kind === 'tip' && ms >= 400 && press?.index)
      press.path.move(old.meta.spans[0], performance.now(), press.index);
    if (ms >= 180) journal(old.view, old.kind, { ...old.meta, ms }, old.at);
  }
  function capture(v) {
    if (press) {
      const span = tip(v);
      if (span) return { kind: 'tip', meta: { spans: [span], tool: press.mode } };
      return;
    }
    if (v.selectionPass) return;
    if (v.wave && v.cause === 'advance') return cursor.rest(v);
    if (!guide.hidden && v.enabled) {
      const spans = frameSlices(v);
      if (spans.length) return { kind: 'frame', meta: { spans, cause: v.cause } };
      return;
    }
  }
  function settle() {
    clearTimeout(pending);
    if (!active?.interacted || moving || resize || hold || cursor.busy()) return;
    const v = active,
      since = performance.now(),
      at = Date.now(),
      until = v.until;
    if (!until || until - since < 180) return;
    pending = setTimeout(() => {
      if (
        cursor.busy() ||
        v !== active ||
        !v.interacted ||
        hold ||
        moving ||
        !box ||
        resize ||
        paused(v) ||
        !v.el.isConnected ||
        document.hidden ||
        !document.hasFocus() ||
        blocked() ||
        ignoreKeys(document.activeElement)
      )
        return;
      const focus = capture(v);
      if (!focus) return;
      hold = { view: v, since, until, at, ...focus };
      scheduleSample(v);
      checkpoint = setTimeout(end, Math.max(0, until - performance.now()));
    }, 180);
  }

  on(window, 'pagehide', pauseReading);
  function dispose() {
    deactivate();
    hooks.abort();
    clearTimeout(hideTimer);
    cancelAnimationFrame(frameRequest);
    resizeObserver.disconnect();
    camera.disconnect();
    guide.remove();
  }
  return {
    mount,
    dispose,
    annotate,
    pauseReading,
    dismiss(el) {
      const v = views.get(el);
      if (v) cursor.dismiss(v);
    },
    view(id, detail, file) {
      return [...views.values()].find(
        (v) => v.book.id === id && v.detail === detail && (!file || v.book.file === file) && v.view.isConnected
      );
    },
    indexPage,
    pageAt,
    visible,
    async entries(v) {
      const entries = pdfActivity(v.book.source);
      const live = sample(v);
      if (live) {
        const key = [v.book.key, live.at, session, eventId + 1];
        entries.push([key, { ...live.event, surface: v.detail ? 'detail' : 'node' }]);
      }
      return entries;
    },
    step: stepZoom,
    open(v) {
      focus(v);
      pauseReading();
      const s = getSelection();
      if (s?.anchorNode && v.view.contains(s.anchorNode)) s.removeAllRanges();
      if (!v.tools) createTools(v);
      v.reviewing = true;
      sync(v);
      // Only reopening the reading tools requests a return to the saved word.
      cursor.restoreBookmark(v);
      layout();
    },
    close(v, restoreFocus = true) {
      if (v === active) {
        pauseReading();
        cursor.leave(v);
        guide.hidden = true;
      }
      clearTimeout(v.sampleTimer);
      v.sampleTimer = 0;
      v.reviewing = false;
      sync(v);
      v.interacted = false;
      v.selectionPass = null;
      v.el.removeAttribute('data-heat');
      if (v === active && v.view.isConnected) {
        layout();
        if (restoreFocus) focusBody(v);
      }
    },
    sync(v) {
      v.dirty = true;
      layout();
    },
  };
}
