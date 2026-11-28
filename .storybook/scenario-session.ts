// The setting facade is installed by offline-preview before product modules load.
export const inScenario = new URLSearchParams(location.search).get('wb-example') === 'PageInspector';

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
