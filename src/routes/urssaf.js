// Routes URSSAF : comptes cabinet, clients, liste noire, documents, récupérations.
// lancerUrssafTous sert aussi au planificateur (server.js).
import { basename } from 'node:path';
import { existsSync } from 'node:fs';
import { getSetting } from '../db.js';
import { requireAdmin } from '../auth.js';
import { filtrerReprise, REPRISE_HEURES, creerDisjoncteur, ECHECS_CONSECUTIFS_MAX } from '../reprise.js';
import { depuisRequete, RUNS_PERIODE_MAX, clientIdRequete, idsRequete } from './source-login.js';
import * as urssafDb from '../urssaf-db.js';
import * as attentes from '../attentes-db.js';
import { scrapeAll as scrapeAllUrssaf, listerClients as listerClientsUrssaf, scrapeClient as scrapeClientUrssaf } from '../scraper-urssaf.js';
import { enCours, reserverClients, demarrerSuivi, journalUrssaf, arretDemande, suiviUrssaf, libererClients, terminerSuivi, estReserve } from '../suivi.js';

// Recuperation URSSAF de TOUS les clients (utilisee par la route ET la planification), ou
// seulement de ceux dont l'id est dans `ids` (choix explicite : pas de saut des récents).
// Toujours UNE session a la fois : jamais plusieurs récupérations unitaires en parallèle.
export function lancerUrssafTous({ ids } = {}) {
  if (!urssafDb.cabinetsConfigure()) return { started: false, raison: 'compte' };
  if (enCours.has('urssaf:all')) return { started: false };
  // Un client en cours de récupération a déjà sa session sur le compte du cabinet.
  if (ids && [...enCours].some((k) => /^urssaf:\d+$/.test(k))) return { started: false };
  const tous = urssafDb.listClients();
  const { aFaire, ignores } = ids
    ? { aFaire: tous.filter((c) => ids.has(c.id)), ignores: 0 }
    : filtrerReprise(attentes.sansIntrouvablesMisDeCote('urssaf', tous));
  const deCote = ids ? 0 : tous.length - attentes.sansIntrouvablesMisDeCote('urssaf', tous).length;
  const parCabinet = new Map();
  for (const c of aFaire) {
    if (!c.cabinet_id) continue;
    if (!parCabinet.has(c.cabinet_id)) parCabinet.set(c.cabinet_id, []);
    parCabinet.get(c.cabinet_id).push(c);
  }
  const total = [...parCabinet.values()].reduce((n, arr) => n + arr.length, 0);
  enCours.add('urssaf:all');
  // Reserve les clients du lot (voir reserverClients) : pas de 2e session sur le meme compte.
  const idsLot = [...parCabinet.values()].flat().map((c) => c.id);
  reserverClients('urssaf', idsLot);
  demarrerSuivi('urssaf', total);
  if (deCote) journalUrssaf(`${deCote} dossier(s) URSSAF introuvable(s) mis de côté : non retenté(s) avant la date prévue.`);
  if (ignores) journalUrssaf(`Reprise : ${ignores} client(s) URSSAF déjà récupéré(s) il y a moins de ${REPRISE_HEURES} h, ignoré(s).`);
  const disj = creerDisjoncteur();
  let arretAuto = false;
  (async () => {
    try {
      for (const [cabinetId, sousClients] of parCabinet) {
        if (arretDemande('urssaf') || arretAuto) break;
        const cab = urssafDb.getCabinetFull(cabinetId);
        if (!cab) continue;
        await scrapeAllUrssaf(sousClients, {
          cabinet: cab,
          baseFolder: getSetting('destination_folder'),
          shouldStop: () => arretDemande('urssaf') || arretAuto,
          onLog: journalUrssaf,
          onClient: (nom) => {
            suiviUrssaf.courant = nom;
          },
          onResult: (r) => {
            suiviUrssaf.resultats.push(r);
            suiviUrssaf.fait++;
            disj.noter(!!r.ok || !!r.absent); // compte absent, session verifiee : le site repond
            if (disj.declenche() && !arretAuto) {
              arretAuto = true;
              journalUrssaf(
                `⚠ ${ECHECS_CONSECUTIFS_MAX} échecs consécutifs : le site URSSAF semble indisponible ou la session déconnectée — arrêt du lot. La prochaine récupération reprendra au premier dossier non récupéré.`,
              );
            }
          },
        });
      }
    } finally {
      enCours.delete('urssaf:all');
      libererClients('urssaf', idsLot);
      terminerSuivi('urssaf');
      journalUrssaf('Récupération URSSAF terminée.');
    }
  })();
  return { started: true, total, ignores };
}

export function installerUrssaf(app) {
  // ===========================================================================
  //  SOURCE URSSAF (module autonome : base urssaf.db, tiers declarant par SIRET)
  //  Connexion login/mot de passe, sans captcha (navigateur invisible). Suivi de
  //  progression partage avec les autres sources.
  // ===========================================================================
  // Ajouter, modifier ou supprimer un compte : administrateurs seulement (voir cabinets.js).
  app.get('/api/urssaf/cabinets', (req, res) => res.json(urssafDb.listCabinets()));
  app.post('/api/urssaf/cabinets', requireAdmin, (req, res) => {
    const { libelle, login, password } = req.body || {};
    if (!login) return res.status(400).json({ error: 'Identifiant du compte URSSAF (e-mail) requis.' });
    if (urssafDb.getCabinetByLogin(login)) return res.status(409).json({ error: 'Un compte avec cet e-mail existe déjà.' });
    res.status(201).json(urssafDb.createCabinet({ libelle, login, password }));
  });
  app.put('/api/urssaf/cabinets/:id', requireAdmin, (req, res) => {
    const c = urssafDb.updateCabinet(Number(req.params.id), req.body || {});
    if (!c) return res.status(404).json({ error: 'Compte introuvable.' });
    res.json(c);
  });
  app.delete('/api/urssaf/cabinets/:id', requireAdmin, (req, res) => {
    urssafDb.deleteCabinet(Number(req.params.id));
    res.json({ ok: true });
  });

  // Synchronise le portefeuille d'UN compte cabinet (importe ses clients par SIRET).
  app.post('/api/urssaf/cabinets/:id/sync', async (req, res) => {
    const id = Number(req.params.id);
    const cab = urssafDb.getCabinetFull(id);
    if (!cab) return res.status(404).json({ error: 'Compte introuvable.' });
    const key = 'urssaf:sync:' + id;
    if (enCours.has(key)) return res.status(409).json({ error: 'Synchronisation déjà en cours pour ce compte.' });
    enCours.add(key);
    try {
      const rows = await listerClientsUrssaf(cab, { onLog: journalUrssaf });
      // Liste noire : les clients supprimes volontairement ne sont pas recrees.
      const aImporter = rows.filter((r) => !urssafDb.listeNoire.estListeNoire(r.siret));
      const bilan = urssafDb.importClients(aImporter, id);
      res.json({ ...bilan, total: rows.length, liste_noire: rows.length - aImporter.length });
    } catch (e) {
      res.status(500).json({ error: e.message });
    } finally {
      enCours.delete(key);
    }
  });

  app.get('/api/urssaf/clients', (req, res) => res.json(urssafDb.listClients()));
  app.post('/api/urssaf/clients', (req, res) => {
    const { nom, siret, dossier, cabinet_id } = req.body || {};
    if (!nom || !siret) return res.status(400).json({ error: 'Nom et SIRET sont requis.' });
    if (urssafDb.getClientBySiret(siret)) return res.status(409).json({ error: 'Un client avec ce SIRET existe déjà.' });
    urssafDb.listeNoire.retirerListeNoireParSiret(siret); // ajout volontaire = sortie de liste noire
    res.status(201).json(urssafDb.createClient({ nom, siret, dossier, cabinet_id: cabinet_id || null }));
  });
  app.post('/api/urssaf/clients/import', (req, res) => {
    const clients = req.body?.clients;
    if (!Array.isArray(clients) || clients.length === 0) return res.status(400).json({ error: 'Aucune ligne à importer.' });
    if (clients.length > 5000) return res.status(400).json({ error: 'Trop de lignes (max 5000).' });
    for (const c of clients) urssafDb.listeNoire.retirerListeNoireParSiret(c?.siret); // import volontaire
    res.json(urssafDb.importClients(clients, req.body?.cabinet_id || null));
  });
  // Synchronise UNE fiche depuis le portefeuille URSSAF (nom, rattachement — pas les
  // documents). Une session cabinet est ouverte, la ligne du SIRET est appliquée via
  // importClients (donc verrou de nom et regles habituelles respectes).
  app.post('/api/urssaf/clients/:id/sync', async (req, res) => {
    const c = urssafDb.getClient(Number(req.params.id));
    if (!c) return res.status(404).json({ error: 'Client introuvable.' });
    const cab = c.cabinet_id ? urssafDb.getCabinetFull(c.cabinet_id) : null;
    if (!cab) return res.status(400).json({ error: "Rattache d'abord ce client à un compte URSSAF." });
    if ([...enCours].some((k) => String(k).startsWith('urssaf'))) return res.status(409).json({ error: 'Une opération URSSAF est déjà en cours.' });
    const key = 'urssaf:syncclient:' + c.id;
    enCours.add(key);
    try {
      const rows = await listerClientsUrssaf(cab, { onLog: journalUrssaf });
      const siret = String(c.siret || '').replace(/\D/g, '');
      const ligne = rows.find((r) => String(r.siret || '').replace(/\D/g, '') === siret);
      if (!ligne) return res.json({ ok: false, introuvable: true, total: rows.length });
      urssafDb.importClients([ligne], c.cabinet_id);
      const maj = urssafDb.getClient(c.id);
      res.json({ ok: true, nom: maj.nom, nom_verrouille: !!maj.nom_verrouille, nom_urssaf: ligne.nom });
    } catch (e) {
      res.status(500).json({ error: e.message });
    } finally {
      enCours.delete(key);
    }
  });

  app.put('/api/urssaf/clients/:id', (req, res) => {
    const avant = urssafDb.getClient(Number(req.params.id));
    if (!avant) return res.status(404).json({ error: 'Client introuvable.' });
    const maj = { ...(req.body || {}) };
    // Renommage MANUEL -> verrou : la synchro du portefeuille n'ecrasera plus ce nom
    // (cas nom d'usage au cabinet different du nom connu de l'URSSAF).
    if (maj.suivre_urssaf === true) maj.nom_verrouille = 0;
    else if (typeof maj.nom === 'string' && maj.nom.trim() && maj.nom.trim() !== avant.nom) maj.nom_verrouille = 1;
    delete maj.suivre_urssaf;
    const c = urssafDb.updateClient(Number(req.params.id), maj);
    if (c.siret !== avant.siret) attentes.reprendre({ source: 'urssaf', client_id: c.id, cause: 'introuvable' });
    res.json(c);
  });
  // Suppression = mise en liste noire (la synchro ne recreera pas ce client).
  app.delete('/api/urssaf/clients/:id', (req, res) => {
    const c = urssafDb.getClient(Number(req.params.id));
    if (c?.siret) urssafDb.listeNoire.ajouterListeNoire({ siret: c.siret, nom: c.nom, cabinet_id: c.cabinet_id });
    urssafDb.deleteClient(Number(req.params.id));
    res.json({ ok: true, liste_noire: !!c?.siret });
  });

  // ---- Liste noire URSSAF -----------------------------------------------------
  app.get('/api/urssaf/liste-noire', (req, res) => res.json(urssafDb.listeNoire.listListeNoire()));
  app.post('/api/urssaf/liste-noire/:id/reintegrer', (req, res) => {
    const entree = urssafDb.listeNoire.retirerListeNoire(Number(req.params.id));
    if (!entree) return res.status(404).json({ error: 'Entrée introuvable.' });
    if (urssafDb.getClientBySiret(entree.siret)) return res.json({ ok: true, nom: entree.nom, deja_present: true });
    const cabinetOk = entree.cabinet_id && urssafDb.getCabinetFull(entree.cabinet_id) ? entree.cabinet_id : null;
    const c = urssafDb.createClient({ nom: entree.nom || entree.siret, siret: entree.siret, cabinet_id: cabinetOk });
    res.json({ ok: true, nom: c.nom, client_id: c.id, sans_cabinet: !cabinetOk });
  });
  app.get('/api/urssaf/clients/:id/documents', (req, res) => {
    if (!urssafDb.getClient(Number(req.params.id))) return res.status(404).json({ error: 'Client introuvable.' });
    res.json(urssafDb.listDocuments(Number(req.params.id)));
  });
  app.get('/api/urssaf/documents', (req, res) => res.json(urssafDb.listAllDocuments()));
  app.get('/api/urssaf/documents/:id/file', (req, res) => {
    const doc = urssafDb.getDocument(req.params.id);
    if (!doc || !existsSync(doc.fichier)) return res.status(404).json({ error: 'Fichier introuvable.' });
    res.download(doc.fichier, basename(doc.fichier));
  });
  app.get('/api/urssaf/runs', (req, res) => {
    const depuis = depuisRequete(req.query.depuis);
    res.json(urssafDb.listRuns(depuis ? RUNS_PERIODE_MAX : 300, depuis, clientIdRequete(req.query.client_id)));
  });

  app.post('/api/urssaf/clients/:id/scrape', async (req, res) => {
    const id = Number(req.params.id);
    const client = urssafDb.getClient(id);
    if (!client) return res.status(404).json({ error: 'Client introuvable.' });
    const cab = urssafDb.getCabinetFullByClient(id);
    if (!cab) return res.status(400).json({ error: "Ce client n'est rattaché à aucun compte URSSAF." });
    const key = 'urssaf:' + id;
    if (enCours.has(key)) return res.status(409).json({ error: 'Une récupération est déjà en cours pour ce client.' });
    // Deux sessions URSSAF sur le meme compte cabinet ramenent les documents d'un AUTRE
    // dossier (session « collante ») — le scraper l'interdit explicitement.
    if (estReserve('urssaf', id))
      return res.status(409).json({
        error: 'Ce client est traité par la récupération globale en cours — attends la fin (deux sessions URSSAF sur le même compte mélangent les dossiers).',
      });
    enCours.add(key);
    res.json({ started: true, client: client.nom });
    const suiviLocal = !suiviUrssaf.actif;
    if (suiviLocal) {
      demarrerSuivi('urssaf', 1);
      suiviUrssaf.courant = client.nom;
    }
    try {
      const r = await scrapeClientUrssaf(client, { cabinet: cab, baseFolder: getSetting('destination_folder'), onLog: journalUrssaf });
      if (suiviLocal)
        suiviUrssaf.resultats.push({
          nom: client.nom,
          ok: !!r?.ok,
          message: r?.ok ? `${r.docs?.length ?? 0} document(s)` : r?.error || 'erreur',
          nb_docs: r?.docs?.length ?? 0,
        });
    } catch (e) {
      journalUrssaf(`ERREUR : ${e.message}`);
      if (suiviLocal) suiviUrssaf.resultats.push({ nom: client.nom, ok: false, message: e.message, nb_docs: 0 });
    } finally {
      enCours.delete(key);
      if (suiviLocal) {
        suiviUrssaf.fait = 1;
        terminerSuivi('urssaf');
      }
    }
  });
  app.post('/api/urssaf/scrape-all', (req, res) => {
    const r = lancerUrssafTous();
    if (r.raison === 'compte') return res.status(400).json({ error: "Configure d'abord au moins un compte URSSAF." });
    if (!r.started) return res.status(409).json({ error: 'Une récupération URSSAF globale est déjà en cours.' });
    res.json(r);
  });
  // Une sélection de clients (même contrat que /api/scrape-selection des impôts).
  app.post('/api/urssaf/scrape-selection', (req, res) => {
    const ids = idsRequete(req.body?.ids);
    if (!ids.size) return res.status(400).json({ error: 'Aucun client sélectionné.' });
    const r = lancerUrssafTous({ ids });
    if (r.raison === 'compte') return res.status(400).json({ error: "Configure d'abord au moins un compte URSSAF." });
    if (!r.started) return res.status(409).json({ error: 'Une récupération URSSAF est déjà en cours.' });
    res.json(r);
  });
}
