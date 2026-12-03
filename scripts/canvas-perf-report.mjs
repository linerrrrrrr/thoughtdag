import assert from 'node:assert/strict';

// Bump the scenario version when the fixture, measurement boundaries or warm-up protocol changes.
const scenario = 'canvas-pan-edit/v1';
export const MIN_CANVAS_PERF_RUNS = 7;
const absoluteAllowanceMs = { panFrameP95Ms: 2, resumeInputMs: 10 };

function quantile(sorted, fraction) {
  const index = (sorted.length - 1) * fraction;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo);
}

export function createCanvasPerfReport(environment, runs) {
  for (const key of ['browserVersion', 'platform', 'arch', 'cpuModel', 'appMode']) {
    assert.ok(typeof environment?.[key] === 'string' && environment[key].trim(), `Missing environment.${key}`);
  }
  assert.ok(typeof environment.scenarioHash === 'string' && /^[a-f0-9]{64}$/.test(environment.scenarioHash),
    'Expected environment.scenarioHash to be a SHA-256 hex digest of the scenario');
  for (const key of ['width', 'height']) {
    const dimension = environment.viewport?.[key];
    assert.ok(Number.isSafeInteger(dimension) && dimension > 0, `Invalid viewport.${key}`);
  }
  assert.ok(Array.isArray(runs) && runs.length >= MIN_CANVAS_PERF_RUNS,
    `Expected at least ${MIN_CANVAS_PERF_RUNS} measured runs, after warm-up`);
  const summary = {};
  for (const metric of Object.keys(absoluteAllowanceMs)) {
    const values = [];
    for (const run of runs) {
      const value = run?.[metric];
      assert.ok(Number.isFinite(value) && value > 0, `Invalid sample for ${metric}`);
      values.push(value);
    }
    values.sort((a, b) => a - b);
    summary[metric] = { p25Ms: quantile(values, 0.25), medianMs: quantile(values, 0.5), p75Ms: quantile(values, 0.75) };
  }
  return { scenario, environment, runs, summary };
}

export function compareCanvasPerfReports(baseline, current) {
  for (const report of [baseline, current]) {
    assert.equal(report?.scenario, scenario, 'Incompatible canvas performance scenario or protocol');
    const rebuilt = createCanvasPerfReport(report.environment, report.runs);
    assert.deepEqual(report.summary, rebuilt.summary, 'Summary does not match recorded samples');
  }
  assert.deepEqual(current.environment, baseline.environment, 'Performance environments differ');

  const metrics = {};
  for (const [metric, minimumMs] of Object.entries(absoluteAllowanceMs)) {
    const before = baseline.summary[metric];
    const after = current.summary[metric];
    const budgetMs = Math.max(minimumMs, 0.1 * before.medianMs);
    // Use both central halves as an empirical noise band, not a confidence interval.
    const lowerDeltaMs = after.p25Ms - before.p75Ms;
    const upperDeltaMs = after.p75Ms - before.p25Ms;
    let status = 'inconclusive';
    if (lowerDeltaMs > budgetMs) status = 'regression';
    if (upperDeltaMs <= budgetMs) status = 'pass';
    metrics[metric] = {
      status, baselineMedianMs: before.medianMs, currentMedianMs: after.medianMs,
      deltaMs: after.medianMs - before.medianMs, budgetMs, lowerDeltaMs, upperDeltaMs,
    };
  }
  const outcomes = Object.values(metrics).map(metric => metric.status);
  let status = 'pass';
  if (outcomes.includes('inconclusive')) status = 'inconclusive';
  if (outcomes.includes('regression')) status = 'regression';
  return { status, metrics };
}
