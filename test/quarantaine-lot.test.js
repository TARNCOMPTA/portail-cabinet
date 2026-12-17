// Reintegration en lot (src/quarantaine-lot.js, src/lot-sql.js) et pause d'analyse
// (src/quarantaine-tri.js, creerPause) : un COMMIT par source au lieu d'un par document,
// retour des fichiers en quarantaine si l'enregistrement groupe echoue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { enLot } from '../src/lot-sql.js';
import { reintegrerEnLot } from '../src/quarantaine-lot.js';
import { creerPause } from '../src/quarantaine-tri.js';

const baseMemoire = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT UNIQUE)');
  return db;
};
const compte = (db) => db.prepare('SELECT COUNT(*) AS n FROM t').get().n;

test('enLot : tout est enregistre ensemble, ou rien', () => {
  const db = baseMemoire();
  const r = enLot(db, () => {
    db.prepare('INSERT INTO t(v) VALUES (?)').run('a');
    db.prepare('INSERT INTO t(v) VALUES (?)').run('b');
    return 'ok';
  });
  assert.equal(r, 'ok');
  assert.equal(compte(db), 2);
  assert.throws(
    () =>
      enLot(db, () => {
        db.prepare('INSERT INTO t(v) VALUES (?)').run('c');
        throw new Error('boom');
      }),
    /boom/,
  );
  assert.equal(compte(db), 2, 'la 3e ecriture est annulee');
});

test('enLot : un COMMIT refuse est annule et propage l’erreur', () => {
  const appels = [];
  const faux = {
    exec: (sql) => {
      appels.push(sql);
      if (sql === 'COMMIT') throw new Error('disk full');
    },
  };
  assert.throws(() => enLot(faux, () => 1), /disk full/);
  assert.deepEqual(appels, ['BEGIN', 'COMMIT', 'ROLLBACK']);
});

// Faux document de quarantaine : `reintegrer` renvoie ce que renvoie le vrai (ok, meta, destination, annuler).
const fabrique = () => {
  const annules = [];
  const ecrits = [];
  const entree = (id) => ({ id: `impots/1_X/${id}.pdf` });
  const reintegrer = (id) => {
    if (id.includes('absent')) return { ok: false, error: 'Document introuvable.' };
    return {
      ok: true,
      destination: `/dl/${id}`,
      meta: { source: id.includes('inconnue') ? 'zzz' : 'impots', clientId: 1, libelle: null, eventid: 'E_' + id },
      annuler: () => annules.push(id),
    };
  };
  const ajouter = (clientId, m) => {
    if (m.eventid.includes('refuse')) throw new Error('UNIQUE');
    ecrits.push(m);
  };
  return { annules, ecrits, entree, reintegrer, ajouterPour: (src) => (src === 'impots' ? ajouter : undefined) };
};

test('lot : un seul enregistrement groupe, chaque echec reste individuel', () => {
  const f = fabrique();
  let lots = 0;
  const lot = (fn) => {
    lots++;
    return fn();
  };
  const entrees = ['a', 'b', 'refuse', 'absent', 'inconnue', 'c'].map(f.entree);
  const { faits, echecs } = reintegrerEnLot(entrees, { lot, ajouterPour: f.ajouterPour, reintegrer: f.reintegrer });
  assert.equal(lots, 1, 'une seule transaction pour tout le lot');
  assert.equal(faits.length, 3);
  assert.deepEqual(
    f.ecrits.map((m) => m.eventid),
    ['E_impots/1_X/a.pdf', 'E_impots/1_X/b.pdf', 'E_impots/1_X/c.pdf'],
  );
  assert.equal(echecs.length, 3);
  assert.deepEqual(
    f.annules.sort(),
    ['impots/1_X/inconnue.pdf', 'impots/1_X/refuse.pdf'],
    'ligne refusee ou source inconnue : le fichier retourne en quarantaine',
  );
  assert.ok(
    f.ecrits.every((m) => m.libelle === 'c.pdf' || m.libelle === 'a.pdf' || m.libelle === 'b.pdf'),
    'libelle de repli = nom du fichier',
  );
});

test('lot : COMMIT refuse -> tous les fichiers retournent en quarantaine, rien n’est compte reintegre', () => {
  const f = fabrique();
  const lot = (fn) => {
    fn();
    throw new Error('COMMIT refuse');
  };
  const entrees = ['a', 'b'].map(f.entree);
  const { faits, echecs } = reintegrerEnLot(entrees, { lot, ajouterPour: f.ajouterPour, reintegrer: f.reintegrer });
  assert.equal(faits.length, 0);
  assert.equal(echecs.length, 2);
  assert.match(echecs[0].erreur, /Enregistrement impossible : COMMIT refuse/);
  assert.deepEqual(f.annules.sort(), ['impots/1_X/a.pdf', 'impots/1_X/b.pdf']);
});

test('lot : sans transaction fournie, le lot s’execute quand meme', () => {
  const f = fabrique();
  const { faits } = reintegrerEnLot([f.entree('a')], { ajouterPour: f.ajouterPour, reintegrer: f.reintegrer });
  assert.equal(faits.length, 1);
});

test('creerPause : ne rend la main qu’apres le budget de calcul', async () => {
  let t = 0;
  const pause = creerPause(40, () => t);
  assert.equal(await pause(), false, 'rien d’ecoule : pas de pause');
  t = 39;
  assert.equal(await pause(), false);
  t = 40;
  assert.equal(await pause(), true, 'budget atteint : on rend la main');
  t = 70;
  assert.equal(await pause(), false, 'le compteur est reparti de zero');
  t = 80;
  assert.equal(await pause(), true);
});
