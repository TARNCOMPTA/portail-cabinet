// Dossiers mis de côté (src/attentes-db.js) : échéance, validation, une ligne par cause.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import db from '../src/fusions-db.js';
import { listerAttentes, mettreDeCote, reprendre, sansIntrouvablesMisDeCote } from '../src/attentes-db.js';

const ID = 987654321; // aucun vrai client n'a cet identifiant
const jour = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const siennes = () => listerAttentes().filter((a) => a.client_id === ID);
const nettoyer = () => db.prepare('DELETE FROM attentes WHERE client_id = ?').run(ID);
before(nettoyer);
after(nettoyer);

test('mise de côté : une par cause, la dernière remplace la précédente', () => {
  mettreDeCote({ source: 'carpimko', client_id: ID, cause: 'mdp', jusqu: jour(3), note: ' relancé ' }, 'Camille');
  mettreDeCote({ source: 'carpimko', client_id: ID, cause: 'mdp', jusqu: jour(7) }, 'Camille');
  mettreDeCote({ source: 'carpimko', client_id: ID, cause: 'cfe2026', jusqu: jour(3) }, 'Camille');
  assert.deepEqual(
    siennes().map((a) => [a.cause, a.jusqu, a.note, a.par]),
    [
      ['cfe2026', jour(3), null, 'Camille'],
      ['mdp', jour(7), null, 'Camille'],
    ],
  );
  reprendre({ source: 'carpimko', client_id: ID, cause: 'cfe2026' });
  assert.equal(siennes().length, 1);
});

test('une échéance passée ne cache plus rien', () => {
  for (const n of [-1, 0]) {
    mettreDeCote({ source: 'carpimko', client_id: ID, cause: 'mdp', jusqu: jour(3) }, 'Camille');
    db.prepare('UPDATE attentes SET jusqu = ? WHERE client_id = ?').run(jour(n), ID); // le jour dit, il est de retour
    assert.deepEqual(siennes(), []);
  }
});

test('entrées refusées', () => {
  const bon = { source: 'ir', client_id: ID, cause: 'mdp', jusqu: jour(3) };
  for (const faux of [
    { source: 'autre' },
    { client_id: 'x' },
    { cause: '<b>' },
    { jusqu: '2020-01-01' },
    { jusqu: jour(0) },
    { jusqu: 'demain' },
    { jusqu: jour(3000) },
  ])
    assert.throws(() => mettreDeCote({ ...bon, ...faux }, 'Camille'));
  assert.deepEqual(siennes(), []);
});

test('tournée : seuls les « introuvables » de l’organisme mis de côté sont sautés', () => {
  nettoyer();
  const clients = [{ id: ID }, { id: ID + 1 }];
  mettreDeCote({ source: 'urssaf', client_id: ID, cause: 'mdp', jusqu: jour(3) });
  mettreDeCote({ source: 'impots', client_id: ID, cause: 'introuvable', jusqu: jour(3) });
  assert.deepEqual(sansIntrouvablesMisDeCote('urssaf', clients), clients);
  mettreDeCote({ source: 'urssaf', client_id: ID, cause: 'introuvable', jusqu: jour(3) });
  assert.deepEqual(sansIntrouvablesMisDeCote('urssaf', clients), [{ id: ID + 1 }]);
  nettoyer();
});
