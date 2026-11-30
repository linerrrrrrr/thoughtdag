import type { ModelInfo } from '../../src/lib/use-models';

export const initialModel = 'codex/codex/gpt-6.2-sol';
export const initialModelCapabilities = { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], supportsFast: true };
export const models: ModelInfo[] = [
  { id: initialModel, provider: '__agent__', name: 'GPT-6.2-Sol', vision: true,
    ...initialModelCapabilities, defaultEffort: 'high' },
  { id: 'codex/codex/gpt-6.2-astra', provider: '__agent__', name: 'GPT-6.2-Astra', vision: true,
    efforts: ['medium', 'high', 'max'], defaultEffort: 'high', supportsFast: true },
  { id: 'example-chat', provider: 'API', sourceId: 'example-api', sourceLabel: 'API',
    name: 'Chat', vision: false },
];
