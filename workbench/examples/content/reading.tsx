import { useLayoutEffect, useRef } from 'react';
import MaterialReader from '../../../src/components/MaterialReader';
import { ReadingEntry } from '../../../src/components/ReadingTools';
import { markRead, recordKey } from '../../../src/lib/reading/model';
import { readingSource } from '../../../src/lib/reading/sources';
import { useReadingGestures, useReadingMode } from '../../../src/lib/reading/use-reading';
import { useUiStore } from '../../../src/lib/ui-store';
import { useStore } from '../../../src/store';
import { entry, makeExampleGraph, nodeId, OpenChild, paragraph, plain, useNode } from './fixtures';

function ReadingExample() {
  const root = useRef<HTMLElement>(null);
  const { data } = useNode();
  const reader = useUiStore(s => s.readerNodeId);
  useReadingGestures(root, nodeId, plain.id, '[data-reading-text]', data.stepKind === 'file');
  useLayoutEffect(() => {
    const graph = makeExampleGraph();
    const material = graph.nodes.find(n => n.id === nodeId)!;
    material.data = { ...material.data, stepKind: 'file', attachments: [plain] };
    const key = recordKey(readingSource(nodeId, material.data));
    const passage = { text: paragraph, start: 0 };
    const read = markRead({}, [{ ...passage, ms: 950, kind: 'drag' }], Date.now());
    const record = markRead(read, [{ ...passage, ms: 3200, kind: 'dwell' }], Date.now());
    useStore.setState({ ...graph, readingRecords: { [key]: record } });
    return () => {
      useReadingMode.setState({ key: null });
      useUiStore.getState().setReaderNodeId(null);
    };
  }, []);
  if (data.stepKind !== 'file') return null;
  return <>
    <section ref={root} className="flex flex-col items-start gap-related text-ink text-body">
      <ReadingEntry nodeId={nodeId} data={data} />
      <p data-reading-text data-cursor="text" className="whitespace-pre-line">{plain.content}</p>
    </section>
    {reader && <MaterialReader onLocate={id => useStore.setState({ selectedNodeId: id })} />}
  </>;
}

function ReadingDetails() {
  return <OpenChild selector="[data-reading-log] > summary">
    <OpenChild selector="[data-reading-entry]"><ReadingExample /></OpenChild>
  </OpenChild>;
}

export const readingExamples = {
  ReadingEntry: entry('划读入口', '阅读与展示', '开启划读后，拖选一段文字或在句子上停留。', ReadingExample),
  ReadingHistory: entry('划读与停留统计', '阅读与展示', '搜索「树荫」，查看原文位置、划读次数和停留时间。', ReadingDetails),
  ReadingMeter: entry('划读覆盖范围', '阅读与展示', '对照划读范围和次数，重复划读同一段只增加次数。', ReadingDetails),
};
