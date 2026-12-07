import { validateDefinition } from './function-editor-model.ts';
import type { FunctionDefinition, FunctionRuleProfile } from './function-editor-model.ts';
import { commitFunction, functionSourceStamp } from './function-preferences.ts';
import type { CanvasFunctionDocument } from './function-preferences.ts';

export interface FunctionPreferenceTransaction {
  /**
   * The host reads its current document, runs update, writes appSettings once,
   * and updates its existing Zustand store once. Throw on a rejected commit.
   * Do not implement this as two independent asynchronous setters.
   */
  transaction: (update: (current: CanvasFunctionDocument) => CanvasFunctionDocument) => void;
}

export function createFunctionCommitHandler(profile: FunctionRuleProfile, port: FunctionPreferenceTransaction) {
  return (next: FunctionDefinition | null, expectedSource: string, zoom: number): void => {
    // Recheck at the actual commit boundary, even when the editor already validated.
    validateDefinition(profile, next ?? profile.defaultDefinition, zoom);
    port.transaction(current => {
      if (functionSourceStamp(current, profile.id) !== expectedSource) throw new Error('The applied function changed while this draft was open.');
      return commitFunction(current, profile.id, next);
    });
  };
}
