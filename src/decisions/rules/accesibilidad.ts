import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

/** ¿El lugar es accesible en silla de ruedas? */
const accesibilidad: DecisionRule = {
    id: 'accesible_silla_de_ruedas',
    questions: [
        {
            type: 'predicate',
            name: 'accesible_silla_de_ruedas',
            instructions:
                'La evidencia dice explícitamente que el lugar es accesible para silla de ruedas (rampa, ascensor, acceso universal). Responde que no si no lo menciona.',
        },
    ],
    evaluate(a) {
        return { attributes: { wheelchairAccessible: (a.predicate('accesible_silla_de_ruedas') ?? 0) >= U.atributo } };
    },
};

export default accesibilidad;
