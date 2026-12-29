// Deuxième essai automatique des échecs passagers (src/relance-auto.js) : un seul, une heure après,
// jamais ce qui pourrait faire bloquer un compte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creerRelanceAuto, estPassager, ATTENTE_MS } from '../src/relance-auto.js';

const DEBUT = Date.UTC(2026, 0, 5, 5, 0, 0);
const date = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const echec = (id, dernier_message, plus = {}) => ({ id, dernier_statut: 'echec', dernier_message, dernier_run: date(DEBUT + 60000), ...plus });

function banc(clients, { reglage = true } = {}) {
  const b = { t: DEBUT, encours: true, reglage, lances: [] };
  b.auto = creerRelanceAuto({
    actif: () => b.reglage,
    enCours: () => b.encours,
    lister: () => clients,
    lancer: (source, ids) => {
      b.lances.push([source, [...ids]]);
      return { started: true };
    },
    maintenant: () => b.t,
  });
  return b;
}

test('seuls les échecs passagers de cette tournée, une fois, une heure après sa fin', () => {
  const b = banc([
    echec(1, 'Site URSSAF indisponible'),
    echec(2, 'Timeout 30000ms exceeded'),
    echec(3, 'Site indisponible', { dernier_run: date(DEBUT - 86400000) }), // raté hier, pas visité cette nuit
    { id: 4, dernier_statut: 'succes', dernier_message: 'OK', dernier_run: date(DEBUT + 60000) },
  ]);
  b.auto.noter('urssaf');
  b.t += 30 * 60000;
  assert.deepEqual(b.auto.passer(), []); // tournée en cours
  b.encours = false;
  assert.deepEqual(b.auto.passer(), []); // elle vient de finir
  b.t += ATTENTE_MS - 1000;
  assert.deepEqual(b.auto.passer(), []);
  b.t += 1000;
  assert.deepEqual(b.auto.passer(), [{ source: 'urssaf', nb: 2 }]);
  b.t += 5 * ATTENTE_MS;
  b.auto.passer();
  assert.deepEqual(b.lances, [['urssaf', [1, 2]]]);
});

test('jamais un compte à risque', () => {
  for (const m of [
    'Mot de passe refusé',
    'Connexion cabinet refusee (identifiants cabinet ?) — URSSAF: service indisponible',
    'Compte CARMF bloqué par la caisse : délai dépassé',
    'Habilitation manquante',
    'Dossier introuvable',
    'Message inconnu',
    'Connexion CARMF non aboutie (aucun message d’erreur affiché)', // le site a pu refuser sans le dire
    'Messagerie identique a celle du client precedent (session URSSAF collante) — reconnexion necessaire.',
    '',
  ])
    assert.equal(estPassager(echec(1, m)), false, m);
  assert.equal(estPassager(echec(1, 'Messagerie URSSAF non atteinte (page vide)')), true);
  assert.equal(estPassager(echec(1, 'Deconnexion URSSAF a chaque tentative (3 essais) — client incomplet, a relancer plus tard.')), true);
  assert.equal(estPassager(echec(1, 'Deconnexion URSSAF, reconnexion impossible : Connexion cabinet refusee (identifiants cabinet ?)')), false);
  assert.equal(estPassager(echec(1, 'read ECONNRESET')), true);
  assert.equal(estPassager(echec(1, 'Site indisponible', { verrouille: true })), false);
  assert.equal(estPassager({ ...echec(1, 'Site indisponible'), dernier_statut: 'echec_mdp' }), false);
});

test('rien si le réglage est coupé, ni pour les organismes à captcha ou à code', () => {
  for (const [source, reglage] of [
    ['urssaf', false],
    ['impots', true],
    ['carcdsf', true],
    ['ir', true],
  ]) {
    const b = banc([echec(1, 'Site indisponible')], { reglage });
    b.encours = false;
    b.auto.noter(source);
    b.auto.passer();
    b.t += 2 * ATTENTE_MS;
    b.auto.passer();
    assert.deepEqual(b.lances, [], source);
  }
});
