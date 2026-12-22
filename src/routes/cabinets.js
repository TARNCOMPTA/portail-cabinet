// Routes des comptes cabinet impots.gouv (espace professionnel) : comptes, synchronisation
// du portefeuille, tableau des habilitations.
import { resolve, basename } from 'node:path';
import { readdirSync, statSync, existsSync } from 'node:fs';
import { listCabinets, getCabinetByLogin, createCabinet, updateCabinet, deleteCabinet, getCabinetFull, listeNoire, importClients } from '../db.js';
import { listerClients, dossierHabilitations, recupererHabilitations } from '../scraper-impots.js';
import { requireAdmin } from '../auth.js';
import { enCours, suiviImpots, demarrerSuivi, journalImpots, terminerSuivi } from '../suivi.js';

export function installerCabinets(app) {
  // ---- Comptes cabinet ------------------------------------------------------
  // Ajouter, modifier ou supprimer un compte : administrateurs seulement (ces identifiants
  // ouvrent tout le portefeuille). La consultation (jamais le mot de passe), la
  // synchronisation et les habilitations restent ouvertes aux collaborateurs.
  app.get('/api/cabinets', (req, res) => res.json(listCabinets()));

  app.post('/api/cabinets', requireAdmin, (req, res) => {
    const { libelle, login, password } = req.body || {};
    // Connexion manuelle (captcha) : le mot de passe est facultatif (juste pour mémo).
    if (!login) return res.status(400).json({ error: 'Identifiant du cabinet (e-mail) requis.' });
    if (getCabinetByLogin(login)) return res.status(409).json({ error: 'Un compte avec cet e-mail existe déjà.' });
    res.status(201).json(createCabinet({ libelle, login, password }));
  });

  app.put('/api/cabinets/:id', requireAdmin, (req, res) => {
    const c = updateCabinet(Number(req.params.id), req.body || {});
    if (!c) return res.status(404).json({ error: 'Cabinet introuvable.' });
    res.json(c);
  });

  app.delete('/api/cabinets/:id', requireAdmin, (req, res) => {
    deleteCabinet(Number(req.params.id));
    res.json({ ok: true });
  });

  // Synchronise le portefeuille d'UN cabinet (importe ses clients, rattaches a ce cabinet).
  app.post('/api/cabinets/:id/sync', async (req, res) => {
    const id = Number(req.params.id);
    const cab = getCabinetFull(id);
    if (!cab) return res.status(404).json({ error: 'Cabinet introuvable.' });
    const key = 'sync:' + id;
    if (enCours.has(key)) return res.status(409).json({ error: 'Synchronisation déjà en cours pour ce cabinet.' });
    enCours.add(key);
    try {
      const rows = await listerClients(cab);
      // Liste noire : les clients supprimes volontairement ne sont pas recrees.
      const aImporter = rows.filter((r) => !listeNoire.estListeNoire(r.siret));
      const bilan = importClients(aImporter, id);
      res.json({ ...bilan, total: rows.length, liste_noire: rows.length - aImporter.length });
    } catch (e) {
      res.status(500).json({ error: e.message });
    } finally {
      enCours.delete(key);
    }
  });

  // ---- Tableau des habilitations (par compte espace pro) --------------------
  // Liste les tableaux deja telecharges pour un compte.
  app.get('/api/cabinets/:id/habilitations', (req, res) => {
    const cab = getCabinetFull(Number(req.params.id));
    if (!cab) return res.status(404).json({ error: 'Cabinet introuvable.' });
    const dir = dossierHabilitations(cab);
    let fichiers = [];
    try {
      fichiers = readdirSync(dir)
        .filter((f) => !f.startsWith('_diag') && !f.startsWith('.'))
        .map((f) => {
          // Un seul statSync par fichier (il y en avait deux, pour la meme donnee).
          const st = statSync(resolve(dir, f));
          return { nom: f, taille: st.size, modifie: st.mtime.toISOString() };
        })
        // Dates ISO, format fixe : comparaison binaire, pas de collation Intl.
        .sort((a, b) => (a.modifie < b.modifie ? 1 : a.modifie > b.modifie ? -1 : 0));
    } catch {
      /* dossier absent = aucun tableau */
    }
    res.json(fichiers);
  });

  // Sert un tableau d'habilitations (anti-LFI : nom simple, resolu DANS le dossier du compte).
  app.get('/api/cabinets/:id/habilitations/file', (req, res) => {
    const cab = getCabinetFull(Number(req.params.id));
    if (!cab) return res.status(404).end();
    const nom = basename(String(req.query.name || ''));
    const dir = dossierHabilitations(cab);
    const chemin = resolve(dir, nom);
    if (!nom || nom.startsWith('_diag') || !chemin.startsWith(dir) || !existsSync(chemin)) return res.status(404).json({ error: 'Fichier introuvable.' });
    res.download(chemin, nom);
  });

  // Recupere le tableau d'habilitations SEUL (session captcha dediee).
  app.post('/api/cabinets/:id/habilitations', async (req, res) => {
    const id = Number(req.params.id);
    const cab = getCabinetFull(id);
    if (!cab) return res.status(404).json({ error: 'Cabinet introuvable.' });
    const key = 'hab:' + id;
    if (enCours.has(key)) return res.status(409).json({ error: 'Récupération déjà en cours pour ce compte.' });
    enCours.add(key);
    res.json({ started: true });
    const suiviLocal = !suiviImpots.actif;
    if (suiviLocal) {
      demarrerSuivi('impots', 1);
      suiviImpots.courant = `Habilitations — ${cab.libelle || cab.login}`;
    }
    try {
      const r = await recupererHabilitations(cab, { onLog: journalImpots });
      if (suiviLocal)
        suiviImpots.resultats.push({
          nom: `Habilitations — ${cab.libelle || cab.login}`,
          ok: !!r?.ok,
          message: r?.ok ? 'tableau téléchargé' : r?.error || 'échec',
          nb_docs: r?.ok ? 1 : 0,
        });
    } finally {
      enCours.delete(key);
      if (suiviLocal) {
        suiviImpots.fait = 1;
        terminerSuivi('impots');
      }
    }
  });
}
