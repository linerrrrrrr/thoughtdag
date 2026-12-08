import {
  OMML_NS, ommlFields, parseOmml, replaceOmmlFieldRange, setOmmlField,
  type OmmlDraft,
} from './docx-omml';

export type OmmlShortcutResult = {
  draft: OmmlDraft;
  fieldId: string;
  selectionStart: number;
  selectionEnd: number;
};

// This is a deliberately bounded input language, not a converter for imported
// equations. Only the text just typed into one run is parsed on an explicit
// Space key; the imported OMML tree remains the document's source of truth.
const MAX_SHORTCUT_LENGTH = 2048;
const MAX_SHORTCUT_DEPTH = 24;
const symbols: Readonly<Record<string, string>> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ',
  mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ',
  sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  infty: '∞', infinity: '∞', pm: '±', mp: '∓', times: '×', div: '÷', cdot: '⋅', bullet: '•',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃',
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cup: '∪', cap: '∩', emptyset: '∅', forall: '∀', exists: '∃', nexists: '∄', neg: '¬',
  land: '∧', lor: '∨', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔',
  uparrow: '↑', downarrow: '↓', mapsto: '↦', propto: '∝', perp: '⊥', parallel: '∥', angle: '∠', degree: '°',
  ldots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', prime: '′', doubleprime: '″',
};
const functions = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'sinh', 'cosh', 'tanh', 'log', 'ln', 'exp']);
type LinearNode = { kind: 'text'; value: string }
  | { kind: 'group'; opening: string; closing: string; body: LinearNode[] }
  | { kind: 'fraction'; numerator: LinearNode[]; denominator: LinearNode[] }
  | { kind: 'script'; base: LinearNode[]; lower?: LinearNode[]; upper?: LinearNode[] }
  | { kind: 'root'; body: LinearNode[]; degree?: LinearNode[] }
  | { kind: 'nary'; operator: string; lower: LinearNode[]; upper: LinearNode[]; body: LinearNode[] }
  | { kind: 'function'; name: string; body: LinearNode[] }
  | { kind: 'accent'; mark: string; body: LinearNode[] }
  | { kind: 'bar'; body: LinearNode[] }
  | { kind: 'matrix' };
const text = (value: string): LinearNode => ({ kind: 'text', value });
const argument = (node: LinearNode): LinearNode[] => node.kind === 'group' ? node.body : [node];
const escapeXml = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!);
const element = (name: string, contents: string) => `<m:${name}>${contents}</m:${name}>`;
const property = (name: string, value: string) => `<m:${name} m:val="${escapeXml(value)}"/>`;
const run = (value: string, normal = false) => element('r', (normal ? element('rPr', property('sty', 'p')) : '')
  + `<m:t${/^\s|\s$/.test(value) ? ' xml:space="preserve"' : ''}>${escapeXml(value)}</m:t>`);
const render = (nodes: LinearNode[]): string => nodes.length ? nodes.map(renderNode).join('') : run('');
function renderNode(node: LinearNode): string {
  switch (node.kind) {
    case 'text': return run(node.value);
    case 'group': return node.opening === '{' ? render(node.body) : element('d',
      element('dPr', property('begChr', node.opening) + property('endChr', node.closing)) + element('e', render(node.body)));
    case 'fraction': return element('f', element('num', render(node.numerator)) + element('den', render(node.denominator)));
    case 'script': return element(node.lower && node.upper ? 'sSubSup' : node.lower ? 'sSub' : 'sSup', element('e', render(node.base))
      + (node.lower ? element('sub', render(node.lower)) : '') + (node.upper ? element('sup', render(node.upper)) : ''));
    case 'root': return element('rad', element('radPr', property('degHide', node.degree ? '0' : '1'))
      + element('deg', render(node.degree ?? [])) + element('e', render(node.body)));
    case 'nary': return element('nary', element('naryPr', property('chr', node.operator)
      + property('limLoc', node.operator === '∫' ? 'subSup' : 'undOvr'))
      + element('sub', render(node.lower)) + element('sup', render(node.upper)) + element('e', render(node.body)));
    case 'function': return element('func', element('fName', run(node.name, true)) + element('e', render(node.body)));
    case 'accent': return element('acc', element('accPr', property('chr', node.mark)) + element('e', render(node.body)));
    case 'bar': return element('bar', element('barPr', property('pos', 'top')) + element('e', render(node.body)));
    case 'matrix': return element('m', [0, 1].map(() => element('mr', element('e', run('')) + element('e', run('')))).join(''));
  }
}

class LinearParser {
  private position = 0;
  private depth = 0;
  private readonly source: string;
  changed = false;
  incomplete = false;
  constructor(source: string) { this.source = source; }
  private get next() { return this.source[this.position]; }
  parse(): LinearNode[] {
    const result = this.sequence();
    if (this.position !== this.source.length) throw new Error('Unmatched equation delimiter');
    return result;
  }
  private sequence(until?: string): LinearNode[] {
    if (++this.depth > MAX_SHORTCUT_DEPTH) throw new Error('The linear fragment is too deep');
    const result: LinearNode[] = [];
    while (this.position < this.source.length && this.next !== until) {
      if (/[+−\-=<>≤≥≠,:;\s]/u.test(this.next)) {
        result.push(text(this.next)); this.position++; continue;
      }
      let node = this.scripted();
      while (this.next === '/') {
        this.position++;
        const missing = this.position === this.source.length || this.next === until;
        const denominator = missing ? [] : argument(this.scripted());
        this.incomplete ||= missing;
        node = { kind: 'fraction', numerator: argument(node), denominator };
        this.changed = true;
      }
      result.push(node);
    }
    this.depth--;
    return result;
  }
  private group(): LinearNode & { kind: 'group' } {
    const opening = this.next, closing = ({ '(': ')', '[': ']', '{': '}' } as Record<string, string>)[opening];
    if (!closing) throw new Error('Expected an equation group');
    this.position++;
    const body = this.sequence(closing);
    if (this.next !== closing) throw new Error('Incomplete equation group');
    this.position++;
    return { kind: 'group', opening, closing, body };
  }
  private optionalArgument(): LinearNode[] {
    if (this.position === this.source.length) { this.incomplete = true; return []; }
    if (!['{', '('].includes(this.next)) throw new Error('A command argument needs grouping');
    const body = this.group().body;
    if (!body.length) this.incomplete = true;
    return body;
  }
  private primary(): LinearNode {
    const current = this.next;
    if (current === undefined || /[\])}/^_]/.test(current)) throw new Error('Missing equation operand');
    if (['(', '[', '{'].includes(current)) return this.group();
    if (current === '\\') {
      this.position++;
      const command = this.source.slice(this.position).match(/^[A-Za-z]+/)?.[0];
      if (!command) throw new Error('Unknown equation command');
      this.position += command.length;
      if (symbols[command]) { this.changed = true; return text(symbols[command]); }
      this.changed = true;
      if (command === 'frac') return { kind: 'fraction', numerator: this.optionalArgument(), denominator: this.optionalArgument() };
      if (command === 'sqrt') {
        const degree = this.next === '[' ? this.group().body : undefined;
        return { kind: 'root', degree, body: this.optionalArgument() };
      }
      if (command === 'root') return { kind: 'root', degree: this.optionalArgument(), body: this.optionalArgument() };
      if (command === 'matrix') { this.incomplete = true; return { kind: 'matrix' }; }
      if (command === 'sum' || command === 'int' || command === 'prod') {
        this.incomplete = true;
        return { kind: 'nary', operator: { sum: '∑', int: '∫', prod: '∏' }[command], lower: [], upper: [], body: [] };
      }
      if (functions.has(command)) return { kind: 'function', name: command, body: this.optionalArgument() };
      if (command === 'hat' || command === 'vec' || command === 'dot' || command === 'ddot') {
        return { kind: 'accent', mark: { hat: '̂', vec: '⃗', dot: '̇', ddot: '̈' }[command], body: this.optionalArgument() };
      }
      if (command === 'bar') return { kind: 'bar', body: this.optionalArgument() };
      throw new Error('Unknown equation command');
    }
    const value = this.source.slice(this.position).match(/^[^\\()[\]{}^_/+−\-=<>≤≥≠,:;\s]+/u)?.[0];
    if (!value) throw new Error('Missing equation operand');
    this.position += value.length;
    return text(value);
  }
  private scripted(): LinearNode {
    const base = this.primary();
    let lower: LinearNode[] | undefined, upper: LinearNode[] | undefined;
    while (this.next === '_' || this.next === '^') {
      const kind = this.next;
      this.position++;
      if (kind === '_' ? lower : upper) throw new Error('Repeated equation script');
      const missing = this.position === this.source.length || /[\])}]/.test(this.next);
      let sign = '';
      if (!missing && ['-', '−', '+'].includes(this.next)) { sign = this.next; this.position++; }
      const value = missing ? [] : [...(sign ? [text(sign)] : []), ...argument(this.primary())];
      if (missing || !value.length) this.incomplete = true;
      if (kind === '_') lower = value; else upper = value;
      this.changed = true;
    }
    if (!lower && !upper) return base;
    if (base.kind === 'nary') return { ...base, lower: lower ?? base.lower, upper: upper ?? base.upper };
    return { kind: 'script', base: base.kind === 'group' && base.opening === '{' ? base.body : [base], lower, upper };
  }
}

/** Return null when Space should remain an ordinary space. UI callers must
 * ignore composing input and modifier combinations before invoking this. */
export function expandOmmlShortcut(draft: OmmlDraft, fieldId: string, start: number, end = start): OmmlShortcutResult | null {
  const field = ommlFields(draft).find(item => item.id === fieldId);
  if (!field || field.kind !== 'text' || start !== end || !Number.isInteger(start) || start < 0 || start > field.value.length) return null;
  const prefix = field.value.slice(0, start);
  // Symbol correction leaves the run in place, including unusual run
  // properties that would make structural splitting unsafe.
  const command = prefix.match(/\\([A-Za-z]+)$/);
  if (command && symbols[command[1]]) {
    const at = start - command[0].length;
    let slashes = 1;
    for (let index = at - 1; index >= 0 && prefix[index] === '\\'; index--) slashes++;
    if (slashes % 2 === 0) return null;
    const replacement = symbols[command[1]], offset = at + replacement.length;
    return { draft: setOmmlField(draft, fieldId, prefix.slice(0, at) + replacement + field.value.slice(end)),
      fieldId, selectionStart: offset, selectionEnd: offset };
  }
  // Whitespace separates input fragments, except inside an explicit group.
  let from = 0, depth = 0;
  for (let index = 0; index < prefix.length; index++) {
    if ('([{'.includes(prefix[index])) depth++;
    else if (')]}'.includes(prefix[index])) depth--;
    else if (/\s/u.test(prefix[index]) && depth === 0) from = index + 1;
    if (depth < 0) return null;
  }
  const source = prefix.slice(from);
  if (!source || source.length > MAX_SHORTCUT_LENGTH || !/[\\^_/]/.test(source)) return null;
  let parser: LinearParser, nodes: LinearNode[];
  try {
    parser = new LinearParser(source);
    nodes = parser.parse();
  } catch { return null; }
  if (!parser.changed) return null;
  const fragment = parseOmml(`<m:oMath xmlns:m="${OMML_NS}">${render(nodes)}</m:oMath>`);
  return replaceOmmlFieldRange(draft, fieldId, from, end, fragment, parser.incomplete ? 'empty' : 'after');
}
