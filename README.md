# Mi VuelTica · Crawler

Crawls event sources and publishes what it finds to Mi VuelTica through the API's MCP tools.

| Repository | What it is |
|---|---|
| [mi-vueltica-app](https://github.com/MiVuelticaApp/mi-vueltica-app) | Mobile app (iOS, Android and web) |
| [mi-vueltica-api](https://github.com/MiVuelticaApp/mi-vueltica-api) | REST API and MCP server |
| [mi-vueltica-web](https://github.com/MiVuelticaApp/mi-vueltica-web) | Marketing website |
| **mi-vueltica-crawler** | Event crawler (private) |

## Features

Each item goes through the pipeline:

**source (discover / extract / prefilter) → Decisions quality gate → DeepSeek parser → MCP tools** (create events and places; updates only once the API exposes an update tool)

- Sources are registered in `src/sources/index.ts` (currently `mcj`).
- The Decisions quality gate (OpenAI) decides whether an item is published or sent to moderation. It is off when `OPENAI_API_KEY` is empty.
- On a "publicar" verdict, the crawler code (never the model) calls the `publish_event` MCP tool after the item is created or updated, plus `publish_place` when the item created its place. The model never sees these tools. If the API doesn't expose them, items stay PENDING.
- Code sets some `create_event` fields itself, overriding the model. From the decision: `audiences`, `freeFor` and `wheelchair`, plus `pricePerPerson` (0 when free; for a paid tier the model's price is kept only if it fits the tier). `sourceId` always comes from `SOURCE_UUID_<ID>`. Without Decisions, the model fills the price and audience fields from the source.
- A "publicar" item without a start time goes to moderation, because the parser sends midnight as the time.
- Every run writes a full trace that the visualizer can show live or replay.

## Tech stack

- Node.js and TypeScript (ES modules)
- Crawlee, Playwright and Cheerio
- DeepSeek for parsing, OpenAI for the quality gate
- MCP client for mi-vueltica-api
- Docker (Apify Playwright image)

## Requirements

- Node.js 24
- A running mi-vueltica-api with its MCP server, and an MCP token
- A DeepSeek API key

## Getting started

```bash
npm install
cp .env.example .env
AI_DRY_RUN=true MAX_ITEMS=2 npm run crawl mcj
```

Available sources are registered in `src/sources/index.ts` (currently `mcj`, `ucr`).
With `AI_DRY_RUN=true` only read-only MCP tools are available, so nothing is created.

## Commands

| Command | What it does |
|---|---|
| `npm run crawl <sourceId>` | Run one source (development, tsx) |
| `npm run build` then `npm run crawl:prod <sourceId>` | Run one source from the compiled build |
| `npm start` | Run every registered source in sequence |
| `npm run viz` | Run visualizer at <http://127.0.0.1:4000> |

Exit codes:

| Code | Meaning |
|---|---|
| 0 | Run completed |
| 1 | Fatal error (missing env, MCP unreachable, discovery failed) or every processed item failed |
| 2 | Missing or unknown `sourceId` |

## Configuration

Variables in `.env` (see `.env.example`):

| Variable | Purpose |
|---|---|
| `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL` | Parser model |
| `MCP_SERVER_URL`, `MCP_SERVER_TOKEN` | mi-vueltica-api MCP server. The token is a MODERATOR/ADMIN user JWT and expires after the API's `JWT_EXPIRES_IN` (default `7d`). A scheduled crawler then fails with exit code 1 until the token is renewed. |
| `SOURCE_UUID_<ID>` (e.g. `SOURCE_UUID_MCJ`) | UUID of the API source for that crawler source, saved as `sourceId` on created content (empty = no `sourceId`) |
| `MCP_ALLOWED_TOOLS` | Optional allowlist of MCP tools |
| `AI_DRY_RUN` | `true` exposes only read-only tools |
| `AI_MAX_STEPS`, `MAX_ITEMS` | Parser step limit and item limit (for testing) |
| `OPENAI_API_KEY` | Decisions quality gate (off when empty) |
| `USD_CRC_RATE` | Reference exchange rate, colones per US dollar |
| `RUNS_DIR` | Folder for run traces (default `./runs`, `off` disables them) |
| `VIZ_PORT` | Visualizer port (default 4000) |

## Project structure

```
src/
├── crawl.ts         # Runs one source
├── main.ts          # Runs every source
├── pipeline.ts      # Item pipeline
├── sources/         # Event sources (mcj)
├── decisions/       # Quality gate rules and thresholds
├── parsers/         # DeepSeek parser
├── mcp/             # MCP client for the API
├── telemetry/       # Run recorder
└── viz/             # Visualizer server
viz/                 # Visualizer UI (plain ES modules, no build step)
```

### Visualizer

Every run writes its trace to `runs/<timestamp>-<source>-<pid>.jsonl`: each item's extraction, prefilter, Decisions answers, every MCP tool call with its arguments and result, and the final action. `npm run viz` draws the pipeline as a workflow graph:

**Run → Discover → Extract → Prefilter → Decisions → AI Parser (one node per MCP tool) → Result → created / updated / skipped / failed**

- **Live:** a run started by cron appears on its own, and items move along the edges.
- **Node inspector:** click a node to see its stats and the input and output of each item.
- **Item trace:** click an item in the bottom strip to highlight its path. Esc clears it.
- **Replay:** plays back a finished run at 1x, 5x, 20x or 60x. Space toggles play.
- **Canvas:** drag to pan, scroll to zoom.

The server binds to localhost only, so it has no auth. Old files in `runs/` can be deleted at any time.

## Deployment

Scheduling happens outside this repo: point any scheduler at the command.

```cron
# crontab: mcj every 6 hours
0 */6 * * * cd /app && npm run crawl:prod mcj >> /var/log/crawl-mcj.log 2>&1
```

```powershell
# Windows Task Scheduler
schtasks /Create /TN "crawl-mcj" /SC HOURLY /MO 6 /TR "cmd /c cd /d D:\mi-vueltica\mi-vueltica-crawler && npm run crawl mcj >> logs\crawl-mcj.log 2>&1"
```

Do not let two runs of the same source overlap: the parser's duplicate check assumes items are processed one at a time.

## Documentation

- `src/sources/index.ts`: how to register a new source
- `.env.example`: every variable with its default
