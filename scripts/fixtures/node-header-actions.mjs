// Glyphs and read-only viewers keep their single reading action.
// Editable headers open a body portal owned by their visible trigger.
export async function openNodeAction(card, selector, keyboard = false) {
  await card.locator('[data-node-header-menu], ' + selector).first().waitFor();
  const trigger = card.locator('[data-node-header-menu]').first();
  if (!await trigger.count()) return card.locator(selector).first();
  if (await trigger.getAttribute('aria-expanded') !== 'true') {
    if (keyboard) await trigger.press('Enter');
    else await trigger.click();
  }
  const menu = trigger.locator('xpath=ancestor::body').locator('[data-node-header-overflow]');
  await menu.waitFor();
  return menu.locator(selector).first();
}

export async function clickNodeAction(card, selector) {
  await (await openNodeAction(card, selector)).click();
}

// The canvas card and its reader can both be mounted. Resolve the portal
// from the trigger in the requested header, including during live editing.
export async function openDocumentMenu(scope) {
  const trigger = scope.locator('[data-document-more]');
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  const id = await trigger.getAttribute('aria-controls');
  if (!id) throw new Error('The file menu has no associated trigger for ' + scope);
  const menu = scope.page().locator(`[data-document-actions-menu][id="${id}"]`);
  await menu.waitFor();
  return menu;
}

export async function clickDocumentAction(scope, selector) {
  const menu = await openDocumentMenu(scope);
  await menu.locator(selector).click();
  await menu.waitFor({ state: 'detached' });
}
