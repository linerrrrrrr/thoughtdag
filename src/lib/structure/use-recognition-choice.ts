import { useEffect, useMemo, useState } from 'react';
import { useUiStore } from '../ui-store';
import { backgroundModels } from '../background-model';
import { ensureAgentsFresh, useModels } from '../use-models';
import type { Chapter } from './allocation';
import { recognitionLabel, recognitionOptions, recognitionPreference } from './recognition-model';

export function useRecognitionChoice(scope?: Chapter) {
  const [choices, setChoices] = useState(() => ({
    document: recognitionPreference('document'), chapter: recognitionPreference('chapter'),
  }));
  const data = useModels();
  const globalModel = useUiStore(state => state.selectedModel);
  const [first, setFirst] = useState<string | null>();
  useEffect(() => { void ensureAgentsFresh(); }, []);
  useEffect(() => {
    let active = true;
    void backgroundModels().then(([id]) => { if (active) setFirst(id ?? null); });
    return () => { active = false; };
  }, [data, globalModel]);
  const models = useMemo(() => recognitionOptions(data), [data]);
  const range = scope ? 'chapter' : 'document';
  const model = choices[range];
  const automatic = models.find(item => item.id === first);
  const selected = model ? models.find(item => item.id === model) : automatic;
  const unavailable = !!model && !selected;
  const loading = first === undefined || (!models.length && data?.agentsPending);
  const ready = !!selected;
  const label = selected && recognitionLabel(selected);
  const details = selected?.modelId && !label?.includes(selected.modelId) ? label + '\n' + selected.modelId : label;
  const hint = ready ? undefined : loading ? 'structure.modelLoading' : !models.length ? 'structure.modelSetup'
    : 'structure.modelUnavailable';
  return { range, model, automatic, unavailable, ready, details,
    models, choices, setChoices, hint } as const;
}
