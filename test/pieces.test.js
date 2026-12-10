// Pièces clients (src/pieces.js, src/routes/pieces.js, src/routes/depot.js) : chiffrement sur
// le disque, contrôle du format réel, doublons, classement, dossier en ZIP, réservé aux
// sessions — et lien de dépôt public : jeton, expiration, révocation, quotas, et rien d'autre
// que le dépôt. Données FICTIVES (client sans robot créé puis supprimé), base data/pieces.db.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { chiffrerOctets, dechiffrerOctets } from '../src/crypto.js';
import * as pieces from '../src/pieces.js';
import { installerPieces } from '../src/routes/pieces.js';
import { installerDepotPublic } from '../src/routes/depot.js';

const brut = new DatabaseSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'pieces.db'));
const PDF = (texte) => Buffer.from(`%PDF-1.4\n% ${texte}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`, 'latin1');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('ZZTEST-JPEG-'.repeat(20))]);
let srv, base, client, autreClient;
let utilisateur = null;

before(async () => {
  client = pieces.creerClientLibre({ nom: 'ZZTEST SARL PIECES', siren: '990 000 999' });
  autreClient = pieces.creerClientLibre({ nom: 'ZZTEST AUTRE CLIENT' });
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  installerDepotPublic(app); // public : avant la « porte »
  app.use((req, res, next) => {
    req.user = utilisateur;
    next();
  });
  installerPieces(app);
  app.use((err, req, res, next) => {
    const status = Number(err?.status || err?.statusCode) || 500;
    if (res.headersSent) return res.end();
    res.status(status).json({ error: status >= 500 ? 'Erreur interne du serveur.' : err?.expose && err?.message ? err.message : 'Requête invalide.' });
  });
  srv = app.listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => {
  srv?.close();
  for (const c of [client, autreClient]) {
    for (const p of pieces.listerPieces({ source: 'libre', client_id: c.id })) pieces.supprimerPiece(p.id);
    brut.prepare("DELETE FROM liens_depot WHERE source = 'libre' AND client_id = ?").run(c.id);
    pieces.supprimerClientLibre(c.id);
  }
});

const session = () => ({ id: 1, email: 'zztest@cabinet.local', role: 'membre' });
const deposer = (contenu, q = {}) =>
  fetch(`${base}/api/pieces?${new URLSearchParams({ source: 'libre', client_id: client.id, type: 'rib', nom: 'rib.pdf', ...q })}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: contenu,
  });
const fichiersSurDisque = () => readdirSync(pieces.PIECES_DIR).length;

test('chiffrement des fichiers : aller-retour, IV neuf à chaque fois, altération détectée', () => {
  const b = PDF('ZZTEST-CHIFFRE');
  const c1 = chiffrerOctets(b);
  const c2 = chiffrerOctets(b);
  assert.ok(dechiffrerOctets(c1).equals(b));
  assert.ok(!c1.equals(c2), 'deux chiffrements du même fichier diffèrent');
  assert.ok(!c1.includes(Buffer.from('ZZTEST-CHIFFRE')), 'le contenu en clair n’apparaît pas');
  c1[c1.length - 1] ^= 1;
  assert.throws(() => dechiffrerOctets(c1));
  assert.throws(() => dechiffrerOctets(Buffer.from('pas un fichier chiffré du tout, non')));
});

test('format réel lu dans le contenu, nom de fichier nettoyé', () => {
  assert.equal(pieces.formatDe(PDF('x')), 'application/pdf');
  assert.equal(pieces.formatDe(JPEG), 'image/jpeg');
  assert.equal(pieces.formatDe(Buffer.from('<html><script>alert(1)</script></html>')), null);
  assert.equal(pieces.formatDe(Buffer.from('MZ\x90\x00 exécutable déguisé')), null);
  assert.equal(pieces.nomPropre('../../etc/passwd', 'application/pdf'), '.._.._etc_passwd.pdf');
  assert.equal(pieces.nomPropre('photo.HEIC', 'image/jpeg'), 'photo.jpg');
  assert.equal(pieces.nomPropre('scan.jpeg', 'image/jpeg'), 'scan.jpeg');
  assert.equal(pieces.nomPropre('', 'application/pdf'), 'document.pdf');
});

test('dépôt par le cabinet : chiffré sur le disque, relu à l’identique, doublon reconnu', async () => {
  utilisateur = session();
  const contenu = PDF('ZZTEST-RIB-EN-CLAIR');
  let r = await deposer(contenu, { libelle: 'RIB pro', date_document: '2026-11-02' });
  assert.equal(r.status, 201);
  const p = await r.json();
  assert.equal(p.mime, 'application/pdf');
  assert.equal(p.depose_par, 'zztest@cabinet.local');
  assert.equal(p.statut, 'ok');
  assert.equal(p.client_nom, 'ZZTEST SARL PIECES');
  assert.equal(p.fichier, undefined, 'le chemin disque ne sort pas');
  const surDisque = readFileSync(pieces.cheminChiffre(p.id));
  assert.ok(!surDisque.includes(Buffer.from('ZZTEST-RIB-EN-CLAIR')), 'fichier chiffré sur le disque');
  r = await fetch(`${base}/api/pieces/${p.id}/fichier`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition'), /^inline;/);
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(contenu));
  r = await fetch(`${base}/api/pieces/${p.id}/fichier?telecharger=1`);
  assert.match(r.headers.get('content-disposition'), /^attachment;/);
  r = await deposer(contenu);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).doublon, true, 'même contenu, même client : pas de second exemplaire');
});

test('dépôt refusé proprement (format, type, client, date) sans laisser de fichier', async () => {
  utilisateur = session();
  const avant = fichiersSurDisque();
  let r = await deposer(Buffer.from('<html>pas un pdf</html>'));
  assert.equal(r.status, 415);
  r = await deposer(PDF('a'), { type: 'inconnu' });
  assert.equal(r.status, 400);
  r = await deposer(PDF('b'), { client_id: 999999 });
  assert.equal(r.status, 400);
  r = await deposer(PDF('c'), { source: 'nimporte' });
  assert.equal(r.status, 400);
  r = await deposer(PDF('d'), { expire_le: '31/12/2030' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /AAAA-MM-JJ/);
  assert.equal(fichiersSurDisque(), avant, 'aucun fichier orphelin');
});

test('classement, liste, ZIP du dossier, suppression', async () => {
  utilisateur = session();
  const p = await (await deposer(JPEG, { type: 'identite', nom: 'cni recto.jpg' })).json();
  let r = await fetch(`${base}/api/pieces/${p.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'identite', libelle: 'CNI du gérant', expire_le: '2031-05-01' }),
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).expire_le, '2031-05-01');
  r = await fetch(`${base}/api/pieces/${p.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ statut: 'perdu' }),
  });
  assert.equal(r.status, 400);
  const tout = await (await fetch(`${base}/api/pieces`)).json();
  assert.ok(tout.types.some((t) => t.cle === 'kbis'));
  assert.ok(tout.pieces.some((x) => x.id === p.id));
  assert.ok(tout.clients_libres.some((c) => c.id === client.id));
  r = await fetch(`${base}/api/pieces/zip?source=libre&client_id=${client.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/zip');
  const zip = Buffer.from(await r.arrayBuffer());
  assert.ok(zip.includes(Buffer.from("Pièce d'identité/cni recto.jpg")), 'rangé par type');
  assert.ok(zip.includes(Buffer.from('ZZTEST-RIB-EN-CLAIR')), 'contenu déchiffré dans l’archive');
  r = await fetch(`${base}/api/pieces/zip?source=libre&client_id=${autreClient.id}`);
  assert.equal(r.status, 404, 'dossier vide');
  // Client à plusieurs fiches (regroupées dans l'onglet) : une seule archive.
  const p2 = await (await deposer(PDF('zip-autre-fiche'), { client_id: autreClient.id, type: 'kbis', nom: 'kbis.pdf' })).json();
  r = await fetch(`${base}/api/pieces/zip?refs=libre:${client.id},libre:${autreClient.id}`);
  assert.equal(r.status, 200);
  const zip2 = Buffer.from(await r.arrayBuffer());
  assert.ok(zip2.includes(Buffer.from('Kbis/kbis.pdf')) && zip2.includes(Buffer.from("Pièce d'identité/cni recto.jpg")), 'pièces des deux fiches');
  assert.equal((await fetch(`${base}/api/pieces/zip?refs=libre:${client.id},libre:999999`)).status, 400, 'fiche inconnue');
  await fetch(`${base}/api/pieces/${p2.id}`, { method: 'DELETE' });
  r = await fetch(`${base}/api/pieces/${p.id}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal(pieces.getPiece(p.id), null);
  assert.equal((await fetch(`${base}/api/pieces/${p.id}/fichier`)).status, 404);
});

test('clé API (n8n, connecteur) : aucun accès aux pièces', async () => {
  utilisateur = { id: 0, email: 'api', role: 'admin', viaApiKey: true };
  for (const [m, u] of [
    ['GET', '/api/pieces'],
    ['GET', '/api/pieces/1/fichier'],
    ['GET', `/api/pieces/zip?source=libre&client_id=${client.id}`],
    ['POST', '/api/pieces/liens'],
  ])
    assert.equal((await fetch(base + u, { method: m })).status, 403, `${m} ${u}`);
});

test('clients sans robot : SIREN contrôlé, suppression refusée tant qu’il reste des pièces', async () => {
  utilisateur = session();
  let r = await fetch(`${base}/api/pieces/clients-libres`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nom: 'X', siren: '12' }),
  });
  assert.equal(r.status, 400);
  r = await fetch(`${base}/api/pieces/clients-libres/${client.id}`, { method: 'DELETE' });
  assert.equal(r.status, 409);
});

async function creerLien(corps = {}) {
  utilisateur = session();
  const r = await fetch(`${base}/api/pieces/liens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'libre', client_id: client.id, jours: 14, demandes: ['rib', 'identite'], ...corps }),
  });
  return { status: r.status, ...(await r.json()) };
}
const jetonDe = (url) => url.split('/depot/')[1];
const deposerClient = (jeton, contenu, q = {}) =>
  fetch(`${base}/depot/${jeton}/fichiers?${new URLSearchParams({ type: 'identite', nom: 'ma cni.jpg', ...q })}`, { method: 'POST', body: contenu });

test('lien de dépôt : le client dépose, ne voit que ses propres dépôts, la pièce est « à classer »', async () => {
  const l = await creerLien();
  assert.equal(l.status, 201);
  assert.match(l.url, /^http:\/\/127\.0\.0\.1:\d+\/depot\/[A-Za-z0-9_-]{32}$/);
  assert.equal(l.lien.hash, undefined, "l'empreinte du jeton ne sort pas");
  assert.deepEqual(l.lien.demandes, ['rib', 'identite']);
  const jeton = jetonDe(l.url);
  let r = await fetch(`${base}/depot/${jeton}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.match(r.headers.get('x-robots-tag'), /noindex/);
  r = await fetch(`${base}/depot/${jeton}/infos`);
  assert.equal(r.status, 200);
  let infos = await r.json();
  assert.equal(infos.client, 'ZZTEST SARL PIECES');
  assert.deepEqual(infos.deposes, [], 'les pièces déjà au dossier ne sont pas montrées au client');
  r = await deposerClient(jeton, JPEG);
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { ok: true, doublon: false, type: 'identite', nom: 'ma cni.jpg' });
  infos = await (await fetch(`${base}/depot/${jeton}/infos`)).json();
  assert.equal(infos.deposes.length, 1);
  assert.equal(infos.deposes[0].nom, 'ma cni.jpg');
  const p = pieces.listerPieces({ source: 'libre', client_id: client.id }).find((x) => x.lien_id === l.lien.id);
  assert.equal(p.statut, 'a_classer');
  assert.equal(p.depose_par, 'client');
  r = await deposerClient(jeton, Buffer.from('#!/bin/sh\nrm -rf /'));
  assert.equal(r.status, 415, 'format refusé');
  r = await deposerClient(jeton, PDF('type inconnu'), { type: '__proto__' });
  assert.equal((await r.json()).type, 'autre', 'type inconnu rangé en « Autre »');
  assert.equal(pieces.getLien(l.lien.id).nb_depots, 2);
});

test('lien de dépôt : jeton inconnu, révoqué, expiré, quota atteint', async () => {
  let r = await fetch(`${base}/depot/${'A'.repeat(32)}/infos`);
  assert.equal(r.status, 404);
  r = await deposerClient('pas-un-jeton', PDF('x'));
  assert.equal(r.status, 404);
  const l = await creerLien({ jours: 7, demandes: [] });
  const jeton = jetonDe(l.url);
  brut.prepare('UPDATE liens_depot SET nb_depots = ? WHERE id = ?').run(pieces.LIEN_MAX_FICHIERS, l.lien.id);
  r = await deposerClient(jeton, PDF('quota'));
  assert.equal(r.status, 429);
  brut.prepare('UPDATE liens_depot SET nb_depots = 0, expire_le = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), l.lien.id);
  r = await fetch(`${base}/depot/${jeton}/infos`);
  assert.equal(r.status, 410);
  assert.match((await r.json()).error, /expiré/);
  const l2 = await creerLien();
  r = await fetch(`${base}/api/pieces/liens/${l2.lien.id}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  r = await deposerClient(jetonDe(l2.url), PDF('révoqué'));
  assert.equal(r.status, 410);
  assert.match((await r.json()).error, /désactivé/);
  assert.equal((await creerLien({ jours: 365 })).status, 400, 'durée hors liste');
  assert.equal((await creerLien({ demandes: ['inconnu'] })).status, 400);
});
