// Lien personnel d'un client (src/liens-client.js, src/routes/liens-client.js) : coupé par défaut,
// usage unique, expiration, rien de révélé, seul le mot de passe change.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { creerSourceDb } from '../src/creer-source-db.js';
import base from '../src/fusions-db.js';
import { getSetting, setSetting } from '../src/db.js';
import { installerLiensPublics, installerLiensClient } from '../src/routes/liens-client.js';

const nettoyer = () => ['', '-wal', '-shm'].forEach((s) => rmSync(resolve('data', '_test_liens.db') + s, { force: true }));
nettoyer();
const db = creerSourceDb('_test_liens.db');
const reglage = getSetting('lien_client', '');
const routeurs = { carpimko: { db }, carmf: { db }, carcdsf: { db }, carpv: { db }, ir: { db } };
let srv;
let url;
let user = { id: 1, email: 'a@cabinet.example', role: 'admin' };
let id;
const appeler = async (chemin, corps) => {
  const r = await fetch(url + chemin, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
  return { statut: r.status, data: await r.json(), cache: r.headers.get('cache-control') };
};
const nouveauLien = async () => (await appeler('/api/liens-client', { source: 'carpimko', client_id: id })).data.url.split('#')[1];

before(async () => {
  setSetting('lien_client', '');
  id = db.createClient({ nom: 'EXEMPLE Alice', login: '7000001', password: 'ancien' }).id;
  const app = express();
  app.set('trust proxy', 1); // comme server.js : chaque test a sa propre adresse
  app.use(express.json());
  installerLiensPublics(app, routeurs);
  app.use((req, res, next) => {
    req.user = user;
    next();
  });
  installerLiensClient(app, routeurs);
  srv = app.listen(0);
  await new Promise((ok) => srv.once('listening', ok));
  url = `http://localhost:${srv.address().port}`;
});
after(() => {
  srv.close();
  setSetting('lien_client', reglage);
  base.exec('DELETE FROM liens_client');
  nettoyer();
});

test('coupé par défaut ; seul un administrateur connecté au portail l’active', async () => {
  assert.equal((await appeler('/api/liens-client', { source: 'carpimko', client_id: id })).statut, 403);
  user = { ...user, role: 'membre' };
  assert.equal((await appeler('/api/reglage-lien-client', { actif: true })).statut, 403);
  user = { ...user, role: 'admin', viaApiKey: true };
  assert.equal((await appeler('/api/reglage-lien-client', { actif: true })).statut, 403);
  user = { id: 1, email: 'a@cabinet.example', role: 'admin' };
  assert.deepEqual((await appeler('/api/reglage-lien-client', { actif: true })).data, { actif: true });
});

test('le lien remplace le mot de passe une seule fois, et ne montre rien du client', async () => {
  const jeton = await nouveauLien();
  assert.equal(jeton.length, 43);
  assert.ok(!JSON.stringify(base.prepare('SELECT * FROM liens_client').all()).includes(jeton), 'jeton absent de la base');
  const vu = await appeler('/api/lien-client/voir', { jeton });
  assert.deepEqual(Object.keys(vu.data).sort(), ['cabinet', 'organisme']);
  assert.equal(vu.cache, 'no-store');
  assert.equal((await appeler('/api/lien-client', { jeton, password: ' ' })).statut, 400);
  assert.equal((await appeler('/api/lien-client', { jeton, password: { a: 1 } })).statut, 400);
  // Un envoi ne change QUE le mot de passe, quoi qu'on y ajoute.
  assert.deepEqual((await appeler('/api/lien-client', { jeton, password: 'nouveau', nom: 'Autre', login: '1', dossier: '/tmp' })).data, { ok: true });
  const c = db.getClientCredentials(id);
  assert.deepEqual([c.nom, c.login, c.password, c.dossier ?? null], ['EXEMPLE Alice', '7000001', 'nouveau', null]);
  assert.equal((await appeler('/api/lien-client', { jeton, password: 'pirate' })).statut, 404);
  assert.equal(db.getClientCredentials(id).password, 'nouveau');
});

test('refusés : lien remplacé, expiré, inventé, client supprimé, réglage coupé', async () => {
  const premier = await nouveauLien();
  const second = await nouveauLien();
  const refuse = async (jeton) => {
    assert.equal((await appeler('/api/lien-client/voir', { jeton })).statut, 404);
    assert.equal((await appeler('/api/lien-client', { jeton, password: 'x' })).statut, 404);
  };
  await refuse(premier);
  await refuse('A'.repeat(43));
  await refuse({ a: 1 });
  base.prepare('UPDATE liens_client SET expire = ?').run(Date.now() - 1);
  await refuse(second);
  const troisieme = await nouveauLien();
  await appeler('/api/reglage-lien-client', { actif: false });
  await refuse(troisieme);
  await appeler('/api/reglage-lien-client', { actif: true });
  await refuse(troisieme); // couper le réglage a annulé les liens, pas seulement suspendu
  const autre = db.createClient({ nom: 'EXEMPLE Bruno', login: '7000002', password: 'p' }).id;
  const orphelin = (await appeler('/api/liens-client', { source: 'carpimko', client_id: autre })).data.url.split('#')[1];
  db.deleteClient(autre);
  assert.equal((await appeler('/api/lien-client', { jeton: orphelin, password: 'x' })).statut, 404);
});

test('organismes ouverts par le compte du cabinet : aucun lien possible', async () => {
  for (const source of ['impots', 'urssaf', 'constructor', undefined])
    assert.equal((await appeler('/api/liens-client', { source, client_id: id })).statut, 404);
});

test('le cabinet a corrigé l’accès depuis l’envoi : le lien ne sert plus et n’écrase rien', async () => {
  user = { id: 1, email: 'a@cabinet.example', role: 'admin' };
  setSetting('lien_client', '1');
  const jeton = await nouveauLien();
  assert.equal((await appeler('/api/lien-client/voir', { jeton })).statut, 200);
  base.exec('UPDATE liens_client SET expire = expire - 10000'); // envoyé il y a 10 s
  db.updateClient(id, { notes: 'rappelé' });
  db.updateClient(id, { password: 'donne-au-telephone' });
  assert.equal((await appeler('/api/lien-client/voir', { jeton })).statut, 404);
  assert.equal((await appeler('/api/lien-client', { jeton, password: 'ancien' })).statut, 404);
  assert.equal(db.getClientCredentials(id).password, 'donne-au-telephone');
});

test('frein : au-delà de 40 essais en un quart d’heure, refus', async () => {
  let dernier;
  for (let i = 0; i < 41; i++) dernier = await appeler('/api/lien-client/voir', { jeton: 'B'.repeat(43) });
  assert.equal(dernier.statut, 429);
});
