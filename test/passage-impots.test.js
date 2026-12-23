// Passages impôts partiels (src/passage-impots.js) : le succès d'une « messagerie seule »
// effaçait l'échec des avis, et le client passait « à jour » sans avoir été relu.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cumulerPassage } from '../src/passage-impots.js';
import { addRun, createClient, deleteClient, dernierRun, listClients } from '../src/db.js';

const TOUT = { cfe: true, tf: true, messagerie: true };
const MESSAGERIE = { cfe: false, tf: false, messagerie: true };
const AVIS = { cfe: true, tf: true, messagerie: false };
const ok = { statut: 'succes', message: 'messagerie : sans habilitation messagerie recupere(s)', nb_docs: 0 };
const EXPIRE = 'Session impôts expirée (pas de nouvelle connexion) : à refaire';

test('messagerie seule réussie après un échec des avis : le client reste en échec, avec la cause d’origine', () => {
  const r = cumulerPassage({ statut: 'echec', message: EXPIRE }, MESSAGERIE, { ...ok, nb_docs: 2 });
  assert.equal(r.statut, 'echec');
  assert.equal(r.nb_docs, 2);
  assert.equal(r.phases, 'cfe,tf');
  assert.equal(r.message, `${EXPIRE} — toujours à refaire : avis CFE, taxe foncière (dernier passage partiel : 2 nouveau(x) document(s))`);
  // Répété : le message ne s'allonge pas.
  assert.equal(cumulerPassage(r, MESSAGERIE, { ...ok, nb_docs: 2 }).message, r.message);
});

test('les parties manquantes refaites une à une, ou un passage complet : le client redevient à jour', () => {
  const apresMessagerie = cumulerPassage({ statut: 'echec', message: EXPIRE }, MESSAGERIE, ok);
  assert.deepEqual(cumulerPassage(apresMessagerie, AVIS, ok), { ...ok, phases: 'cfe,tf' });
  assert.deepEqual(cumulerPassage(apresMessagerie, TOUT, ok), { ...ok, phases: 'cfe,tf,messagerie' });
});

test('sans échec précédent : un passage partiel réussi est un succès', () => {
  assert.equal(cumulerPassage(undefined, MESSAGERIE, ok).statut, 'succes');
  assert.equal(cumulerPassage({ statut: 'succes' }, MESSAGERIE, ok).statut, 'succes');
});

test('échec de la seule messagerie : la refaire suffit, mais n’efface pas un échec plus ancien des avis', () => {
  const echec = { statut: 'echec', message: 'dossier introuvable (messagerie)', nb_docs: 0 };
  const seul = cumulerPassage({ statut: 'succes' }, MESSAGERIE, echec);
  assert.equal(seul.phases, 'messagerie');
  assert.equal(cumulerPassage(seul, MESSAGERIE, ok).statut, 'succes');
  const double = cumulerPassage({ statut: 'echec', message: EXPIRE }, MESSAGERIE, echec);
  assert.equal(double.phases, 'cfe,tf,messagerie');
  assert.equal(cumulerPassage(double, MESSAGERIE, ok).statut, 'echec');
});

test('enregistré et relu en base', () => {
  const c = createClient({ nom: 'ZZTEST PASSAGE', siret: '911111127' });
  after(() => deleteClient(c.id));
  addRun(c.id, { statut: 'echec', message: EXPIRE });
  addRun(c.id, cumulerPassage(dernierRun(c.id), MESSAGERIE, ok));
  const lu = listClients().find((x) => x.id === c.id);
  assert.equal(lu.dernier_statut, 'echec');
  assert.equal(lu.dernier_phases, 'cfe,tf');
});
