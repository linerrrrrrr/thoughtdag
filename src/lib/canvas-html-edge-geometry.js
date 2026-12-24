import { routeMeasuredEdge } from './edge-path-geometry';
import { arrowTransform, edgeAdornments } from './edge-adornments';
import { rulerGeometry, sideAnchorOffset } from './canvas-dimensions';

/** The standalone viewer retains the exported port choices and bend settings.
 * Overview heights can change as the camera moves or a font finishes loading. */
export function bindOfflineEdges(flow, world) {
  const plan = JSON.parse(flow.dataset.exportRoutes);
  const nodes = new Map([...world.querySelectorAll('.react-flow__node[data-id]')].map(el => [el.dataset.id, el]));
  const indexed = attribute => new Map([...world.querySelectorAll('[' + attribute + ']')].map(el => [el.getAttribute(attribute), el]));
  const groups = indexed('data-graph-edge');
  const labels = indexed('data-edge-label-for');
  const orders = indexed('data-context-edge-id');
  function port(id, handle) {
    return nodes.get(id)?.querySelector('[data-handleid="' + CSS.escape(handle) + '"]');
  }
  const routes = plan.edges.flatMap(edge => {
    const group = groups.get(edge.id);
    const source = port(edge.source, edge.sourceHandle), target = port(edge.target, edge.targetHandle);
    if (!group || !source || !target) return [];
    return [{
      edge, source, target, paths: group.querySelectorAll('.react-flow__edge-path,.react-flow__edge-interaction,.tdag-flow-ov'),
      arrow: group.querySelector('[data-edge-end="target"]'),
      reverse: group.querySelector('[data-edge-end="source"]'),
      label: labels.get(edge.id)?.parentElement,
      order: orders.get(edge.id),
    }];
  });
  function placeLabel(label, x, y) {
    if (label) label.style.transform = 'translate(-50%, -50%) translate(' + x + 'px,' + y + 'px)';
  }
  return function redraw(boxes) {
    if (!routes.length) return;
    const cards = boxes.filter(box => !box.el.hasAttribute('data-export-frame')).map(({ el, x, y, width, height }) =>
      ({ id: el.dataset.id, x1: x, y1: y, x2: x + width, y2: y + height }));
    const origin = world.getBoundingClientRect();
    const zoom = new DOMMatrixReadOnly(getComputedStyle(world).transform).a;
    function tip(el, side) {
      const b = el.getBoundingClientRect();
      const x = side === 'left' ? b.left : side === 'right' ? b.right : b.left + b.width / 2;
      const y = side === 'top' ? b.top : side === 'bottom' ? b.bottom : b.top + b.height / 2;
      return [(x - origin.left) / zoom, (y - origin.top) / zoom, side];
    }
    const tips = routes.map(({ edge, source, target }) => [tip(source, edge.sourceSide), tip(target, edge.targetSide)]);
    routes.forEach(({ edge, paths, arrow, reverse, label, order }, index) => {
      const [from, to] = tips[index];
      const { path, labelX, labelY } = routeMeasuredEdge(...from, ...to, edge.source, edge.target,
        edge.mode, cards, plan.settings, edge.lane);
      for (const element of paths) element.setAttribute('d', path);
      placeLabel(label, labelX, labelY);
      if (!edge.slots) return;
      const { source, target } = edge.slots;
      const marks = edgeAdornments(path, target.index, target.count, source, edge.mindMap,
        order?.hasAttribute('data-context-source-end'));
      if (!marks) return;
      const { badge } = marks;
      arrow?.setAttribute('transform', arrowTransform(marks.arrow));
      if (marks.reverse) reverse?.setAttribute('transform', arrowTransform(marks.reverse));
      if (order) {
        placeLabel(order.parentElement, badge.x, badge.y);
        order.style.setProperty('--edge-order-offset-x', badge.normalX * 16 + 'px');
        order.style.setProperty('--edge-order-offset-y', badge.normalY * 16 + 'px');
      }
    });
  };
}

export function updateOfflineSidePorts(card, height) {
  const top = sideAnchorOffset(height) + 'px';
  for (const port of card.querySelectorAll('[data-connection-side="left"],[data-connection-side="right"],.node-input-stem')) {
    port.style.top = top;
  }
  const ruler = card.querySelector(':scope > [data-overview-ruler]');
  if (ruler) {
    // Full materials position the ruler against the outer node. Reduced
    // cards and conversations establish their own containing block.
    const style = getComputedStyle(ruler.offsetParent ?? card);
    ruler.style.top = rulerGeometry.inset - parseFloat(style.borderTopWidth) + 'px';
    ruler.style.bottom = rulerGeometry.inset - parseFloat(style.borderBottomWidth) + 'px';
    ruler.style.left = 'calc(100% + ' + (rulerGeometry.axisOffset - rulerGeometry.tickWidth / 2 + parseFloat(style.borderRightWidth)) + 'px)';
  }
}
