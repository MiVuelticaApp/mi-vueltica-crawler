/** Evidence about a candidate "vueltica" that a decision engine evaluates. Provider-neutral. */
export interface DecisionEvidence {
    source: string;
    url: string;
    title: string;
    description: string;
    venue: string | null;
    startDate: string | null;
    endDate: string | null;
    startTime: string | null;
    endTime: string | null;
    format: string | null;
    categories: string[];
    /** Cost classification published by the source itself (e.g. "Gratis", "Pago"). */
    costoSegunFuente?: string | null;
    imageUrl?: string | null;
}

export type Verdict = 'publicar' | 'moderacion' | 'rechazar';

export interface DecisionAttributes {
    priceTier: 'gratis' | 'hasta_2500' | 'hasta_5000' | null;
    freeFor: ('estudiantes' | 'ciudadanos_de_oro')[];
    audiences: ('familias' | 'estudiantes' | 'ciudadanos_de_oro')[];
    wheelchairAccessible: boolean;
}

export interface DecisionResult extends DecisionAttributes {
    verdict: Verdict;
    /** Reject reasons when rejected, otherwise the reasons it needs moderation (empty when publishable). */
    reasons: string[];
    /** Provider-specific raw answers, kept for auditing and threshold recalibration. */
    raw: unknown;
}

export default interface IDecisions {
    decide(evidence: DecisionEvidence): Promise<DecisionResult>;
}
