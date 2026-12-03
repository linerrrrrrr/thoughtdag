const regionSelector = '[data-selection-region-surface]';
const sizeGrip = '[data-selection-shape-edges] [data-resize-edge]';
const rangeGrip = '[data-selection-region-edge],[data-selection-region-resize],[data-selection-region-axis]';
const springPad = '[data-selection-size-pad]';
const handleSelector = [sizeGrip,rangeGrip,springPad].join(',');
const fillSelector = '[data-selection-region-hit],[data-selection-move]';
export const selectionPartsSelector = [regionSelector,handleSelector].join(',');

// The hit button and drag button operate the painted rectangle. Their shared
// region is the inspectable component, including when its controls use a portal.
export function selectionFillRegion(element:Element) {
  const fill = element.closest(fillSelector);
  return fill && (fill.closest(regionSelector)
    ?? fill.closest('.react-flow')?.querySelector('[data-selection-object-bounds], [data-selection-region-mode="editing"]'));
}

export function selectionPartKey(element:Element) {
  if (element.matches(regionSelector)) return 'SelectionRegion';
  if (element.matches(sizeGrip)) return 'SelectionResizeControls';
  if (element.matches(rangeGrip)) return 'SelectionRegionResizeHandle';
  if (element.matches(springPad)) return 'SelectionSpringPad';
}

export function selectionRegionTitle(element:Element) {
  if (!element.matches(regionSelector)) return;
  if (element.hasAttribute('data-selection-object-bounds')) return '所选对象包围框';
  if (element.hasAttribute('data-selection-resizer')) return '多选对象包围框';
  if (element.getAttribute('data-selection-region-mode') === 'inactive') return '保留的画布框选区域';
  return '画布框选区域';
}

export function inspectionBounds(element:Element) {
  if (element.hasAttribute('data-overview-ruler')) {
    const track = element.querySelector(':scope > [data-overview-ruler-track]');
    if (track) return track.getBoundingClientRect();
  }
  return element.getBoundingClientRect();
}

// Area inspection also includes graph objects visible through the tint.
// Only step behind a selection fill that actually tops the browser hit stack.
export function contentBehindSelection(stack:Element[]):Element | undefined {
  const first = stack[0];
  if (!first?.closest(fillSelector)) return first;
  return stack.find(hit=>!hit.closest(regionSelector + ',[data-selection-resizer]')) ?? first;
}
