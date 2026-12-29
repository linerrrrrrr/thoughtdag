# Deploying the public demo (Cloudflare Pages)

The local app and the public demo both use API connections added in
Settings. The stateless Pages Function receives the connection with each
request. Local tool discovery, subscription sign-in and Agent execution
require the local server or desktop app.

## One-time setup

1. Cloudflare dashboard → **Workers & Pages → Create → Pages →
   Connect to Git** → pick this repository.
2. Build settings:
   - Build command: `npm run build`
   - Build output directory: `dist`
   - Environment variable: `VITE_API_BASE` = *(empty string)* — the frontend
     then calls the same-origin `/api/*`, served by `functions/api/[[path]].js`.
3. Deploy. Every push to `main` republishes automatically.

The bilingual product story is published separately through GitHub Pages at
`https://chenxiachan.github.io/thoughtdag/`. Requests to `/story/` are
permanently redirected there by `worker.js`.

## What the demo serves

- The full canvas app — visitors configure their own provider/key in the
  browser (localStorage); generations are proxied statelessly.
- Read-only `#view=` share links (no server involvement at all).
- Scholarly search (arXiv / Semantic Scholar — free public APIs).
- A permanent `/story/` redirect to the GitHub Pages product story.

Deliberately absent on the demo (local-proxy features): web search
(operator's search key), MCP, PDF text extraction (attachments still work;
extraction needs the local proxy's poppler).

## Self-hosting the full app

```bash
git clone https://github.com/chenxiachan/thoughtdag && cd thoughtdag
npm install
cp .env.example .env   # optional search settings
npm run server         # proxy on :3001
npm run dev            # app on :5173
```

Open Settings to add an API connection or sign in to a subscription account.
Credentials for search do not add answer models. See the
[model connection guide](docs/reference/model-connections.md) for tool support.
