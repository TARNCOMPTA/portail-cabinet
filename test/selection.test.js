// Récupération d'une SÉLECTION de clients (POST /api/<caisse>/scrape-selection et
// /api/urssaf/scrape-selection) : seulement les ids demandés, l'un après l'autre, sans sauter les
// récents, et jamais un mot de passe déjà refusé.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { creerSourceDb } from '../src/creer-source-db.js';
import { creerRouteurSourceLogin } from '../src/routes/source-login.js';
import { installerUrssaf } from '../src/routes/urssaf.js';
import { installerImpots } from '../src/routes/impots.js';
import { createCabinet, deleteCabinet } from '../src/db.js';
import { enCours as enCoursPortail } from '../src/suivi.js';

const nettoyer = () => ['', '-wal', '-shm'].forEach((s) => rmSync(resolve('data', '_test_selection.db') + s, { force: true }));
nettoyer();
const db = creerSourceDb('_test_selection.db');
const passages = [];
let ensemble = 0;
let maxEnsemble = 0;
const enCours = new Set();
let fini;
const ctx = {
  enCours,
  progression: { actif: false, fait: 0, resultats: [] },
  progLog: () => {},
  demarrerSuivi: () => {},
  terminerSuivi: () => fini?.(),
  doitArreter: () => false,
  resetArret: () => {},
};
const scraper = async (c) => {
  maxEnsemble = Math.max(maxEnsemble, ++ensemble);
  await new Promise((ok) => setTimeout(ok, 10));
  ensemble--;
  passages.push(c.nom);
  db.addRun(c.id, { statut: 'succes', message: 'OK', nb_docs: 0 });
  return { ok: true, docs: [] };
};
let srv;
let base;
const ids = {};

before(async () => {
  for (const nom of ['A', 'B', 'C', 'REFUSE']) ids[nom] = db.createClient({ nom, login: `L${nom}`, password: 'x' }).id;
  db.addRun(ids.REFUSE, { statut: 'echec_mdp', message: 'Mot de passe refusé', nb_docs: 0 });
  db.addRun(ids.A, { statut: 'succes', message: 'OK', nb_docs: 0 }); // récent : une sélection le refait
  const app = express();
  app.use(express.json());
  app.use('/api/essai', creerRouteurSourceLogin('essai', { db, scraper, ctx }).router);
  installerUrssaf(app);
  installerImpots(app);
  srv = app.listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => {
  srv?.close();
  nettoyer();
});
const lancer = (chemin, corps) => fetch(`${base}${chemin}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corps) });

test('sélection : seulement les clients demandés, un à la fois, sans les mots de passe refusés', async () => {
  const termine = new Promise((ok) => (fini = ok));
  const r = await lancer('/api/essai/scrape-selection', { ids: [ids.A, String(ids.C), ids.C, ids.REFUSE, 99999] });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).total, 2);
  assert.equal((await lancer('/api/essai/scrape-selection', { ids: [ids.B] })).status, 409, 'une tournée à la fois');
  await termine;
  assert.deepEqual(passages, ['A', 'C']);
  assert.equal(maxEnsemble, 1);
});

test('sélection vide ou invalide : refusée, rien ne part', async () => {
  for (const chemin of ['/api/essai/scrape-selection', '/api/urssaf/scrape-selection'])
    for (const corps of [{}, { ids: [] }, { ids: 'tout' }, { ids: ['x'] }]) assert.equal((await lancer(chemin, corps)).status, 400);
  assert.equal(passages.length, 2);
});

// Aucun client n'a cet identifiant : même si le refus manquait, aucun robot ne partirait.
test('impôts : pas de lot tant qu’un client est récupéré seul (deux sessions se volent la captcha)', async () => {
  const cab = createCabinet({ libelle: 'Essai', login: 'selection@cabinet.example' });
  enCoursPortail.add('impots:987654321');
  try {
    const r = await lancer('/api/scrape-selection', { ids: [987654321] });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /en cours/);
  } finally {
    enCoursPortail.delete('impots:987654321');
    deleteCabinet(cab.id);
  }
});
