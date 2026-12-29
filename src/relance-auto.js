// Deuxième essai des échecs passagers d'une tournée planifiée (site indisponible, session coupée).
// DÉSACTIVÉ par défaut (Paramètres, Planification). Volontairement étroit :
//  - UN seul essai, une heure après la fin de la tournée, et seulement les clients qu'elle a ratés ;
//  - jamais un mot de passe refusé, un compte bloqué ou une habilitation manquante : les rejouer
//    peut faire bloquer le compte ;
//  - ni Impôts (captcha), ni CARCDSF ni impôt sur le revenu (un code partirait par e-mail) ;
//  - rien si le portail a redémarré entre-temps : la tournée suivante s'en charge.
export const SOURCES_RELANCEES = ['urssaf', 'carpimko', 'carmf', 'carpv'];
export const ATTENTE_MS = 60 * 60 * 1000;

const JAMAIS = /mot de passe|identifiant|refus|bloqu|habilitation|introuvable|aucun r[ée]sultat|configur|v[ée]rrouill|code de s[ée]curit/i;
// « Connexion non aboutie » n'y est pas : le site a pu refuser le mot de passe sans le dire.
const PASSAGER =
  /indisponible|erreur technique|maintenance|HTTP 5\d\d|timeout|exceeded|d[ée]lai|session.*expir|restée vide|incompl[èe]te|client incomplet|non atteinte|net::|\bECONN|ENOTFOUND|fetch failed|has been closed/i;
export const estPassager = (c) =>
  c.dernier_statut === 'echec' && !c.verrouille && PASSAGER.test(c.dernier_message || '') && !JAMAIS.test(c.dernier_message || '');

const msUtc = (d) => new Date(String(d || '').replace(' ', 'T') + 'Z').getTime(); // date SQLite

/** `actif(source)` : réglage en marche, et pas de tournée imminente ; `lister(source)` : clients avec leur dernier passage ; `lancer(source, ids)` : une sélection. */
export function creerRelanceAuto({ actif, enCours, lister, lancer, maintenant = Date.now }) {
  const tournees = new Map(); // source -> { debut, fin }
  return {
    noter(source) {
      if (SOURCES_RELANCEES.includes(source)) tournees.set(source, { debut: maintenant(), fin: null });
    },
    /** À appeler régulièrement. Renvoie ce qui vient d'être relancé : [{ source, nb }]. */
    passer() {
      const faits = [];
      for (const [source, t] of tournees) {
        if (enCours(source)) {
          t.fin = null; // la tournée, ou une récupération lancée à la main depuis
          continue;
        }
        t.fin ??= maintenant();
        if (maintenant() - t.fin < ATTENTE_MS) continue;
        tournees.delete(source); // un seul essai, qu'il aboutisse ou non
        if (!actif(source)) continue;
        // 60 s de marge : `dernier_run` est à la seconde, l'horloge ici à la milliseconde.
        const ids = new Set(
          lister(source)
            .filter((c) => estPassager(c) && msUtc(c.dernier_run) >= t.debut - 60000)
            .map((c) => c.id),
        );
        if (ids.size && lancer(source, ids)?.started !== false) faits.push({ source, nb: ids.size });
      }
      return faits;
    },
  };
}
