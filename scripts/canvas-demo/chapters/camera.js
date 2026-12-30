import { create } from 'zustand';
import { modes, nameForMode, overview } from './labels.mjs';

const shell = window.parent;
const names = new Map(modes.map(mode => [nameForMode(mode.key), mode.key]));
const compareWidth = 532;
const layout = () => ({ narrow: innerWidth < 1190, compact: innerWidth < 980 });

export function cameraStore(books) {
  const useView = create(() => ({ active: null, mode: 'B', panel: 'auto', tab: 0, ...layout() }));
  let flow;
  function frame() {
    const { active, mode, narrow, compact } = useView.getState();
    const node = active && flow?.getNode(active);
    if (!node) return;
    const width = node.measured?.width ?? node.width;
    const height = node.measured?.height ?? node.height;
    const together = mode === overview && !compact;
    const extra = together ? compareWidth + 46 : compact && mode !== 'C' ? 160 : 254;
    const left = compact ? 58 : together || narrow ? 66 : Math.min(396, innerWidth * .278);
    const right = compact ? 10 : together ? 60 : 36;
    const zoom = Math.max(.15, Math.min(1, (innerHeight - 80) / height, (innerWidth-left-right)/(width+extra)));
    const start = together ? (innerWidth - (width + extra) * zoom) / 2 :
      Math.max(left, Math.min((innerWidth - width * zoom) / 2, innerWidth - (width + extra) * zoom - right));
    const x = Math.round(start - node.position.x * zoom);
    const y = Math.round(52 + (innerHeight - 68 - height * zoom)/2 - node.position.y * zoom);
    void flow.setViewport({ x, y, zoom });
  }
  function resize() {
    useView.setState(layout());
    frame();
  }
  function change(mode) {
    const prior = useView.getState().mode;
    if (!mode || mode === prior) return;
    // The shell lives outside the iframe. Close the old anchored menu via
    // its native close action when its labels or screen position will change.
    const switching = mode === overview || prior === overview;
    if (switching || mode === '0' || prior === '0' || useView.getState().compact) {
      document.querySelector('[data-ref-menu][data-pdf-layer-picker]:not([hidden]) header button')?.click();
    }
    useView.setState({ mode, ...(switching ? { panel: 'auto' } : {}) });
    if (switching || useView.getState().compact) frame();
  }
  function controls(focus, instance) {
    flow = instance;
    return {
      variant: change,
      focus(ids, duration) {
        const book = books.find(b => b.id === ids?.[0]);
        useView.setState({ active: book?.id ?? '', panel: 'auto' });
        if (book) frame(); else focus(ids, duration);
      },
    };
  }
  function showMode(key) {
    const button = [...shell.document.querySelectorAll('#options button')].find(el => el.querySelector('b')?.textContent === key);
    button?.click();
  }
  function showEdges(edges) {
    const nodes = [...new Set(edges.flatMap(edge => [edge.source, edge.target]))].map(id => flow.getNode(id)).filter(Boolean);
    useView.setState({ panel: 'closed' });
    void flow.fitView({ nodes, padding: .18, maxZoom: 1, duration: 200 });
  }
  function route() {
    const [name, sample] = shell.location.hash.slice(1).split('/');
    const key = names.get(name);
    const { mode, active } = useView.getState();
    if (key && key !== mode) showMode(key);
    const sampleId = sample || (key ? books[0].id : null);
    if (sampleId && sampleId !== active) {
      const book = books.find(b => b.id === sampleId);
      const button = [...shell.document.querySelectorAll('nav > button')].find(el => el.textContent === book?.label);
      button?.click();
    }
  }
  function saveView(mode, active) {
    if (!active) return;
    shell.history.replaceState(null, '', '#' + nameForMode(mode) + (active === books[0].id ? '' : '/' + active));
  }
  return { useView, controls, resize, route, saveView, showMode, showEdges };
}
