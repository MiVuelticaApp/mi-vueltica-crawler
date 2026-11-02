// Usage: npm run crawl <sourceId>   (prod: npm run crawl:prod <sourceId>)
// Runs the full pipeline for one source. Meant to be triggered by an external scheduler (cron, k8s CronJob, …).
// Exit codes: 0 ok · 1 fatal error or every item failed · 2 bad usage.
import { createDeps, isBrokenRun, loadEnv, runSource, runStartEvent, type Counts, type PipelineDeps } from './pipeline.js';
import { SOURCES } from './sources/index.js';
import { RunRecorder } from './telemetry/RunRecorder.js';

const available = Object.keys(SOURCES).join(', ');
const sourceId = process.argv[2]?.trim();

if (!sourceId) {
    console.error(`Usage: npm run crawl <sourceId>  (available: ${available})`);
    process.exit(2);
}
const source = SOURCES[sourceId];
if (!source) {
    console.error(`Unknown source "${sourceId}". Available: ${available}`);
    process.exit(2);
}

let exitCode = 0;
let deps: PipelineDeps | undefined;
let counts: Counts | null = null;
let fatal: string | undefined;
let started = false;
const startedAt = Date.now();

loadEnvSafe();
const recorder = RunRecorder.start(source.id);
try {
    loadEnv();
    deps = await createDeps();
    recorder.emit(runStartEvent(source, deps, recorder.runId ?? ''));
    started = true;
    console.log(`[${source.id}] crawl started at ${new Date(startedAt).toISOString()}${recorder.runId ? ` (run ${recorder.runId})` : ''}`);
    counts = await runSource(source, deps, recorder);
    if (isBrokenRun(counts)) {
        console.error(`[${source.id}] every processed item failed`);
        exitCode = 1;
    }
} catch (err) {
    fatal = err instanceof Error ? err.message : String(err);
    console.error(`[${sourceId}] crawl aborted:`, fatal);
    exitCode = 1;
} finally {
    if (!started) recorder.emit(runStartEvent(source, null, recorder.runId ?? ''));
    recorder.emit({ type: 'run.end', counts, exitCode, durationMs: Date.now() - startedAt, ...(fatal ? { error: fatal } : {}) });
    await deps?.mcp.close().catch(() => {});
    console.log(`[${sourceId}] finished in ${((Date.now() - startedAt) / 1000).toFixed(1)}s (exit ${exitCode})`);
}
// Exit explicitly so lingering handles never keep a scheduled job hanging.
process.exit(exitCode);

/** Loads .env early so RUNS_DIR is honored even when required vars are missing. */
function loadEnvSafe() {
    try {
        process.loadEnvFile();
    } catch {
        // No .env file.
    }
}
