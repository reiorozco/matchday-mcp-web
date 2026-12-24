# matchday-mcp-web

The live playground for **[matchday-mcp](https://github.com/reiorozco/matchday-mcp)** — an
open-source [Model Context Protocol](https://modelcontextprotocol.io) server that streams live
football data to AI assistants.

🔗 **Live:** https://matchday-mcp-web.vercel.app

The page presents the MCP server and proves it works with a real, interactive dashboard
(standings, team form, head-to-head comparison, top scorers) — all powered by the **same data
layer the server uses**, fetched live from [football-data.org](https://www.football-data.org).

## Stack

- **SvelteKit** + **Svelte 5** (runes)
- **Tailwind CSS v4**
- `@sveltejs/adapter-vercel`
- TypeScript, `svelte-check` clean

## How it works

The football-data.org token is server-only. SvelteKit server endpoints under `/api/*`
(`standings`, `team`, `compare`, `scorers`) call football-data.org with the token and return
shaped JSON; the browser never sees the key. The data client in `src/lib/server/footballdata.ts`
is vendored from the [matchday-mcp](https://github.com/reiorozco/matchday-mcp) package so the
playground and the MCP server share identical logic (caching, 429 backoff, team-name index).

The `/api/*` endpoints validate their query params and are rate-limited to 30 requests per
minute per client IP (HTTP 429 with `Retry-After`). The limiter lives in memory, so on Vercel
it applies per warm function instance and resets on cold starts: it stops one client from
draining the football-data.org free-tier quota (10 req/min), but it is not a hard global
limit. Use a shared store (e.g. Upstash Redis) or Vercel Firewall rules if that is needed.

The `/chat` page talks to [matchday-agent](https://github.com/reiorozco/matchday-agent)
directly from the browser. It health-checks the agent on load and shows an "unavailable"
state instead of hanging when the agent is down.

## Development

```bash
npm install
echo "FOOTBALL_DATA_TOKEN=your_free_token" > .env   # free at football-data.org
npm run dev
```

| Variable | Required | Description |
|----------|----------|-------------|
| `FOOTBALL_DATA_TOKEN` | yes | Free token from football-data.org (server-side only). |
| `PUBLIC_AGENT_URL` | no | Base URL of the matchday-agent API used by `/chat`. Defaults to `https://matchday-agent.fly.dev`. The agent must allow this site's origin in its CORS `ALLOWED_ORIGINS`. |

## Deploy

Deploys to Vercel as a SvelteKit project. Set `FOOTBALL_DATA_TOKEN` in the Vercel project's
Environment Variables.

## License

[MIT](./LICENSE) © Reinaldo Orozco · Data by [football-data.org](https://www.football-data.org)
