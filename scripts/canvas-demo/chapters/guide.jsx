import { useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../../../src/store';
import { overviewRulerMarks, rulerChapterExcerpt } from '../../../src/lib/overview-ruler';
import { chapterNumbers } from '../../../src/lib/ruler-glyph';
import { cameraStore } from './camera';
import { checkOutline, describe, lastId, overview } from './labels.mjs';
import { useReading } from './reading';
import { Rail, CompactTable } from './rail';
import Inspector from './inspector';
import shellStyles from './shell.css?inline';
import './guide.css';

const shell = window.parent.document;
const descriptions = {
  0: '按最外层标题依次编号，下面的章和节都显示为短线。',
  A: '只标大章。点「C」选择整章、C1 或小节。',
  B: '滚动正文展开当前章。点「C · C1」分别引用整章或一节。',
  C: '用短标题浏览全书。点击定位，拖到空白处引用。',
  [overview]: '每行对齐同一页。点击任一列定位，切换上方方案单独试用。',
};
const literary = {
  A: '只标篇名。点「河弯」选择整篇或第一段。',
  B: '滚动展开当前篇的段落。点篇名选择整篇或第一段。',
  C: '用标题找段落。比较「春雨 · 桥下」和「河弯 · 桥下」。',
};

function Book({ book, visible, mode, tab, setTab, show, floating, close, compact, showMode }) {
  const data = useStore(s => s.nodes.find(n => n.id === book.id)?.data);
  const items = useMemo(() => {
    if (!data) return [];
    const marks = overviewRulerMarks(data);
    const numbers = chapterNumbers(marks);
    const byId = new Map(marks.filter(m => m.chapter).map(m => [lastId(m.id), m]));
    return describe(book).flatMap(row => {
      const mark = byId.get(row.id);
      return mark ? [{ ...row, mark, original: numbers.get(mark.id) }] : [];
    });
  }, [book, data]);
  const { page, chosen, jump, pick } = useReading(book, items, visible);
  const body = data?.attachments?.[0]?.readingStructure?.body ?? '';
  const check = useMemo(() => checkOutline(items, body), [items, body]);
  if (!chosen) return null;
  const table = compact && mode === overview && visible;
  return <>
    <Rail book={book} visible={visible} items={items} mode={table ? 'B' : mode} page={page} onPick={pick} />
    {table && <CompactTable items={items} page={page} open={(key, item) => { showMode(key); jump(item); }} />}
    {visible && show && <Inspector book={book} items={items} chosen={chosen} tab={tab} setTab={setTab}
      mode={mode} table={table} check={check} showMode={showMode} lines={data.attachments[0].readingStructure.lines}
      excerpt={rulerChapterExcerpt(data, chosen.mark.id) ?? ''} close={close} floating={floating} onJump={jump} />}
  </>;
}

function Guide({ books, controller }) {
  const { useView } = controller;
  const { mode, active, panel, tab, narrow, compact } = useView();
  const edges = useStore(s => s.edges);
  const citations = edges.filter(edge => edge.source === active && edge.data?.chapterHandle);
  const [dock] = useState(() => shell.createElement('div'));
  const [routed, setRouted] = useState(false);
  const floating = narrow || mode === overview;
  const show = panel === 'open' || (panel === 'auto' && !floating);
  const ready = active !== null;
  const setTab = value => useView.setState({ tab: value, panel: 'open' });
  const close = () => useView.setState({ panel: 'closed' });

  useLayoutEffect(() => {
    if (!ready) return;
    dock.className = 'cd-dock';
    shell.querySelector('nav').append(dock);
    controller.route();
    setRouted(true);
    window.addEventListener('resize', controller.resize);
    window.parent.addEventListener('hashchange', controller.route);
    return () => {
      dock.remove();
      window.removeEventListener('resize', controller.resize);
      window.parent.removeEventListener('hashchange', controller.route);
    };
  }, [ready, controller, dock]);
  useLayoutEffect(() => {
    document.documentElement.dataset.chapterMode = mode;
    if (routed) controller.saveView(mode, active);
    return () => { delete document.documentElement.dataset.chapterMode; };
  }, [controller, mode, active, routed]);
  const showEdges = () => {
    useStore.getState().setSelectedNodeId(null);
    controller.showEdges(citations);
  };
  return <>
    {createPortal(<>
      <style>{shellStyles}</style>
      <span className="cd-hint">{active === 'essays' && literary[mode] || descriptions[mode]}</span>
      <div className="cd-actions">
        {citations.length && !(mode === overview && compact)
          ? <button type="button" onClick={showEdges}>查看连线</button>
          : <span className="cd-example">样书演示 · 未连接模型</span>}
        {['引用预览', 'AI 识别依据'].map((title, i) => <button type="button" key={title}
          aria-pressed={show && tab === i} onClick={() => show && tab === i ? close() : setTab(i)}>{title}</button>)}
      </div>
    </>, dock)}
    {books.map(book => <Book key={book.id} book={book} visible={active === book.id} mode={mode} tab={tab}
      setTab={setTab} show={show} floating={floating} close={close} compact={compact} showMode={controller.showMode} />)}
  </>;
}

export function chapterGuide(books) {
  const controller = cameraStore(books);
  return { controls: controller.controls, View: () => <Guide books={books} controller={controller} /> };
}
