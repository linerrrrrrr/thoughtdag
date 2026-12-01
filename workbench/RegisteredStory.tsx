import { lazy, Suspense, useRef, type ComponentType } from 'react';
import { pageInspectorId, storyLink, useWorkbenchTheme } from './navigation';
import { ComponentCard } from './ComponentCard';
import { byKey, loadExamples, type Registered } from './registered';
import { LiveStyles } from './LiveStyles';

// The card and its specimen have separate Vite clients. Measure in the card
// after the client that owns the rendered DOM has applied its changes.
if (import.meta.hot) {
  const notifyCard = () => window.frameElement?.dispatchEvent(new Event('workbench:preview-updated'));
  import.meta.hot.on('vite:afterUpdate', notifyCard);
  import.meta.hot.dispose(() => import.meta.hot?.off('vite:afterUpdate', notifyCard));
}

function RegisteredStory({ entry,Preview }: {entry:Registered; Preview:ComponentType}) {
  const id = entry.key;
  const theme = useWorkbenchTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  if (new URLSearchParams(location.search).get('wb-example') === id) {
    return <div className="wb-isolated-example" data-example={id}><Suspense fallback={<p>正在加载样例…</p>}><Preview /></Suspense></div>;
  }
  const url = new URL('iframe.html', location.href);
  url.searchParams.set('id',entry.storyId);
  url.searchParams.set('viewMode','story');
  url.searchParams.set('wb-example',id);
  if (id.startsWith('WhatsNew')) { url.searchParams.set('dv','99.0.0'); url.searchParams.set('wn','1'); }
  const frameUrl = url.href;
  url.searchParams.set('globals','theme:' + theme);
  return <ComponentCard cardId={id} scenario={entry.symbol} previewUrl={url.href} inspection={<LiveStyles frame={frame} selector={entry.selector} />}>
    <iframe ref={frame} title={'交互样例 · ' + (entry.title ?? id)} src={frameUrl}
      className="wb-product-frame" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" />
  </ComponentCard>;
}
export function componentStory(key:string) {
  const entry = byKey.get(key)!;
  if (entry.preview === 'product-page') {
    return { render: () => <ComponentCard cardId={key} scenario="无独立样例">
      <div data-workbench-product-page-link>
        <p>此组件尚无独立样例。</p>
        <a className="wb-index-link" href={storyLink(pageInspectorId)} target="_top">打开产品页面 ↗</a>
      </div>
    </ComponentCard> };
  }
  const Preview = lazy(async () => {
    const examples = await loadExamples(entry.group);
    if (!examples[key]) throw new Error('Missing interactive example: ' + key);
    return {default:examples[key].render};
  });
  return { render: () => <RegisteredStory entry={entry} Preview={Preview} /> };
}
