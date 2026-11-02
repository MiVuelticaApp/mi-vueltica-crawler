import type { DecisionAttributes } from '../../interfaces/IDecisions.js';
import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

/** ¿Es gratis para estudiantes o ciudadanos de oro aunque el público general pague? */
const gratisPara: DecisionRule = {
    id: 'gratis_para',
    questions: [
        {
            type: 'predicate',
            name: 'gratis_para_estudiantes',
            instructions:
                'La evidencia dice explícitamente que es gratis para estudiantes (con carné o de cualquier institución), aunque el público general pague.',
        },
        {
            type: 'predicate',
            name: 'gratis_para_ciudadanos_de_oro',
            instructions:
                'La evidencia dice explícitamente que es gratis para ciudadanos de oro o personas adultas mayores (65+), aunque el público general pague.',
        },
    ],
    evaluate(a) {
        const freeFor: DecisionAttributes['freeFor'] = [];
        if ((a.predicate('gratis_para_estudiantes') ?? 0) >= U.atributo) freeFor.push('estudiantes');
        if ((a.predicate('gratis_para_ciudadanos_de_oro') ?? 0) >= U.atributo) freeFor.push('ciudadanos_de_oro');
        return { attributes: { freeFor } };
    },
};

export default gratisPara;
