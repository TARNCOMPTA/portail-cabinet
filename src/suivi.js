// État partagé des récupérations, toutes sources confondues : clients en cours, suivi
// d'avancement et journal PAR SOURCE, arrêts demandés, clients réservés par un lot, bilan
// envoyé au webhook en fin de lot. Lu par /api/status et /api/progress.
import { existsSync, readFileSync } from 'node:fs';
import { listRuns } from './db.js';
import * as carpimko from './carpimko-db.js';
import * as carmf from './carmf-db.js';
import * as carcdsf from './carcdsf-db.js';
import * as carpv from './carpv-db.js';
import * as ir from './ir-db.js';
import * as urssafDb from './urssaf-db.js';
import { rythme } from './rythme.js';
import { envoyerWebhook } from './webhook.js';
import { DOCS_PAR_SOURCE } from './sources.js';

export const enCours = new Set();

// ---- Suivi d'avancement PAR SOURCE (en memoire, lu via /api/progress) -------
// Plusieurs organismes peuvent etre recuperes EN PARALLELE : chaque source a donc
// son propre suivi et son propre drapeau d'arret (avant : un objet + un drapeau
// globaux, le 2e lot effacait le suivi du 1er et « Arreter » coupait tout).
// Les objets sont crees UNE FOIS ici et MUTES sur place : src/routes/source-login.js
// capture la reference a la construction du routeur (au boot), un remplacement
// d'objet la rendrait fantome (panneau figé a 0/0, sans erreur).
export const SOURCES = ['impots', 'urssaf', 'carpimko', 'carmf', 'carcdsf', 'carpv', 'ir'];
export const suivis = new Map(
  SOURCES.map((s) => [s, { source: s, actif: false, total: 0, fait: 0, courant: null, demarre_le: null, fini_le: null, resultats: [], logs: [] }]),
);
export const suiviDe = (source) => suivis.get(source) || suivis.get('impots');
// Sources dont l'arret a ete demande par l'utilisateur (bouton « Arreter »).
export const arrets = new Set();
export const arretDemande = (source) => arrets.has(source);
// Clients RESERVES par un lot en cours (cle `source:id`). Les lots impots et URSSAF
// traitent leurs clients a l'interieur du scraper : sans reservation, le bouton
// « Recuperer » d'un client passait pendant le lot -> DEUX sessions simultanees sur le
// meme compte (captcha impots detournee, session URSSAF « collante » qui ramene les
// documents d'un autre dossier). Registre separe de `enCours` pour ne pas gonfler
// /api/status, sonde toutes les 4 s par l'interface.
const reserves = new Set();
export const reserverClients = (source, ids) => {
  for (const id of ids) reserves.add(`${source}:${id}`);
};
export const libererClients = (source, ids) => {
  for (const id of ids) reserves.delete(`${source}:${id}`);
};
export const estReserve = (source, id) => reserves.has(`${source}:${id}`);

// Fenetre d'affichage de la vue AGREGEE (/api/progress sans parametre) : ouverte
// quand une source demarre alors qu'aucune ne tournait. Sa date doit rester STABLE
// tant que des sources s'enchainent, sinon l'interface reaffiche le panneau a chaque
// nouveau demarrage (public/app.js remet progressMasque a false quand elle change).
export const fenetre = { demarre_le: null };

// Fabrique de journal : les scrapers recoivent un callback `onLog(ligne)` a UN seul
// argument (9 sites d'appel) — d'ou une fonction par source plutot qu'un parametre
// supplementaire qu'un site d'appel oublierait silencieusement.
export function journalDe(source) {
  const p = suiviDe(source);
  return (ligne) => {
    p.logs.push(`${new Date().toLocaleTimeString('fr-FR')}  ${ligne}`);
    if (p.logs.length > 400) p.logs.splice(0, p.logs.length - 400);
  };
}
export function demarrerSuivi(source, total) {
  if (!Number.isFinite(total)) throw new Error(`demarrerSuivi(${source}) : total invalide (${total})`);
  const p = suiviDe(source);
  p.actif = true;
  p.total = total;
  p.fait = 0;
  p.courant = null;
  p.resultats = [];
  p.logs = [];
  p.demarre_le = new Date().toISOString();
  p.fini_le = null;
  // Un nouveau lancement annule un arret demande SUR CETTE SOURCE uniquement
  // (a placer apres le garde 409 des routes, sinon un 2e POST effacerait le
  // drapeau du lot en cours).
  arrets.delete(source);
  // Nouvelle fenetre d'affichage seulement si aucune AUTRE source ne tournait.
  if (![...suivis.values()].some((x) => x !== p && x.actif)) fenetre.demarre_le = p.demarre_le;
}
export function terminerSuivi(source) {
  const p = suiviDe(source);
  p.actif = false;
  p.courant = null;
  p.fini_le = new Date().toISOString();
  arrets.delete(source); // filet : l'arret ne doit pas fuir sur le lot suivant
  // Webhook sortant (n8n & co) : bilan de CETTE source, fire-and-forget.
  const ok = p.resultats.filter((r) => r.ok);
  const ko = p.resultats.filter((r) => !r.ok);
  envoyerWebhook('recuperation_terminee', {
    source,
    demarre_le: p.demarre_le,
    fini_le: p.fini_le,
    clients_traites: p.resultats.length,
    succes: ok.length,
    echecs: ko.length,
    nouveaux_documents: p.resultats.reduce((n, r) => n + (r.nb_docs || 0), 0),
    nouveaux_documents_detail: nouveauxDocsDepuis(source, p.demarre_le),
    echecs_detail: ko.slice(0, 50).map((r) => ({ nom: r.nom, message: r.message })),
    // Comptes verrouilles (mot de passe refuse) : ils sont EXCLUS des tournees tant que
    // personne ne ressaisit le mot de passe. Sans ce rappel dans le bilan, ils ne
    // figuraient que dans un journal ephemere -> clients oublies pendant des semaines.
    comptes_verrouilles: comptesVerrouilles(source),
  }).catch(() => {});
}

// Raccourcis pour les deux sources cablees en direct (src/routes/impots.js et
// src/routes/urssaf.js) : les objets de suivi sont stables, les journaux sont crees une
// fois. Les caisses passent par le routeur generique (voir ctxPour, src/routes/caisses.js).
export const suiviImpots = suiviDe('impots');
export const suiviUrssaf = suiviDe('urssaf');
export const journalImpots = journalDe('impots');
export const journalUrssaf = journalDe('urssaf');
// Vitesse adaptative des robots : chaque changement de vitesse s'inscrit au journal de
// l'organisme (« Vitesse : rapide (pauses ×0,7) — 10 clients réussis d’affilée… »).
rythme.surChangement((source, ligne) => journalDe(source)(ligne));

// Clients dont le compte est verrouille (dernier echec = mot de passe refuse) : ils sont
// exclus des tournees automatiques. Les impots n'ont pas cette notion (connexion par
// compte cabinet + captcha, pas de mot de passe par client).
function comptesVerrouilles(source) {
  try {
    const bases = { urssaf: urssafDb, carpimko, carmf, carcdsf, carpv, ir };
    const base = bases[source];
    if (!base?.listClients) return [];
    return base
      .listClients()
      .filter((c) => c.verrouille)
      .slice(0, 100)
      .map((c) => ({ nom: c.nom, message: c.dernier_message || null }));
  } catch {
    return [];
  }
}

// Une recuperation de cette source a-t-elle eu lieu depuis l'horodatage donne ?
// Sert au controle « tournee manquee ». `lance_le` est stocke en UTC par SQLite.
export function aEuUnRunDepuis(source, depuisMs) {
  try {
    const bases = { impots: { listRuns }, urssaf: urssafDb, carpimko, carmf, carcdsf, carpv, ir };
    const base = bases[source];
    if (!base?.listRuns) return true; // source inconnue : ne pas alerter a tort
    return base.listRuns(50).some((r) => new Date(String(r.lance_le || '').replace(' ', 'T') + 'Z').getTime() >= depuisMs);
  } catch {
    return true; // en cas de doute, pas d'alerte
  }
}

// Detail des documents enregistres depuis le debut du suivi (pour le webhook :
// « quel client, quel document ») — plafonne a 200 entrees. Les messages de la
// messagerie impots (eventid MSG_<num>, fichier .txt) portent en plus leur texte
// (plafonne) pour pouvoir l'afficher directement dans un mail n8n.
function nouveauxDocsDepuis(source, demarreLe) {
  try {
    const fn = DOCS_PAR_SOURCE[source];
    if (!fn || !demarreLe) return [];
    const seuil = new Date(demarreLe).getTime();
    return fn()
      .filter((d) => new Date(String(d.recupere_le || '').replace(' ', 'T') + 'Z').getTime() >= seuil)
      .slice(0, 200)
      .map((d) => {
        const item = { id: d.id, client: d.client_nom || null, libelle: d.libelle || (d.fichier || '').split(/[\\/]/).pop() };
        // Avis CFE/TF : mode de paiement detecte (echeance|mensualise|aucun|inconnu).
        if (d.paiement) item.paiement = d.paiement;
        if (source === 'impots' && /^MSG_\d+$/.test(d.eventid || '') && d.fichier && existsSync(d.fichier)) {
          try {
            item.texte = readFileSync(d.fichier, 'utf8').slice(0, 3000);
          } catch {}
        }
        return item;
      });
  } catch {
    return [];
  }
}
