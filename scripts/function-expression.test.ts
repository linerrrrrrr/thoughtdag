import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileFunctionExpression,
  createGuardedEvaluator,
  evaluateFunctionAt,
  extractPiecewisePoints,
  FUNCTION_EXPRESSION_LIMITS,
  FunctionExpressionError,
  piecewiseExpression,
  validateFunctionExpression,
} from '../src/lib/function-expression.ts';
import type {
  EvaluationResult,
  FunctionExpressionErrorCode,
  PiecewisePoint,
} from '../src/lib/function-expression.ts';

function near(actual: number, expected: number, message = ''): void {
  assert.ok(Number.isFinite(actual), `${message}: ${actual} is not finite`);
  assert.ok(Math.abs(actual - expected) <= 1e-11 * Math.max(1, Math.abs(expected)), `${message}: ${actual} != ${expected}`);
}

function throwsCode(action: () => unknown, code: FunctionExpressionErrorCode): FunctionExpressionError {
  try { action(); }
  catch (error: unknown) {
    assert.ok(error instanceof FunctionExpressionError, `Expected FunctionExpressionError, got ${String(error)}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`Expected ${code}`);
}

test('default project function families retain their numerical behavior', () => {
  const examples: ReadonlyArray<readonly [string, number, number]> = [
    ['2.5 * max(z, .32)', .04, .8],
    ['2.5 * max(z, .32)', 1, 2.5],
    ['2.5 * max(z, .32)', 2, 5],
    ['20 * max(z, .7)', .04, 14],
    ['14 * min(z, 1)', 2, 14],
    ['12 * min(z / .6, 1)', .3, 6],
    ['16 * min(z, 1)^1', .5, 8],
    ['16 * min(z, 1)^0', .04, 16],
    ['10.5 * z * max(z, .32)^(-1)', .22, 7.21875],
    ['10.5 * min(1, z / .22)', 2, 10.5],
    ['max(8,min(16,4*ceil(520*z/min(z,1)/128)))*min(z,1)', .5, 8],
    ['8 * min(1,max(z,.11)/.44) * .75 * z/max(z,.22)', 1, 6],
  ];
  for (const [source, zoom, expected] of examples) {
    const expression = compileFunctionExpression(source);
    near(expression.evaluate(zoom), expected, source);
    const result = evaluateFunctionAt(expression, zoom, { maxOutput: 100 });
    assert.ok(result.ok);
    near(result.value, expected, `guarded ${source}`);
  }
});

test('operator precedence, unary signs and normalized round trips preserve semantics', () => {
  const examples: ReadonlyArray<readonly [string, number]> = [
    ['-2^2', -4], ['(-2)^2', 4], ['2^-2', .25],
    ['2^3^2', 512], ['(2^3)^2', 64],
    ['1-(2-3)', 2], ['1/(2/3)', 1.5], ['2*(3/4)', 1.5],
    ['.5 + 1.25e-1 + 1E2', 100.625],
    ['-(-(+2))', 2], ['pow(2,3)^2', 64],
  ];
  for (const [source, expected] of examples) {
    const expression = compileFunctionExpression(source);
    near(expression.evaluate(1), expected, source);
    near(compileFunctionExpression(expression.normalized).evaluate(1), expected, expression.normalized);
  }
  for (const source of ['-(z+1)^2', 'z/(1/(z+1))', 'z-(z-2)', '(z^2)^3', 'z^(2^3)']) {
    const expression = compileFunctionExpression(source);
    const normalized = compileFunctionExpression(expression.normalized);
    for (const zoom of [.04, .123, .32, .5, 1, 1.7, 2]) near(normalized.evaluate(zoom), expression.evaluate(zoom), source);
  }
});

test('prefixes and Unicode operators normalize to the supported arithmetic language', () => {
  const expression = compileFunctionExpression('  F(Z) = 3 × max(Z, .5) ÷ 2 − .25  ');
  near(expression.evaluate(1), 1.25);
  assert.equal(expression.normalized, '3 * max(z, 0.5) / 2 - 0.25');
  assert.equal(compileFunctionExpression('s(z) = .2e1 · z').normalized, '2 * z');
});

test('diagnostics retain UTF-16 positions in the original input for host i18n', () => {
  const source = '  f(z) = 2 × mystery(z)';
  const error = throwsCode(() => compileFunctionExpression(source), 'unknown-identifier');
  assert.deepEqual(error.span, { start: source.indexOf('mystery'), end: source.indexOf('mystery') + 7 });
  assert.equal(error.position, error.span?.start);
  assert.match(error.message, /Unknown identifier/);
  const emojiSource = 's(z) = z + 😀';
  const emojiError = throwsCode(() => compileFunctionExpression(emojiSource), 'invalid-character');
  assert.deepEqual(emojiError.span, { start: emojiSource.indexOf('😀'), end: emojiSource.indexOf('😀') + 2 });
  assert.match(emojiError.message, /😀/);
});

test('only the documented math functions are accepted', () => {
  const cases: ReadonlyArray<readonly [string, number]> = [
    ['min(4,3,2)', 2], ['max(1,2,3)', 3], ['clamp(z,.2,.8)', .8],
    ['pow(z,2)', 1.5625], ['abs(-z)', 1.25],
    ['sqrt(4)+log(exp(2))', 4], ['ceil(z)', 2], ['floor(z)', 1],
    ['ceil(-z)', -1], ['floor(-z)', -2],
  ];
  for (const [source, expected] of cases) near(compileFunctionExpression(source).evaluate(1.25), expected, source);
  for (const source of ['constructor(z)', '__proto__()', 'sin(z)', 'alert(1)', 'Infinity', 'NaN']) {
    throwsCode(() => compileFunctionExpression(source), 'unknown-identifier');
  }
  for (const source of ['z; location=1', 'z[0]', 'Math.max(z,1)', 'z > 1', 'z ? 1 : 2']) {
    throwsCode(() => compileFunctionExpression(source), 'invalid-character');
  }
});

test('syntax, arity and resource errors fail before evaluation', () => {
  for (const source of ['', '  ', 's(z) = ']) throwsCode(() => compileFunctionExpression(source), 'empty-expression');
  for (const source of ['2z', '2**3', 'z(1)', '(z+1', 'max(z,1', 'max(z 1)']) throwsCode(() => compileFunctionExpression(source), 'syntax');
  for (const source of ['min()', 'pow(z)', 'sqrt(z,1)', 'clamp(z,1)', `max(${Array(33).fill('z').join(',')})`]) throwsCode(() => compileFunctionExpression(source), 'arity');
  throwsCode(() => compileFunctionExpression('1e309'), 'non-finite-input');
  throwsCode(() => compileFunctionExpression('1'.repeat(FUNCTION_EXPRESSION_LIMITS.maxLength + 1)), 'resource-limit');
  throwsCode(() => compileFunctionExpression('z+'.repeat(600) + 'z'), 'resource-limit');
  throwsCode(() => compileFunctionExpression('1+'.repeat(256) + '1'), 'resource-limit');
  throwsCode(() => compileFunctionExpression('('.repeat(60) + 'z' + ')'.repeat(60)), 'resource-limit');
  throwsCode(() => compileFunctionExpression('2^'.repeat(60) + '2'), 'resource-limit');
});

test('compiled AST and captured values are immutable', () => {
  const expression = compileFunctionExpression('2.5 * max(z,.32)');
  assert.ok(Object.isFrozen(expression));
  assert.ok(Object.isFrozen(expression.ast));
  assert.ok(expression.ast.type === 'binary');
  assert.ok(expression.ast.left.type === 'number');
  assert.equal(Reflect.set(expression.ast.left, 'value', 200), false);
  near(expression.evaluate(1), 2.5);
});

test('piecewise editing helpers preserve points and endpoint behavior', () => {
  const points: readonly PiecewisePoint[] = [
    { x: .04, y: .8 }, { x: .32, y: .8 }, { x: 1, y: 2.5 }, { x: 2, y: 5 },
  ];
  const source = piecewiseExpression(points);
  const expression = compileFunctionExpression(source);
  assert.deepEqual(extractPiecewisePoints(expression), points);
  assert.deepEqual(extractPiecewisePoints(expression.ast), points);
  near(expression.evaluate(-1), .8);
  near(expression.evaluate(.32), .8);
  near(expression.evaluate(.5), 1.25);
  near(expression.evaluate(3), 5);
  assert.equal(extractPiecewisePoints(compileFunctionExpression('2 * pw(z,.1,1,1,2)')), null);
  const signed = compileFunctionExpression('pw(z,-1,-2,1,+2)');
  assert.deepEqual(extractPiecewisePoints(signed), [{ x: -1, y: -2 }, { x: 1, y: 2 }]);
  assert.ok(signed.ast.type === 'call');
  assert.equal(signed.ast.args[1]?.type, 'number');
  near(signed.evaluate(0), 0);
});

test('piecewise coordinates must be finite literals in strictly increasing order', () => {
  for (const source of ['pw(z,.1,1)', 'pw(z,.1,1,1,2,3)']) throwsCode(() => compileFunctionExpression(source), 'arity');
  for (const source of ['pw(z,.1,1,.1,2)', 'pw(z,1,1,.1,2)']) throwsCode(() => compileFunctionExpression(source), 'piecewise-order');
  for (const source of ['pw(z,.1,z,1,2)', 'pw(z+1,.1,1,1,2)', 'pw(z,.1+.1,1,1,2)']) throwsCode(() => compileFunctionExpression(source), 'piecewise-coordinate');
  throwsCode(() => piecewiseExpression([{ x: 1, y: 1 }, { x: 1, y: 2 }]), 'piecewise-order');
  throwsCode(() => piecewiseExpression([{ x: .1, y: 1 }, { x: Infinity, y: 2 }]), 'piecewise-coordinate');
  throwsCode(() => piecewiseExpression([{ x: .1, y: 1 }]), 'arity');
  throwsCode(() => piecewiseExpression(Array.from({ length: 129 }, (_, x) => ({ x, y: 1 }))), 'arity');
});

test('piecewise interpolation avoids avoidable overflow from finite endpoints', () => {
  const expression = compileFunctionExpression('pw(z,-1e308,-1e308,1e308,1e308)');
  const evaluate = createGuardedEvaluator(expression, { minOutput: -1e308, maxOutput: 1e308 });
  const middle = evaluate(0);
  assert.ok(middle.ok);
  near(middle.value, 0);
  const quarter = evaluate(-5e307);
  assert.ok(quarter.ok);
  near(quarter.value, -5e307);
});

test('guarded evaluation returns typed failures for domains and finite-value limits', () => {
  const cases: ReadonlyArray<readonly [string, FunctionExpressionErrorCode]> = [
    ['1/(z-1)', 'domain-error'], ['sqrt(-1)', 'domain-error'],
    ['log(0)', 'domain-error'], ['pow(-2,.5)', 'domain-error'],
    ['(-2)^.5', 'domain-error'], ['clamp(z,2,1)', 'domain-error'],
    ['exp(1000)', 'non-finite-output'],
  ];
  for (const [source, code] of cases) {
    const result = createGuardedEvaluator(compileFunctionExpression(source))(1);
    assert.equal(result.ok, false, source);
    if (result.ok) assert.fail('Expected a failed Result');
    assert.equal(result.error.code, code, source);
    assert.equal(result.error.zoom, 1);
    assert.ok(result.error.span);
  }
  const invalidZoom = evaluateFunctionAt(compileFunctionExpression('2'), Number.NaN);
  assert.equal(invalidZoom.ok, false);
  if (!invalidZoom.ok) assert.equal(invalidZoom.error.code, 'non-finite-input');
});

test('signed output ranges and inclusive bounds are explicitly controlled by the host', () => {
  const expression = compileFunctionExpression('z-1');
  const defaultResult = evaluateFunctionAt(expression, .04);
  assert.equal(defaultResult.ok, false);
  if (!defaultResult.ok) {
    assert.equal(defaultResult.error.code, 'output-below-minimum');
    assert.equal(defaultResult.error.limit, 0);
  }
  const signed = createGuardedEvaluator(expression, { minOutput: -1, maxOutput: 1 });
  const low = signed(.04), high = signed(2);
  assert.ok(low.ok && high.ok);
  near(low.value, -.96);
  near(high.value, 1);
  const above = signed(2.1);
  assert.equal(above.ok, false);
  if (!above.ok) assert.equal(above.error.code, 'output-above-maximum');
  assert.equal(validateFunctionExpression(compileFunctionExpression('-2'), { minOutput: -3, maxOutput: -1 }).valid, true);
  assert.equal(validateFunctionExpression(compileFunctionExpression('0'), { minOutput: 0, maxOutput: 0 }).maxValue, 0);
});

test('sampling includes piecewise knots, requested renderer points and extrema metadata', () => {
  const expression = compileFunctionExpression('pw(z,.04,.8,.317123,.8,1,2.5,2,5)');
  const result = validateFunctionExpression(expression, { maxOutput: 8, sampleZooms: [.71329, 1.42119] });
  assert.equal(result.kind, 'sampled');
  assert.ok(result.sampleCount >= 393);
  assert.ok(result.knots.includes(.317123));
  assert.ok(result.samples.some(sample => sample.zoom === .71329));
  assert.ok(result.samples.some(sample => sample.zoom === 1.42119));
  near(result.minValue, .8);
  near(result.maxValue, 5);
  near(result.minimum.value, result.minValue);
  near(result.maximum.value, result.maxValue);
  assert.equal(result.maxOutput, 8);
});

test('a sampled acceptance is not a whole-domain proof: guard actual evaluations', () => {
  // The invalid interval is deliberately narrower than the uniform sample gap.
  // The midpoint is an expression of literals, not itself a sampled literal.
  const source = 'sqrt((z-(.5+.000001))^2-.0000000000001)';
  const expression = compileFunctionExpression(source);
  const result = validateFunctionExpression(expression);
  assert.equal(result.valid, true);
  assert.equal(result.kind, 'sampled');
  const actualZoom = .500001;
  const runtime = createGuardedEvaluator(expression)(actualZoom);
  assert.equal(runtime.ok, false);
  if (!runtime.ok) {
    assert.equal(runtime.error.code, 'domain-error');
    assert.equal(runtime.error.zoom, actualZoom);
  }
  const error = throwsCode(() => validateFunctionExpression(expression, { sampleZooms: [actualZoom] }), 'domain-error');
  assert.equal(error.zoom, actualZoom);
  // The fallback is deliberately a host decision, not a silent change of input.
  const fallback = evaluateFunctionAt(compileFunctionExpression('2.5*max(z,.32)'), actualZoom);
  assert.ok(fallback.ok);
  const fallbackValue = fallback.value;
  const displayed = (result: EvaluationResult): number => result.ok ? result.value : fallbackValue;
  near(displayed(runtime), 2.5 * actualZoom);
});

test('invalid sampling or output configuration cannot disable validation', () => {
  const expression = compileFunctionExpression('z');
  for (const options of [
    { minZoom: 2, maxZoom: 1 }, { minZoom: -1e308, maxZoom: 1e308 },
    { minOutput: 5, maxOutput: 2 }, { maxOutput: Infinity },
    { sampleCount: 392 }, { sampleCount: 4098 }, { sampleCount: 500.5 },
    { sampleZooms: [Number.NaN] }, { sampleZooms: [3] },
    { minZoom: 1, maxZoom: 1 + Number.EPSILON },
  ]) throwsCode(() => validateFunctionExpression(expression, options), 'invalid-options');
  throwsCode(() => validateFunctionExpression(expression, { sampleZooms: Array(2049).fill(1) }), 'resource-limit');
  const runtime = createGuardedEvaluator(expression, { minOutput: 5, maxOutput: 2 })(1);
  assert.equal(runtime.ok, false);
  if (!runtime.ok) assert.equal(runtime.error.code, 'invalid-options');
});
