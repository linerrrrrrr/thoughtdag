import { useContext, useEffect, type ComponentProps } from 'react';
import { Handle, Position, useNodeConnections, useStore as useFlowStore } from '@xyflow/react';
import { useBatchedNodeInternals } from '../lib/use-batched-node-internals';
import { anchorHandle, fixedConnectionSides, handleSide, rulerSourceHandle, sideAnchorOffset, supportsFixedPorts, type AnchorSide } from '../lib/edge-anchors';
import { CanvasConnectionLayout } from '../lib/edge-routing-context';
import { visibleSideEntry } from '../lib/prompt-queue/geometry';
import './NodeConnectionHandles.css';

const SIDES: AnchorSide[] = ['top', 'right', 'bottom', 'left'];
const POSITIONS = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };

export function PromptQueueSourceHandle({ ownerId, side, style, className, ...props }: ComponentProps<typeof Handle> & {
  ownerId: string;
  side: 'left' | 'right';
}) {
  const proxy = useFlowStore(state => {
    const node = state.nodeLookup.get(ownerId);
    if (!node || !state.width || !state.height) return null;
    const [x, y, zoom] = state.transform;
    const box = { ...node.internals.positionAbsolute, width: node.width ?? node.measured?.width ?? 560,
      height: node.measured?.height ?? node.height ?? 240 };
    const view = { x: -x / zoom, y: -y / zoom, width: state.width / zoom, height: state.height / zoom };
    const entry = visibleSideEntry({ nodeId: ownerId, side, node: box, visibleFlowRect: view, zoom, preferredOffsetY: sideAnchorOffset(box.height) });
    return entry?.purpose === 'proxy' ? entry.offsetY : null;
  });
  const updateNodeInternals = useBatchedNodeInternals();
  useEffect(() => { updateNodeInternals(ownerId); }, [ownerId, proxy, updateNodeInternals]);
  return <Handle {...props}
    className={proxy === null ? className : className?.replace('tdag-port-candidate', 'tdag-port-used')}
    style={proxy === null ? style : { ...style, top: proxy }}
    data-connection-side={side} data-connection-role="source" data-prompt-proxy-offset={proxy ?? undefined} />;
}

/** Canvas geometry chooses where to draw each role; the edge owns its context semantics. */
export default function NodeConnectionHandles({ id, isTargetAllowed = true, muted = false, large = false, centered = false, queueEntry = false }: {
  id: string;
  isTargetAllowed?: boolean;
  muted?: boolean;
  large?: boolean;
  centered?: boolean;
  queueEntry?: boolean;
}) {
  const layout = useContext(CanvasConnectionLayout);
  const eligible = useFlowStore(state => supportsFixedPorts(state.nodeLookup.get(id)?.data.stepKind));
  const fixed = layout && eligible ? fixedConnectionSides(layout) : undefined;
  const connections = useNodeConnections({ id });
  const height = useFlowStore((state) => {
    const node = state.nodeLookup.get(id);
    return node?.measured?.height ?? node?.height ?? 240;
  });
  const horizontal = useFlowStore((state) => state.nodeLookup.get(id)?.data.layoutDirection === 'horizontal');
  const connectable = useFlowStore((state) => state.nodesConnectable && state.nodeLookup.get(id)?.connectable !== false);
  const connectingFrom = useFlowStore((state) => state.connection.inProgress ? state.connection.fromNode.id : null);
  const connectingMark = useFlowStore(state => state.connection.inProgress ? rulerSourceHandle(state.connection.fromHandle.id) : undefined);
  const running = queueEntry && connectable;
  const updateNodeInternals = useBatchedNodeInternals();
  const offset = centered ? height / 2 : sideAnchorOffset(height);
  const incoming = new Set(connections.filter((edge) => edge.target === id).map((edge) => handleSide(edge.targetHandle)));
  const outgoing = new Set(connections.filter(edge => edge.source === id && !rulerSourceHandle(edge.sourceHandle)).map(edge => handleSide(edge.sourceHandle)));
  const naturalOutput = outgoing.values().next().value ?? (horizontal ? 'right' : 'bottom');
  const candidateTargets = connectable && connectingFrom !== null && connectingFrom !== id;
  const newLinkTarget = candidateTargets && !connections.some(edge => edge.source === connectingFrom && edge.target === id
    && rulerSourceHandle(edge.sourceHandle) === connectingMark);
  const connectedKey = [...incoming, ...outgoing].join(',');
  useEffect(() => { updateNodeInternals(id); }, [id, offset, large, fixed, connectedKey, running, updateNodeInternals]);
  const tone = muted ? '!bg-ink-faint' : '!bg-accent';
  const common = `tdag-handle tdag-auto-handle ${tone} !border-2 !border-card ${large ? 'tdag-handle-lg' : ''} ${connectable ? '' : 'tdag-port-disabled'}`;
  const positioning = (side: AnchorSide) => ({
    top: side === 'left' || side === 'right' ? offset : undefined,
    pointerEvents: connectable ? undefined : 'none' as const,
  });
  const sourceSides = fixed ? (running && fixed.source !== 'right' ? [fixed.source, 'right' as const] : [fixed.source]) : SIDES;
  return <>
    {layout === 'dock' && fixed && isTargetAllowed && (
      <span aria-hidden="true" className="node-input-stem" style={{ top: offset }} />
    )}
    {sourceSides.map(side => {
      const used = fixed || outgoing.has(side) || side === naturalOutput || running && side === 'right';
      const props = { type: 'source' as const, position: POSITIONS[side], id: anchorHandle('source', side),
        className: `${common} tdag-output-port ${used ? 'tdag-port-used' : 'tdag-port-candidate'} ${connectingFrom !== null ? 'tdag-port-connecting' : ''}`,
        style: positioning(side), isConnectable: connectable, isConnectableStart: connectable && (connectingFrom === null || connectingFrom === id),
        isConnectableEnd: false };
      return running && (side === 'right' || side === 'left')
        ? <PromptQueueSourceHandle key={`out-${side}`} {...props} ownerId={id} side={side} />
        : <Handle key={`out-${side}`} {...props} data-connection-side={side} data-connection-role="source" />;
    })}
    {isTargetAllowed && (fixed ? [fixed.target] : SIDES).map((side) => <Handle key={`in-${side}`} type="target" position={POSITIONS[side]} id={anchorHandle('target', side)}
      className={`${common} tdag-input-port ${fixed || incoming.has(side) ? 'tdag-port-used' : 'tdag-port-candidate'} ${candidateTargets ? 'tdag-port-receiving' : ''}`}
      style={positioning(side)} isConnectable={connectable} isConnectableStart={false} isConnectableEnd={candidateTargets}
      data-connection-side={side} data-connection-role="target" data-fixed-input={fixed ? true : undefined}
      data-new-link-target={newLinkTarget || undefined} />)}
    {/* Automatic geometry retains aliases for old persisted handle IDs. */}
    {!fixed && <>
      <Handle type="source" position={Position.Bottom} id="continue" className="tdag-legacy-port" isConnectable={false} isConnectableStart={false} isConnectableEnd={false} />
      <Handle type="source" position={Position.Right} id="branch" className="tdag-legacy-port" style={{ top: offset }} isConnectable={false} isConnectableStart={false} isConnectableEnd={false} />
      {isTargetAllowed && <>
        <Handle type="target" position={Position.Top} id="top" className="tdag-legacy-port" isConnectable={false} isConnectableStart={false} isConnectableEnd={false} />
        <Handle type="target" position={Position.Left} id="left" className="tdag-legacy-port" style={{ top: offset }} isConnectable={false} isConnectableStart={false} isConnectableEnd={false} />
      </>}
    </>}
  </>;
}
