import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Folder, LockKeyhole, PanelsTopLeft, Plus, Trash2 } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { addAgentDirectory, agentDirectories, removeAgentDirectory } from '../../lib/agents/canvas-settings';
import { ensureCanvasWorkspace } from '../../lib/canvas-workspace';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { confirmDialog, toast, useUiStore } from '../../lib/ui-store';
import type { ProjectMeta } from '../../store/projects';
import { isImeComposing } from '../../utils';

/** Prefer complete folder names. Drop middle segments before shortening the final name. */
function fitPath(path: string, fits: (value: string) => boolean) {
  if (fits(path)) return path;
  const root = path.match(/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]|\/)/i)?.[0] ?? '';
  const slash = root.at(-1) || '/';
  const parts = path.slice(root.length).split(/[\\/]/).filter(Boolean);
  const tail = parts.pop() ?? '';
  const prefix = root + '…' + slash;
  let result = prefix + tail;
  if (parts.length && fits(result)) {
    const first = root + parts[0] + slash + '…' + slash;
    for (let i = parts.length; i > 1; i--) {
      const candidate = first + [...parts.slice(i), tail].join(slash);
      if (!fits(candidate)) break;
      result = candidate;
    }
    return result;
  }
  const chars = Array.from(tail || path);
  const head = fits(root + '…') && tail ? root : '';
  let low = 0, high = chars.length;
  while (low < high) {
    const count = Math.ceil((low + high) / 2);
    if (fits(head + '…' + chars.slice(-count).join(''))) low = count;
    else high = count - 1;
  }
  return head + '…' + chars.slice(chars.length - low).join('');
}

function DirectoryPath({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [display, setDisplay] = useState(path);
  useLayoutEffect(() => {
    const element = ref.current!;
    const probe = document.createElement('span');
    probe.className = 'absolute invisible whitespace-nowrap';
    const update = () => {
      const width = element.getBoundingClientRect().width;
      element.append(probe);
      const next = fitPath(path, value => {
        probe.textContent = value;
        return probe.getBoundingClientRect().width <= width;
      });
      probe.remove();
      setDisplay(next);
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    document.fonts.addEventListener('loadingdone', update);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', update);
    };
  }, [path]);
  return <span ref={ref} className="agent-directory-path truncate select-text" dir="ltr"
    data-agent-cwd-path data-cursor="text" data-tooltip={display === path ? undefined : path}
    tabIndex={display === path ? undefined : 0} aria-label={display === path ? undefined : path}>{display}</span>;
}

export default function AgentCwdChip({ canvas }: { canvas: ProjectMeta }) {
  const t = useT();
  const headingId = useId();
  const [workspace, setWorkspace] = useState<string | null>();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const draftKey = 'agent-folder:' + canvas.id;
  const input = useUiStore(state => state.drafts[draftKey] ?? '');
  const setDraft = useUiStore(state => state.setDraft);
  const trigger = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const canAdd = !!workspace && window.desktopAgents?.capabilities?.additionalDirectories !== false;
  useEffect(() => {
    let active = true;
    void ensureCanvasWorkspace(canvas.id).catch(() => null).then(path => { if (active) setWorkspace(path); });
    return () => { active = false; };
  }, [canvas.id, canvas.name]);
  useDismissableLayer({
    open: editing, refs: [trigger, form], restoreFocusRef: trigger,
    onDismiss: () => setEditing(false),
  });

  const add = async (path: string) => {
    if (pending || !canAdd) return;
    setPending(true);
    try {
      const result = await addAgentDirectory(canvas.id, path);
      if (result === 'added') {
        setEditing(false);
        setDraft(draftKey, '');
        trigger.current?.focus({ preventScroll: true });
      } else {
        toast('error', t(result === 'duplicate' ? 'agent.cwdDuplicate' : result === 'invalid' ? 'agent.cwdInvalid' : 'agent.cwdUnavailable'));
      }
    } catch {
      toast('error', t('storage.writeFailed'));
    } finally {
      setPending(false);
    }
  };
  const pick = async () => {
    const bridge = window.desktopAgents;
    if (bridge?.capabilities?.nativePicker) {
      try {
        const path = await bridge.pickCwd();
        if (path) return add(path);
        if (bridge.capabilities.nativePicker) return;
      } catch { /* A host without a picker can still accept a pasted path. */ }
    }
    setEditing(!editing);
  };
  const remove = async (path: string) => {
    if (!await confirmDialog({
      title: t('agent.cwdRemoveTitle'), message: fmt(t('agent.cwdRemoveHint'), { path }),
      danger: true, confirmLabel: t('agent.cwdRemove'),
    })) return;
    try { await removeAgentDirectory(canvas.id, path); }
    catch { toast('error', t('storage.writeFailed')); }
  };

  return <section className="agent-group" aria-labelledby={headingId}>
    <header className="agent-group-heading">
      <div className="agent-heading-copy">
        <h4 id={headingId} className="text-title font-semibold">{t('agent.cwd')}</h4>
        <span className="text-meta text-ink-muted">{t('agent.cwdShared')}</span>
      </div>
      <button ref={trigger} type="button" className="agent-inline-action text-accent" data-agent-cwd-add
        disabled={!canAdd || pending} onClick={() => void pick()}>
        <Plus size={16} aria-hidden="true" />{t('agent.cwdAdd')}
      </button>
    </header>
    <div className="agent-row agent-directory" data-agent-cwd="workspace">
      <span className="agent-tile agent-canvas-tile"><PanelsTopLeft size={18} aria-label={t('agent.cwdWorkspace')} /></span>
      {workspace ? <DirectoryPath path={workspace} /> : <span role="status" className="text-ink-muted">
        {t(workspace === undefined ? 'agent.cwdLoading' : 'agent.cwdUnavailable')}
      </span>}
      <span className="agent-fixed text-meta text-ink-muted" data-agent-cwd-fixed>
        <LockKeyhole size={12} aria-hidden="true" />{t('agent.cwdFixed')}
      </span>
    </div>
    {agentDirectories(canvas, workspace).map(path => <div key={path} className="agent-row agent-directory" data-agent-cwd="extra">
      <span className="agent-tile"><Folder size={18} aria-hidden="true" /></span>
      <DirectoryPath path={path} />
      <button type="button" className="agent-remove-directory" aria-label={fmt(t('agent.cwdRemovePath'), { path })}
        data-tooltip={t('agent.cwdRemove')} data-agent-cwd-remove onClick={() => void remove(path)}>
        <Trash2 size={16} aria-hidden="true" />
      </button>
    </div>)}
    {editing && <div className="agent-row agent-directory-form" ref={form} data-agent-cwd-form>
      <input autoFocus className="min-w-0 bg-wash border border-line rounded-control px-2 py-1"
        value={input} aria-label={t('agent.cwdAdd')} placeholder={t('agent.cwdType')} dir="ltr" data-agent-cwd-input
        onChange={event => setDraft(draftKey, event.target.value, true)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || isImeComposing(event)) return;
          event.preventDefault();
          void add(input);
        }} />
      <div className="flex gap-3 justify-end">
        <button type="button" className="text-ink-muted" onClick={() => { setEditing(false); setDraft(draftKey, ''); }}>{t('common.cancel')}</button>
        <button type="button" className="settings-add-button" disabled={!input.trim() || pending}
          data-agent-cwd-submit onClick={() => void add(input)}>{t('agent.cwdAdd')}</button>
      </div>
    </div>}
  </section>;
}
