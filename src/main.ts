// Runs every registered source in sequence. For a single source use `npm run crawl <sourceId>`.
import { createDeps, isBrokenRun, loadEnv, runSource, runStartEvent, type Counts, type PipelineDeps } from './pipeline.js';
import { SOURCES } from './sources/index.js';
import { RunRecorder } from './telemetry/RunRecorder.js';

let exitCode = 0;
let deps: PipelineDeps | undefined;
try {
    loadEnv();
    deps = await createDeps();
    for (const source of Object.values(SOURCES)) {
        const recorder = RunRecorder.start(source.id);
        const startedAt = Date.now();
        let counts: Counts | null = null;
        let error: string | undefined;
        recorder.emit(runStartEvent(source, deps, recorder.runId ?? ''));
        try {
            counts = await runSource(source, deps, recorder);
            if (isBrokenRun(counts)) exitCode = 1;
        } catch (err) {
            exitCode = 1;
            error = err instanceof Error ? err.message : String(err);
            console.error(`[${source.id}] aborted:`, error);
        }
        recorder.emit({
            type: 'run.end',
            counts,
            exitCode: error || (counts && isBrokenRun(counts)) ? 1 : 0,
            durationMs: Date.now() - startedAt,
            ...(error ? { error } : {}),
        });
    }
} catch (err) {
    console.error(err instanceof Error ? err.message : err);
    exitCode = 1;
} finally {
    await deps?.mcp.close().catch(() => {});
}
process.exit(exitCode);
