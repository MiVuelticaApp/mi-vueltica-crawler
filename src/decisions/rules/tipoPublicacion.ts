import { U } from '../thresholds.js';
import type { DecisionRule } from '../types.js';

const VALIDOS = ['plan_recreativo_cultural', 'aprendizaje_abierto', 'lugar_permanente'];

/** ¿La publicación es un plan (y no un trámite, aviso o evento académico cerrado)? */
const tipoPublicacion: DecisionRule = {
    id: 'tipo_de_publicacion',
    questions: [
        {
            type: 'choice',
            name: 'tipo_de_publicacion',
            instructions:
                '¿Qué es esta publicación? Elegí según lo que una persona haría al leerla, no según la categoría del sitio.',
            choices: [
                { value: 'plan_recreativo_cultural', description: 'Concierto, exposición, función, feria, festival, obra, visita guiada, actividad deportiva o recreativa a la que alguien puede ir en su tiempo libre.' },
                { value: 'aprendizaje_abierto', description: 'Charla, conferencia, conversatorio o taller pensado para cualquier persona interesada, sin requisitos académicos o profesionales.' },
                { value: 'academico_especializado', description: 'Defensa de tesis, congreso, simposio, coloquio o charla técnica dirigida a especialistas o a la comunidad académica.' },
                { value: 'capacitacion_o_curso_formal', description: 'Curso, capacitación o curso de extensión con matrícula, varias sesiones obligatorias o certificado, orientado a formación profesional.' },
                { value: 'tramite_o_aviso', description: 'Trámite, aviso, comunicado, licitación, convocatoria, admisión, matrícula, obituario, elección o reunión institucional.' },
                { value: 'lugar_permanente', description: 'Un lugar que se puede visitar en su horario habitual (museo, parque, biblioteca) más que un evento con fecha.' },
                { value: 'otro', description: 'No encaja en ninguna de las anteriores.' },
            ],
        },
    ],
    evaluate(a) {
        const tipo = a.choice('tipo_de_publicacion');
        if (tipo?.choice === 'tramite_o_aviso' && tipo.confidence >= U.confianzaChoice) {
            return { reject: ['no es un plan: trámite o aviso'] };
        }
        if (!tipo || !VALIDOS.includes(tipo.choice) || tipo.confidence < U.confianzaChoice) {
            return { review: [`tipo dudoso: ${tipo?.choice ?? 'sin respuesta'}`] };
        }
        return {};
    },
};

export default tipoPublicacion;
