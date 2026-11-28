const properties = [
  { label: '字号', property: 'font-size', trace: '--wb-origin-font', inherit: true },
  { label: '行高', property: 'line-height', trace: '--wb-origin-leading', inherit: true },
  { label: '圆角', property: 'border-top-left-radius', trace: '--wb-origin-radius-tl', inherit: false },
  { label: '圆角', property: 'border-top-right-radius', trace: '--wb-origin-radius-tr', inherit: false },
  { label: '圆角', property: 'border-bottom-right-radius', trace: '--wb-origin-radius-br', inherit: false },
  { label: '圆角', property: 'border-bottom-left-radius', trace: '--wb-origin-radius-bl', inherit: false },
] as const;
type Origin = { selector: string; value: string };
const documents = new WeakMap<Document, {
  rules: WeakSet<CSSStyleRule>; origins: Map<string,Origin>; counter: number;
}>();

// Put an inert custom property next to each declaration. The browser resolves
// layers, specificity, media queries, inheritance and !important for us.
function instrument(doc: Document, target: Element) {
  let state = documents.get(doc);
  if (!state) {
    state = {rules: new WeakSet(), origins: new Map(), counter: 0};
    documents.set(doc,state);
    const css = (doc.defaultView as Window & {CSS?: typeof CSS} | null)?.CSS;
    for (const prop of properties) {
      try { css?.registerProperty({name:prop.trace,syntax:'*',inherits:prop.inherit,initialValue:'initial-rule'}); }
      catch { /* The document can survive a hot reload. */ }
    }
  }
  const registry = state;
  function mark(style: CSSStyleDeclaration, selector:string) {
    for (const prop of properties) {
      // CSSOM can leave a longhand empty for a shorthand containing var().
      // Carry the shorthand expression and its priority into the same cascade.
      const declared = style.getPropertyValue(prop.property) ? prop.property
        : prop.label === '圆角' ? 'border-radius' : 'font';
      const raw = style.getPropertyValue(declared);
      if (!raw) continue;
      const existing = style.getPropertyValue(prop.trace);
      if (existing && registry.origins.get(existing)?.value === raw) continue;
      const id = 'declaration-' + ++registry.counter;
      registry.origins.set(id, {selector,value:raw});
      style.setProperty(prop.trace, id, style.getPropertyPriority(declared));
    }
  }
  function scan(list: CSSRuleList) {
    for (const rule of list) {
      if ('selectorText' in rule && 'style' in rule) {
        const styleRule = rule as CSSStyleRule;
        if (!registry.rules.has(styleRule)) {
          registry.rules.add(styleRule);
          mark(styleRule.style,styleRule.selectorText);
        }
      }
      if ('cssRules' in rule) scan((rule as CSSGroupingRule).cssRules);
    }
  }
  for (const sheet of doc.styleSheets) {
    try { scan(sheet.cssRules); } catch { /* External font and document styles may be opaque. */ }
  }
  for (let el: Element | null = target; el; el = el.parentElement) {
    if ('style' in el) mark((el as HTMLElement).style,'元素内联样式');
  }
  return registry.origins;
}

export function measure(element: Element) {
  const doc = element.ownerDocument;
  const origins = instrument(doc,element);
  const computed = doc.defaultView!.getComputedStyle(element);
  const tag = element.localName;
  const name = element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent?.trim().slice(0,30);
  const readings = properties.map(prop => {
    let source = origins.get(computed.getPropertyValue(prop.trace).trim());
    if (prop.inherit && (source?.value === 'inherit' || source?.value === 'unset')) {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const parentStyle = doc.defaultView!.getComputedStyle(parent);
        const inherited = origins.get(parentStyle.getPropertyValue(prop.trace).trim());
        if (inherited && inherited.value !== 'inherit' && inherited.value !== 'unset') { source = inherited; break; }
      }
    }
    return { label: prop.label, value:computed.getPropertyValue(prop.property), source };
  });
  const corners = readings.slice(2), cornerValues = corners.map(r=>r.value);
  const declarations = [...new Set(corners.map(r=>r.source?.value ?? '0'))];
  const selectors = [...new Set(corners.flatMap(r=>r.source ? [r.source.selector] : []))];
  const radius = {
    label:'圆角', value: computed.borderRadius || cornerValues.join(' '),
    source:selectors.length ? {value:declarations.join(' / '),selector:selectors.join(' · ')} : undefined,
  };
  const values = [...readings.slice(0,2),radius];
  return { name: name ? tag + ' · ' + name : tag, values };
}
