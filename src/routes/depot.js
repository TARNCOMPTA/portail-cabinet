// Page PUBLIQUE du lien de dépôt (/depot/<jeton>) : le client y dépose ses pièces (RIB,
// pièce d'identité, Kbis…) sans compte, jusqu'à l'expiration du lien. Montée AVANT la porte
// d'authentification (server.js) ; le jeton est la seule autorisation.
//
// Ce que le lien permet : déposer (dans les limites du lien) et voir la liste de ce qu'on a
// soi-même déposé par ce lien. Rien d'autre : ni les pièces déjà au dossier, ni les autres
// clients. Un jeton inconnu compte comme un échec de connexion (bannissement de l'IP après
// plusieurs essais, src/securite-ip.js) ; les dépôts sont limités par IP.
import express from 'express';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TYPES, TAILLE_MAX, LIEN_MAX_FICHIERS, libelleType, lienParJeton, ajouterPiece, verifierQuota, compterDepot, depotsDuLien } from '../pieces.js';
import { bannissementIp } from '../db.js';
import { nomCabinet, initialesCabinet } from '../marque.js';
import { envoyerWebhook } from '../webhook.js';
import { ficheClient } from './pieces.js';

const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

// Dépôts par IP : 60 fichiers par quart d'heure (un client envoie quelques pièces ; au-delà,
// c'est un abus du lien).
const FENETRE_MS = 15 * 60 * 1000;
const MAX_PAR_FENETRE = 60;
const depotsParIp = new Map(); // ip -> { n, jusqua }
function limiterDepots(req, res, next) {
  const ip = req.ip || '';
  const maintenant = Date.now();
  let e = depotsParIp.get(ip);
  if (!e || e.jusqua < maintenant) e = { n: 0, jusqua: maintenant + FENETRE_MS };
  e.n++;
  depotsParIp.set(ip, e);
  if (depotsParIp.size > 5000) for (const [k, v] of depotsParIp) if (v.jusqua < maintenant) depotsParIp.delete(k);
  if (e.n > MAX_PAR_FENETRE) return res.status(429).json({ error: 'Trop de dépôts en peu de temps. Réessayez dans quelques minutes.' });
  next();
}

// Le cabinet est prévenu (webhook n8n & co) une fois par série de dépôts : 2 minutes après
// le dernier fichier reçu sur un lien, avec la liste de ce qui est arrivé.
const ATTENTE_WEBHOOK_MS = Number(process.env.DEPOT_WEBHOOK_MS || 120000);
const enAttente = new Map(); // id du lien -> { minuterie, client, pieces: [] }
function prevenirCabinet(lien, piece) {
  const e = enAttente.get(lien.id) || { client: lien.client_nom, pieces: [] };
  clearTimeout(e.minuterie);
  e.pieces.push({ type: libelleType(piece.type), nom: piece.nom_fichier });
  e.minuterie = setTimeout(() => {
    enAttente.delete(lien.id);
    envoyerWebhook('pieces_deposees', { client: e.client, nombre: e.pieces.length, pieces: e.pieces }).catch(() => {});
  }, ATTENTE_WEBHOOK_MS);
  e.minuterie.unref?.();
  enAttente.set(lien.id, e);
}

// Lien valide et actif, sinon réponse d'erreur (et échec compté pour un jeton inconnu).
function lienActif(req, res) {
  const lien = lienParJeton(req.params.jeton);
  if (!lien) {
    bannissementIp.echec(req, 1, 'lien de dépôt inconnu');
    res.status(404).json({ error: "Ce lien de dépôt n'existe pas. Vérifiez l'adresse ou contactez le cabinet." });
    return null;
  }
  if (!lien.actif) {
    res
      .status(410)
      .json({ error: `Ce lien de dépôt ${lien.revoque ? 'a été désactivé par le cabinet' : 'a expiré'}. Contactez le cabinet pour en recevoir un nouveau.` });
    return null;
  }
  return lien;
}

const enTetesPrives = (res) => {
  res.set('Referrer-Policy', 'no-referrer'); // le jeton est dans l'adresse
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Cache-Control', 'no-store');
};

export function installerDepotPublic(app) {
  app.get('/depot/:jeton', (req, res) => {
    enTetesPrives(res);
    res.sendFile(resolve(PUBLIC_DIR, 'depot.html'));
  });

  app.get('/depot/:jeton/infos', (req, res) => {
    enTetesPrives(res);
    const lien = lienActif(req, res);
    if (!lien) return;
    res.json({
      cabinet: { nom: nomCabinet(), initiales: initialesCabinet() },
      client: lien.client_nom,
      expire_le: lien.expire_le,
      types: TYPES,
      demandes: lien.demandes,
      deposes: depotsDuLien(lien.id).map((d) => ({ type: d.type, nom: d.nom_fichier, le: d.created_at })),
      taille_max: TAILLE_MAX,
      restants: Math.max(0, LIEN_MAX_FICHIERS - lien.nb_depots),
    });
  });

  // Le lien est vérifié AVANT de lire le corps : un jeton faux ne fait pas recevoir 25 Mo.
  const verifierLien = (req, res, next) => {
    enTetesPrives(res);
    const lien = lienActif(req, res);
    if (!lien) return;
    verifierQuota(lien, Number(req.get('content-length')) || 0);
    req.lienDepot = lien;
    next();
  };
  app.post('/depot/:jeton/fichiers', limiterDepots, verifierLien, express.raw({ type: () => true, limit: TAILLE_MAX }), (req, res) => {
    const lien = req.lienDepot;
    const contenu = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    verifierQuota(lien, contenu.length);
    // Fiche disparue depuis la création du lien (client supprimé) : dépôt refusé.
    const fiche = ficheClient(lien.source, lien.client_id);
    if (!fiche) return res.status(410).json({ error: "Ce lien de dépôt n'est plus valable. Contactez le cabinet." });
    const type = TYPES.some((t) => t.cle === req.query.type) ? String(req.query.type) : 'autre';
    const piece = ajouterPiece({
      source: lien.source,
      client_id: lien.client_id,
      client_nom: fiche.nom,
      type,
      contenu,
      nom: req.query.nom,
      statut: 'a_classer',
      depose_par: 'client',
      lien_id: lien.id,
    });
    if (!piece.doublon) {
      compterDepot(lien.id, contenu.length);
      prevenirCabinet(lien, piece);
    }
    res.status(piece.doublon ? 200 : 201).json({ ok: true, doublon: !!piece.doublon, type: piece.type, nom: piece.nom_fichier });
  });
}
