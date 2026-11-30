import type { AreaRect } from './area-types';
import { captureInspectionKeys } from './pick';

type Point = {x:number; y:number};

// The marquee consumes native pointer events before the product sees them.
export const areaPointerEvent = 'workbench:area-pointer';

export function attachAreaGesture(doc:Document, onSelect:(rect:AreaRect)=>void, onEscape:()=>void) {
  const win = doc.defaultView;
  if (!win) return () => {};
  // Keep client coordinates outside the product body's UI zoom and canvas transform.
  const surface = doc.createElement('div');
  surface.dataset.workbenchAreaSurface = '';
  surface.dataset.cursor = 'crosshair';
  surface.setAttribute('aria-hidden','true');
  surface.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;touch-action:none;user-select:none;';
  const box = doc.createElement('div');
  box.dataset.workbenchAreaRect = '';
  box.style.cssText = 'position:absolute;pointer-events:none;box-sizing:border-box;border:1px solid var(--color-accent-strong);background:color-mix(in srgb,var(--color-accent) 16%,transparent);';
  doc.documentElement.append(surface);

  let drag: {id:number;start:Point} | null = null;
  const block = (event:Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const point = (event:PointerEvent):Point => ({
    x:Math.max(0,Math.min(doc.documentElement.clientWidth,event.clientX)),
    y:Math.max(0,Math.min(doc.documentElement.clientHeight,event.clientY)),
  });
  const bounds = (start:Point, end:Point):AreaRect => ({
    left:Math.min(start.x,end.x),top:Math.min(start.y,end.y),
    right:Math.max(start.x,end.x),bottom:Math.max(start.y,end.y),
  });
  const cancel = () => {
    const id = drag?.id;
    drag = null;
    if (id !== undefined && surface.hasPointerCapture(id)) surface.releasePointerCapture(id);
    box.remove();
  };
  const down = (event:PointerEvent) => {
    block(event);
    doc.dispatchEvent(new CustomEvent(areaPointerEvent,{detail:event}));
    if (drag || !event.isPrimary || event.button !== 0) return;
    drag = {id:event.pointerId,start:point(event)};
    surface.setPointerCapture(event.pointerId);
  };
  const move = (event:PointerEvent) => {
    block(event);
    if (!drag) {
      doc.dispatchEvent(new CustomEvent(areaPointerEvent,{detail:event}));
      return;
    }
    if (drag.id !== event.pointerId) return;
    const {left,top,right,bottom} = bounds(drag.start,point(event));
    Object.assign(box.style,{left:left+'px',top:top+'px',width:(right-left)+'px',height:(bottom-top)+'px'});
    if (!box.isConnected) surface.append(box);
  };
  const up = (event:PointerEvent) => {
    block(event);
    if (!drag || drag.id !== event.pointerId) return;
    const area = bounds(drag.start,point(event));
    cancel();
    if (area.right-area.left >= 3 && area.bottom-area.top >= 3) onSelect(area);
  };
  const interrupted = (event:PointerEvent) => { if (event.pointerId === drag?.id) cancel(); };
  // Pointer capture can keep a drag active while keyboard focus stays on the
  // Storybook toolbar. In that case Escape still cancels the current marquee.
  const key = (event:KeyboardEvent) => {
    event.stopImmediatePropagation();
    if (event.key === 'Tab') return;
    event.preventDefault();
    if (event.type === 'keydown' && event.key === 'Escape' && !event.isComposing && !event.repeat) {
      if (drag) cancel(); else onEscape();
    }
  };
  const outerKey = (event:KeyboardEvent) => { if (drag && event.key === 'Escape') key(event); };
  const stopWheel = (event:WheelEvent) => { if (drag) block(event); };
  const swallowed = ['mousedown','mouseup','click','dblclick','auxclick','contextmenu','dragstart','selectstart'];
  for (const name of swallowed) win.addEventListener(name,block,true);
  win.addEventListener('pointerdown',down,true);
  win.addEventListener('pointermove',move,true);
  win.addEventListener('pointerup',up,true);
  win.addEventListener('pointercancel',interrupted,true);
  surface.addEventListener('lostpointercapture',interrupted);
  win.addEventListener('blur',cancel);
  const removeKeys = captureInspectionKeys(doc,key);
  win.addEventListener('wheel',stopWheel,{capture:true,passive:false});
  if (win.parent !== win) win.parent.addEventListener('keydown',outerKey,true);
  return () => {
    cancel();
    for (const name of swallowed) win.removeEventListener(name,block,true);
    win.removeEventListener('pointerdown',down,true);
    win.removeEventListener('pointermove',move,true);
    win.removeEventListener('pointerup',up,true);
    win.removeEventListener('pointercancel',interrupted,true);
    surface.removeEventListener('lostpointercapture',interrupted);
    win.removeEventListener('blur',cancel);
    removeKeys();
    win.removeEventListener('wheel',stopWheel,true);
    if (win.parent !== win) win.parent.removeEventListener('keydown',outerKey,true);
    surface.remove();
  };
}
