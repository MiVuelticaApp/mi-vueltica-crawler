import type { DecisionAttributes } from '../interfaces/IDecisions.js';

const EVENT_WRITE_TOOLS = new Set(['create_event', 'update_event']);
const SOURCE_TOOLS = new Set(['create_event', 'update_event', 'create_place', 'update_place']);

/** `pricePerPerson` range (colones) each Decisions tier allows; mirrors the API's PRICE_TIER_LIMITS. */
const TIER_PRICE_RANGE: Record<NonNullable<DecisionAttributes['priceTier']>, [number, number]> = {
    gratis: [0, 0],
    hasta_2500: [1, 2500],
    hasta_5000: [2501, 5000],
};

/** Decisions groups use snake_case; the API (planConditions.valueObject) uses camelCase. */
const toApiGroup = (group: string) => (group === 'ciudadanos_de_oro' ? 'ciudadanosOro' : group);

/** Decisions attributes as the API's plan-condition fields. `audiences` must be non-empty: nothing specific = "todo". */
export function planConditionsOf(attributes: DecisionAttributes) {
    return {
        freeFor: attributes.freeFor.map(toApiGroup),
        audiences: attributes.audiences.length ? attributes.audiences.map(toApiGroup) : ['todo'],
        wheelchair: attributes.wheelchairAccessible,
    };
}

export interface ToolArgsContext {
    /** Decisions attributes for the item; null when the quality gate didn't run (the model's values are kept). */
    attributes: DecisionAttributes | null;
    /** API source UUID for this crawler source; without it `sourceId` is stripped (the model can't know it). */
    sourceUuid?: string;
}

/**
 * Builds the patch the parser applies to every tool call: fields code knows better than the model.
 * - `sourceId` on create/update tools comes from config only.
 * - With Decisions: `freeFor`, `audiences`, `wheelchair` are set from the decision. `pricePerPerson` is 0 for
 *   "gratis"; for a paid tier the model's number is kept only if it fits the tier (the model reads the real price
 *   from the source; code only knows the range), otherwise it is dropped.
 */
export function toolArgsPatch({ attributes, sourceUuid }: ToolArgsContext) {
    return (tool: string, args: Record<string, unknown>): Record<string, unknown> => {
        const out = { ...args };
        if (SOURCE_TOOLS.has(tool)) {
            delete out.sourceId;
            if (sourceUuid) out.sourceId = sourceUuid;
        }
        if (attributes && EVENT_WRITE_TOOLS.has(tool)) {
            Object.assign(out, planConditionsOf(attributes));
            if (attributes.priceTier) {
                const [min, max] = TIER_PRICE_RANGE[attributes.priceTier];
                const price = out.pricePerPerson;
                if (min === max) out.pricePerPerson = min;
                else if (!(typeof price === 'number' && price >= min && price <= max)) delete out.pricePerPerson;
            }
        }
        return out;
    };
}
