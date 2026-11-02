import type { DecisionAttributes } from '../../interfaces/IDecisions.js';
import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

/** A quién le sirve (chips de la app). */
const audiencias: DecisionRule = {
    id: 'audiencias',
    questions: [
        {
            type: 'predicate',
            name: 'ideal_para_familias',
            instructions:
                'La actividad está pensada para ir en familia o con niñas y niños: lo dice la publicación, es para público infantil o familiar, o es una actividad recreativa sin restricción de edad.',
        },
        {
            type: 'predicate',
            name: 'para_estudiantes',
            instructions:
                'La actividad está dirigida a estudiantes o jóvenes, o les ofrece un beneficio explícito (descuento, entrada gratis, certificado de participación).',
        },
        {
            type: 'predicate',
            name: 'para_ciudadanos_de_oro',
            instructions: 'La actividad está dirigida a personas adultas mayores o les ofrece un beneficio explícito.',
        },
    ],
    evaluate(a) {
        const audiences: DecisionAttributes['audiences'] = [];
        if ((a.predicate('ideal_para_familias') ?? 0) >= U.atributo) audiences.push('familias');
        if ((a.predicate('para_estudiantes') ?? 0) >= U.atributo) audiences.push('estudiantes');
        if ((a.predicate('para_ciudadanos_de_oro') ?? 0) >= U.atributo) audiences.push('ciudadanos_de_oro');
        return { attributes: { audiences } };
    },
};

export default audiencias;
