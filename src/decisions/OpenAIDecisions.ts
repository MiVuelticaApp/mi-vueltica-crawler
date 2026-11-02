import type IDecisions from '../interfaces/IDecisions.js';
import type { DecisionEvidence, DecisionResult } from '../interfaces/IDecisions.js';
import { CONTEXTO_MIVUELTICA } from './context.js';
import { route } from './route.js';
import { DEFAULT_RULES } from './rules/index.js';
import type { Answer, DecisionRule, Question } from './types.js';

const DECISIONS_URL = 'https://api.openai.com/v1/decisions';
const MAX_API_ATTEMPTS = 3;
const API_TIMEOUT_MS = 60_000;
const MAX_QUESTIONS = 400;

export interface OpenAIDecisionsOptions {
    apiKey: string;
    /** Reference exchange rate, colones per US dollar. */
    tipoCambioUSD: number;
    rules?: DecisionRule[];
    model?: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Quality gate backed by the OpenAI Decisions API. */
export default class OpenAIDecisions implements IDecisions {
    private readonly rules: DecisionRule[];
    private readonly questions: Question[];
    private readonly model: string;

    constructor(private readonly options: OpenAIDecisionsOptions) {
        this.rules = options.rules ?? DEFAULT_RULES;
        this.model = options.model || 'gpt-6-luna';
        this.questions = this.rules.flatMap((r) => r.questions);

        const seen = new Set<string>();
        for (const q of this.questions) {
            if (seen.has(q.name)) throw new Error(`Duplicate decision question name: "${q.name}"`);
            seen.add(q.name);
        }
        if (!this.questions.length || this.questions.length > MAX_QUESTIONS) {
            throw new Error(`Decisions API needs 1-${MAX_QUESTIONS} questions, got ${this.questions.length}`);
        }
    }

    async decide(evidence: DecisionEvidence): Promise<DecisionResult> {
        const answers = await this.request(this.buildRequest(evidence));
        return route(this.rules, answers);
    }

    buildRequest(evidence: DecisionEvidence) {
        const { imageUrl, ...datos } = evidence;
        return {
            model: this.model,
            input: [
                // Same developer message on every request: it is the cached prefix.
                { role: 'developer', content: [{ type: 'input_text', text: CONTEXTO_MIVUELTICA }] },
                {
                    role: 'user',
                    content: [
                        { type: 'input_json', data: { ...datos, tipoCambioUSD: this.options.tipoCambioUSD } },
                        ...(imageUrl ? [{ type: 'input_image', image_url: imageUrl }] : []),
                    ],
                },
            ],
            questions: this.questions,
        };
    }

    private async request(body: unknown): Promise<Answer[]> {
        const payload = JSON.stringify(body);
        for (let attempt = 1; ; attempt++) {
            let retryable = true;
            try {
                const res = await fetch(DECISIONS_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.options.apiKey}` },
                    body: payload,
                    signal: AbortSignal.timeout(API_TIMEOUT_MS),
                });
                if (!res.ok) {
                    retryable = res.status === 429 || res.status >= 500;
                    throw new Error(`Decisions API HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
                }
                const data: any = await res.json();
                if (!Array.isArray(data?.answers)) throw new Error('Decisions API returned no answers');
                return data.answers as Answer[];
            } catch (err) {
                if (!retryable || attempt >= MAX_API_ATTEMPTS) throw err;
                await sleep(2000 * attempt);
            }
        }
    }
}
