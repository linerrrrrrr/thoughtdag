/**
 * Arithmetic expressions for the ThoughtDAG function editor.
 *
 * This module has no DOM access, dynamic JavaScript evaluation, or dependencies.
 *
 * compileFunctionExpression / validateFunctionExpression throw typed errors.
 * A successful sampled validation is NOT a proof over a continuous domain.
 * Renderers must use createGuardedEvaluator for EVERY actual plot/preview value
 * and explicitly choose a fallback when that evaluator returns { ok: false }.
 * Error messages are English diagnostics. The host should localize `code` and
 * structured span/zoom/value/limit details with its existing useT/i18n layer.
 */

/** Half-open offsets into the original input, in JavaScript UTF-16 code units. */
export interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

export type BinaryOperator = '+' | '-' | '*' | '/' | '^';
export type UnaryOperator = '+' | '-';
export type FunctionName = 'min' | 'max' | 'clamp' | 'pow' | 'abs' | 'sqrt'
  | 'log' | 'exp' | 'ceil' | 'floor' | 'pw';

export type ExpressionNode =
  | { readonly type: 'number'; readonly value: number; readonly span: SourceSpan }
  | { readonly type: 'var'; readonly name: 'z'; readonly span: SourceSpan }
  | { readonly type: 'unary'; readonly op: UnaryOperator; readonly arg: ExpressionNode; readonly span: SourceSpan }
  | { readonly type: 'binary'; readonly op: BinaryOperator; readonly left: ExpressionNode; readonly right: ExpressionNode; readonly span: SourceSpan }
  | { readonly type: 'call'; readonly name: FunctionName; readonly args: readonly ExpressionNode[]; readonly span: SourceSpan };

export type FunctionExpressionErrorCode =
  | 'empty-expression' | 'invalid-character' | 'unknown-identifier'
  | 'syntax' | 'arity' | 'piecewise-coordinate' | 'piecewise-order'
  | 'resource-limit' | 'invalid-options' | 'non-finite-input'
  | 'domain-error' | 'non-finite-output' | 'output-below-minimum' | 'output-above-maximum';

export interface FunctionExpressionErrorDetails {
  readonly span?: SourceSpan;
  readonly zoom?: number;
  readonly value?: number;
  readonly limit?: number;
}

export class FunctionExpressionError extends Error {
  readonly code: FunctionExpressionErrorCode;
  readonly span: SourceSpan | undefined;
  /** Convenience alias for selecting the offending input character. */
  readonly position: number | undefined;
  readonly zoom: number | undefined;
  readonly value: number | undefined;
  readonly limit: number | undefined;

  constructor(code: FunctionExpressionErrorCode, message: string, details: FunctionExpressionErrorDetails = {}) {
    super(message);
    this.name = 'FunctionExpressionError';
    this.code = code;
    this.span = details.span;
    this.position = details.span?.start;
    this.zoom = details.zoom;
    this.value = details.value;
    this.limit = details.limit;
  }
}

export interface ParserLimits {
  readonly maxLength: number;
  readonly maxTokens: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly maxPiecewisePoints: number;
}

/** Fixed resource ceilings: callers cannot silently disable these safeguards. */
export const FUNCTION_EXPRESSION_LIMITS: ParserLimits = Object.freeze({
  maxLength: 4096,
  maxTokens: 1024,
  maxNodes: 512,
  maxDepth: 48,
  maxPiecewisePoints: 128,
});

export interface CompiledExpression {
  readonly source: string;
  readonly normalized: string;
  readonly ast: ExpressionNode;
  /**
   * Unchecked mathematical evaluation for analysis only. Can throw a domain
   * error or return a non-finite/out-of-bounds result. Do not bind to rendering.
   */
  readonly evaluate: (zoom: number) => number;
}

export interface FunctionOutputBounds {
  readonly minOutput?: number;
  readonly maxOutput?: number;
}

export type EvaluationResult =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly error: FunctionExpressionError };

export type GuardedEvaluator = (zoom: number) => EvaluationResult;

export interface FunctionValidationOptions extends FunctionOutputBounds {
  readonly minZoom?: number;
  readonly maxZoom?: number;
  /** Uniform samples; integer between 393 and 4097, inclusive. Default: 393. */
  readonly sampleCount?: number;
  /**
   * Actual plot or preview coordinates, expressed as ratios (100% = 1).
   * Every supplied point is checked, in addition to the uniform samples.
   * At most 2048 points, all finite and within [minZoom, maxZoom].
   */
  readonly sampleZooms?: readonly number[];
}

export interface FunctionSample {
  readonly zoom: number;
  readonly value: number;
}

export interface FunctionValidationResult {
  readonly valid: true;
  readonly kind: 'sampled';
  readonly sampleCount: number;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly minOutput: number;
  readonly maxOutput: number;
  readonly minValue: number;
  readonly maxValue: number;
  readonly minimum: FunctionSample;
  readonly maximum: FunctionSample;
  readonly knots: readonly number[];
  readonly samples: readonly FunctionSample[];
}

export interface PiecewisePoint {
  /** Zoom ratio: 100% = 1. */
  readonly x: number;
  readonly y: number;
}

type TokenKind = 'number' | 'name' | 'end' | BinaryOperator | '(' | ')' | ',';
interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly span: SourceSpan;
  readonly number?: number;
}

const ARITIES: Readonly<Record<FunctionName, readonly [number, number]>> = Object.freeze({
  min: [1, 32], max: [1, 32], clamp: [3, 3], pow: [2, 2],
  abs: [1, 1], sqrt: [1, 1], log: [1, 1], exp: [1, 1],
  ceil: [1, 1], floor: [1, 1], pw: [5, 1 + FUNCTION_EXPRESSION_LIMITS.maxPiecewisePoints * 2],
});

function isFunctionName(name: string): name is FunctionName {
  return Object.prototype.hasOwnProperty.call(ARITIES, name);
}

function sourceError(code: FunctionExpressionErrorCode, message: string, span: SourceSpan): never {
  throw new FunctionExpressionError(code, `${message} (character ${span.start + 1})`, { span });
}

function spanFrom(left: SourceSpan, right: SourceSpan): SourceSpan {
  return { start: left.start, end: right.end };
}

function tokenize(source: string): Token[] {
  const limit = FUNCTION_EXPRESSION_LIMITS;
  if (source.length > limit.maxLength) {
    sourceError('resource-limit', `The expression must not exceed ${limit.maxLength} characters.`, { start: limit.maxLength, end: source.length });
  }
  // One UTF-16 code unit replaces one code unit, so source positions stay exact.
  const input = source.replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  const prefix = /^\s*(?:s|f)\s*\(\s*z\s*\)\s*=\s*/i.exec(input);
  let index = prefix?.[0].length ?? 0;
  const tokens: Token[] = [];
  while (index < input.length) {
    const char = String.fromCodePoint(input.codePointAt(index)!);
    if (/\s/.test(char)) { index++; continue; }
    const start = index;
    const rest = input.slice(index);
    const numeric = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (numeric) {
      index += numeric[0].length;
      const value = Number(numeric[0]);
      if (!Number.isFinite(value)) sourceError('non-finite-input', 'The numeric literal is not finite.', { start, end: index });
      tokens.push({ kind: 'number', text: numeric[0], number: value, span: { start, end: index } });
    } else {
      const identifier = /^[A-Za-z_][A-Za-z_0-9]*/.exec(rest);
      if (identifier) {
        index += identifier[0].length;
        tokens.push({ kind: 'name', text: identifier[0].toLowerCase(), span: { start, end: index } });
      } else if ('+-*/^(),'.includes(char)) {
        index++;
        tokens.push({ kind: char as TokenKind, text: char, span: { start, end: index } });
      } else {
        sourceError('invalid-character', `Unsupported character "${char}". Use arithmetic operators, z, or an allowed function.`, { start, end: start + char.length });
      }
    }
    if (tokens.length > limit.maxTokens) sourceError('resource-limit', 'The expression is too complex. Reduce operators or control points.', { start, end: index });
  }
  if (tokens.length === 0) sourceError('empty-expression', 'Enter an expression, for example 2.5 * max(z, 0.32).', { start: source.length, end: source.length });
  tokens.push({ kind: 'end', text: '', span: { start: source.length, end: source.length } });
  return tokens;
}

function signedLiteral(node: ExpressionNode): number | null {
  if (node.type === 'number') return node.value;
  if (node.type === 'unary' && node.arg.type === 'number') return node.op === '-' ? -node.arg.value : node.arg.value;
  return null;
}

function parse(tokens: readonly Token[]): ExpressionNode {
  let index = 0;
  let parseDepth = 0;
  let nodeCount = 0;
  const limit = FUNCTION_EXPRESSION_LIMITS;
  const peek = (): Token => tokens[index]!; // The end token is never consumed.
  const take = (kind: TokenKind): Token | undefined => peek().kind === kind ? tokens[index++] : undefined;
  function expect(kind: TokenKind, message: string): Token {
    const token = take(kind);
    if (!token) sourceError('syntax', message, peek().span);
    return token;
  }
  function node(value: ExpressionNode): ExpressionNode {
    if (++nodeCount > limit.maxNodes) sourceError('resource-limit', 'The expression is too complex. Reduce operators or control points.', value.span);
    return value;
  }
  function add(): ExpressionNode {
    let left = multiply();
    while (peek().kind === '+' || peek().kind === '-') {
      const operator = tokens[index++]!;
      const right = multiply();
      left = node({ type: 'binary', op: operator.kind as BinaryOperator, left, right, span: spanFrom(left.span, right.span) });
    }
    return left;
  }
  function multiply(): ExpressionNode {
    let left = unary();
    while (peek().kind === '*' || peek().kind === '/') {
      const operator = tokens[index++]!;
      const right = unary();
      left = node({ type: 'binary', op: operator.kind as BinaryOperator, left, right, span: spanFrom(left.span, right.span) });
    }
    return left;
  }
  // Exponentiation is right associative and binds tighter than unary signs:
  // -2^2 = -(2^2), while 2^-2 is valid and equals 0.25.
  function unary(): ExpressionNode {
    if (++parseDepth > limit.maxDepth) sourceError('resource-limit', 'Parentheses or exponentiation exceed the nesting limit.', peek().span);
    try {
      if (peek().kind === '+' || peek().kind === '-') {
        const operator = tokens[index++]!;
        const arg = unary();
        return node({ type: 'unary', op: operator.kind as UnaryOperator, arg, span: spanFrom(operator.span, arg.span) });
      }
      const left = primary();
      if (!take('^')) return left;
      const right = unary();
      return node({ type: 'binary', op: '^', left, right, span: spanFrom(left.span, right.span) });
    } finally { parseDepth--; }
  }
  function primary(): ExpressionNode {
    const token = peek();
    if (take('number')) return node({ type: 'number', value: token.number!, span: token.span });
    if (take('(')) {
      const value = add();
      expect(')', 'Expected a closing parenthesis ).');
      return value;
    }
    if (take('name')) {
      if (token.text === 'z') {
        if (peek().kind === '(') sourceError('syntax', 'z is the zoom variable and cannot be called as a function.', token.span);
        return node({ type: 'var', name: 'z', span: token.span });
      }
      if (!isFunctionName(token.text)) sourceError('unknown-identifier', `Unknown identifier "${token.text}". The only variable is z.`, token.span);
      const name = token.text;
      expect('(', `Expected an opening parenthesis ( after ${name}.`);
      const args: ExpressionNode[] = [];
      if (peek().kind !== ')') do { args.push(add()); } while (take(','));
      const end = expect(')', 'Expected a closing parenthesis ) or a comma between arguments.');
      const [low, high] = ARITIES[name];
      if (args.length < low || args.length > high) sourceError('arity', `${name} requires ${low === high ? low : `${low}–${high}`} arguments.`, spanFrom(token.span, end.span));
      if (name === 'pw') {
        const first = args[0]!;
        if (first.type !== 'var' || first.name !== 'z') sourceError('piecewise-coordinate', 'The first argument of pw must be z.', first.span);
        if (args.length % 2 !== 1) sourceError('arity', 'pw coordinates must be paired: x1, y1, x2, y2.', spanFrom(token.span, end.span));
        for (let i = 1; i < args.length; i++) {
          const arg = args[i]!;
          const value = signedLiteral(arg);
          if (value === null) sourceError('piecewise-coordinate', 'Each pw coordinate must be a numeric literal.', arg.span);
          args[i] = { type: 'number', value, span: arg.span };
        }
        for (let i = 3; i < args.length; i += 2) {
          const previous = args[i - 2]!, current = args[i]!;
          if (!(signedLiteral(current)! > signedLiteral(previous)!)) sourceError('piecewise-order', 'pw x coordinates must be strictly increasing.', current.span);
        }
      }
      return node({ type: 'call', name, args, span: spanFrom(token.span, end.span) });
    }
    sourceError('syntax', 'Expected a number, z, a function call, or an opening parenthesis.', token.span);
  }
  const root = add();
  if (peek().kind !== 'end') sourceError('syntax', 'Unexpected content or a missing operator between values.', peek().span);
  // The parser uses loops for left-associative expressions. Limit their final
  // tree depth too, before recursive formatting/compilation can run.
  const pending: Array<readonly [ExpressionNode, number]> = [[root, 1]];
  while (pending.length > 0) {
    const [item, level] = pending.pop()!;
    if (level > limit.maxDepth) sourceError('resource-limit', 'The expression tree exceeds the depth limit.', item.span);
    for (const child of childrenOf(item)) pending.push([child, level + 1]);
  }
  return root;
}

function childrenOf(node: ExpressionNode): readonly ExpressionNode[] {
  if (node.type === 'binary') return [node.left, node.right];
  if (node.type === 'unary') return [node.arg];
  return node.type === 'call' ? node.args : [];
}

function precedence(node: ExpressionNode): number {
  if (node.type === 'unary' || node.type === 'number' && node.value < 0) return 3;
  if (node.type !== 'binary') return 5;
  return node.op === '^' ? 4 : node.op === '*' || node.op === '/' ? 2 : 1;
}

function formatNumber(value: number): string {
  return Object.is(value, -0) ? '0' : String(value);
}

function formatExpression(node: ExpressionNode): string {
  if (node.type === 'number') return formatNumber(node.value);
  if (node.type === 'var') return 'z';
  if (node.type === 'call') return `${node.name}(${node.args.map(formatExpression).join(', ')})`;
  if (node.type === 'unary') {
    const inside = formatExpression(node.arg);
    return node.op + (precedence(node.arg) < 3 || node.arg.type === 'unary' ? `(${inside})` : inside);
  }
  const own = precedence(node), lp = precedence(node.left), rp = precedence(node.right);
  let left = formatExpression(node.left), right = formatExpression(node.right);
  if (lp < own || node.op === '^' && lp === own) left = `(${left})`;
  if (rp < own || node.op !== '^' && rp === own && node.right.type === 'binary') right = `(${right})`;
  return `${left} ${node.op} ${right}`;
}

function freezeTree(node: ExpressionNode): void {
  for (const child of childrenOf(node)) freezeTree(child);
  if (node.type === 'call') Object.freeze(node.args);
  Object.freeze(node.span);
  Object.freeze(node);
}

function domainError(message: string, node: ExpressionNode): never {
  throw new FunctionExpressionError('domain-error', message, { span: node.span });
}

function compileNode(node: ExpressionNode): (zoom: number) => number {
  if (node.type === 'number') { const value = node.value; return () => value; }
  if (node.type === 'var') return zoom => zoom;
  if (node.type === 'unary') { const arg = compileNode(node.arg); return node.op === '-' ? zoom => -arg(zoom) : zoom => +arg(zoom); }
  if (node.type === 'binary') {
    const left = compileNode(node.left), right = compileNode(node.right);
    if (node.op === '+') return zoom => left(zoom) + right(zoom);
    if (node.op === '-') return zoom => left(zoom) - right(zoom);
    if (node.op === '*') return zoom => left(zoom) * right(zoom);
    if (node.op === '/') return zoom => {
      const divisor = right(zoom);
      if (divisor === 0) domainError('The divisor must not be zero.', node.right);
      return left(zoom) / divisor;
    };
    return zoom => {
      const result = Math.pow(left(zoom), right(zoom));
      if (Number.isNaN(result)) domainError('Exponentiation has no real result at this zoom.', node);
      return result;
    };
  }
  if (node.name === 'pw') {
    const points = extractPiecewisePoints(node)!;
    const first = points[0]!, last = points[points.length - 1]!;
    return zoom => {
      if (zoom <= first.x) return first.y;
      if (zoom >= last.x) return last.y;
      let low = 0, high = points.length - 1;
      while (high - low > 1) {
        const mid = (low + high) >>> 1;
        if (points[mid]!.x <= zoom) low = mid; else high = mid;
      }
      const a = points[low]!, b = points[high]!;
      const span = b.x - a.x;
      const ratio = Number.isFinite(span) ? (zoom - a.x) / span : (zoom / 2 - a.x / 2) / (b.x / 2 - a.x / 2);
      // This weighted form avoids overflow in (b.y - a.y) for large opposite
      // finite values. The runtime guard still checks every resulting value.
      return a.y * (1 - ratio) + b.y * ratio;
    };
  }
  const args = node.args.map(compileNode);
  if (node.name === 'min') return zoom => Math.min(...args.map(arg => arg(zoom)));
  if (node.name === 'max') return zoom => Math.max(...args.map(arg => arg(zoom)));
  if (node.name === 'clamp') return zoom => {
    const value = args[0]!(zoom), low = args[1]!(zoom), high = args[2]!(zoom);
    if (low > high) domainError('The lower clamp bound must not exceed the upper bound.', node);
    return Math.min(high, Math.max(low, value));
  };
  if (node.name === 'pow') return zoom => {
    const value = Math.pow(args[0]!(zoom), args[1]!(zoom));
    if (Number.isNaN(value)) domainError('pow has no real result at this zoom.', node);
    return value;
  };
  if (node.name === 'abs') return zoom => Math.abs(args[0]!(zoom));
  if (node.name === 'sqrt') return zoom => {
    const value = args[0]!(zoom);
    if (value < 0) domainError('The sqrt argument must not be negative.', node);
    return Math.sqrt(value);
  };
  if (node.name === 'log') return zoom => {
    const value = args[0]!(zoom);
    if (value <= 0) domainError('The log argument must be greater than zero.', node);
    return Math.log(value);
  };
  if (node.name === 'exp') return zoom => Math.exp(args[0]!(zoom));
  if (node.name === 'ceil') return zoom => Math.ceil(args[0]!(zoom));
  if (node.name === 'floor') return zoom => Math.floor(args[0]!(zoom));
  const unhandled: never = node.name;
  throw new FunctionExpressionError('unknown-identifier', `Unsupported function ${String(unhandled)}.`);
}

/** Compile a deliberately limited arithmetic language; never executes JS text. */
export function compileFunctionExpression(source: string): CompiledExpression {
  if (typeof source !== 'string') throw new FunctionExpressionError('empty-expression', 'Enter an expression.');
  const ast = parse(tokenize(source));
  const normalized = formatExpression(ast);
  const run = compileNode(ast);
  freezeTree(ast);
  return Object.freeze({
    source,
    normalized,
    ast,
    evaluate(zoom: number): number {
      if (!Number.isFinite(zoom)) throw new FunctionExpressionError('non-finite-input', 'Zoom must be a finite number.', { span: ast.span, zoom });
      return run(zoom);
    },
  });
}

interface ResolvedOutputBounds {
  readonly minOutput: number;
  readonly maxOutput: number;
}

function outputBounds(options: FunctionOutputBounds): ResolvedOutputBounds {
  const { minOutput = 0, maxOutput = 10000 } = options;
  if (!Number.isFinite(minOutput) || !Number.isFinite(maxOutput) || maxOutput < minOutput) {
    throw new FunctionExpressionError('invalid-options', 'The expression output bounds are invalid.');
  }
  return { minOutput, maxOutput };
}

function readableNumber(value: number): string {
  return Number.isFinite(value) ? Number(value.toPrecision(10)).toString() : String(value);
}

function atZoom(zoom: number): string {
  const percent = zoom * 100;
  return Number.isFinite(percent) ? `At ${readableNumber(percent)}% zoom` : `At zoom ratio ${readableNumber(zoom)}`;
}

function errorAtZoom(error: unknown, zoom: number, fallbackSpan: SourceSpan): FunctionExpressionError {
  const typed = error instanceof FunctionExpressionError ? error : undefined;
  const message = error instanceof Error ? error.message : 'The expression could not be evaluated.';
  return new FunctionExpressionError(typed?.code ?? 'domain-error', `${atZoom(zoom)}: ${message}`, {
    span: typed?.span ?? fallbackSpan,
    zoom,
  });
}

function guarded(compiled: CompiledExpression, bounds: ResolvedOutputBounds): GuardedEvaluator {
  return zoom => {
    if (!Number.isFinite(zoom)) return { ok: false, error: new FunctionExpressionError('non-finite-input', 'Zoom must be a finite number.', { span: compiled.ast.span, zoom }) };
    let value: number;
    try { value = compiled.evaluate(zoom); }
    catch (error: unknown) { return { ok: false, error: errorAtZoom(error, zoom, compiled.ast.span) }; }
    const details = { span: compiled.ast.span, zoom, value };
    if (!Number.isFinite(value)) return { ok: false, error: new FunctionExpressionError('non-finite-output', `${atZoom(zoom)}, the result is not finite.`, details) };
    if (value < bounds.minOutput) return { ok: false, error: new FunctionExpressionError('output-below-minimum', `${atZoom(zoom)}, ${readableNumber(value)} is below the allowed minimum ${readableNumber(bounds.minOutput)}.`, { ...details, limit: bounds.minOutput }) };
    if (value > bounds.maxOutput) return { ok: false, error: new FunctionExpressionError('output-above-maximum', `${atZoom(zoom)}, ${readableNumber(value)} exceeds the allowed maximum ${readableNumber(bounds.maxOutput)}.`, { ...details, limit: bounds.maxOutput }) };
    return { ok: true, value };
  };
}

/**
 * Create once per compiled expression/bounds and reuse on the render path.
 * Each invocation returns a Result and never reparses the expression.
 * Invalid configuration is also returned as a failure, rather than disabled.
 * This function does not cache; bounded ownership belongs to the controller.
 */
export function createGuardedEvaluator(compiled: CompiledExpression, options: FunctionOutputBounds = {}): GuardedEvaluator {
  try { return guarded(compiled, outputBounds(options)); }
  catch (error: unknown) {
    const typed = error instanceof FunctionExpressionError ? error : new FunctionExpressionError('invalid-options', 'The expression output bounds are invalid.');
    return () => ({ ok: false, error: typed });
  }
}

/** Convenience for occasional evaluation; reuse createGuardedEvaluator in loops. */
export function evaluateFunctionAt(compiled: CompiledExpression, zoom: number, options: FunctionOutputBounds = {}): EvaluationResult {
  return createGuardedEvaluator(compiled, options)(zoom);
}

/**
 * Sampled acceptance check, NOT continuous-domain validation. The caller should
 * pass every planned chart/preview coordinate in sampleZooms and still guard
 * subsequent evaluations, since an undefined interval can lie between samples.
 */
export function validateFunctionExpression(compiled: CompiledExpression, options: FunctionValidationOptions = {}): FunctionValidationResult {
  const { minZoom = .04, maxZoom = 2, sampleCount = 393, sampleZooms = [] } = options;
  const bounds = outputBounds(options), range = maxZoom - minZoom;
  if (!Number.isFinite(minZoom) || !Number.isFinite(maxZoom) || !Number.isFinite(range) || range <= 0) throw new FunctionExpressionError('invalid-options', 'The expression sampling interval is invalid.');
  if (!Number.isInteger(sampleCount) || sampleCount < 393 || sampleCount > 4097) throw new FunctionExpressionError('invalid-options', 'The uniform sample count must be an integer from 393 through 4097.');
  if (!Array.isArray(sampleZooms) || sampleZooms.length > 2048) throw new FunctionExpressionError('resource-limit', 'At most 2048 extra plot or preview sample points are allowed.');
  const points = new Set<number>(), knots = new Set<number>();
  for (let i = 0; i < sampleCount; i++) points.add(minZoom + range * i / (sampleCount - 1));
  // Extremely narrow intervals at a very large exponent may not have enough
  // representable doubles. Do not claim a sample count that was not achieved.
  if (points.size < sampleCount) throw new FunctionExpressionError('invalid-options', 'The sampling interval is too narrow at the current numeric precision.');
  for (const zoom of sampleZooms) {
    if (!Number.isFinite(zoom) || zoom < minZoom || zoom > maxZoom) throw new FunctionExpressionError('invalid-options', 'Extra sample zooms must be finite numbers within the interval.');
    points.add(zoom);
  }
  function include(value: number, knot: boolean): void {
    if (!Number.isFinite(value) || value < minZoom || value > maxZoom) return;
    points.add(value);
    if (knot) knots.add(value);
    const epsilon = Math.max(range * 1e-7, Math.abs(value) * 1e-12, 1e-9);
    points.add(Math.max(minZoom, value - epsilon));
    points.add(Math.min(maxZoom, value + epsilon));
  }
  function visit(node: ExpressionNode): void {
    if (node.type === 'number') include(node.value, false);
    if (node.type === 'unary' && node.op === '-' && node.arg.type === 'number') include(-node.arg.value, false);
    if (node.type === 'call' && node.name === 'pw') {
      for (let i = 1; i < node.args.length; i += 2) include(signedLiteral(node.args[i]!)!, true);
    }
    for (const child of childrenOf(node)) visit(child);
  }
  visit(compiled.ast);
  if (points.size > 8192) throw new FunctionExpressionError('resource-limit', 'The total sample count exceeds the resource limit.');
  const evaluate = guarded(compiled, bounds), samples: FunctionSample[] = [];
  let minimum: FunctionSample | undefined, maximum: FunctionSample | undefined;
  for (const zoom of [...points].sort((a, b) => a - b)) {
    const result = evaluate(zoom);
    if (!result.ok) throw result.error;
    const sample = Object.freeze({ zoom, value: result.value });
    samples.push(sample);
    if (!minimum || sample.value < minimum.value) minimum = sample;
    if (!maximum || sample.value > maximum.value) maximum = sample;
  }
  // At least 393 samples were inserted and evaluated before reaching here.
  return Object.freeze({
    valid: true,
    kind: 'sampled',
    sampleCount: samples.length,
    minZoom,
    maxZoom,
    ...bounds,
    minValue: minimum!.value,
    maxValue: maximum!.value,
    minimum: minimum!,
    maximum: maximum!,
    knots: Object.freeze([...knots].sort((a, b) => a - b)),
    samples: Object.freeze(samples),
  });
}

/** Returns points only for a top-level pw(...), without changing its function. */
export function extractPiecewisePoints(input: CompiledExpression | ExpressionNode): readonly PiecewisePoint[] | null {
  const ast = 'ast' in input ? input.ast : input;
  if (ast.type !== 'call' || ast.name !== 'pw') return null;
  if (ast.args.length < 5 || ast.args.length % 2 !== 1) return null;
  const first = ast.args[0];
  if (first?.type !== 'var' || first.name !== 'z') return null;
  const points: PiecewisePoint[] = [];
  for (let i = 1; i < ast.args.length; i += 2) {
    const x = signedLiteral(ast.args[i]!), y = signedLiteral(ast.args[i + 1]!);
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (points.length > 0 && x <= points[points.length - 1]!.x) return null;
    points.push(Object.freeze({ x, y }));
  }
  return Object.freeze(points);
}

/** Construct a numeric pw expression for point editing; never serializes code. */
export function piecewiseExpression(points: readonly PiecewisePoint[]): string {
  const maxPoints = FUNCTION_EXPRESSION_LIMITS.maxPiecewisePoints;
  if (!Array.isArray(points) || points.length < 2 || points.length > maxPoints) throw new FunctionExpressionError('arity', `A piecewise function requires 2–${maxPoints} control points.`);
  const coordinates: string[] = [];
  let previous = -Infinity;
  for (const point of points) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new FunctionExpressionError('piecewise-coordinate', 'Control point coordinates must be finite numbers.');
    if (point.x <= previous) throw new FunctionExpressionError('piecewise-order', 'Control point x coordinates must be strictly increasing.');
    previous = point.x;
    coordinates.push(formatNumber(point.x), formatNumber(point.y));
  }
  const source = `pw(z, ${coordinates.join(', ')})`;
  if (source.length > FUNCTION_EXPRESSION_LIMITS.maxLength) throw new FunctionExpressionError('resource-limit', 'The point coordinates produce an expression that exceeds the length limit.');
  return source;
}
