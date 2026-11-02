import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

/** ¿Hay datos suficientes (qué, cuándo, dónde) para asistir? */
const datosSuficientes: DecisionRule = {
    id: 'datos_suficientes',
    questions: [
        {
            type: 'predicate',
            name: 'datos_suficientes',
            instructions:
                'La evidencia permite saber qué es la actividad, cuándo ocurre (fecha, o horario si es un lugar) y dónde ocurre, lo suficiente para que alguien pueda asistir sin buscar más información.',
        },
    ],
    evaluate(a) {
        const p = a.predicate('datos_suficientes');
        if (p === null || p < U.aceptacion) return { review: ['faltan datos para asistir'] };
        return {};
    },
};

export default datosSuficientes;
