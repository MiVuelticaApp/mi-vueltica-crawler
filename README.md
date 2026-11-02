# mi-vueltica-crawler

Crawls event sources and runs each item through the pipeline:
**source (discover/extract/prefilter) → Decisions quality gate → DeepSeek parser → MCP tools** (create/update events and places).

Copy `.env.example` to `.env` and fill it in.

## Running one source

```sh
npm run crawl <sourceId>        # dev (tsx)
npm run build && npm run crawl:prod <sourceId>   # compiled
```

Available sources are registered in `src/sources/index.ts` (currently `mcj`).

Handy for testing: `AI_DRY_RUN=true MAX_ITEMS=2 npm run crawl mcj`. In this mode only read-only MCP tools are available, so nothing is created.

`npm start` runs every registered source in sequence.

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0 | Run completed |
| 1 | Fatal error (missing env, MCP unreachable, discovery failed) or every processed item failed |
| 2 | Missing or unknown `sourceId` |

## Scheduling

Scheduling happens outside this repo. Point any scheduler at the command. Examples:

```cron
# crontab: mcj every 6 hours
0 */6 * * * cd /app && npm run crawl:prod mcj >> /var/log/crawl-mcj.log 2>&1
```

```powershell
# Windows Task Scheduler
schtasks /Create /TN "crawl-mcj" /SC HOURLY /MO 6 /TR "cmd /c cd /d D:\mi-vueltica\mi-vueltica-crawler && npm run crawl mcj >> logs\crawl-mcj.log 2>&1"
```

Don't let two runs of the same source overlap: the parser's duplicate check assumes items are processed one at a time.
