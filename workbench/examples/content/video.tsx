import { useEffect, useState } from 'react';
import MaterialReader from '../../../src/components/MaterialReader';
import { VideoPreview } from '../../../src/components/VideoMaterial';
import { encodeBytes } from '../../../src/lib/attachment-vault';
import { useUiStore } from '../../../src/lib/ui-store';
import { useStore } from '../../../src/store';
import type { Attachment } from '../../../src/types';
import { entry, makeExampleGraph, nodeId, plain, useNode } from './fixtures';

async function videoClip(signal: AbortSignal): Promise<Attachment> {
  const response = await fetch('/whats-new/zoom-ladder-zh.mp4', { signal });
  if (!response.ok) throw Error(response.statusText);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { ...plain, id: 'zoom-clip', type: 'video/mp4', name: '缩放画布.mp4', size: bytes.length, content: encodeBytes(bytes),
    mediaDuration: 8.7, transcript: [
      { start: 0, end: 3, text: '缩小画布，查看节点结论。' },
      { start: 3, end: 6, text: '结论逐渐展开成短述。' },
      { start: 6, end: 8.7, text: '继续缩小，查看摘要。' },
    ] };
}

function VideoExample({ open = false }: { open?: boolean }) {
  const [error, setError] = useState('');
  const file = useNode().data.attachments[0];
  const reader = useUiStore(s => s.readerNodeId);
  useEffect(() => {
    const controller = new AbortController();
    void videoClip(controller.signal).then(clip => {
      if (controller.signal.aborted) return;
      const graph = makeExampleGraph();
      const material = graph.nodes.find(n => n.id === nodeId)!;
      material.data = { ...material.data, stepKind: 'file', attachments: [clip] };
      useStore.setState({ ...graph, readingRecords: {} });
      if (open) useUiStore.getState().setReaderNodeId(nodeId, { attachmentId: clip.id });
    }).catch(err => { if (!controller.signal.aborted) setError(String(err)); });
    return () => {
      controller.abort();
      useUiStore.getState().setReaderNodeId(null);
    };
  }, [open]);
  if (error) return <p role="alert">{error}</p>;
  if (file?.type !== 'video/mp4') return <p role="status">正在打开示例…</p>;
  return <>
    <section className="text-ink text-body" style={{ width: 'min(100%, 26rem)' }}>
      <VideoPreview nodeId={nodeId} file={file} />
    </section>
    {reader && <MaterialReader onLocate={id => useStore.setState({ selectedNodeId: id })} />}
  </>;
}

export const videoExamples = {
  VideoPreview: entry('视频节点', '阅读与展示', '点击画面，打开视频和同步文稿。', VideoExample),
  VideoMaterial: entry('视频与文稿', '阅读与展示', '点击文稿旁的时间跳转到对应片段，或搜索文稿。', () => <VideoExample open />),
};
