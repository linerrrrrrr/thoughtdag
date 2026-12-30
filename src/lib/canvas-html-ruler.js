import { rulerGeometry } from './canvas-dimensions';
import { rulerLane } from './ruler-design';
import { rulerStack } from './ruler-glyph';
import { projectRuler, projectRulerRows, rulerDrawingStyle, rulerMarkStyle, rulerRoom, rulerStackRoom } from './ruler-zoom';

function setStyle(el, values) {
  for (const [name, value] of Object.entries(values)) el.style.setProperty(name, value ?? '');
}

// The same captured handles follow the card through every detail level.
// Preserve their vertical coordinates, document IDs and event targets.
function readRail(rail) {
  const ticks = [], aliases = [];
  let digits = 2;
  for (const el of rail.querySelectorAll('.overview-ruler-mark')) {
    const kind = el.dataset.rulerKind ?? el.dataset.rulerAlias;
    const number = el.dataset.exportChapter;
    if (number) digits = Math.max(digits, number.length);
    const mark = { id: el.dataset.handleid, chapter: kind === 'highlight' ? undefined : { kind } };
    const row = { el, kind, number, mark, fraction: parseFloat(el.style.top) / 100,
      stack: el.querySelector('[data-ruler-stack]'), span: el.querySelector('[data-ruler-span]') };
    if (el.hasAttribute('data-ruler-alias')) aliases.push(row);
    else ticks.push(row);
  }
  return { rail, ticks, aliases, digits, lanes: [...rail.querySelectorAll('[data-ruler-lane]')] };
}

function drawRail({ rail, ticks, aliases, lanes }, projection, trackWidth, height, reduced) {
  const { drawing, scale, inset, outer, columns, glyphs } = projection;
  const passive = drawing.reading || drawing.lines;
  rail.dataset.rulerLabel = drawing.mark;
  setStyle(rail, { ...rulerDrawingStyle(projection, trackWidth), '--ruler-inset': inset + 'px',
    visibility: scale ? '' : 'hidden', width: outer * scale - inset + 'px' });
  lanes.forEach((lane, i) => {
    lane.style.left = columns[i].left * scale - inset + 'px';
    lane.style.width = (drawing.solid || passive ? columns[i].width : 2) * scale + 'px';
  });
  const band = rail.querySelector('[data-ruler-projection]');
  if (band) {
    band.hidden = !passive;
    band.style.left = columns[0].left * scale - inset + 'px';
    band.style.width = columns[0].width * scale + 'px';
    band.querySelector('svg')?.setAttribute('width', String(columns[0].width * scale));
  }
  for (const tick of ticks) tick.top = tick.fraction * height;
  const rows = projectRulerRows(ticks, projection, !!reduced);
  for (const { el, kind } of aliases) setStyle(el, rulerMarkStyle(projection, glyphs[kind], rulerLane(drawing, kind), false, Infinity));
  ticks.forEach(({ el, kind, number, stack, span }, i) => {
    const { lane, glyph, paired, gap, condensed } = rows[i];
    setStyle(el, rulerMarkStyle(projection, glyph, lane, paired, gap));
    if (stack) {
      const size = rulerStack(drawing, glyph, kind, Number(stack.dataset.rulerStack), rulerStackRoom(ticks, i, drawing), scale);
      setStyle(stack, { width: size.width + 'px', height: size.height + 'px', 'margin-top': -size.inkHeight / 2 + 'px',
        '--ruler-stack-pitch': size.pitch + 'px' });
    }
    if (span) {
      span.hidden = !drawing.spans;
      span.style.left = (columns[lane].left - glyph.left - 2) * scale + 'px';
    }
    if (!number) return;
    el.toggleAttribute('data-ruler-condensed', !!condensed);
    let label = el.querySelector('.ruler-number');
    if (glyph.labelX === undefined) {
      label?.remove();
      delete el.dataset.rulerNumber;
    } else if (!label) {
      el.dataset.rulerNumber = number;
      label = document.createElement('span');
      label.className = 'ruler-number';
      label.dataset.typeSurface = 'ruler-number';
      label.setAttribute('aria-hidden', 'true');
      label.textContent = number;
      el.append(label);
    }
  });
}

/** Rebuild the neighbor index on a geometry change, never on an ordinary pan. */
export function bindOfflineRulers(flow, boxes, exponent) {
  const { design, trackWidth } = JSON.parse(flow.dataset.exportRuler);
  const cards = boxes.filter(b => !b.el.hasAttribute('data-export-frame')).map(box => {
    const rail = box.el.querySelector(':scope > [data-node-detail-level] > [data-overview-ruler]');
    return { id: box.el.dataset.id, position: box, box, data: {}, drawing: rail && readRail(rail) };
  });
  const sources = cards.filter(card => card.drawing);
  let snapshot;
  return (zoom, resized) => {
    if (!sources.length) return false;
    if (!snapshot || resized) {
      for (const card of cards) card.measured = card.box;
      snapshot = cards.slice();
    }
    let changed = false;
    for (const card of sources) {
      const { rail, digits } = card.drawing;
      const level = rail.parentElement.dataset.nodeOverviewSurface;
      const current = level ? zoom : 1;
      if (!resized && card.zoom === current && card.level === level) continue;
      card.zoom = current;
      card.level = level;
      const projection = projectRuler(design, digits, level, current, rulerRoom(snapshot, card), exponent);
      drawRail(card.drawing, projection, trackWidth, Math.max(0, card.box.height - 2 * rulerGeometry.inset), level);
      changed = true;
    }
    return changed;
  };
}
