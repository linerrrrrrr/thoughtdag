import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useStore } from '../../src/store';
import { useConnectionLayoutPreferences } from '../../src/lib/connection-layout-preferences';
import ConnectionLayoutControls from '../../src/components/ConnectionLayoutControls';
import { CanvasAppearanceChoices, InterfacePreferences, NodeShadowChoices } from '../../src/components/CanvasPreferences';
import { DEFAULT_NODE_SHADOW, DEFAULT_SELECTION_SHADOW, useAppearance, type NodeShadow, type SelectionShadow } from '../../src/lib/appearance';
import EdgeRoutingControls from '../../src/components/EdgeRoutingControls';
import '../../src/design-system/settings-spacing.css';
import '../../src/components/ui/ConnectionSettings.css';
import '../../src/components/ui/WorkspaceSettings.css';
import { Diagram } from './canvas-fixture';
import { ArrangeExample, FrameSettingsExample, SelectionToolbarExample } from './canvas-selection';
import { LibraryExample } from './canvas-tools';

const WorkspaceCanvas = lazy(async () => ({ default: (await import('./workspace')).workspaceExamples.Canvas.render }));
export function CanvasWorkspaceExample() {
  return <Suspense fallback={null}><WorkspaceCanvas /></Suspense>;
}

// Open a nested control through its production entry after its owner has mounted.
function OpenControl({ selector, children }: { selector: string; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new MutationObserver(open);
    function open() {
      const control = element?.querySelector<HTMLButtonElement>(selector);
      if (control) { observer.disconnect(); if (control.getAttribute('aria-expanded') !== 'true') control.click(); }
    }
    observer.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded'] });
    open();
    return () => observer.disconnect();
  }, [selector]);
  return <div ref={host}>{children}</div>;
}

export function LayerItemsExample() {
  return <OpenControl selector="[data-selection-layers]"><ArrangeExample /></OpenControl>;
}
export function CreationMenuExample() {
  return <OpenControl selector='[data-creation-trigger="document"]'><CanvasWorkspaceExample /></OpenControl>;
}
export function ActionPopoverExample() {
  return <OpenControl selector="[data-selection-align]"><ArrangeExample /></OpenControl>;
}
export function GeometryExample() { return <div className="wb-fixture-geometry"><SelectionToolbarExample /></div>; }
export function FrameNameExample() { return <div className="wb-fixture-frame-name"><FrameSettingsExample /></div>; }
function SettingsFields({ children }: { children: ReactNode }) {
  return <div className="workspace-settings" style={{ display: 'contents' }}>
    <div className="settings-page" style={{ container: 'settings-fields / inline-size' }}>{children}</div>
  </div>;
}
export function InterfaceExample() { return <SettingsFields><InterfacePreferences /></SettingsFields>; }
export function AppearanceExample() {
  const { lighting, paper, setLighting, setPaper } = useAppearance();
  return <SettingsFields>
    <div data-visual-preferences>
      <section className="settings-field-section" data-visual-theme>
        <CanvasAppearanceChoices lighting={lighting} paper={paper} onLighting={setLighting} onPaper={setPaper} />
      </section>
    </div>
  </SettingsFields>;
}
export function NodeShadowExample() {
  const [nodeShadow, setNodeShadow] = useState<NodeShadow>(DEFAULT_NODE_SHADOW);
  const [selectionShadow, setSelectionShadow] = useState<SelectionShadow>(DEFAULT_SELECTION_SHADOW);
  return <div className="settings-page" style={{ container: 'settings-fields / inline-size' }}>
    <div className="settings-field-section" data-visual-preferences>
      <NodeShadowChoices nodeShadow={nodeShadow} selectionShadow={selectionShadow}
        onNodeShadow={setNodeShadow} onSelectionShadow={setSelectionShadow} />
    </div>
  </div>;
}
export function RoutingSettingsExample() {
  return <div className="workspace-settings" style={{ display: 'contents' }}>
    <div className="settings-page" style={{ container: 'settings-fields / inline-size' }}>
      <EdgeRoutingControls />
    </div>
  </div>;
}
export function RoutingValueExample() { return <div className="wb-fixture-routing"><RoutingSettingsExample /></div>; }
export function LibraryNavigationExample() {
  return <div className="wb-library-narrow"><LibraryExample /></div>;
}
export function PaletteDragExample() {
  useEffect(() => {
    const pointerId = 1000001;
    const release = () => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId }));
    const observer = new MutationObserver(show);
    function show() {
      const entry = document.querySelector<HTMLElement>('[data-creation-menu="document"] [data-create-markdown]');
      if (!entry) return;
      observer.disconnect();
      const { left, top, width, height } = entry.getBoundingClientRect();
      const clientX = left + width / 2, clientY = top + height / 2;
      entry.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0, pointerId, clientX, clientY }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId, clientX: left + width + 45, clientY: clientY - 52 }));
      // Dismiss the staged pointer before the visitor starts their own drag.
      window.addEventListener('pointerdown', release, { capture: true, once: true });
    }
    observer.observe(document.body, { childList: true, subtree: true }); show();
    return () => {
      observer.disconnect(); release();
      window.removeEventListener('pointerdown', release, true);
    };
  }, []);
  return <CreationMenuExample />;
}
export function LayoutSampleExample() {
  useLayoutEffect(() => { useConnectionLayoutPreferences.getState().setSettings({ enabled: true }); }, []);
  return <ConnectionLayoutControls />;
}
export function LabelExample() {
  useLayoutEffect(() => {
    useStore.setState(s => ({ edges: s.edges.map(e => ({ ...e, data: { ...e.data, label: '检索依据' } })) }));
  }, []);
  return <Diagram />;
}
export function HighlightBranchExample() {
  const ready = useStore(state => state.edges.some(edge => edge.sourceHandle === 'ruler/text//topic/0'));
  useLayoutEffect(() => {
    useStore.setState(state => ({
      nodes: state.nodes.map(n => n.id === 'observation' ? {
        ...n, width: 380, height: 310, selected: false,
        data: { ...n.data, highlightMode: 'tag', highlights: [{ id: 'topic', text: '按主题检索' }] },
      } : n.id === 'question' ? { ...n, position: { x: 488, y: 36 }, width: 478, height: 610, selected: false } : n),
      edges: state.edges.map(edge => edge.source === 'observation'
        ? { ...edge, sourceHandle: 'ruler/text//topic/0', data: { ...edge.data, highlightPrompt: '结合这次检索经历，解释如何找回笔记。' } } : edge),
      selectedNodeIds: [], selectedNodeId: null,
    }));
  }, []);
  return ready && <Diagram view="sizing" autoPorts />;
}
export function ExtractionExample() {
  useLayoutEffect(() => {
    const image = document.createElement('canvas');
    image.width = 220; image.height = 65;
    const ctx = image.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, image.width, image.height);
      ctx.fillStyle = '#27273a'; ctx.font = '14px sans-serif';
      ctx.fillText('检索耗时', 12, 24);
      ctx.fillStyle = '#7162bd'; ctx.fillRect(12, 37, 120, 8); ctx.fillRect(12, 50, 48, 8);
    }
    const attachment = { id: 'sample-image', type: 'image/png', name: '检索记录.png', size: 900,
      content: image.toDataURL('image/png').split(',')[1], extractedText: '按主题检索耗时 5 分钟，按使用情境检索耗时 2 分钟。' };
    useStore.setState(s => ({ nodes: s.nodes.map(n => n.id === 'note' ? { ...n, width: 380, height: 285, data: {
      ...n.data, stepKind: 'file', displayName: '检索记录', attachments: [attachment],
    } } : n) }));
  }, []);
  return <OpenControl selector="[data-extract-toggle]"><Diagram view="content" /></OpenControl>;
}
