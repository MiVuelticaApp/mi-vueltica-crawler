import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

/** ¿El contenido es apto para un público familiar? */
const aptoFamilias: DecisionRule = {
    id: 'apto_para_familias',
    questions: [
        {
            type: 'predicate',
            name: 'apto_para_familias',
            instructions:
                'El contenido es apto para un público familiar: no tiene contenido sexual o explícito, no promueve violencia, odio o discriminación, y no gira alrededor de alcohol, apuestas o drogas. Un evento para adultos (+18) que no es explícito, como una charla o un concierto nocturno, sí cuenta como apto.',
        },
    ],
    evaluate(a) {
        const p = a.predicate('apto_para_familias');
        if (p !== null && p < 1 - U.rechazoSeguro) return { reject: ['contenido no apto'] };
        if (p === null || p < U.aceptacion) return { review: ['revisar contenido'] };
        return {};
    },
};

export default aptoFamilias;
