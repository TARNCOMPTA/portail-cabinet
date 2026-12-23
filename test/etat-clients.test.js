// État des clients affiché au tableau de bord (src/etat-clients.js) : seul le DERNIER
// passage de chaque client compte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { etatClients } from '../src/etat-clients.js';

function base() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE clients (id INTEGER PRIMARY KEY, nom TEXT);
    CREATE TABLE runs (id INTEGER PRIMARY KEY, client_id INTEGER, statut TEXT, lance_le TEXT)`);
  return db;
}

test('sans client : tout est à zéro', () => {
  assert.deepEqual(etatClients(base()), { a_jour: 0, echecs: 0, jamais: 0, dernier_run: null });
});

test('le dernier passage de chaque client décide de son état', () => {
  const db = base();
  const client = db.prepare('INSERT INTO clients (id, nom) VALUES (?, ?)');
  const run = db.prepare('INSERT INTO runs (client_id, statut, lance_le) VALUES (?, ?, ?)');
  for (let i = 1; i <= 6; i++) client.run(i, `Client ${i}`);
  run.run(1, 'echec', '2026-01-01 10:00:00');
  run.run(1, 'succes', '2026-01-02 10:00:00'); // réparé depuis
  run.run(2, 'succes', '2026-01-01 10:00:00');
  run.run(2, 'echec', '2026-01-03 10:00:00');
  run.run(3, 'echec_mdp', '2026-01-02 09:00:00');
  run.run(4, 'info', '2026-01-02 09:00:00'); // rien de nouveau : à jour
  run.run(5, 'echec', '2026-01-02 09:00:00');
  run.run(5, 'succes', '2026-01-02 09:00:00'); // même seconde : le plus récent enregistré
  run.run(99, 'echec', '2026-02-01 09:00:00'); // passage d'un client supprimé
  assert.deepEqual(etatClients(db), { a_jour: 3, echecs: 2, jamais: 1, dernier_run: '2026-01-03 10:00:00' });
});
