# Connect a model

[中文](/zh/setup) · [Install and quick start](/)

The desktop app puts the common connection routes inside **Connect a model**. Normal use does not require entering an endpoint or editing `.env`: choose a route, authorize or provide a key, then select the models you want.

## Connect inside the app

1. Open **Settings → Answer model → API connection** in the upper-right toolbar.
2. Choose a provider, coding plan, Ollama, or a custom connection.
3. Follow the in-app authorization flow, or paste the key issued for that route.
4. Select **Fetch models**, enable the models you want to see, and save.

ThoughtDAG supplies the preset endpoint, reads the available catalog, keeps your selection, and exposes the default model in the toolbar. Use the edit button beside a connection later to refresh its catalog or change the enabled models.

## Choose a route

| Your situation | Choose in the app | What remains for you |
|---|---|---|
| You already use Codex CLI on this computer | **Chat → Chat · Codex** or **Agent execution → Codex** | Keep the signed-in CLI available |
| You want the shortest start | **OpenRouter** | Authorize in the browser, then choose models in the app |
| You already have a provider API key | That provider preset | Paste the key; the endpoint is already filled in |
| You have a coding plan | Its coding preset | Use the key issued by that plan |
| You run local models | **Ollama** | Start Ollama; the app reads its model catalog |
| You use another compatible service | **Custom endpoint** | Provide its base URL and any credentials it requires |

Current presets include OpenRouter, Zhipu GLM / Z.ai GLM, GLM Coding, Kimi Code, MiniMax, DeepSeek, OpenAI, Google AI Studio, Kimi / Moonshot, Ollama, and custom OpenAI-compatible endpoints. The models shown in the interface depend on the catalog returned by the service and the access available to your account.

## Use your local Codex sign-in

Open the model menu in the composer in the desktop app or a browser connected to the local server. If an API model is selected, click its **API** button to see the chat connections. If the local models are missing, recheck the connection in **Settings → Agent execution**.

- **Chat → Chat · Codex** starts a temporary thread for each question with the linked canvas context and selected images. It leaves out the agent's working directory, tool history and approvals. Commands, web search and MCP tools are disabled. Global CLI preferences may still apply.
- **Agent execution → Codex** keeps the existing workspace and permission settings. Switching modes selects the same model when available.

Both modes use the model service configured in your local CLI. You can skip the separate ChatGPT authorization in ThoughtDAG. The service may still process requests in the cloud. Existing subscription accounts and API connections remain available. If local chat fails, the app displays an error and keeps your selected connection.

## Subscriptions and coding plans

In the local browser or desktop app, open **Settings → Answer model → Subscription accounts**. Select **Continue with ChatGPT** and authorize the account and workspace in your browser. Choose **Set default** to share the account across API chat and the local Codex agent. **Settings → Agent execution** manages the same accounts. The agent needs a local Codex installation and uses [the same authorization](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) without a separate CLI sign-in. The original local Codex connection remains available as an explicit choice.

**Add account or workspace** keeps existing sign-ins and the current default. Give each numbered connection a local nickname. Switching accounts preserves the current mode and keeps the same model when available. The button shows the target model. To switch modes for one question, open **API chat** or **Agent execution** and pick the connection marked **Same account**. Pinned nodes and running tasks keep their original connection. When changing accounts, the agent starts a new thread with the selected canvas context. Native history and session approvals stay with their original account.

Each account supplies its own model list. Chat sends the selected canvas context through the [Responses API](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) without accessing existing ChatGPT conversations. Answers, agent tasks, summaries and image recognition using this connection count against the plan. Use **Manage usage** to review limits. If access expires or usage runs out, sign in again or explicitly choose another account. Signing out stops chat and agent tasks on that account in the current service and keeps saved answers and the registration.

When a plan issues a key for a compatible endpoint, select its preset and paste that key; you do not need to enter its dedicated endpoint manually. GLM Coding, Kimi Code, and MiniMax routes are already included in the app.

A consumer subscription does not necessarily include third-party API access. Check which API credentials and endpoints the service provides.

## Local models with Ollama

Start Ollama, then choose **Ollama → Fetch models** in **Connect a model**. The default local address is already supplied and no key is needed. Other local runtimes can be added through **Custom endpoint**.

Model requests sent to a local endpoint remain on that route. If web search, scholarly search, or another remote tool is enabled, that tool still receives its corresponding query.

## Models, vision, and tools

- The toolbar model is the default for new nodes.
- A node can pin another model, and each answer version records the model actually used.
- Image input needs a vision-capable model or companion text extracted for a text model.
- Web search, scholarly search, and MCP tools are separate capabilities; switching models does not change which graph paths enter context.

Continue with [Models, tools, and memory](/guides/models-tools) or [Privacy and storage](/reference/privacy-storage).

## Connection mechanism for developers

An in-app connection is not a separate model protocol. It turns a compatible endpoint into a runtime model catalog for ThoughtDAG:

```text
Provider preset / custom endpoint
        ↓ Fetch models
Compatible /models catalog
        ↓ User selects and saves
Browser connection data and model selection
        ↓ Generate
Runtime model registry → selected endpoint
```

### Presets and model discovery

A preset mainly carries a stable base URL, the route for obtaining a key, and a small recommended set. It does not hard-code the complete model catalog into the interface or documentation. **Fetch models** asks the endpoint's `/models` route through the local or desktop proxy; only connections without that route use a preset catalog. Refreshing a connection reads the catalog again while retaining user selections that remain valid.

### Runtime registration and request path

Confirmed connections and model selections are stored in the current browser configuration. At generation time, ThoughtDAG maps the model ID recorded on the node back to its connection:

- Desktop and local runs normally use the proxy running with the app before reaching the selected endpoint.
- On the hosted build, a small set of compatibility-tested connections can use a browser-direct route; other capabilities depend on the deployment path.
- Runtime connections build a request-scoped model mapping without rewriting server providers registered through `.env`.
- Keys are not written into normal canvas backups. See [Privacy and storage](/reference/privacy-storage) for the data boundary.

### `.env` and custom extensions

A source deployment can still connect providers entirely through the interface. Copy `.env.example` to `.env` only when the server should register providers at startup. Interface connections are added to that startup catalog for the current user; an already registered server model wins if IDs collide.

A custom service must expose compatible model-list and generation interfaces. Its catalog, capabilities, limits, pricing, and data handling are determined by that service. Additional MCP servers are configured separately in `mcp.config.json`.

## Decision model {#decision-model}

After entering a key or changing an endpoint, choose **Apply connection**. Pressing Esc, clicking outside the form, or switching providers discards unapplied changes. Keys entered here last until you refresh the page or restart the app. Existing model connections continue to manage their own credentials.

The decision model ranks recalled excerpts, identifies decisions for map badges, checks whether upstream edits affect existing answers, and helps select what to remember. Turning it off uses built-in rules for these tasks.

It speaks the System One contract (`POST /v1/systemone`: a state plus typed questions, probabilities back), which Jev-class models implement. Open **Settings → Decision model** in the upper-right toolbar to configure the connection. Its switch is on by default.

| Route | What to enter | Notes |
|---|---|---|
| OpenRouter | nothing, if OpenRouter is already among your model connections; else an OpenRouter key | The saved key is used automatically. Model `typesafe/jev-1.13`. Billed by input tokens, roughly a fraction of a cent per decision. |
| TypeSafe | a TypeSafe API key | The official endpoint; requests go through the local proxy. |
| Cloudflare Workers AI | account id and an API token with Workers AI access | Model `typesafe/jev`; through the local proxy. |
| Self-hosted | a `/v1/systemone` URL, optional key and model ID (default `jev-latest`) | Open reproductions such as Kev, Laya or Von, on your own machine or LAN. Save the model ID your server accepts. |
| Chat model | nothing | Your current answering model answers the same questions as JSON. Works, but slower, costs output tokens, and the numbers are opinions, not calibrated probabilities. |

**Test** sends one tiny decision and reports the model, the latency and whether it is calibrated. A decision that does not answer within six seconds trips a one-minute breaker: the app says so, and every decision uses its rule until then.

Below the switch, **amount** sets how much recall may bring into an ask: lean 4k, standard 12k, generous 40k input tokens (a small context window caps at two fifths of itself).

What leaves the machine: the question and the candidate excerpts of that one decision, to the route you chose. Nothing else, and nothing when the decision model is off.

In a small selection pilot, Jev-1.13's median was **391 ms** against **24,813 ms** for a GLM-5.3-Flash adapter with default reasoning: six runs per engine over the same 14 synthetic excerpts. The two are different inference paths, and the timing covers the selection step alone, without retrieval or answer generation, so it does not measure whole-product speed or accuracy.

<img src="./jev-relevance-en.gif" alt="Animated replay of the selection pilot: Jev median 391 milliseconds versus 24,813 milliseconds for the GLM adapter with default reasoning. Not end-to-end retrieval timing." width="100%" loading="lazy"/>
