# mi-vueltica-crawler

Crawls event sources and runs each item through the pipeline:
**source (discover/extract/prefilter) → Decisions quality gate → DeepSeek parser → MCP tools** (create/update events and places).

Copy `.env.example` to `.env` and fill it in.

## Running one source

```sh
npm run crawl <sourceId>        # dev (tsx)
npm run build && npm run crawl:prod <sourceId>   # compiled
```

Available sources are registered in `src/sources/index.ts` (currently `mcj`, `ucr`).

Handy for testing: `AI_DRY_RUN=true MAX_ITEMS=2 npm run crawl mcj`. In this mode only read-only MCP tools are available, so nothing is created.

`npm start` runs every registered source in sequence.

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0 | Run completed |
| 1 | Fatal error (missing env, MCP unreachable, discovery failed) or every processed item failed |
| 2 | Missing or unknown `sourceId` |

## Visualizer

Every run writes its full trace to `runs/<timestamp>-<source>-<pid>.jsonl`. That covers each item's extraction, prefilter, Decisions answers, every MCP tool call with args and result, and the final action. Set `RUNS_DIR` to change the folder, or `RUNS_DIR=off` to disable it.

```sh
npm run viz        # http://127.0.0.1:4000 (VIZ_PORT to change)
```

The page draws the pipeline as a workflow graph, in the style of n8n:

**Run → Discover → Extract → Prefilter → Decisions → AI Parser (⇄ one node per MCP tool) → Result → created / updated / skipped / failed**

There are side branches for prefilter rejections, Decisions rejections and errors.

- **Live:** a run started by cron appears by itself. Nodes spin while an item is inside them, and tokens flow along the edges as items move. Edge labels count items, and the Decisions → Parser edge is split into *publicar* and *moderación*.
- **Node inspector:** click a node to see its stats and the items that reached it, with the **Input | Output** of that node for each item. That covers the raw extraction, the Decisions evidence and answers, and every MCP call's args and result.
- **Item trace:** click an item in the bottom strip to light up its path and see it stage by stage. Esc clears it.
- **Replay:** ▶ plays back a finished run at 1×, 5×, 20× or 60×. The scrubber jumps to any moment. Space toggles play.
- **Canvas:** drag to pan, scroll to zoom, ⤢ to fit.

The UI is plain ES modules in `viz/` with no build step. The server binds to localhost only, so it has no auth. Delete old files in `runs/` whenever you like.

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
