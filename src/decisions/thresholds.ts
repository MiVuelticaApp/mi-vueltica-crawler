// Starting points. Calibrate them with ~100 hand-labelled examples.
export const U = {
    /** High probability of something disqualifying → reject. */
    rechazoSeguro: 0.85,
    /** Minimum probability of something required → publish without moderation. */
    aceptacion: 0.75,
    confianzaChoice: 0.7,
    /** Audience and accessibility chips. */
    atributo: 0.7,
};
