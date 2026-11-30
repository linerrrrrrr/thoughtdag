// Stored in canvas units, independently of the camera and the reading scale.
export const MAX_AUTO_QUESTION_WIDTH = 1024;

export function questionWidthForInput(card: HTMLElement, input: HTMLTextAreaElement): number | undefined {
  const width = card.offsetWidth;
  if (!input.value || !width || width >= MAX_AUTO_QUESTION_WIDTH || !input.clientWidth) return;

  // Ask the browser for the longest hard line, with the editor's actual font,
  // padding, tabs and fallback glyphs. Keep the focused IME and caret untouched.
  const probe = input.cloneNode(false) as HTMLTextAreaElement;
  probe.autofocus = false;
  probe.wrap = 'off';
  probe.value = input.value;
  probe.style.cssText = 'position:absolute; visibility:hidden; width:0; min-width:0; height:0; min-height:0; overflow:hidden';
  input.after(probe);
  const overflow = probe.scrollWidth - input.clientWidth;
  probe.remove();
  if (overflow <= 0) return;

  // Both rectangles include the camera zoom. Their ratio isolates the reading
  // scale so the additional textarea space translates to the right graph width.
  const inputScale = input.getBoundingClientRect().width / input.offsetWidth;
  const cardScale = card.getBoundingClientRect().width / width;
  // Leave room for the next few characters and for the responsive card insets.
  return Math.min(MAX_AUTO_QUESTION_WIDTH, Math.ceil(width + overflow * inputScale / cardScale + 64));
}
