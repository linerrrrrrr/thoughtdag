import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvasPerfReport, compareCanvasPerfReports, MIN_CANVAS_PERF_RUNS } from './canvas-perf-report.mjs';

const environment = {
  platform: 'test', arch: 'test', cpuModel: 'test', browserVersion: 'test', appMode: 'vite-dev',
  viewport: { width: 1280, height: 800 }, scenarioHash: 'a'.repeat(64),
};
const repeat = value => Array(MIN_CANVAS_PERF_RUNS).fill(value);
function report(frames, inputs) {
  return createCanvasPerfReport(environment, frames.map((panFrameP95Ms, i) => ({ panFrameP95Ms, resumeInputMs: inputs[i] })));
}
const reference = report(repeat(20), repeat(100));

test('a faster pan cannot offset a slower return to editing', () => {
  const comparison = compareCanvasPerfReports(reference, report(repeat(10), repeat(123)));
  assert.equal(comparison.metrics.panFrameP95Ms.status, 'pass');
  assert.equal(comparison.metrics.resumeInputMs.status, 'regression');
  assert.equal(comparison.status, 'regression');
});

test('both runs contribute noise; a single outlier does not move the decision', () => {
  const noisy = report([15, 20, 20, 21, 24, 25, 26], repeat(100));
  for (const [before, after] of [[reference, noisy], [noisy, reference]]) {
    // Only the forward comparison straddles the 2 ms allowance.
    assert.equal(compareCanvasPerfReports(before, after).status, before === reference ? 'inconclusive' : 'pass');
  }
  assert.equal(compareCanvasPerfReports(noisy, noisy).status, 'inconclusive');
  assert.equal(compareCanvasPerfReports(reference, report([16, 16, 16, 16, 16, 16, 100], repeat(110))).status, 'pass');
});

test('incompatible reports and missing or corrupted measurements cannot clear review', () => {
  const clone = JSON.parse(JSON.stringify(reference));
  assert.equal(compareCanvasPerfReports(reference, clone).status, 'pass');
  assert.throws(() => compareCanvasPerfReports(reference, { ...clone, scenario: 'other' }), /protocol/);
  assert.throws(() => compareCanvasPerfReports(reference, { ...clone, environment: { ...environment, scenarioHash: 'b'.repeat(64) } }), /environments differ/);
  assert.throws(() => createCanvasPerfReport(environment, reference.runs.slice(1)), /at least/);
  assert.throws(() => report(repeat(0), repeat(100)), /Invalid sample/);
  clone.summary.panFrameP95Ms.medianMs = 1;
  assert.throws(() => compareCanvasPerfReports(reference, clone), /Summary/);
});
