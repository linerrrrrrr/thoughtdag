import { useLayoutEffect, useRef } from 'react';
import { X, LocateFixed, ArrowUpRight } from 'lucide-react';
import { useDismissableLayer } from '../../../src/lib/use-dismissable-layer';
import { modes, rules } from './labels.mjs';

// A PDF line break inside a paragraph should wrap to the available width.
// Only change display whitespace. The actual reference uses the original slice.
function paragraphs(excerpt, start, lines) {
  const joined = new Set(lines.filter(line => line.continues).map(line => line.start));
  return excerpt.replace(/\n/g, (breakAt, index) => joined.has(start + index + 1) ? '' : breakAt);
}

export default function Inspector({ book, items, chosen, excerpt, onJump, tab, setTab, close, floating, mode, table, check, showMode, lines }) {
  const panel = useRef(null);
  // On wide screens this is part of the comparison layout. Only the compact
  // overlay owns a temporary dismissable layer above the reader.
  useDismissableLayer({ open: floating, refs: [panel], onDismiss: close, restoreFocus: false });
  useLayoutEffect(() => {
    if (floating) panel.current?.querySelector('.cd-tabs [aria-pressed=true]')?.focus({ preventScroll: true });
  }, [floating, tab]);
  const byId = id => items.find(row => row.id === id);
  const chapter = byId(chosen.chapter);
  const peerSet = items.filter(row => chapter ? row.chapter === chapter.id : row.page === chosen.page);
  const end = items.find(row => row.mark.chapter.start === chosen.mark.chapter.end);
  const last = items.findLast(row => row.mark.chapter.start < chosen.mark.chapter.end);
  const pages = chosen.page === last?.page ? chosen.page : chosen.page + '–' + last?.page;
  const { chapters, sections, matched, total } = check;
  const suggestion = modes.find(item => item.key === check.suggestion);
  const locate = item => {
    if (table) showMode(suggestion?.key ?? 'B');
    onJump(item);
    if (floating) close();
  };
  const title = (chosen.repeated ? chosen.parent + ' · ' : '') + chosen.title;
  return <aside ref={panel} className="cd-inspector" data-floating={floating || undefined} aria-label="章节演示">
    <header><div className="cd-tabs">{['引用预览','识别依据'].map((name,i) =>
      <button key={name} type="button" aria-pressed={tab===i} onClick={()=>setTab(i)}>{name}</button>)}</div>
      <button type="button" className="cd-close" aria-label="收起面板" onClick={close}><X size={17}/></button>
    </header>
    {tab===0 ? <>
      <small>{chapter ? chapter.label + ' · 选择引用范围' : '选中的引用范围'}</small>
      <div className="cd-links">{peerSet.filter(row => row.role !== 'sub').map(row =>
        <button key={row.id} type="button" data-jump={row.id} aria-pressed={row.id===chosen.id}
          onClick={()=>onJump(row)}>{row.role==='chapter' ? (row.tag ? '整章' : '整篇') : row.label}</button>)}</div>
      {peerSet.some(row => row.role === 'sub') && <div className="cd-links cd-children">
        {peerSet.filter(row => row.role === 'sub').map(row => <button key={row.id} type="button"
          data-jump={row.id} aria-pressed={row.id===chosen.id} onClick={()=>onJump(row)}>
          {row.section}{row.tag}{row.id.endsWith('-1') ? '定义' : '多项式'}
        </button>)}
      </div>}
      <div className="cd-title" aria-live="polite">{title}</div>
      <div className="cd-stats">第 {pages} 页　·　{excerpt.replace(/\s/g,'').length} 字符</div>
      <div className="cd-excerpt" tabIndex={0} aria-label="引用原文" key={chosen.id}>{paragraphs(excerpt, chosen.mark.chapter.start, lines)}</div>
      <div className="cd-until">{end?'到「'+end.title+'」之前':'到样书末尾'}</div>
      <button className="cd-return" type="button" onClick={()=>locate(chosen)}><LocateFixed size={15}/>定位原文</button>
    </> : <>
      <small>AI 建议为预设，目录由本地程序核对</small>
      <div className="cd-counts">{chapters} {book.id==='algebra'?'个大章':'篇随笔'}　·　{sections} {book.id==='algebra'?'节':'段短记'}</div>
      <div className="cd-check">目录与正文标题相符　{matched} / {total}</div>
      {suggestion && <div className="cd-links"><button type="button" data-suggestion={suggestion.key}
        aria-pressed={mode === suggestion.key} onClick={() => showMode(suggestion.key)}>
        {mode === suggestion.key ? '正在使用建议方案' : '试用建议方案'} {suggestion.key} · {suggestion.name}
      </button></div>}
      {rules(book).map(rule => <div className="cd-rule" key={rule.title}>
        <div className="cd-title">{rule.title}</div>
        <p>{rule.note}</p>
        <div className="cd-links">{rule.links.filter(([id])=>byId(id)).map(([id,name])=>
          <button type="button" key={id} data-source={id} onClick={()=>locate(byId(id))} aria-pressed={chosen.id===id}>
            {name}<ArrowUpRight size={13} />
          </button>)}</div>
      </div>)}
    </>}
  </aside>;
}
