import { createElement, useCallback, useMemo, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Keep the active HTML input in MathML's text integration point. React
 * reconciles the surrounding projection, so ordinary typing never replaces
 * the focused input or its native selection/IME session. The projection is
 * generated from OMML; it is never used to reconstruct the saved equation. */
export default function DocxEquationSurface({ mathml, fieldId, input }: {
  mathml: string;
  fieldId: string;
  input: ReactElement;
}) {
  const root = useMemo(() => new DOMParser().parseFromString(mathml, 'application/xml').documentElement, [mathml]);
  // React's MathML host context does not switch to HTML at mtext. Create the
  // integration container explicitly, then let the portal use its HTML
  // namespace; otherwise <input> is an inert MathML element without a caret.
  const htmlHost = useMemo(() => document.createElement('span'), []);
  const attachInput = useCallback((slot: Element | null) => {
    // StrictMode replays new refs after the parent's focus effect. Removing
    // the host for that synthetic null callback blurs a perfectly live caret.
    // React already removes the old MathML slot on a real deletion.
    if (!slot || htmlHost.parentElement === slot) return;
    const active = htmlHost.ownerDocument.activeElement;
    const focused = active instanceof HTMLInputElement && htmlHost.contains(active) ? active : null;
    const start = focused?.selectionStart, end = focused?.selectionEnd;
    slot.appendChild(htmlHost);
    if (focused) {
      focused.focus({ preventScroll: true });
      focused.setSelectionRange(start ?? 0, end ?? start ?? 0);
    }
  }, [htmlHost]);
  const active = Array.from(root.querySelectorAll('[data-omml-field]')).find(node => node.getAttribute('data-omml-field') === fieldId);
  let variant = 'italic';
  for (let node: Element | null = active ?? null; node; node = node.parentElement) {
    if (node.hasAttribute('mathvariant')) { variant = node.getAttribute('mathvariant')!; break; }
  }
  const render = (node: Element, path: string): ReactNode => {
    const attributes: Record<string, string> = {};
    for (const attribute of Array.from(node.attributes)) attributes[attribute.name] = attribute.value;
    if (node.getAttribute('data-omml-field') === fieldId) {
      return createElement('mtext', { ...attributes, key: path, className: 'docx-equation-active-field', ref: attachInput });
    }
    const children = Array.from(node.childNodes).map((child, index) => child.nodeType === Node.ELEMENT_NODE
      ? render(child as Element, `${path}.${index}`) : child.textContent);
    return createElement(node.localName, { ...attributes, key: path }, ...children);
  };
  return <>{render(root, 'math')}{createPortal(
    <span data-docx-equation-html-input data-type-surface="native-document"
      style={{ fontStyle: variant.includes('italic') ? 'italic' : 'normal', fontWeight: variant.includes('bold') ? 'bold' : 'normal' }}>{input}</span>, htmlHost,
  )}</>;
}
