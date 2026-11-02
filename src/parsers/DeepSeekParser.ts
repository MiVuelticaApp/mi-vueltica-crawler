import type IAIParser from '../interfaces/IAIParser.js';
import type { ParseAction, ParseHooks, ParseInput, ParseResult } from '../interfaces/IAIParser.js';
import type ApiMcpClient from '../mcp/ApiMcpClient.js';

const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const MAX_API_ATTEMPTS = 3;
const API_TIMEOUT_MS = 120_000;
const MAX_TOOL_RESULT_CHARS = 20_000;
const MAX_DESCRIPTION_CHARS = 4_000;
const ACTIONS: ParseAction[] = ['created', 'updated', 'skipped', 'failed'];

export interface DeepSeekParserOptions {
    apiKey: string;
    model?: string;
    maxSteps?: number;
    /** When true, the model only has read-only tools and must not claim to have created anything. */
    dryRun?: boolean;
    /** Tools whose `status` argument is controlled by code (see ParseInput.status). */
    statusTools?: string[];
}

type ChatMessage =
    | { role: 'system' | 'user'; content: string }
    | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
    | { role: 'tool'; tool_call_id: string; content: string };

interface ToolCall {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
}

const SYSTEM_PROMPT = `Eres el agente de ingesta de "Mi Vueltica", una app de eventos y lugares de Costa Rica.
Recibes UN evento crudo extraído de una fuente web (JSON) y debes registrarlo en la API usando EXCLUSIVAMENTE las herramientas disponibles.

Reglas:
1. Categorías: consulta la lista de categorías con la herramienta correspondiente y usa solo un id existente. Nunca inventes ids.
2. Duplicados: ANTES de crear, busca si ya existe un evento con el mismo título (o muy similar) y la misma fecha de inicio. Si existe y no cambió nada relevante, no crees nada y responde action "skipped". Si existe pero cambió (fechas, descripción, lugar), actualízalo si hay herramienta para ello y responde "updated".
3. Lugar: si el evento tiene un lugar físico, búscalo por nombre y/o coordenadas. Si no existe, créalo. El cantón usa el código INEC (id = provincia*100 + cantón, p.ej. 101 = San José, 301 = Cartago); si no estás seguro del cantón, dedúcelo de las coordenadas o del nombre del lugar.
4. Fechas: envíalas en ISO 8601 UTC (las fuentes de Costa Rica suelen venir en -06:00: suma 6 horas). endsAt debe ser >= startsAt; si no hay fecha de fin, omítela.
5. targetAudience: uno de EVERYONE, CHILDREN, ADULTS, SENIORS (por defecto EVERYONE, usa los demás solo si la fuente lo indica claramente).
6. Descripción: texto limpio en español, sin emojis decorativos innecesarios; conserva datos útiles (precio, venta de entradas, edad recomendada).
7. Si una herramienta devuelve error, lee el mensaje y corrige los argumentos. No repitas exactamente la misma llamada fallida.
8. Todo lo que crees queda pendiente de moderación; no intentes publicarlo.

Cuando termines, responde SOLO con un JSON (sin texto adicional ni bloques de código):
{"action": "created" | "updated" | "skipped" | "failed", "eventId": "<id o null>", "placeId": "<id o null>", "reason": "<explicación breve>"}`;

const DRY_RUN_NOTE = `

MODO PRUEBA: solo tienes herramientas de lectura. No puedes crear ni actualizar nada. Investiga igual (categorías, duplicados, lugar) y en "reason" describe exactamente qué habrías creado o actualizado y con qué datos. Usa action "skipped" si ya existe, o "created"/"updated" para indicar lo que harías.`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export default class DeepSeekParser implements IAIParser {
    private readonly model: string;
    private readonly maxSteps: number;
    private readonly statusTools: Set<string>;

    constructor(
        private readonly mcp: ApiMcpClient,
        private readonly options: DeepSeekParserOptions,
    ) {
        this.model = options.model || 'deepseek-chat';
        this.maxSteps = options.maxSteps ?? 12;
        this.statusTools = new Set(options.statusTools ?? ['create_event', 'update_event']);
    }

    async parse(input: ParseInput, hooks?: ParseHooks): Promise<ParseResult> {
        const toolCalls: ParseResult['toolCalls'] = [];
        const tools = (await this.mcp.listTools()).map((t) => ({
            type: 'function' as const,
            function: { name: t.name, description: t.description ?? '', parameters: t.inputSchema },
        }));

        const messages: ChatMessage[] = [
            { role: 'system', content: SYSTEM_PROMPT + (this.options.dryRun ? DRY_RUN_NOTE : '') },
            { role: 'user', content: JSON.stringify(compactInput(input)) },
        ];

        try {
            for (let step = 0; step < this.maxSteps; step++) {
                const reply = await this.chat(messages, tools);
                messages.push(reply);

                if (!reply.tool_calls?.length) {
                    return { ...parseFinalAnswer(reply.content), toolCalls };
                }

                for (const call of reply.tool_calls) {
                    let args: Record<string, unknown> = {};
                    let result;
                    try {
                        args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
                        if (this.statusTools.has(call.function.name)) {
                            // Publishing is decided in code, never by the model.
                            delete args.status;
                            if (input.status) args.status = input.status;
                        }
                        result = await this.mcp.callTool(call.function.name, args);
                    } catch (err) {
                        result = { isError: true, text: `Invalid tool arguments: ${(err as Error).message}` };
                    }
                    toolCalls.push({ name: call.function.name, ok: !result.isError });
                    try {
                        hooks?.onToolCall?.({ step, name: call.function.name, args, ok: !result.isError, result: result.text });
                    } catch {
                        // Observers never affect parsing.
                    }
                    messages.push({
                        role: 'tool',
                        tool_call_id: call.id,
                        content: (result.isError ? 'ERROR: ' : '') + result.text.slice(0, MAX_TOOL_RESULT_CHARS),
                    });
                }
            }
            return { action: 'failed', reason: `Max steps (${this.maxSteps}) reached without a final answer`, toolCalls };
        } catch (err) {
            return { action: 'failed', reason: err instanceof Error ? err.message : String(err), toolCalls };
        }
    }

    private async chat(messages: ChatMessage[], tools: unknown[]): Promise<Extract<ChatMessage, { role: 'assistant' }>> {
        const body = JSON.stringify({
            model: this.model,
            messages,
            ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
            temperature: 0,
        });

        for (let attempt = 1; ; attempt++) {
            let retryable = true;
            try {
                const res = await fetch(DEEPSEEK_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.options.apiKey}` },
                    body,
                    signal: AbortSignal.timeout(API_TIMEOUT_MS),
                });
                if (!res.ok) {
                    retryable = res.status === 429 || res.status >= 500;
                    throw new Error(`DeepSeek HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
                }
                const data: any = await res.json();
                const msg = data?.choices?.[0]?.message;
                if (!msg) throw new Error('DeepSeek returned no message');
                return { role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls?.length ? msg.tool_calls : undefined };
            } catch (err) {
                if (!retryable || attempt >= MAX_API_ATTEMPTS) throw err;
                await sleep(2000 * attempt);
            }
        }
    }
}

/** Keeps the prompt small: trims long descriptions. */
function compactInput(input: ParseInput): ParseInput {
    const { status: _status, ...rest } = input; // status is applied in code; the model never sees it
    const raw = structuredClone(rest.raw);
    const desc = raw?.event?.description;
    if (typeof desc === 'string' && desc.length > MAX_DESCRIPTION_CHARS) {
        raw.event.description = `${desc.slice(0, MAX_DESCRIPTION_CHARS)}…`;
    }
    return { ...rest, raw };
}

function parseFinalAnswer(content: string | null): Omit<ParseResult, 'toolCalls'> {
    const text = (content ?? '').trim();
    const json = text.match(/\{[\s\S]*\}/)?.[0];
    if (!json) return { action: 'failed', reason: `Model gave no JSON answer: ${text.slice(0, 200)}` };

    try {
        const parsed = JSON.parse(json);
        if (!ACTIONS.includes(parsed.action)) {
            return { action: 'failed', reason: `Invalid action in model answer: ${json.slice(0, 200)}` };
        }
        return {
            action: parsed.action,
            eventId: parsed.eventId || undefined,
            placeId: parsed.placeId || undefined,
            reason: String(parsed.reason ?? ''),
        };
    } catch {
        return { action: 'failed', reason: `Unparseable model answer: ${json.slice(0, 200)}` };
    }
}
