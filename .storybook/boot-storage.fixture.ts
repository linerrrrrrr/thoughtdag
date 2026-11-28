export class StorageHostUpdateRequired extends Error {}
export class BrowserImportChoiceRequired extends Error {}
let attempts = 0;
export async function initializeDiskStorage(progress:(value:string)=>void, choice?:string) {
  const view = new URLSearchParams(location.search).get('wb-example');
  if (view === 'BrowserImportChoice' && !choice) throw new BrowserImportChoiceRequired();
  if (view === 'StartupFailure' && attempts++ === 0) throw new StorageHostUpdateRequired();
  progress('1 / 2');
  await new Promise<void>(resolve => setTimeout(resolve, view === 'StartupProgress' ? 5000 : 500));
  progress('2 / 2');
}
