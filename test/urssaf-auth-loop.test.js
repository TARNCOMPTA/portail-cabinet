// Test de la detection d'une « deconnexion » URSSAF (src/scraper-urssaf.js) : au lieu du
// tableau de bord, la SSO renvoie vers login.urssaf.fr/api/oauth/v1/providerLogin
// (reboucle qu'un rechargement ne resout pas ; un retour sur tdbec/accueil, si).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { surDemandeAuthentification } from '../src/scraper-urssaf.js';

test('surDemandeAuthentification : detecte le rebouclage vers une nouvelle demande OAuth', () => {
  assert.equal(
    surDemandeAuthentification(
      'https://login.urssaf.fr/api/oauth/v1/providerLogin?requestOrigin=response_type%3Dcode%26client_id%3DTDBEC-FE&redirect_uri=https%3A%2F%2Ftdbec.urssaf.fr%2Fcallback',
    ),
    true,
  );
});

test('surDemandeAuthentification : ne declenche pas sur le tableau de bord ou la connexion initiale', () => {
  assert.equal(surDemandeAuthentification('https://tdbec.urssaf.fr/accueil'), false);
  assert.equal(surDemandeAuthentification('https://www.urssaf.fr/accueil/se-connecter.html'), false);
  assert.equal(surDemandeAuthentification(''), false);
  assert.equal(surDemandeAuthentification(undefined), false);
});

test('surSitePublic : session perdue renvoyée vers le site public, pas le tableau de bord', async () => {
  const { surSitePublic } = await import('../src/scraper-urssaf.js');
  // Cas réel (audit du 02/12/2026) : tdbec/accueil -> page publique, recherche bloquée 60 s.
  assert.equal(surSitePublic('https://www.urssaf.fr/accueil/creer-votre-espace-en-ligne.html'), true);
  assert.equal(surSitePublic('https://tdbec.urssaf.fr/accueil'), false);
  assert.equal(surSitePublic('https://mon.urssaf.fr/'), false);
  assert.equal(surSitePublic('https://dcl.urssaf.fr/messagerie/Rico.action'), false);
  assert.equal(surSitePublic('https://login.urssaf.fr/api/oauth/v1/providerLogin'), false);
  assert.equal(surSitePublic(undefined), false);
});

test('ligneDeCompte : un encart de services n’est pas un compte', async () => {
  const { ligneDeCompte } = await import('../src/scraper-urssaf.js');
  // Encart réellement compté à tort comme « compte affiché » (22 clients, audit du 02/12/2026).
  assert.equal(ligneDeCompte("Découvrir toutes les modalités d'utilisationPour qui ? Expert-comptable Comptable Gestionnaire de paie Accéder"), false);
  assert.equal(ligneDeCompte('Accéder'), false);
  assert.equal(ligneDeCompte('SARL EXEMPLE 12345678900011 Accéder'), true);
  assert.equal(ligneDeCompte('SARL EXEMPLE SIREN 123 456 789 Accéder'), true);
  assert.equal(ligneDeCompte('MME DUPONT GQ00000000000Z01 Accéder'), true);
});
