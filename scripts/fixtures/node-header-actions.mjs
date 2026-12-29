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

// A reader or another file may have its own portal. Resolve the menu from
// this node's persistent button, including while the native editor is open.
export async function openDocumentMenu(card) {
  const trigger = card.locator('[data-document-more][data-node-header-menu]');
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  const id = await trigger.getAttribute('aria-controls');
  if (!id) throw new Error('The file menu has no associated trigger for ' + card);
  const menu = card.page().locator(`[data-document-actions-menu][id="${id}"]`);
  await menu.waitFor();
  return menu;
}

export async function clickDocumentAction(card, selector) {
  const menu = await openDocumentMenu(card);
  await menu.locator(selector).click();
  await menu.waitFor({ state: 'detached' });
}
