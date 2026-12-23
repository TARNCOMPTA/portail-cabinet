// Routes des clients impots : fiches, import, liste noire ; fusions de clients (vue
// « Clients » transverse).
import { listClients, getClientBySiret, listeNoire, createClient, importClients, updateClient, getClient, deleteClient, getCabinetFull } from '../db.js';
import * as fusions from '../fusions-db.js';
import * as attentes from '../attentes-db.js';

export function installerClients(app) {
  // ---- Clients --------------------------------------------------------------
  app.get('/api/clients', (req, res) => res.json(listClients()));

  app.post('/api/clients', (req, res) => {
    const { nom, siret, dossier, cabinet_id } = req.body || {};
    if (!nom || !siret) return res.status(400).json({ error: 'nom et SIRET sont requis.' });
    if (getClientBySiret(siret)) return res.status(409).json({ error: 'Un client avec ce SIRET existe déjà.' });
    listeNoire.retirerListeNoireParSiret(siret); // ajout volontaire = sortie de liste noire
    res.status(201).json(createClient({ nom, siret, dossier, cabinet_id: cabinet_id || null }));
  });

  app.post('/api/clients/import', (req, res) => {
    const clients = req.body?.clients;
    if (!Array.isArray(clients) || clients.length === 0) return res.status(400).json({ error: 'Aucune ligne à importer.' });
    if (clients.length > 5000) return res.status(400).json({ error: 'Trop de lignes (max 5000).' });
    for (const c of clients) listeNoire.retirerListeNoireParSiret(c?.siret); // import volontaire
    res.json(importClients(clients, req.body?.cabinet_id || null));
  });

  app.put('/api/clients/:id', (req, res) => {
    const avant = getClient(Number(req.params.id));
    if (!avant) return res.status(404).json({ error: 'Client introuvable.' });
    const c = updateClient(avant.id, req.body || {});
    if (c.siret !== avant.siret) attentes.reprendre({ source: 'impots', client_id: c.id, cause: 'introuvable' });
    res.json(c);
  });

  // Suppression = mise en liste noire (la synchro ne recreera pas ce client).
  app.delete('/api/clients/:id', (req, res) => {
    const c = getClient(Number(req.params.id));
    if (c?.siret) listeNoire.ajouterListeNoire({ siret: c.siret, nom: c.nom, cabinet_id: c.cabinet_id });
    deleteClient(Number(req.params.id));
    res.json({ ok: true, liste_noire: !!c?.siret });
  });

  // ---- Liste noire (clients supprimes, proteges de la synchro) ---------------
  app.get('/api/liste-noire', (req, res) => res.json(listeNoire.listListeNoire()));
  app.post('/api/liste-noire/:id/reintegrer', (req, res) => {
    const entree = listeNoire.retirerListeNoire(Number(req.params.id));
    if (!entree) return res.status(404).json({ error: 'Entrée introuvable.' });
    if (getClientBySiret(entree.siret)) return res.json({ ok: true, nom: entree.nom, deja_present: true });
    const cabinetOk = entree.cabinet_id && getCabinetFull(entree.cabinet_id) ? entree.cabinet_id : null;
    const c = createClient({ nom: entree.nom || entree.siret, siret: entree.siret, cabinet_id: cabinetOk });
    res.json({ ok: true, nom: c.nom, client_id: c.id, sans_cabinet: !cabinetOk });
  });

  // ---- Dossiers mis de côté (« À traiter », avis manquants) ------------------
  app.get('/api/attentes', (req, res) => res.json(attentes.listerAttentes()));
  app.post('/api/attentes', (req, res) => {
    try {
      attentes.mettreDeCote(req.body || {}, req.user?.nom || req.user?.email);
      res.status(201).json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post('/api/attentes/reprendre', (req, res) => {
    attentes.reprendre(req.body || {});
    res.json({ ok: true });
  });

  // ---- Fusions de clients (vue « Clients » transverse) ----------------------
  app.get('/api/fusions', (req, res) => res.json(fusions.listFusions()));
  app.post('/api/fusions', (req, res) => {
    try {
      res.status(201).json(fusions.createFusion(req.body?.nom, req.body?.membres));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.delete('/api/fusions/:id', (req, res) => {
    fusions.deleteFusion(Number(req.params.id));
    res.json({ ok: true });
  });
}
