import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../../src/store';
import { revealMountedPdfHighlight } from '../../../src/lib/highlight-navigation';
import { lastId } from './labels.mjs';

// The printed page and the selected citation are independent. Scrolling
// changes the highlighted chapter without altering an explicit selection.
export function useReading(book, items, visible) {
  const anchor = items.find(item => item.id === book.start) ?? items[0];
  const [page, setPage] = useState(anchor?.page);
  const [selection, select] = useState(book.start);
  const edge = useStore(s => s.edges.findLast(e => e.source === book.id && e.data?.chapterHandle));
  const latest = useRef(edge);
  const position = useRef(null);
  const card = () => document.querySelector('.react-flow__node[data-id="' + book.id + '"]');

  // Dragging from the stacked picker creates a real edge without a click.
  // Reflect that reference while leaving the reader's scroll position intact.
  useEffect(() => {
    const before = latest.current;
    latest.current = edge;
    if (edge && edge.id !== before?.id) select(lastId(edge.data.chapterHandle));
  }, [edge]);

  useEffect(() => {
    if (!visible || !anchor) return;
    let host, raf, resize;
    const read = () => {
      if (!host?.isConnected) return;
      const bounds = host.getBoundingClientRect();
      const middle = bounds.top + bounds.height * .45;
      const pages = Array.from(host.querySelectorAll('[data-pdf-page]'));
      const sheet = pages.findLast(p => p.getBoundingClientRect().top <= middle);
      if (!sheet) return;
      position.current = host.scrollTop;
      setPage(Number(sheet.dataset.page));
    };
    const scroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(read); };
    const attach = () => {
      const viewport = card()?.querySelector('.pdf-page-viewport');
      const sheet = viewport?.querySelector('[data-pdf-page][data-page="' + anchor.page + '"]');
      if (!sheet || !viewport.clientHeight || !sheet.offsetHeight) return;
      observer.disconnect();
      host = viewport;
      if (position.current !== null) {
        host.scrollTop = position.current;
      } else {
        const box = host.getBoundingClientRect();
        host.scrollTop += (sheet.getBoundingClientRect().top - box.top) * host.offsetHeight / box.height - 7;
      }
      host.addEventListener('scroll', scroll, { passive: true });
      resize = new ResizeObserver(scroll);
      resize.observe(host);
      scroll();
    };
    const observer = new MutationObserver(attach);
    observer.observe(card() ?? document.querySelector('.react-flow__viewport') ?? document.body, { subtree: true, childList: true });
    attach();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      resize?.disconnect();
      host?.removeEventListener('scroll', scroll);
    };
  }, [visible, anchor?.page, book.id]);

  function pick(item) {
    select(item.id);
    setPage(item.page);
  }
  function jump(item) {
    const root = card();
    if (!item || !root) return;
    pick(item);
    revealMountedPdfHighlight(root, item.mark);
  }
  return { page, chosen: items.find(row => row.id === selection) ?? anchor, jump, pick };
}
