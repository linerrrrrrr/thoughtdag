const { files, runtime } = window.demoInput;
const overview = window.frameElement?.overview;
installPreviewTransport(files, overview?.lang ?? 'zh');
if (overview) localStorage.setItem('thoughtdag.lighting', overview.theme);
const bytes = value => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
function scriptURL(source) {
  return URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
}
if (runtime) {
  const imports = {};
  for (const [name, source] of Object.entries(runtime.modules)) imports['demo/' + name] = scriptURL(source);
  window.demoAssets = {};
  for (const [name, data] of Object.entries(runtime.assets)) window.demoAssets[name] = scriptURL(bytes(data));
  const map = document.createElement('script');
  map.type = 'importmap';
  map.textContent = JSON.stringify({ imports });
  document.head.append(map);
  document.getElementById('product').textContent = runtime.css;
  delete window.demoInput.runtime;
  import('demo/app.js').catch(window.demoError);
}
