import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Loader2, RotateCcw, Zap } from 'lucide-react';
import { AgentSourceIcon, ApiSourceIcon, ModelIcon, SettingsIcon } from '../../lib/ui-icons';
import { localCodexModelId, planAccountLabel, planModelId, planTool } from '../../../runtime/api-model-sources.mjs';
import { planUsage } from '../../lib/plan-chat';
import ConnectionLogo from './ConnectionLogo';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useCanvasPanelPosition } from '../../lib/use-canvas-panel-position';
import { useCanvasToolCard } from '../../lib/use-canvas-tool-card';
import { followAnchoredMenu } from '../../lib/anchored-menu';
import { nodeHeaderFocusTarget } from '../../lib/node-header-focus';
import { useUiStore } from '../../lib/ui-store';
import { inVisualFrame } from '../../lib/visual-frame';
import { effortName, type AgentEffortDefaults } from '../../lib/agent-effort';
import { useModels, ensureAgentsFresh, getModelsOnce, recheckAgents, rememberDraftExecutionModel, storedSourceModels, type ModelInfo } from '../../lib/use-models';
import { runtimeOf } from '../../lib/agents/agent-runtime';
import { defaultModelId, groupBySource, modelEffort, modelFast, modelName } from '../../lib/model-sources';
import { fmt, useT } from '../../i18n';
import type { NodeExecutionKind } from '../../lib/node-execution';
import type { AgentTurnOptions } from '../../types';
import CanvasSettingSwitch from '../CanvasSettingSwitch';
import CanvasModelMenu from './CanvasModelMenu';
import { compactModel, connectionFor, connectionLabel, joinParts, laneLabel, modelConnections, modelLane, resolvedDefaults } from '../../lib/model-connections';
import './AgentModelOptions.css';

export default function ModelPicker() {
  const t = useT();
  const selectedModel = useUiStore(s => s.selectedModel);
  const setSelectedModel = useUiStore(s => s.setSelectedModel);
  const data = useModels();
  const [requestedOpen, setOpen] = useState(false);
  const open = useCanvasToolCard('model', requestedOpen, () => setOpen(false), { placement: 'left' });
  const panelPosition = useCanvasPanelPosition(open, 'left');
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  const menuId = useId();

  useEffect(() => { if (open) void ensureAgentsFresh(); }, [open]);
  useDismissableLayer({
    dismissOnFocusOutside: true, open, refs: [rootRef, menuRef], restoreFocusRef: triggerRef,
    onDismiss: () => setOpen(false),
  });

  const ping = useUiStore(s => s.modelPickerPing);
  const [pingSeen, setPingSeen] = useState(ping);
  if (ping !== pingSeen) {
    setPingSeen(ping);
    setOpen(true);
  }

  const activeId = defaultModelId(data, selectedModel);
  const label = activeId ? joinParts(laneLabel(modelLane(activeId)), compactModel(activeId)) : t('model.catalogTab');
  const description = t('toolbar.model') + ' · ' + label;
  return <div ref={rootRef} className="relative">
    <button ref={triggerRef} type="button" data-model-picker-trigger aria-expanded={open} aria-controls={open ? menuId : undefined}
      className="bg-card border border-line rounded-control h-8 px-2.5 flex items-center gap-1.5 hover:bg-wash transition-colors text-ink-muted max-w-[190px]"
      data-tooltip={label} data-tooltip-icon-only data-tooltip-overflow aria-label={description}
      onClick={event => { event.stopPropagation(); setOpen(previous => !previous); }}>
      <ModelIcon size={14} strokeWidth={1.75} className="shrink-0 text-accent" aria-hidden />
      <span className="text-control truncate font-medium">{label}</span>
      <ChevronDown size={12} strokeWidth={1.75} className="shrink-0" aria-hidden />
    </button>
    {open && <section ref={menuRef} id={menuId} className="canvas-tool-panel canvas-model-menu" style={panelPosition}
      aria-label={t('connections.start')} data-type-surface="portal" data-model-picker-panel="default">
      <CanvasModelMenu onPick={id => { setSelectedModel(id); setOpen(false); }}
        onSettings={inVisualFrame() ? undefined : lane => {
          triggerRef.current?.focus({ preventScroll: true });
          setOpen(false);
          useUiStore.getState().setApiKeyModalOpen(true, 'providers', { from: 'toolbar', lane });
        }} />
    </section>}
  </div>;
}

type ModelSource = ReturnType<typeof groupBySource>[number];
type SourceLane = 'api' | 'codex';
type SourceView = {
  lane: SourceLane;
  sourceKey?: string;
  direct?: boolean;
  canvas?: { host: HTMLElement; nodeId: string };
};
const panelLabels = {
  'agent-models': 'model.agentSettingsPanel',
  'api-models': 'model.apiSettingsPanel',
  'agent-sources': 'model.agentSourcesPanel',
  'api-sources': 'model.apiConnectionsPanel',
} as const;

function AgentModelParameters({ model, options, preference, onChange, onConfirm }: {
  model?: ModelInfo;
  options?: AgentTurnOptions;
  preference: AgentEffortDefaults;
  onChange: (options: AgentTurnOptions) => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const { levels, inherited, effort } = modelEffort(model, options, preference);
  const effortId = useId();
  const sliderLevels = inherited ? levels : ['', ...levels];
  const effortIndex = Math.max(0, sliderLevels.indexOf(effort ?? ''));
  const lastIndex = sliderLevels.length - 1;
  const stopsRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ pointer: number; offset: number } | null>(null);
  const [dragPosition, setDragPosition] = useState<number | null>(null);
  const position = Math.min(dragPosition ?? effortIndex, lastIndex);
  const nearest = Math.round(position);
  const previewEffort = sliderLevels[nearest];
  const effortLabel = previewEffort ? effortName(previewEffort) : t('model.effortDefault');
  const selectedLevel = levels.indexOf(previewEffort ?? '');
  const fast = modelFast(model, options);
  const setEffort = (level: string) => {
    if (options?.effort !== level) onChange({ ...options, effort: level });
  };

  function pointerPosition(clientX: number) {
    const stops = stopsRef.current!.getBoundingClientRect();
    if (!lastIndex || !stops.width) return 0;
    const x = clientX - (drag.current?.offset ?? 0) - stops.left;
    const raw = Math.max(0, Math.min(lastIndex, x / stops.width * lastIndex));
    const closest = Math.round(raw);
    // Pin the thumb inside a small detent while leaving space to track the pointer freely.
    const detent = Math.min(.15, 5 * lastIndex / stops.width);
    return Math.abs(raw - closest) <= detent ? closest : raw;
  }

  function startDrag(event: PointerEvent<HTMLInputElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    event.preventDefault();
    const thumb = thumbRef.current!.getBoundingClientRect();
    const offset = event.clientX - (thumb.left + thumb.width / 2);
    drag.current = { pointer: event.pointerId, offset: Math.abs(offset) < thumb.width / 2 ? offset : 0 };
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragPosition(pointerPosition(event.clientX));
  }

  function finishDrag(event: PointerEvent<HTMLInputElement>, commit: boolean) {
    if (drag.current?.pointer !== event.pointerId) return;
    const index = Math.round(pointerPosition(event.clientX));
    drag.current = null;
    setDragPosition(null);
    if (commit) setEffort(sliderLevels[index]);
  }

  return <section className="agent-options-parameters" aria-label={t('model.agentParameters')} data-agent-model-parameters>
    <div className="agent-options-effort" role="group" aria-labelledby={`${effortId}-label`} data-agent-effort-field
      data-fast-option={model?.supportsFast || undefined}>
      <header className="agent-options-heading text-control">
        <label id={`${effortId}-label`} htmlFor={lastIndex > 0 ? effortId : `${effortId}-value`}>{t('model.effort')}</label>
        {levels.length > 0 && <button type="button" className="agent-options-reset" data-agent-effort-reset
          disabled={!options?.effort} aria-label={t('model.resetEffort')}
          onClick={() => setEffort('')}>
          <RotateCcw size={15} strokeWidth={1.75} aria-hidden />
        </button>}
      </header>
      <output id={`${effortId}-value`} htmlFor={lastIndex > 0 ? effortId : undefined} aria-labelledby={`${effortId}-label`}
        className="agent-options-value text-page" aria-live="polite" data-agent-effort-label>{effortLabel}</output>
      {levels.length > 0 && <div className="agent-options-bars" role="group" aria-label={t('model.effortLevels')}>
        {levels.map((level, index) => (
          <button key={level} type="button" aria-label={effortName(level)} aria-pressed={level === previewEffort}
            data-tooltip={fmt(t('model.effortLevelShortcut'), { level: effortName(level) })} data-filled={index < selectedLevel || undefined}
            onClick={() => setEffort(level)} onDoubleClick={onConfirm}>
            <span style={{ height: ((index + 1) * 100 / levels.length) + '%' }} />
          </button>
        ))}
      </div>}
      {lastIndex > 0 && <div className="agent-options-slider" data-dragging={dragPosition !== null || undefined}
        style={{ '--effort-fill': (position * 100 / lastIndex) + '%' } as CSSProperties}>
        <div ref={stopsRef} className="agent-effort-stops" aria-hidden="true">
          <span className="agent-effort-fill" />
          {sliderLevels.map((level, index) => <span key={level} className="agent-effort-tick"
            data-filled={index <= position || undefined} style={{ left: (index * 100 / lastIndex) + '%' }} />)}
          <span ref={thumbRef} className="agent-effort-thumb" />
        </div>
        <input id={effortId} type="range" min={0} max={lastIndex} step={1} value={nearest}
          aria-valuetext={effortLabel} data-agent-effort-slider
          data-cursor={dragPosition === null ? 'draggable' : 'dragging'}
          onPointerDown={startDrag}
          onPointerMove={event => { if (drag.current?.pointer === event.pointerId) setDragPosition(pointerPosition(event.clientX)); }}
          onPointerUp={event => finishDrag(event, true)} onPointerCancel={event => finishDrag(event, false)}
          onLostPointerCapture={event => finishDrag(event, false)}
          onChange={event => { if (!drag.current) setEffort(sliderLevels[event.currentTarget.valueAsNumber]); }} />
      </div>}
    </div>
    {model?.supportsFast && <div className="agent-options-speed">
      <Zap size={15} strokeWidth={1.75} className={fast ? 'text-accent' : undefined} aria-hidden />
      <CanvasSettingSwitch label="Fast" aria-label={t('model.fast')} checked={fast} data-agent-fast
        onChange={() => onChange({ ...options, fast: !fast })} />
    </div>}
  </section>;
}

interface DraftExecutionPickerProps {
  kind: NodeExecutionKind;
  models: ModelInfo[];
  value?: string;
  inheritedModel?: string;
  agentOptions?: AgentTurnOptions;
  onPick: (id: string) => void;
  onAgentOptionsChange: (options: AgentTurnOptions | undefined) => void;
  onOpenChange?: (open: boolean) => void;
  variant?: 'landing' | 'node' | 'revision';
  /** Fixed execution mode. The model menu still offers other sources in that mode. */
  modelOnly?: boolean;
}

export function DraftExecutionPicker({
  kind, models, value, inheritedModel, agentOptions, onPick, onAgentOptionsChange, onOpenChange, variant = 'node', modelOnly = false,
}: DraftExecutionPickerProps) {
  const t = useT();
  const data = useModels();
  const preference = useUiStore(s => s.agentEffortDefaults);
  const [view, setView] = useState<SourceView | null>(null);
  const [revisionChoices, setRevisionChoices] = useState<Record<string, string>>({});
  const [apiPending, setApiPending] = useState(false);
  const [apiFailed, setApiFailed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const ownerNode = useRef<HTMLElement | null>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  const panelId = useId();
  const open = view !== null;
  const groups = groupBySource(models);
  const activeId = value ?? inheritedModel;
  const activeSource = groups.find(source => source.models.some(model => model.id === activeId));
  const activeModel = activeSource?.models.find(model => model.id === activeId);
  const viewSource = groups.find(source => source.key === view?.sourceKey);
  const backLabel = view?.lane === 'codex' ? 'Agent' : 'Chat';
  const saved = useUiStore(s => s.answerDefaults);
  const defaults = resolvedDefaults(data, saved, models);
  const sources = view ? modelConnections(data, models) : [];
  const routeFor = (source: ModelSource) => connectionFor(sources, source.models[0]?.id);
  const routeLabel = (source: ModelSource) => {
    const item = routeFor(source);
    return item ? connectionLabel(item, runtimeOf(source.models[0]?.id)) : { title: source.label, detail: source.detail };
  };
  const atModelButton = !!viewSource || !!view?.direct;
  const canvasHost = view?.canvas?.host;
  const panelKind = `${view?.lane === 'api' ? 'api' : 'agent'}-${viewSource ? 'models' : 'sources'}` as const;
  const visibleSources = groups.filter(source => source.agent === (view?.lane === 'codex'));
  const initiatingLane = view?.lane === 'codex' ? 'agent' : 'chat';
  const laneDefault = defaults[initiatingLane];
  const first = visibleSources.find(source => source.models.some(model => model.id === laneDefault));
  const paired = view && (localCodexModelId(activeId, view.lane) ?? planModelId(activeId, view.lane === 'api' ? 'api' : planTool(activeId) ?? 'codex'));
  const rank = (source: ModelSource) => {
    if (source === first) return -1;
    const route = routeFor(source);
    const tool = runtimeOf(source.models[0]?.id);
    const order = tool === runtimeOf(laneDefault) ? 0 : tool === 'codex' ? 1 : tool === 'pi' ? 2 : 3;
    return order * 3 + (route?.kind === 'account' ? route.local ? 1 : 0 : 2);
  };
  visibleSources.sort((a, b) => rank(a) - rank(b));
  const split = !!viewSource && !!(activeModel?.efforts?.length || activeModel?.supportsFast
    || (viewSource.agent && viewSource.models.some(model => model.efforts?.length || model.supportsFast)));
  const pending = data?.agentsPending || (view?.lane === 'api' && apiPending);
  const lane = kind === 'api' ? 'api' : 'codex';
  const effort = modelEffort(activeModel, agentOptions, preference).effort;
  const fast = modelFast(activeModel, agentOptions);
  const rememberedNames = view ? { ...storedSourceModels(), ...revisionChoices } : {};
  const activeLabel = activeId && !activeId.endsWith('/default') ? compactModel(activeId) : t('model.chooseModel');
  const effortLabel = effort ? effortName(effort) : undefined;
  const description = [t('toolbar.model'), activeLabel, effortLabel, fast ? t('model.fast') : undefined].filter(Boolean).join(' · ');

  function loadApiSources() {
    setApiPending(true);
    setApiFailed(false);
    void getModelsOnce().then(result => setApiFailed(!result), () => setApiFailed(true)).finally(() => setApiPending(false));
  }

  function browse(event: MouseEvent<HTMLButtonElement>, nextLane: SourceLane, sourceKey?: string, direct?: boolean) {
    openerRef.current = event.currentTarget;
    if (view?.lane === nextLane && view.sourceKey === sourceKey) {
      setView(null);
      return;
    }
    const node = event.currentTarget.closest<HTMLElement>('.react-flow__node[data-id]');
    ownerNode.current = node;
    const host = node?.closest<HTMLElement>('[data-type-surface="canvas-viewport"]');
    const canvas = host && node?.dataset.id ? { host, nodeId: node.dataset.id } : undefined;
    setView({ lane: nextLane, sourceKey, direct, canvas });
    if (!modelOnly || nextLane === 'codex') void ensureAgentsFresh();
    if (nextLane === 'api' && !data) loadApiSources();
  }

  function preferredModel(source: ModelSource): ModelInfo {
    return source.models.find(model => model.id === activeId)
      ?? source.models.find(model => model.id === laneDefault)
      ?? source.models.find(model => model.id === paired)
      ?? source.models.find(model => model.id === rememberedNames[source.key])
      ?? source.models.find(model => model.sourceDefault)
      ?? source.models.find(model => model.id === data?.default)
      ?? source.models[0];
  }

  function pick(source: ModelSource, model: ModelInfo) {
    if (variant === 'revision') setRevisionChoices(last => ({ ...last, [source.key]: model.id }));
    else rememberDraftExecutionModel(model);
    onPick(model.id);
  }

  function chooseSource(source: ModelSource) {
    pick(source, preferredModel(source));
    setView(current => current && { ...current, sourceKey: source.key, direct: false });
  }

  function closeAfterSelection() {
    setView(null);
    openerRef.current?.focus({ preventScroll: true });
  }

  function selectModel(source: ModelSource, model: ModelInfo) {
    pick(source, model);
    if (!model.efforts?.length && !model.supportsFast && !(source.agent && split)) closeAfterSelection();
  }

  function manageConnections(execution = false) {
    // The settings dialog captures its opener before moving focus inside.
    openerRef.current?.focus({ preventScroll: true });
    setView(null);
    const model = view?.lane === lane ? activeId : laneDefault;
    const item = connectionFor(sources, model);
    useUiStore.getState().setApiKeyModalOpen(true, execution ? 'agents' : item?.kind === 'api' ? 'apis' : 'accounts',
      { from: variant === 'landing' ? 'landing' : 'node', lane: initiatingLane, model: model ?? undefined, detail: !!item && !execution });
  }

  const showSources = () => setView(current => current && { ...current, sourceKey: undefined, direct: false });
  const escapeToSources = !!viewSource && !view?.direct;
  useDismissableLayer({
    dismissOnFocusOutside: true, open, refs: [rootRef, menuRef], restoreFocus: !escapeToSources,
    restoreFocusRef: { get current() {
      const opener = openerRef.current;
      if (opener?.isConnected && opener.getClientRects().length) return opener;
      // Releasing an idle node at overview zoom removes the full composer.
      return nodeHeaderFocusTarget(ownerNode.current) ?? ownerNode.current;
    } },
    onDismiss: reason => { if (reason === 'escape' && escapeToSources) showSources(); else setView(null); },
  });

  useLayoutEffect(() => {
    if (!open || !onOpenChange) return;
    onOpenChange(true);
    return () => onOpenChange(false);
  }, [open, onOpenChange]);

  useLayoutEffect(() => {
    if (!view) return;
    const anchor = atModelButton ? modelButton.current
      : rootRef.current?.querySelector<HTMLButtonElement>(`[data-node-execution-option="${view.lane}"]`);
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    const canvas = canvasHost && { host: canvasHost, onAnchorHidden: () => setView(null) };
    if (!split) return followAnchoredMenu(anchor, menu, atModelButton ? 'end' : 'start', 6, canvas);

    const composer = anchor.closest<HTMLElement>('.landing-composer, .node-question-composer, .focus-message-editor') ?? document.documentElement;
    let previousLayout: { width: number; scale: number; landingViewportWidth?: number } | undefined;
    let centerFraction = 0.5;
    return followAnchoredMenu(anchor, menu, (rect, width, scale) => {
      // A new model name can move the button to another row. Follow its near
      // edge vertically, keeping the panel steady horizontally until resize or zoom.
      const bounds = composer.getBoundingClientRect();
      const landingViewportWidth = variant === 'landing' ? window.innerWidth : undefined;
      if (bounds.width > 0 && (!previousLayout || previousLayout.scale !== scale
        || previousLayout.landingViewportWidth !== landingViewportWidth || Math.abs(previousLayout.width - bounds.width) > .1)) {
        previousLayout = { width: bounds.width, scale, landingViewportWidth };
        centerFraction = (rect.left + rect.width / 2 - bounds.left) / bounds.width;
      }
      return bounds.left + centerFraction * bounds.width - width / 2;
    }, 6, canvas);
  }, [view, atModelButton, canvasHost, split, variant]);

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const next = menu?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
      ?? menu?.querySelector<HTMLButtonElement>('button');
    const list = next?.closest<HTMLElement>('[data-draft-model-list]');
    if (list && next && list.classList.contains('agent-options-list')) {
      list.scrollTop = next.offsetTop - (list.clientHeight - next.offsetHeight) / 2;
    } else if (menu && next) {
      const target = next.getBoundingClientRect();
      const menuBottom = menu.getBoundingClientRect().bottom;
      if (target.bottom > menuBottom && target.height) menu.scrollTop += (target.bottom - menuBottom) * next.offsetHeight / target.height;
    }
    next?.focus({ preventScroll: true });
  }, [open, view?.lane, viewSource?.key]);

  return <div ref={rootRef} className="contents">
    {!modelOnly && <div className={variant === 'landing' ? 'landing-execution-options' : 'draft-execution-options flex items-center gap-1'} data-draft-source-picker role="group" aria-label={t('nodeExecution.type')}>
      {(['api', 'codex'] as const).map(option => {
        const SourceIcon = option === 'api' ? ApiSourceIcon : AgentSourceIcon;
        const modeLabel = option === 'codex' ? 'Agent' : 'Chat';
        const selectedStyle = lane === option ? 'bg-accent/10 text-accent' : 'text-ink-muted hover:bg-line/50';
        return <button key={option} type="button" aria-label={modeLabel} aria-pressed={lane === option}
          aria-controls={view?.lane === option && !atModelButton ? panelId : undefined}
          aria-expanded={view?.lane === option && !atModelButton}
          data-node-execution-option={option} data-tooltip={modeLabel} data-tooltip-overflow data-tooltip-icon-only
          className={variant === 'landing' ? 'draft-execution-button text-control' : 'draft-execution-button h-8 px-2.5 rounded-control text-control transition-colors ' + selectedStyle}
          onClick={event => browse(event, option)}>
          {variant !== 'landing' && <SourceIcon className="hidden" size={15} strokeWidth={1.75} aria-hidden />}
          <span className="draft-execution-label">{modeLabel}</span>
          <ChevronDown className="draft-execution-chevron shrink-0" size={12} strokeWidth={1.75} aria-hidden />
        </button>;
      })}
    </div>}
    <div className="relative draft-model-trigger-anchor">
      <button ref={modelButton} type="button"
        className={'text-control px-3 py-2 rounded-control transition-colors flex items-center gap-1.5 max-w-[200px] ' + (value ? 'bg-accent/10 text-accent' : 'bg-wash hover:bg-line text-ink-muted')}
        aria-label={description} aria-expanded={open && atModelButton} aria-controls={atModelButton ? panelId : undefined}
        data-tooltip={[activeLabel, effortLabel].filter(Boolean).join(' · ')} data-tooltip-icon-only data-tooltip-overflow data-model-picker-trigger
        onClick={event => browse(event, lane, activeSource?.key, true)}>
        <ModelIcon size={14} strokeWidth={1.75} className="shrink-0" aria-hidden />
        <span className="truncate font-medium">{activeLabel}</span>
        {effortLabel && <span className="truncate text-accent">{effortLabel}</span>}
        {fast && <Zap size={14} strokeWidth={1.75} className="shrink-0 text-accent" aria-hidden />}
        <ChevronDown size={12} strokeWidth={1.75} className="shrink-0" aria-hidden />
      </button>
    </div>
    {view && createPortal(
      <section ref={menuRef} id={panelId} aria-label={t(panelLabels[panelKind])}
        className={(canvasHost ? 'absolute' : 'fixed') + ' z-[90] bg-card border border-line rounded-overlay shadow-lg overflow-y-auto overscroll-contain nodrag nopan nowheel draft-source-panel' + (split ? ' agent-options-portal' : '')}
        data-type-surface={canvasHost ? 'node-model-menu' : 'portal'} data-model-picker-panel={panelKind}
        data-node-model-picker={view.canvas?.nodeId}
        onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
        onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
        {viewSource ? <>
          <div className="draft-source-heading text-control">
            <button type="button" className="draft-source-back" data-draft-source-back
              aria-label={fmt(t('model.backToSources'), { source: backLabel })}
              onClick={showSources}>
              <ChevronLeft size={15} strokeWidth={1.75} aria-hidden />
              <span>{backLabel}</span>
            </button>
            <span className="draft-source-divider" aria-hidden>/</span>
            <span className="draft-source-title">{joinParts(routeLabel(viewSource).title, routeLabel(viewSource).detail)}</span>
            {planAccountLabel(viewSource.models[0]?.id) &&
              <a href={planUsage(viewSource.models[0]?.id)} target="_blank" rel="noreferrer" className="ms-auto text-accent hover:underline">{t('plan.usage')}</a>}
          </div>
          <div className={split ? 'agent-options-grid' : undefined} data-agent-model-options={split || undefined}>
            <section className={split ? 'agent-options-catalog' : undefined} data-draft-model-catalog
              aria-label={t(view.lane === 'api' ? 'model.apiModelList' : 'model.agentModelList')}>
              {split && <h3 className="agent-options-heading text-control">{t('model.shortTitle')}</h3>}
              <div className={split ? 'agent-options-list nowheel' : 'draft-source-list'}
                data-draft-model-list data-agent-model-list={split || undefined}>
                {viewSource.models.map((model, index) => {
                  const selected = model.id === activeModel?.id;
                  const label = modelName(model, viewSource);
                  return <Fragment key={model.id}>
                    {model.vendor && model.vendor !== viewSource.models[index - 1]?.vendor &&
                      <p className="px-2 pt-1.5 text-meta text-ink-muted [overflow-wrap:anywhere]" data-runtime-vendor={model.vendor}>{model.vendor}</p>}
                    <button type="button" className="agent-options-model text-control"
                      data-draft-model-option={model.id} aria-pressed={selected} aria-label={model.vendor ? label : undefined}
                      data-tooltip={label} data-tooltip-overflow onClick={() => selectModel(viewSource, model)}>
                      <span>{modelName(model, viewSource, true)}</span>{selected && <Check size={14} strokeWidth={1.75} aria-hidden />}
                    </button>
                  </Fragment>;
                })}
              </div>
            </section>
            {split && <AgentModelParameters key={activeModel?.id} model={activeModel} options={agentOptions} preference={preference}
              onChange={onAgentOptionsChange} onConfirm={closeAfterSelection} />}
          </div>
        </> : <div data-draft-source-list={view.lane}>
          <div className="draft-source-heading text-control">
            <span className="draft-source-title">{fmt(t('connections.selectTurn'), { lane: backLabel })}</span>
          </div>
          <div className="draft-source-list">
            {!first && saved[initiatingLane] && !pending && <p className="draft-source-status text-control">{t('connections.missing')}</p>}
            {visibleSources.map(source => {
              const item = routeFor(source);
              const selected = source.key === activeSource?.key;
              const label = routeLabel(source);
              return <button key={source.key} type="button" className="agent-options-model draft-source-option text-control"
                data-draft-model-source={source.key} data-connection-id={item?.id} data-route-default={source === first || undefined}
                aria-pressed={selected} onClick={() => chooseSource(source)}>
                <span className="draft-source-icon" aria-hidden>
                  <ConnectionLogo source={item ?? 'custom'} size={16} />
                </span>
                <span className="draft-source-option-name">
                  <span className="font-medium">{label.title}
                    {source === first && <span className="draft-source-default text-meta">{t('connections.default')}</span>}
                  </span>
                  <span className="text-meta text-ink-muted">{label.detail}</span>
                </span>
                <span className="draft-source-trailing" aria-hidden>
                  {selected && <Check size={14} strokeWidth={1.75} />}
                  <ChevronRight size={14} strokeWidth={1.75} />
                </span>
              </button>;
            })}
            {pending && <div className="draft-source-status text-control" role="status">
              <Loader2 size={14} className="animate-spin shrink-0" aria-hidden />{t('connection.checking')}
            </div>}
            {!pending && visibleSources.length === 0 && <div className="draft-source-status text-control" data-node-model-empty>
              <span>{t(view.lane === 'codex' ? 'connection.agentUnavailable'
                : apiFailed ? 'model.apiSourcesUnavailable' : 'nodeExecution.noApiModels')}</span>
              {(view.lane === 'codex' || apiFailed) && <button type="button" className="text-accent hover:underline shrink-0"
                data-draft-source-retry onClick={() => view.lane === 'codex' ? void recheckAgents() : loadApiSources()}>{t('model.recheck')}</button>}
            </div>}
          </div>
          {!inVisualFrame() && <div className="draft-source-footer">
            <button type="button" className="agent-options-model text-control" data-draft-manage-connections
              onClick={() => manageConnections()}>
              <SettingsIcon size={15} strokeWidth={1.75} aria-hidden /><span>{t('connections.details')}</span>
            </button>
            {view.lane === 'codex' && <button type="button" className="agent-options-model text-control" data-configure-agent
              onClick={() => manageConnections(true)}>
              <span>{t('settings.agents')}</span><ChevronRight size={14} aria-hidden />
            </button>}
          </div>}
        </div>}
      </section>,
      canvasHost ?? document.body,
    )}
  </div>;
}
