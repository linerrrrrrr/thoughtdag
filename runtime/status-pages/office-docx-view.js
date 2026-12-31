// Run once, before revealing a fresh DOCX editor. The View controls also
// update the editor's canvas width and remain available for manual changes.
// Keep this function self-contained: Electron runs it in the service frame.
export async function initializeDocxView(doc) {
  const controls = ['left', 'right'].map(side => ({
    key: 'de-hidden-' + side + 'menu',
    slot: doc.getElementById('slot-chk-' + side + 'menu'),
  })).filter(({ slot }) => slot?.querySelector('[role="checkbox"][aria-checked="true"]'));
  if (!controls.length) return;

  // Document-ready can precede the ribbon becoming interactive. Observe
  // only the disabled inputs during startup, never the user's later edits.
  const disabled = () => controls.some(({ slot }) => slot.querySelector('input:disabled'));
  if (disabled()) await new Promise(resolve => {
    const finish = () => { observer.disconnect(); clearTimeout(timer); resolve(); };
    const observer = new MutationObserver(() => { if (!disabled()) finish(); });
    const timer = setTimeout(finish, 1000);
    for (const { slot } of controls) observer.observe(slot, { subtree: true, attributeFilter: ['disabled'] });
  });

  for (const { key, slot } of controls) {
    const toggle = slot.querySelector('[role="checkbox"][aria-checked="true"]');
    if (!toggle || slot.querySelector('input:disabled')) continue;

    // A programmatic click should not change defaults for other documents
    // sharing this editor origin. Real clicks after startup work normally.
    let previous;
    try { previous = doc.defaultView.localStorage.getItem(key); } catch { /* Storage can be disabled. */ }
    toggle.click();
    if (previous === undefined) continue;
    try {
      const storage = doc.defaultView.localStorage;
      if (previous === null) storage.removeItem(key);
      else storage.setItem(key, previous);
    } catch { /* The editor can still operate without persistent storage. */ }
  }
}
