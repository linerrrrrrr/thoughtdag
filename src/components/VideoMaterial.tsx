import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Captions, Film, Pause, Play, Search } from 'lucide-react';
import { useT } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { Attachment } from '../types';
import { condenseGuard } from '../lib/condense-guard';
import { useReadingGestures } from '../lib/reading/use-reading';
import { confirmDialog, useUiStore } from '../lib/ui-store';
import { parseSubtitles, timeLabel } from '../lib/video';
import { videoBlob } from '../lib/video-storage';
import { isViewerMode } from '../lib/viewer-mode';
import './VideoMaterial.css';

interface VideoProps { nodeId: string; file: Attachment; jump?: { videoTime?: number } | null }

export function VideoPreview({ nodeId, file }: VideoProps) {
  const t = useT();
  return <div className="video-preview" data-video-node={file.id}>
    <button data-type-surface="material-control" data-node-control type="button" className="video-open" data-video-open aria-label={t('video.open')}
      onClick={e => { e.stopPropagation(); useUiStore.getState().setReaderNodeId(nodeId, { attachmentId: file.id }); }}>
      {file.thumbnailUrl?.startsWith('data:image/') ? <img src={file.thumbnailUrl} alt="" /> : <Film size={42} strokeWidth={1.5} />}
      <span className="video-play"><Play size={19} fill="currentColor" /></span>
      {!!file.mediaDuration && <span className="video-play-time text-meta">{timeLabel(file.mediaDuration)}</span>}
    </button>
    {!!file.transcript?.length && <span data-type-surface="material-control" data-node-control className="flex items-center gap-related text-meta text-ink-muted">
      <Captions size={15} />{t('video.transcript')}
    </span>}
    <p className="text-control text-ink-muted line-clamp-2">{file.transcript?.[0]?.text || t('video.blank')}</p>
  </div>;
}

function cueAt(cues: NonNullable<Attachment['transcript']>, time: number) {
  let a = 0, b = cues.length;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (cues[mid].start <= time) a = mid + 1;
    else b = mid;
  }
  return Math.max(0, a - 1);
}

function saveTranscript(nodeId: string, file: Attachment, transcript: NonNullable<Attachment['transcript']>) {
  if (isViewerMode || useProjects.getState().switching || condenseGuard()) return false;
  const state = useStore.getState();
  const live = state.nodes.find(n => n.id === nodeId)?.data.attachments?.find(a => a.id === file.id);
  if (!live || live.transcript !== file.transcript || live.mediaRevision !== file.mediaRevision
    || live.contentVaultId !== file.contentVaultId || live.videoChunks !== file.videoChunks || live.content !== file.content) return false;
  const extractedText = transcript.map(c => '[' + timeLabel(c.start) + '] ' + c.text).join('\n');
  state.pushHistory();
  state.setAttachmentData(nodeId, file.id, { transcript, extractedText, extractedBy: 'subtitles' });
  state.pushHistory();
  return true;
}

export default function VideoMaterial({ nodeId, file, jump }: VideoProps) {
  const t = useT();
  const node = useRef<HTMLVideoElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const project = useProjects(s => s.activeId);
  const [error, setError] = useState('');
  const [time, setTime] = useState(0);
  const [follow, setFollow] = useState(true);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(60);
  const [search, setSearch] = useState('');
  const cues = file.transcript;
  const current = cues && cueAt(cues, time);
  const available = useMemo(() => (cues ?? []).map((cue, i) => ({ cue, i }))
    .filter(row => !search.trim() || row.cue.text.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [search, cues]);
  useReadingGestures(list, nodeId, file.id, '[data-reading-text]', !!cues?.length);

  // Editing the transcript must not reload the video or reset the playhead.
  const load = useEffectEvent(() => videoBlob(file));
  const failed = useEffectEvent(() => setError(t('video.failed')));
  useEffect(() => {
    const player = node.current;
    if (!player) return;
    let live = true;
    let url = '';
    void load().then(value => {
      if (!live) return;
      url = URL.createObjectURL(value);
      player.src = url;
    }, () => { if (live) failed(); });
    return () => {
      live = false;
      player.pause();
      player.removeAttribute('src');
      player.load();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file.id, file.mediaRevision, file.contentVaultId, file.videoChunks, file.content]);

  useEffect(() => {
    const player = node.current;
    const seconds = jump?.videoTime;
    if (!player || seconds === undefined) return;
    const seek = () => {
      player.currentTime = Math.min(seconds, player.duration);
      setSearch('');
      setFollow(true);
    };
    if (player.readyState) seek();
    else player.addEventListener('loadedmetadata', seek, { once: true });
    return () => player.removeEventListener('loadedmetadata', seek);
  }, [jump]);

  if (follow && !search && current !== undefined && (current < start || current >= end)) {
    setStart(Math.max(0, current - 20));
    setEnd(current + 60);
  }
  useEffect(() => {
    if (!follow || current === undefined || search) return;
    const el = list.current?.querySelector<HTMLElement>('[data-cue-current]');
    if (el && list.current) {
      const box = el.getBoundingClientRect(), container = list.current.getBoundingClientRect();
      if (container.height && (box.top < container.top || box.bottom > container.bottom)) {
        const delta = box.top + box.height / 2 - container.top - container.height / 2;
        list.current.scrollTop += delta * list.current.offsetHeight / container.height;
      }
    }
  }, [start, end, search, current, follow]);

  const subtitles = async (attachment: File) => {
    if (cues?.length && !await confirmDialog({ title: t('video.replaceTranscript'),
      message: t('video.replaceHint'), confirmLabel: t('video.replaceTranscript') })) return;
    try {
      const output = parseSubtitles(await attachment.text(), node.current?.duration || undefined);
      if (project !== useProjects.getState().activeId || !node.current) return;
      if (!saveTranscript(nodeId, file, output)) return setError(t('video.changed'));
      setError('');
      setSearch('');
      setFollow(true);
    } catch { setError(t('video.subtitleFailed')); }
  };
  return <div className="video-reader" data-video-reader={file.id}>
    <video controls playsInline ref={node} preload="metadata" aria-label={file.name}
      onTimeUpdate={e => setTime(e.currentTarget.currentTime)} onError={e => {
        if (e.currentTarget.hasAttribute('src')) setError(t('video.failed'));
      }} />
    <div className="video-controls">
      <div data-action-group="tool" className="justify-between">
        <h3 className="text-title">{t('video.transcript')}</h3>
        {!isViewerMode && <>
          <button type="button" data-button="quiet" data-video-subtitles onClick={() => input.current?.click()}>
            <Captions size={15} />{t(cues?.length ? 'video.replaceTranscript' : 'video.subtitle')}</button>
          <input type="file" ref={input} className="hidden" accept=".vtt,.srt" onChange={e => {
            const selected = e.target.files?.[0]; e.target.value = '';
            if (selected) void subtitles(selected);
          }} />
        </>}
      </div>
      {!cues?.length && !isViewerMode && <p className="text-control text-ink-muted">{t('video.blank')}</p>}
      {error && <p className="text-control text-danger" role="alert">{error}</p>}
      {!!cues?.length && <div data-action-group="tool">
        <label data-editor-frame="field" className="video-search"><Search size={15} /><input data-editor="embedded" type="search" value={search}
          onChange={e => { setStart(0); setEnd(60); setSearch(e.target.value); }} placeholder={t('video.search')} aria-label={t('video.search')} /></label>
        <button type="button" data-button="quiet" aria-pressed={follow && !search} onClick={() => { setFollow(!follow || !!search); setSearch(''); }}>
          {follow && !search ? <Pause size={14} /> : <Play size={14} />}{t(follow && !search ? 'video.follow' : 'video.jumpBack')}</button>
      </div>}
    </div>
    <div className="video-cues nowheel" data-video-cues ref={list} onWheel={() => setFollow(false)} onTouchMove={() => setFollow(false)}>
      {start > 0 && <button type="button" data-button="quiet" onClick={() => setStart(Math.max(0, start - 60))}>{t('video.earlier')}</button>}
      {available.slice(start, end).map(({ cue, i }) => (
        <div key={i} className="video-cue" data-cue={i} data-cue-current={current === i || undefined}>
          <button type="button" className="video-timestamp text-meta" data-video-seek={cue.start} onClick={() => {
            if (node.current) node.current.currentTime = cue.start;
            setTime(cue.start);
          }}>{timeLabel(cue.start)}</button>
          <p className="text-body" data-reading-text data-cursor="text">{cue.text}</p>
        </div>
      ))}
      {end < available.length && <button type="button" data-button="quiet" onClick={() => setEnd(end + 60)}>{t('video.more')}</button>}
      {!!cues?.length && !available.length && <p className="text-control text-ink-muted">{t('video.noMatch')}</p>}
    </div>
  </div>;
}
