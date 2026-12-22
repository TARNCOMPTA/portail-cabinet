// Correctifs de l'audit de securite du 22/12/2026 :
//  - ajouter, modifier ou supprimer un compte cabinet (impots.gouv, URSSAF) est reserve aux
//    administrateurs : tout collaborateur (ou cle « collaborateur ») pouvait le faire ;
//  - aucune adresse par defaut : ni pour le portail du serveur MCP local (sa cle partait vers
//    le domaine d'un tiers), ni pour la boite des codes.
// Bases data/impots.db et data/urssaf.db : comptes de test crees puis supprimes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { installerCabinets } from '../src/routes/cabinets.js';
import { installerUrssaf } from '../src/routes/urssaf.js';
import * as impotsDb from '../src/db.js';
import * as urssafDb from '../src/urssaf-db.js';
import * as boite from '../src/boite-codes.js';

const racine = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES = [
  { nom: 'impôts', chemin: '/api/cabinets', db: impotsDb },
  { nom: 'URSSAF', chemin: '/api/urssaf/cabinets', db: urssafDb },
];
const login = `zztest-comptes-${Date.now()}@cabinet.example`;
let srv;
let base;

before(async () => {
  const app = express();
  app.use(express.json());
  // A la place de requireAuth : le role est donne par l'appel de test.
  app.use((req, res, next) => {
    req.user = { id: 1, role: req.headers['x-role'] };
    next();
  });
  installerCabinets(app);
  installerUrssaf(app);
  srv = app.listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => {
  srv?.close();
  for (const { db } of SOURCES) for (const c of db.listCabinets()) if (c.login.includes('zztest-comptes-')) db.deleteCabinet(c.id);
});

const appel = (role, methode, chemin, corps) =>
  fetch(base + chemin, { method: methode, headers: { 'content-type': 'application/json', 'x-role': role }, body: corps ? JSON.stringify(corps) : undefined });

for (const { nom, chemin, db } of SOURCES) {
  test(`comptes ${nom} : un collaborateur consulte mais ne peut ni ajouter, ni modifier, ni supprimer`, async () => {
    const c = db.createCabinet({ libelle: 'ZZTEST', login, password: 'secret-zz' });
    assert.equal((await appel('membre', 'POST', chemin, { login: `autre-${login}` })).status, 403);
    assert.equal((await appel('membre', 'PUT', `${chemin}/${c.id}`, { login: `pirate-${login}`, password: 'x' })).status, 403);
    assert.equal((await appel('membre', 'DELETE', `${chemin}/${c.id}`)).status, 403);
    const intact = db.getCabinetFull(c.id);
    assert.deepEqual([intact.login, intact.password], [login, 'secret-zz'], 'compte inchangé');
    assert.equal(db.getCabinetByLogin(`autre-${login}`) ?? null, null, 'rien de créé');

    const liste = await appel('membre', 'GET', chemin);
    assert.equal(liste.status, 200);
    const texte = await liste.text();
    assert.ok(texte.includes(login), 'liste visible');
    assert.ok(!texte.includes('secret-zz') && !texte.includes('password_enc'), 'jamais le mot de passe');
    db.deleteCabinet(c.id);
  });

  test(`comptes ${nom} : un administrateur garde la main`, async () => {
    const r = await appel('admin', 'POST', chemin, { libelle: 'ZZTEST', login, password: 'p1' });
    assert.equal(r.status, 201);
    const { id } = await r.json();
    assert.equal((await appel('admin', 'PUT', `${chemin}/${id}`, { libelle: 'ZZTEST 2' })).status, 200);
    assert.equal(db.getCabinetFull(id).libelle, 'ZZTEST 2');
    assert.equal((await appel('admin', 'DELETE', `${chemin}/${id}`)).status, 200);
    assert.ok(!db.getCabinetByLogin(login));
  });
}

test('serveur MCP local sans PORTAIL_URL : refus explicite, aucun envoi vers une adresse par défaut', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve(racine, 'mcp-portail', 'index.mjs')],
      env: { PATH: process.env.PATH, PORTAIL_API_KEY: 'zztest' },
      stderr: 'ignore',
    }),
  );
  try {
    const r = await client.callTool({ name: 'etat_recuperation', arguments: {} });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /PORTAIL_URL/);
  } finally {
    await client.close();
  }
});

test('boîte des codes sans adresse : non configurée et dit pourquoi', async () => {
  boite.enregistrerBoite({ effacer: true });
  const id = '00000000-1111-2222-3333-444444444444';
  boite.enregistrerBoite({ tenant: id, client_id: id, client_secret: 'sec' });
  try {
    assert.equal(boite.etatBoite().boite, '', 'pas d’adresse par défaut');
    assert.equal(boite.boiteConfiguree(), false);
    const r = await boite.testerBoite();
    assert.equal(r.ok, false);
    assert.match(r.message, /Adresse de la boîte des codes manquante/);
    boite.enregistrerBoite({ boite: 'codes@cabinet.example' });
    assert.equal(boite.boiteConfiguree(), true);
  } finally {
    boite.enregistrerBoite({ effacer: true });
  }
});
