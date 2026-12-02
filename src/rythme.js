// Rythme adaptatif des robots (« plusieurs vitesses ») : un niveau de vitesse par organisme.
//
// Ce qui change : les PAUSES FIXES entre deux actions (laisser une page se remplir avant de
// la lire). Les attentes conditionnelles (waitFor, waitForURL…) ne changent pas : elles
// rendent deja la main des que la page est prete.
//
// Regle de securite : une pause n'est RACCOURCIE que si le robot sait verifier que la page
// est prete (sonde `pret` de patienter()). Une page lue trop tot sans cette verification
// donnerait un faux « aucun document » en SUCCES, invisible. Sans sonde, une pause peut
// seulement etre ALLONGEE (vitesse prudente).
//
// Adaptation, par organisme :
//  - ça passe : ACCELERER_APRES clients reussis d'affilee -> vitesse superieure ;
//  - ça ne passe pas (erreur technique : delai depasse, page incomplete, « Erreur
//    technique »…) -> vitesse inferieure tout de suite. Une vitesse rapide fautive est
//    ensuite interdite pendant PLAFOND_CLIENTS clients (pas de yo-yo). Le client rate a
//    une vitesse acceleree est refait une fois, plus lentement (aRefairePlusLent) ;
//  - les echecs « metier » (mot de passe, habilitation, dossier introuvable, quarantaine,
//    session expiree, captcha) ne changent rien : ralentir ne les corrigerait pas.
// Etat memorise dans data/rythme.json : la tournee suivante repart a la derniere vitesse sure.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VITESSES = [
  { id: 'prudente', libelle: 'Prudente', facteur: 1.5 },
  { id: 'normale', libelle: 'Normale', facteur: 1 },
  { id: 'rapide', libelle: 'Rapide', facteur: 0.7 },
  { id: 'tres_rapide', libelle: 'Très rapide', facteur: 0.5 },
  { id: 'maximale', libelle: 'Maximale', facteur: 0.3 },
];
const NORMALE = 1;
const MAX = VITESSES.length - 1;
export const ACCELERER_APRES = 10;
export const PLAFOND_CLIENTS = 50;
// Organismes dont des pauses sont rythmees (les autres n'ont pas de pause « sondable ») :
// impots (pages des avis CFE/TF, ouverture des messages) et CARPIMKO (liste des documents).
export const SOURCES_RYTHMEES = { impots: 'Impôts (espace pro)', carpimko: 'CARPIMKO' };

// Echecs qui ne viennent pas de la vitesse : priment sur les motifs techniques.
const METIER =
  /mot de passe|identifiant|habilitation|hors portefeuille|introuvable dans l.espace|quarantaine|session|captcha|code de s[ée]curit|non configur|verrouill|bloqu|SIREN invalide|aucun r[ée]sultat|ne renvoie aucun compte|non rattach|incoh[ée]rent/i;
const TECHNIQUE =
  /timeout|timed out|exceeded|d[ée]lai d[ée]pass|erreur technique|target (page|closed)|has been closed|net::|ERR_[A-Z_]+|not visible|detached|page incompl|non atteinte|ne r[ée]pond pas|n.a pas r[ée]pondu/i;

/** Vrai si le message d'echec designe une panne technique que la vitesse peut expliquer. */
export function estEchecTechnique(message) {
  const m = String(message || '');
  return !METIER.test(m) && TECHNIQUE.test(m);
}

const etatInitial = () => ({ mode: 'auto', niveau: NORMALE, serie: 0, plafond: null, plafondRestant: 0, dernier: null });
const borne = (n) => Math.min(MAX, Math.max(0, Math.round(Number(n))));

/**
 * Rythmeur : `fichier` = chemin du JSON d'etat (null : en memoire seulement, pour les tests).
 */
export function creerRythme({ fichier = null } = {}) {
  const etats = new Map();
  const ecouteurs = new Set();
  const aRefaire = new Set();
  if (fichier) {
    try {
      const brut = JSON.parse(readFileSync(fichier, 'utf8'));
      for (const s of Object.keys(SOURCES_RYTHMEES)) {
        const e = brut?.[s];
        if (!e) continue;
        etats.set(s, {
          ...etatInitial(),
          mode: e.mode === 'fixe' ? 'fixe' : 'auto',
          niveau: Number.isFinite(e.niveau) ? borne(e.niveau) : NORMALE,
          serie: Math.max(0, Number(e.serie) || 0),
          plafond: Number.isFinite(e.plafond) ? borne(e.plafond) : null,
          plafondRestant: Math.max(0, Number(e.plafondRestant) || 0),
          dernier: e.dernier && typeof e.dernier.texte === 'string' ? { le: String(e.dernier.le || ''), texte: e.dernier.texte } : null,
        });
      }
    } catch {
      /* pas encore d'etat (ou fichier illisible) : vitesse normale partout */
    }
  }
  const etat = (source) => {
    if (!etats.has(source)) etats.set(source, etatInitial());
    return etats.get(source);
  };
  const rythmee = (source) => Object.hasOwn(SOURCES_RYTHMEES, source);
  const sauver = () => {
    if (!fichier) return;
    try {
      mkdirSync(dirname(fichier), { recursive: true });
      const tmp = `${fichier}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(etats), null, 2));
      renameSync(tmp, fichier);
    } catch (e) {
      console.error(`[rythme] etat non enregistre : ${e.message}`);
    }
  };
  const annoncer = (source, e, texte) => {
    e.dernier = { le: new Date().toISOString(), texte };
    for (const f of ecouteurs) {
      try {
        f(source, `Vitesse : ${texte}`);
      } catch {
        /* un journal en panne n'arrete pas le robot */
      }
    }
  };
  const lib = (n) => `${VITESSES[n].libelle.toLowerCase()} (pauses ×${String(VITESSES[n].facteur).replace('.', ',')})`;

  // Le plafond (vitesse rapide fautive interdite) s'use a chaque client note.
  const consommerPlafond = (e) => {
    if (e.plafondRestant > 0 && --e.plafondRestant === 0) e.plafond = null;
  };

  function noterSucces(source) {
    if (!rythmee(source)) return;
    const e = etat(source);
    consommerPlafond(e);
    aRefaire.delete(source); // client reussi malgre un incident : rien a refaire
    if (e.mode === 'auto') {
      e.serie++;
      const max = e.plafond ?? MAX;
      if (e.serie >= ACCELERER_APRES && e.niveau < max) {
        e.niveau++;
        e.serie = 0;
        annoncer(source, e, `${lib(e.niveau)} — ${ACCELERER_APRES} clients réussis d’affilée, on accélère.`);
      }
    }
    sauver();
  }

  function noterEchecTechnique(source, raison = '') {
    if (!rythmee(source)) return;
    const e = etat(source);
    consommerPlafond(e);
    e.serie = 0;
    if (e.mode === 'auto') {
      const avant = e.niveau;
      // Rate a une vitesse acceleree : le client merite un second essai, plus lent.
      if (VITESSES[avant].facteur < 1) aRefaire.add(source);
      if (avant > 0) {
        e.niveau = avant - 1;
        if (avant > NORMALE) {
          e.plafond = avant - 1;
          e.plafondRestant = PLAFOND_CLIENTS;
        }
        const motif = String(raison).split('\n')[0].slice(0, 120);
        annoncer(source, e, `${lib(e.niveau)} — erreur technique${motif ? ` (${motif})` : ''}, on ralentit.`);
      }
    }
    sauver();
  }

  /** Facteur applique aux pauses de `source` (1 = vitesse normale). */
  const facteur = (source) => (rythmee(source) ? VITESSES[etat(source).niveau].facteur : 1);

  return {
    facteur,

    /**
     * Pause « entre deux actions » au rythme de `source`.
     * - sans `pret` : ms × facteur, jamais MOINS que ms (aucune acceleration a l'aveugle) ;
     * - avec `pret` (async () => bool, page prete a etre lue) : au moins ms × facteur, puis
     *   rend la main des que `pret()` est vrai, au plus ms × max(1, facteur).
     */
    async patienter(page, source, ms, { pret } = {}) {
      const f = facteur(source);
      const maxi = Math.round(ms * Math.max(1, f));
      const mini = Math.round(ms * f);
      if (!pret || mini >= maxi) return page.waitForTimeout(maxi);
      await page.waitForTimeout(mini);
      const fin = Date.now() + (maxi - mini);
      for (;;) {
        const prete = await Promise.resolve()
          .then(pret)
          .catch(() => false);
        if (prete) return;
        const reste = fin - Date.now();
        if (reste <= 0) return;
        await page.waitForTimeout(Math.min(150, reste));
      }
    },

    /** Resultat d'un client tel qu'enregistre dans l'historique ({statut, message}). */
    noterRun(source, run) {
      if (!run) return;
      if (run.statut === 'succes') noterSucces(source);
      else if (run.statut === 'echec' && estEchecTechnique(run.message)) noterEchecTechnique(source, run.message);
    },

    /** Incident technique en cours de client (ex. telechargement d'un avis expire). */
    noterIncident(source, raison) {
      noterEchecTechnique(source, raison);
    },

    /** Vrai (une seule fois) si le dernier echec technique de `source` est survenu a une
     *  vitesse acceleree : l'appelant refait le client, desormais plus lentement. */
    aRefairePlusLent(source) {
      return aRefaire.delete(source);
    },

    /** Etat lisible par l'interface. */
    etat() {
      return Object.entries(SOURCES_RYTHMEES).map(([source, libelle]) => {
        const e = etat(source);
        return {
          source,
          libelle,
          mode: e.mode,
          vitesse: VITESSES[e.niveau],
          plafond: e.plafond === null ? null : VITESSES[e.plafond],
          plafond_clients: e.plafondRestant,
          serie: e.serie,
          accelerer_apres: ACCELERER_APRES,
          dernier: e.dernier,
        };
      });
    },

    /** Reglage manuel : 'auto' (adaptative, repart de la vitesse normale) ou l'id d'une vitesse fixe. */
    regler(source, reglage) {
      if (!rythmee(source)) throw new Error(`Organisme sans vitesse réglable : ${source}`);
      const e = etat(source);
      if (reglage === 'auto') {
        Object.assign(e, etatInitial());
        annoncer(source, e, `adaptative — repart de la vitesse ${lib(NORMALE)}.`);
      } else {
        const n = VITESSES.findIndex((v) => v.id === reglage);
        if (n < 0) throw new Error(`Vitesse inconnue : ${reglage}`);
        Object.assign(e, etatInitial(), { mode: 'fixe', niveau: n });
        annoncer(source, e, `fixée à ${lib(n)} (réglage manuel).`);
      }
      aRefaire.delete(source);
      sauver();
    },

    /** fn(source, ligne) : appele a chaque changement de vitesse (journal du portail). */
    surChangement(fn) {
      ecouteurs.add(fn);
      return () => ecouteurs.delete(fn);
    },
  };
}

const __dirname = dirname(fileURLToPath(import.meta.url));
// Sous `node --test` (NODE_TEST_CONTEXT), etat en memoire : les tests des robots sur faux
// sites ne doivent pas changer la vitesse memorisee de l'installation.
export const rythme = creerRythme({ fichier: process.env.NODE_TEST_CONTEXT ? null : resolve(__dirname, '..', 'data', 'rythme.json') });
