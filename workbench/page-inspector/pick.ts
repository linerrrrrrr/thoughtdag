import { cards } from '../catalog';
import { dockedPanelAt, inspectableTarget } from './ownership';
import { contentBehindSelection, inspectionBounds } from './selection-surfaces';
import { graphAtCanvasPoint } from './graph-ownership';

type Dispose = () => void;

function childDocument(frame: HTMLIFrameElement) {
  try { return frame.contentDocument; }
  catch { return null; }
}

// The picker lives outside the zoomed application body. Coordinates from
// pointer events and getBoundingClientRect() are both viewport CSS pixels.
export function hitAtDocumentPoint(doc:Document, x:number, y:number, shield?:Element, throughSelection = false):Element | null {
  const stack = doc.elementsFromPoint(x,y).filter(el => !shield?.contains(el) && !el.closest('[data-workbench-pick-surface],[data-workbench-area-surface]'));
  let target = throughSelection ? contentBehindSelection(stack) : stack[0];
  if (!target) return null;
  while (target.shadowRoot) {
    // Shadow-root hit stacks also contain the document-level pointer shield.
    const host:Element = target;
    const root:ShadowRoot = target.shadowRoot;
    const inner = root.elementsFromPoint(x,y).find(el => el.getRootNode() === root || host.contains(el));
    if (!inner || inner === target) break;
    target = inner;
  }
  if (target.localName !== 'iframe') return graphAtCanvasPoint(target,x,y) ?? target;
  const frame = target as HTMLIFrameElement;
  const inner = childDocument(frame);
  if (!inner?.body || !frame.offsetWidth || !frame.offsetHeight) return frame;
  const rect = frame.getBoundingClientRect();
  if (!rect.width || !rect.height) return frame;
  const localX = (x - rect.left) * frame.offsetWidth / rect.width - frame.clientLeft;
  const localY = (y - rect.top) * frame.offsetHeight / rect.height - frame.clientTop;
  return hitAtDocumentPoint(inner,localX,localY,shield,throughSelection) ?? frame;
}

function drawOutline(element: Element, variant: 'hover' | 'selection', onMeasure?: (rect:DOMRect)=>void, preview = element.ownerDocument): Dispose {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  if (!win) return () => {};
  const box = doc.createElement('div');
  box.dataset.workbenchOutline = variant;
  box.setAttribute('aria-hidden', 'true');
  box.style.cssText = 'position:fixed;left:0;top:0;margin:0;padding:0;pointer-events:none;box-sizing:border-box;transition-property:none;z-index:2147483647;';
  const edgeMark = element.matches('[data-graph-edge]') ? 'data-workbench-edge-' + variant : null;
  if (edgeMark) element.setAttribute(edgeMark,'');
  else {
    box.style.border = variant === 'hover'
      ? '2px dashed var(--color-accent-strong, #6357cb)'
      : '2px solid var(--color-accent-strong, #6357cb)';
    box.style.boxShadow = 'inset 0 0 0 1px rgba(255,255,255,.85)';
  }
  // Keep transient outline mutations outside the product's selector tree.
  (doc.querySelector('[data-workbench-pick-surface]')?.shadowRoot ?? doc.documentElement).append(box);
  let animation = 0;
  let last = '';
  const schedule = () => {
    if (!animation) animation = win.requestAnimationFrame(update);
  };
  const update = () => {
    animation = 0;
    if (!element.isConnected) { dispose(); return; }
    const rect = inspectionBounds(element);
    const { left, top, width, height } = rect;
    onMeasure?.(rect);
    const geometry = [left, top, width, height].join(',');
    if (geometry !== last) {
      last = geometry;
      box.style.transform = 'translate(' + left + 'px,' + top + 'px)';
      box.style.width = width + 'px';
      box.style.height = height + 'px';
      box.style.visibility = width || height ? 'visible' : 'hidden';
      // Follow a moving transform until its painted bounds settle.
      schedule();
    }
  };
  const changes = new MutationObserver(schedule);
  const resize = new ResizeObserver(schedule);
  const events = new AbortController();
  const options = {capture:true, passive:true, signal:events.signal};
  // An embedded document can stay still while its host moves in the preview.
  for (let anchor:Element | null = element; anchor;) {
    const owner:Document = anchor.ownerDocument;
    resize.observe(anchor);
    if (anchor.parentElement) resize.observe(anchor.parentElement);
    resize.observe(owner.documentElement);
    changes.observe(owner.documentElement,{attributes:true});
    // Outlines and the pointer shield are outside the product body. Their own
    // style updates must not wake up the geometry reader.
    if (owner.body) changes.observe(owner.body,{subtree:true,attributes:true,childList:true,characterData:true});
    for (const name of ['scroll','resize','load','transitionstart','transitionend','animationstart','animationend'])
      owner.defaultView?.addEventListener(name,schedule,options);
    owner.fonts.addEventListener('loadingdone',schedule,options);
    let root = anchor.getRootNode();
    while ('host' in root) {
      changes.observe(root,{subtree:true,attributes:true,childList:true,characterData:true});
      root.addEventListener('scroll',schedule,options);
      root = (root as ShadowRoot).host.getRootNode();
    }
    anchor = owner !== preview ? owner.defaultView?.frameElement ?? null : null;
  }
  const dispose = () => {
    win.cancelAnimationFrame(animation);
    changes.disconnect();
    resize.disconnect();
    events.abort();
    box.remove();
    if (edgeMark) element.removeAttribute(edgeMark);
  };
  update();
  return dispose;
}

export function outlineSelection(element: Element, onMeasure?: (rect:DOMRect)=>void, preview = element.ownerDocument): Dispose {
  return drawOutline(element, 'selection', onMeasure, preview);
}

export function attachPicking(doc: Document, onPick: (target: Element) => void, onEscape?: () => void): Dispose {
  const win = doc.defaultView;
  if (!win) return () => {};
  const shield = doc.createElement('div');
  shield.dataset.workbenchPickSurface = '';
  shield.dataset.cursor = 'crosshair';
  shield.setAttribute('aria-hidden', 'true');
  shield.style.cssText = 'position:fixed;inset:0;z-index:2147483647;border:0;margin:0;padding:0;background:transparent;cursor:crosshair;user-select:none;touch-action:manipulation;';
  const label = doc.createElement('span');
  label.dataset.workbenchDockLabel = '';
  label.hidden = true;
  shield.attachShadow({mode:'open'}).append(doc.createElement('slot'));
  shield.append(label);
  doc.documentElement.append(shield);

  const targetAt = (x: number, y: number) => {
    const hit = hitAtDocumentPoint(doc,x,y,shield);
    return hit && inspectableTarget(hit);
  };
  let hovered: Element | null = null;
  let removeHover: Dispose | undefined;
  const hover = (element: Element | null) => {
    if (element === hovered) return;
    removeHover?.();
    hovered = element;
    removeHover = element ? drawOutline(element, 'hover') : undefined;
    const dock = element && dockedPanelAt(element);
    label.hidden = !dock;
    if (dock) label.textContent = dock.name + ' › ' + cards[dock.key].title;
  };
  const hoverAt = (x:number, y:number) => {
    hover(targetAt(x,y));
    if (label.hidden) return;
    const gap = 12;
    const left = x + gap + label.offsetWidth <= win.innerWidth ? x + gap : Math.max(4,x - gap - label.offsetWidth);
    const top = y + gap + label.offsetHeight <= win.innerHeight ? y + gap : Math.max(4,y - gap - label.offsetHeight);
    label.style.transform = `translate(${left}px, ${top}px)`;
  };
  const block = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  let pendingHover = 0;
  let pointerX = 0, pointerY = 0;
  const scheduleHover = (x:number,y:number) => {
    pointerX = x; pointerY = y;
    if (!pendingHover) pendingHover = win.requestAnimationFrame(() => {
      pendingHover = 0;
      hoverAt(pointerX,pointerY);
    });
  };
  const move = (event: PointerEvent) => {
    scheduleHover(event.clientX,event.clientY);
    event.stopImmediatePropagation();
  };
  const leave = () => { win.cancelAnimationFrame(pendingHover); pendingHover = 0; hover(null); };
  const wheel = (event: WheelEvent) => {
    // The transparent hit surface is outside scrollable settings panels and
    // documents. Route ordinary wheel movement to their native scrolling box.
    // Browser zoom shortcuts keep their normal default.
    if (event.ctrlKey || event.metaKey) return;
    let element = hitAtDocumentPoint(doc,event.clientX,event.clientY,shield);
    while (element) {
      const owner = element.ownerDocument;
      const style = owner.defaultView?.getComputedStyle(element);
      if (!style) return;
      const root = owner.scrollingElement === element;
      const dx = root || /auto|scroll|overlay/.test(style.overflowX) ? event.deltaX : 0;
      const dy = root || /auto|scroll|overlay/.test(style.overflowY) ? event.deltaY : 0;
      if ((dx && element.scrollWidth > element.clientWidth) || (dy && element.scrollHeight > element.clientHeight)) {
        const unit = event.deltaMode === 1 ? parseFloat(style.lineHeight) || 16
          : event.deltaMode === 2 ? element.clientHeight : 1;
        const {scrollLeft, scrollTop} = element;
        element.scrollBy({left: dx * unit, top: dy * unit, behavior: 'instant'});
        if (scrollLeft !== element.scrollLeft || scrollTop !== element.scrollTop) {
          block(event);
          scheduleHover(event.clientX,event.clientY);
          return;
        }
      }
      element = element.parentElement ?? (owner !== doc ? owner.defaultView?.frameElement ?? null : null);
    }
  };
  const select = (event: MouseEvent) => {
    block(event);
    if (event.button !== 0) return;
    const target = targetAt(event.clientX,event.clientY);
    if (target) { leave(); onPick(target); }
  };
  const key = (event: KeyboardEvent) => {
    event.stopImmediatePropagation();
    if (event.key === 'Tab') return;
    event.preventDefault();
    if (event.type !== 'keydown' || event.repeat || event.isComposing) return;
    if (event.key === 'Escape') { onEscape?.(); return; }
    if (event.key === 'Enter' || event.key === ' ') {
      const focused = (event.currentTarget as Window).document.activeElement;
      if (focused && focused !== focused.ownerDocument.body) onPick(inspectableTarget(focused));
      else {
        const target = pendingHover ? targetAt(pointerX,pointerY) : hovered;
        if (target) onPick(target);
      }
    }
  };

  // Even product listeners attached in the capture phase must not see a
  // pick as a dismissal, drag, focus change, or submission.
  const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'contextmenu',
    'dblclick', 'auxclick', 'dragstart', 'selectstart'] as const;
  for (const type of blocked) win.addEventListener(type, block, true);
  win.addEventListener('click', select, true);
  win.addEventListener('pointermove', move, true);
  shield.addEventListener('wheel', wheel, {passive:false});
  shield.addEventListener('pointerleave', leave);
  const removeKeys = captureInspectionKeys(doc,key);

  return () => {
    for (const type of blocked) win.removeEventListener(type, block, true);
    win.removeEventListener('click', select, true);
    win.removeEventListener('pointermove', move, true);
    shield.removeEventListener('wheel', wheel);
    shield.removeEventListener('pointerleave', leave);
    removeKeys();
    leave();
    shield.remove();
  };
}

// A product input or a same-origin embedded document may retain keyboard
// focus while the inspection surface is active.
export function captureInspectionKeys(doc:Document,key:(event:KeyboardEvent)=>void):Dispose {
  return observeInspectionDocuments(doc, current => {
    const win = current.defaultView!;
    win.addEventListener('keydown', key, true);
    win.addEventListener('keyup', key, true);
    return () => {
      win.removeEventListener('keydown', key, true);
      win.removeEventListener('keyup', key, true);
    };
  });
}

export function observeInspectionDocuments(doc:Document, listen:(current:Document)=>Dispose,
  extraFrames:ReadonlySet<HTMLIFrameElement> = new Set()):Dispose {
  const hooked = new Map<Document,Dispose>();
  function refresh() {
    const current = new Set<Document>();
    function visit(d: Document) {
      if (current.has(d) || !d.defaultView) return;
      current.add(d);
      if (!hooked.has(d)) {
        hooked.set(d,listen(d));
        d.addEventListener('load', onFrameLoad, true);
      }
      for (const frame of d.querySelectorAll('iframe')) {
        const child = childDocument(frame);
        if (child) visit(child);
      }
      for (const frame of extraFrames) {
        if (frame.ownerDocument !== d || !frame.isConnected) continue;
        const child = childDocument(frame);
        if (child) visit(child);
      }
    }
    visit(doc);
    for (const old of hooked.keys()) if (!current.has(old)) unhook(old);
  }
  function onFrameLoad(event: Event) {
    if ((event.target as Element)?.localName === 'iframe') refresh();
  }
  function unhook(d: Document) {
    hooked.get(d)?.();
    d.removeEventListener('load', onFrameLoad, true);
    hooked.delete(d);
  }
  refresh();
  return () => { for (const d of hooked.keys()) unhook(d); };
}
