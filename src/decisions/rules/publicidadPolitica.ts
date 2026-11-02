import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

/** ¿Es publicidad comercial o un acto político-partidario? */
const publicidadPolitica: DecisionRule = {
    id: 'publicidad_o_politica',
    questions: [
        {
            type: 'predicate',
            name: 'publicidad_o_politica',
            instructions:
                'La publicación es principalmente publicidad de un producto o negocio privado, una venta, una promoción comercial, o un acto de campaña o proselitismo político-partidario. Un evento de una institución pública o una charla académica sobre política NO cuentan.',
        },
    ],
    evaluate(a) {
        const p = a.predicate('publicidad_o_politica');
        if (p !== null && p >= U.rechazoSeguro) return { reject: ['publicidad o política partidaria'] };
        if (p === null || p >= 1 - U.aceptacion) return { review: ['posible publicidad o política'] };
        return {};
    },
};

export default publicidadPolitica;
