import { OMML_NS, WORD_NS, parseOmml, serializeOmml } from './docx-omml';

const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const FRAGMENT_NS = 'urn:thoughtdag:equation-fragment';
export type NativeEquationXml = {
  type?: string; name?: string; attributes?: Record<string, unknown>; elements?: NativeEquationXml[];
  text?: unknown; comment?: string; cdata?: string; instruction?: string;
};

const escape = (value: unknown) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll('\r', '&#13;').replaceAll('\n', '&#10;').replaceAll('\t', '&#9;');
function write(node: NativeEquationXml): string {
  if (node.type === 'text') return escape(node.text ?? '');
  if (node.type === 'comment') return `<!--${node.comment ?? ''}-->`;
  if (node.type === 'cdata') return `<![CDATA[${node.cdata ?? ''}]]>`;
  if (node.type === 'instruction') return `<?${node.name} ${node.instruction ?? ''}?>`;
  if (node.type !== 'element' || !node.name) throw new Error('Unsupported native equation XML node');
  const attributes = Object.entries(node.attributes ?? {}).map(([name, value]) => ` ${name}="${escape(value)}"`).join('');
  return `<${node.name}${attributes}>${(node.elements ?? []).map(write).join('')}</${node.name}>`;
}

/** Only one formula is parsed. Namespace declarations inherited from the
 * source package part accompany it, including unknown extension prefixes. */
export function nativeEquationXml(node: NativeEquationXml, namespaces: Record<string, string>): string {
  return extractEquationXml(write(node), namespaces);
}

export function extractEquationXml(xml: string, namespaces: Record<string, string> = {}): string {
  if (xml.length > 1_048_576 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Invalid equation XML');
  const bindings: Record<string, string> = { m: OMML_NS, w: WORD_NS };
  for (const [name, value] of Object.entries(namespaces)) bindings[name === 'xmlns' ? '' : name.replace(/^xmlns:/, '')] = value;
  let boundary = 'tdag';
  while (boundary in bindings) boundary += '_';
  const declarations = Object.entries(bindings).map(([prefix, uri]) => {
    const name = prefix === 'xmlns' || prefix === '' ? 'xmlns' : prefix.startsWith('xmlns:') ? prefix : `xmlns:${prefix}`;
    return ` ${name}="${escape(uri)}"`;
  }).join('');
  const document = new DOMParser().parseFromString(`<${boundary}:fragment xmlns:${boundary}="${FRAGMENT_NS}"${declarations}>${xml}</${boundary}:fragment>`, 'application/xml');
  if (document.getElementsByTagName('parsererror').length) throw new Error('The native equation has unresolved XML namespaces');
  const candidates: Element[] = [];
  const visit = (element: Element) => {
    if (element.namespaceURI === OMML_NS && ['oMath', 'oMathPara'].includes(element.localName)) {
      candidates.push(element);
      return;
    }
    // The extraction API can wrap inline content in its containing paragraph.
    // Review/field/control wrappers cannot be discarded around a math atom.
    if (element !== document.documentElement
      && (element.namespaceURI !== WORD_NS || !['p', 'r', 'pPr', 'rPr'].includes(element.localName))) {
      throw new Error('This equation has a surrounding revision, field, or unsupported structure that must be preserved');
    }
    if (element.namespaceURI === WORD_NS && element.localName === 'pPr') return;
    if (element.namespaceURI === WORD_NS && element.localName === 'r'
      && Array.from(element.attributes).some(attribute => attribute.namespaceURI !== XMLNS_NS)) {
      throw new Error('This equation has surrounding run metadata that cannot be discarded');
    }
    if (element.namespaceURI === WORD_NS && element.localName === 'rPr') {
      if (Array.from(element.attributes).some(attribute => attribute.namespaceURI !== XMLNS_NS)
        || Array.from(element.childNodes).some(node => node.nodeType === 1 || node.textContent?.trim())) {
        throw new Error('This equation has surrounding run formatting that cannot be discarded');
      }
      return;
    }
    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === 1) visit(child as Element);
      else if ((child.nodeType === 3 || child.nodeType === 4) && child.textContent?.trim()) {
        throw new Error('Select one complete equation without adjacent text');
      }
    }
  };
  visit(document.documentElement);
  if (candidates.length !== 1) throw new Error('Select one complete equation');
  const source = candidates[0], root = source.cloneNode(true) as Element;
  for (let ancestor: Element | null = source; ancestor; ancestor = ancestor.parentNode?.nodeType === 1 ? ancestor.parentNode as Element : null) {
    for (const attribute of Array.from(ancestor.attributes)) {
      const synthetic = ancestor === document.documentElement && attribute.name === `xmlns:${boundary}`;
      if (attribute.namespaceURI === XMLNS_NS && !synthetic && !root.hasAttribute(attribute.name)) {
        root.setAttributeNS(XMLNS_NS, attribute.name, attribute.value);
      }
    }
  }
  return serializeOmml(parseOmml(new XMLSerializer().serializeToString(root)));
}

export function equationNativeTree(xml: string): { xml: string; tree: NativeEquationXml; text: string; placement: 'inline' | 'display'; justification: string } {
  const draft = parseOmml(xml);
  const read = (node: Node): NativeEquationXml => {
    if (node.nodeType === 1) {
      const element = node as Element;
      return { type: 'element', name: element.tagName,
        ...(element.attributes.length ? { attributes: Object.fromEntries(Array.from(element.attributes, attr => [attr.name, attr.value])) } : {}),
        ...(element.childNodes.length ? { elements: Array.from(element.childNodes, read) } : {}) };
    }
    if (node.nodeType === 3) return { type: 'text', text: node.nodeValue ?? '' };
    if (node.nodeType === 4) return { type: 'cdata', cdata: node.nodeValue ?? '' };
    if (node.nodeType === 8) return { type: 'comment', comment: node.nodeValue ?? '' };
    if (node.nodeType === 7) return { type: 'instruction', name: node.nodeName, instruction: node.nodeValue ?? '' };
    throw new Error('Unsupported equation XML node');
  };
  const justification = Array.from(draft.root.childNodes).filter((node): node is Element => node.nodeType === 1)
    .find(node => node.namespaceURI === OMML_NS && node.localName === 'oMathParaPr')
    ?.getElementsByTagNameNS(OMML_NS, 'jc')[0]?.getAttributeNS(OMML_NS, 'val') ?? 'centerGroup';
  return { xml: serializeOmml(draft), tree: read(draft.root), text: draft.root.textContent ?? '',
    placement: draft.root.localName === 'oMathPara' ? 'display' : 'inline', justification };
}

export function equationNamespaces(xml: string): Record<string, string> {
  const root = parseOmml(xml).root;
  return Object.fromEntries(Array.from(root.attributes)
    .filter(attribute => attribute.namespaceURI === XMLNS_NS)
    .map(attribute => [attribute.name === 'xmlns' ? '' : attribute.localName, attribute.value]));
}
