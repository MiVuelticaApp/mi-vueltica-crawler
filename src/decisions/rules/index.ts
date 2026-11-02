import type { DecisionRule } from '../types.js';
import acceso from './acceso.js';
import accesibilidad from './accesibilidad.js';
import aptoFamilias from './aptoFamilias.js';
import audiencias from './audiencias.js';
import costosAdicionales from './costosAdicionales.js';
import datosSuficientes from './datosSuficientes.js';
import gratisPara from './gratisPara.js';
import nivelPrecio from './nivelPrecio.js';
import presencial from './presencial.js';
import publicidadPolitica from './publicidadPolitica.js';
import tipoPublicacion from './tipoPublicacion.js';

/**
 * Active checks. To add a check, create a rule file and list it here; to remove one, delete it from
 * this array — its questions stop being sent too.
 */
export const DEFAULT_RULES: DecisionRule[] = [
    // A. Validez
    tipoPublicacion,
    acceso,
    presencial,
    aptoFamilias,
    publicidadPolitica,
    datosSuficientes,
    // B. Precio
    nivelPrecio,
    costosAdicionales,
    gratisPara,
    // C. Audiencias y accesibilidad
    audiencias,
    accesibilidad,
];
