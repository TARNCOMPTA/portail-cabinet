// Routes des clients impots : fiches, import, liste noire ; fusions de clients (vue
// « Clients » transverse).
import { listClients, getClientBySiret, listeNoire, createClient, importClients, updateClient, getClient } from '../db.js';
import * as fusions from '../fusions-db.js';
import * as attentes from '../attentes-db.js';

export function installerClients(app) {
  // ---- Clients --------------------------------------------------------------
  app.get('/api/clients', (req, res) => res.json(listClients()));

  app.post('/api/clients', (req, res) => {
    const { nom, siret, dossier, cabinet_id } = req.body || {};
    if (!nom || !siret) return res.status(400).json({ error: 'nom et SIRET sont requis.' });
    if (getClientBySiret(siret)) return res.status(409).json({ error: 'Un client avec ce SIRET existe déjà.' });
    const revenu = listeNoire.reintegrerParSiret(siret); // ajout volontaire : le client retiré revient, avec ses documents
    const fiche = { nom, siret, dossier, cabinet_id: cabinet_id || null };
    res.status(201).json(revenu ? updateClient(revenu.client_id, fiche) : createClient(fiche));
  });

  app.post('/api/clients/import', (req, res) => {
    const clients = req.body?.clients;
    if (!Array.isArray(clients) || clients.length === 0) return res.status(400).json({ error: 'Aucune ligne à importer.' });
    if (clients.length > 5000) return res.status(400).json({ error: 'Trop de lignes (max 5000).' });
    for (const c of clients) listeNoire.reintegrerParSiret(c?.siret); // import volontaire
    res.json(importClients(clients, req.body?.cabinet_id || null));
  });

  app.put('/api/clients/:id', (req, res) => {
    const avant = getClient(Number(req.params.id));
    if (!avant) return res.status(404).json({ error: 'Client introuvable.' });
    const c = updateClient(avant.id, req.body || {});
    if (c.siret !== avant.siret) attentes.reprendre({ source: 'impots', client_id: c.id, cause: 'introuvable' });
    res.json(c);
  });

  // Retrait : la synchro ne recreera pas ce client, « Réintégrer » le rend avec ses documents.
  app.delete('/api/clients/:id', (req, res) => {
    const retire = listeNoire.retirerClient(req.params.id);
    res.json({ ok: true, liste_noire: !!retire, ...retire });
  });

  // ---- Liste noire (clients supprimes, proteges de la synchro) ---------------
  app.get('/api/liste-noire', (req, res) => res.json(listeNoire.listListeNoire()));
  app.post('/api/liste-noire/:id/reintegrer', (req, res) => {
    const r = listeNoire.reintegrer(req.params.id);
    if (!r) return res.status(404).json({ error: 'Entrée introuvable.' });
    res.json({ ok: true, ...r });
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
