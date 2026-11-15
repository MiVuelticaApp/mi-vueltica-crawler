// Local run visualizer: `npm run viz` → http://127.0.0.1:4000
// Reads the JSONL files written by each crawl run (see src/telemetry) and streams new lines over SSE.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { RecordedEvent } from '../telemetry/events.js';
import { runsDir } from '../telemetry/RunRecorder.js';

try {
    process.loadEnvFile();
} catch {
    // No .env file.
}

const PORT = Number(process.env.VIZ_PORT?.trim() || 4000);
const HOST = '127.0.0.1';
const POLL_MS = 500;
const RUN_ID = /^[\w.-]+$/;
const DIR = runsDir() ?? join(process.cwd(), 'runs');
const STATIC_DIR = fileURLToPath(new URL('../../viz/', import.meta.url));
const STATIC_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
};

type RunStatus = 'running' | 'done' | 'crashed';

interface RunSummary {
    id: string;
    source: string | null;
    startedAt: string | null;
    durationMs: number | null;
    status: RunStatus;
    dryRun: boolean;
    exitCode: number | null;
    items: number;
    counts: Record<string, number>;
    error: string | null;
}

// ---------- run files ----------

function runFile(id: string): string | null {
    if (!RUN_ID.test(id) || id.includes('..')) return null;
    const file = join(DIR, `${id}.jsonl`);
    return existsSync(file) ? file : null;
}

function parseLines(text: string): RecordedEvent[] {
    const out: RecordedEvent[] = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
            out.push(JSON.parse(line));
        } catch {
            // Partial line being written right now.
        }
    }
    return out;
}

function pidAlive(pid: unknown): boolean {
    if (typeof pid !== 'number') return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
}

const summaryCache = new Map<string, { key: string; summary: RunSummary }>();

function summarize(id: string, file: string): RunSummary {
    const st = statSync(file);
    const key = `${st.size}:${st.mtimeMs}`;
    const cached = summaryCache.get(id);
    // Finished runs never change; unfinished ones need a fresh pid check each time.
    if (cached && cached.key === key && cached.summary.status === 'done') return cached.summary;

    const events = parseLines(readFileSync(file, 'utf8'));
    const start = events.find((e) => e.type === 'run.start');
    const end = events.find((e) => e.type === 'run.end');
    const counts: Record<string, number> = {};
    let items = 0;
    for (const e of events) {
        if (e.type === 'item.discovered') items++;
        if (e.type === 'item.result') counts[e.action] = (counts[e.action] ?? 0) + 1;
        if (e.type === 'item.error') counts.failed = (counts.failed ?? 0) + 1;
    }
    const firstT = events[0]?.t ?? null;
    const lastT = events[events.length - 1]?.t ?? null;
    const summary: RunSummary = {
        id,
        source: start?.type === 'run.start' ? start.source : (id.split('-')[2] ?? null),
        startedAt: firstT,
        durationMs: end?.type === 'run.end' ? end.durationMs : firstT && lastT ? Date.parse(lastT) - Date.parse(firstT) : null,
        status: end ? 'done' : pidAlive(start?.type === 'run.start' ? start.pid : Number(id.split("-").pop())) ? 'running' : 'crashed',
        dryRun: start?.type === 'run.start' ? start.dryRun : false,
        exitCode: end?.type === 'run.end' ? end.exitCode : null,
        items,
        counts,
        error: end?.type === 'run.end' ? (end.error ?? null) : null,
    };
    summaryCache.set(id, { key, summary });
    return summary;
}

function listRuns(): RunSummary[] {
    if (!existsSync(DIR)) return [];
    return readdirSync(DIR)
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => f.slice(0, -'.jsonl'.length))
        .sort()
        .reverse()
        .flatMap((id) => {
            try {
                return [summarize(id, join(DIR, `${id}.jsonl`))];
            } catch {
                return [];
            }
        });
}

function dirSignature(): string {
    if (!existsSync(DIR)) return '';
    return readdirSync(DIR)
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => {
            try {
                return `${f}:${statSync(join(DIR, f)).size}`;
            } catch {
                return f;
            }
        })
        .join('|');
}

// ---------- HTTP ----------

function json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
}

function sse(req: IncomingMessage, res: ServerResponse): (event: string, data: unknown) => void {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => clearInterval(ping));
    return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** Streams a run file: everything written so far, then new lines as they are appended. */
function streamRun(req: IncomingMessage, res: ServerResponse, file: string) {
    const send = sse(req, res);
    let offset = 0;
    let partial = '';
    let busy = false;
    let closed = false;

    const pump = async () => {
        if (busy || closed) return;
        busy = true;
        try {
            const { size } = statSync(file);
            if (size > offset) {
                const fh = await open(file, 'r');
                try {
                    const buf = Buffer.alloc(size - offset);
                    await fh.read(buf, 0, buf.length, offset);
                    offset = size;
                    const text = partial + buf.toString('utf8');
                    const lastNl = text.lastIndexOf('\n');
                    partial = text.slice(lastNl + 1);
                    const events = parseLines(text.slice(0, lastNl + 1));
                    if (events.length) send('events', events);
                    if (events.some((e) => e.type === 'run.end')) send('end', {});
                } finally {
                    await fh.close();
                }
            }
        } catch {
            // File rotated/removed; keep polling.
        } finally {
            busy = false;
        }
    };

    void pump();
    const timer = setInterval(pump, POLL_MS);
    req.on('close', () => {
        closed = true;
        clearInterval(timer);
    });
}

/** Notifies the page whenever any run file appears or grows. */
function streamIndex(req: IncomingMessage, res: ServerResponse) {
    const send = sse(req, res);
    let sig = dirSignature();
    const timer = setInterval(() => {
        const next = dirSignature();
        if (next !== sig) {
            sig = next;
            send('runs-changed', {});
        }
    }, POLL_MS * 2);
    req.on('close', () => clearInterval(timer));
}

/** Serves files from viz/ only: whitelisted extensions, no escaping the folder. */
function serveStatic(res: ServerResponse, rel: string) {
    const file = resolve(STATIC_DIR, rel);
    const inside = relative(STATIC_DIR, file);
    const type = STATIC_TYPES[extname(file).toLowerCase()];
    if (!type || !inside || inside.startsWith('..') || inside.includes(`..${sep}`) || !existsSync(file) || !statSync(file).isFile()) {
        return json(res, 404, { error: 'not found' });
    }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    createReadStream(file).pipe(res);
}

const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    let parts: string[];
    try {
        parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
        return json(res, 400, { error: 'bad path' });
    }

    if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });

    if (parts[0] !== 'api') return serveStatic(res, url.pathname === '/' ? 'index.html' : parts.join('/'));
    if (url.pathname === '/api/runs') return json(res, 200, { dir: DIR, runs: listRuns() });
    if (url.pathname === '/api/stream') return streamIndex(req, res);

    if (parts[0] === 'api' && parts[1] === 'runs' && parts.length === 4) {
        const file = runFile(parts[2]);
        if (!file) return json(res, 404, { error: 'run not found' });
        if (parts[3] === 'events') return json(res, 200, parseLines(readFileSync(file, 'utf8')));
        if (parts[3] === 'stream') return streamRun(req, res, file);
    }
    json(res, 404, { error: 'not found' });
});

server.listen(PORT, HOST, () => {
    console.log(`Visualizer on http://${HOST}:${PORT}  (reading ${DIR})`);
});
