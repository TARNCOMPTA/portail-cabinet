// Un passage impots peut ne porter que sur une partie des documents (« messagerie seule »,
// « CFE seule »…). Son succes n'efface pas l'echec d'une autre partie : le client passait
// « a jour » alors que ses avis n'avaient jamais ete relus.
export const PHASES_IMPOTS = ['cfe', 'tf', 'messagerie'];
const LIBELLES = { cfe: 'avis CFE', tf: 'taxe foncière', messagerie: 'messagerie' };
const SUITE = ' — toujours à refaire : ';

// Phases enregistrees avec un run. NULL (runs d'avant la 1.13.52, compte entier) = toutes.
const lire = (texte) => (texte ? String(texte).split(',') : PHASES_IMPOTS);

/** Ces phases sont-elles toutes couvertes par le dernier passage ? */
export const phasesCouvertes = (dernieres, demandees) => PHASES_IMPOTS.every((p) => !demandees[p] || lire(dernieres).includes(p));

/**
 * Run a enregistrer, compte tenu du precedent.
 * @param {{statut:string, message?:string, phases?:string}|undefined} dernier dernier run du client
 * @param {{cfe?:boolean, tf?:boolean, messagerie?:boolean}} phases phases de CE passage
 * @param {{statut:string, message?:string, nb_docs?:number}} run resultat de ce passage
 * `phases` du resultat : phases reussies (succes) ou phases encore en echec (echec).
 */
export function cumulerPassage(dernier, phases, run) {
  const faites = PHASES_IMPOTS.filter((p) => phases[p]);
  const enEchec = String(dernier?.statut || '').startsWith('echec') ? lire(dernier.phases) : [];
  const reste = enEchec.filter((p) => !faites.includes(p));
  if (run.statut !== 'succes') return { ...run, phases: PHASES_IMPOTS.filter((p) => reste.includes(p) || faites.includes(p)).join(',') };
  if (!reste.length) return { ...run, phases: faites.join(',') };
  const cause = String(dernier.message || 'Échec précédent').split(SUITE)[0];
  const quoi = reste.map((p) => LIBELLES[p]).join(', ');
  return {
    ...run,
    statut: 'echec',
    message: `${cause}${SUITE}${quoi} (dernier passage partiel : ${run.nb_docs ?? 0} nouveau(x) document(s))`,
    phases: reste.join(','),
  };
}
