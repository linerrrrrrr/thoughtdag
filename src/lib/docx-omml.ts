/**
 * The equation draft is the imported Office Math tree, not a linear notation.
 * All mutations copy one equation and change an explicit leaf or structure.
 * Unknown XML, Word run properties and unedited arguments remain in that tree.
 * Nothing in this module reads, subscribes to, or serializes a DOCX document.
 */
export const OMML_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
export const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const MAX_XML_LENGTH = 1_048_576;
const MAX_NODES = 12_000;
const MAX_DEPTH = 96;
const MAX_TEXT_LENGTH = 32_768;
const MAX_PREVIEW_UNITS = 2_000;
const MAX_PREVIEW_TEXT_LENGTH = 512;

export type OmmlPlacement = 'inline' | 'display';
export type OmmlPath = readonly number[];
export type OmmlDraft = { readonly root: Element };
export type OmmlRole = 'expression' | 'numerator' | 'denominator' | 'base' | 'subscript' | 'superscript'
  | 'degree' | 'lowerLimit' | 'upperLimit' | 'operand' | 'functionName' | 'argument' | 'matrixCell' | 'equationLine';
export type OmmlField = {
  id: string;
  path: number[];
  role: OmmlRole;
  label: string;
  value: string;
  kind: 'text' | 'slot';
  structure?: { path: number[]; kind: string };
};
export const OMML_TEMPLATES = [
  'fraction', 'superscript', 'subscript', 'subsup', 'radical', 'root', 'sum', 'integral', 'product',
  'delimiter', 'matrix', 'function', 'accent', 'bar', 'limit', 'aligned',
] as const;
export type OmmlTemplate = typeof OMML_TEMPLATES[number];
export type OmmlStructure = {
  path: number[];
  kind: string;
  properties: Record<string, string>;
  rows?: number;
  columns?: number;
};

const ARGUMENTS = new Set(['oMath', 'num', 'den', 'e', 'sub', 'sup', 'deg', 'fName', 'lim']);
const STRUCTURES = new Set(['f', 'sSup', 'sSub', 'sSubSup', 'sPre', 'rad', 'nary', 'd', 'm', 'func', 'acc',
  'bar', 'limLow', 'limUpp', 'eqArr', 'groupChr', 'box', 'borderBox', 'phant']);
// Draft roots are immutable after construction. Weak caches share work among
// input, preview, history and draft retention without retaining closed editors.
const serializedDrafts = new WeakMap<Element, string>();
const draftFields = new WeakMap<Element, OmmlField[]>();
const draftInputFields = new WeakMap<Element, OmmlField[]>();
const draftPreviewBudgets = new WeakMap<Element, boolean>();
// Navigation-only insertion points never enter source XML as markers. Each
// immutable projection records only the empty runs that navigation created.
const navigationCarets = new WeakMap<Element, readonly OmmlPath[]>();
const children = (element: Element): Element[] => Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
const isMath = (node: Element, name?: string) => node.namespaceURI === OMML_NS && (!name || node.localName === name);
const child = (parent: Element, name: string) => children(parent).find(node => isMath(node, name));
const content = (parent: Element) => children(parent).filter(node => !isMath(node) || !node.localName.endsWith('Pr'));
const idFor = (path: OmmlPath) => path.length ? path.join('.') : 'root';
const pathFor = (id: string): number[] => {
  if (id === 'root') return [];
  if (!/^\d+(?:\.\d+)*$/.test(id)) throw new Error('Invalid equation field');
  return id.split('.').map(Number);
};
const at = (root: Element, path: OmmlPath): Element => {
  let node = root;
  for (const index of path) {
    const next = children(node)[index];
    if (!next) throw new Error('The equation field is no longer available');
    node = next;
  }
  return node;
};
const pathOf = (root: Element, target: Element): number[] => {
  const path: number[] = [];
  for (let node = target; node !== root;) {
    const parent = node.parentNode;
    if (!parent || parent.nodeType !== 1) throw new Error('The equation position is no longer available');
    const index = children(parent as Element).indexOf(node);
    if (index < 0) throw new Error('The equation position is no longer available');
    path.unshift(index);
    node = parent as Element;
  }
  return path;
};
const clone = (draft: OmmlDraft): OmmlDraft => ({ root: draft.root.cloneNode(true) as Element });
const attr = (node: Element | undefined, name = 'val') => node?.getAttributeNS(OMML_NS, name) ?? '';
const property = (node: Element, name: string) => attr(child(child(node, `${node.localName}Pr`) ?? node, name));
const enabled = (value: string, fallback = false) => value ? !['0', 'false', 'off'].includes(value) : fallback;
const booleanProperty = (node: Element, name: string, fallback = false) => {
  const props = child(node, `${node.localName}Pr`), item = props && child(props, name);
  return item ? enabled(attr(item), true) : fallback;
};

function mathPrefix(parent: Element): string {
  let prefix = parent.lookupPrefix(OMML_NS);
  if (!prefix) {
    prefix = 'm';
    for (let suffix = 1; parent.lookupNamespaceURI(prefix) && parent.lookupNamespaceURI(prefix) !== OMML_NS; suffix++) prefix = `math${suffix}`;
  }
  return prefix;
}
function make(parent: Element, name: string, ...elements: Element[]): Element {
  const node = parent.ownerDocument!.createElementNS(OMML_NS, `${mathPrefix(parent)}:${name}`);
  for (const element of elements) node.appendChild(element);
  return node;
}
const PROPERTY_ORDER: Record<string, readonly string[]> = {
  f: ['type', 'ctrlPr'], rad: ['degHide', 'ctrlPr'],
  nary: ['chr', 'limLoc', 'grow', 'subHide', 'supHide', 'ctrlPr'],
  d: ['begChr', 'sepChr', 'endChr', 'grow', 'shp', 'ctrlPr'],
  acc: ['chr', 'ctrlPr'], bar: ['pos', 'ctrlPr'],
  groupChr: ['chr', 'pos', 'vertJc', 'ctrlPr'], mc: ['count', 'mcJc'],
};
function setProperty(node: Element, name: string, value: string) {
  let props = child(node, `${node.localName}Pr`);
  if (!props) {
    props = make(node, `${node.localName}Pr`);
    node.insertBefore(props, node.firstChild);
  }
  let item = child(props, name);
  if (!item) {
    item = make(node, name);
    const order = PROPERTY_ORDER[node.localName] ?? [];
    const index = order.indexOf(name);
    const after = children(props).find(candidate => isMath(candidate)
      && (candidate.localName === 'ctrlPr' || (index >= 0 && order.indexOf(candidate.localName) > index)));
    props.insertBefore(item, after ?? null);
  }
  item.setAttributeNS(OMML_NS, `${mathPrefix(item)}:val`, value);
}
function validText(value: string) {
  if (value.length > MAX_TEXT_LENGTH) throw new Error('Invalid or excessively long equation text');
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
      || (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) {
      throw new Error('Invalid or excessively long equation text');
    }
  }
}
function setText(node: Element, value: string) {
  validText(value);
  node.textContent = value;
  if (/^\s|\s$/.test(value)) node.setAttributeNS(XML_NS, 'xml:space', 'preserve');
}
function run(parent: Element, text: string): Element {
  const leaf = make(parent, 't');
  setText(leaf, text);
  return make(parent, 'r', leaf);
}
function withNamespaces(root: Element) {
  // Never rebind an existing prefix: QName-valued extension attributes such
  // as mc:Ignorable depend on it. DOM serialization binds generated children.
  const declaration = root.prefix ? `xmlns:${root.prefix}` : 'xmlns';
  if (!root.hasAttribute(declaration)) root.setAttributeNS(XMLNS_NS, declaration, OMML_NS);
}

function validateStructure(root: Element) {
  let count = 0;
  const inspect = (node: Element, depth: number) => {
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('The equation exceeds the structural editing limit');
    for (const item of children(node)) inspect(item, depth + 1);
  };
  inspect(root, 0);
}

function validateDraft(draft: OmmlDraft): OmmlDraft {
  validateStructure(draft.root);
  // Reject before the new immutable root reaches history or retained drafts.
  // The cached serialization is also reused by input, preview and persistence.
  if (serializeOmml(draft).length > MAX_XML_LENGTH) throw new Error('Invalid or excessively large equation XML');
  return draft;
}

export function parseOmml(xml: string): OmmlDraft {
  if (!xml.trim() || xml.length > MAX_XML_LENGTH || /<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new Error('Invalid or excessively large equation XML');
  }
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  if (!root || document.getElementsByTagName('parsererror').length || !isMath(root)
    || !['oMath', 'oMathPara'].includes(root.localName)) throw new Error('Expected an Office Math equation');
  validateStructure(root);
  return { root };
}

export function serializeOmml(draft: OmmlDraft): string {
  let value = serializedDrafts.get(draft.root);
  if (value === undefined) {
    value = new XMLSerializer().serializeToString(draft.root);
    serializedDrafts.set(draft.root, value);
  }
  return value;
}
export function ommlPlacement(draft: OmmlDraft): OmmlPlacement {
  return isMath(draft.root, 'oMathPara') ? 'display' : 'inline';
}
export function createOmml(placement: OmmlPlacement = 'inline', text = ''): OmmlDraft {
  validText(text);
  const draft = parseOmml(`<m:oMath xmlns:m="${OMML_NS}" xmlns:w="${WORD_NS}"/>`);
  draft.root.appendChild(run(draft.root, text));
  return placement === 'display' ? setOmmlPlacement(draft, placement) : validateDraft(draft);
}

export function setOmmlPlacement(draft: OmmlDraft, placement: OmmlPlacement): OmmlDraft {
  if (ommlPlacement(draft) === placement) return draft;
  const copy = clone(draft);
  if (placement === 'display') {
    const root = make(copy.root, 'oMathPara');
    withNamespaces(root);
    root.appendChild(copy.root);
    return validateDraft({ root });
  }
  const equations = children(copy.root).filter(node => isMath(node, 'oMath'));
  if (equations.length !== 1 || children(copy.root).some(node => !isMath(node, 'oMath') && !isMath(node, 'oMathParaPr'))) {
    throw new Error('A group of display equations cannot be changed to one inline equation');
  }
  const paragraphProperties = child(copy.root, 'oMathParaPr');
  if (paragraphProperties && (Array.from(paragraphProperties.attributes).some(attribute => attribute.namespaceURI !== XMLNS_NS)
    || children(paragraphProperties).some(node => !isMath(node, 'jc') || children(node).length
      || Array.from(node.attributes).some(attribute => attribute.namespaceURI !== XMLNS_NS
        && !(attribute.namespaceURI === OMML_NS && attribute.localName === 'val'))))) {
    throw new Error('This display equation has paragraph properties that cannot be preserved inline');
  }
  const root = equations[0];
  // Preserve namespace bindings used by untouched extension attributes.
  for (const attribute of Array.from(copy.root.attributes)) {
    if (attribute.namespaceURI === XMLNS_NS && !root.hasAttribute(attribute.name)) root.setAttributeNS(XMLNS_NS, attribute.name, attribute.value);
    else if (attribute.namespaceURI !== XMLNS_NS) throw new Error('This display equation has properties that require its paragraph wrapper');
  }
  withNamespaces(root);
  root.parentNode?.removeChild(root);
  return validateDraft({ root });
}

function roleFor(node: Element, inherited: OmmlRole): OmmlRole {
  const parent = node.parentNode as Element | null;
  switch (node.localName) {
    case 'num': return 'numerator';
    case 'den': return 'denominator';
    case 'deg': return 'degree';
    case 'sub': return parent && isMath(parent, 'nary') ? 'lowerLimit' : 'subscript';
    case 'sup': return parent && isMath(parent, 'nary') ? 'upperLimit' : 'superscript';
    case 'fName': return 'functionName';
    case 'lim': return parent && isMath(parent, 'limUpp') ? 'upperLimit' : 'lowerLimit';
    case 'e':
      if (parent && isMath(parent, 'mr')) return 'matrixCell';
      if (parent && isMath(parent, 'eqArr')) return 'equationLine';
      if (parent && isMath(parent, 'func')) return 'argument';
      if (parent && isMath(parent, 'nary')) return 'operand';
      if (parent && ['sSub', 'sSup', 'sSubSup', 'sPre', 'rad', 'limLow', 'limUpp'].includes(parent.localName)) return 'base';
      return inherited;
    default: return inherited;
  }
}

export function ommlFields(draft: OmmlDraft): OmmlField[] {
  const cached = draftFields.get(draft.root);
  if (cached) return cached;
  const result: OmmlField[] = [];
  function visit(node: Element, path: number[], inherited: OmmlRole, structure?: OmmlField['structure']) {
    if (!isMath(node)) return; // Foreign trees are preserved, not reinterpreted as editable math.
    if (node.localName.endsWith('Pr')) return;
    const role = roleFor(node, inherited);
    if (STRUCTURES.has(node.localName)) structure = { path, kind: node.localName };
    const field = (kind: OmmlField['kind']) => result.push({
      id: idFor(path), path, role, label: role, value: kind === 'text' ? node.textContent ?? '' : '', kind, structure,
    });
    if (node.localName === 't') { field('text'); return; }
    if (ARGUMENTS.has(node.localName) && !content(node).length) { field('slot'); return; }
    children(node).forEach((item, index) => visit(item, [...path, index], role, structure));
  }
  visit(draft.root, [], 'expression');
  draftFields.set(draft.root, result);
  return result;
}

/** Keyboard navigation follows visible mathematical arguments, independently
 * of the preview's complexity budget. Hidden indices and phantom ink cannot
 * host a visible caret, but their original XML remains in ommlFields(). */
export function ommlInputFields(draft: OmmlDraft): OmmlField[] {
  const cached = draftInputFields.get(draft.root);
  if (cached) return cached;
  const fields = new Map(ommlFields(draft).map(field => [field.id, field])), result: OmmlField[] = [];
  // Traverse once. Looking up every field from the root would repeatedly
  // allocate all siblings and make wide equations quadratic to navigate.
  const visit = (parent: Element, path: number[]) => {
    if (!isMath(parent) || parent.localName.endsWith('Pr')
      || (isMath(parent, 'phant') && !booleanProperty(parent, 'show', true))) return;
    const field = fields.get(idFor(path));
    if (field) { result.push(field); return; }
    const hideDegree = isMath(parent, 'rad') && booleanProperty(parent, 'degHide');
    const hideSub = isMath(parent, 'nary') && booleanProperty(parent, 'subHide');
    const hideSup = isMath(parent, 'nary') && booleanProperty(parent, 'supHide');
    children(parent).forEach((node, index) => {
      if ((hideDegree && isMath(node, 'deg')) || (hideSub && isMath(node, 'sub')) || (hideSup && isMath(node, 'sup'))) return;
      visit(node, [...path, index]);
    });
  };
  visit(draft.root, []);
  draftInputFields.set(draft.root, result);
  return result;
}

export function setOmmlField(draft: OmmlDraft, id: string, value: string): OmmlDraft {
  validText(value);
  const field = ommlFields(draft).find(item => item.id === id);
  if (!field) throw new Error('The equation field is not editable');
  if (field.value === value && field.kind === 'text') return draft;
  const copy = clone(draft), node = at(copy.root, field.path);
  if (field.kind === 'text') setText(node, value);
  else node.appendChild(run(node, value));
  return validateDraft(copy);
}

function selectedStructure(draft: OmmlDraft, id: string) {
  const path = pathFor(id);
  for (let length = path.length; length >= 0; length--) {
    const current = path.slice(0, length), node = at(draft.root, current);
    if (isMath(node) && STRUCTURES.has(node.localName)) return { node, path: current };
  }
  return undefined;
}

function templateNode(root: Element, template: OmmlTemplate, base: Element[]): Element {
  const arg = (name: string, text = '') => make(root, name, run(root, text));
  const body = (name = 'e') => make(root, name, ...(base.length ? base : [run(root, '')]));
  let node: Element;
  switch (template) {
    case 'fraction': return make(root, 'f', body('num'), arg('den'));
    case 'superscript': return make(root, 'sSup', body(), arg('sup'));
    case 'subscript': return make(root, 'sSub', body(), arg('sub'));
    case 'subsup': return make(root, 'sSubSup', body(), arg('sub'), arg('sup'));
    case 'radical': case 'root':
      node = make(root, 'rad', arg('deg', template === 'root' ? '3' : ''), body());
      setProperty(node, 'degHide', template === 'radical' ? '1' : '0');
      return node;
    case 'sum': case 'integral': case 'product':
      node = make(root, 'nary', arg('sub', template === 'integral' ? '0' : 'i=1'), arg('sup', template === 'integral' ? '1' : 'n'), body());
      setProperty(node, 'chr', { sum: '∑', integral: '∫', product: '∏' }[template]);
      setProperty(node, 'limLoc', template === 'integral' ? 'subSup' : 'undOvr');
      return node;
    case 'delimiter':
      node = make(root, 'd', body()); setProperty(node, 'begChr', '('); setProperty(node, 'endChr', ')'); return node;
    case 'matrix': return make(root, 'm', make(root, 'mr', body(), arg('e')), make(root, 'mr', arg('e'), arg('e')));
    case 'function': {
      const name = arg('fName', 'sin'), nameRun = child(name, 'r')!;
      setProperty(nameRun, 'sty', 'p');
      return make(root, 'func', name, body());
    }
    case 'accent': node = make(root, 'acc', body()); setProperty(node, 'chr', '̂'); return node;
    case 'bar': node = make(root, 'bar', body()); setProperty(node, 'pos', 'top'); return node;
    case 'limit': return make(root, 'limLow', body(), arg('lim', 'x→0'));
    case 'aligned': return make(root, 'eqArr', body(), arg('e'));
  }
}

export function insertOmmlTemplate(draft: OmmlDraft, id: string, template: OmmlTemplate, start?: number, end?: number): { draft: OmmlDraft; fieldId: string } {
  if (!OMML_TEMPLATES.includes(template)) throw new Error('Unknown equation structure');
  const field = ommlFields(draft).find(item => item.id === id);
  if (!field) throw new Error('Select an editable equation field');
  const copy = clone(draft), node = at(copy.root, field.path);
  let parent: Element, target: Element | null = null;
  const before: Element[] = [], after: Element[] = [], base: Element[] = [];
  if (field.kind === 'text') {
    const parentRun = node.parentNode as Element;
    if (!isMath(parentRun, 'r') || children(parentRun).some(item => !isMath(item, 't')
      && !(item.localName === 'rPr' && [OMML_NS, WORD_NS].includes(item.namespaceURI ?? '')))
      || children(parentRun).filter(item => isMath(item, 't')).length !== 1) {
      throw new Error('This equation run can be edited as text but cannot be split safely');
    }
    const from = Math.max(0, Math.min(field.value.length, start ?? 0));
    const to = Math.max(from, Math.min(field.value.length, end ?? field.value.length));
    const fragments = Number(from > 0) + Number(to > from || !field.value.length) + Number(to < field.value.length);
    const properties = child(parentRun, 'rPr');
    if (fragments > 1 && properties && child(properties, 'brk')) {
      throw new Error('This equation run has a manual break and cannot be split safely');
    }
    const part = (value: string) => {
      const copyRun = parentRun.cloneNode(true) as Element;
      setText(child(copyRun, 't')!, value);
      return copyRun;
    };
    if (from) before.push(part(field.value.slice(0, from)));
    if (to > from || !field.value.length) base.push(part(field.value.slice(from, to)));
    if (to < field.value.length) after.push(part(field.value.slice(to)));
    parent = parentRun.parentNode as Element; target = parentRun;
  } else parent = node;
  const structure = templateNode(copy.root, template, base);
  withNamespaces(copy.root);
  for (const item of [...before, structure, ...after]) parent.insertBefore(item, target);
  if (target) parent.removeChild(target);
  validateDraft(copy);
  const fields = ommlFields(copy).filter(item => {
    let current: Node | null = at(copy.root, item.path);
    while (current) { if (current === structure) return true; current = current.parentNode; }
    return false;
  });
  const focus = fields.find(item => !item.value && !(item.role === 'degree' && template === 'radical')) ?? fields[0];
  return { draft: copy, fieldId: focus?.id ?? ommlFields(copy)[0]?.id ?? 'root' };
}

/** Replace only a typed linear fragment, never an imported equation. The
 * generated runs inherit the source run's formatting; every untouched sibling
 * and extension remains in the cloned OMML tree. */
export function replaceOmmlFieldRange(draft: OmmlDraft, id: string, start: number, end: number,
  fragment: OmmlDraft, focus: 'empty' | 'after' = 'after'): { draft: OmmlDraft; fieldId: string; selectionStart: number; selectionEnd: number } {
  const field = ommlFields(draft).find(item => item.id === id);
  if (!field || field.kind !== 'text' || !isMath(fragment.root, 'oMath')) throw new Error('Select an editable equation run');
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > field.value.length) throw new Error('Invalid equation range');
  const copy = clone(draft), leaf = at(copy.root, field.path), original = leaf.parentNode as Element;
  if (!isMath(original, 'r') || children(original).some(item => !isMath(item, 't')
    && !(item.localName === 'rPr' && [OMML_NS, WORD_NS].includes(item.namespaceURI ?? '')))
    || children(original).filter(item => isMath(item, 't')).length !== 1) {
    throw new Error('This equation run cannot be split safely');
  }
  // A break belongs to one run boundary. A shortcut can create many runs, so
  // refuse the conversion rather than replicate or relocate that boundary.
  const sourceMath = child(original, 'rPr');
  if (sourceMath && child(sourceMath, 'brk')) throw new Error('This equation run has a manual break and cannot be split safely');
  const parent = original.parentNode as Element;
  const part = (value: string) => {
    const result = original.cloneNode(true) as Element;
    setText(child(result, 't')!, value);
    return result;
  };
  // Generated snippets use their own prefix. Reuse a prefix from the source
  // run so it cannot shadow a retained QName-valued extension attribute.
  const prefix = mathPrefix(original);
  const importFragment = (node: Element): Element => {
    if (!isMath(node)) return copy.root.ownerDocument!.importNode(node, true) as Element;
    const imported = copy.root.ownerDocument!.createElementNS(OMML_NS, `${prefix}:${node.localName}`);
    for (const attribute of Array.from(node.attributes)) {
      imported.setAttributeNS(attribute.namespaceURI, attribute.namespaceURI === OMML_NS
        ? `${prefix}:${attribute.localName}` : attribute.name, attribute.value);
    }
    for (const item of Array.from(node.childNodes)) imported.appendChild(item.nodeType === 1
      ? importFragment(item as Element) : copy.root.ownerDocument!.importNode(item, true));
    return imported;
  };
  const inserted = content(fragment.root).map(importFragment);
  if (!inserted.length) throw new Error('The equation fragment is empty');
  const inherit = (node: Element) => {
    if (!isMath(node)) return;
    if (isMath(node, 'r')) {
      const generated = children(node).filter(item => item.localName === 'rPr');
      for (const attribute of Array.from(original.attributes)) {
        if (!node.hasAttributeNS(attribute.namespaceURI, attribute.localName)) node.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
      }
      for (const source of children(original).filter(item => item.localName === 'rPr')) {
        const own = generated.find(item => item.namespaceURI === source.namespaceURI);
        if (!own) node.insertBefore(source.cloneNode(true), node.firstChild);
        else {
          const merged = source.cloneNode(true) as Element;
          for (const attribute of Array.from(own.attributes)) merged.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
          for (const property of children(own)) {
            const previous = children(merged).find(item => item.namespaceURI === property.namespaceURI && item.localName === property.localName);
            if (previous) merged.replaceChild(property.cloneNode(true), previous);
            else merged.appendChild(property.cloneNode(true));
          }
          node.replaceChild(merged, own);
        }
      }
      const generatedText = child(node, 't');
      if (generatedText) for (const attribute of Array.from(leaf.attributes)) {
        if (!generatedText.hasAttributeNS(attribute.namespaceURI, attribute.localName)) generatedText.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
      }
    } else for (const item of children(node)) inherit(item);
  };
  inserted.forEach(inherit);
  if (start > 0) parent.insertBefore(part(field.value.slice(0, start)), original);
  for (const item of inserted) parent.insertBefore(item, original);
  // Keep an outer insertion point even when a completed structure ends the
  // equation. Following text belongs beside it, not to its last denominator.
  const after = part(field.value.slice(end));
  parent.insertBefore(after, original);
  parent.removeChild(original);
  withNamespaces(copy.root);
  validateDraft(copy);
  const fields = ommlFields(copy);
  const within = (field: OmmlField, roots: Element[]) => {
    for (let node: Node | null = at(copy.root, field.path); node; node = node.parentNode) if (roots.includes(node as Element)) return true;
    return false;
  };
  const empty = focus === 'empty' && fields.find(item => !item.value && within(item, inserted)
    && !(item.role === 'degree' && selectedStructure(copy, item.id)?.node.localName === 'rad'
      && booleanProperty(selectedStructure(copy, item.id)!.node, 'degHide')));
  const selected = empty || fields.find(item => within(item, [after]))!;
  return { draft: copy, fieldId: selected.id, selectionStart: 0, selectionEnd: 0 };
}

/** Provide a real insertion point beside the nearest structure. This is used
 * only for an explicit boundary navigation key, not during ordinary typing. */
export function leaveOmmlStructure(draft: OmmlDraft, id: string, direction: -1 | 1 = 1):
  { draft: OmmlDraft; fieldId: string; selectionStart: number; selectionEnd: number } | null {
  const selected = selectedStructure(draft, id);
  if (!selected) return null;
  const parentPath = selected.path.slice(0, -1), parent = at(draft.root, parentPath);
  const index = selected.path.at(-1)! + direction;
  const neighbour = children(parent)[index];
  // A neighbouring structure needs an insertion point between the two
  // objects. Jumping directly into its first argument would skip that point.
  const existing = neighbour && isMath(neighbour, 'r') ? ommlInputFields(draft).filter(field => parentPath.every((part, at) => field.path[at] === part)
    && field.path[parentPath.length] === index) : [];
  if (existing.length) {
    const field = direction > 0 ? existing[0] : existing.at(-1)!;
    const offset = direction > 0 ? 0 : field.value.length;
    return { draft, fieldId: field.id, selectionStart: offset, selectionEnd: offset };
  }
  const copy = clone(draft), target = at(copy.root, selected.path), container = target.parentNode as Element;
  const carets = (navigationCarets.get(draft.root) ?? []).map(path => at(copy.root, path));
  const point = run(container, '');
  container.insertBefore(point, direction > 0 ? target.nextSibling : target);
  validateDraft(copy);
  navigationCarets.set(copy.root, [...carets, point].map(node => pathOf(copy.root, node)));
  const field = ommlFields(copy).find(item => at(copy.root, item.path).parentNode === point)!;
  return { draft: copy, fieldId: field.id, selectionStart: 0, selectionEnd: 0 };
}

/** Prepare a real edit without persisting insertion points merely visited by
 * the caret. Only runs explicitly created by leaveOmmlStructure are removed;
 * imported empty runs and unknown metadata are never inferred or deleted.
 * Input/insert operations keep the active insertion point. Property operations
 * pass false and use structureId to retain the exact enclosing structure even
 * when removing its temporary last field exposes a nested neighbour. */
export function materializeOmmlNavigation(draft: OmmlDraft, fieldId: string, keepActiveCaret = true):
  { draft: OmmlDraft; fieldId: string; structureId?: string } {
  const paths = navigationCarets.get(draft.root), selected = selectedStructure(draft, fieldId);
  if (!paths?.length) return { draft, fieldId, ...(selected && { structureId: idFor(selected.path) }) };
  const field = ommlFields(draft).find(item => item.id === fieldId);
  if (!field) throw new Error('Select an editable equation field');
  const copy = clone(draft), target = at(copy.root, field.path);
  const structure = selected ? at(copy.root, selected.path) : null;
  const carets = paths.map(path => at(copy.root, path));
  let removedTarget = false;
  for (const point of carets) {
    const parts = children(point), leaf = parts[0];
    if (!isMath(point, 'r') || point.attributes.length || parts.length !== 1
      || !isMath(leaf, 't') || leaf.attributes.length || leaf.textContent) {
      throw new Error('The temporary equation insertion point was modified');
    }
    if (leaf === target && keepActiveCaret) continue;
    if (leaf === target) removedTarget = true;
    point.parentNode!.removeChild(point);
  }
  validateDraft(copy);
  const structurePath = structure ? pathOf(copy.root, structure) : undefined;
  const nextFields = ommlInputFields(copy);
  const nextId = !removedTarget ? idFor(pathOf(copy.root, target))
    : (structurePath && nextFields.find(item => structurePath.every((part, index) => item.path[index] === part)))?.id
      ?? nextFields[0]?.id ?? '';
  return { draft: copy, fieldId: nextId, ...(structurePath && { structureId: idFor(structurePath) }) };
}

export function removeOmmlStructure(draft: OmmlDraft, id: string): { draft: OmmlDraft; fieldId: string } {
  const selected = selectedStructure(draft, id);
  if (!selected) return { draft, fieldId: id };
  const copy = clone(draft), node = at(copy.root, selected.path), parent = node.parentNode as Element;
  const body = child(node, 'e') ?? child(node, 'num') ?? child(child(node, 'mr') ?? node, 'e');
  const retained = body ? content(body) : [];
  for (const item of retained.length ? retained : [run(node, '')]) parent.insertBefore(item, node);
  parent.removeChild(node);
  validateDraft(copy);
  const prefix = selected.path.slice(0, -1);
  const first = ommlFields(copy).find(item => prefix.every((part, index) => item.path[index] === part)
    && (item.path[prefix.length] ?? 0) >= selected.path.at(-1)!);
  return { draft: copy, fieldId: first?.id ?? ommlFields(copy)[0]?.id ?? 'root' };
}

export function ommlStructure(draft: OmmlDraft, id: string): OmmlStructure | undefined {
  const selected = selectedStructure(draft, id);
  if (!selected) return;
  const { node, path } = selected;
  const properties: Record<string, string> = {};
  const props = child(node, `${node.localName}Pr`);
  if (props) for (const item of children(props)) if (isMath(item) && item.hasAttributeNS(OMML_NS, 'val')) properties[item.localName] = attr(item);
  const rows = isMath(node, 'm') ? children(node).filter(item => isMath(item, 'mr')) : undefined;
  return { path, kind: node.localName, properties,
    ...(rows && { rows: rows.length, columns: Math.max(0, ...rows.map(row => children(row).filter(item => isMath(item, 'e')).length)) }) };
}

const EDITABLE_PROPERTIES: Record<string, Record<string, readonly string[] | 'character'>> = {
  f: { type: ['bar', 'noBar', 'skw', 'lin'] },
  rad: { degHide: ['0', '1'] },
  nary: { chr: 'character', limLoc: ['subSup', 'undOvr'], subHide: ['0', '1'], supHide: ['0', '1'] },
  d: { begChr: 'character', endChr: 'character', sepChr: 'character', grow: ['0', '1'] },
  acc: { chr: 'character' }, bar: { pos: ['top', 'bot'] },
  groupChr: { chr: 'character', pos: ['top', 'bot'], vertJc: ['top', 'bot'] },
};
export function setOmmlProperty(draft: OmmlDraft, id: string, name: string, value: string): OmmlDraft {
  const selected = selectedStructure(draft, id);
  if (!selected) throw new Error('Select an equation structure');
  if (name === 'scriptType') {
    if (!['sSup', 'sSub'].includes(selected.node.localName) || !['sSup', 'sSub'].includes(value)) {
      throw new Error('Only a single upper or lower script can change sides without losing an argument');
    }
    if (value === selected.node.localName) return draft;
    const copy = clone(draft), old = at(copy.root, selected.path), replacement = make(old, value);
    for (const attribute of Array.from(old.attributes)) replacement.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
    for (const item of Array.from(old.childNodes)) {
      if (item.nodeType !== 1) { replacement.appendChild(item); continue; }
      const element = item as Element;
      const nextName = isMath(element, `${old.localName}Pr`) ? `${value}Pr`
        : isMath(element, value === 'sSub' ? 'sup' : 'sub') ? (value === 'sSub' ? 'sub' : 'sup') : undefined;
      if (nextName) {
        const renamed = make(old, nextName);
        for (const attribute of Array.from(element.attributes)) renamed.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
        while (element.firstChild) renamed.appendChild(element.firstChild);
        replacement.appendChild(renamed);
      } else replacement.appendChild(element);
    }
    old.parentNode!.replaceChild(replacement, old);
    withNamespaces(copy.root);
    return validateDraft(copy);
  }
  const allowed = EDITABLE_PROPERTIES[selected.node.localName]?.[name];
  if (!allowed || (allowed === 'character' ? [...value].length > 1 : !allowed.includes(value))) throw new Error('Invalid equation property');
  validText(value);
  const copy = clone(draft);
  setProperty(at(copy.root, selected.path), name, value);
  withNamespaces(copy.root);
  return validateDraft(copy);
}

export function resizeOmmlMatrix(draft: OmmlDraft, id: string, rowCount: number, columnCount: number): OmmlDraft {
  const selected = selectedStructure(draft, id);
  if (!selected || !isMath(selected.node, 'm') || !Number.isInteger(rowCount) || !Number.isInteger(columnCount)
    || rowCount < 1 || columnCount < 1 || rowCount > 12 || columnCount > 12) throw new Error('A matrix must have 1–12 rows and columns');
  const copy = clone(draft), matrix = at(copy.root, selected.path);
  const rows = children(matrix).filter(item => isMath(item, 'mr'));
  // Resizing is an explicit destructive structure edit. Existing surviving
  // cells and column specifications retain their XML; only new cells are new.
  while (rows.length > rowCount) matrix.removeChild(rows.pop()!);
  while (rows.length < rowCount) { const row = make(matrix, 'mr'); matrix.appendChild(row); rows.push(row); }
  for (const row of rows) {
    const cells = children(row).filter(item => isMath(item, 'e'));
    while (cells.length > columnCount) row.removeChild(cells.pop()!);
    while (cells.length < columnCount) { const cell = make(matrix, 'e', run(matrix, '')); row.appendChild(cell); cells.push(cell); }
  }
  const matrixProps = child(matrix, 'mPr'), specs = matrixProps && child(matrixProps, 'mcs');
  if (specs) {
    let remaining = columnCount;
    for (const spec of children(specs).filter(item => isMath(item, 'mc'))) {
      const count = Math.max(1, Number(property(spec, 'count')) || 1);
      if (!remaining) specs.removeChild(spec);
      else { if (count > remaining) setProperty(spec, 'count', String(remaining)); remaining -= Math.min(count, remaining); }
    }
    if (remaining) { const spec = make(specs, 'mc'); setProperty(spec, 'count', String(remaining)); specs.appendChild(spec); }
  }
  withNamespaces(copy.root);
  return validateDraft(copy);
}

const escape = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
const tag = (name: string, body: string, attributes = '') => `<${name}${attributes}>${body}</${name}>`;
const op = (text: string, attributes = '') => tag('mo', escape(text), attributes);

/** A safe, local projection. It never becomes the persisted equation model. */
export function ommlMathML(draft: OmmlDraft, activeId?: string): string {
  const fields = new Map(ommlFields(draft).map(field => [field.id, field]));
  function render(node: Element, path: number[]): string {
    if (!isMath(node)) return ''; // Unsupported XML remains in the source tree.
    const name = node.localName, id = idFor(path), field = fields.get(id);
    if (name.endsWith('Pr')) return '';
    const list = children(node);
    const inner = () => list.map((item, index) => render(item, [...path, index])).join('');
    const argument = (name: string) => {
      const index = list.findIndex(item => isMath(item, name));
      return index < 0 ? '<mrow></mrow>' : render(list[index], [...path, index]);
    };
    const fieldAttrs = field ? ` data-omml-field="${id}" data-cursor="text"${id === activeId ? ' data-omml-active="true"' : ''}` : '';
    if (field?.kind === 'slot') return tag('mtext', '□', fieldAttrs + ' data-omml-empty="true"');
    if (name === 't') {
      const value = node.textContent ?? '';
      if (!value) return tag('mtext', '□', fieldAttrs + ' data-omml-empty="true"');
      const parentRun = node.parentNode as Element;
      if (isMath(parentRun, 'r') && booleanProperty(parentRun, 'nor')) return tag('mtext', escape(value), fieldAttrs);
      // A Word math run may contain a whole expression. Its editable identity
      // stays one field, while the preview gives numbers/operators their own
      // MathML tokens rather than painting "n+1" as an italic identifier.
      const tokens = value.match(/\d+(?:[.,]\d+)*|\s+|[^\d\s]/gu) ?? [];
      const wordProps = children(parentRun).find(item => item.namespaceURI === WORD_NS && item.localName === 'rPr');
      const italicProperty = wordProps && children(wordProps).find(item => item.namespaceURI === WORD_NS && item.localName === 'i');
      const italic = italicProperty ? enabled(italicProperty.getAttributeNS(WORD_NS, 'val') || '1')
        : ['i', 'bi'].includes(property(parentRun, 'sty') || 'i');
      const body = tokens.map(token => {
        const type = /^\d/.test(token) ? 'mn' : /^\s/.test(token) ? 'mtext'
          : /^[+−\-=<>≤≥≠×÷·±∓→∞∈∉∑∏∫()[\]{}|!:;]$/u.test(token) ? 'mo' : 'mi';
        // MathML Core cancels automatic identifier italics on mi itself;
        // mathvariant on its enclosing mstyle does not propagate this hint.
        return tag(type, escape(token), type === 'mi' && !italic ? ' mathvariant="normal"' : '');
      }).join('');
      return tag('mrow', body, fieldAttrs);
    }
    let result: string;
    switch (name) {
      case 'oMathPara': result = tag('mtable', list.filter(item => isMath(item, 'oMath')).map(item => tag('mtr', tag('mtd', render(item, [...path, list.indexOf(item)])))).join('')); break;
      case 'oMath': case 'num': case 'den': case 'e': case 'deg': case 'sub': case 'sup': case 'fName': case 'lim': result = tag('mrow', inner()); break;
      case 'r': {
        const mathProps = child(node, 'rPr'), style = attr(mathProps && child(mathProps, 'sty')) || 'i';
        const normalProperty = mathProps && child(mathProps, 'nor');
        const normal = enabled(attr(normalProperty), !!normalProperty);
        const wordProps = list.find(item => item.namespaceURI === WORD_NS && item.localName === 'rPr');
        const word = (name: string) => wordProps && children(wordProps).find(item => item.namespaceURI === WORD_NS && item.localName === name);
        const bold = word('b'), italic = word('i');
        const isBold = bold ? enabled(bold.getAttributeNS(WORD_NS, 'val') || '1') : ['b', 'bi'].includes(style);
        const isItalic = italic ? enabled(italic.getAttributeNS(WORD_NS, 'val') || '1') : !normal && ['i', 'bi'].includes(style);
        const script = attr(mathProps && child(mathProps, 'scr'));
        const variants: Record<string, string> = { roman: isItalic ? 'italic' : 'normal', script: 'script', fraktur: 'fraktur', 'double-struck': 'double-struck', 'sans-serif': 'sans-serif', monospace: 'monospace' };
        const variant = script && variants[script] ? variants[script] : isBold ? (isItalic ? 'bold-italic' : 'bold') : isItalic ? 'italic' : 'normal';
        const color = word('color')?.getAttributeNS(WORD_NS, 'val');
        const size = Number(word('sz')?.getAttributeNS(WORD_NS, 'val'));
        result = tag('mstyle', inner(), ` mathvariant="${variant}"${color && /^[\da-f]{6}$/i.test(color) ? ` mathcolor="#${color}"` : ''}${size > 0 && size <= 400 ? ` mathsize="${size / 2}pt"` : ''}`);
        break;
      }
      case 'f': {
        const type = property(node, 'type');
        // MathML Core does not implement mfrac@bevelled. Empty script bases
        // raise the numerator and lower the denominator while keeping both
        // in the browser's measured math layout, including nested formulas.
        result = type === 'skw' ? tag('mrow', tag('msup', '<mrow></mrow>' + argument('num'))
          + op('/', ' stretchy="true" lspace="0" rspace="0"') + tag('msub', '<mrow></mrow>' + argument('den')))
          : type === 'lin' ? tag('mrow', argument('num') + op('/') + argument('den'))
            : tag('mfrac', argument('num') + argument('den'), type === 'noBar' ? ' linethickness="0"' : '');
        break;
      }
      case 'sSup': result = tag('msup', argument('e') + argument('sup')); break;
      case 'sSub': result = tag('msub', argument('e') + argument('sub')); break;
      case 'sSubSup': result = tag('msubsup', argument('e') + argument('sub') + argument('sup')); break;
      case 'sPre': result = tag('mmultiscripts', argument('e') + '<mprescripts/>' + argument('sub') + argument('sup')); break;
      case 'rad': result = booleanProperty(node, 'degHide') ? tag('msqrt', argument('e')) : tag('mroot', argument('e') + argument('deg')); break;
      case 'nary': {
        const operator = op(property(node, 'chr') || '∫', ' largeop="true" movablelimits="false"');
        const below = !booleanProperty(node, 'subHide'), above = !booleanProperty(node, 'supHide');
        const side = property(node, 'limLoc') !== 'undOvr';
        result = tag('mrow', (below && above ? tag(side ? 'msubsup' : 'munderover', operator + argument('sub') + argument('sup'))
          : below ? tag(side ? 'msub' : 'munder', operator + argument('sub')) : above ? tag(side ? 'msup' : 'mover', operator + argument('sup')) : operator) + argument('e'));
        break;
      }
      case 'd': {
        const props = child(node, 'dPr');
        const beginning = props && child(props, 'begChr'), ending = props && child(props, 'endChr');
        const separatorNode = props && child(props, 'sepChr');
        const separator = separatorNode ? attr(separatorNode) : '|';
        const grow = booleanProperty(node, 'grow', true) ? 'true' : 'false';
        const args = list.filter(item => isMath(item, 'e')).map(item => render(item, [...path, list.indexOf(item)]));
        result = tag('mrow', op(beginning ? attr(beginning) : '(', ` fence="true" stretchy="${grow}"`)
          + args.join(op(separator, ` separator="true" stretchy="${grow}"`)) + op(ending ? attr(ending) : ')', ` fence="true" stretchy="${grow}"`));
        break;
      }
      case 'm': {
        const props = child(node, 'mPr'), columnSpecs = props && child(props, 'mcs');
        const alignments: string[] = [];
        if (columnSpecs) for (const spec of children(columnSpecs).filter(item => isMath(item, 'mc'))) {
          const alignment = property(spec, 'mcJc');
          const count = Math.min(144, Math.max(1, Number(property(spec, 'count')) || 1));
          alignments.push(...Array<string>(count).fill(['left', 'right', 'center'].includes(alignment) ? alignment : 'center'));
        }
        result = tag('mtable', list.filter(item => isMath(item, 'mr')).map(item => render(item, [...path, list.indexOf(item)])).join(''),
          alignments.length ? ` columnalign="${alignments.join(' ')}"` : '');
        break;
      }
      case 'mr': result = tag('mtr', list.filter(item => isMath(item, 'e')).map(item => tag('mtd', render(item, [...path, list.indexOf(item)]))).join('')); break;
      case 'eqArr': result = tag('mtable', list.filter(item => isMath(item, 'e')).map(item => tag('mtr', tag('mtd', render(item, [...path, list.indexOf(item)])))).join(''), ' columnalign="left"'); break;
      case 'func': result = tag('mrow', argument('fName') + op('⁡') + argument('e')); break;
      case 'limLow': case 'limUpp': result = tag(name === 'limLow' ? 'munder' : 'mover', argument('e') + argument('lim')); break;
      case 'acc': result = tag('mover', argument('e') + op(property(node, 'chr') || '̂', ' stretchy="true"'), ' accent="true"'); break;
      case 'bar': result = tag(property(node, 'pos') === 'bot' ? 'munder' : 'mover', argument('e') + op('‾', ' stretchy="true"'), ' accent="true" accentunder="true"'); break;
      case 'groupChr': result = tag(property(node, 'pos') === 'top' ? 'mover' : 'munder', argument('e') + op(property(node, 'chr') || '⏟', ' stretchy="true"')); break;
      case 'phant': {
        result = booleanProperty(node, 'show', true) ? argument('e') : tag('mphantom', argument('e'));
        const size = (['zeroWid', 'zeroAsc', 'zeroDesc'] as const).map((name, index) => booleanProperty(node, name)
          ? ` ${['width', 'height', 'depth'][index]}="0"` : '').join('');
        if (size) result = tag('mpadded', result, size);
        break;
      }
      case 'borderBox': {
        const notation = [
          ...(['Top', 'Bot', 'Left', 'Right'] as const).flatMap(side => booleanProperty(node, `hide${side}`) ? [] : [side === 'Bot' ? 'bottom' : side.toLowerCase()]),
          ...[['strikeH', 'horizontalstrike'], ['strikeV', 'verticalstrike'], ['strikeBLTR', 'updiagonalstrike'], ['strikeTLBR', 'downdiagonalstrike']]
            .flatMap(([property, effect]) => booleanProperty(node, property) ? [effect] : []),
        ];
        result = notation.length ? tag('menclose', argument('e'), ` notation="${notation.join(' ')}"`) : argument('e');
        break;
      }
      case 'box': result = argument('e'); break;
      default: result = tag('mrow', inner());
    }
    return STRUCTURES.has(name) ? tag('mrow', result, ` data-omml-structure="${id}"`) : result;
  }
  return `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${ommlPlacement(draft) === 'display' ? 'block' : 'inline'}">${render(draft.root, [])}</math>`;
}

function withinPreviewBudget(root: Element): boolean {
  const cached = draftPreviewBudgets.get(root);
  if (cached !== undefined) return cached;
  let units = 0;
  const inspect = (node: Node): boolean => {
    if (node.nodeType === 1) units++;
    else if (node.nodeType === 3 || node.nodeType === 4) units += node.nodeValue?.length ?? 0;
    if (units > MAX_PREVIEW_UNITS) return false;
    // Walk siblings directly so a wide imported formula can stop before
    // allocating or visiting its whole child list.
    for (let item = node.firstChild; item; item = item.nextSibling) if (!inspect(item)) return false;
    return true;
  };
  const result = inspect(root);
  draftPreviewBudgets.set(root, result);
  return result;
}

/** Bound the editing projection independently of the lossless source tree.
 * Very large valid equations remain editable without expanding each text
 * character into a separate MathML token in the browser. */
export function ommlPreview(draft: OmmlDraft, activeId?: string): { mathml: string; simplified: boolean } {
  if (withinPreviewBudget(draft.root)) return { mathml: ommlMathML(draft, activeId), simplified: false };
  const fields = ommlFields(draft), field = fields.find(item => item.id === activeId) ?? fields[0];
  const value = field?.value || (field ? '□' : '');
  let end = Math.min(value.length, MAX_PREVIEW_TEXT_LENGTH - 1);
  const last = value.charCodeAt(end - 1), next = value.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
  const attributes = field ? ` data-omml-field="${field.id}" data-cursor="text"${field.id === activeId ? ' data-omml-active="true"' : ''}${!field.value ? ' data-omml-empty="true"' : ''}` : '';
  const mathml = `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${ommlPlacement(draft) === 'display' ? 'block' : 'inline'}">${tag('mtext', escape(value.slice(0, end) + '…'), attributes)}</math>`;
  return { mathml, simplified: true };
}
