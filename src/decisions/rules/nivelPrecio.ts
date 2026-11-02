import type { DecisionAttributes } from '../../interfaces/IDecisions.js';
import { U } from '../thresholds.js';
import type { DecisionRule, RuleOutcome } from '../types.js';

/** ¿En qué nivel de precio cae? Rechaza lo que cuesta más de ₡5.000. */
const nivelPrecio: DecisionRule = {
    id: 'nivel_de_precio',
    questions: [
        {
            type: 'choice',
            name: 'nivel_de_precio',
            instructions:
                'Según el texto, el afiche y costoSegunFuente, ¿cuánto paga una persona del público general por asistir? Usá el precio general por persona, no los descuentos. Si no hay ninguna indicación de precio, elegí no_se_sabe; no asumas que es gratis por ser de una institución pública.',
            choices: [
                { value: 'gratis', description: 'Entrada gratuita, libre o sin costo para todo el público.' },
                { value: 'aporte_voluntario', description: 'Se puede entrar sin pagar; se pide una colaboración o aporte voluntario.' },
                { value: 'hasta_2500', description: 'Precio general entre ₡1 y ₡2.500 por persona.' },
                { value: 'hasta_5000', description: 'Precio general entre ₡2.501 y ₡5.000 por persona.' },
                { value: 'mas_de_5000', description: 'Precio general mayor a ₡5.000 por persona.' },
                { value: 'no_se_sabe', description: 'La evidencia no dice cuánto cuesta.' },
            ],
        },
        {
            type: 'predicate',
            name: 'precio_explicito',
            instructions:
                'El texto o el afiche dice explícitamente el precio o dice explícitamente que es gratis (entrada libre, sin costo, gratuito). Responde que no si el precio solo se deduce.',
        },
    ],
    evaluate(a): RuleOutcome {
        const nivel = a.choice('nivel_de_precio');
        if (nivel?.choice === 'mas_de_5000' && nivel.confidence >= U.confianzaChoice) {
            return { reject: ['cuesta más de ₡5.000'] };
        }
        if (!nivel || nivel.confidence < U.confianzaChoice || nivel.choice === 'no_se_sabe' || nivel.choice === 'mas_de_5000') {
            return { review: ['precio no confirmado'] };
        }

        const priceTier = (nivel.choice === 'aporte_voluntario' ? 'gratis' : nivel.choice) as DecisionAttributes['priceTier'];
        const review = (a.predicate('precio_explicito') ?? 0) < U.aceptacion ? ['precio deducido, no explícito'] : [];
        return { review, attributes: { priceTier } };
    },
};

export default nivelPrecio;
