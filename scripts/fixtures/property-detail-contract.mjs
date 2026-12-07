import assert from 'node:assert/strict';

export const propertyDetailParts = ['header', 'context-fields', 'preview', 'chart', 'zoom', 'formula', 'footer'];
export const priorityPropertyFamilies = ['bodyInsets', 'shell', 'clearance', 'ports', 'ruler'];

export async function propertyCatalog(page) {
  return page.evaluate(async () => {
    const { designRules } = await import('/src/lib/design-rule-catalog.ts');
    const { ruleScene } = await import('/src/lib/design-rule-families.ts');
    const { propertyDetailCapabilities } = await import('/src/lib/property-detail-registry.ts');
    const { propertyPreviewDescriptor } = await import('/src/lib/property-preview-model.ts');
    return designRules.map(rule => ({
      id: rule.id, family: rule.family, scene: ruleScene(rule.family),
      typeMetric: rule.typeMetric, inputs: rule.inputs, sample: rule.sample,
      capability: propertyDetailCapabilities(rule), preview: propertyPreviewDescriptor(rule.id),
    }));
  });
}

/** Select a real menu route; never mount a replacement component or inject a rule ID. */
export async function selectProperty(page, id, catalog) {
  const route = catalog.find(item => item.id === id);
  assert.ok(route, 'The requested route exists in the production catalog: ' + id);
  const panel = page.locator('[data-settings-panel]');
  const overview = panel.locator('[data-rule-overview]');
  const heading = panel.locator('[data-rule-detail]');
  if (await heading.isVisible() && await heading.getAttribute('data-rule-detail') !== route.family) {
    await panel.locator('[data-rule-back]').click();
  }
  if (await overview.isVisible()) {
    await overview.locator(`[data-rule-scene="${route.scene}"]`).click();
    await overview.locator(`[data-rule-family="${route.family}"]`).click();
  }
  if (route.typeMetric) {
    const role = panel.locator('[data-rule-role]');
    const selected = await role.locator(`[data-role="${route.typeMetric.role}"]`).getAttribute('value');
    await role.selectOption(selected);
    await panel.locator('[data-rule-metric]').selectOption(id);
  } else if (await panel.locator('[data-rule-choices]').isVisible()) {
    await panel.locator(`[data-rule-choices] label:has(input[value="${id}"])`).click();
  } else if (await panel.locator('[data-rule-property]').isVisible()) {
    await panel.locator('[data-rule-property]').selectOption(id);
  }
  const detail = panel.locator(`[data-property-detail="${id}"]`);
  await detail.waitFor({ state: 'visible' });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return detail;
}

const close = (actual, expected, label, tolerance = 1.5) => assert.ok(
  Math.abs(actual - expected) <= tolerance,
  `${label}: expected ${expected}, received ${actual}`,
);

/** The same invariant is called for source, derived and fixed rules. No capability can skip it. */
export async function assertPropertyDetail(page, route, { expanded } = {}) {
  const panel = page.locator('[data-settings-panel]');
  const detail = panel.locator(`[data-property-detail="${route.id}"]`);
  assert.equal(await panel.locator('[data-property-detail]').count(), 1, 'Exactly one detail frame owns the selected property');
  assert.equal(await detail.getAttribute('data-property-capability'), route.capability.kind, route.id + ' declares its actual editing capability');
  assert.equal(await panel.locator('.canvas-type-workspace, .canvas-type-curve, .type-demo').count(), 0,
    route.id + ' must not fall back to a retired detail or preview');
  for (const part of propertyDetailParts) {
    assert.equal(await detail.locator(`[data-property-part="${part}"]`).count(), 1, route.id + ' has one shared ' + part + ' region');
  }
  const preview = detail.locator('[data-property-part="preview"]');
  const plot = detail.locator('[data-property-part="chart"]');
  const zoom = detail.locator('[data-property-part="zoom"]');
  const footer = detail.locator('[data-property-part="footer"]');
  const formula = detail.locator('[data-property-part="formula"]');
  for (const region of [detail.locator('[data-property-part="header"]'), detail.locator('[data-property-part="context-fields"]'), preview, plot, zoom, footer]) {
    assert.ok(await region.isVisible(), route.id + ' keeps every common work region visible');
  }
  if (expanded !== undefined) assert.equal(await formula.isVisible(), expanded, route.id + ' formula disclosure');
  const specimen = detail.locator(`[data-property-preview="${route.id}"]`);
  assert.ok(await specimen.isVisible(), route.id + ' uses a real visible preview');
  assert.equal(await specimen.getAttribute('data-preview-kind'), route.preview.kind, route.id + ' uses its explicit preview renderer');
  assert.equal(await specimen.getAttribute('data-preview-part'), route.preview.part, route.id + ' selects the explicit semantic part of that renderer');
  const metric = specimen.locator(`[data-rule-sample="${route.id}"]`);
  assert.ok(await metric.count() >= 1, route.id + ' exposes the real measured part of its specimen');
  assert.ok(await metric.first().isVisible(), route.id + ' measured specimen is visible, not merely attached');
  const visibleSpecimen = await metric.first().evaluate(el => {
    const metric = el.getBoundingClientRect();
    const stage = el.closest('[data-property-preview]').getBoundingClientRect();
    const width = Math.max(0, Math.min(metric.right, stage.right) - Math.max(metric.left, stage.left));
    const height = Math.max(0, Math.min(metric.bottom, stage.bottom) - Math.max(metric.top, stage.top));
    return { width, height };
  });
  assert.ok(visibleSpecimen.width > 0 && visibleSpecimen.height > 0,
    route.id + ' measured specimen intersects its visible stage rather than sitting outside the clipping region');
  const verticalTicks = await plot.locator('[data-property-y-label]').evaluateAll(labels => labels.map(label => {
    const box = label.getBoundingClientRect();
    return { text: label.textContent, top: box.top, bottom: box.bottom };
  }).sort((a, b) => a.top - b.top));
  assert.ok(verticalTicks.length >= 2, route.id + ' exposes its actual visible y-axis labels');
  for (let index = 1; index < verticalTicks.length; index++) {
    const above = verticalTicks[index - 1], below = verticalTicks[index];
    assert.ok(below.top >= above.bottom - .5,
      route.id + ' adjacent y-axis labels do not overlap: ' + above.text + ' / ' + below.text);
  }
  const layout = await detail.evaluate(el => {
    const part = name => el.querySelector(`[data-property-part="${name}"]`);
    const rect = node => {
      const box = node.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
    };
    const preview = part('preview'), chart = part('chart'), zoom = part('zoom'), footer = part('footer');
    const rootStyle = getComputedStyle(document.documentElement);
    const chartStyle = getComputedStyle(chart), zoomStyle = getComputedStyle(zoom);
    const workbench = chart.parentElement;
    return {
      detail: rect(el), preview: rect(preview), chart: rect(chart), zoom: rect(zoom), footer: rect(footer),
      previewHeading: rect(el.querySelector('.function-curve-editor__preview-heading')),
      chartHeading: rect(el.querySelector('.function-curve-editor__chart-heading')),
      logicalWidth: el.clientWidth, breakpoint: 40 * parseFloat(rootStyle.fontSize),
      overflow: el.scrollWidth > el.clientWidth + 1,
      workbenchOverflow: workbench.scrollWidth > workbench.clientWidth + 1,
      composition: {
        border: getComputedStyle(workbench).borderTopWidth,
        radius: getComputedStyle(workbench).borderTopLeftRadius,
        font: chartStyle.fontFamily,
        fontSize: chartStyle.fontSize,
        zoomGap: zoomStyle.gap,
      },
    };
  });
  assert.equal(layout.overflow, false, route.id + ' detail has no horizontal overflow');
  assert.equal(layout.workbenchOverflow, false, route.id + ' workbench has no horizontal overflow');
  for (const part of ['preview', 'chart', 'zoom', 'footer']) {
    const box = layout[part];
    assert.ok(box.width > 1 && box.height > 1, route.id + ' ' + part + ' has usable dimensions');
    assert.ok(box.x >= layout.detail.x - 1.5 && box.right <= layout.detail.right + 1.5, route.id + ' ' + part + ' stays inside its detail');
  }
  if (layout.logicalWidth > layout.breakpoint) {
    close(layout.preview.y, layout.chart.y, route.id + ' preview and chart share a row');
    close(layout.preview.height, layout.chart.height, route.id + ' preview and chart share a stage height');
    close(layout.previewHeading.y, layout.chartHeading.y, route.id + ' visible stage headings align');
    assert.ok(layout.chart.x >= layout.preview.right - 1.5, route.id + ' chart follows the preview without overlap');
  } else {
    assert.ok(layout.preview.y >= layout.chart.bottom - 1.5, route.id + ' narrow layout puts the chart before the preview');
    close(layout.preview.x, layout.chart.x, route.id + ' narrow stages share a left edge');
    close(layout.preview.width, layout.chart.width, route.id + ' narrow stages share a width');
  }
  assert.ok(layout.footer.y >= Math.max(layout.preview.bottom, layout.chart.bottom, layout.zoom.bottom) - 1.5,
    route.id + ' actions and status follow the work regions');
  if (route.capability.kind !== 'source') {
    assert.equal(await detail.locator('[data-function-point], textarea:not([readonly]), [data-editor-action="save"]').count(), 0,
      route.id + ' preserves read-only semantics inside the shared frame');
  }
  if (route.capability.kind === 'derived') {
    for (const selector of ['[data-property-default-rule]', '[data-property-source-expression]']) {
      assert.equal(await formula.locator(selector).count(), 1, route.id + ' distinguishes the default rule from its current source expression');
      if (expanded === true) assert.ok(await formula.locator(selector).isVisible(), route.id + ' shows both derivation and current source when expanded');
    }
  }
  return layout;
}

export async function previewFit(element) {
  return element.evaluate(el => Number(el.closest('[data-preview-fit]')?.getAttribute('data-preview-fit') ?? 1));
}

export async function unscaledSampleBox(element) {
  return element.evaluate(el => {
    const fit = Number(el.closest('[data-preview-fit]')?.getAttribute('data-preview-fit') ?? 1);
    if (!(fit > 0 && Number.isFinite(fit))) throw new Error('Invalid preview display scale');
    const box = el.getBoundingClientRect();
    return { x: box.x / fit, y: box.y / fit, width: box.width / fit, height: box.height / fit };
  });
}
