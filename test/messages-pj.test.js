// Rapprochement messages impots / pieces jointes (src/routes/documents.js, construireMessages).
// Doit rester lineaire : l'ancienne version relisait tous les documents pour chaque message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { construireMessages } from '../src/routes/documents.js';

const doc = (id, eventid, recupere_le, fichier = `/d/${id}.txt`) => ({
  id,
  client_id: 1,
  client_nom: 'ACME',
  libelle: 'L' + id,
  fichier,
  eventid,
  recupere_le,
});

test('rattache chaque piece jointe a son message, sans confondre MSG_1 et MSG_12', () => {
  const docs = [
    doc(1, 'MSG_12', '2026-03-02'),
    doc(2, 'MSG_12_PJ1', '2026-03-02', 'C:\\d\\attestation.pdf'),
    doc(3, 'MSG_1', '2026-03-01'),
    doc(4, 'MSG_1_PJ1', '2026-03-01'),
    doc(5, 'MSG_1_PJ2', '2026-03-01'),
    doc(6, 'CFE_2025', '2026-03-03'),
  ];
  const r = construireMessages(docs);
  assert.deepEqual(
    r.map((m) => m.id),
    [1, 3],
  ); // plus recent d'abord, avis CFE exclu
  assert.deepEqual(r[0].pieces, [{ id: 2, nom: 'attestation.pdf', fichier: 'C:\\d\\attestation.pdf' }]);
  assert.deepEqual(
    r[1].pieces.map((p) => p.id),
    [4, 5],
  );
});

test('message sans piece jointe : liste vide ; PJ orpheline ignoree', () => {
  const r = construireMessages([doc(1, 'MSG_7', '2026-01-01'), doc(2, 'MSG_99_PJ1', '2026-01-01')]);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].pieces, []);
});

test("volume realiste : 6 000 messages x 25 000 documents en moins d'une seconde", () => {
  const docs = [];
  for (let i = 0; i < 6000; i++) {
    docs.push(doc(i * 4, `MSG_${i}`, `2026-01-${String((i % 28) + 1).padStart(2, '0')}`));
    for (let k = 1; k <= 3; k++) docs.push(doc(i * 4 + k, `MSG_${i}_PJ${k}`, '2026-01-01'));
  }
  const t = Date.now();
  const r = construireMessages(docs);
  assert.equal(r.length, 6000);
  assert.equal(r[0].pieces.length, 3);
  assert.ok(Date.now() - t < 1000);
});
