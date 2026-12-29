// Synchronisation quotidienne de la liste des clients URSSAF (ajoute les nouveaux dossiers, met à
// jour les noms ; ne retire jamais personne). Seul organisme possible : les Impôts demandent un
// captcha, la CARCDSF lit déjà sa liste à chaque tournée, les autres caisses n'ont pas de liste.
//  - une fois par jour à partir de l'heure choisie ; serveur éteint à cette heure : dès son retour ;
//  - attend que l'URSSAF soit libre, et ne démarre pas juste avant une tournée ;
//  - échec : 3 essais au plus dans la journée, à 30 min d'écart, sur les seuls comptes en échec ;
//    jamais de nouvel essai le même jour après un mot de passe refusé (le compte serait bloqué).
export const HEURE_DEFAUT = 6;
export const ESSAIS_MAX = 3;
export const PAUSE_MS = 30 * 60 * 1000;

// Réglage enregistré : '' (jamais touché : en marche, 6 h), « 5 », ou « non 5 » (coupé, heure gardée).
export function lireReglage(brut) {
  const [, non, h] = /^(non)? ?(\d{1,2})?$/.exec(brut || '') || [];
  return { actif: !non, heure: h && Number(h) < 24 ? Number(h) : HEURE_DEFAUT };
}
export const ecrireReglage = ({ actif, heure }) => `${actif ? '' : 'non '}${heure}`;

/**
 * `reglage()` -> { actif, heure } ; `occupe()` : URSSAF en cours ou tournée imminente ;
 * `comptes()` -> [{ id, nom }] ; `synchroniser(id)` -> { total, crees, nouveaux, incomplete } ;
 * `lireEtat()` / `ecrireEtat(etat)` : état gardé en base, un redémarrage ne refait donc rien.
 */
export function creerSynchroAuto({ reglage, occupe, comptes, synchroniser, lireEtat, ecrireEtat, maintenant = Date.now }) {
  let enMarche = false;
  return {
    /** À appeler chaque minute avec le jour (AAAA-MM-JJ) et l'heure de Paris. Renvoie l'état s'il a changé. */
    async passer({ jourCle, heure }) {
      const { actif, heure: prevue } = reglage();
      if (enMarche || !actif || heure < prevue) return null;
      const ancien = lireEtat();
      const etat = ancien?.jour === jourCle ? ancien : { jour: jourCle, essais: 0, comptes: {} };
      if (etat.essais >= ESSAIS_MAX || (etat.essais && maintenant() - etat.le < PAUSE_MS)) return null;
      const aFaire = comptes().filter(({ id }) => !etat.comptes[id] || (!etat.comptes[id].ok && !etat.comptes[id].refus));
      if (!aFaire.length || occupe()) return null;
      enMarche = true;
      try {
        etat.essais++;
        for (const { id, nom } of aFaire) {
          try {
            const r = await synchroniser(id);
            const message = !r.total ? 'liste vide' : r.incomplete ? 'liste incomplète' : '';
            // Un essai précédent a pu ajouter des clients avant d'être coupé : on les garde au bilan.
            const nouveaux = [...(etat.comptes[id]?.nouveaux || []), ...r.nouveaux];
            etat.comptes[id] = { nom, ok: !message, total: r.total, nouveaux, message };
          } catch (e) {
            const message = String(e.message || e).split('\n')[0];
            etat.comptes[id] = { nom, ok: false, refus: e.kind === 'mdp', nouveaux: etat.comptes[id]?.nouveaux || [], message: message.slice(0, 200) };
          }
        }
        etat.le = maintenant();
        ecrireEtat(etat);
        return etat;
      } finally {
        enMarche = false;
      }
    },
  };
}
