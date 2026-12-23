// Tests de la reprise des récupérations interrompues (src/reprise.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phasesCouvertes } from '../src/passage-impots.js';
import { filtrerReprise, REPRISE_HEURES, creerDisjoncteur, ECHECS_CONSECUTIFS_MAX } from '../src/reprise.js';

// dernier_run au format SQLite (UTC) : « AAAA-MM-JJ HH:MM:SS ».
const ilYa = (heures) => new Date(Date.now() - heures * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');

test('filtrerReprise : saute les succès récents, garde le reste', () => {
  const clients = [
    { id: 1, nom: 'Jamais récupéré' },
    { id: 2, nom: 'Succès récent', dernier_statut: 'succes', dernier_run: ilYa(1) },
    { id: 3, nom: 'Succès ancien', dernier_statut: 'succes', dernier_run: ilYa(REPRISE_HEURES + 5) },
    { id: 4, nom: 'Échec récent', dernier_statut: 'echec', dernier_run: ilYa(1) },
  ];
  const { aFaire, ignores } = filtrerReprise(clients);
  assert.deepEqual(aFaire.map((c) => c.id).sort(), [1, 3, 4], 'seul le succès récent est sauté');
  assert.equal(ignores, 1);
});

test('filtrerReprise : jamais récupérés en premier, puis du plus ancien au plus récent', () => {
  const clients = [
    { id: 1, dernier_statut: 'echec', dernier_run: ilYa(2) },
    { id: 2 },
    { id: 3, dernier_statut: 'succes', dernier_run: ilYa(REPRISE_HEURES + 10) },
  ];
  const { aFaire } = filtrerReprise(clients);
  assert.deepEqual(
    aFaire.map((c) => c.id),
    [2, 3, 1],
  );
});

test('filtrerReprise : les clients coupés par une session expirée passent en premier, pas les dossiers introuvables', () => {
  const clients = [
    { id: 1, dernier_statut: 'succes', dernier_run: ilYa(REPRISE_HEURES + 10) },
    { id: 2, dernier_statut: 'echec', dernier_run: ilYa(1), dernier_message: 'avis : dossier introuvable dans l’espace professionnel' },
    { id: 3, dernier_statut: 'echec', dernier_run: ilYa(1), dernier_message: 'Session impôts expirée (pas de nouvelle connexion) : à refaire' },
    { id: 4 },
    { id: 5, dernier_statut: 'echec', dernier_run: ilYa(3), dernier_message: 'page.waitForTimeout: Target page, context or browser has been closed' },
    { id: 6, dernier_statut: 'echec', dernier_run: ilYa(1), dernier_message: 'Série de 10+ dossiers sans accès aux avis (session suspecte) : à refaire' },
  ];
  const { aFaire } = filtrerReprise(clients);
  assert.deepEqual(
    aFaire.map((c) => c.id),
    [5, 3, 4, 1, 2, 6],
  );
});

test('filtrerReprise : un succès récent qui ne couvre pas la demande n’est pas sauté', () => {
  const clients = [
    { id: 1, dernier_statut: 'succes', dernier_run: ilYa(1), dernier_phases: 'messagerie' },
    { id: 2, dernier_statut: 'succes', dernier_run: ilYa(1), dernier_phases: 'cfe,tf,messagerie' },
    { id: 3, dernier_statut: 'succes', dernier_run: ilYa(1), dernier_phases: null }, // d'avant la migration
  ];
  const demande = (phases) => filtrerReprise(clients, (c) => phasesCouvertes(c.dernier_phases, phases));
  assert.deepEqual(
    demande({ cfe: true, tf: true, messagerie: true }).aFaire.map((c) => c.id),
    [1],
  );
  assert.equal(demande({ messagerie: true }).ignores, 0, 'tout est couvert : relance volontaire, on refait tout');
});

test('filtrerReprise : si tout a été récupéré récemment, on refait tout', () => {
  const clients = [
    { id: 1, dernier_statut: 'succes', dernier_run: ilYa(1) },
    { id: 2, dernier_statut: 'succes', dernier_run: ilYa(2) },
  ];
  const { aFaire, ignores } = filtrerReprise(clients);
  assert.equal(aFaire.length, 2);
  assert.equal(ignores, 0);
});

test('filtrerReprise : liste vide', () => {
  const { aFaire, ignores } = filtrerReprise([]);
  assert.deepEqual(aFaire, []);
  assert.equal(ignores, 0);
});

test('disjoncteur : se déclenche après N échecs consécutifs', () => {
  const d = creerDisjoncteur();
  for (let i = 0; i < ECHECS_CONSECUTIFS_MAX - 1; i++) d.noter(false);
  assert.equal(d.declenche(), false, 'pas encore au seuil');
  d.noter(false);
  assert.equal(d.declenche(), true, 'seuil atteint');
});

test('disjoncteur : un succès remet le compteur à zéro', () => {
  const d = creerDisjoncteur(3);
  d.noter(false);
  d.noter(false);
  d.noter(true);
  d.noter(false);
  d.noter(false);
  assert.equal(d.declenche(), false, 'la série a été interrompue par un succès');
  d.noter(false);
  assert.equal(d.declenche(), true);
});
