import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileDown, ExternalLink, Loader2, RefreshCw, Sparkles, Tags } from 'lucide-react';
import { contextSignal, usesMemory, usesRecall } from '../../lib/context-policy';
import { useUiStore, toast } from '../../lib/ui-store';
import { inVisualFrame } from '../../lib/visual-frame';
import { useInlineEditDismiss } from '../../lib/use-inline-edit-dismiss';
import { whyBridge, hasWhy } from '../../lib/why-bridge';
import { docLines, lineNote, setDocText, migrateLegacyMemories, removeInbox, type ProfileKind, type LineNote } from '../../lib/profile';
import { buildDossier, updateDossier, rebuildDossier, editDossierSection, dossierEmpty, SECTION_ORDER, SECTION_KEY, AUTO_MERGE_PENDING, type DossierSection } from '../../lib/dossier';
import { openWhyLink, sourceName } from '../../lib/source-navigation';
import { downloadFile } from '../../lib/export';
import AgentMemoryFiles from './AgentMemoryFiles';
import TopicsPanel from './TopicsPanel';
import RecallResults from './RecallResults';
import SettingsHelp from './SettingsHelp';
import { useT, fmt } from '../../i18n';

// The memory page: settings, you, projects, sources. "You" is two
// documents (preferences, identity); "projects" is one dossier per topic,
// built from the labelled conversations and updated as they grow; the
// inbox holds project facts no topic claimed; sources are the read-only
// materials (the index, other agents' memory files). Search sits above
// everything and answers over all of it.

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const day = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : '');
const sourceBadgeClass = 'inline-flex max-w-full items-center gap-0.5 font-mono text-control text-ink-faint border border-line rounded-tag px-1 [overflow-wrap:anywhere]';
const autoMerged = new Set<string>();
const EVIDENCE_KEY = { stated: 'mp.evidenceStated', inferred: 'mp.evidenceInferred', manual: 'mp.evidenceManual', folded: 'mp.evidenceFolded' } as const satisfies Record<LineNote['evidence'], string>;

function Toggle({ on, onChange, testId, labelledBy, describedBy, disabled }: {
  disabled?: boolean; on: boolean; onChange: (v: boolean) => void; testId: string; labelledBy: string; describedBy: string;
}) {
  return (
    <button type="button" role="switch" disabled={disabled} aria-labelledby={labelledBy} aria-describedby={describedBy} aria-checked={on} onClick={() => onChange(!on)} className={`relative w-9 h-5 rounded-control transition-colors shrink-0 disabled:opacity-50 ${on ? 'bg-accent' : 'bg-line-strong'}`} data-mp-toggle={testId}>
      <span className={`absolute top-0.5 left-0.5 w-4 h-4 shape-circle bg-white transition-transform ${on ? 'translate-x-4' : ''}`} />
    </button>
  );
}

function Fold({ label, detail, help, open, onToggle, children, testId }: {
  label: string; detail: string; help?: React.ReactNode; open: boolean;
  onToggle: () => void; children: React.ReactNode; testId: 'inbox' | 'sources';
}) {
  const Arrow = open ? ChevronDown : ChevronRight;
  return (
    <div className="flex flex-col gap-related mt-related" data-mp-fold={testId}>
      <div className="flex items-center gap-control-gap">
        <button type="button" aria-expanded={open} onClick={onToggle}
          className="flex min-h-control-size items-center gap-related text-left text-control font-semibold text-ink hover:text-accent-strong">
          <Arrow size={13} strokeWidth={1.75} className="shrink-0 text-ink-faint" aria-hidden="true" />
          <span>{label}</span>
          <span className="text-meta font-normal text-ink-faint whitespace-nowrap">{detail}</span>
        </button>
        {help}
      </div>
      {open && children}
    </div>
  );
}

// ── you: one document ──
function ProfileDrawer({ kind, onClose }: { kind: ProfileKind; onClose: () => void }) {
  const t = useT();
  const doc = useUiStore((s) => s.profile[kind]);
  const draftKey = `memory-profile-edit:${kind}`;
  const [text, setText] = useState(() => useUiStore.getState().drafts[draftKey] ?? docLines(doc).join('\n'));
  const [editing, setEditing] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const cancel = () => { useUiStore.getState().setDraft(draftKey, ''); setEditing(false); };
  const { onBlur } = useInlineEditDismiss({ active: editing, ref: editorRef, onOutside: () => setEditing(false), onCancel: cancel });
  const lines = docLines(doc);
  return (
    <div className="border border-line rounded-content bg-surface px-4 py-3 mt-3" data-mp-profile-drawer={kind}>
      <div className="flex items-baseline gap-3 flex-wrap mb-2">
        <span className="text-title font-semibold text-ink">{t(kind === 'preferences' ? 'mp.preferences' : 'mp.identity')}</span>
        {doc.updatedAt && <span className="text-meta text-ink-faint">{fmt(t('mp.updatedAt'), { d: day(doc.updatedAt) })}</span>}
        <span className="flex-1" />
        {!editing && <button onClick={() => { setText(useUiStore.getState().drafts[draftKey] ?? lines.join('\n')); setEditing(true); }} className="text-control px-2.5 py-1 rounded-control border border-line hover:bg-wash" data-mp-profile-edit>{t('mp.edit')}</button>}
        {lines.length > 0 && <button onClick={() => downloadFile(`thoughtdag-${kind}.json`, JSON.stringify({ kind, lines, notes: doc.notes ?? [], updatedAt: doc.updatedAt, changelog: doc.changelog }, null, 2), 'application/json')} className="text-control px-2 py-1 rounded-control text-ink-faint hover:text-ink flex items-center gap-1"><FileDown size={12} strokeWidth={1.75} /> {t('mp.export')}</button>}
        <button onClick={onClose} className="text-control px-2 py-1 rounded-control text-ink-muted hover:bg-wash">{t('common.close')}</button>
      </div>
      {editing ? (
        <div ref={editorRef} onBlur={onBlur}>
          <textarea data-editor="body" data-editor-border="line" aria-label={t(kind === 'preferences' ? 'mp.preferences' : 'mp.identity')} autoFocus value={text} onChange={(e) => { setText(e.target.value); useUiStore.getState().setDraft(draftKey, e.target.value, true); }} rows={Math.max(4, text.split('\n').length + 1)} className="w-full resize-y" data-mp-profile-text />
          <p className="editor-hint mt-1">{t('mp.docHint')}</p>
          <div className="editor-actions justify-end mt-2">
            <button onClick={cancel} data-editor-action="cancel">{t('common.cancel')}</button>
            <button onClick={() => { setDocText(kind, text, t('mp.editedNote')); useUiStore.getState().setDraft(draftKey, ''); setEditing(false); }} data-editor-action="save" data-mp-profile-save>{t('mp.save')}</button>
          </div>
        </div>
      ) : lines.length === 0 ? (
        <p className="text-control text-ink-faint italic">{t('mp.docEmpty')}</p>
      ) : (
        <ul className="text-body text-ink list-disc pl-5 max-w-[68ch]" data-mp-profile-lines>
          {lines.map((l, i) => {
            // each line names where it came from, like a dossier sentence names its sources
            const n = lineNote(doc, l);
            return (
              <li key={i}>
                <span>{l}</span>
                {n && <span className="ml-1.5 align-baseline inline-flex font-mono text-meta text-ink-faint border border-line rounded-tag px-1 whitespace-nowrap"  data-mp-line-note={n.evidence}>{[n.from, day(n.at), t(EVIDENCE_KEY[n.evidence])].filter(Boolean).join(' · ')}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {doc.changelog.length > 0 && (
        <div className="mt-3 pt-2 border-t border-dashed border-line-strong text-control text-ink-muted space-y-0.5">
          <div className="text-ink-faint">{t('mp.changelog')}</div>
          {doc.changelog.slice(-6).reverse().map((c, i) => <div key={i}><span className="font-mono text-ink mr-2">{day(c.at)}</span>{c.note}</div>)}
        </div>
      )}
    </div>
  );
}

// ── projects: one dossier ──
function DossierDrawer({ topicId, name, onClose, onChanged, onOpened }: { topicId: string; name: string; onClose: () => void; onChanged: () => void; onOpened?: () => void }) {
  const t = useT();
  const [d, setD] = useState<WhyDossier | null | undefined>(undefined);
  const [busy, setBusy] = useState<'build' | 'update' | 'rebuild' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editSec, setEditSec] = useState<DossierSection | null>(null);
  const [editText, setEditText] = useState('');
  const [saving, setSaving] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const sectionDraftKey = (sec: DossierSection) => `memory-dossier-edit:${topicId}:${sec}`;
  const startEdit = (sec: DossierSection, text: string) => {
    setEditText(useUiStore.getState().drafts[sectionDraftKey(sec)] ?? text);
    setEditSec(sec);
  };
  const cancelEdit = () => {
    if (editSec) useUiStore.getState().setDraft(sectionDraftKey(editSec), '');
    setEditSec(null);
  };
  const { onBlur: onEditBlur } = useInlineEditDismiss({ active: editSec !== null, ref: editorRef, onOutside: () => setEditSec(null), onCancel: cancelEdit });
  const [summary, setSummary] = useState<WhyDossierSummary | null>(null);
  const load = useCallback(async () => {
    const b = whyBridge(); if (!b) return;
    try { const [dd, all] = await Promise.all([b.dossier(topicId), b.dossiers()]); setD(dd); setSummary(all.find((x) => x.topicId === topicId) ?? null); } catch (e) { setError(msg(e)); }
  }, [topicId]);
  useEffect(() => { void load(); }, [load]);
  const run = async (what: 'build' | 'update' | 'rebuild') => {
    setBusy(what); setError(null);
    try {
      const next = what === 'build' ? await buildDossier(topicId) : what === 'update' ? await updateDossier(topicId) : await rebuildDossier(topicId);
      setD(next); await load(); onChanged();
    } catch (e) { setError(msg(e)); } finally { setBusy(null); }
  };
  const saveSection = async () => {
    if (!editSec || saving) return;
    const sec = editSec;
    const key = sectionDraftKey(sec);
    const savedText = editText;
    setSaving(true);
    try {
      const next = await editDossierSection(topicId, sec, savedText.split('\n'));
      setD(next);
      if (useUiStore.getState().drafts[key] === savedText || useUiStore.getState().drafts[key] === undefined) {
        useUiStore.getState().setDraft(key, '');
        setEditSec((current) => current === sec ? null : current);
      }
      onChanged();
    } catch (e) { setError(msg(e)); } finally { setSaving(false); }
  };
  const openSource = async (key: string) => {
    const s = d?.sources[key]; if (!s || s.kind !== 'turn') return;
    if (await openWhyLink(s.open, s)) onOpened?.();
  };
  const built = !!d?.builtAt && !dossierEmpty(d);
  return (
    <div className="border border-line rounded-content bg-surface px-4 py-3 mt-3" data-mp-dossier={topicId}>
      <div className="flex items-baseline gap-3 flex-wrap mb-2">
        <span className="text-title font-semibold text-ink">{name}</span>
        <span className="text-meta text-ink-faint">{built ? `${fmt(t('mp.fromTurns'), { n: d!.covered.length })} · ${fmt(t('mp.updatedAt'), { d: day(d!.updatedAt) })}` : t('mp.notBuilt')}</span>
        <span className="flex-1" />
        {busy ? (
          <span className="text-control text-accent flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> {t('mp.building')}</span>
        ) : (
          <>
            {built
              ? <button onClick={() => void run('update')} disabled={!summary || (summary.newTurns === 0 && summary.pending === 0)} data-button="primary" data-mp-dossier-update><RefreshCw size={12} strokeWidth={1.75} /> {summary?.newTurns ? fmt(t('mp.updateN'), { n: summary.newTurns }) : t('mp.update')}</button>
              : <button onClick={() => void run('build')} data-button="primary" data-mp-dossier-build><Sparkles size={12} strokeWidth={1.75} /> {t('mp.build')}</button>}
            {built && <button onClick={() => void run('rebuild')} className="text-control px-2.5 py-1 rounded-control text-ink-muted hover:bg-wash">{t('mp.rebuild')}</button>}
          </>
        )}
        <button onClick={onClose} className="text-control px-2 py-1 rounded-control text-ink-muted hover:bg-wash">{t('common.close')}</button>
      </div>
      {error && <p className="editor-error mb-2" data-mp-dossier-error>{error}</p>}
      {d === undefined ? <Loader2 size={14} className="animate-spin text-ink-faint" /> : (
        <div className="grid gap-3 max-w-[72ch]">
          {SECTION_ORDER.map((sec) => {
            const lines = d?.sections[sec] ?? [];
            if (!lines.length && built && editSec !== sec) return (
              <div key={sec}>
                <div data-action-scope className="text-control font-semibold text-ink-faint tracking-wide flex items-center gap-2">
                  {t(SECTION_KEY[sec])}
                  <button data-reveal-action onClick={() => startEdit(sec, '')} className="text-accent font-normal">{t('mp.edit')}</button>
                </div>
                <p className="text-control text-ink-faint italic">—</p>
              </div>
            );
            if (!lines.length && !built) return null;
            return (
              <div key={sec} data-mp-dossier-section={sec}>
                <div data-action-scope className="text-control font-semibold text-ink-faint tracking-wide flex items-center gap-2">{t(SECTION_KEY[sec])}
                  {editSec !== sec && <button data-reveal-action onClick={() => startEdit(sec, lines.map((l) => l.text).join('\n'))} className="text-accent font-normal">{t('mp.edit')}</button>}
                </div>
                {editSec === sec ? (
                  <div ref={editorRef} onBlur={onEditBlur}>
                    <textarea data-editor="body" data-editor-border="line" aria-label={t(SECTION_KEY[sec])} autoFocus value={editText} onChange={(e) => { setEditText(e.target.value); useUiStore.getState().setDraft(sectionDraftKey(sec), e.target.value, true); }} rows={Math.max(3, editText.split('\n').length + 1)} className="w-full resize-y" />
                    <div className="editor-actions justify-end mt-1"><button onClick={cancelEdit} data-editor-action="cancel">{t('common.cancel')}</button><button onClick={() => void saveSection()} disabled={saving} data-editor-action="save">{t('mp.save')}</button></div>
                  </div>
                ) : (
                  <ul className="text-body text-ink space-y-0.5">
                    {lines.map((s, i) => (
                      <li key={i} className="flex flex-wrap items-baseline gap-x-1.5">
                        <span>{s.text}</span>
                        {s.src.map((k) => {
                          const src = d!.sources[k];
                          if (!src) return k.startsWith('filed:') ? <span key={k} className={sourceBadgeClass}>{t('mp.filedTag')}</span> : null;
                          const label = [src.runner, day(src.at)].filter(Boolean).join(' · ');
                          if (src.kind === 'memory') return <span key={k} className={sourceBadgeClass} data-mp-source>{[label, src.title].filter(Boolean).join(' · ')}</span>;
                          return <button key={k} onClick={() => void openSource(k)} data-tooltip={src.title || undefined}
                            aria-label={t('mp.sourceOpen') + ' · ' + label} className={sourceBadgeClass + ' hover:text-accent hover:border-accent/40'} data-mp-source>
                            {label}<ExternalLink size={9} aria-hidden />
                          </button>;
                        })}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
          {!built && !busy && <p className="text-control text-ink-faint italic">{summary?.labeled ? fmt(t('mp.buildHint'), { n: summary.labeled }) : t('dossier.nothingToRead')}</p>}
          {!!d?.pending.length && (
            <div className="text-control text-ink-muted border-t border-dashed border-line-strong pt-2" data-mp-dossier-pending>
              <div className="text-ink-faint mb-0.5">{t('mp.pendingList')} · {d.pending.length}</div>
              {d.pending.map((p) => <div key={p.id}><span className="font-mono text-ink mr-2">{day(p.at)}</span>{p.text}</div>)}
            </div>
          )}
          {!!d?.changelog.length && (
            <div className="text-control text-ink-muted border-t border-dashed border-line-strong pt-2">
              <div className="text-ink-faint mb-0.5">{t('mp.changelog')}</div>
              {d.changelog.slice(-6).reverse().map((c, i) => <div key={i}><span className="font-mono text-ink mr-2">{day(c.at)}</span>{c.note}</div>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function MemoryPage({ query, onOpened, onConfigureJudge }: {
  query: string;
  onOpened: () => void;
  onConfigureJudge: () => void;
}) {
  const t = useT();
  const explicitOnly = useUiStore(s => s.explicitContextOnly);
  const setExplicitOnly = useUiStore(s => s.setExplicitContextOnly);
  const recallEnabled = useUiStore(usesRecall);
  const settingId = useId();
  const setRecallEnabled = useUiStore((s) => s.setRecallEnabled);
  const memoryEnabled = useUiStore(usesMemory);
  const setMemoryEnabled = useUiStore((s) => s.setMemoryEnabled);
  const profile = useUiStore((s) => s.profile);
  const inbox = useUiStore((s) => s.memoryInbox);
  const [openDoc, setOpenDoc] = useState<ProfileKind | null>(null);
  const [dossiers, setDossiers] = useState<WhyDossierSummary[] | null>(null);
  const [topicInfo, setTopicInfo] = useState<WhyTopics | null>(null);
  const [openDossier, setOpenDossier] = useState<string | null>(null);
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const canWhy = hasWhy();
  useEffect(() => { migrateLegacyMemories(); }, []);
  // one counter drives every reload (children ask for one after they change something)
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    const b = whyBridge(); if (!b) return;
    let alive = true;
    const signal = contextSignal('memory');
    void (async () => {
      try {
        const [ds, ti] = await Promise.all([b.dossiers(), b.topics()]);
        if (!alive) return;
        setDossiers(ds); setTopicInfo(ti);
        // a dossier with enough filed facts merges by itself, once per session
        if (!memoryEnabled || signal.aborted) return;
        for (const s of ds) {
          if (!s.built || s.pending < AUTO_MERGE_PENDING || autoMerged.has(s.topicId)) continue;
          autoMerged.add(s.topicId);
          void updateDossier(s.topicId, signal).then(() => setTick(n => n + 1)).catch(() => {
            if (signal.aborted) autoMerged.delete(s.topicId);
          });
        }
      } catch { if (alive) setDossiers([]); }
    })();
    return () => { alive = false; };
  }, [tick, memoryEnabled]);
  const previews = useMemo(() => ({ preferences: docLines(profile.preferences), identity: docLines(profile.identity) }), [profile]);
  const fileTo = async (id: string, topicId: string) => {
    const b = whyBridge(); const item = inbox.find((i) => i.id === id); if (!b || !item) return;
    try { await b.dossierPending(topicId, { text: item.text, ...(item.from ? { from: item.from } : {}) }); removeInbox(id); toast('success', fmt(t('mp.filed'), { name: topicInfo?.topics.find((x) => x.id === topicId)?.name ?? '' })); void refresh(); } catch (e) { toast('error', msg(e)); }
  };
  const searching = query.trim().length >= 2;
  const preferences = [
    { key: 'explicit', label: t('mp.explicitOnly'), hint: t('mp.explicitOnlyHint'),
      on: explicitOnly, onChange: setExplicitOnly },
    { key: 'recall', label: t('mp.recallOn'), hint: t(canWhy ? 'mp.recallScope' : 'mp.recallOnHint'),
      on: recallEnabled, onChange: setRecallEnabled, disabled: explicitOnly, sources: canWhy ? topicInfo?.runners : undefined },
    { key: 'memory', label: t('mp.memoryOn'), hint: t('mp.memoryOnHint'),
      on: memoryEnabled, onChange: setMemoryEnabled, disabled: explicitOnly },
    { key: 'judge', label: t('settings.judge'), hint: t('mp.judgeRowHint') },
  ];

  return (
    <div data-memory-page>
      {searching && <RecallResults phrase={query} onOpened={onOpened} dossiers={dossiers ?? []} onOpenDossier={(id) => setOpenDossier(id)} />}
      {searching && openDossier && <DossierDrawer topicId={openDossier} name={dossiers?.find((x) => x.topicId === openDossier)?.name ?? ''} onClose={() => setOpenDossier(null)} onChanged={refresh} onOpened={onOpened} />}
      {!searching && (
        <div className="max-w-[860px]">
          {/* settings */}
          <section className="mb-6" data-mp-section="settings">
            <h4 className="text-title font-semibold uppercase tracking-wide text-ink-faint mb-related">{t('mp.settings')}</h4>
            <div className="overflow-hidden rounded-content border border-line bg-card divide-y divide-divider">
              {preferences.map(({ key, label, hint, on, onChange, disabled, sources }) => {
                if (key === 'judge' && inVisualFrame()) return null;
                const id = settingId + '-' + key;
                const hintId = id + '-hint';
                return (
                  <div key={key} role="group" aria-labelledby={id} data-memory-preference={key}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-control-gap px-surface-inset py-related first:bg-panel-head">
                    <div className="flex min-w-0 items-center gap-control-gap">
                      <span id={id} className="text-control text-ink font-semibold wrap-anywhere">{label}</span>
                      <SettingsHelp id={hintId} label={label} hint={hint} above />
                    </div>
                    {onChange ? (
                      <Toggle labelledBy={id} describedBy={sources ? hintId + ' ' + id + '-sources' : hintId}
                        disabled={disabled} on={on} onChange={onChange} testId={key} />
                    ) : (
                      <button type="button" onClick={onConfigureJudge} aria-describedby={hintId}
                        className="text-control text-accent hover:underline whitespace-nowrap" data-judge-configure>
                        {t('mp.open')}
                      </button>
                    )}
                    {sources && (
                      <div id={id + '-sources'} className="col-span-full flex flex-wrap items-baseline gap-x-related text-control text-ink-faint" data-recall-indexed-sources>
                        {sources.length ? <>
                          <span>{t('mp.indexedSources')}</span>
                          <span className="text-ink-muted wrap-anywhere">{sources.map(sourceName).join(' · ')}</span>
                        </> : t('mp.noIndexedSources')}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* you */}
          <section className="mb-6" data-mp-section="you">
            <h4 className="text-title font-semibold uppercase tracking-wide text-ink-faint mb-related">{t('mp.you')}</h4>
            <div className="overflow-hidden rounded-content border border-line bg-card divide-y divide-divider">
              {(['preferences', 'identity'] as ProfileKind[]).map((k) => {
                const preview = previews[k].length ? previews[k].join(' · ') : t('mp.docEmpty');
                const updatedAt = profile[k].updatedAt;
                return (
                  <button key={k} type="button" onClick={() => setOpenDoc(openDoc === k ? null : k)}
                    data-mp-doc={k} aria-expanded={openDoc === k} data-tooltip={preview} data-tooltip-overflow
                    className="w-full grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-related gap-y-control-gap px-surface-inset py-section-gap text-left hover:bg-wash aria-expanded:bg-wash focus-visible:-outline-offset-2">
                    <span className="text-control text-ink font-semibold wrap-anywhere">{t(k === 'preferences' ? 'mp.preferences' : 'mp.identity')}</span>
                    {updatedAt && <time dateTime={day(updatedAt)} className="text-meta text-ink-faint whitespace-nowrap">{fmt(t('mp.updatedAt'), { d: day(updatedAt) })}</time>}
                    <span className="col-span-full text-control text-ink-muted truncate [&:lang(zh)]:[text-autospace:normal]">{preview}</span>
                  </button>
                );
              })}
            </div>
            {openDoc && <ProfileDrawer kind={openDoc} onClose={() => setOpenDoc(null)} />}
          </section>

          {/* projects */}
          <section className="mb-6" data-mp-section="projects">
            <div className="flex flex-wrap items-center gap-x-related gap-y-control-gap mb-related">
              <h4 className="text-title font-semibold uppercase tracking-wide text-ink-faint">{t('mp.projects')}</h4>
              <span className="flex-1" />
              {canWhy && topicInfo && topicInfo.topics.length > 0 && <span className="text-meta text-ink-faint" data-mp-label-state>{fmt(t('mp.labelState'), { n: topicInfo.labeled, m: topicInfo.turns })}{topicInfo.status.running ? ` · ${fmt(t('topics.running'), { a: topicInfo.status.done, b: topicInfo.status.total })}` : ''}</span>}
              {canWhy && <button type="button" aria-expanded={topicsOpen} onClick={() => setTopicsOpen((v) => !v)} className="text-control text-ink-muted hover:text-ink flex items-center gap-1 px-2 py-1 rounded-control hover:bg-wash" data-mp-edit-topics><Tags size={12} strokeWidth={1.75} /> {t('mp.editTopics')}</button>}
            </div>
            {!canWhy ? <p className="text-control text-ink-faint italic border-t border-line pt-2">{t('mp.needIndex')}</p> : (
              <>
                {topicsOpen && <TopicsPanel onOpened={onOpened} onChanged={refresh} />}
                <div className="@container overflow-hidden rounded-content border border-line bg-card divide-y divide-divider">
                  {dossiers === null ? <div className="px-surface-inset py-section-gap"><Loader2 size={14} className="animate-spin text-ink-faint" /></div>
                    : dossiers.length === 0 ? <p className="text-control text-ink-faint italic px-surface-inset py-section-gap" data-mp-no-topics>{t('mp.noTopics')}</p>
                      : dossiers.map((s) => (
                        <button key={s.topicId} type="button" onClick={() => setOpenDossier(openDossier === s.topicId ? null : s.topicId)}
                          data-mp-project={s.topicId} aria-expanded={openDossier === s.topicId}
                          data-tooltip={s.built && s.lead ? `${s.name}\n${s.lead}` : s.name} data-tooltip-overflow
                          className="w-full grid grid-cols-[minmax(0,1fr)] gap-y-control-gap px-surface-inset py-section-gap text-left hover:bg-wash aria-expanded:bg-wash focus-visible:-outline-offset-2">
                          <span className="flex items-center gap-related @max-[440px]:grid @max-[440px]:grid-cols-[minmax(0,1fr)_auto] @max-[440px]:gap-1.5">
                            <span className="text-control text-ink font-semibold truncate">{s.name}</span>
                            {((s.built && s.newTurns > 0) || s.pending > 0) && (
                              <span className="flex flex-wrap items-center gap-1.5 text-meta whitespace-nowrap @max-[440px]:row-start-2 @max-[440px]:col-span-full">
                                {s.built && s.newTurns > 0 && <span className="px-1.5 py-px rounded-tag border border-warm/60 text-warm-ink bg-warm/10">{fmt(t('mp.newTurns'), { n: s.newTurns })}</span>}
                                {s.pending > 0 && <span className="px-1.5 py-px rounded-tag border border-accent/40 text-accent-strong bg-accent/10">{fmt(t('mp.pending'), { n: s.pending })}</span>}
                              </span>
                            )}
                            {s.built && s.updatedAt && <time dateTime={day(s.updatedAt)} className="ml-auto text-meta text-ink-faint whitespace-nowrap">{fmt(t('mp.updatedAt'), { d: day(s.updatedAt) })}</time>}
                          </span>
                          <span className="text-control text-ink-muted truncate [&:lang(zh)]:[text-autospace:normal]">
                            {s.built ? s.lead : <span className="text-ink-faint italic">{t('mp.notBuilt')}{s.labeled ? ` · ${fmt(t('mp.labeledTurns'), { n: s.labeled })}` : ''}</span>}
                          </span>
                        </button>
                      ))}
                </div>
                {openDossier && !searching && <DossierDrawer topicId={openDossier} name={dossiers?.find((x) => x.topicId === openDossier)?.name ?? ''} onClose={() => setOpenDossier(null)} onChanged={refresh} onOpened={onOpened} />}
              </>
            )}
            {inbox.length > 0 && (
              <Fold label={t('mp.inbox')} detail={fmt(t(inbox.length === 1 ? 'mp.inboxOne' : 'mp.inboxCount'), { n: inbox.length })}
                open={inboxOpen} onToggle={() => setInboxOpen((v) => !v)} testId="inbox">
                <div className="@container overflow-hidden rounded-content border border-line bg-card divide-y divide-divider">
                  {inbox.map((item) => {
                    const [title, ...body] = item.text.split(/\r?\n/);
                    // Shorten the repeated importer prefix only for display. Filing keeps the recorded source.
                    const source = item.from?.replace(/^codex · memory · Codex · /, 'Codex · ');
                    return (
                      <div key={item.id} className="grid grid-cols-[minmax(0,1fr)] gap-related px-surface-inset py-section-gap text-control" data-mp-inbox-item>
                        <div className="grid gap-control-gap wrap-anywhere whitespace-pre-line [&:lang(zh)]:[text-autospace:normal]">
                          <span className={body.length ? 'text-ink font-semibold' : 'text-ink'}>{title}</span>
                          {body.length > 0 && <span className="text-ink-muted">{body.join('\n')}</span>}
                        </div>
                        <div className="flex items-center justify-between gap-related @max-[400px]:flex-col @max-[400px]:items-stretch">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-section-gap gap-y-control-gap text-meta text-ink-faint">
                            {source && <span className="wrap-anywhere">{source}</span>}
                            {item.at && <time className="whitespace-nowrap" dateTime={day(item.at)}>{day(item.at)}</time>}
                          </div>
                          <div className="flex shrink-0 items-center justify-end gap-related">
                            {canWhy && !!topicInfo?.topics.length && (
                              <select defaultValue="" aria-label={t('mp.fileTo')} onChange={(e) => { if (e.target.value) void fileTo(item.id, e.target.value); }}
                                data-editor="field" className="max-w-40 @max-[400px]:max-w-none @max-[400px]:flex-1" data-mp-inbox-file>
                                <option value="">{t('mp.fileTo')}</option>
                                {topicInfo.topics.map((tp) => <option key={tp.id} value={tp.id}>{tp.name}</option>)}
                              </select>
                            )}
                            <button type="button" onClick={() => removeInbox(item.id)} aria-label={t('actions.deleteInboxItem')}
                              className="min-h-control-size object-action-danger px-related py-0.5 rounded-control">{t('common.delete')}</button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Fold>
            )}
          </section>

          {/* sources */}
          {canWhy && (
            <section className="mb-4" data-mp-section="sources">
              <div className="flex flex-wrap items-center justify-between gap-related">
                <h4 className="text-title font-semibold uppercase tracking-wide text-ink-faint">{t('mp.sources')}</h4>
                <span className="flex items-center gap-related text-meta text-ink-faint" data-mp-index>
                  <span>{t('mp.index')}</span>
                  <span className="whitespace-nowrap">{topicInfo?.turns != null ? fmt(t('mp.indexLine'), { n: topicInfo.turns }) : '…'}</span>
                </span>
              </div>
              <Fold label={t('memory.agentFiles')} detail={t('mp.readOnly')} open={sourcesOpen} onToggle={() => setSourcesOpen((v) => !v)} testId="sources"
                help={<SettingsHelp id={settingId + '-source-help'} label={t('memory.agentFiles')} hint={t('memory.agentFilesHint')} above />}>
                <AgentMemoryFiles />
              </Fold>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
