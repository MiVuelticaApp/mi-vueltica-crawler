import OpenAIDecisions from './decisions/OpenAIDecisions.js';
import type { ParseAction } from './interfaces/IAIParser.js';
import type IDecisions from './interfaces/IDecisions.js';
import type { Verdict } from './interfaces/IDecisions.js';
import type SourceAdapter from './interfaces/ISource.js';
import ApiMcpClient from './mcp/ApiMcpClient.js';
import DeepSeekParser from './parsers/DeepSeekParser.js';
import type { RunEvent } from './telemetry/events.js';
import { noopRecorder, type Recorder } from './telemetry/RunRecorder.js';

export type Counts = Record<ParseAction | 'rejected' | 'published', number>;

export interface PipelineDeps {
    mcp: ApiMcpClient;
    parser: DeepSeekParser;
    decisions: IDecisions | null;
    dryRun: boolean;
    maxItems: number;
    publishStatus: string;
    mcpTools: string[];
}

export const env = (name: string) => process.env[name]?.trim() || undefined;

/** Loads .env if present (real environment variables take precedence) and checks required vars. */
export function loadEnv(): void {
    try {
        process.loadEnvFile();
    } catch {
        // No .env file — rely on the process environment.
    }

    const missing = ['DEEPSEEK_API_KEY', 'MCP_SERVER_URL'].filter((name) => !env(name));
    if (missing.length) {
        throw new Error(`Missing required env vars: ${missing.join(', ')}. See .env.example.`);
    }
}

/** Connects to MCP and builds the parser and (optional) decisions gate. Caller must `mcp.close()`. */
export async function createDeps(): Promise<PipelineDeps> {
    const dryRun = env('AI_DRY_RUN') === 'true';
    const maxItems = env('MAX_ITEMS') ? Number(env('MAX_ITEMS')) : Infinity;

    const mcp = new ApiMcpClient({
        url: env('MCP_SERVER_URL')!,
        token: env('MCP_SERVER_TOKEN'),
        allowedTools: env('MCP_ALLOWED_TOOLS')?.split(',').map((s) => s.trim()).filter(Boolean),
        readOnly: dryRun,
    });
    await mcp.connect();

    const tools = await mcp.listTools();
    console.log(`MCP connected${dryRun ? ' (dry run)' : ''} — tools: ${tools.map((t) => t.name).join(', ') || '(none)'}`);

    const parser = new DeepSeekParser(mcp, {
        apiKey: env('DEEPSEEK_API_KEY')!,
        model: env('DEEPSEEK_MODEL'),
        maxSteps: env('AI_MAX_STEPS') ? Number(env('AI_MAX_STEPS')) : undefined,
        dryRun,
        statusTools: env('PUBLISH_STATUS_TOOLS')?.split(',').map((s) => s.trim()).filter(Boolean),
    });

    // Quality gate. Without OPENAI_API_KEY every item goes to the parser as before (pending moderation).
    const decisions: IDecisions | null = env('OPENAI_API_KEY')
        ? new OpenAIDecisions({
              apiKey: env('OPENAI_API_KEY')!,
              tipoCambioUSD: env('USD_CRC_RATE') ? Number(env('USD_CRC_RATE')) : 505,
          })
        : null;
    if (!decisions) console.warn('OPENAI_API_KEY not set — Decisions quality gate disabled.');

    return { mcp, parser, decisions, dryRun, maxItems, publishStatus: env('PUBLISH_STATUS') ?? 'PUBLISHED', mcpTools: tools.map((t) => t.name) };
}

/** Runs the full pipeline for one source: discover → extract → prefilter → decisions → parser (MCP tools). */
export async function runSource(source: SourceAdapter, deps: PipelineDeps, recorder: Recorder = noopRecorder): Promise<Counts> {
    const { parser, decisions, dryRun, maxItems, publishStatus } = deps;
    const counts: Counts = { created: 0, updated: 0, skipped: 0, failed: 0, rejected: 0, published: 0 };
    let processed = 0;

    // Items are processed sequentially so duplicate checks see what the previous item created.
    for await (const { url, externalId } of source.discover()) {
        if (processed >= maxItems) break;
        const seq = ++processed;
        const itemStart = Date.now();
        recorder.emit({ type: 'item.discovered', seq, externalId, url });

        try {
            const raw = await source.extract(url);
            recorder.emit(extractedEvent(seq, source, raw));
            const reason = source.prefilter?.(raw) ?? null;
            recorder.emit({ type: 'item.prefilter', seq, reason });
            if (reason) {
                counts.rejected++;
                console.warn(`[${source.id}] rejected (${reason}) ${externalId}`);
                recorder.emit(resultEvent(seq, 'rejected', `Prefilter: ${reason}`, itemStart));
                continue;
            }

            let verdict: Verdict = 'moderacion';
            if (decisions && source.toEvidence) {
                try {
                    const evidence = source.toEvidence(raw);
                    const decision = await decisions.decide(evidence);
                    verdict = decision.verdict;
                    recorder.emit({
                        type: 'item.decision',
                        seq,
                        verdict,
                        reasons: decision.reasons,
                        priceTier: decision.priceTier,
                        audiences: decision.audiences,
                        freeFor: decision.freeFor,
                        wheelchairAccessible: decision.wheelchairAccessible,
                        answers: decision.raw,
                        evidence,
                    });
                    const chips = [
                        decision.priceTier,
                        ...decision.audiences,
                        ...decision.freeFor.map((g) => `gratis:${g}`),
                        decision.wheelchairAccessible && 'accesible',
                    ].filter(Boolean);
                    console.log(
                        `[${source.id}] decision ${verdict} ${externalId}` +
                            (decision.reasons.length ? ` — ${decision.reasons.join('; ')}` : '') +
                            (chips.length ? ` [${chips.join(', ')}]` : ''),
                    );
                } catch (err) {
                    recorder.emit({ type: 'item.decision_error', seq, message: err instanceof Error ? err.message : String(err) });
                    console.warn(`[${source.id}] decision failed ${externalId}, sending to moderation:`, err instanceof Error ? err.message : err);
                }
                if (verdict === 'rechazar') {
                    counts.rejected++;
                    recorder.emit(resultEvent(seq, 'rejected', 'Rechazado por Decisions', itemStart));
                    continue;
                }
            }

            const status = verdict === 'publicar' ? publishStatus : undefined;
            const result = await parser.parse(
                { source: source.id, externalId, url, raw, status },
                { onToolCall: (c) => recorder.emit({ type: 'item.tool_call', seq, ...c }) },
            );
            counts[result.action]++;
            recorder.emit({
                ...resultEvent(seq, result.action, result.reason, itemStart),
                eventId: result.eventId ?? null,
                placeId: result.placeId ?? null,
                status: status ?? null,
            });
            if (status && !dryRun && (result.action === 'created' || result.action === 'updated')) counts.published++;
            const ids = [result.eventId && `event=${result.eventId}`, result.placeId && `place=${result.placeId}`].filter(Boolean).join(' ');
            const tools = result.toolCalls.map((c) => (c.ok ? c.name : `${c.name}!`)).join(' → ');
            console.log(`[${source.id}] ${result.action} ${externalId}${ids ? ` (${ids})` : ''} — ${result.reason}`);
            if (tools) console.log(`    tools: ${tools}`);
        } catch (err) {
            counts.failed++;
            recorder.emit({ type: 'item.error', seq, message: err instanceof Error ? err.message : String(err), durationMs: Date.now() - itemStart });
            console.error(`[${source.id}] failed ${url}:`, err instanceof Error ? err.message : err);
        }
    }

    console.log(`[${source.id}] done —`, Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', '));
    return counts;
}

/** True when the run produced failures and nothing else useful — signals a broken run to cron/monitoring. */
export function isBrokenRun(c: Counts): boolean {
    return c.failed > 0 && c.created + c.updated + c.skipped === 0;
}

function resultEvent(seq: number, action: string, reason: string, start: number): Extract<RunEvent, { type: 'item.result' }> {
    return { type: 'item.result', seq, action, reason, eventId: null, placeId: null, status: null, durationMs: Date.now() - start };
}

function extractedEvent(seq: number, source: SourceAdapter, raw: unknown): RunEvent {
    let ev: ReturnType<NonNullable<SourceAdapter['toEvidence']>> | null = null;
    try {
        ev = source.toEvidence?.(raw) ?? null;
    } catch {
        // Best effort: the trace just shows fewer fields.
    }
    return {
        type: 'item.extracted',
        seq,
        title: ev?.title || null,
        startDate: [ev?.startDate, ev?.startTime].filter(Boolean).join(' ') || null,
        venue: ev?.venue ?? null,
        imageUrl: ev?.imageUrl ?? null,
        raw,
    };
}

/** The `run.start` event for a run; `deps` is null when setup failed before MCP connected. */
export function runStartEvent(source: SourceAdapter, deps: PipelineDeps | null, runId: string): RunEvent {
    return {
        type: 'run.start',
        runId,
        source: source.id,
        pid: process.pid,
        dryRun: deps?.dryRun ?? env('AI_DRY_RUN') === 'true',
        maxItems: deps && Number.isFinite(deps.maxItems) ? deps.maxItems : null,
        decisionsEnabled: Boolean(deps?.decisions),
        mcpTools: deps?.mcpTools ?? [],
    };
}
