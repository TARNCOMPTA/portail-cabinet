// Mot de passe du COMPTE URSSAF refusé : tous ses clients sont verrouillés, et le redeviennent
// « à relancer » dès que le compte est réellement corrigé.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import db, * as urssaf from '../src/urssaf-db.js';

const cab = urssaf.createCabinet({ libelle: 'Essai', login: 'compte-corrige@cabinet.example', password: 'ancien' });
const c = urssaf.createClient({ nom: 'EXEMPLE Alice', siret: '99999999900017', cabinet_id: cab.id });
after(() => {
  urssaf.deleteClient(c.id);
  urssaf.deleteCabinet(cab.id);
});
const lu = () => urssaf.listClients().find((x) => x.id === c.id);

test('le verrou ne tombe que si l’accès change', () => {
  assert.equal('verrouille' in lu(), false);
  urssaf.addRun(c.id, { statut: 'echec_mdp', message: 'Connexion refusée', nb_docs: 0 });
  db.prepare("UPDATE runs SET lance_le = datetime('now', '-1 hour') WHERE client_id = ?").run(c.id);
  assert.equal(lu().verrouille, true);
  urssaf.updateCabinet(cab.id, { libelle: 'Autre nom' });
  urssaf.updateCabinet(cab.id, { password: 'ancien' });
  assert.equal(lu().verrouille, true);
  urssaf.updateCabinet(cab.id, { password: 'nouveau' });
  assert.equal(lu().verrouille, false);
  assert.equal('acces_cabinet' in lu(), false);
});
