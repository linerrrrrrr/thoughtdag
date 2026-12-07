// Deliberately named condition cases. A route visit alone is not branch coverage.
export const priorityPropertyIds = {
  bodyInsets: ['insetX', 'insetY', 'contentX'],
  shell: ['width', 'height', 'outerRadius', 'innerRadius'],
  clearance: ['nodeRowGap', 'nodeColumnGap'],
  ports: ['port', 'overviewPort', 'portRadius', 'portHit', 'overviewPortHit'],
  ruler: ['rulerGap', 'rulerTick', 'rulerThickness', 'rulerHighlightThickness', 'rulerTrack'],
};

export const visualEnvironments = [
  { id: 'wide-zh-dark', width: 1600, height: 1100, lang: 'zh', theme: 'dark', scope: 'all-properties' },
  { id: 'wide-en-light', width: 1440, height: 1000, lang: 'en', theme: 'light', scope: 'representative-structures-and-priority-families' },
  { id: 'narrow-zh-light', width: 390, height: 844, lang: 'zh', theme: 'light', scope: 'representative-structures-and-priority-families' },
  { id: 'narrow-en-dark', width: 420, height: 900, lang: 'en', theme: 'dark', scope: 'representative-structures-and-priority-families' },
];

const makeCase = (id, name, values, reason) => ({ id: `${id}/${name}`, propertyId: id, values, reason });
export function propertyConditionCases(id) {
  if (id === 'width' || id === 'height') return [
    makeCase(id, 'small-footprint', { [id]: 20, zoom: .04 }, 'Small positive saved dimension at the minimum camera zoom'),
    makeCase(id, 'large-footprint', { [id]: 960, zoom: 2 }, 'Large saved dimension at the maximum camera zoom'),
  ];
  if (id === 'outerRadius' || id === 'innerRadius') return [
    makeCase(id, 'short-width', { width: 120, height: 300, zoom: 1 }, 'Width is the limiting side'),
    makeCase(id, 'short-height', { width: 300, height: 120, zoom: 1 }, 'Height is the limiting side'),
    makeCase(id, 'radius-cap', { width: 960, height: 960, zoom: 2 }, 'The radius token limits the corner'),
    makeCase(id, 'near-zero', { width: 10, height: 100, zoom: .04 }, 'The inner radius clamps to zero; the outer radius remains positive'),
  ];
  if (id === 'insetX' || id === 'contentX') return [
    makeCase(id, 'narrow-content', { width: 150, zoom: 1 }, 'Narrow horizontal inset branch'),
    makeCase(id, 'middle-content', { width: 300, zoom: 1 }, 'Middle horizontal inset branch'),
    makeCase(id, 'wide-content', { width: 520, zoom: 1 }, 'Wide horizontal inset branch'),
    makeCase(id, 'before-inset-break', { width: 300, zoom: 1.28 }, 'Last middle-width value after reading compensation'),
    makeCase(id, 'after-inset-break', { width: 300, zoom: 1.29 }, 'First wide-width value after reading compensation'),
  ];
  if (id === 'nodeRowGap' || id === 'nodeColumnGap') {
    const axis = id === 'nodeRowGap' ? 'y' : 'x';
    const cases = [];
    for (const direction of ['vertical', 'horizontal']) for (const density of ['compact', 'standard', 'relaxed']) {
      cases.push(makeCase(id, `auto-${direction}-${density}`, { placement: 'auto', direction, density, zoom: .11 },
        'Automatic placement chooses the appropriate chain or cross-axis gap'));
    }
    for (const [name, coordinate] of [['negative', -40], ['zero', 0], ['overlap', 40], ['clear', 1200]]) {
      cases.push(makeCase(id, `manual-${name}`, { placement: 'manual', coordinate: { axis, value: coordinate }, zoom: .11 },
        'Signed origin distance is converted to the actual visible border clearance'));
    }
    cases.push(makeCase(id, 'manual-touching', { placement: 'manual', touching: true, zoom: .11 },
      'The neighboring outline starts exactly at the current visible extent, producing zero clearance'));
    for (const zoom of [.04, .22, .44, 1, 2]) cases.push(makeCase(id, `compact-scale-${zoom}`,
      { placement: 'auto', direction: 'vertical', density: 'standard', zoom }, 'Compact type and padding cross their scale boundaries'));
    return cases;
  }
  if (priorityPropertyIds.ports.includes(id) || priorityPropertyIds.ruler.includes(id) || id === 'insetY') {
    return [.04, .16, .32, 1, 2].map(zoom => makeCase(id, `zoom-${zoom}`, { zoom },
      id === 'rulerHighlightThickness' ? 'Highlight stroke below, at and above its floor' : 'The same specimen follows its declared coordinate space'));
  }
  return [];
}

/** Cover every renderer, family and capability without pretending to test the full Cartesian product. */
export function representativePropertyIds(rows) {
  const ids = new Set(Object.values(priorityPropertyIds).flat());
  for (const key of [row => row.preview.kind + ':' + row.preview.part, row => row.family, row => row.capability.kind]) {
    const found = new Set();
    for (const row of rows) if (!found.has(key(row))) { found.add(key(row)); ids.add(row.id); }
  }
  return [...ids];
}

export function propertyCoveragePlan(rows) {
  const representatives = new Set(representativePropertyIds(rows));
  return {
    schemaVersion: 1,
    claim: 'All base routes; all explicit preview kinds and selected parts; named conditional cases for 19 priority properties; representative theme/language/width combinations. Not an exhaustive Cartesian product.',
    status: 'planned',
    environments: visualEnvironments,
    properties: rows.map(row => ({
      id: row.id, family: row.family, capability: row.capability.kind, sourceId: row.capability.sourceId ?? null,
      previewKind: row.preview.kind, previewPart: row.preview.part,
      commonRegions: ['header', 'context-fields', 'preview', 'chart', 'zoom', 'formula', 'footer'],
      states: ['formula-collapsed', 'formula-expanded'],
      environments: visualEnvironments.filter(env => env.scope === 'all-properties' || representatives.has(row.id)).map(env => env.id),
      conditionalCases: propertyConditionCases(row.id),
      capabilityBehavior: row.capability.kind === 'source' ? 'editable-source-session' : row.capability.kind === 'derived' ? 'read-only-with-source-navigation' : 'read-only-rule',
      execution: 'not-run',
    })),
  };
}
