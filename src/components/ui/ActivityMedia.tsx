import { useEffect, useState } from 'react';
import { AudioLines, ChevronDown, ChevronRight, ImageOff, Images, Loader2 } from 'lucide-react';
import { isActivityAudioUrl, isActivityImageUrl } from '../../../runtime/agents/codex-tool-activity.mjs';
import { fmt, useT } from '../../i18n';
import { activityImagePath, type MediaGroup } from '../../lib/activity-media';
import { localFileRequest } from '../../lib/local-file-request';
import { basenameOf, localPathHref } from '../../lib/local-target';
import { ConversationLink } from '../ConversationLink';
import { ImageDialog } from '../QuestionAttachmentDialog';
import { AttachmentButton } from '../AttachmentMenu';

export function ActivityMedia({ group, base }: { group: MediaGroup; base?: string }) {
  const t = useT();
  const [open, setOpen] = useState(true);
  const first = group.entries[0];
  const audio = group.entries.flatMap(entry => Array.isArray(entry.audio) ? entry.audio : []);
  const count = group.role === 'audio' ? audio.length : group.images.length;
  const Icon = group.role === 'audio' ? AudioLines : Images;
  const label = group.role === 'audio' ? (count === 1 ? 'activity.returnedClip' : 'activity.returnedClips')
    : group.role === 'generate' ? (count === 1 ? 'activity.generatedImage' : 'activity.generatedImages')
    : group.role === 'view' ? (count === 1 ? 'activity.viewedImage' : 'activity.viewedImages')
    : (count === 1 ? 'activity.returnedImage' : 'activity.returnedImages');
  return <li className="activity-row activity-images" data-activity-id={first.id} data-activity-kind={first.kind}
    data-activity-status={first.status} data-activity-images={group.role === 'audio' ? undefined : group.role}>
    <div className="activity-marker"><Icon size={15} strokeWidth={1.75} aria-hidden /></div>
    <div className="min-w-0 flex-1">
      <button type="button" className="activity-item-heading" aria-expanded={open}
        onClick={event => { event.stopPropagation(); setOpen(!open); }}>
        <span>{fmt(t(label), { count })}</span>
        {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
      </button>
      {open && <>
        {group.images.length > 0 && <ImageGallery group={group} base={base} />}
        {audio.map((clip, index) => isActivityAudioUrl(clip)
          ? <audio key={index} controls preload="none" src={clip} aria-label={fmt(t('activity.audioNumber'), { number: index + 1 })}
              onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} />
          : <p key={index} className="text-control text-ink-muted">{t('activity.audioUnavailable')}</p>)}
        {group.entries.map(entry => {
          const output = entry.output && entry.output !== '[]' && entry.output !== 'Attached local image' ? entry.output : '';
          const prompt = entry.text && entry.text !== entry.images?.[0]?.path && group.role !== 'view' ? entry.text : '';
          const tool = group.role === 'result' || group.role === 'audio';
          if (!output && !prompt && !(tool && entry.details != null) && !entry.truncated) return null;
          return <details key={entry.id} className="activity-details">
            <summary>{tool && entry.title || t('activity.details')}</summary>
            {prompt && <pre tabIndex={0}>{prompt}</pre>}
            {output && <pre tabIndex={0} data-activity-output>{output}</pre>}
            {tool && entry.details != null && <pre tabIndex={0}>{JSON.stringify(entry.details, null, 2)}</pre>}
            {entry.truncated && <p className="activity-truncated">{t('activity.truncated')}</p>}
          </details>;
        })}
      </>}
    </div>
  </li>;
}

function ImageGallery({ group, base }: { group: MediaGroup; base?: string }) {
  const t = useT();
  const [selected, setSelected] = useState<number>();
  const [files, setFiles] = useState<Map<string, string | null>>(() => new Map());
  const [broken, setBroken] = useState<Set<string>>(() => new Set());
  const [host, setHost] = useState(() => window.desktopLocal);
  useEffect(() => {
    if (host) return;
    const ready = () => setHost(window.desktopLocal);
    if (window.desktopLocal) ready();
    else window.addEventListener('thoughtdag:agent-host-ready', ready, { once: true });
    return () => window.removeEventListener('thoughtdag:agent-host-ready', ready);
  }, [host]);
  const images = group.images.map((image, index) => {
    const path = activityImagePath(image?.path, image?.cwd || base);
    const name = path ? basenameOf(path) : fmt(t('activity.imageNumber'), { number: index + 1 });
    const recorded = image?.dataUrl;
    const inline = recorded && !broken.has(recorded) && isActivityImageUrl(recorded) ? recorded : undefined;
    const src = inline ?? (path && host ? files.get(path) : null);
    return { path, name, src: src && broken.has(src) ? null : src };
  });
  // Stream updates replace the surrounding timeline. Fetch only newly visible
  // native files and never initiate a remote request for a tool-supplied URL.
  const pending = images.find(image => image.src === undefined)?.path;
  useEffect(() => {
    if (!pending) return;
    let current = true;
    const load = async () => {
      if (!host?.image) return null;
      const value = await localFileRequest(() => current ? host.image(pending) : Promise.resolve(null));
      return typeof value === 'string' && /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml);base64,/i.test(value) ? value : null;
    };
    void load().catch(() => null).then(value => {
      if (current) setFiles(previous => new Map(previous).set(pending, value));
    });
    return () => { current = false; };
  }, [host, pending]);
  const active = selected === undefined ? undefined : images[selected];
  return <>
    <div className="activity-image-grid" data-single={images.length === 1 || undefined}>
      {images.map(({ name, path, src }, index) => src ? (
        <AttachmentButton key={index} file={{ name, imageUrl: src }} type="button" className="activity-image-tile" aria-label={fmt(t('activity.previewImage'), { name })}
          aria-haspopup="dialog" data-tooltip={path || name} data-cursor="zoom-in"
          onClick={event => { event.stopPropagation(); setSelected(index); }}
          onDoubleClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
          <img src={src} alt={name} loading="lazy" decoding="async" draggable={false}
            onError={() => setBroken(previous => new Set(previous).add(src))} />
        </AttachmentButton>
      ) : <div key={index} className="activity-image-tile activity-image-fallback">
        {src === undefined ? <Loader2 size={15} className="activity-spinner" aria-label={t('reader.loading')} />
          : <><ImageOff size={15} aria-hidden /><span>{t('attach.imageUnavailable')}</span></>}
        {path ? <ConversationLink href={localPathHref(path)}>{name}</ConversationLink> : <span>{name}</span>}
      </div>)}
    </div>
    {active && selected !== undefined && <ImageDialog name={active.name} imageUrl={active.src ?? undefined}
      navigation={images.length > 1 ? { index: selected, count: images.length, select: setSelected } : undefined}
      onClose={() => setSelected(undefined)}>
      {active.path && <div className="text-control text-ink-muted break-all"><ConversationLink href={localPathHref(active.path)}>{active.path}</ConversationLink></div>}
    </ImageDialog>}
  </>;
}
