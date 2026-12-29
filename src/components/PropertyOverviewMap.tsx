import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight, FileText, Grid3X3, Hand, MessageSquare, PanelsTopLeft, Scan, StickyNote, Trash2 } from 'lucide-react';
import { NodeMenuIcon } from '../design-system/NodeMenuIcon';
import { useRulerAppearance } from '../lib/overview-ruler-style';
import { RulerSample } from './RulerSample';
import './PropertyOverviewMap.css';

export type PropertyOverviewScene = 'node' | 'canvas' | 'interface';

/** Structural adapter for the existing ruleScenes; this is not a new registry. */
export interface PropertyOverviewFamilies {
  readonly node: readonly ['shell', 'reading', 'handles', 'bodyInsets', 'overviewType', 'compactLayout'];
  readonly canvas: readonly ['coordinates', 'edges', 'frames', 'ports', 'clearance', 'ruler'];
  readonly interface: readonly ['toolbar', 'interfaceType', 'corners', 'settings', 'rhythm', 'collection'];
}
export type PropertyOverviewFamily = PropertyOverviewFamilies[PropertyOverviewScene][number];

export interface PropertyOverviewLabels {
  title: string;
  scope: string;
  scenes: Readonly<Record<PropertyOverviewScene, string>>;
  sceneDescriptions: Readonly<Record<PropertyOverviewScene, string>>;
  families: Readonly<Record<PropertyOverviewFamily, string>>;
  hint: string;
}

/** All visible sample text is supplied by the host's localization layer. */
export interface PropertyOverviewSample {
  node: {
    conversation: string;
    bodyLead: string;
    bodyLines: readonly [string, string];
    summaryTitle: string;
    summaryExcerpt: string;
  };
  canvas: {
    sourceTitle: string;
    sourceDescription: string;
    noteTitle: string;
    targetTitle: string;
    targetLines: readonly [string, string];
  };
  interface: {
    displayLabel: string;
    displayValue: string;
    inputLabel: string;
    inputValue: string;
    items: readonly [{ title: string; detail: string }, { title: string; detail: string }];
    baseline: string;
  };
}

export interface PropertyOverviewMapProps {
  scene: PropertyOverviewScene;
  onScene: (scene: PropertyOverviewScene) => void;
  onOpen: (family: PropertyOverviewFamily) => void;
  families: PropertyOverviewFamilies;
  labels: PropertyOverviewLabels;
  sample: PropertyOverviewSample;
  className?: string;
}

interface Point { x: number; y: number }
interface CanvasGeometry {
  width: number; height: number; start: Point; end: Point;
  primary: string; secondary: string; dimension: string;
}
const initialGeometry: CanvasGeometry = {
  width: 640, height: 358, start: { x: 186, y: 180 }, end: { x: 398, y: 206 },
  primary: 'M 186 180 C 281 180, 303 206, 398 206',
  secondary: 'M 186 274 C 256 274, 333 213, 398 213',
  dimension: 'M 186 295 v 8 M 186 299 H 398 M 398 295 v 8',
};

/** Inherits the host's settings surface, density and dismissal behavior. */
export function PropertyOverviewMap({ scene, onScene, onOpen, families, labels, sample, className = '' }: PropertyOverviewMapProps) {
  const id = useId();
  const canvasRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLElement>(null);
  const noteRef = useRef<HTMLElement>(null);
  const targetRef = useRef<HTMLElement>(null);
  const [geometry, setGeometry] = useState(initialGeometry);
  const { style: rulerStyle, trackWidth, design } = useRulerAppearance();
  const [shell, reading, handles, bodyInsets, overviewType, compactLayout] = families.node;
  const [coordinates, edges, frames, ports, clearance, ruler] = families.canvas;
  const [toolbar, interfaceType, corners, settings, rhythm, collection] = families.interface;

  useEffect(() => {
    const stage = canvasRef.current;
    const source = sourceRef.current;
    const note = noteRef.current;
    const target = targetRef.current;
    if (scene !== 'canvas' || !stage || !source || !note || !target) return;
    const measure = () => {
      const outer = stage.getBoundingClientRect();
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      if (outer.width <= 0 || outer.height <= 0 || width <= 0 || height <= 0) return;
      // Convert measured screen coordinates back to this inherited logical space.
      const box = (element: HTMLElement) => {
        const rect = element.getBoundingClientRect();
        return { x: (rect.left - outer.left) * width / outer.width, y: (rect.top - outer.top) * height / outer.height,
          w: rect.width * width / outer.width, h: rect.height * height / outer.height };
      };
      const a = box(source), b = box(note), c = box(target);
      const vertical = b.w === 0;
      const start = vertical ? { x: a.x + a.w / 2, y: a.y + a.h } : { x: a.x + a.w, y: a.y + a.h / 2 };
      const end = vertical ? { x: c.x + c.w / 2, y: c.y } : { x: c.x, y: c.y + c.h / 2 };
      const primary = vertical
        ? `M ${start.x} ${start.y} C ${start.x} ${start.y + 65}, ${end.x} ${end.y - 65}, ${end.x} ${end.y}`
        : `M ${start.x} ${start.y} C ${start.x + 95} ${start.y}, ${end.x - 95} ${end.y}, ${end.x} ${end.y}`;
      const secondary = vertical ? '' : `M ${b.x + b.w} ${b.y + b.h / 2} C ${b.x + b.w + 70} ${b.y + b.h / 2}, ${end.x - 65} ${end.y + 7}, ${end.x} ${end.y + 7}`;
      const x = width - 100, y1 = a.y + a.h + 3, y2 = c.y - 6;
      const dimension = vertical
        ? `M ${x - 4} ${y1} h 8 M ${x} ${y1} V ${y2} M ${x - 4} ${y2} h 8`
        : `M ${start.x} 295 v 8 M ${start.x} 299 H ${end.x} M ${end.x} 295 v 8`;
      setGeometry({ width, height, start, end, primary, secondary, dimension });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const element of [stage, source, note, target]) observer.observe(element);
    return () => observer.disconnect();
  }, [scene, sample]);

  const entryId = (family: PropertyOverviewFamily) => `${id}-${family}`;
  const entry = (family: PropertyOverviewFamily, className = '', prefix?: ReactNode, suffix: ReactNode = <ChevronRight aria-hidden="true" />) => (
    <button type="button" className={`property-overview-map__entry ${className}`} id={entryId(family)}
      data-rule-family={family} onClick={() => onOpen(family)}>
      {prefix}<span>{labels.families[family]}</span>{suffix}
    </button>
  );
  const viewBox = `0 0 ${geometry.width} ${geometry.height}`;

  return <section className={`property-overview-map ${className}`} aria-labelledby={`${id}-title`}>
    <div className="property-overview-map__heading">
      <h3 id={`${id}-title`}>{labels.title}</h3>
      <div className="property-overview-map__scopes" role="group" aria-label={labels.scope}>
        {(Object.keys(families) as PropertyOverviewScene[]).map(scope => <button type="button" key={scope}
          aria-pressed={scope === scene} data-rule-scene={scope} onClick={() => onScene(scope)}>{labels.scenes[scope]}</button>)}
      </div>
    </div>
    <div className="property-overview-map__map">
      {scene === 'canvas' && <div ref={canvasRef} className="property-overview-map__scene property-overview-map__canvas" role="group" aria-label={labels.sceneDescriptions.canvas}>
        <div className="property-overview-map__grid-patch" aria-hidden="true"><span /></div>
        {entry(coordinates, 'property-overview-map__coordinates', <Grid3X3 aria-hidden="true" />, null)}
        <div className="property-overview-map__frame" aria-hidden="true" />
        {entry(frames, 'property-overview-map__frame-entry')}
        <article ref={sourceRef} className="property-overview-map__map-node property-overview-map__source">
          <h4><FileText aria-hidden="true" />{sample.canvas.sourceTitle}</h4><p>{sample.canvas.sourceDescription}</p>
        </article>
        <article ref={noteRef} className="property-overview-map__map-node property-overview-map__note">
          <h4><StickyNote aria-hidden="true" />{sample.canvas.noteTitle}</h4>
        </article>
        <article ref={targetRef} className="property-overview-map__map-node property-overview-map__target">
          <h4><MessageSquare aria-hidden="true" />{sample.canvas.targetTitle}</h4>
          <p>{sample.canvas.targetLines[0]}<br />{sample.canvas.targetLines[1]}</p>
        </article>
        <label data-cursor="action" className="property-overview-map__links" htmlFor={entryId(edges)} data-rule-hot={edges} aria-hidden="true">
          <svg viewBox={viewBox}>
            <path className="property-overview-map__edge-glow" d={geometry.primary} />
            <path className="property-overview-map__edge" d={geometry.primary} />
            {geometry.secondary && <path className="property-overview-map__secondary" d={geometry.secondary} />}
            <path data-cursor="action" className="property-overview-map__hit-path" d={geometry.primary} />
          </svg>
        </label>
        <label data-cursor="action" className="property-overview-map__links" htmlFor={entryId(clearance)} data-rule-hot={clearance} aria-hidden="true">
          <svg viewBox={viewBox}><path className="property-overview-map__dimension" d={geometry.dimension} /><path data-cursor="action" className="property-overview-map__hit-path" d={geometry.dimension} /></svg>
        </label>
        <div className="property-overview-map__edge-entry" style={{ left: Math.max(12, Math.min(geometry.width - 100, (geometry.start.x + geometry.end.x) / 2 - 32)), top: (geometry.start.y + geometry.end.y) / 2 - 16 }}>
          {entry(edges)}
        </div>
        {[geometry.start, geometry.end].map((point, index) => <label key={index} htmlFor={entryId(ports)}
          data-cursor="action" className="property-overview-map__port" data-rule-hot={ports} aria-hidden="true" style={{ left: point.x - 16, top: point.y - 16 }} />)}
        {entry(ports, 'property-overview-map__ports-entry')}
        {entry(clearance, 'property-overview-map__clearance-entry')}
        <div className="property-overview-map__ruler">
          {entry(ruler)}
          <label data-cursor="action" className="property-overview-map__ruler-track" htmlFor={entryId(ruler)} data-rule-hot={ruler} aria-hidden="true">
            <RulerSample tall style={rulerStyle} width={trackWidth} design={design} />
          </label>
        </div>
      </div>}
      {scene === 'node' && <div className="property-overview-map__scene property-overview-map__node" role="group" aria-label={labels.sceneDescriptions.node}>
        <article className="property-overview-map__full-node" data-rule-part={shell}>
          {entry(shell, 'property-overview-map__shell-entry')}
          <div className="property-overview-map__example-head" data-rule-part={handles}>
            <span><ChevronDown aria-hidden="true" />{sample.node.conversation}</span>
            {entry(handles, '', null, <><NodeMenuIcon /><Trash2 aria-hidden="true" /></>)}
          </div>
          <div className="property-overview-map__type-area" data-rule-part={reading}>
            {entry(reading)}<p className="property-overview-map__reading-text">{sample.node.bodyLead}<br />
              <span>{sample.node.bodyLines[0]}<br />{sample.node.bodyLines[1]}</span></p>
          </div>
          <div className="property-overview-map__inset-band" data-rule-part={bodyInsets}>
            {entry(bodyInsets, '', <span className="property-overview-map__inset-mark" aria-hidden="true" />)}
          </div>
        </article>
        <div className="property-overview-map__variants">
          <article className="property-overview-map__summary" data-rule-part={overviewType}>
            {entry(overviewType)}<h4>{sample.node.summaryTitle}</h4><p>{sample.node.summaryExcerpt}</p>
          </article>
          <article className="property-overview-map__compact" data-rule-part={compactLayout}>
            {entry(compactLayout, '', <FileText aria-hidden="true" />)}
          </article>
        </div>
      </div>}
      {scene === 'interface' && <div className="property-overview-map__scene property-overview-map__interface" role="group" aria-label={labels.sceneDescriptions.interface}>
        <div className="property-overview-map__toolbar" data-rule-part={toolbar}>
          {entry(toolbar)}<span aria-hidden="true"><Hand /></span><span aria-hidden="true"><Scan /></span><span aria-hidden="true"><PanelsTopLeft /></span>
        </div>
        <div className="property-overview-map__interface-columns">
          <article className="property-overview-map__mini-panel" data-rule-part={corners}>
            {entry(corners, 'property-overview-map__corner-entry')}
            <div className="property-overview-map__mini-heading" data-rule-part={interfaceType}>{entry(interfaceType)}</div>
            <div className="property-overview-map__mini-row"><span>{sample.interface.displayLabel}</span><span className="property-overview-map__mini-choice">{sample.interface.displayValue}</span></div>
            <div className="property-overview-map__mini-row"><span>{sample.interface.inputLabel}</span><span>{sample.interface.inputValue}</span></div>
            <div className="property-overview-map__mini-spacing" data-rule-part={settings}>{entry(settings)}</div>
          </article>
          <div className="property-overview-map__collection" data-rule-part={collection}>
            {entry(collection)}
            {sample.interface.items.map((item, index) => <div className="property-overview-map__collection-item" key={index}><strong>{item.title}</strong><span>{item.detail}</span></div>)}
            <div className="property-overview-map__rhythm" data-rule-part={rhythm}><span aria-hidden="true">{sample.interface.baseline}</span>{entry(rhythm)}</div>
          </div>
        </div>
      </div>}
      <p className="property-overview-map__caption">{labels.hint}</p>
    </div>
  </section>;
}
