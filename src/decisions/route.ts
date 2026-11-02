import type { DecisionAttributes, DecisionResult, Verdict } from '../interfaces/IDecisions.js';
import type { Answer, AnswerLookup, DecisionRule } from './types.js';

export function createLookup(answers: Answer[]): AnswerLookup {
    const by = new Map(answers.map((a) => [a.name, a]));
    return {
        predicate: (name) => {
            const a = by.get(name);
            return a?.type === 'predicate' ? a.probability : null;
        },
        choice: (name) => {
            const a = by.get(name);
            return a?.type === 'choice' ? a : null;
        },
        score: (name) => {
            const a = by.get(name);
            return a?.type === 'score' ? a : null;
        },
    };
}

/** Runs every rule over the answers and combines their outcomes into a single decision. */
export function route(rules: DecisionRule[], answers: Answer[]): DecisionResult {
    const lookup = createLookup(answers);
    const reject: string[] = [];
    const review: string[] = [];
    const attributes: DecisionAttributes = { priceTier: null, freeFor: [], audiences: [], wheelchairAccessible: false };

    const refused = answers.filter((a) => a.type === 'refusal').map((a) => a.name);
    if (refused.length) review.push(`el modelo se negó a responder: ${refused.join(', ')}`);

    for (const rule of rules) {
        const outcome = rule.evaluate(lookup);
        if (outcome.reject) reject.push(...outcome.reject);
        if (outcome.review) review.push(...outcome.review);
        if (outcome.attributes) Object.assign(attributes, outcome.attributes);
    }

    const verdict: Verdict = reject.length ? 'rechazar' : review.length ? 'moderacion' : 'publicar';
    return { verdict, reasons: reject.length ? reject : review, ...attributes, raw: answers };
}
