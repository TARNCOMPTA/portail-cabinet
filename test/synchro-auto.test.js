// Synchronisation quotidienne de la liste des clients URSSAF (src/synchro-auto.js et
// synchroniserUrssaf) : une fois par jour, sans gêner une récupération, sans insister sur un mot de
// passe refusé. Portefeuille fictif, aucun accès au site. Clients et compte de test supprimés ensuite.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { creerSynchroAuto, lireReglage, ESSAIS_MAX, PAUSE_MS } from '../src/synchro-auto.js';
import { synchroniserUrssaf } from '../src/routes/urssaf.js';
import { installerPlanification } from '../src/routes/planification.js';
import { getSetting, setSetting } from '../src/db.js';
import { enCours } from '../src/suivi.js';
import * as urssafDb from '../src/urssaf-db.js';

const OK = { total: 3, crees: 1, nouveaux: ['ZZTEST NOUVEAU'], incomplete: false };
function banc({ reponses = {}, comptes = [{ id: 1, nom: 'Cabinet' }] } = {}) {
  const b = { t: 0, reglage: { actif: true, heure: 6 }, occupe: false, etat: null, appels: [] };
  const creer = () =>
    creerSynchroAuto({
      reglage: () => b.reglage,
      occupe: () => b.occupe,
      comptes: () => comptes,
      synchroniser: async (id) => {
        b.appels.push(id);
        const r = reponses[id]?.shift() ?? OK;
        if (r instanceof Error) throw r;
        return r;
      },
      lireEtat: () => JSON.parse(b.etat),
      ecrireEtat: (e) => (b.etat = JSON.stringify(e)),
      maintenant: () => b.t,
    });
  b.auto = creer();
  b.redemarrer = () => (b.auto = creer());
  b.passer = (heure, jourCle = '2026-01-05') => b.auto.passer({ jourCle, heure });
  return b;
}

test('une fois par jour, à partir de l’heure choisie, même après un redémarrage', async () => {
  const b = banc();
  assert.equal(await b.passer(5), null, 'trop tôt');
  const etat = await b.passer(9); // serveur éteint à 6 h : rattrapé
  assert.deepEqual(etat.comptes[1].nouveaux, ['ZZTEST NOUVEAU']);
  b.t += 5 * PAUSE_MS;
  await b.passer(10);
  b.redemarrer();
  await b.passer(11);
  assert.equal(b.appels.length, 1);
  await b.passer(6, '2026-01-06');
  assert.equal(b.appels.length, 2, 'le lendemain, à nouveau');
});

test('attend que l’URSSAF soit libre ; rien si le réglage est coupé', async () => {
  const b = banc();
  b.occupe = true;
  assert.equal(await b.passer(6), null);
  b.occupe = false;
  b.reglage.actif = false;
  assert.equal(await b.passer(6), null);
  assert.equal(b.appels.length, 0);
  b.reglage.actif = true;
  await Promise.all([b.passer(6), b.passer(6)]);
  assert.equal(b.appels.length, 1, 'jamais deux à la fois');
});

test('échec : trois essais espacés, seulement sur le compte en échec', async () => {
  const panne = () => new Error('Site indisponible');
  const b = banc({
    comptes: [
      { id: 1, nom: 'A' },
      { id: 2, nom: 'B' },
    ],
    reponses: { 2: [panne(), panne(), panne(), panne()] },
  });
  await b.passer(6);
  await b.passer(6);
  assert.deepEqual(b.appels, [1, 2], 'pas de nouvel essai avant la pause');
  for (let i = 0; i < 5; i++) {
    b.t += PAUSE_MS;
    await b.passer(8);
  }
  assert.deepEqual(b.appels, [1, 2, 2, 2]);
  assert.equal(JSON.parse(b.etat).essais, ESSAIS_MAX);
});

test('mot de passe refusé : aucun autre essai ce jour-là', async () => {
  const b = banc({ reponses: { 1: [Object.assign(new Error('Connexion cabinet refusee'), { kind: 'mdp' })] } });
  await b.passer(6);
  b.t += 10 * PAUSE_MS;
  await b.passer(12);
  assert.equal(b.appels.length, 1);
});

test('liste vide ou incomplète : refaite, et les clients déjà ajoutés restent au bilan', async () => {
  const b = banc({
    reponses: {
      1: [
        { total: 0, nouveaux: [] },
        { ...OK, incomplete: true },
        { ...OK, nouveaux: ['ZZTEST SUITE'] },
      ],
    },
  });
  assert.equal((await b.passer(6)).comptes[1].message, 'liste vide');
  b.t += PAUSE_MS;
  assert.equal((await b.passer(7)).comptes[1].message, 'liste incomplète');
  b.t += PAUSE_MS;
  const c = (await b.passer(7)).comptes[1];
  assert.equal(c.ok, true);
  assert.deepEqual(c.nouveaux, ['ZZTEST NOUVEAU', 'ZZTEST SUITE']);
});

test('réglage : en marche à 6 h par défaut', () => {
  assert.deepEqual(lireReglage(''), { actif: true, heure: 6 });
  assert.deepEqual(lireReglage('non 22'), { actif: false, heure: 22 });
  assert.deepEqual(lireReglage('0'), { actif: true, heure: 0 });
  assert.deepEqual(lireReglage('42'), { actif: true, heure: 6 });
});

const cab = urssafDb.createCabinet({ libelle: 'ZZTEST SYNCHRO', login: `zztest-synchro-${Date.now()}@cabinet.example`, password: 'x' });
const SIRETS = ['98700000100011', '98700000200019', '98700000300017', '98700000400015'];
const avantReglage = getSetting('synchro_auto', '');
after(() => {
  for (const s of SIRETS) {
    urssafDb.listeNoire.reintegrerParSiret(s);
    const c = urssafDb.getClientBySiret(s);
    if (c) urssafDb.deleteClient(c.id);
  }
  urssafDb.deleteCabinet(cab.id);
  setSetting('synchro_auto', avantReglage);
});

test('import : ajoute les nouveaux, garde les noms verrouillés, ne recrée pas un retiré, ne retire personne', async () => {
  const [connu, retire, nouveau, disparu] = SIRETS;
  const c = urssafDb.createClient({ nom: 'ZZTEST NOM DU CABINET', siret: connu, cabinet_id: cab.id });
  urssafDb.updateClient(c.id, { nom_verrouille: 1 });
  urssafDb.listeNoire.retirerClient(urssafDb.createClient({ nom: 'ZZTEST RETIRE', siret: retire, cabinet_id: cab.id }).id);
  urssafDb.createClient({ nom: 'ZZTEST DISPARU', siret: disparu, cabinet_id: cab.id });
  const lister = async () => [connu, retire, nouveau].map((siret) => ({ nom: `ZZTEST URSSAF ${siret}`, siret }));

  const r = await synchroniserUrssaf(cab.id, { lister });
  assert.deepEqual([r.total, r.crees, r.maj, r.liste_noire, r.incomplete], [3, 1, 1, 1, false]);
  assert.deepEqual(r.nouveaux, [`ZZTEST URSSAF ${nouveau}`]);
  assert.equal(urssafDb.getClientBySiret(connu).nom, 'ZZTEST NOM DU CABINET');
  assert.equal(urssafDb.getClientBySiret(retire) ?? null, null);
  assert.equal(urssafDb.getClientBySiret(nouveau).cabinet_id, cab.id, 'rattaché : la prochaine tournée le récupère');
  assert.ok(urssafDb.getClientBySiret(disparu));
  await assert.rejects(synchroniserUrssaf(cab.id, { lister: async () => Promise.reject(new Error('panne')) }), /panne/);
  assert.ok(![...enCours].some((k) => String(k).includes('sync')), 'verrou libéré après un échec');
});

test('réglage modifiable par un administrateur seulement', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { id: 1, role: req.headers['x-role'] };
    next();
  });
  installerPlanification(app);
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  const appel = (role, corps) =>
    fetch(`http://127.0.0.1:${srv.address().port}/api/synchro-auto`, {
      method: corps ? 'PUT' : 'GET',
      headers: { 'content-type': 'application/json', 'x-role': role },
      body: corps && JSON.stringify(corps),
    });
  try {
    assert.equal((await appel('membre', { actif: false })).status, 403);
    assert.equal((await appel('admin', { actif: true, heure: 25 })).status, 400);
    const r = await (await appel('admin', { actif: true, heure: 22 })).json();
    assert.deepEqual([r.actif, r.heure], [true, 22]);
    const coupe = await (await appel('admin', { actif: false })).json();
    assert.deepEqual([coupe.actif, coupe.heure], [false, 22], 'l’heure choisie est gardée');
    assert.equal((await appel('membre')).status, 200);
  } finally {
    srv.close();
  }
});
