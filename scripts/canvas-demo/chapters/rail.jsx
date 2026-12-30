import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { groupPages, lastId, modes, overview, rowLabel } from './labels.mjs';

const columns = modes.slice(0, 4);

function Headers() {
  return <div className="cd-grid cd-head">
    {columns.map(col => <div key={col.key}>{col.key === '0' ? '现状' : <><b>{col.key}</b>{col.name}</>}</div>)}
  </div>;
}

// Below desktop width, a full PDF and four columns cannot share one row.
// Keep the same page groups as the handles and open the chosen reader in place.
export function CompactTable({ items, page, open }) {
  const groups = useMemo(() => groupPages(items), [items]);
  const current = groups.get(page)?.[0]?.chapter;
  const table = useRef(null);
  useLayoutEffect(() => {
    table.current?.querySelector('[data-now]')?.scrollIntoView({ block: 'nearest' });
  }, [groups]);
  return <div className="cd-table" ref={table} aria-label="按页对比章节标尺">
    <div className="cd-table-top"><span>点击任意一格，用对应方案查看原文</span><Headers /></div>
    {[...groups.values()].map(group => <div className="cd-grid" key={group[0].page}
      data-now={group[0].page === page || undefined} data-page={group[0].page}>
      {columns.map(col => <button type="button" key={col.key} data-reader={col.key}
        aria-label={col.name + '，第' + group[0].page + '页，' + group[0].title}
        onClick={() => open(col.key, group[0])}>
        <Cell group={group} mode={col.key} current={current} page={page} />
      </button>)}
    </div>)}
  </div>;
}

function Cell({ group, mode, current, page }) {
  const row = group[0];
  const text = rowLabel(group, mode, current);
  return <span className="cd-tag" data-role={row.role} data-key={row.id} data-column={mode}
    data-here={row.page === page || undefined} data-in={row.chapter && row.chapter === current || undefined}
    data-label={!!text || undefined}>{text || <i />}</span>;
}

function Tag({ host, group, mode, current, page }) {
  const ref = useRef(null);
  const compare = mode === overview;
  const text = rowLabel(group, mode, current);
  // Use the actual ink width. React Flow continues to measure the original
  // endpoint and receives the pointer gesture through its own hit target.
  useLayoutEffect(() => {
    const tag = ref.current;
    if (!tag) return;
    function measure() {
      const width = tag.offsetWidth + tag.offsetLeft;
      if (width > 0) host.style.setProperty('--cd-hit-end', width + 'px');
      else host.style.removeProperty('--cd-hit-end');
    }
    const observer = new ResizeObserver(measure);
    observer.observe(tag);
    measure();
    return () => { observer.disconnect(); host.style.removeProperty('--cd-hit-end'); };
  }, [host, compare, text]);
  if (!compare && !text) return <span className="cd-tick" aria-hidden="true" />;
  return <span ref={ref} className={compare ? 'cd-tick cd-grid' : 'cd-tick'}
    aria-hidden="true" data-chapter={group[0].role === 'chapter' || undefined}
    data-now={group[0].page === page || undefined}>
    {compare ? columns.map(col => <Cell key={col.key} group={group} mode={col.key} current={current} page={page} />)
      : <Cell group={group} mode={mode} current={current} page={page} />}
  </span>;
}

function sameHosts(before, next) {
  return before.length === next.length && next.every((h,i) => h.node === before[i].node && h.id === before[i].id);
}

export function Rail({ book, items, mode, page, onPick, visible }) {
  const groups = useMemo(() => groupPages(items), [items]);
  const byKey = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  const current = groups.get(page)?.[0]?.chapter;
  const [hosts, setHosts] = useState([]);
  const onSelect = useRef(onPick);
  onSelect.current = onPick;
  useEffect(() => {
    const id = book.id;
    const find = () => {
      const card = document.querySelector('.react-flow__node[data-id="' + id + '"]');
      const next = [...(card?.querySelectorAll('[data-overview-ruler-mark]') ?? [])]
        .map(node => ({ node, id: lastId(node.dataset.overviewRulerMark) }));
      setHosts(old => sameHosts(old, next) ? old : next);
    };
    function pick(event) {
      const target = event.target.closest?.('[data-ref-item],[data-overview-ruler-mark]');
      const handle = target?.dataset.pdfLayer || target?.dataset.overviewRulerMark;
      if (!handle?.startsWith('ruler/chapter/' + id + '/')) return;
      if (target.dataset.rulerStacked || target.disabled || target.dataset.rulerDragged) return;
      if (target.closest('[data-ref-menu]')?.querySelector('[data-commit-refs], [data-ref-check]:checked')) return;
      const item = byKey.get(lastId(handle));
      if (item) onSelect.current(item);
    }
    const observer = new MutationObserver(records => {
      if (records.some(r => r.type === 'attributes' || [...r.addedNodes, ...r.removedNodes].some(n =>
        n.nodeType === 1 && (n.matches('.react-flow__node,[data-overview-ruler],[data-overview-ruler-mark]') || n.querySelector('[data-overview-ruler]'))))) find();
    });
    observer.observe(document.querySelector('.react-flow__viewport') ?? document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['data-overview-ruler-mark'],
    });
    find();
    document.addEventListener('click', pick, true);
    return () => { observer.disconnect(); document.removeEventListener('click', pick, true); };
  }, [book, byKey]);
  if (mode === '0') return null;
  const rail = hosts[0]?.node.closest('[data-overview-ruler]');
  const compare = mode === overview && visible;
  return <>
    {compare && rail && createPortal(<Headers />, rail)}
    {hosts.map(({ node, id }) => {
      const item = byKey.get(id);
      if (!item) return null;
      // Picking a section may change the active handle, never its page group.
      const group = groups.get(item.page);
      return createPortal(<Tag host={node} group={group} mode={visible ? mode : 'A'}
        current={current} page={page} />, node, book.id + '-' + item.page);
    })}
  </>;
}
