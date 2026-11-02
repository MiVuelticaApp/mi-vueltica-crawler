import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

/** ¿Hay costos obligatorios aparte de la entrada? */
const costosAdicionales: DecisionRule = {
    id: 'costos_adicionales',
    questions: [
        {
            type: 'predicate',
            name: 'costos_adicionales',
            instructions:
                'Para participar hay que pagar algo aparte de la entrada que supera ₡5.000 en total por persona: materiales, consumo mínimo, transporte organizado obligatorio, inscripción o equipo. No cuenta el parqueo ni lo que la persona decida comprar.',
        },
    ],
    evaluate(a) {
        if ((a.predicate('costos_adicionales') ?? 0) >= U.aceptacion) return { review: ['posibles costos adicionales'] };
        return {};
    },
};

export default costosAdicionales;
