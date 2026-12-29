import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GripVertical, Map, Minus, Moon, Play, RotateCcw, SlidersHorizontal, Square, Sun, X } from 'lucide-react';
import { useI18n, useT } from '../../i18n';
import { useAppearance } from '../../lib/appearance';
import { get } from '../../lib/disk-storage';
import { readDefaultOverviewScene } from '../../lib/overview-canvases';
import { handlePairedTabKey } from '../../lib/focus-panel-tabs';
import { screenToUi, uiRect, uiViewport } from '../../lib/ui-scale';
import { useUiStore, type VisualPreview } from '../../lib/ui-store';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { fallbackCase, replayCases } from '../../lib/visual-cases';
import { inVisualFrame, type PreviewControls, type PreviewFrame, type PreviewTheme, type VisualScene } from '../../lib/visual-frame';
import { applyVisualSettings, readVisualSettings, type VisualSettings } from '../../lib/visual-settings';
import { withRulerPreset } from '../../lib/ruler-design';
import type { ReplayCase } from '../../lib/visual-replay';
import { getCanvasStore, useStore } from '../../store';
import { projectStorageKey, useProjects } from '../../store/projects';
import type { ThoughtNode } from '../../types';
import { CanvasAppearanceChoices, NodeShadowChoices } from '../CanvasPreferences';
import { RulerDesignPanel, RulerViews } from './RulerDesignPanel';
import EdgeRoutingControls from '../EdgeRoutingControls';
import CanvasLayoutChoices from '../CanvasLayoutChoices';
import './VisualWorkspace.css';

interface DemoHost extends Window {
  previewCases?: ReplayCase[];
  demoScene?: { read: () => VisualScene | undefined };
  launchPreviewFrame?: (frame: HTMLIFrameElement) => void;
}
const host = window as DemoHost;
const sources = ['cli', 'app', 'api'] as const;
const previewTitles = {
  general: 'visualSettings.themeGroup',
  visual: 'visualSettings.effectsGroup',
  nodes: 'overviewRuler.title',
  edges: 'settings.edges',
} as const;
type Source = ReplayCase['source'];

async function projectCases(id: string) {
  const open = getCanvasStore(id);
  if (open) return replayCases(open.getState().nodes);
  type Record = { state?: { nodes?: ThoughtNode[] } };
  const raw = await get<Record | string>(projectStorageKey(id));
  const saved: Record | undefined = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return replayCases(saved?.state?.nodes ?? []);
}

export default function VisualWorkspace() {
  const initial = useUiStore(state => state.visualPreview);
  return initial ? <Comparison initial={initial} /> : null;
}

function Comparison({ initial }: { initial: VisualPreview }) {
  const t = useT();
  const lang = useI18n(s => s.lang);
  const projects = useProjects(s => s.projects);
  const [project, setProject] = useState(() => useProjects.getState().activeId ?? '');
  const [cases, setCases] = useState(() => host.previewCases ?? replayCases(useStore.getState().nodes));
  const [index, setIndex] = useState(() => host.previewCases
    ? Math.max(0, cases.findIndex(item => (item.steps?.length ?? 0) >= 2)) : 0);
  const [fallback] = useState(() => fallbackCase(lang));
  const sample = cases[index] ?? fallback;
  const [source, setSource] = useState<Source>(host.previewCases ? 'cli' : sample.source);
  const { section } = initial;
  const tabsId = useId();
  const [pane, setPane] = useState<'parameters' | 'canvasTools'>(host.previewCases ? 'canvasTools' : 'parameters');
  const [style, setStyle] = useState<VisualSettings>(() => {
    const current = readVisualSettings();
    if (initial.section === 'nodes' && initial.rulerPreset) current.ruler = withRulerPreset(current.ruler, initial.rulerPreset);
    if (initial.section === 'visual') {
      current.nodeShadow = initial.nodeShadow ?? current.nodeShadow;
      current.selectionShadow = initial.selectionShadow ?? current.selectionShadow;
    }
    return current;
  });
  const [valid, setValid] = useState(true);
  const [restoreCount, setRestoreCount] = useState(0);
  const [theme, setTheme] = useState<PreviewTheme>(() => useAppearance.getState().resolved);
  const [controls, setControls] = useState<PreviewControls>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [missingRuler, setMissingRuler] = useState<'all' | 'highlight'>();
  const [collapsed, setCollapsed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [position, setPosition] = useState<{ x:number; y:number }>();
  const card = useRef<HTMLElement>(null);
  const frame = useRef<PreviewFrame>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer:number; x:number; y:number } | null>(null);
  const [seed] = useState(() => ({ lang, theme, style, sample }));
  const lighting = section === 'general' ? style.lighting : theme;

  const exit = (apply: boolean) => {
    controls?.stop();
    const ui = useUiStore.getState();
    if (apply) applyVisualSettings(section, style);
    ui.setVisualPreview(null);
    // The two appearance previews share a settings page but apply independently.
    if (!inVisualFrame()) ui.setApiKeyModalOpen(true, section === 'general' ? 'visual' : section);
  };
  useDismissableLayer({ open: true, refs: [stage], dismissOnOutside: false, restoreFocus: false,
    onDismiss: () => {
      if (!collapsed) setCollapsed(true);
      else exit(false);
    } });

  useLayoutEffect(() => {
    const el = frame.current!;
    const root = document.getElementById('root') ?? document.getElementById('storybook-root');
    const previous = root?.inert ?? false;
    if (root) root.inert = true;
    el.preview = {
      ...seed,
      load: async () => host.demoScene ? host.demoScene.read() : readDefaultOverviewScene(),
      ready: next => { if (frame.current === el) setControls(next); },
      fail: () => { if (frame.current === el) setFailed(true); },
    };
    if (host.launchPreviewFrame) host.launchPreviewFrame(el);
    else el.src = new URL(location.pathname, location.href).href;
    return () => { if (root) root.inert = previous; delete el.preview; };
  }, [seed]);

  useEffect(() => { controls?.appearance(style, lighting); }, [controls, style, lighting]);
  useEffect(() => {
    // Only links to a specific ruler request a close-up. Ordinary preview keeps the saved camera.
    if (initial.section !== 'nodes' || !initial.rulerPreset || !controls) return;
    const frame = requestAnimationFrame(() => {
      if (!card.current) return;
      const panel = card.current.getBoundingClientRect();
      if (!controls.focusRuler(panel, 'chapter')) controls.focusRuler(panel);
    });
    return () => cancelAnimationFrame(frame);
  }, [controls, initial]);
  useEffect(() => { controls?.sample(sample, source); }, [controls, sample, source]);

  useLayoutEffect(() => {
    const fit = () => {
      const bounds = uiRect(card.current!);
      const screen = uiViewport();
      setPosition(pos => {
        if (!pos) return pos;
        const x = Math.max(0, Math.min(pos.x, screen.width - bounds.width));
        const y = Math.max(0, Math.min(pos.y, screen.height - bounds.height));
        return x === pos.x && y === pos.y ? pos : { x, y };
      });
    };
    const observer = new ResizeObserver(fit);
    observer.observe(card.current!);
    window.addEventListener('resize', fit);
    return () => { window.removeEventListener('resize', fit); observer.disconnect(); };
  }, []);

  async function changeProject(id: string) {
    setProject(id);
    setLoading(true);
    setError(false);
    try {
      const next = await projectCases(id);
      setCases(next);
      setIndex(0);
      setSource(next[0]?.source ?? fallback.source);
    } catch { setCases([]); setError(true); }
    finally { setLoading(false); }
  }
  async function play() {
    if (!controls || busy) return;
    setBusy(true);
    setMissingRuler(undefined);
    setError(false);
    try { await controls.play(source, sample); }
    catch { setError(true); }
    finally { setBusy(false); }
  }
  const title = t(previewTitles[section]);
  const navigation = (
    <section className="visual-navigation">
      <strong className="text-control">{t('visual.navigate')}</strong>
      <div className="visual-views">
        <div className="visual-focus">
          {(['all', 'documents', 'chat'] as const).map(view =>
            <button key={view} type="button" disabled={!controls} onClick={() => controls?.focus(view)}>{t(`visual.${view}`)}</button>)}
        </div>
        {section === 'nodes' && <div className="visual-focus">
          {(['all', 'highlight'] as const).map(target =>
            <button type="button" key={target} data-focus-ruler={target === 'all' || undefined}
              data-focus-highlight={target === 'highlight' || undefined} disabled={!controls} onClick={() => {
                const { left, right } = card.current!.getBoundingClientRect();
                setMissingRuler(controls?.focusRuler({ left, right }, target) ? undefined : target);
              }}>{t(target === 'all' ? 'overviewRuler.focus' : 'overviewRuler.focusHighlight')}</button>)}
        </div>}
        {!!controls?.documents.length && <div className="visual-focus">
          {controls.documents.map(doc =>
            <button key={doc.label} type="button" data-tooltip={doc.name} onClick={doc.focus}>{doc.label}</button>)}
        </div>}
      </div>
      {missingRuler && <p className="text-control text-ink-muted" role="status">
        {t(missingRuler === 'highlight' ? 'overviewRuler.noHighlight' : 'overviewRuler.none')}
      </p>}
    </section>
  );
  const playback = (
    <section className="visual-playback">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-control">{t('visual.replay')}</strong>
        <span className="text-meta text-ink-muted">{t(cases.length ? 'visual.local' : 'visual.builtin')}</span>
      </div>
      {!host.previewCases && projects.length > 1 && <select data-editor="field" aria-label={t('visual.project')}
        disabled={busy || loading} value={project} onChange={e => void changeProject(e.target.value)}>
        {projects.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
      </select>}
      <select data-editor="field" disabled={busy || loading} aria-label={t('visual.case')} value={index}
        onChange={event => {
          const i = Number(event.target.value);
          setIndex(i);
          setSource(cases[i].source);
        }}>
        {(cases.length ? cases : [fallback]).map((item,i) =>
          <option key={i} value={i}>{i+1} · {item.question.slice(0, 70)}</option>)}
      </select>
      <CanvasLayoutChoices label={t('visual.channel')} value={source} disabled={busy}
        choices={sources.map(value => ({ value, label: t(`visual.${value}`) }))} onChange={setSource} />
      <button type="button" data-button={busy ? 'secondary' : 'primary'} data-visual-play disabled={!controls || loading}
        onClick={() => busy ? controls?.stop() : void play()}>
        {busy ? <Square size={14} /> : <Play size={14} />}{t(busy ? 'visual.stop' : 'visual.play')}
      </button>
      <p className="text-meta text-ink-muted" aria-live="polite">{t(error ? 'visual.error' : 'visual.notice')}</p>
    </section>
  );
  return createPortal(<div data-visual-workspace data-type-surface="portal" ref={stage}
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
    <iframe aria-label={t('visual.canvas')} ref={frame}
      data-visual-frame data-type-surface="native-document" />
    {(!controls || failed) && <div className="visual-status text-control" role="status">
      {failed ? t('visual.failed') : t('visual.loading')}
    </div>}
    <aside data-visual-card data-preview-section={section} ref={card} aria-label={title} data-collapsed={collapsed || undefined}
      data-visual-playing={busy || undefined}
      style={position ? { left: position.x, top: position.y, right: 'auto' } : undefined}>
      <div className="visual-bar">
        <div data-visual-grip data-cursor={dragging ? 'dragging' : 'draggable'}
          onPointerDown={event => {
            if (event.button !== 0) return;
            const rect = card.current!.getBoundingClientRect();
            drag.current = { pointer: event.pointerId, x: event.clientX - rect.x, y: event.clientY - rect.y };
            event.currentTarget.setPointerCapture(event.pointerId);
            setDragging(true);
          }}
          onPointerMove={event => {
            const grip = drag.current;
            if (!grip || grip.pointer !== event.pointerId) return;
            const size = uiRect(card.current!);
            const screen = uiViewport();
            setPosition({
              x: Math.max(0, Math.min(screen.width - size.width, screenToUi(event.clientX - grip.x))),
              y: Math.max(0, Math.min(screen.height - size.height, screenToUi(event.clientY - grip.y))),
            });
          }}
          onLostPointerCapture={() => { drag.current = null; setDragging(false); }}>
          <GripVertical size={16} className="text-ink-faint" />
          <strong className="text-title">{title}</strong>
          <span className="text-meta text-accent">{busy ? t('visual.playing') : t('visual.simulated')}</span>
        </div>
        {section !== 'general' && pane === 'parameters' && <button type="button" aria-label={t(theme === 'dark' ? 'appearance.light' : 'appearance.dark')}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button>}
        <button type="button" aria-label={t(collapsed ? 'visual.expand' : 'visual.collapse')} aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}>{collapsed ? <span className="text-control">{t('visual.expand')}</span> : <Minus size={16} />}</button>
        <button type="button" aria-label={t('visual.exit')}
          onClick={() => exit(false)}><X size={16} /></button>
      </div>
      {!collapsed && <div role="tablist" className="visual-tabs" aria-label={title}
        onKeyDown={event => handlePairedTabKey(event.nativeEvent, '[data-visual-tab]')}>
        {(['parameters', 'canvasTools'] as const).map(key => <button type="button" role="tab" key={key}
          data-visual-tab={key} id={`${tabsId}-tab-${key}`} aria-controls={`${tabsId}-${key}`}
          aria-selected={pane === key} tabIndex={pane === key ? 0 : -1} onClick={() => setPane(key)}>
          {key === 'parameters' ? <SlidersHorizontal size={15} aria-hidden="true" /> : <Map size={15} aria-hidden="true" />}
          {t(`visual.${key}`)}
        </button>)}
      </div>}
      <div className="visual-options" role="tabpanel" data-visual-pane="parameters"
        id={`${tabsId}-parameters`} aria-labelledby={`${tabsId}-tab-parameters`} hidden={collapsed || pane !== 'parameters'}>
        {section === 'visual' && <NodeShadowChoices {...style}
          onNodeShadow={nodeShadow => setStyle({ ...style, nodeShadow })}
          onSelectionShadow={selectionShadow => setStyle({ ...style, selectionShadow })} />}
        {section === 'general' && <CanvasAppearanceChoices lighting={style.lighting} paper={style.paper}
          onLighting={lighting => setStyle({ ...style, lighting })}
          onPaper={paper => setStyle({ ...style, paper })} />}
        {section === 'nodes' && <RulerDesignPanel dark={theme === 'dark'} value={style.ruler} detail={style.detail}
          setDetail={detail => setStyle({ ...style, detail })}
          onChange={ruler => setStyle({ ...style, ruler })} />}
        {section === 'edges' && <EdgeRoutingControls key={restoreCount} preview={{
          settings: style.routing, onChange: routing => setStyle({ ...style, routing }), onValidityChange: setValid,
        }} />}
      </div>
      <div className="visual-options" data-visual-pane="canvasTools" hidden={collapsed || pane !== 'canvasTools'}
        role="tabpanel" id={`${tabsId}-canvasTools`}
        aria-labelledby={`${tabsId}-tab-canvasTools`}>
        {section === 'nodes' ? <RulerViews label={t('visual.canvasTools')} views={[
          { key: 'navigate', label: t('visual.navigate'), icon: Map, content: navigation },
          { key: 'replay', label: t('visual.replay'), icon: Play, content: playback },
        ]} /> : <>{navigation}{playback}</>}
      </div>
      {!collapsed && pane === 'parameters' && <div className="visual-footer">
        <button type="button" data-button="secondary" onClick={() => {
          setStyle(readVisualSettings());
          setRestoreCount(count => count + 1);
        }}><RotateCcw size={14} />{t('visual.restore')}</button>
        <button type="button" data-button="primary" disabled={failed || !controls || !valid} data-visual-apply
          onClick={() => exit(true)}>{t(inVisualFrame() ? 'visual.applyDemo' : 'visual.apply')}</button>
      </div>}
    </aside>
  </div>, document.body);
}
