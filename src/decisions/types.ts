import type { DecisionAttributes } from '../interfaces/IDecisions.js';

// Question / answer shapes of the OpenAI Decisions API (POST /v1/decisions).

export type Question =
    | { type: 'predicate'; name: string; instructions: string }
    | { type: 'choice'; name: string; instructions: string; choices: { value: string; description: string }[] }
    | { type: 'score'; name: string; instructions: string; levels: { label: string; description: string }[] };

export type Answer =
    | { type: 'predicate'; name: string; probability: number }
    | { type: 'choice'; name: string; choice: string; probabilities: { value: string; probability: number }[]; confidence: number }
    | {
          type: 'score';
          name: string;
          score: number;
          probabilities: { value: number; label: string; probability: number }[];
          confidence: number;
      }
    | { type: 'refusal'; name: string };

export type ChoiceAnswer = Extract<Answer, { type: 'choice' }>;
export type ScoreAnswer = Extract<Answer, { type: 'score' }>;

/** Typed access to answers by question name. Returns null when missing, refused or of another type. */
export interface AnswerLookup {
    predicate(name: string): number | null;
    choice(name: string): ChoiceAnswer | null;
    score(name: string): ScoreAnswer | null;
}

export interface RuleOutcome {
    /** Disqualifying reasons: any of these rejects the item. */
    reject?: string[];
    /** Doubts: any of these sends the item to moderation. */
    review?: string[];
    /** Attributes this rule determines (price tier, audiences, …). */
    attributes?: Partial<DecisionAttributes>;
}

/** One independent check: the questions it needs and how to judge their answers. */
export interface DecisionRule {
    id: string;
    questions: Question[];
    evaluate(answers: AnswerLookup): RuleOutcome;
}
