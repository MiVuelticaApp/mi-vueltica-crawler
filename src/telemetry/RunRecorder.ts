import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { RunEvent } from './events.js';

const MAX_STRING = 4_000;
const MAX_DESCRIPTION = 1_000;

export interface Recorder {
    readonly runId: string | null;
    emit(event: RunEvent): void;
}

/** Directory where run files live, or null when recording is disabled (RUNS_DIR=off). */
export function runsDir(): string | null {
    const dir = process.env.RUNS_DIR?.trim() || 'runs';
    return dir.toLowerCase() === 'off' ? null : resolve(dir);
}

function stamp(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Truncates long strings anywhere in a JSON-able value so run files stay small. */
function clip(value: unknown, depth = 0): unknown {
    if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}… [+${value.length - MAX_STRING} chars]` : value;
    if (depth > 8 || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((v) => clip(v, depth + 1));
    return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [
            k,
            k === 'description' && typeof v === 'string' && v.length > MAX_DESCRIPTION ? `${v.slice(0, MAX_DESCRIPTION)}…` : clip(v, depth + 1),
        ]),
    );
}

/** Appends events synchronously so a crashed run still leaves a readable file. */
export class RunRecorder implements Recorder {
    private constructor(
        readonly runId: string,
        private readonly file: string,
    ) {}

    static start(source: string): Recorder {
        const dir = runsDir();
        if (!dir) return noopRecorder;
        mkdirSync(dir, { recursive: true });
        const runId = `${stamp(new Date())}-${source}-${process.pid}`;
        return new RunRecorder(runId, join(dir, `${runId}.jsonl`));
    }

    emit(event: RunEvent): void {
        try {
            appendFileSync(this.file, `${JSON.stringify({ t: new Date().toISOString(), ...(clip(event) as object) })}\n`);
        } catch (err) {
            // Telemetry must never break a crawl.
            console.warn('[recorder] could not write event:', err instanceof Error ? err.message : err);
        }
    }
}

export const noopRecorder: Recorder = { runId: null, emit() {} };
