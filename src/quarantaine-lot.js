// Reintegration d'un lot de documents de quarantaine d'UNE source, enregistres en base dans
// une seule transaction (un COMMIT pour tout le lot au lieu d'un par document : plusieurs
// milliers de reintegrations = plusieurs milliers de synchros disque).
//
// Chaque document garde son annulation individuelle (ligne refusee -> son fichier retourne
// en quarantaine). Si l'enregistrement GROUPE echoue (COMMIT refuse : disque plein, base
// verrouillee), aucune ligne n'est ecrite : tous les fichiers deja remis en place retournent
// en quarantaine, sinon ils seraient retelecharges puis remis en quarantaine en boucle.
import { basename } from 'node:path';

/**
 * @param {Array<{id:string}>} entrees  documents de quarantaine, d'une meme source
 * @param {{lot?:(fn:Function)=>any, ajouterPour:(source:string)=>Function|undefined,
 *   reintegrer:(id:string)=>object}} deps
 * @returns {{faits:object[], echecs:Array<{entree:object, erreur:string}>}}
 */
export function reintegrerEnLot(entrees, { lot = (fn) => fn(), ajouterPour, reintegrer }) {
  const faits = [];
  const echecs = [];
  try {
    lot(() => {
      for (const entree of entrees) {
        try {
          const r = reintegrer(entree.id);
          if (!r.ok) throw new Error(r.error);
          const ajouter = ajouterPour(r.meta.source);
          if (!ajouter) {
            r.annuler();
            throw new Error(`Source inconnue : ${r.meta.source}`);
          }
          try {
            ajouter(r.meta.clientId, {
              libelle: r.meta.libelle || basename(r.destination),
              fichier: r.destination,
              eventid: r.meta.eventid || null,
              dateDoc: r.meta.dateDoc || null,
            });
          } catch (err) {
            r.annuler();
            throw err;
          }
          faits.push({ entree, annuler: r.annuler });
        } catch (err) {
          echecs.push({ entree, erreur: err.message });
        }
      }
    });
  } catch (err) {
    for (const f of faits.splice(0)) {
      f.annuler();
      echecs.push({ entree: f.entree, erreur: `Enregistrement impossible : ${err.message}` });
    }
  }
  return { faits: faits.map((f) => f.entree), echecs };
}
