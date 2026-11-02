import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

/** ¿Está abierto al público general? */
const acceso: DecisionRule = {
    id: 'acceso',
    questions: [
        {
            type: 'choice',
            name: 'acceso',
            instructions: '¿Quién puede asistir según la evidencia?',
            choices: [
                { value: 'publico_general', description: 'Cualquier persona puede llegar, sin inscripción o con inscripción abierta a todo el público.' },
                { value: 'publico_con_cupo', description: 'Abierto a todo el público pero con cupo limitado o inscripción previa obligatoria.' },
                { value: 'grupo_cerrado', description: 'Solo para un grupo específico: funcionarios, estudiantes de un curso o carrera, miembros, invitados o una institución.' },
                { value: 'no_se_sabe', description: 'La evidencia no dice quién puede asistir.' },
            ],
        },
    ],
    evaluate(a) {
        const acc = a.choice('acceso');
        if (acc?.choice === 'grupo_cerrado' && acc.confidence >= U.confianzaChoice) {
            return { reject: ['no está abierto al público'] };
        }
        if (!acc || acc.choice === 'no_se_sabe' || acc.confidence < U.confianzaChoice) {
            return { review: ['acceso no claro'] };
        }
        return {};
    },
};

export default acceso;
