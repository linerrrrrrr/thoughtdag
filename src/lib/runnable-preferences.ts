import { appSettings } from './disk-storage';

const key = 'thoughtdag.defaultPythonPath';

/** Snapshot the default on creation so saving a new path never retargets existing nodes. */
export function readDefaultPythonPath(): string {
  try { return appSettings.getItem(key) ?? ''; }
  catch { return ''; }
}

export function saveDefaultPythonPath(path: string) {
  if (path) appSettings.setItem(key, path);
  else appSettings.removeItem(key);
}
