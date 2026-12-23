// Tests de la factory de base "source par login/mot de passe" (src/creer-source-db.js).
// Utilise une base jetable data/_test_source.db (nettoyée avant/après).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { creerSourceDb } from '../src/creer-source-db.js';

const FICH = '_test_source.db';
const nettoyer = () => {
  for (const suf of ['', '-wal', '-shm']) {
    try {
      rmSync(resolve('data', FICH) + suf, { force: true });
    } catch {
      /* ignore */
    }
  }
};
nettoyer(); // repartir d'une base vierge

const db = creerSourceDb(FICH, { profession: true });
after(nettoyer);

test('createClient + getClientCredentials : mot de passe chiffré puis déchiffré', () => {
  const c = db.createClient({ nom: 'Dr TEST', profession: 'sf', login: 'LOG1', password: 'motdepasse' });
  assert.ok(c.id, 'id attribué');
  assert.equal(c.password_enc, undefined, 'la vue publique ne contient pas le mot de passe chiffré');
  const creds = db.getClientCredentials(c.id);
  assert.equal(creds.password, 'motdepasse', 'mot de passe correctement déchiffré');
  assert.equal(creds.profession, 'sf');
});

test('listClients : profession_libelle + compteur', () => {
  const c = db.listClients().find((x) => x.login === 'LOG1');
  assert.equal(c.profession, 'sf');
  assert.equal(c.profession_libelle, 'Sage-femme');
  assert.equal(c.nb_docs, 0);
});

test('getClientByLogin + updateClient', () => {
  const c = db.getClientByLogin('LOG1');
  assert.ok(c);
  db.updateClient(c.id, { nom: 'Dr TEST MODIFIÉ' });
  assert.equal(db.getClient(c.id).nom, 'Dr TEST MODIFIÉ');
  assert.equal(db.getClientCredentials(c.id).password, 'motdepasse', 'mdp inchangé si non fourni');
});

test('importClients : création + mise à jour', () => {
  const bilan = db.importClients([
    { nom: 'Import A', profession: 'cd', login: 'IMPA', password: 'a' },
    { nom: 'LOG1 maj', profession: 'sf', login: 'LOG1', password: '' },
  ]);
  assert.equal(bilan.crees, 1);
  assert.equal(bilan.maj, 1);
  assert.equal(db.getClientByLogin('IMPA').profession, 'cd');
});

test('deleteClient', () => {
  const c = db.getClientByLogin('IMPA');
  db.deleteClient(c.id);
  assert.equal(db.getClientByLogin('IMPA'), undefined);
});

test('getDocument : accès direct par id (indépendant des listes plafonnées)', () => {
  const c = db.getClientByLogin('LOG1');
  db.addDocument(c.id, { libelle: 'Attestation 2026', fichier: '/tmp/doc_test.pdf', date_doc: '2026' });
  const d = db.listDocuments(c.id)[0];
  const direct = db.getDocument(d.id);
  assert.equal(direct.fichier, '/tmp/doc_test.pdf');
  assert.equal(direct.client_nom, c.nom, 'joint le nom du client');
  assert.equal(db.getDocument(999999), undefined, 'id inconnu -> undefined');
});

test('listRuns(limite, depuis) : toute la période demandée, rien avant', () => {
  const c = db.createClient({ nom: 'Dr RUNS', login: 'RUNS1', password: 'x' });
  const ins = db.db.prepare('INSERT INTO runs (client_id, statut, message, nb_docs, lance_le) VALUES (?, ?, ?, 0, ?)');
  ins.run(c.id, 'succes', 'ancien', '2026-10-30 23:59:59');
  ins.run(c.id, 'echec', 'du jour 1', '2026-10-31 00:00:00');
  ins.run(c.id, 'echec_mdp', 'du jour 2', '2026-10-31 08:15:00');
  const periode = db.listRuns(5000, '2026-10-31').filter((r) => r.client_id === c.id);
  assert.deepEqual(
    periode.map((r) => r.message),
    ['du jour 2', 'du jour 1'],
  );
  assert.equal(db.listRuns(300).filter((r) => r.client_id === c.id).length, 3, 'sans depuis : comportement inchangé');
});

test('listRuns(limite, depuis, clientId) : historique d’un seul client', () => {
  const a = db.createClient({ nom: 'Dr HISTO A', login: 'HISTA', password: 'x' });
  const b = db.createClient({ nom: 'Dr HISTO B', login: 'HISTB', password: 'x' });
  const ins = db.db.prepare('INSERT INTO runs (client_id, statut, message, nb_docs, lance_le) VALUES (?, ?, ?, 0, ?)');
  ins.run(a.id, 'succes', 'A ancien', '2026-09-01 05:00:00');
  ins.run(b.id, 'echec', 'B', '2026-10-01 05:00:00');
  ins.run(a.id, 'echec', 'A recent', '2026-11-01 05:00:00');
  assert.deepEqual(
    db.listRuns(300, null, a.id).map((r) => r.message),
    ['A recent', 'A ancien'],
  );
  assert.deepEqual(
    db.listRuns(300, '2026-10-01', a.id).map((r) => r.message),
    ['A recent'],
  );
});

// Client dont le dernier passage a été refusé il y a une minute, accès saisis il y a une heure.
function clientRefuse(login) {
  const { id } = db.createClient({ nom: `Client ${login}`, profession: 'sf', login, password: 'refuse' });
  db.addRun(id, { statut: 'echec_mdp', message: 'Mot de passe refusé' });
  const brute = new DatabaseSync(resolve('data', FICH));
  brute.prepare("UPDATE clients SET acces_modifie_le = datetime('now', '-1 hour') WHERE id = ?").run(id);
  brute.prepare("UPDATE runs SET lance_le = datetime('now', '-1 minute') WHERE client_id = ?").run(id);
  brute.close();
  return id;
}
const verrou = (id) => {
  const seul = db.clientVerrouille(id).verrouille;
  assert.equal(db.listClients().find((c) => c.id === id).verrouille, seul, 'liste et fiche donnent le même état');
  return seul;
};

test('mot de passe refusé : seul un changement d’identifiant ou de mot de passe lève le verrou', () => {
  const id = clientRefuse('VERROU1');
  assert.equal(verrou(id), true);
  db.updateClient(id, { notes: 'à rappeler' });
  db.updateClient(id, { nom: 'Client renommé', login: 'VERROU1', notes: '', dossier: 'D1' });
  assert.equal(verrou(id), true, 'nom, notes et dossier');
  db.updateClient(id, { password: 'refuse' });
  assert.equal(verrou(id), true, 'même mot de passe ressaisi');
  db.importClients([{ nom: 'Client importé', profession: 'sf', login: 'VERROU1', password: 'refuse' }]);
  assert.equal(verrou(id), true, 'import des mêmes accès');
  db.updateClient(id, { password: 'nouveau' });
  assert.equal(verrou(id), false, 'nouveau mot de passe');

  const autre = clientRefuse('VERROU2');
  db.updateClient(autre, { login: 'VERROU2-BIS' });
  assert.equal(verrou(autre), false, 'nouvel identifiant');

  const tiers = clientRefuse('VERROU3');
  db.remplacerIdentifiants(tiers, 'TIERS', '');
  assert.equal(verrou(tiers), false, 'accès remplacés');
});

test('migration : une base existante garde l’état de chaque client', () => {
  const fichier = '_test_source_ancienne.db';
  const effacer = () => ['', '-wal', '-shm'].forEach((s) => rmSync(resolve('data', fichier) + s, { force: true }));
  effacer();
  const ancienne = new DatabaseSync(resolve('data', fichier));
  ancienne.exec(`
    CREATE TABLE clients (id INTEGER PRIMARY KEY AUTOINCREMENT, nom TEXT NOT NULL, login TEXT NOT NULL, password_enc TEXT NOT NULL,
      notes TEXT, dossier TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE runs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER, statut TEXT NOT NULL, message TEXT, nb_docs INTEGER, lance_le TEXT);
    INSERT INTO clients (nom, login, password_enc, updated_at) VALUES ('Refusé', 'A', 'x', '2026-01-01 08:00:00'), ('Corrigé', 'B', 'x', '2026-01-03 08:00:00');
    INSERT INTO runs (client_id, statut, lance_le) VALUES (1, 'echec_mdp', '2026-01-02 08:00:00'), (2, 'echec_mdp', '2026-01-02 08:00:00');
  `);
  ancienne.close();
  try {
    const migree = creerSourceDb(fichier);
    assert.equal(migree.clientVerrouille(1).verrouille, true);
    assert.equal(migree.clientVerrouille(2).verrouille, false);
    assert.equal(creerSourceDb(fichier).clientVerrouille(1).verrouille, true, 'deuxième démarrage');
  } finally {
    effacer();
  }
});
