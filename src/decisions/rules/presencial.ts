import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

/** ¿Tiene una parte presencial en Costa Rica? */
const presencial: DecisionRule = {
    id: 'presencial_en_costa_rica',
    questions: [
        {
            type: 'predicate',
            name: 'presencial_en_costa_rica',
            instructions:
                'La actividad tiene una parte presencial en un lugar físico de Costa Rica al que el público puede llegar. Responde que no si es solo virtual (Zoom, Teams, transmisión, YouTube).',
        },
    ],
    evaluate(a) {
        const p = a.predicate('presencial_en_costa_rica');
        if (p !== null && p < 1 - U.rechazoSeguro) return { reject: ['no es presencial en Costa Rica'] };
        if (p === null || p < U.aceptacion) return { review: ['presencialidad dudosa'] };
        return {};
    },
};

export default presencial;
