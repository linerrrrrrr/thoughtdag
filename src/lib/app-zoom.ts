import { useSyncExternalStore } from 'react';
import { appSettings } from './disk-storage';
import { browserZoom } from './ui-scale';

const key = 'thoughtdag.appZoom';
const steps = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];

function applyBrowserZoom(percent: number) {
  const factor = percent / 100;
  const style = document.documentElement.style;
  if (factor === 1) style.removeProperty('--app-zoom');
  else style.setProperty('--app-zoom', String(factor));
  browserZoom.setState(factor);
}

export function initAppZoom() {
  if (window.desktop?.pageZoom) return;
  const percent = Number(appSettings.getItem(key));
  if (steps.includes(percent)) applyBrowserZoom(percent);
}

function subscribe(notify: () => void) {
  if (!window.desktop?.pageZoom) return browserZoom.subscribe(notify);
  // The View menu and its keyboard shortcuts also resize the CSS viewport.
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
}

function currentPercent() {
  return Math.round(100 * (window.desktop?.pageZoom?.factor() ?? browserZoom.getState()));
}

export function useAppZoom() {
  const percent = useSyncExternalStore(subscribe, currentPercent);
  const step = (direction: -1 | 0 | 1) => {
    const native = window.desktop?.pageZoom;
    if (native) return native.step(direction);
    const next = direction === 0 ? 100 : steps[steps.indexOf(currentPercent()) + direction];
    if (!next || next === currentPercent()) return;
    applyBrowserZoom(next);
    appSettings.setItem(key, String(next));
    // Remeasure anchored UI and responsive panels just as for a viewport resize.
    window.dispatchEvent(new Event('resize'));
  };
  return { percent, step, canDecrease: percent > steps[0], canIncrease: percent < steps[steps.length - 1] };
}
