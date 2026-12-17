// Routes des documents : listes, ouverture d'un fichier, messagerie impots, lien de
// téléchargement direct, téléchargement groupé (ZIP produit en flux).
import express from 'express';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream';
import { fluxZip, entreesZip } from '../zip-flux.js';
import { extname, basename } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { listDocuments, listAllDocuments, documentAvecChemin, getDocument } from '../db.js';
import { baseUrl } from '../oauth.js';
import * as oauthDb from '../oauth-db.js';
import { DOC_PAR_SOURCE } from '../sources.js';

// Corps JSON jusqu'à 5 Mo : la sélection d'un téléchargement groupé (milliers de documents)
// dépasse les 100 ko de l'analyseur général, que server.js n'applique pas à /api/documents/zip*.
const jsonZip = express.json({ limit: '5mb' });

// Fichiers venus des sites (pièces jointes de messagerie, avis…) : seuls les PDF, textes et
// images s'affichent dans le navigateur ; tout le reste est TÉLÉCHARGÉ. Une pièce jointe
// .html ou .svg déposée par un tiers dans la messagerie d'un client s'exécutait sinon comme
// une page du portail, avec la session de la personne qui l'ouvrait.
const AFFICHABLES = new Set(['.pdf', '.txt', '.png', '.jpg', '.jpeg', '.gif']);
export function envoyerFichierSite(res, chemin) {
  if (AFFICHABLES.has(extname(chemin).toLowerCase())) return res.sendFile(chemin);
  res.set('Content-Security-Policy', 'sandbox');
  return res.download(chemin);
}

// Telechargement EN MASSE (ZIP), en deux temps : la page envoie la selection
// ({items:[{source,id}]}) et recoit un lien (10 min, meme utilisateur) ; en le suivant, le
// navigateur enregistre l'archive avec son propre gestionnaire de telechargements. L'archive
// est produite EN FLUX (src/zip-flux.js), un fichier a la fois. Avant : ZIP construit en
// memoire cote serveur PUIS garde en memoire par la page avant enregistrement, 2000
// documents au plus, et selection de plus de ~3000 documents refusee (corps JSON > 100 ko).
// Resolution par id uniquement (aucun chemin fourni par le navigateur).
const zipsPrepares = new Map(); // jeton -> { entrees, userId, expire }
function envoyerZip(res, entrees) {
  res.set('Content-Type', 'application/zip');
  res.set('Content-Disposition', `attachment; filename="documents_${new Date().toISOString().slice(0, 10)}.zip"`);
  // pipeline : une erreur de lecture coupe la reponse (archive tronquee : le navigateur
  // signale l'echec) ; un telechargement annule arrete la production (fichier en cours ferme).
  pipeline(fluxZip(entrees), res, (e) => {
    if (e && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.warn('[zip] ' + e.message);
  });
}

// Messages de la messagerie impots avec leurs pieces jointes. Les PJ sont indexees par
// message en UNE passe : le rapprochement message par message relisait toute la liste des
// documents a chaque fois (messages x documents ; ~9 s, serveur fige, sur 6 000 messages
// et 25 000 documents). Meme resultat : PJ dans l'ordre de `docs`, messages du plus recent
// au plus ancien.
export function construireMessages(docs) {
  const pjParMessage = new Map();
  for (const d of docs) {
    const m = /^(MSG_\d+)_PJ/.exec(d.eventid || '');
    if (!m) continue;
    const nom = (d.fichier || '').split(/[\\/]/).pop();
    const liste = pjParMessage.get(m[1]);
    if (liste) liste.push({ id: d.id, nom, fichier: d.fichier });
    else pjParMessage.set(m[1], [{ id: d.id, nom, fichier: d.fichier }]);
  }
  return docs
    .filter((d) => /^MSG_\d+$/.test(d.eventid || ''))
    .map((m) => ({
      id: m.id,
      client_id: m.client_id,
      client_nom: m.client_nom,
      libelle: m.libelle,
      recupere_le: m.recupere_le,
      fichier: m.fichier,
      pieces: pjParMessage.get(m.eventid) || [],
    }))
    .sort((a, b) => String(b.recupere_le || '').localeCompare(String(a.recupere_le || '')));
}

export function installerDocuments(app) {
  app.get('/api/clients/:id/documents', (req, res) => res.json(listDocuments(Number(req.params.id))));

  // Tous les documents (tous clients), pour l'onglet « Documents ».
  app.get('/api/documents', (req, res) => res.json(listAllDocuments()));

  app.get('/api/documents/file', (req, res) => {
    const f = String(req.query.path || '');
    // Ne sert que des chemins correspondant a un document impots enregistre (anti-LFI).
    if (!f || !documentAvecChemin(f) || !existsSync(f)) return res.status(404).end();
    envoyerFichierSite(res, f);
  });

  // ---- Messagerie impots (Mes echanges) : messages recuperes en .txt --------
  // Un message = document impots dont l'eventid vaut MSG_<num> ; ses PJ = MSG_<num>_PJ<k>.
  app.get('/api/messages', (req, res) => res.json(construireMessages(listAllDocuments())));
  app.get('/api/messages/:id/texte', (req, res) => {
    const doc = getDocument(req.params.id);
    if (!doc || !doc.fichier || !existsSync(doc.fichier)) return res.status(404).json({ error: 'Message introuvable.' });
    let texte = '';
    try {
      texte = readFileSync(doc.fichier, 'utf8');
    } catch (e) {
      return res.status(500).json({ error: 'Lecture impossible.' });
    }
    res.json({ id: doc.id, libelle: doc.libelle, client_nom: doc.client_nom, texte });
  });

  // Genere un lien de telechargement direct (usage unique, 10 min) pour un document
  // d'une source donnee. Resolu cote serveur via l'id (pas de chemin arbitraire).
  app.post('/api/documents/lien', (req, res) => {
    const fn = DOC_PAR_SOURCE[String(req.body?.source || '')];
    if (!fn) return res.status(400).json({ error: 'Source inconnue.' });
    const doc = fn(req.body?.document_id);
    if (!doc || !doc.fichier || !existsSync(doc.fichier)) return res.status(404).json({ error: 'Document introuvable.' });
    const token = oauthDb.rnd(24);
    const filename = basename(doc.fichier);
    oauthDb.saveDl({ token, path: doc.fichier, filename, expires_at: Date.now() + 10 * 60 * 1000 });
    res.json({ url: `${baseUrl(req)}/dl/${token}`, filename });
  });
  app.post('/api/documents/zip/preparer', jsonZip, (req, res) => {
    const r = entreesZip(req.body?.items, DOC_PAR_SOURCE);
    if (r.erreur) return res.status(400).json({ error: r.erreur });
    if (!r.entrees.length) return res.status(404).json({ error: 'Aucun fichier trouvé pour cette sélection.' });
    const maintenant = Date.now();
    for (const [j, z] of zipsPrepares) if (z.expire < maintenant) zipsPrepares.delete(j);
    const jeton = randomBytes(24).toString('base64url');
    zipsPrepares.set(jeton, { entrees: r.entrees, userId: req.user?.id ?? null, expire: maintenant + 10 * 60 * 1000 });
    res.json({ url: `/api/documents/zip/${jeton}`, nb: r.entrees.length, manquants: r.manquants });
  });
  app.get('/api/documents/zip/:jeton', (req, res) => {
    const z = zipsPrepares.get(String(req.params.jeton));
    if (!z || z.expire < Date.now() || z.userId !== (req.user?.id ?? null))
      return res.status(404).json({ error: 'Lien de téléchargement invalide ou expiré : relancez le téléchargement.' });
    envoyerZip(res, z.entrees);
  });
  // Appel direct en un temps (ancien fonctionnement), conserve pour compatibilite : meme
  // archive en flux.
  app.post('/api/documents/zip', jsonZip, (req, res) => {
    const r = entreesZip(req.body?.items, DOC_PAR_SOURCE);
    if (r.erreur) return res.status(400).json({ error: r.erreur });
    if (!r.entrees.length) return res.status(404).json({ error: 'Aucun fichier trouvé pour cette sélection.' });
    envoyerZip(res, r.entrees);
  });
}
