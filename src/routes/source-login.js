// Routeur générique pour une "source par login/mot de passe" (CARPIMKO, CARMF, CARPV,
// CARCDSF). Toutes ces sources exposent les memes routes /api/<source>/* (clients CRUD,
// import, documents, runs, recuperation). On les mutualise ici : ajouter une caisse =
// une ligne dans server.js. L'etat de progression (partage entre toutes les sources)
// est fourni par server.js via `ctx`.
import express from 'express';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { filtrerReprise, REPRISE_HEURES, creerDisjoncteur, ECHECS_CONSECUTIFS_MAX } from '../reprise.js';
import { rythme } from '../rythme.js';

/**
 * @param {string} source  identifiant court (ex 'carmf') = prefixe d'URL et de verrou.
 * @param {{db:object, scraper:Function, tousDocuments?:boolean, navigateur?:boolean, ctx:object, lancerTousPerso?:Function}} opts
 *   ctx = { enCours, progression, progLog, demarrerSuivi, terminerSuivi, doitArreter, resetArret }
 *   navigateur = le scraper pilote Chromium (CARPIMKO, CARMF) : en lot, UN SEUL navigateur
 *     est lance pour toute la tournee et prete a chaque client. Les caisses sur API JSON
 *     (CARCDSF, CARPV) n'ouvrent aucun navigateur : laisser a false.
 *   lancerTousPerso(extra, defaut) = tournee de remplacement (compte tiers CARCDSF), qui
 *     peut se rabattre sur la tournee par defaut `defaut(extra)`.
 * @returns {{router:import('express').Router, lancerTous:(opts?:object)=>object}}
 */
// ?depuis=AAAA-MM-JJ[ HH:MM:SS] des routes /runs (UTC, comme lance_le) ; null si absent ou invalide.
export const depuisRequete = (q) => (/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(String(q || '')) ? String(q) : null);
// Avec `depuis`, TOUTE la periode est renvoyee (garde-fou large) : un controle quotidien
// des echecs ne doit pas les perdre derriere les 300 derniers passages d'une grosse tournee.
export const RUNS_PERIODE_MAX = 5000;
// ?client_id=N des routes /runs : historique COMPLET de ce client (null si absent ou invalide).
export const clientIdRequete = (q) => (/^\d+$/.test(String(q ?? '')) ? Number(q) : null);

// { ids: [...] } d'une récupération par sélection : identifiants entiers, sans doublon.
export const idsRequete = (ids) => new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger));

export function creerRouteurSourceLogin(source, { db, scraper, tousDocuments = false, navigateur = false, ctx, lancerTousPerso }) {
  const r = express.Router();
  const { enCours, progression, progLog, demarrerSuivi, terminerSuivi } = ctx;
  const SRC = source.toUpperCase();
  const champId = source === 'carpimko' ? 'numéro de dossier' : 'identifiant';

  // ---- CRUD clients ----
  r.get('/clients', (req, res) => res.json(db.listClients()));
  r.post('/clients', (req, res) => {
    const { nom, login, password, notes, dossier, profession } = req.body || {};
    if (!nom || !login || !password) return res.status(400).json({ error: `Nom, ${champId} et mot de passe sont requis.` });
    if (db.getClientByLogin(login)) return res.status(409).json({ error: `Un client avec ce ${champId} existe déjà.` });
    res.status(201).json(db.createClient({ nom, login, password, notes, dossier, profession }));
  });
  r.post('/clients/import', (req, res) => {
    const clients = req.body?.clients;
    if (!Array.isArray(clients) || clients.length === 0) return res.status(400).json({ error: 'Aucune ligne à importer.' });
    if (clients.length > 5000) return res.status(400).json({ error: 'Trop de lignes (max 5000).' });
    res.json(db.importClients(clients));
  });
  r.put('/clients/:id', (req, res) => {
    const c = db.updateClient(Number(req.params.id), req.body || {});
    if (!c) return res.status(404).json({ error: 'Client introuvable.' });
    res.json(c);
  });
  r.delete('/clients/:id', (req, res) => {
    db.deleteClient(Number(req.params.id));
    res.json({ ok: true });
  });
  r.get('/clients/:id/documents', (req, res) => {
    if (!db.getClient(Number(req.params.id))) return res.status(404).json({ error: 'Client introuvable.' });
    res.json(db.listDocuments(Number(req.params.id)));
  });
  r.get('/documents', (req, res) => res.json(db.listAllDocuments()));
  r.get('/documents/:id/file', (req, res) => {
    const doc = db.getDocument(req.params.id);
    if (!doc || !existsSync(doc.fichier)) return res.status(404).json({ error: 'Fichier introuvable.' });
    res.download(doc.fichier, basename(doc.fichier));
  });
  r.get('/runs', (req, res) => {
    const depuis = depuisRequete(req.query.depuis);
    res.json(db.listRuns(depuis ? RUNS_PERIODE_MAX : 300, depuis, clientIdRequete(req.query.client_id)));
  });

  // ---- Recuperation (un client) ----
  async function lancerUn(clientId, res, extra = {}) {
    const creds = db.getClientCredentials(clientId);
    if (!creds) return res?.status(404).json({ error: 'Client introuvable.' });
    const key = `${source}:${clientId}`;
    if (enCours.has(key)) return res?.status(409).json({ error: 'Une récupération est déjà en cours pour ce client.' });
    enCours.add(key);
    res?.json({ started: true, client: creds.nom });
    const suiviLocal = !progression.actif;
    // `courant` seulement si on tient le suivi : sinon une recuperation d'un client
    // isole ecraserait le « client en cours » du lot de la meme caisse.
    if (suiviLocal) {
      demarrerSuivi(1, source);
      progression.courant = creds.nom;
    }
    try {
      const rr = await scraper(creds, { ...extra, onLog: progLog });
      if (suiviLocal)
        progression.resultats.push({
          nom: creds.nom,
          ok: !!rr?.ok,
          message: rr?.ok ? `${rr.docs?.length ?? 0} nouveau(x)${rr.dejaPresents ? ` + ${rr.dejaPresents} déjà présent(s)` : ''}` : rr?.error || 'erreur',
          nb_docs: rr?.docs?.length ?? 0,
        });
    } catch (e) {
      progLog(`ERREUR : ${e.message}`);
      if (suiviLocal) progression.resultats.push({ nom: creds.nom, ok: false, message: e.message, nb_docs: 0 });
    } finally {
      enCours.delete(key);
      if (suiviLocal) {
        progression.fait = 1;
        terminerSuivi();
      }
    }
  }

  // ---- Recuperation (tous les clients ; utilisee aussi par le planificateur) ----
  // `ids` : seulement ces clients, sans sauter les récents (choix explicite). Un mot de passe
  // refusé reste TOUJOURS ignoré : le rejouer peut faire bloquer le compte par la caisse.
  function lancerTous(extra = {}, { ids } = {}) {
    if (enCours.has(`${source}:all`)) return { started: false };
    const clients = db.listClients().filter((c) => !ids || ids.has(c.id));
    const deverrouilles = clients.filter((c) => !c.verrouille);
    const ignores = clients.filter((c) => c.verrouille).map((c) => c.nom);
    const reprise = ids ? { aFaire: deverrouilles, ignores: 0 } : filtrerReprise(deverrouilles);
    const aTraiter = reprise.aFaire;
    enCours.add(`${source}:all`);
    ctx.resetArret();
    demarrerSuivi(aTraiter.length, source);
    if (ignores.length) progLog(`${ignores.length} client(s) verrouillé(s) ignoré(s) : ${ignores.join(', ')}`);
    if (reprise.ignores) progLog(`Reprise : ${reprise.ignores} client(s) ${SRC} déjà récupéré(s) il y a moins de ${REPRISE_HEURES} h, ignoré(s).`);
    // Disjoncteur : N echecs consecutifs = site de la caisse indisponible -> arret du lot
    // (la reprise repartira du premier client non recupere au prochain lancement).
    const disj = creerDisjoncteur();
    const lot = {}; // partagé par les clients du lot (session du compte tiers CARCDSF)
    (async () => {
      // UN navigateur pour toute la tournee, prete a chaque client via `opts.browser`.
      // Avant, chaque client relancait un Chromium complet : sur 100 clients, 2 a 3
      // minutes passees uniquement a demarrer et arreter des processus. L'isolation
      // reste totale, elle est assuree par un contexte neuf par client (navigateur.js).
      // Si le lancement echoue, on continue sans : chaque scraper ouvrira le sien.
      let partage = null;
      if (navigateur) {
        try {
          const { ouvrirNavigateurLot } = await import('../navigateur.js');
          partage = await ouvrirNavigateurLot();
        } catch (e) {
          progLog(`(navigateur partagé indisponible : ${e.message} — un navigateur par client)`);
        }
      }
      try {
        for (const c of aTraiter) {
          if (ctx.doitArreter()) {
            progLog('Arrêt demandé.');
            break;
          }
          if (disj.declenche()) {
            progLog(
              `⚠ ${ECHECS_CONSECUTIFS_MAX} échecs consécutifs : le site ${SRC} semble indisponible — arrêt du lot. La prochaine récupération reprendra au premier client non récupéré.`,
            );
            break;
          }
          const key = `${source}:${c.id}`;
          if (enCours.has(key)) {
            progression.fait++;
            continue;
          }
          enCours.add(key);
          progression.courant = c.nom;
          try {
            const creds = db.getClientCredentials(c.id);
            if (creds) {
              let rr = await scraper(creds, { ...extra, onLog: progLog, browser: partage || undefined, lot });
              // Vitesse adaptative : client rate a une vitesse acceleree (erreur technique) -> la
              // vitesse vient de baisser, on le refait une fois, plus lentement.
              if (rythme.aRefairePlusLent(source) && !rr?.ok) {
                progLog(`[${c.nom}] Nouvel essai à vitesse réduite (erreur technique à vitesse accélérée).`);
                rr = await scraper(creds, { ...extra, onLog: progLog, browser: partage || undefined, lot });
              }
              disj.noter(!!rr?.ok);
              progression.resultats.push({
                nom: c.nom,
                ok: !!rr?.ok,
                message: rr?.ok ? `${rr.docs?.length ?? 0} nouveau(x)${rr.dejaPresents ? ` + ${rr.dejaPresents} déjà présent(s)` : ''}` : rr?.error || 'erreur',
                nb_docs: rr?.docs?.length ?? 0,
              });
            }
          } catch (e) {
            disj.noter(false);
            progLog(`[${c.nom}] ERREUR : ${e.message}`);
            progression.resultats.push({ nom: c.nom, ok: false, message: e.message, nb_docs: 0 });
          } finally {
            enCours.delete(key);
            progression.fait++;
          }
        }
      } finally {
        if (partage) await partage.close().catch(() => {});
        enCours.delete(`${source}:all`);
        terminerSuivi();
        progLog(`Récupération ${SRC} terminée.`);
      }
    })();
    return { started: true, total: aTraiter.length, ignores, deja: reprise.ignores };
  }

  r.post('/clients/:id/scrape', (req, res) => {
    const id = Number(req.params.id);
    const verrou = db.clientVerrouille(id);
    if (verrou.verrouille && !req.body?.force)
      return res.status(423).json({
        error: 'verrou_mdp',
        message: 'Compte verrouillé : la dernière connexion a échoué (mot de passe). Corrige-le ou force la tentative.',
        detail: verrou.message,
      });
    lancerUn(id, res, tousDocuments ? { tousDocuments: !!req.body?.tousDocuments } : {});
  });
  const lancer = lancerTousPerso ? (extra = {}) => lancerTousPerso(extra, lancerTous) : lancerTous;

  r.post('/scrape-all', (req, res) => {
    const resu = lancer(tousDocuments ? { tousDocuments: !!req.body?.tousDocuments } : {});
    if (!resu.started) return res.status(409).json({ error: `Une récupération ${SRC} globale est déjà en cours.` });
    res.json(resu);
  });

  // Une sélection de clients (même contrat que /api/scrape-selection des impôts). Le compte tiers
  // CARCDSF passe aussi par ici, client par client mais sur une seule connexion (`lot`) : sa tournée
  // unique traite tout le portefeuille.
  r.post('/scrape-selection', (req, res) => {
    const ids = idsRequete(req.body?.ids);
    if (!ids.size) return res.status(400).json({ error: 'Aucun client sélectionné.' });
    const resu = lancerTous(tousDocuments ? { tousDocuments: !!req.body?.tousDocuments } : {}, { ids });
    if (!resu.started) return res.status(409).json({ error: `Une récupération ${SRC} est déjà en cours.` });
    res.json(resu);
  });

  return { router: r, lancerTous: lancer, db };
}
