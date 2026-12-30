// A single lens follows the focused PDF across the canvas and reader.
// Rows are measured from the mounted text layer, including mixed-script pages.
import { compact } from './model';
export function createCursor(
  state,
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
) {
  let speed = clamp(Number(pref('speed', 6)) || 6, 0.5, 16),
    amount = clamp(Number(pref('amplitude', 1.45)) || 1.45, 1, 2);
  const sheet = (v, p) => v.view.querySelector('[data-pdf-page][data-page="' + p + '"]');
  const legal = (v) =>
    v &&
    v === state.active &&
    v.wave &&
    v.el.isConnected &&
    !blocked() &&
    !!q('[data-pdf-mode=read][aria-pressed=true]', v.el) &&
    !q('[data-clip-overlay]', v.el);
  const point = (u) => ({ page: u.page, a: u.a });
  const pair = (u) => [u.page, u.a];
  const equal = (a, b) => a && b && a.page === b.page && a.a === b.a;
  const cmp = (a, b) => a.page - b.page || a.a - b.a;
  const drawings = [];
  let run = null,
    lastTap = null,
    selection = null,
    suppressed = false,
    job = 0,
    repairTimer = 0,
    restoring = null;
  const lookups = new WeakMap();
  const directionHint = copyFor('Ctrl 跳句 · Ctrl + Shift 选中', 'Ctrl skips a sentence · Ctrl + Shift selects');
  function toFrame(v) {
    const u = find(v, v.book.bookmark);
    if (!state.rect || !state.box || guide.hidden || !u) return;
    const b = geom(u.d.paper),
      y = b.top + (u.row.mid * b.height) / u.d.height,
      here = state.rect.top + state.rect.h * 0.5;
    if (y >= state.box.area.top && y <= state.box.area.bottom && Math.abs(here - y) > state.rect.h * 0.45)
      v.sc.scrollTop += (y - here) / (v.factor || 1);
  }
  function install(v) {
    v.view.tabIndex = -1;
    v.view.style.outline = 'none';
  }
  function mount(v) {
    const group = document.createElement('div');
    group.className = 'text-control nodrag nopan nowheel';
    group.dataset.waveTools = '';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', copyFor('逐字镜', 'Text lens'));
    const arrow = (dir, d, title) =>
      '<button type="button" class="pdf-document-tool" data-dir="' +
      dir +
      '" data-tooltip="' +
      title +
      ' · ' +
      directionHint +
      '" aria-label="' +
      title +
      '">' +
      svg(d) +
      '</button>';
    const back = arrow(-1, 'M17 10H3M9 4l-6 6 6 6', copyFor('后退 ←', 'Back ←'));
    const forward = arrow(1, 'M3 10h14m-6-6 6 6-6 6', copyFor('前进 →', 'Forward →'));
    group.innerHTML =
      '<div class="wave-step"><strong>' + copyFor('逐字镜', 'Text lens') + '</strong>' +
      back +
      forward +
      '</div>' +
      '<label><span>' +
      copyFor('长按速度', 'Hold speed') +
      '</span><input type="range" min="0.5" max="16" step="0.5" data-rate aria-label="' +
      copyFor('长按速度', 'Hold speed') +
      '"><output></output></label>' +
      '<label><span>' +
      copyFor('倍率', 'Zoom') +
      '</span><input type="range" min="1" max="2" step="0.05" data-zoom aria-label="' +
      copyFor('逐字镜倍率', 'Text lens magnification') +
      '"><output></output></label>';
    v.waveGroup = group;
    v.speed = q('[data-rate]', group);
    v.gain = q('[data-zoom]', group);
    for (const input of [v.speed, v.gain]) {
      input.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        focus(v);
        pause();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key.startsWith('Arrow')) e.stopPropagation();
      });
      input.addEventListener('input', () => {
        if (input === v.speed) {
          speed = input.valueAsNumber;
          save('speed', speed);
        } else {
          amount = input.valueAsNumber;
          save('amplitude', amount);
        }
        refresh();
        layout(v);
      });
    }
    for (const button of all('button', group)) {
      const dir = +button.dataset.dir;
      button.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        focus(v);
        button.setPointerCapture(e.pointerId);
        begin(v, e, dir, button);
      });
      for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
        button.addEventListener(event, () => {
          if (run?.source === button) {
            if (event === 'pointerup') releaseStep();
            else if (!run.released) finish(false);
          }
        });
      button.addEventListener('click', (e) => {
        if (e.detail === 0) {
          focus(v);
          begin(v, e, dir, button);
          releaseStep();
        }
      });
    }
    for (const ev of ['click', 'dblclick']) group.addEventListener(ev, (e) => e.stopPropagation());
  }
  function controls(v) {
    if (!v.waveGroup) return;
    const fast = run?.v === v && run.boost;
    v.waveGroup.toggleAttribute('data-fast', !!fast);
    for (const b of all('button', v.waveGroup))
      b.toggleAttribute('data-down', run?.v === v && !run.released && run.dir === +b.dataset.dir);
    for (const input of [v.speed, v.gain]) {
      const rate = input === v.speed,
        value = rate ? speed : amount;
      const text = rate
        ? Number((speed * (fast ? 1.25 : 1)).toFixed(3)) + copyFor(' 字/秒', ' ch/s')
        : amount.toFixed(2) + '×';
      if (input.valueAsNumber !== value) input.value = String(value);
      input.style.setProperty('--pct', (100 * (value - input.min)) / (input.max - input.min) + '%');
      input.setAttribute('aria-valuetext', text);
      if (input.nextElementSibling.textContent !== text) input.nextElementSibling.textContent = text;
    }
  }
  function refresh() {
    for (const v of views.values()) controls(v);
  }
  function addRow(d, row, start) {
    row.first = start;
    row.end = start + row.text.length;
    row.ordinal = d.rows.length;
    d.rows.push(row);
  }
  function measured(d, layer) {
    const r = geom(layer),
      idx = d.idx;
    d.width = r.width;
    d.height = r.height;
    const runs = idx.spans
      .map((ent) => {
        const b = geom(ent.span);
        return {
          ent,
          y: (b.top + b.bottom) / 2 - r.top,
          x: b.left - r.left,
          w: b.width,
          h: b.height,
          s: compact(ent.node.data),
        };
      })
      .filter((g) => g.w > 0.1 && g.h > 0.1);
    let row = null;
    for (const item of runs) {
      const { x, y, w, h, s, ent } = item;
      if ((y > r.height * 0.89 || y < r.height * 0.05) && /^[0-9—–·-]+$/.test(s)) continue;
      // Adjacent CJK punctuation may share half an em of side bearings.
      const last = row?.items.at(-1),
        em = row ? Math.min(h, row.size) : h;
      const same =
        row &&
        Math.abs(row.mid - y) < em * 0.28 &&
        x > last.x + 0.04 * em &&
        x >= row.right - 0.78 * em &&
        x - row.right < em * 1.6 &&
        row.end === ent.start;
      if (!same) {
        row = { mid: y, size: h, text: '', x: [], items: [], right: x, breaks: new Set() };
        addRow(d, row, ent.start);
      }
      // Whitespace is absent from journal offsets. Retain word boundaries in
      // the live row, including spaces represented by a gap between PDF runs.
      if (same && (x - row.right > em * 0.14 || /\s$/u.test(last.ent.node.data))) row.breaks.add(row.text.length);
      let offset = row.text.length;
      for (const char of ent.node.data) {
        if (/\s/u.test(char)) row.breaks.add(offset);
        else offset += char.length;
      }
      row.items.push(item);
      row.text += s;
      row.end = ent.start + s.length;
      row.right = x + w;
    }
    for (let i = 0; i < d.rows.length; i++) {
      const row = d.rows[i];
      row.clearance = 1.95;
      for (const other of d.rows.slice(Math.max(0, i - 16), i + 17)) {
        if (other === row) continue;
        const dy = Math.abs(other.mid - row.mid);
        if (dy > row.size * 2.2 || other.right < row.items[0].x - row.size || other.items[0].x > row.right + row.size)
          continue;
        row.clearance = Math.min(row.clearance, (dy - 0.56 * other.size) / row.size);
      }
    }
  }
  function edges(d, l) {
    if (l.x.length) return l.x;
    const range = document.createRange(),
      b = geom(d.layer),
      factor = d.width / b.width;
    const xs = [];
    for (const item of l.items) {
      const n = item.ent.node;
      if (!n.isConnected) continue;
      for (let i = 0; i < n.length; ) {
        const start = i;
        i += n.data.codePointAt(start) > 65535 ? 2 : 1;
        if (/\s/u.test(n.data[start])) continue;
        range.setStart(n, start);
        range.setEnd(n, i);
        const r = range.getBoundingClientRect();
        xs.push((r.left - b.left) * factor);
        if (i - start === 2) xs.push(((r.left + r.right) / 2 - b.left) * factor);
      }
    }
    xs.push(l.right);
    for (let i = 1; i < xs.length; i++)
      if (xs[i] <= xs[i - 1] + 0.01 || xs[i] - xs[i - 1] > l.size * 1.8) l.irregular = true;
    if (xs.length !== l.text.length + 1) l.irregular = true;
    l.x = xs;
    return xs;
  }
  function pageData(v, pn) {
    const paper = sheet(v, pn);
    const layer = paper && q('.tdag-textlayer', paper);
    if (!layer?.firstChild || !layer.clientWidth) return null;
    const idx = indexPage(layer);
    if (!idx.text) return null;
    const cached = lookups.get(idx);
    if (cached && cached.layoutWidth === layer.offsetWidth) return cached;
    const d = { paper, layer, idx, pn, layoutWidth: layer.offsetWidth, rows: [], units: [], stops: [] };
    measured(d, layer);
    let newSentence = true;
    for (const row of d.rows) {
      const value = row.text;
      for (let i = 0; i < value.length; ) {
        const a = row.first + i;
        const m = value.slice(i).match(/^[a-zA-Z]+(?:['’-][a-zA-Z]+)*|^[0-9]+(?:\.[0-9]+)*|^./u);
        let cut = i + m[0].length;
        for (let next = i + 1; next < cut; next++)
          if (row.breaks.has(next)) {
            cut = next;
            break;
          }
        let j = cut;
        while (j < value.length && /[，。！？、：；》）”’…」』〉】,.!?;:]/u.test(value[j])) j++;
        const isStart = newSentence;
        const u = { page: pn, k: d.units.length, a, b: row.first + j, i, cut, row, d };
        if (isStart) d.stops.push(u);
        d.units.push(u);
        newSentence = /[。！？.!?]/u.test(value.slice(i, j));
        i = j;
      }
    }
    if (!d.units.length) return null;
    lookups.set(idx, d);
    return d;
  }
  function find(v, ref) {
    if (!ref) return null;
    const d = pageData(v, ref.page);
    if (!d) return null;
    let lo = 0,
      hi = d.units.length - 1;
    while (lo < hi) {
      const j = (lo + hi) >> 1;
      if (d.units[j].b <= ref.a) lo = j + 1;
      else hi = j;
    }
    return d.units[lo];
  }
  function anchorAt(v, sheet, y, x = null, strict = false) {
    const d = pageData(v, +sheet.dataset.page);
    if (!d) return;
    const b = geom(sheet),
      dy = ((y - b.top) * d.height) / b.height;
    const l = d.rows.reduce((a, r) => (Math.abs(r.mid - dy) < Math.abs(a.mid - dy) ? r : a));
    if (strict && Math.abs(l.mid - dy) > l.size * 0.85) return;
    let offset = l.first;
    if (x != null) {
      const xx = ((x - b.left) * d.width) / b.width;
      const xs = drawings.find((o) => o.row === l)?.edges || edges(d, l);
      if (strict && (xx < xs[0] - l.size || xx > xs.at(-1) + l.size)) return;
      let i = 0;
      while (i < xs.length - 2 && xs[i + 1] <= xx) i++;
      offset += i;
    }
    return { page: d.pn, a: offset };
  }
  function inView(v, u) {
    if (!u?.d.layer.isConnected) return false;
    const a = visible(v),
      b = geom(u.d.paper);
    const y = b.top + (u.row.mid * b.height) / u.d.height;
    return !!a && y >= a.top && y <= a.bottom;
  }
  // A viewport can contain the tail of a blank page and the first lines of a new one.
  // Inspect rows on every visible sheet, including those outside the old 20% sample point.
  function visibleUnit(v, dir = 1) {
    const a = visible(v);
    if (!a) return;
    const head = pageAt(v, a.top + 1);
    let last;
    for (let w = head?.parentElement; w && geom(w).top < a.bottom; w = w.nextElementSibling) {
      const paper = q('[data-pdf-page]', w);
      if (!paper) continue;
      const d = pageData(v, +paper.dataset.page);
      if (!d) continue;
      const b = geom(paper);
      for (const row of d.rows) {
        const y = b.top + (row.mid * b.height) / d.height;
        if (y < a.top || y >= a.bottom) continue;
        if (dir > 0) return find(v, { page: d.pn, a: row.first });
        last = { page: d.pn, a: row.end - 1 };
      }
    }
    return last && find(v, last);
  }
  function origin(v) {
    const a = visible(v);
    if (!a) return null;
    const saved = v.book.bookmark;
    const tipPos = tip(v);
    if (tipPos) return { page: tipPos[0], a: tipPos[1] };
    if (v.enabled && state.rect && !guide.hidden) {
      const y = state.rect.top + state.rect.h * 0.5,
        paper = pageAt(v, y);
      if (paper) {
        const mark = anchorAt(v, paper, y, state.rect.left);
        if (mark) {
          const last = find(v, saved);
          const sameLine = last && last.row === find(v, mark)?.row;
          if (sameLine && saved.a >= mark.a) return saved;
          return mark;
        }
      }
    }
    if (saved && !v.reanchor && inView(v, find(v, saved))) return saved;
    const nearest = visibleUnit(v);
    return nearest ? point(nearest) : null;
  }
  // Only a published PDF text layer can prove a page empty. A virtualized placeholder
  // has no dimensions on its text layer yet. Remember empty pages after they unmount.
  function confirmedBlank(v, pn, paper) {
    const layer = q('.tdag-textlayer', paper);
    if (
      !layer?.style.width ||
      !layer.style.height ||
      !layer.clientWidth ||
      !q('canvas.pdf-document-canvas', paper)?.width
    )
      return false;
    const idx = indexPage(layer);
    if (idx.text && !/^[0-9—–·-]+$/.test(idx.text)) return false;
    if (!idx.text && v.book.source.parts.some((t) => t.page === pn)) return false;
    (v.book.emptyPages ??= new Set()).add(pn);
    return true;
  }
  function entry(v, pn, dir, sentence = false, skip = 0) {
    for (let n = pn; n > 0; n += dir) {
      if (v.book.emptyPages?.has(n)) continue;
      const paper = sheet(v, n);
      if (!paper) return null;
      const d = pageData(v, n);
      if (!d) {
        if (confirmedBlank(v, n, paper)) continue;
        return { waiting: n };
      }
      if (sentence) {
        const stop = dir > 0 ? d.stops[skip] : d.stops.at(-1 - skip);
        if (stop) return stop;
      }
      return dir > 0 ? d.units[0] : d.units.at(-1);
    }
    return null;
  }
  function nextUnit(v, u, dir, sentence = false) {
    const d = u.d;
    if (!sentence && d.units[u.k + dir]) return d.units[u.k + dir];
    let skip = sentence && dir < 0 ? 1 : 0;
    if (sentence) {
      const potential = d.stops.filter((m) => (dir > 0 ? m.k > u.k : m.k <= u.k));
      if (dir < 0) potential.reverse();
      if (potential[skip]) return potential[skip];
      skip = Math.max(0, skip - potential.length);
    }
    return entry(v, d.pn + dir, dir, sentence, skip) ?? (sentence ? (dir > 0 ? d.units.at(-1) : d.units[0]) : null);
  }
  function clearPatches(keep = 0) {
    for (let i = keep; i < drawings.length; i++) {
      const o = drawings[i];
      if (o.el.parentNode) o.el.remove();
      o.row = null;
    }
  }
  function patchFor(slot, paper) {
    let o = drawings[slot];
    if (!o) {
      const el = document.createElement('canvas');
      el.dataset.readingLens = '';
      el.setAttribute('aria-hidden', 'true');
      el.dataset.exportOmit = 'edit';
      o = drawings[slot] = { el, c: el.getContext('2d', { alpha: false }), row: null, edges: null };
    }
    if (o.el.parentNode !== paper) paper.append(o.el);
    return o;
  }
  function drawLine(page, l, fx, gain, slot) {
    const paper = page.paper;
    const source = paper && q('canvas.pdf-document-canvas', paper);
    if (!source?.width || !source.height) return false;
    const o = patchFor(slot, paper);
    const { el, c } = o;
    const sx = source.width / page.width,
      sy = source.height / page.height,
      em = l.size;
    const cy = l.mid * sy;
    const dy = em * Math.min(0.91, (l.clearance ?? 1) * 0.93);
    gain = Math.min(gain, Math.max(0.05, (dy / em) * 1.95 - 1));
    el.removeAttribute('data-local-zoom');
    const y0 = Math.round(cy - dy * sy),
      y1 = Math.round(cy + dy * sy);
    const h = y1 - y0,
      w = source.width;
    if (el.width !== w || el.height !== h) {
      el.width = w;
      el.height = h;
    }
    el.style.cssText =
      'left:0;width:100%;top:' + (100 * y0) / source.height + '%;height:' + (100 * h) / source.height + '%;';
    const radius = 2.95 * em,
      spread = 4.5 * radius * radius;
    const shift = (x) => {
      const d = x - fx,
        t = clamp(d / radius, -1, 1);
      const fade = clamp((11 - Math.abs(d) / em) / 3, 0, 1);
      return (
        gain *
        (t + Math.sin(t * Math.PI) / Math.PI) *
        radius *
        0.5 *
        Math.exp((-d * d) / spread) *
        fade *
        fade *
        (3 - 2 * fade)
      );
    };
    const x = l.x,
      a = x.map((n) => Math.round(n * sx)),
      b = x.map((n, i) => a[i] + shift(n) * sx);
    let i = 0,
      j = x.length - 1;
    while (i < j - 1 && x[i + 1] < fx - 11 * em) i++;
    while (j > i + 1 && x[j - 1] > fx + 11 * em) j--;
    c.fillStyle = 'white';
    c.fillRect(0, 0, w, h);
    {
      c.drawImage(source, 0, y0, w, h, 0, 0, w, h);
      const low = Math.floor(Math.min(b[i], a[i])),
        high = Math.ceil(Math.max(b[j], a[j]));
      c.fillRect(low, 0, high - low, h);
    }
    if (i > 0) c.drawImage(source, 0, y0, a[i], h, 0, 0, a[i], h);
    if (j < x.length - 1) c.drawImage(source, a[j], y0, w - a[j], h, a[j], 0, w - a[j], h);
    c.imageSmoothingEnabled = true;
    for (let k = i; k < j; k++) {
      const q = ((x[k] + x[k + 1]) / 2 - fx) / radius;
      const scale = Math.abs(q) < 1 ? 1 + gain * (0.5 + 0.5 * Math.cos(Math.PI * q)) : 1;
      c.drawImage(source, a[k], y0, a[k + 1] - a[k], h, b[k], (cy - y0) * (1 - scale), b[k + 1] - b[k], h * scale);
    }
    o.row = l;
    o.edges = b.map((v) => v / sx);
    return true;
  }

  function middle(u) {
    const x = edges(u.d, u.row);
    return 0.5 * (x[u.i] + x[u.cut]);
  }
  // Multi-line fractions and superscripts do not have enough clearance to stretch
  // a whole row. Sample the original bitmap locally, keeping the rim stationary.
  function drawLocal(u, x, gain, slot) {
    const { d, row } = u,
      paper = d.paper,
      source = q('canvas.pdf-document-canvas', paper);
    if (!source?.width || !source.height) return false;
    const sx = source.width / d.width,
      sy = source.height / d.height;
    const cx = clamp(Number.isFinite(x) ? x : row.items[0].x + row.size * 0.45, 0, d.width) * sx;
    const cy = row.mid * sy,
      rx = Math.max(8, row.size * sx * 1.95),
      ry = Math.max(7, row.size * sy * 1.38);
    const left = Math.max(0, Math.floor(cx - rx)),
      top = Math.max(0, Math.floor(cy - ry));
    const w = Math.min(source.width, Math.ceil(cx + rx)) - left,
      h = Math.min(source.height, Math.ceil(cy + ry)) - top;
    if (w <= 0 || h <= 0) return false;
    const o = patchFor(slot, paper),
      { el, c } = o;
    o.row = null;
    el.setAttribute('data-local-zoom', '');
    if (el.width !== w) el.width = w;
    if (el.height !== h) el.height = h;
    el.style.cssText =
      'left:' +
      (100 * left) / source.width +
      '%;width:' +
      (100 * w) / source.width +
      '%;top:' +
      (100 * top) / source.height +
      '%;height:' +
      (100 * h) / source.height +
      '%';
    c.drawImage(source, left, top, w, h, 0, 0, w, h);
    const steps = clamp(Math.ceil(gain * rx * 0.8), 14, 56);
    for (let i = steps - 1; i > 0; i--) {
      const t = i / steps,
        dx = rx * t,
        dy = ry * t,
        scale = 1 + gain * (1 - t * t) ** 2;
      c.save();
      c.beginPath();
      c.ellipse(cx - left, cy - top, dx, dy, 0, 0, Math.PI * 2);
      c.clip();
      c.drawImage(
        source,
        cx - dx / scale,
        cy - dy / scale,
        (2 * dx) / scale,
        (2 * dy) / scale,
        cx - left - dx,
        cy - top - dy,
        2 * dx,
        2 * dy
      );
      c.restore();
    }
    return true;
  }
  function draw(u, x, gain, slot) {
    const row = u.row,
      d = u.d;
    if (row.irregular || !Number.isFinite(x) || row.clearance < 0.78) return drawLocal(u, x, gain, slot);
    return drawLine(d, row, x, gain, slot);
  }
  function render(v, u, other, mix = 0) {
    if (!u || amount === 1 || state.press || selection || suppressed || !legal(v) || hasPaperSelection(v)) {
      clearPatches();
      return;
    }
    const x = middle(u),
      gain = amount - 1;
    let count = 0;
    if (other && other.row === u.row) {
      if (draw(u, x + mix * (middle(other) - x), gain, count)) count++;
    } else if (other && mix > 0) {
      const t = 0.5 - 0.5 * Math.cos(Math.PI * mix);
      const dir = Math.sign(cmp(other, u));
      if (draw(u, x + t * dir * u.row.size * 1.45, gain * (1 - t), count)) count++;
      if (draw(other, middle(other) - (1 - t) * dir * other.row.size * 1.45, gain * t, count)) count++;
    } else if (draw(u, x, gain, count)) count++;
    clearPatches(count);
  }
  function reveal(v, u, force = false) {
    const area = visible(v);
    if (!area) return;
    const b = geom(u.d.paper),
      cy = b.top + (u.row.mid * b.height) / u.d.height;
    const step = (u.row.size * b.height) / u.d.height;
    const cx = b.left + (middle(u) * b.width) / u.d.width;
    const delta = run?.dir === -1 ? 0.65 : 0.35;
    if (cy < area.top + step || cy > area.bottom - step)
      v.sc.scrollTop += (cy - area.top - area.height * (force ? 0.45 : delta)) / (v.factor || 1);
    if (cx < area.left + step || cx > area.right - step)
      v.sc.scrollLeft += (cx - area.left - area.width / 2) / (v.factorX || 1);
  }
  function showPage(v, pn) {
    const area = visible(v),
      paper = sheet(v, pn);
    if (!paper || !area) return false;
    const b = geom(paper);
    if (b.bottom < area.top || b.top > area.bottom) {
      const dy = b.bottom < area.top ? b.bottom - area.bottom : b.top - area.top;
      v.sc.scrollTop += dy / (v.factor || 1);
    }
    return true;
  }
  function place(v, u) {
    v.book.bookmark = point(u);
    v.reanchor = false;
    v.el.dataset.wavePosition = u.page + ':' + u.a;
  }
  function persist(v) {
    if (v.book.bookmark) saveProgress(v, { bookmark: v.book.bookmark });
  }
  function start(v, reference) {
    if (!legal(v)) return;
    suppressed = false;
    restoring = { v, ref: reference, until: performance.now() + 3800 };
    layout(v);
  }
  function layout(v) {
    if (!v || v !== state.active) return;
    if (!legal(v)) {
      if (run) finish(false);
      clearPatches();
      return;
    }
    if (run) return;
    let u;
    if (restoring?.v === v) {
      const ref = restoring.ref || origin(v);
      u = find(v, ref);
      if (!u && performance.now() < restoring.until) {
        if (ref) showPage(v, ref.page);
        clearTimeout(repairTimer);
        repairTimer = setTimeout(() => layout(v), 80);
        return;
      }
      restoring = null;
      if (u) {
        place(v, u);
        reveal(v, u, true);
      }
    }
    u ??= find(v, v.book.bookmark);
    if (!inView(v, u)) u = visibleUnit(v);
    render(v, u);
  }
  function leave(v) {
    if (!v) return;
    pause();
    v.onSelection(false);
    selection = null;
    clearPatches();
  }
  function restoreBookmark(v) {
    if (v.wave) restoring = { v, ref: v.book.bookmark, until: performance.now() + 3600 };
  }
  function pointer(v, e, p) {
    if (!v.wave && v.enabled) return;
    const paper = e.target.closest('[data-pdf-page]');
    if (paper && p.mode === 'read') p.hit = anchorAt(v, paper, e.clientY, e.clientX, true);
    v.onSelection(false);
    selection = null;
    clearPatches();
  }
  function beforePointer(e) {
    pause();
    if (e.target.closest('[data-pdf-mode], [data-pdf-region-layer]')) clearPatches();
    if (e.target.closest('.tdag-textlayer')) {
      state.active?.onSelection(false);
      selection = null;
    }
  }
  function click(v, hit) {
    const u = find(v, hit);
    if (!u) return;
    place(v, u);
    persist(v);
  }
  function navigation(v) {
    pause();
    v.reanchor = true;
    if (v.wave)
      repairTimer = setTimeout(() => {
        if (v === state.active && !run) layout(v);
      }, 130);
  }
  function stay(v, u) {
    if (!u || u.d.idx.text.length <= u.a) return null;
    return { kind: 'wave-rest', meta: { spans: [[u.page, u.a, u.b]], pass: v.lastAdvance } };
  }
  function rest(v) {
    const u = find(v, v.book.bookmark);
    return inView(v, u) ? stay(v, u) : null;
  }
  function domPoint(u, right) {
    const entries = u.d.idx.spans,
      at = right ? u.b - 1 : u.a;
    let lo = 0,
      hi = entries.length - 1;
    while (lo < hi) {
      const m = Math.ceil((lo + hi) / 2);
      if (entries[m].start <= at) lo = m;
      else hi = m - 1;
    }
    const ent = entries[lo],
      n = ent.node;
    let off = ent.start;
    for (let i = 0; i < n.length; i++) {
      if (/\s/u.test(n.data[i])) continue;
      if (off === at) return [n, i + Number(right)];
      off++;
    }
    return null;
  }
  function select(v, u) {
    const origin = find(v, selection?.anchor);
    if (!origin) return false;
    const reverse = cmp(origin, u) > 0;
    const a = domPoint(origin, reverse),
      b = domPoint(u, !reverse);
    if (!a || !b || !a[0].isConnected || !b[0].isConnected) return false;
    getSelection().setBaseAndExtent(...a, ...b);
    selection.edge = point(u);
    return true;
  }
  function selected(v) {
    if (!selection?.edge || !inSelection()) return;
    const a = find(v, selection.anchor),
      b = find(v, selection.edge);
    if (!a || !b) return;
    const [l, r] = cmp(a, b) > 0 ? [b, a] : [a, b];
    const spans = [];
    for (let pn = l.page; pn <= r.page; pn++) {
      const d = pageData(v, pn);
      if (d) appendSlice(spans, pn, pn === l.page ? l.a : 0, pn === r.page ? r.b : d.idx.text.length);
    }
    return spans;
  }
  function clearSelection(v) {
    v.onSelection(false);
    selection = null;
    suppressed = false;
    const native = getSelection();
    if (v.view.contains(native?.anchorNode)) native.removeAllRanges();
    v.selectionPass = null;
  }
  function hasPaperSelection(v) {
    const native = getSelection();
    return !!native && !native.isCollapsed && (v.view.contains(native.anchorNode) || v.view.contains(native.focusNode));
  }
  function addTravel(h, u) {
    const tail = h.spans.at(-1);
    if (tail && tail[0] === u.page && u.a <= tail[2] && u.b >= tail[1]) {
      tail[1] = Math.min(tail[1], u.a);
      tail[2] = Math.max(tail[2], u.b);
    } else h.spans.push([u.page, u.a, u.b]);
    h.count++;
  }
  function travel(h, now) {
    return {
      pass: h.pass,
      part: h.part,
      spans: h.spans,
      dir: h.dir,
      n: h.count,
      ms: Math.max(0, Math.round(now - h.since)),
      rate: speed,
      boost: h.boost,
      from: h.from,
      to: pair(h.u),
    };
  }
  function sample(v) {
    const h = run;
    if (!h || h.v !== v || !h.count || h.selecting || h.jumping) return;
    const event = { kind: 'advance', ...travel(h, performance.now()) };
    // addTravel extends the last span in place while the key stays down.
    event.spans = h.spans.map((span) => [...span]);
    return { at: h.at, event };
  }
  function checkpointRun(h, last) {
    if (!h.count || h.selecting) return;
    const now = performance.now();
    journal(h.v, 'advance', travel(h, now), h.at);
    h.part++;
    h.v.lastAdvance = h.pass;
    h.since = now;
    h.at = Date.now();
    h.spans = [];
    h.count = 0;
    h.from = pair(h.u);
    if (!last) persist(h.v);
  }
  function finish(normal) {
    cancelAnimationFrame(job);
    job = 0;
    if (!run) return;
    const h = run,
      v = h.v;
    run = null;
    lastTap =
      normal && h.dir === 1 && !h.boost && !h.selecting && performance.now() - h.began < 310
        ? { time: performance.now(), source: h.source, v }
        : null;
    if (h.selecting) {
      const spans = selected(v);
      if (spans && selection && h.moved) {
        v.onSelection(true);
        selection.pass = saveSelection(v, [], null, 'select', h.began, selection.pass, spans);
        settle();
      }
    } else if (!h.jumping) {
      checkpointRun(h, true);
      if (h.moved && v === state.active) {
        activate(v, 'advance');
        settle();
      }
    }
    persist(v);
    refresh();
    if (state.active === v) render(v, find(v, v.book.bookmark) || h.u);
  }
  function releaseStep() {
    if (!run) return;
    // A tap still owns exactly one pending step after keyup. Do not repeat it
    // when the destination becomes ready after release.
    if (run.waiting) {
      run.released = true;
      refresh();
      return;
    }
    finish(true);
  }
  function pause() {
    clearTimeout(repairTimer);
    restoring = null;
    finish(false);
    lastTap = null;
    suppressed = false;
  }
  function step(h, to) {
    if (!to || to.waiting) return false;
    if (!h.u) {
      h.u = to;
      h.from = pair(to);
      if (h.selecting) selection = { anchor: point(to) };
    }
    if (h.selecting && !select(h.v, to)) return false;
    const old = h.u;
    h.u = to;
    h.moved = true;
    place(h.v, to);
    if (!h.selecting) {
      addTravel(h, to);
      scheduleSample(h.v);
      if (h.count >= 48 || performance.now() - h.since > 5000) checkpointRun(h, false);
    }
    if (old.row !== to.row || h.v.zoom > 1 || !h.revealed || !inView(h.v, to)) reveal(h.v, to);
    h.revealed = true;
    return true;
  }
  function nextFor(h) {
    // Closing the heat map can remount the text layer between keydown and keyup.
    // Resolve the saved word before stepping, even if the key is already up.
    if (h.pendingOrigin) {
      const u = find(h.v, h.pendingOrigin);
      if (!u) return { waiting: h.pendingOrigin.page };
      h.pendingOrigin = null;
      h.u = u;
      h.from = pair(u);
      if (h.selecting && !selection) selection = { anchor: point(u) };
    }
    if (h.u) return nextUnit(h.v, h.u, h.dir, h.jumping);
    return entry(h.v, h.entryPage, h.dir, h.jumping);
  }
  function waitForPage(h, pn, ts) {
    if (h.waiting === pn) {
      if (ts - h.waitSince > 12000 || sheet(h.v, pn)?.querySelector('.pdf-document-render-error')) {
        h.v.reanchor = true;
        finish(false);
        return;
      }
    } else {
      if (!h.waiting) {
        checkpointRun(h, false);
        if (h.selecting && h.u && !hasPaperSelection(h.v)) select(h.v, h.u);
      }
      h.waiting = pn;
      h.waitSince = ts;
      h.phase = 0;
      showPage(h.v, pn);
    }
    if (run === h) job = requestAnimationFrame(tick);
  }
  function advanceTo(h, to, ts) {
    if (!to) {
      finish(false);
      return;
    }
    if (to.waiting) {
      waitForPage(h, to.waiting, ts);
      return;
    }
    if (h.waiting) {
      // Loading time is neither time spent on the previous word nor credit for the new one.
      h.waiting = 0;
      h.since = performance.now();
      h.at = Date.now();
      h.next = Math.max(ts, h.next);
      h.phase = 0;
    }
    if (h.jumping) {
      if (!equal(h.u, to)) {
        const from = h.origin;
        place(h.v, to);
        reveal(h.v, to, true);
        persist(h.v);
        journal(h.v, 'navigate', {
          unit: 'sentence',
          dir: h.dir,
          n: 1,
          from,
          to: position(h.v),
          origin: h.u ? pair(h.u) : undefined,
          target: pair(to),
        });
        h.u = to;
      }
      finish(false);
      return;
    }
    if (!step(h, to)) {
      finish(false);
      return;
    }
    if (h.released) {
      finish(true);
      return;
    }
    render(h.v, h.u);
    job = requestAnimationFrame(tick);
  }
  function tick(ts) {
    const h = run;
    if (!h) return;
    if (!legal(h.v) || document.hidden || state.active !== h.v) {
      finish(false);
      return;
    }
    if (h.waiting) {
      advanceTo(h, nextFor(h), ts);
      return;
    }
    // PDF.js can replace the text spans after a deferred render or a zoom.
    if (!h.u.d.layer.isConnected || !h.u.row.items?.[0]?.ent.node.isConnected) {
      const fresh = find(h.v, point(h.u));
      if (fresh) h.u = fresh;
    }
    if (ts >= h.next) {
      const dt = clamp(ts - h.next, 0, 72);
      h.next = ts;
      h.phase += (dt * speed * (h.boost ? 1.25 : 1)) / 1000;
    }
    let candidate = nextFor(h);
    if (!candidate) {
      finish(false);
      return;
    }
    if (h.phase >= 1) {
      if (candidate.waiting) {
        waitForPage(h, candidate.waiting, ts);
        return;
      }
      if (!step(h, candidate)) {
        finish(false);
        return;
      }
      h.phase -= 1;
      candidate = nextFor(h);
    }
    if (!h.selecting) render(h.v, h.u, candidate?.waiting || h.u.page !== candidate?.page ? null : candidate, h.phase);
    if (run === h) job = requestAnimationFrame(tick);
  }
  function begin(v, e, dir, source) {
    if (!v || state.active !== v) return;
    clearTimeout(repairTimer);
    if (run) finish(false);
    stop();
    finishMove();
    end();
    const now = performance.now(),
      selecting = e.ctrlKey && e.shiftKey,
      jumping = e.ctrlKey && !selecting;
    const boost = !e.ctrlKey && dir === 1 && lastTap?.source === source && lastTap.v === v && now - lastTap.time <= 310;
    lastTap = null;
    if (!v.reviewing) return;
    if (!v.wave) setAid(v, 'wave');
    if (!legal(v)) return;
    const a = visible(v);
    if (!a) return;
    let u = find(v, v.book.bookmark);
    // The native scrollbar, page field and overview can all move the paper
    // without a wheel event. Never fetch an offscreen bookmark on a normal step.
    const pendingOrigin = !u && restoring?.v === v ? restoring.ref : null;
    if (!pendingOrigin && !inView(v, u)) u = visibleUnit(v, dir);
    const entryPage = +(pageAt(v, a.top + a.height * 0.5)?.dataset.page || 1);
    restoring = null;
    v.selectionPass = null;
    v.interacted = false;
    if (selecting) {
      if (!selection || !inSelection()) selection = u ? { anchor: point(u) } : null;
      clearPatches();
    } else clearSelection(v);
    const h = (run = {
      v,
      u,
      dir,
      source,
      selecting,
      jumping,
      entryPage,
      pendingOrigin,
      origin: jumping ? position(v) : null,
      boost,
      next: now + 220,
      phase: 0,
      began: now,
      since: now,
      at: Date.now(),
      from: u ? pair(u) : null,
      moved: false,
      spans: [],
      part: 0,
      count: 0,
      pass: session + '-' + (state.eventId + 1),
    });
    refresh();
    advanceTo(h, nextFor(h), now);
  }
  function key(v, e) {
    if (
      e.metaKey ||
      e.altKey ||
      e.target?.closest?.('button:not(.pdf-document-tool),[role=slider],[role=spinbutton],video,audio,a')
    )
      return false;
    if ((e.key === 'Shift' || e.key === 'Control') && v.wave && e.shiftKey && e.ctrlKey) {
      if (run?.u && !run.selecting && !run.jumping) {
        const h = run;
        checkpointRun(h, true);
        h.selecting = true;
        h.boost = false;
        h.began = performance.now();
        h.moved = false;
        selection = { anchor: point(h.u) };
        refresh();
      }
      suppressed = true;
      clearPatches();
      return false;
    }
    if (
      !['ArrowRight', 'ArrowLeft'].includes(e.key) ||
      (e.shiftKey && !e.ctrlKey) ||
      !q('[data-pdf-mode=read][aria-pressed=true]', v.el)
    )
      return false;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) begin(v, e, e.key === 'ArrowRight' ? 1 : -1, 'key');
    return true;
  }
  function keyup(e) {
    if (e.key === 'Control' || e.key === 'Shift') {
      if (run?.selecting) releaseStep();
      suppressed = false;
      if (!run) layout(state.active);
    }
    if (run?.source === 'key' && e.key === (run.dir > 0 ? 'ArrowRight' : 'ArrowLeft')) releaseStep();
  }
  on(window, 'keyup', keyup);
  on(document, 'selectionchange', () => {
    if (!state.active?.wave || state.press || run) return;
    if (hasPaperSelection(state.active)) clearPatches();
    else if (selection) {
      state.active.onSelection(false);
      selection = null;
      layout(state.active);
    }
  });
  function dismiss(v) {
    if (state.active === v && selection) {
      pause();
      end();
      clearSelection(v);
      layout(v);
    }
  }
  return {
    sample,
    dismiss,
    busy: () => !!run,
    toFrame,
    origin,
    start,
    mount,
    install,
    controls,
    restoreBookmark,
    leave,
    layout,
    pause,
    beforePointer,
    pointer,
    click,
    navigation,
    key,
    rest,
  };
}
