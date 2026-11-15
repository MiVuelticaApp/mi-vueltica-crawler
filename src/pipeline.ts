import OpenAIDecisions from './decisions/OpenAIDecisions.js';
import type { ParseAction, ParseResult } from './interfaces/IAIParser.js';
import type IDecisions from './interfaces/IDecisions.js';
import type { DecisionAttributes, DecisionEvidence, Verdict } from './interfaces/IDecisions.js';
import type SourceAdapter from './interfaces/ISource.js';
import ApiMcpClient from './mcp/ApiMcpClient.js';
import { toolArgsPatch } from './mcp/toolArgs.js';
import DeepSeekParser from './parsers/DeepSeekParser.js';
import type { RunEvent } from './telemetry/events.js';
import { noopRecorder, type Recorder } from './telemetry/RunRecorder.js';

export type Counts = Record<ParseAction | 'rejected' | 'published', number>;

/** MCP tools that publish content. Called from code after a `publicar` verdict; hidden from the model. */
const PUBLISH_TOOLS = {
    event: { tool: 'publish_event', arg: 'eventId' },
    place: { tool: 'publish_place', arg: 'placeId' },
} as const;

export interface PipelineDeps {
    mcp: ApiMcpClient;
    parser: DeepSeekParser;
    decisions: IDecisions | null;
    dryRun: boolean;
    maxItems: number;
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
        hiddenTools: [PUBLISH_TOOLS.event.tool, PUBLISH_TOOLS.place.tool],
    });

    // Quality gate. Without OPENAI_API_KEY every item goes to the parser as before (pending moderation).
    const decisions: IDecisions | null = env('OPENAI_API_KEY')
        ? new OpenAIDecisions({
              apiKey: env('OPENAI_API_KEY')!,
              tipoCambioUSD: env('USD_CRC_RATE') ? Number(env('USD_CRC_RATE')) : 505,
          })
        : null;
    if (!decisions) console.warn('OPENAI_API_KEY not set — Decisions quality gate disabled.');
    else if (!dryRun && !tools.some((t) => t.name === PUBLISH_TOOLS.event.tool)) {
        console.warn(`${PUBLISH_TOOLS.event.tool} not exposed by MCP — "publicar" items will stay PENDING.`);
    }

    return { mcp, parser, decisions, dryRun, maxItems, mcpTools: tools.map((t) => t.name) };
}

/** Runs the full pipeline for one source: discover → extract → prefilter → decisions → parser (MCP tools). */
export async function runSource(source: SourceAdapter, deps: PipelineDeps, recorder: Recorder = noopRecorder): Promise<Counts> {
    const { mcp, parser, decisions, dryRun, maxItems } = deps;
    const sourceUuid = env(`SOURCE_UUID_${source.id.toUpperCase()}`);
    if (!sourceUuid) console.warn(`[${source.id}] SOURCE_UUID_${source.id.toUpperCase()} not set — content is saved without sourceId.`);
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
            let attributes: DecisionAttributes | null = null;
            let evidence: DecisionEvidence | null = null;
            if (decisions && source.toEvidence) {
                try {
                    evidence = source.toEvidence(raw);
                    const decision = await decisions.decide(evidence);
                    verdict = decision.verdict;
                    attributes = decision;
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
                // Without a start time the parser sends midnight (prompt rule 4); a moderator has to confirm it.
                if (verdict === 'publicar' && evidence && !evidence.startTime) {
                    verdict = 'moderacion';
                    console.log(`[${source.id}] publicar → moderacion ${externalId} — sin hora de inicio`);
                }
            }

            const result = await parser.parse(
                { source: source.id, externalId, url, raw, patchArgs: toolArgsPatch({ attributes, sourceUuid }) },
                { onToolCall: (c) => recorder.emit({ type: 'item.tool_call', seq, ...c }) },
            );
            counts[result.action]++;
            const published =
                verdict === 'publicar' && !dryRun && (result.action === 'created' || result.action === 'updated')
                    ? await publishItem(mcp, deps.mcpTools, seq, source.id, result, recorder)
                    : false;
            if (published) counts.published++;
            recorder.emit({
                ...resultEvent(seq, result.action, result.reason, itemStart),
                eventId: result.eventId ?? null,
                placeId: result.placeId ?? null,
                published,
            });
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
    return { type: 'item.result', seq, action, reason, eventId: null, placeId: null, published: false, durationMs: Date.now() - start };
}

/**
 * Publishes a created/updated item after a `publicar` verdict. The place is published only when this item
 * created it — an existing PENDING place is left for moderators. Tools the MCP server doesn't expose are skipped
 * (createDeps already warned). Failures keep the item PENDING; they never fail the item. Returns whether the
 * event was published.
 */
async function publishItem(
    mcp: ApiMcpClient,
    mcpTools: string[],
    seq: number,
    sourceId: string,
    result: ParseResult,
    recorder: Recorder,
): Promise<boolean> {
    const targets: { target: keyof typeof PUBLISH_TOOLS; id: string }[] = [];
    if (result.eventId) targets.push({ target: 'event', id: result.eventId });
    if (result.placeId && result.toolCalls.some((c) => c.name === 'create_place' && c.ok)) {
        targets.push({ target: 'place', id: result.placeId });
    }

    let eventPublished = false;
    for (const { target, id } of targets) {
        const { tool, arg } = PUBLISH_TOOLS[target];
        if (!mcpTools.includes(tool)) continue;
        const res = await mcp.callTool(tool, { [arg]: id });
        recorder.emit({ type: 'item.publish', seq, target, id, ok: !res.isError, result: res.text });
        if (res.isError) console.warn(`[${sourceId}] could not publish ${target}=${id}: ${res.text.slice(0, 200)}`);
        else console.log(`[${sourceId}] published ${target}=${id}`);
        if (target === 'event') eventPublished = !res.isError;
    }
    return eventPublished;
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
