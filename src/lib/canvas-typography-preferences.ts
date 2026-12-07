import { create } from 'zustand';
import { DEFAULT_CANVAS_TYPOGRAPHY, normalizeCanvasTypography, type CanvasTypography } from './canvas-typography';
import { appSettings } from './disk-storage';
import { FUNCTION_PREFERENCES_KEY, readFunctionPreferences, serializeFunctionPreferences, type CanvasFunctionDocument } from './function-preferences';
import { editableFunctionIds } from './function-profiles';

function readDocument(): CanvasFunctionDocument {
  const fallback: CanvasFunctionDocument = { version: 1, settings: DEFAULT_CANVAS_TYPOGRAPHY, overrides: {} };
  try {
    return readFunctionPreferences(appSettings.getItem(FUNCTION_PREFERENCES_KEY), editableFunctionIds).document ?? fallback;
  } catch { return fallback; }
}

type Update = (current: CanvasFunctionDocument) => CanvasFunctionDocument;
export const useCanvasTypographyPreferences = create<{
  document: CanvasFunctionDocument;
  settings: CanvasTypography;
  commitDocument: (update: Update) => void;
  setSettings: (value: CanvasTypography) => void;
  reset: () => void;
}>((set, get) => {
  const initial = readDocument();
  const commitDocument = (update: Update) => {
    const raw = appSettings.getItem(FUNCTION_PREFERENCES_KEY);
    const current = readFunctionPreferences(raw, editableFunctionIds);
    if (!current.document) throw new Error('The stored canvas function preferences cannot be edited.');
    let document: CanvasFunctionDocument;
    try { document = update(current.document); }
    catch (error) {
      if (serializeFunctionPreferences(current.document) !== serializeFunctionPreferences(get().document)) {
        set({ document: current.document, settings: current.document.settings });
      }
      throw error;
    }
    appSettings.setItem(FUNCTION_PREFERENCES_KEY, serializeFunctionPreferences(document));
    set({ document, settings: document.settings });
  };
  return {
    document: initial, settings: initial.settings, commitDocument,
    setSettings: value => commitDocument(current => {
      const settings = normalizeCanvasTypography(value);
      const overrides = { ...current.overrides };
      if (settings.bodySize !== current.settings.bodySize || settings.bodyExponent !== current.settings.bodyExponent) delete overrides.body;
      if (settings.summaryExponent !== current.settings.summaryExponent) delete overrides.summary;
      return { ...current, settings, overrides };
    }),
    reset: () => commitDocument(current => {
      const overrides = { ...current.overrides };
      delete overrides.body;
      delete overrides.summary;
      return { ...current, settings: DEFAULT_CANVAS_TYPOGRAPHY, overrides };
    }),
  };
});
