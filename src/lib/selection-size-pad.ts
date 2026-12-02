type PadAxis = 'x' | 'y' | 'xy';
type Direction = { x: number; y: number };
type PadPoint = Direction & { axis?: PadAxis };
export const padCenter: PadPoint = { x: 0.5, y: 0.5 };

const deadZone = 4;
const railHalfWidth = 6;
const pixelsPerSecond = 320;
const clampUnit = (value: number) => Math.max(-1, Math.min(1, value));
const deflection = (distance: number, radius: number) =>
  clampUnit(Math.sign(distance) * Math.max(0, Math.abs(distance) - deadZone) / (radius - deadZone));

/** Integrate displacement as a velocity. Neutral consumes no animation frames. */
export function createSizePadMotion(rect: DOMRect, pressX: number, pressY: number,
  step: (dx: number, dy: number, direction: Direction) => void) {
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  const startX = pressX - centerX, startY = pressY - centerY;
  const onThumb = Math.hypot(startX, startY) <= railHalfWidth;
  // Grabbing the thumb keeps its offset. Pressing an arm latches that rail for
  // the whole gesture, including when the pointer strays outside the pad.
  const originX = onThumb ? pressX : centerX, originY = onThumb ? pressY : centerY;
  const lockX = !onThumb && Math.abs(startY) <= railHalfWidth && Math.abs(startX) > railHalfWidth;
  const lockY = !onThumb && Math.abs(startX) <= railHalfWidth && Math.abs(startY) > railHalfWidth;
  let velocityX = 0, velocityY = 0;
  let remainderX = 0, remainderY = 0;
  let previousTime = 0, frame = 0;

  function advance() {
    const now = performance.now();
    const seconds = Math.min(now - previousTime, 64) / 1000;
    previousTime = now;
    remainderX += velocityX * seconds;
    remainderY += velocityY * seconds;
    const dx = Math.trunc(remainderX), dy = Math.trunc(remainderY);
    if (dx || dy) {
      remainderX -= dx;
      remainderY -= dy;
      step(dx, dy, { x: velocityX, y: velocityY });
    }
  }
  function tick() {
    advance();
    if (frame) frame = requestAnimationFrame(tick);
  }
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function point(clientX: number, clientY: number): PadPoint {
    // Account for the preceding direction up to this event. Moving back to
    // neutral stops at the attained dimensions, even without releasing.
    if (frame) advance();
    const centered = Math.hypot(clientX - centerX, clientY - centerY) <= deadZone;
    const x = centered ? 0 : clientX - originX, y = centered ? 0 : originY - clientY;
    // A narrow corridor near either axis filters hand jitter on free drags.
    const alongX = lockX || (!lockY && Math.abs(y) <= Math.max(deadZone, Math.abs(x) * 0.18));
    const alongY = lockY || (!lockX && Math.abs(x) <= Math.max(deadZone, Math.abs(y) * 0.18));
    const horizontal = alongY ? 0 : deflection(x, rect.width / 2);
    const vertical = alongX ? 0 : deflection(y, rect.height / 2);
    if (Math.sign(horizontal) !== Math.sign(velocityX)) remainderX = 0;
    if (Math.sign(vertical) !== Math.sign(velocityY)) remainderY = 0;
    velocityX = horizontal * pixelsPerSecond;
    velocityY = vertical * pixelsPerSecond;
    if (!horizontal && !vertical) {
      stop();
      return padCenter;
    }
    if (!frame) {
      previousTime = performance.now();
      frame = requestAnimationFrame(tick);
    }
    return { x: (1 + horizontal) / 2, y: (1 - vertical) / 2, axis: !vertical ? 'x' : !horizontal ? 'y' : 'xy' };
  }
  return { point, stop, flush: () => { if (frame) advance(); } };
}
