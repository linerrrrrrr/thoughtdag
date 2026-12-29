// Loaded only by the isolated process for one explicit API turn.
// The short-lived relay credential is discarded before any tool is spawned.
export default function registerConnection(pi) {
  const config = process.env.THOUGHTDAG_TURN_CONNECTION;
  delete process.env.THOUGHTDAG_TURN_CONNECTION;
  if (!config) return;
  const { id, baseURL, protocol, token, model } = JSON.parse(config);
  const contextWindow = model.contextLength || 65536;
  pi.registerProvider(id, {
    name: 'ThoughtDAG API', baseUrl: baseURL, apiKey: token,
    api: protocol === 'responses' ? 'openai-responses' : 'openai-completions',
    models: [{
      type: 'chat', id: model.id, name: model.id, reasoning: !!model.efforts?.length,
      input: model.vision ? ['text', 'image'] : ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow, maxTokens: Math.min(8192, Math.floor(contextWindow / 2)),
    }],
  });
}
