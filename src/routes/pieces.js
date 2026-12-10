// Routes de l'onglet « Pièces clients » (src/pieces.js) : dépôt par le cabinet, liste,
// ouverture, classement, suppression, dossier en ZIP, clients sans robot et liens de dépôt
// à envoyer au client (la page publique du lien est dans src/routes/depot.js).
// Réservé à une session ouverte dans le portail : une clé API (n8n, connecteur) n'a pas
// accès aux pièces d'identité, RIB et cartes Vitale.
import express from 'express';
import { pipeline } from 'node:stream';
import {
  TYPES,
  TAILLE_MAX,
  LIEN_DUREES,
  libelleType,
  ajouterPiece,
  listerPieces,
  getPiece,
  lirePiece,
  modifierPiece,
  supprimerPiece,
  compteurs,
  listerClientsLibres,
  getClientLibre,
  creerClientLibre,
  supprimerClientLibre,
  creerLien,
  listerLiens,
  revoquerLien,
  cheminChiffre,
} from '../pieces.js';
import { dechiffrerOctets } from '../crypto.js';
import { CLIENT_PAR_SOURCE } from '../sources.js';
import { fluxZip } from '../zip-flux.js';
import { readFileSync } from 'node:fs';

const FICHE_PAR_SOURCE = { ...CLIENT_PAR_SOURCE, libre: getClientLibre };

/** Fiche client { nom } d'une source, ou null. */
export function ficheClient(source, id) {
  const lire = FICHE_PAR_SOURCE[String(source)];
  const n = Number(id);
  if (!lire || !Number.isInteger(n) || n <= 0) return null;
  try {
    return lire(n) || null;
  } catch {
    return null;
  }
}

// En-têtes d'un fichier rendu au navigateur : type VÉRIFIÉ au dépôt (jamais celui annoncé),
// nom encodé (RFC 6266), pas de mise en cache (pièces d'identité, RIB).
export function envoyerContenu(res, piece, contenu, { telecharger = false } = {}) {
  const ascii = piece.nom_fichier.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.set('Content-Type', piece.mime);
  res.set('Content-Length', String(contenu.length));
  res.set('Content-Disposition', `${telecharger ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(piece.nom_fichier)}`);
  res.set('Cache-Control', 'private, no-store');
  res.end(contenu);
}

const nomZip = (s) =>
  String(s || 'Client')
    // eslint-disable-next-line no-control-regex -- sanitisation volontaire du nom de l'archive
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
    .slice(0, 80) || 'Client';

export function installerPieces(app) {
  const r = express.Router();
  r.use((req, res, next) =>
    req.user?.viaApiKey ? res.status(403).json({ error: 'Pièces clients réservées à une session ouverte dans le portail.' }) : next(),
  );

  // Tout ce qu'il faut à l'onglet en une fois (métadonnées seulement, jamais le contenu).
  r.get('/', (req, res) =>
    res.json({
      types: TYPES,
      durees: LIEN_DUREES,
      taille_max: TAILLE_MAX,
      pieces: listerPieces(),
      clients_libres: listerClientsLibres(),
      liens: listerLiens(),
      compteurs: compteurs(),
    }),
  );
  r.get('/compteurs', (req, res) => res.json(compteurs()));

  // Dépôt par le cabinet : corps = le fichier brut (un fichier par requête), le reste en
  // paramètres d'URL. Pas de multipart, donc pas de dépendance (le lanceur Windows ne
  // réinstalle pas les modules à la mise à jour).
  r.post('/', express.raw({ type: () => true, limit: TAILLE_MAX }), (req, res) => {
    const q = req.query;
    const fiche = ficheClient(q.source, q.client_id);
    if (!fiche) return res.status(400).json({ error: 'Fiche client introuvable.' });
    const piece = ajouterPiece({
      source: String(q.source),
      client_id: Number(q.client_id),
      client_nom: fiche.nom,
      type: String(q.type || ''),
      contenu: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      nom: q.nom,
      libelle: q.libelle,
      date_document: q.date_document,
      expire_le: q.expire_le,
      depose_par: req.user?.email,
    });
    res.status(piece.doublon ? 200 : 201).json(piece);
  });

  // Dossier d'un client en ZIP (pièces déchiffrées une à une, rangées par type). Un client
  // peut avoir plusieurs fiches (impôts + URSSAF…, regroupées dans l'onglet) :
  // ?refs=impots:12,urssaf:4 ; ou une seule fiche par ?source=…&client_id=….
  r.get('/zip', (req, res) => {
    const refs = req.query.refs
      ? String(req.query.refs)
          .split(',')
          .slice(0, 20)
          .map((x) => x.split(':'))
      : [[req.query.source, req.query.client_id]];
    const fiches = refs.map(([source, id]) => ({ source: String(source), client_id: Number(id), fiche: ficheClient(source, id) }));
    if (fiches.some((f) => !f.fiche)) return res.status(400).json({ error: 'Fiche client introuvable.' });
    const fiche = fiches[0].fiche;
    const pieces = fiches.flatMap((f) => listerPieces({ source: f.source, client_id: f.client_id }));
    if (!pieces.length) return res.status(404).json({ error: 'Aucune pièce au dossier de ce client.' });
    const pris = new Set();
    const entrees = pieces.map((p) => {
      let nom = `${libelleType(p.type)}/${p.nom_fichier}`;
      for (let k = 2; pris.has(nom.toLowerCase()); k++) nom = `${libelleType(p.type)}/${p.nom_fichier.replace(/(\.[^./]*)?$/, ` (${k})$1`)}`;
      pris.add(nom.toLowerCase());
      return { nom, date: new Date(p.created_at.replace(' ', 'T') + 'Z'), lire: () => dechiffrerOctets(readFileSync(cheminChiffre(p.id))) };
    });
    const nom = `Pieces - ${nomZip(fiche.nom)}.zip`;
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="${nom.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(nom)}`);
    res.set('Cache-Control', 'private, no-store');
    pipeline(fluxZip(entrees), res, (e) => {
      if (e && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.warn('[pieces zip] ' + e.message);
    });
  });

  // ---- Clients sans robot ----
  r.post('/clients-libres', (req, res) => res.status(201).json(creerClientLibre(req.body || {})));
  r.delete('/clients-libres/:id', (req, res) => {
    if (!supprimerClientLibre(req.params.id)) return res.status(404).json({ error: 'Client introuvable.' });
    res.json({ ok: true });
  });

  // ---- Liens de dépôt ----
  r.post('/liens', (req, res) => {
    const b = req.body || {};
    const fiche = ficheClient(b.source, b.client_id);
    if (!fiche) return res.status(400).json({ error: 'Fiche client introuvable.' });
    const { jeton, lien } = creerLien({
      source: String(b.source),
      client_id: Number(b.client_id),
      client_nom: fiche.nom,
      jours: b.jours ?? 14,
      demandes: b.demandes,
      cree_par: req.user?.email,
    });
    // Adresse vue par le navigateur (derrière Caddy : https + nom public, trust proxy).
    res.status(201).json({ lien, url: `${req.protocol}://${req.get('host')}/depot/${jeton}` });
  });
  r.delete('/liens/:id', (req, res) => {
    if (!revoquerLien(req.params.id)) return res.status(404).json({ error: 'Lien introuvable.' });
    res.json({ ok: true });
  });

  // ---- Une pièce ----
  r.get('/:id(\\d+)/fichier', (req, res) => {
    const lu = lirePiece(req.params.id);
    if (!lu) return res.status(404).json({ error: 'Pièce introuvable.' });
    envoyerContenu(res, lu.piece, lu.contenu, { telecharger: req.query.telecharger === '1' });
  });
  r.patch('/:id(\\d+)', (req, res) => {
    const p = modifierPiece(req.params.id, req.body || {});
    if (!p) return res.status(404).json({ error: 'Pièce introuvable.' });
    res.json(p);
  });
  r.delete('/:id(\\d+)', (req, res) => {
    if (!getPiece(req.params.id)) return res.status(404).json({ error: 'Pièce introuvable.' });
    supprimerPiece(req.params.id);
    res.json({ ok: true });
  });

  app.use('/api/pieces', r);
}
