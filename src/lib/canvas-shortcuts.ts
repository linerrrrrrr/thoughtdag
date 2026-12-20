import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { isImeComposing } from '../utils';

type HistoryKeys = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

const usesCommandKey = /^(Mac|iPhone|iPad|iPod)/i.test(globalThis.navigator?.platform ?? '');

export function hasAlignmentModifier(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey'>) {
  return usesCommandKey ? event.metaKey : event.ctrlKey;
}
function primaryShortcut(key: string, shift = false) {
  const chord = `${shift ? 'Shift+' : ''}${key}`;
  return {
    display: usesCommandKey ? `${shift ? '⇧' : ''}⌘${key}` : `Ctrl+${chord}`,
    aria: `${usesCommandKey ? 'Meta' : 'Control'}+${chord}`,
  };
}

export const canvasShortcuts = {
  undo: primaryShortcut('Z'),
  redo: primaryShortcut('Z', true),
  search: primaryShortcut('F'),
};

/** Keep panel routing and the canvas handler on the same shortcut contract. */
export function canvasHistoryCommand(event: HistoryKeys): 'undo' | 'redo' | null {
  if ((!event.ctrlKey && !event.metaKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && event.ctrlKey && !event.metaKey) return 'redo';
  return null;
}

/** Native text undo belongs to editors, not checkbox/radio and other inputs. */
export function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA') return true;
  return target instanceof HTMLInputElement && ![
    'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit',
  ].includes(target.type);
}

/** Native controls and composite widgets own type-ahead, navigation, selection
 * and deletion. Non-text controls can still forward undo/redo to the canvas. */
export function ownsLocalKeys(target: Element): boolean {
  return isTextEditingTarget(target) || !!target.closest(
    'input, textarea, select, [role="textbox"], [role="combobox"], [role="listbox"], [role="tree"], [role="menu"], ' +
    '[role="dialog"], [role="alertdialog"], [role="complementary"], [role="grid"], [role="treegrid"], [role="tablist"], ' +
    '[role="switch"], [role="checkbox"], [role="radio"], [role="slider"], [role="spinbutton"], [data-selection-menu]',
  );
}

/** Working panels isolate local navigation while sharing canvas history.
 * Text fields retain native undo because the canvas handler ignores them.
 * Escape still belongs to the shared dismissal stack, including portal menus.
 */
export function handleCanvasPanelKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
  if (isImeComposing(event) || (event.key !== 'Escape' && !canvasHistoryCommand(event))) {
    event.stopPropagation();
  }
}
