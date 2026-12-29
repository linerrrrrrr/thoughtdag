import { initializePreviewStorage } from './disk-storage';
import { installPreviewTransport } from './visual-transport';
import { previewOwner } from './visual-frame';
import pdf from '../assets/canvas-example/pdf.pdf?inline';
import docx from '../assets/canvas-example/docx.pdf?inline';
import xlsx from '../assets/canvas-example/xlsx.pdf?inline';
import pptx from '../assets/canvas-example/pptx.pdf?inline';

export async function startVisualFrame(transportFiles?: Record<string, string>) {
  const owner = previewOwner();
  if (!owner) throw new Error('Missing preview window');
  if (window.desktop || window.desktopAgents || window.desktopSessions) throw new Error('Unexpected host in preview');
  initializePreviewStorage();
  // Demo hosts have already installed the transport. Product frames get
  // their own empty map, populated only when a rendition is restored.
  const files = transportFiles ?? {};
  if (!transportFiles) installPreviewTransport(files, owner.lang);
  localStorage.setItem('thoughtdag.lang', owner.lang);
  localStorage.setItem('thoughtdag.lighting', owner.theme);
  if ('scene' in owner) {
    document.documentElement.setAttribute('data-overview-preview', '');
    try {
      const { renderOverviewCanvas } = await import('../visual-entry');
      await renderOverviewCanvas(owner, files);
    } catch {
      owner.fail();
    }
    return;
  }
  for (const [key, url] of Object.entries({ pdf, docx, xlsx, pptx })) {
    files[key] = url.slice(url.indexOf(',') + 1);
  }
  localStorage.setItem('thoughtdag.paper', owner.style.paper);
  const { renderVisualCanvas } = await import('../visual-entry');
  await renderVisualCanvas(owner, files);
}
