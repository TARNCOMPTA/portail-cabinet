// Routes du tableau de bord : version et mise à jour, compteurs, historique, état et
// avancement des récupérations.
import { stats as statsImpots, listCabinets, listRuns, cabinetsConfigure } from '../db.js';
import * as carpimko from '../carpimko-db.js';
import * as carmf from '../carmf-db.js';
import * as carcdsf from '../carcdsf-db.js';
import * as carpv from '../carpv-db.js';
import * as ir from '../ir-db.js';
import { depuisRequete, RUNS_PERIODE_MAX, clientIdRequete } from './source-login.js';
import * as urssafDb from '../urssaf-db.js';
import { versionLocale, verifierMaj, appliquerMaj } from '../update.js';
import { requireAdmin } from '../auth.js';
import * as captchaRelais from '../captcha-relais.js';
import { enCours, SOURCES, suiviDe, suivis, fenetre } from '../suivi.js';

export function installerTableauDeBord(app) {
  // ---- Mise a jour ----------------------------------------------------------
  app.get('/api/version', (req, res) => res.json({ version: versionLocale() }));
  app.get('/api/update/check', requireAdmin, async (req, res) => res.json(await verifierMaj()));
  app.post('/api/update/apply', requireAdmin, async (req, res) => {
    try {
      res.json(await appliquerMaj((m) => console.log('[maj] ' + m)));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // ---- Compteurs du tableau de bord -----------------------------------------
  // UNE requete pour les indicateurs des 6 sources. Avant, l'interface en lancait 20
  // toutes les 10 s (clients + documents + runs de chaque source, listes INTEGRALES)
  // pour n'en garder que des .length : sur un portefeuille charge, plusieurs Mo de
  // JSON par minute et par onglet, plus un tri temporaire SQLite a chaque appel.
  // `parSource` alimente les compteurs de la barre laterale sans charger les listes.
  app.get('/api/stats', (req, res) => {
    const bases = { impots: { stats: statsImpots }, urssaf: urssafDb, carpimko, carmf, carcdsf, carpv, ir };
    const parSource = {};
    const total = { clients: 0, documents: 0, runs: 0 };
    for (const [nom, base] of Object.entries(bases)) {
      let s = { clients: 0, documents: 0, runs: 0 };
      try {
        if (base?.stats) s = base.stats();
      } catch {
        /* base indisponible : on n'ecroule pas tout le tableau de bord pour un compteur */
      }
      parSource[nom] = s;
      total.clients += s.clients;
      total.documents += s.documents;
      total.runs += s.runs;
    }
    let comptes = 0;
    try {
      comptes = listCabinets().length + urssafDb.listCabinets().length;
    } catch {
      /* idem */
    }
    res.json({ ...total, comptes, parSource });
  });

  // ---- Historique -----------------------------------------------------------
  app.get('/api/runs', (req, res) => {
    const depuis = depuisRequete(req.query.depuis);
    res.json(listRuns(depuis ? RUNS_PERIODE_MAX : 500, depuis, clientIdRequete(req.query.client_id)));
  });
  // `saisie` : un code est attendu dans le bandeau (captcha impots, code CARCDSF) — l'interface
  // doit alors sonder /api/captcha meme si aucune recuperation n'est listee (test de connexion).
  app.get('/api/status', (req, res) => res.json({ enCours: [...enCours], cabinets: cabinetsConfigure(), saisie: captchaRelais.etat().actif }));
  // Avancement. `?source=carmf` renvoie le suivi de cette seule source. Sans parametre :
  // vue AGREGEE de la fenetre en cours (champs historiques conserves — src/mcp-http.js et
  // l'interface les lisent) ENRICHIE de `sources` (detail par organisme) et `actives`.
  app.get('/api/progress', (req, res) => {
    const src = String(req.query.source || '')
      .trim()
      .toLowerCase();
    if (src) {
      if (!SOURCES.includes(src)) return res.status(400).json({ error: `Source inconnue : ${src}` });
      return res.json(suiviDe(src));
    }
    const dansFenetre = [...suivis.values()].filter((p) => p.demarre_le && (!fenetre.demarre_le || p.demarre_le >= fenetre.demarre_le));
    const actives = dansFenetre.filter((p) => p.actif);
    // Journaux fusionnes : prefixes par organisme (sinon illisible a plusieurs) et
    // tries sur leur horodatage de debut de ligne. Plafond global, pas 400 x 6.
    //
    // Comparaison BINAIRE et non localeCompare : les lignes commencent toutes par un
    // horodatage « HH:MM:SS » a format fixe, l'ordre est donc identique — mais
    // localeCompare instancie la collation Intl a chaque comparaison, soit ~2400 chaines
    // collationnees toutes les 2 secondes et par onglet ouvert (cette route est sondee
    // en continu pendant une tournee). C'etait le poste de calcul le plus lourd du serveur.
    const logs = dansFenetre
      .flatMap((p) => p.logs.map((l) => ({ cle: l, texte: dansFenetre.length > 1 ? `${p.source.toUpperCase()} · ${l}` : l })))
      .sort((a, b) => (a.cle < b.cle ? -1 : a.cle > b.cle ? 1 : 0))
      .map((x) => x.texte)
      .slice(-600);
    res.json({
      actif: actives.length > 0,
      total: dansFenetre.reduce((n, p) => n + p.total, 0),
      fait: dansFenetre.reduce((n, p) => n + p.fait, 0),
      courant:
        actives
          .map((p) => p.courant)
          .filter(Boolean)
          .join(' · ') || null,
      source: (actives.length ? actives : dansFenetre).map((p) => p.source).join(',') || null,
      demarre_le: fenetre.demarre_le,
      fini_le: actives.length ? null : dansFenetre.reduce((m, p) => (!m || (p.fini_le && p.fini_le > m) ? p.fini_le || m : m), null),
      resultats: dansFenetre.flatMap((p) => p.resultats.map((r) => ({ ...r, source: p.source }))),
      logs,
      sources: Object.fromEntries(dansFenetre.map((p) => [p.source, p])),
      actives: actives.map((p) => p.source),
    });
  });
  // Indique a l'interface si la vue navigateur a distance (noVNC) est disponible (serveur).
  app.get('/api/config', (req, res) => res.json({ remoteBrowser: !!process.env.REMOTE_BROWSER }));
}
