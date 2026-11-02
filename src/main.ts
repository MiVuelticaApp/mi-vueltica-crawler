// Runs every registered source in sequence. For a single source use `npm run crawl <sourceId>`.
import { createDeps, isBrokenRun, loadEnv, runSource, type PipelineDeps } from './pipeline.js';
import { SOURCES } from './sources/index.js';

let exitCode = 0;
let deps: PipelineDeps | undefined;
try {
    loadEnv();
    deps = await createDeps();
    for (const source of Object.values(SOURCES)) {
        try {
            if (isBrokenRun(await runSource(source, deps))) exitCode = 1;
        } catch (err) {
            exitCode = 1;
            console.error(`[${source.id}] aborted:`, err instanceof Error ? err.message : err);
        }
    }
} catch (err) {
    console.error(err instanceof Error ? err.message : err);
    exitCode = 1;
} finally {
    await deps?.mcp.close().catch(() => {});
}
process.exit(exitCode);
