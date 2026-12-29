/** CSS cannot shorten programmatic camera flights, smooth scrolling or
 * Web Animations. Read the current preference when the gesture starts. */
export const prefersReducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export const motionDuration = (milliseconds: number) => prefersReducedMotion() ? 0 : milliseconds;
