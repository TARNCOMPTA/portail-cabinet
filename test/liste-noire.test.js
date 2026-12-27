// Clients retirés (src/liste-noire.js) : ni documents ni historique perdus, retour à l'identique.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { creerListeNoire } from '../src/liste-noire.js';

const SCHEMA = `
  CREATE TABLE cabinets (id INTEGER PRIMARY KEY AUTOINCREMENT, login TEXT);
  CREATE TABLE clients (id INTEGER PRIMARY KEY AUTOINCREMENT, nom TEXT NOT NULL, siret TEXT NOT NULL, dossier TEXT, cabinet_id INTEGER, nom_verrouille INTEGER);
  CREATE TABLE documents (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    libelle TEXT, fichier TEXT, eventid TEXT, UNIQUE(client_id, eventid));
  CREATE TABLE runs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE, statut TEXT, lance_le TEXT);
  INSERT INTO cabinets (id, login) VALUES (3, 'cabinet');
  INSERT INTO clients VALUES (7, 'SARL TEST', '12345678900012', 'C:/Dossiers/TEST', 3, 1), (8, 'AUTRE', '98765432100011', NULL, 3, 0);
  INSERT INTO documents VALUES (41, 7, 'Avis', '/x/avis.pdf', 'E1'), (42, 7, 'Relance', '/x/relance.pdf', 'E2'), (43, 8, 'Avis', '/y/avis.pdf', 'E1');
  INSERT INTO runs VALUES (90, 7, 'echec', '2026-12-01 08:00:00'), (91, 8, 'succes', '2026-12-01 08:01:00');`;
const base = () => {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return { db, ln: creerListeNoire(db) };
};
const etat = (db) => ['clients', 'documents', 'runs'].map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all());

test('retirer puis réintégrer : tout revient à l’identique, les autres clients ne bougent pas', () => {
  const { db, ln } = base();
  const avant = etat(db);
  assert.deepEqual(ln.retirerClient(7), { nom: 'SARL TEST', siret: '12345678900012', documents: 2 });
  const [clients, documents, runs] = etat(db);
  assert.deepEqual([clients.map((c) => c.id), documents.map((d) => d.id), runs.map((r) => r.id)], [[8], [43], [91]]);
  assert.equal(ln.estListeNoire('123 456 789 00012'), true, 'la synchronisation ne le recrée pas');
  assert.equal(ln.estListeNoire('98765432100011'), false);
  const [entree] = ln.listListeNoire();
  assert.equal(entree.nb_docs, 2);
  assert.equal('sauvegarde' in entree, false, 'la sauvegarde ne part pas dans l’interface');

  const r = ln.reintegrer(entree.id);
  assert.deepEqual(r, { nom: 'SARL TEST', client_id: 7, documents: 2, deja_present: false, sans_cabinet: false });
  assert.deepEqual(etat(db), avant);
  assert.equal(ln.listListeNoire().length, 0);
  assert.equal(ln.reintegrer(entree.id), null, 'déjà réintégré');
});

test('client recréé entre-temps : ses anciens documents rejoignent la fiche présente, sans doublon', () => {
  const { db, ln } = base();
  ln.retirerClient(7);
  db.exec(
    "INSERT INTO clients (id, nom, siret) VALUES (20, 'SARL TEST', '12345678900012'); INSERT INTO documents VALUES (60, 20, 'Avis', '/x/avis.pdf', 'E1')",
  );
  const r = ln.reintegrerParSiret('12345678900012');
  assert.equal(r.deja_present, true);
  assert.equal(r.client_id, 20);
  assert.deepEqual(
    db
      .prepare('SELECT eventid FROM documents WHERE client_id = 20 ORDER BY eventid')
      .all()
      .map((d) => d.eventid),
    ['E1', 'E2'],
  );
});

test('retiré deux fois sous le même SIRET : les premiers documents sont gardés', () => {
  const { db, ln } = base();
  ln.retirerClient(7);
  db.exec(
    "INSERT INTO clients (id, nom, siret) VALUES (20, 'SARL TEST', '12345678900012'); INSERT INTO documents VALUES (61, 20, 'Neuf', '/x/neuf.pdf', 'E3')",
  );
  ln.retirerClient(20);
  assert.equal(ln.listListeNoire().length, 1);
  assert.equal(ln.listListeNoire()[0].nb_docs, 3);
});

test('compte URSSAF avec des lettres : l’identifiant revient entier', () => {
  const { db, ln } = base();
  db.exec("INSERT INTO clients (id, nom, siret, cabinet_id) VALUES (9, 'M GERANT', 'GQ123456700S01', 99)");
  ln.retirerClient(9);
  assert.equal(ln.estListeNoire('GQ123456700S01'), true);
  const r = ln.reintegrerParSiret('gq123456700s01');
  assert.equal(r.sans_cabinet, true, 'son compte cabinet n’existe plus');
  assert.equal(db.prepare('SELECT siret FROM clients WHERE id = 9').get().siret, 'GQ123456700S01');
});

test('entrées d’avant la mise à jour : reconnues, réintégrables, sans documents', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  db.exec(`CREATE TABLE liste_noire (id INTEGER PRIMARY KEY AUTOINCREMENT, siret TEXT UNIQUE NOT NULL, nom TEXT, cabinet_id INTEGER, ajoute_le TEXT);
    INSERT INTO liste_noire VALUES (1, '55555555500055', 'ANCIEN', 3, '2026-11-01'), (2, '12345670001', 'M GERANT', 3, '2026-11-01')`);
  const ln = creerListeNoire(db);
  assert.equal(ln.estListeNoire('GQ123456700S01'), true, 'lettres perdues autrefois : toujours reconnu');
  assert.equal(ln.listListeNoire()[0].nb_docs, 0);
  const r = ln.reintegrer(1);
  assert.equal(r.documents, 0);
  assert.equal(db.prepare('SELECT nom, cabinet_id FROM clients WHERE siret = ?').get('55555555500055').cabinet_id, 3);
});

test('un échec en cours de retrait n’efface rien ; client inconnu ou sans SIRET', () => {
  const { db, ln } = base();
  const avant = etat(db);
  db.exec("CREATE TRIGGER panne BEFORE DELETE ON clients BEGIN SELECT RAISE(ABORT, 'panne'); END");
  assert.throws(() => ln.retirerClient(7), /panne/);
  assert.deepEqual(etat(db), avant);
  assert.equal(ln.listListeNoire().length, 0);
  db.exec("DROP TRIGGER panne; INSERT INTO clients (id, nom, siret) VALUES (10, 'SANS SIRET', '')");
  assert.equal(ln.retirerClient(999), null);
  assert.equal(ln.estListeNoire(''), false);
  ln.retirerClient(10);
  assert.equal(ln.estListeNoire(''), false, 'un SIRET vide ne bloque pas les autres');
  ln.reintegrer(ln.listListeNoire()[0].id);
  assert.equal(db.prepare('SELECT nom FROM clients WHERE id = 10').get().nom, 'SANS SIRET');
});

// ---- Par les routes, sur les bases du portail --------------------------------
let serveur;
let api;
const aEffacer = [];
before(async () => {
  const { installerClients } = await import('../src/routes/clients.js');
  const app = express();
  app.use(express.json());
  installerClients(app);
  await new Promise((ok) => (serveur = app.listen(0, '127.0.0.1', ok)));
  api = async (url, method = 'GET', corps) => {
    const r = await fetch(`http://127.0.0.1:${serveur.address().port}${url}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: corps && JSON.stringify(corps),
    });
    return r.json();
  };
});
after(async () => {
  const { deleteClient } = await import('../src/db.js');
  for (const id of aEffacer) deleteClient(id);
  await new Promise((ok) => serveur.close(ok));
});

test('routes : retirer, lister, réintégrer ; un ajout à la main rend aussi les documents', async () => {
  const { addDocument, listDocuments } = await import('../src/db.js');
  const siret = `0000${String(Date.now()).slice(-5)}`;
  const c = await api('/api/clients', 'POST', { nom: 'ZZ TEST RETRAIT', siret });
  aEffacer.push(c.id);
  addDocument(c.id, { libelle: 'Avis', fichier: '/x/avis.pdf', eventid: 'ZZ1' });
  const retire = await api(`/api/clients/${c.id}`, 'DELETE');
  assert.equal(retire.liste_noire, true);
  assert.equal(retire.documents, 1);
  assert.equal(listDocuments(c.id).length, 0);
  const entree = (await api('/api/liste-noire')).find((l) => l.siret === siret);
  assert.equal(entree.nb_docs, 1);
  assert.equal((await api(`/api/liste-noire/${entree.id}/reintegrer`, 'POST')).client_id, c.id);
  assert.equal(listDocuments(c.id).length, 1);

  await api(`/api/clients/${c.id}`, 'DELETE');
  const revenu = await api('/api/clients', 'POST', { nom: 'ZZ TEST REVENU', siret });
  assert.equal(revenu.id, c.id);
  assert.equal(revenu.nom, 'ZZ TEST REVENU');
  assert.equal(listDocuments(c.id).length, 1);
  assert.equal(
    (await api('/api/liste-noire')).some((l) => l.siret === siret),
    false,
  );
});
