// A binding may live at the root, in a node's attachment directory, or in a
// folder chosen by the user. Follow its path without collapsing an open parent.
export async function revealCanvasFile(panel, relativePath) {
  const row = path => panel.locator('[data-tree-path=' + JSON.stringify(path) + ']');
  const parts = relativePath.split('/');
  for (let i = 1; i < parts.length; i++) {
    const folder = row(parts.slice(0, i).join('/'));
    if (await folder.getAttribute('aria-expanded') === 'false') await folder.click();
  }
  const file = row(relativePath);
  await file.waitFor();
  return file;
}
