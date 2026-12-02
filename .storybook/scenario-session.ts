// The setting facade is installed by offline-preview before product modules load.
const example = new URLSearchParams(location.search).get('wb-example');
export const inScenario = example === 'PageInspector' || example === 'CanvasFilesPanel';
export const scenarioPrefix = example === 'CanvasFilesPanel' ? 'wb:files-example:' : 'wb:scenario:';

export function sessionNamespace(prefix: string): Storage {
  const storage = window.sessionStorage;
  const keys = () => Object.keys(storage).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
  return {
    get length() { return keys().length; },
    key: index => keys()[index] ?? null,
    getItem: key => storage.getItem(prefix + key),
    setItem: (key,value) => storage.setItem(prefix + key,value),
    removeItem: key => storage.removeItem(prefix + key),
    clear: () => keys().forEach(key => storage.removeItem(prefix + key)),
  };
}
