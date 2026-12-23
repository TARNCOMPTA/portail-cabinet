// Parcours fonctionnel dans un vrai navigateur, sur le portail d'essai (serveur.sh neuf d'abord).
//   node .ui-audit/outils/flux.mjs [nom du dossier de captures]
// Chaque étape agit comme une personne (clics, clavier) et vérifie ce qui s'affiche. Les lancements
// de récupération sont INTERCEPTÉS : on vérifie ce que la page demande, rien ne part.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const BASE = `http://localhost:${process.env.UI_AUDIT_PORT || 3980}`;
const CAPTURES = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'captures', process.argv[2] || 'flux');
mkdirSync(CAPTURES, { recursive: true });
const nav = await chromium.launch({ executablePath: existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined });
const ctx = await nav.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
p.setDefaultTimeout(4000);
const erreurs = [];
const lances = [];
p.on('pageerror', (e) => erreurs.push(e.message));
p.on('dialog', (d) => {
  erreurs.push(`boîte native : ${d.message()}`);
  d.dismiss();
});
await ctx.route(/\/api\/.*(scrape|sync|habilitations|update\/apply|boite-codes\/test)/, (r) => {
  if (r.request().method() === 'GET') return r.continue();
  lances.push({ url: new URL(r.request().url()).pathname, corps: r.request().postDataJSON?.() });
  return r.fulfill({ json: { ok: true, total: 3, cabinets: 1, ignores: 0 } });
});

const vue = (nom) => p.screenshot({ path: resolve(CAPTURES, `${nom}.jpg`), type: 'jpeg', quality: 72 });
const aller = async (adresse) => {
  await p.evaluate((a) => (location.hash = a), adresse);
  await p.waitForTimeout(250);
};
// Pas de waitForFunction : la politique de sécurité du portail interdit eval().
const titre = async (motif) => {
  for (let i = 0; i < 80 && !motif.test(await p.title()); i++) await p.waitForTimeout(50);
  assert.match(await p.title(), motif);
};
const texte = (sel) => p.locator(sel).innerText();
const lignes = (table) => p.locator(`${table} tbody tr`);
const bulle = (motif) => p.locator('#toast', { hasText: motif }).waitFor();
const question = () => p.locator('dialog.fenetre-question[open]');
let ok = 0;
const ko = [];
async function etape(nom, fn) {
  try {
    await fn();
    ok++;
    console.log(`  ok  ${nom}`);
  } catch (e) {
    ko.push(nom);
    console.log(`  KO  ${nom}\n      ${String(e.message).split('\n').slice(0, 6).join('\n      ')}`);
    await vue(`ko-${ko.length}`);
    // Repartir d'une page propre : une fenêtre restée ouverte ferait échouer la suite.
    await p.reload();
    await titre(/\|/);
  }
}

await etape('connexion', async () => {
  await p.goto(`${BASE}/login.html`);
  await p.fill('input[type=email]', 'admin@test.local');
  await p.fill('input[type=password]', 'Admin-mdp-123');
  await p.keyboard.press('Enter');
  await titre(/^Tableau de bord/); // posé par app.js : la page répond aux clics
});

await etape('adresses, titres et bouton Précédent', async () => {
  await p.click('.nav-item[data-tab=documents]');
  await titre(/^Documents/);
  await p.click('.nav-item[data-tab=impots]');
  await p.click('#imp-onglet-historique');
  assert.equal(new URL(p.url()).hash, '#impots/historique');
  await p.reload();
  await p.locator('#imp-vue-historique').waitFor();
  await p.goBack();
  await p.locator('#tab-documents h1').waitFor();
});

await etape('Impôts : filtre par état, compteurs et recherche', async () => {
  await aller('impots');
  await p.click('#imp-vue-clients .segments [data-valeur=echec]');
  const n = Number(await texte('#imp-vue-clients .segments [data-valeur=echec] .compteur'));
  assert.equal(await lignes('#table-clients').count(), n);
  assert.equal(await p.locator('#table-clients .statut.ok').count(), 0);
  await p.fill('#clients-recherche', 'zzz');
  await p.locator('#clients-vide', { hasText: 'Aucun résultat' }).waitFor();
  await vue('vide');
  await p.click('#clients-vide button');
  assert.ok((await lignes('#table-clients').count()) > n);
});

await etape('Impôts : tri au clavier', async () => {
  await p.focus('th[data-sort=siret] button');
  await p.keyboard.press('Enter');
  assert.equal(await p.getAttribute('th[data-sort=siret]', 'aria-sort'), 'ascending');
  const s = await p.locator('#table-clients td.siret').allInnerTexts();
  assert.deepEqual(s, [...s].sort());
});

await etape('Impôts : sélection puis récupération (interceptée)', async () => {
  await p.locator('.row-check').nth(0).check();
  await p.locator('.row-check').nth(1).check();
  assert.match(await texte('#clients-selection-nb'), /^2 clients/);
  await vue('selection');
  await p.click('#btn-scrape-selection');
  await vue('question');
  await question().getByRole('button', { name: 'Annuler' }).click();
  assert.equal(lances.length, 0);
  await p.click('#btn-scrape-selection');
  await question().getByRole('button', { name: 'Récupérer' }).click();
  await bulle(/Récupération lancée/);
  assert.equal(lances.length, 1);
  assert.equal(lances[0].corps.ids.length, 2);
  await p.waitForTimeout(100);
  if (await p.locator('#btn-selection-vider').isVisible()) await p.click('#btn-selection-vider');
  // L'écran doit dire la même chose que la sélection, dans les deux sens.
  const cochees = () => p.locator('.row-check:checked').count();
  assert.equal(await cochees(), 0);
  const nb = await p.locator('.row-check').count();
  await p.locator('#check-all').check();
  await p.locator('.row-check').nth(0).uncheck();
  assert.equal(await cochees(), nb - 1);
  await p.locator('#check-all').check();
  assert.equal(await cochees(), nb);
  await p.click('#btn-selection-vider');
  assert.equal(await cochees(), 0);
});

await etape('Impôts : choix des documents à récupérer', async () => {
  await p.click('#btn-phases');
  await p.check('#chk-tva');
  await p.uncheck('#chk-tf');
  await vue('phases');
  await p.keyboard.press('Escape');
  assert.match(await texte('#phases-resume'), /CFE, messagerie, TVA/);
  await p.click('#btn-scrape-all');
  await question().getByRole('button', { name: 'Tout récupérer' }).click();
  await p.waitForTimeout(200);
  const corps = lances.at(-1).corps;
  assert.equal(JSON.stringify(corps).includes('tva'), true, JSON.stringify(corps));
});

await etape('Impôts : ajouter, modifier, supprimer, réintégrer', async () => {
  await p.click('[data-ouvrir=imp-ajout]');
  await vue('ajout-impots');
  await p.fill('#form-client [name=nom]', 'AAA ESSAI');
  await p.fill('#form-client [name=siret]', '123456782');
  await p.selectOption('#client-cabinet', { index: 1 });
  await p.click('#btn-submit');
  await p.fill('#clients-recherche', 'AAA');
  await p.locator('#table-clients td.nom', { hasText: 'AAA ESSAI' }).waitFor();
  const menu = p.locator('#table-clients .btn.icone').first();
  await menu.click();
  await vue('menu-ligne');
  await p.locator('.menu-actions:popover-open').getByText('Modifier').click();
  assert.equal(await p.inputValue('#form-client [name=nom]'), 'AAA ESSAI');
  await p.fill('#form-client [name=nom]', 'AAA RENOMMÉ');
  await p.click('#btn-submit');
  await p.locator('#table-clients td.nom', { hasText: 'AAA RENOMMÉ' }).waitFor();
  await menu.click();
  await p.locator('.menu-actions:popover-open').getByText('Retirer').click();
  await vue('question-retirer');
  await question().getByRole('button', { name: 'Retirer' }).click();
  await bulle(/Clients retirés/);
  await p.click('#imp-onglet-ln');
  await p.locator('#imp-ln-table', { hasText: 'AAA RENOMMÉ' }).waitFor();
  await vue('liste-noire');
  await p.locator('#imp-ln-table tr', { hasText: 'AAA RENOMMÉ' }).getByRole('button').click();
  await p.click('#imp-onglet-clients');
  await p.locator('#table-clients td.nom', { hasText: 'AAA RENOMMÉ' }).waitFor();
});

await etape('Caisse : mot de passe refusé, corriger', async () => {
  await aller('carpimko');
  await p.click('#cp-verrous button');
  await p.locator('#table-carpimko-clients').getByRole('button', { name: 'Corriger' }).first().click();
  assert.equal(await p.evaluate(() => document.activeElement.name), 'password');
  await vue('corriger');
  await p.keyboard.press('Escape');
  await p.click('#cp-vue-clients .segments [data-valeur=""]');
});

await etape('Caisse : ajouter puis importer', async () => {
  await p.click('[data-ouvrir=cp-ajout]');
  assert.equal(await p.inputValue('#form-carpimko [name=nom]'), '', 'le formulaire repart vide');
  await p.fill('#form-carpimko [name=nom]', 'AAB ESSAI');
  await p.fill('#form-carpimko [name=login]', '7654321');
  await p.fill('#form-carpimko [name=password]', 'secret-essai');
  await p.keyboard.press('Enter');
  await p.locator('#table-carpimko-clients', { hasText: 'AAB ESSAI' }).waitFor();
  await p.click('[data-ouvrir=cp-ajout]');
  await p.click('[data-ouvrir=cp-import]');
  assert.equal(await p.locator('#cp-ajout[open]').count(), 0);
  await p.fill('#cp-import textarea', 'nom;identifiant;motdepasse\nAAC IMPORT;7654322;x');
  await p.click('#cp-import-btn');
  await vue('import');
  await p.locator('#table-carpimko-clients', { hasText: 'AAC IMPORT' }).waitFor({ state: 'attached' });
  await p.keyboard.press('Escape');
});

await etape('URSSAF : ajouter, modifier, supprimer', async () => {
  await aller('urssaf');
  await p.click('[data-ouvrir=u-ajout]');
  await p.fill('#form-urssaf-client [name=nom]', 'AAD ESSAI');
  await p.fill('#form-urssaf-client [name=siret]', '12345678200010');
  await p.selectOption('#u-client-cabinet', { index: 1 });
  await vue('ajout-urssaf');
  await p.click('#u-submit');
  const l = p.locator('#table-urssaf-clients tr', { hasText: 'AAD ESSAI' });
  await l.waitFor();
  await l.locator('.btn.icone').click();
  await p.locator('.menu-actions:popover-open').getByText('Retirer').click();
  await question().getByRole('button', { name: 'Retirer' }).click();
  await bulle(/Clients retirés/);
  await l.waitFor({ state: 'detached' });
});

await etape('Documents : filtres et sélection', async () => {
  await aller('documents');
  await p.selectOption('#docs-filtre-source', 'urssaf');
  assert.equal(await p.locator('#docs-filtre-paiement').isHidden(), true);
  assert.deepEqual([...new Set(await p.locator('#table-docs tbody td:nth-child(4)').allInnerTexts())], ['URSSAF']);
  await p.locator('#table-docs tbody input').first().check();
  assert.match(await texte('#docs-selection-nb'), /^1 document/);
  await vue('documents-selection');
  await p.click('#docs-selection-vider');
});

await etape('Clients : fusionner puis séparer', async () => {
  await aller('par-client');
  await p.locator('.pc-check').nth(0).check();
  await p.locator('.pc-check').nth(1).check();
  await p.click('#pc-fusionner');
  await question().locator('input').fill('AAE FUSION');
  await vue('saisie');
  await p.keyboard.press('Enter');
  await p.locator('#table-par-client', { hasText: 'AAE FUSION' }).waitFor();
});

await etape('Impôts : documents d’un client dans sa fiche', async () => {
  await aller('impots');
  await p.fill('#clients-recherche', '');
  await p.locator('#table-clients td .lien').first().click();
  await p.locator('#fiche-client[open] #fiche-docs tbody tr').first().waitFor();
  assert.deepEqual([...new Set((await p.locator('#fiche-docs tbody td:nth-child(2)').allInnerTexts()).map((x) => x.split(' ')[0]))], ['Impôts']);
  await vue('fiche-impots');
  await p.keyboard.press('Escape');
});

const cause = (c) => p.locator(`.cause[data-cause="${c}"]`);
const ouvrirCause = async (c) => {
  if ((await cause(c).locator('.cause-nom').getAttribute('aria-expanded')) === 'false') await cause(c).locator('.cause-nom').click();
};
await etape('Tableau de bord : liste à traiter, corriger, réessayer', async () => {
  await aller('dashboard');
  const nombre = async (c) => ((await cause(c).count()) ? parseInt(await cause(c).locator('.cause-nom b').innerText(), 10) : 0);
  // La première cause (mots de passe) est ouverte d'office ; en ouvrir une autre la referme.
  assert.equal(await cause('mdp').locator('.cause-nom').getAttribute('aria-expanded'), 'true');
  const refuses = await nombre('mdp');
  const passagers = await nombre('relancer');
  await ouvrirCause('relancer');
  if (await p.locator('#dash-traiter-plus').isVisible()) await p.click('#dash-traiter-plus');
  assert.equal(await lignes('#dash-traiter-table').count(), passagers);
  assert.equal(await p.locator('#dash-traiter-table', { hasText: 'Mot de passe refusé' }).count(), 0);
  await vue('a-traiter-echecs');
  // Relance groupée : une sélection par organisme, jamais une rafale de récupérations unitaires.
  const debut = lances.length;
  await cause('relancer').locator('[data-lot]').click();
  await question().getByRole('button', { name: 'Lancer' }).click();
  await bulle(/récupérations? lancées?/);
  const lots = lances.slice(debut);
  assert.ok(lots.every((l) => /scrape-selection$/.test(l.url)));
  assert.equal(lots.flatMap((l) => l.corps.ids).length, passagers);

  await ouvrirCause('mdp');
  const corriger = () =>
    p
      .locator('#dash-traiter-table')
      .getByRole('button', { name: /^Corriger/ })
      .first()
      .click();
  await corriger();
  assert.equal(await p.evaluate(() => document.activeElement.name), 'password');
  const avant = lances.length;
  await vue('corriger-relancer');
  await p.locator('dialog[open]').getByRole('button', { name: 'Enregistrer et récupérer' }).click();
  assert.match(await p.locator('dialog[open] [name=password]').evaluate((c) => c.validationMessage), /Saisis le nouveau mot de passe/);
  await p.locator('dialog[open] .reveler').click();
  assert.equal(await p.getAttribute('dialog[open] [name=password]', 'type'), 'text');
  assert.equal(lances.length, avant); // jamais avec le mot de passe déjà refusé
  // Enregistrer une note ne lève pas la protection : le client reste à corriger.
  await p.fill('dialog[open] [name=notes]', 'à rappeler');
  await p.locator('dialog[open]').getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await bulle(/reste à corriger/);
  assert.equal(await nombre('mdp'), refuses);
  await corriger();
  await p.fill('dialog[open] [name=password]', 'nouveau-mdp');
  await p.locator('dialog[open]').getByRole('button', { name: 'Enregistrer et récupérer' }).click();
  await cause('relancer')
    .locator('b', { hasText: String(passagers + 1) })
    .waitFor();
  assert.match(lances[avant].url, /^\/api\/car\w+\/clients\/\d+\/scrape$/);
  await ouvrirCause('relancer');
  await vue('a-relancer');
  await p.locator('#dash-traiter-table .lien-ligne').first().click();
  await p.locator('#fiche-client[open]').waitFor();
  await p.keyboard.press('Escape');
  if (await p.locator('#dash-traiter-plus').isVisible()) await p.click('#dash-traiter-plus');
  await p
    .locator('#dash-traiter-table tr', { hasText: 'URSSAF' })
    .first()
    .getByRole('button', { name: /^Réessayer/ })
    .click();
  await bulle(/Récupération lancée/);
  assert.match(lances[avant + 1].url, /^\/api\/urssaf\/clients\/\d+\/scrape$/);
});

await etape('Dossier introuvable : même action partout', async () => {
  await aller('impots');
  const ligne = p.locator('#table-clients tbody tr', { hasText: 'Dossier introuvable' }).first();
  await ligne.getByRole('button', { name: /^Modifier/ }).waitFor();
  await ligne.scrollIntoViewIfNeeded();
  await p.waitForTimeout(150); // un défilement referme les menus : le laisser finir avant de cliquer
  await ligne.locator('.btn.icone').click();
  await p.locator('.menu-actions:popover-open').getByText('Réessayer quand même').waitFor();
  await p.keyboard.press('Escape');
  await ligne.locator('.row-actions > .btn.primary').click();
  await p.locator('#imp-ajout[open]').waitFor();
  await p.keyboard.press('Escape');
});

await etape('Documents, messages, quarantaine : le client ouvre sa fiche', async () => {
  for (const [page, lien] of [
    ['documents', '#table-docs tbody [data-fiche]'],
    ['quarantaine', '#table-quarantaine tbody [data-fiche]'],
    ['messages', '#msg-lecture-info [data-fiche]'],
  ]) {
    await aller(page);
    if (page === 'messages') await lignes('#table-messages').nth(1).click();
    const nom = await p.locator(lien).first().innerText();
    await p.locator(lien).first().click();
    await p.locator('#fiche-client[open]').waitFor();
    assert.equal(await texte('#fiche-titre'), nom);
    await p.keyboard.press('Escape');
  }
  await p.click('#msg-lecture [data-fermer]');
});

await etape('Fiche : modifier sans changer de page', async () => {
  await aller('par-client');
  await p.locator('#table-par-client .lien-ligne').nth(3).click();
  await p
    .locator('#fiche-organismes')
    .getByRole('button', { name: /^Modifier/ })
    .first()
    .click();
  await p.locator('dialog[open] input[name=nom]').last().waitFor();
  await vue('fiche-modifier');
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
});

await etape('Recherche globale au clavier, fiche client', async () => {
  await p.keyboard.press('/');
  await p.keyboard.type('acacia fab');
  await p.locator('#global-resultats [role=option]').first().waitFor();
  await vue('recherche');
  await p.keyboard.press('ArrowDown');
  await p.keyboard.press('ArrowUp');
  await p.keyboard.press('Enter');
  await p.locator('#fiche-client[open] #fiche-docs tbody tr').first().waitFor();
  assert.match(await texte('#fiche-titre'), /ACACIA/);
  await vue('fiche');
  await p.keyboard.press('Escape');
  await p.keyboard.press('Control+k');
  await p.keyboard.type('avis cfe');
  await p.keyboard.press('ArrowUp'); // dernière proposition : tous les documents
  await p.keyboard.press('Enter');
  await titre(/^Documents/);
  assert.equal(await p.inputValue('#search-docs'), 'avis cfe');
});

await etape('Clients : filtrer par état, trier', async () => {
  await aller('par-client');
  await p.click('#pc-filtre-etat + .segments [data-valeur=echec]');
  assert.deepEqual([...new Set((await p.locator('#table-par-client .statut').allInnerTexts()).map((x) => x.trim()))], ['En échec']);
  await p.click('#pc-filtre-etat + .segments [data-valeur=""]');
  await p.click('#table-par-client th[data-sort=nb_docs] button');
  const nb = (await p.locator('#table-par-client tbody td.num').allInnerTexts()).map((x) => parseInt(x, 10));
  assert.deepEqual(
    nb,
    [...nb].sort((a, b) => b - a),
  );
  await p.click('#table-par-client th[data-sort=nom] button');
});

await etape('Fiche fusionnée : séparer', async () => {
  await aller('par-client');
  await p.getByRole('button', { name: 'AAE FUSION' }).click();
  await p.click('#fiche-separer');
  await question().getByRole('button', { name: 'Séparer' }).click();
  await bulle(/séparées/);
  await p.locator('#table-par-client', { hasText: 'AAE FUSION' }).waitFor({ state: 'detached' });
});

await etape('Caisse : même tri que les Impôts', async () => {
  await aller('carpimko');
  await p.click('#table-carpimko-clients th[data-sort=nb_docs] button');
  assert.equal(await p.getAttribute('#table-carpimko-clients th[data-sort=nb_docs]', 'aria-sort'), 'descending');
  const nb = (await p.locator('#table-carpimko-clients tbody td.num').allInnerTexts()).map((x) => parseInt(x, 10));
  assert.deepEqual(
    nb,
    [...nb].sort((a, b) => b - a),
  );
});

await etape('Mon compte : mot de passe et clé d’accès dans leur fenêtre', async () => {
  await aller('parametres/moncompte');
  await p.click('[data-ouvrir=mdp-changer]');
  await p.fill('#form-moncompte [name=actuel]', 'saisie abandonnée');
  await p.locator('#mdp-changer [data-fermer]').last().click();
  await p.click('[data-ouvrir=mdp-changer]');
  assert.equal(await p.inputValue('#form-moncompte [name=actuel]'), '');
  await vue('mot-de-passe');
  await p.keyboard.press('Escape');
});

await etape('Récupération en cours (simulée) : suivie de partout', async () => {
  const source = (s, fait, total, courant) => ({ source: s, actif: true, fait, total, courant });
  const p1 = {
    ...source('urssaf', 12, 41, 'ESTEVE Denis'),
    demarre_le: new Date().toISOString(),
    actives: ['urssaf'],
    sources: { urssaf: source('urssaf', 12, 41, 'ESTEVE Denis') },
    resultats: [
      { ok: true, nom: 'ACACIA Denis', message: '2 documents' },
      { ok: false, nom: 'ACACIA Nadia', message: 'Le site a mis plus de 60 s à répondre' },
    ],
    logs: ['21:29:02 connexion au compte tiers déclarant', '21:29:14 ACACIA Denis : 2 documents'],
  };
  await p.route('**/api/progress', (r) => r.fulfill({ json: p1 }));
  await p.route('**/api/status', (r) => r.fulfill({ json: { enCours: ['urssaf'], saisie: false } }));
  await aller('documents');
  await p.locator('#avancement:not([hidden])').waitFor({ timeout: 8000 });
  assert.match(await texte('#avancement'), /URSSAF[\s\S]*12 \/ 41/);
  await vue('avancement');
  await p.click('#avancement');
  await p.locator('#panel-progress:not([hidden])').waitFor();
  assert.ok(await p.locator('#avancement').isHidden());
  await vue('avancement-detail');
  await p.unroute('**/api/progress');
  await p.unroute('**/api/status');
  await aller('documents');
  await p.locator('#avancement').waitFor({ state: 'hidden', timeout: 8000 });
});

await etape('Fin de récupération : l’échec disparaît du tableau de bord', async () => {
  await aller('dashboard');
  const reponse = await (await p.request.get(`${BASE}/api/carmf/clients`)).json();
  const c = reponse.find((x) => x.dernier_statut === 'echec');
  const ligne = p.locator('#dash-traiter-table tr', { hasText: c.login });
  for (const k of ['relancer', 'introuvable', 'voir']) {
    if ((await ligne.count()) || !(await cause(k).count())) continue;
    await ouvrirCause(k);
    if (!(await ligne.count()) && (await p.locator('#dash-traiter-plus').isVisible())) await p.click('#dash-traiter-plus');
  }
  assert.equal(await ligne.count(), 1);
  let actif = true;
  await p.route('**/api/status', (r) => r.fulfill({ json: { enCours: actif ? [`carmf:${c.id}`] : [], saisie: false } }));
  await p.waitForResponse(/api\/status/, { timeout: 6000 });
  Object.assign(c, { dernier_statut: 'succes', dernier_message: '' });
  await p.route('**/api/carmf/clients', (r) => r.fulfill({ json: reponse }));
  // Dernière relecture manquée par la sonde des listes : c'est la fin de tournée qui doit rattraper.
  actif = false;
  await ligne.waitFor({ state: 'detached', timeout: 6000 });
  await p.unroute('**/api/status');
  await p.unroute('**/api/carmf/clients');
});

await etape('Captcha pendant qu’une fiche est ouverte', async () => {
  await aller('par-client');
  await p.locator('#table-par-client .lien-ligne').nth(3).click();
  await p.locator('#fiche-client[open]').waitFor();
  let actif = true;
  await p.route('**/api/status', (r) => r.fulfill({ json: { enCours: ['impots:1'], saisie: actif } }));
  await p.route('**/api/captcha', (r) =>
    r.fulfill({ json: actif ? { actif: true, titre: 'Code reçu par e-mail', message: 'Recopie-le.' } : { actif: false } }),
  );
  await p.locator('#panel-captcha:not([hidden])').waitFor({ timeout: 9000 });
  assert.equal(await p.locator('#fiche-client[open]').count(), 0);
  assert.equal(await p.evaluate(() => document.activeElement.id), 'captcha-code');
  await vue('captcha');
  actif = false;
  await p.locator('#panel-captcha').waitFor({ state: 'hidden', timeout: 9000 });
  await p.unroute('**/api/status');
  await p.unroute('**/api/captcha');
});

await etape('Messages : lire, enchaîner, refermer', async () => {
  await aller('messages');
  assert.equal(await lignes('#table-messages').count(), 25);
  await lignes('#table-messages').nth(1).click();
  await p.locator('#msg-lecture[open] #msg-lecture-corps').waitFor();
  const premier = await texte('#msg-lecture-info');
  await lignes('#table-messages').nth(4).click();
  await p.waitForTimeout(150);
  assert.notEqual(await texte('#msg-lecture-info'), premier);
  assert.equal(await p.locator('#table-messages tr.ouverte').count(), 1);
  await vue('message');
  await p.click('#msg-lecture [data-fermer]');
  await p.locator('#table-messages tr.ouverte').waitFor({ state: 'detached' });
  await p.fill('#msg-search', 'zzzz');
  await p.locator('#msg-vide [data-effacer-filtres]').click();
  assert.equal(await lignes('#table-messages').count(), 25);
});

await etape('Quarantaine : filtrer, supprimer après confirmation, doublons', async () => {
  await aller('quarantaine');
  const n = await lignes('#table-quarantaine').count();
  await lignes('#table-quarantaine')
    .first()
    .getByRole('button', { name: /^Supprimer/ })
    .click();
  await vue('quarantaine-suppression');
  await question().getByRole('button', { name: 'Supprimer' }).click();
  await p.waitForTimeout(400);
  assert.equal(await lignes('#table-quarantaine').count(), n - 1);
  await p.click('[popovertarget=menu-quarantaine]');
  await vue('quarantaine-menu');
  assert.ok(await p.locator('#q-vider').isVisible());
  await p.keyboard.press('Escape');
  await p.click('#q-onglet-doublons');
  await p.click('#q-doublons-chercher');
  await p.waitForTimeout(300);
  assert.match(await texte('#q-doublons-etat'), /copie|Aucun document/);
  await vue('doublons');
});

await etape('Paramètres : horaires', async () => {
  await aller('parametres/planif');
  await lignes('#table-planif').first().waitFor();
  const n = await lignes('#table-planif').count();
  assert.ok(await p.locator('#planif-aucune').isVisible());
  await p.click('#planif-ajouter');
  assert.equal(await lignes('#table-planif').count(), n + 1);
  assert.match(await lignes('#table-planif').last().locator('.planif-suite').innerText(), /à 2/);
  await p.click('#planif-save');
  await bulle(/Planification enregistrée/);
  assert.ok(await p.locator('#planif-save').isDisabled());
  await aller('dashboard');
  await p.locator('#tab-dashboard', { hasText: /à 2/ }).waitFor();
});

await etape('Historiques et QR code, chargés à la demande', async () => {
  for (const o of ['impots', 'urssaf', 'carpimko']) {
    await aller(`${o}/historique`);
    await p.locator(`#hist-${o} .hist-session`).first().waitFor();
  }
  await aller('parametres/moncompte');
  await p.fill('#form-da-preparer [name=actuel]', 'Admin-mdp-123');
  await p.click('#form-da-preparer [type=submit]');
  await p.locator('#da-qr svg').waitFor();
  await p.click('#da-annuler');
});

await etape('Paramètres : comptes et équipe', async () => {
  await aller('parametres');
  await p.click('[data-ouvrir=cab-ajout]');
  await vue('compte-ajout');
  await p.locator('#cab-ajout').getByRole('button', { name: 'Annuler' }).click();
  await p.locator('#table-cabinets .btn.icone').first().click();
  await p.locator('.menu-actions:popover-open').getByRole('button', { name: 'Modifier' }).click();
  assert.match(await texte('#cab-ajout-titre'), /Modifier/);
  await p.fill('#form-cabinet [name=libelle]', 'Compte renommé');
  await p.click('#cab-submit');
  await p.locator('#table-cabinets', { hasText: 'Compte renommé' }).waitFor();
  await p.click('[data-ouvrir=cab-ajout]');
  assert.equal(await p.inputValue('#form-cabinet [name=login]'), '');
  await p.keyboard.press('Escape');
  await aller('parametres/users');
  await p.click('[data-ouvrir=user-ajout]');
  await p.fill('#form-user [name=email]', 'essai@test.local');
  await p.fill('#form-user [name=nom]', 'Essai UN');
  await p.fill('#form-user [name=password]', 'Essai-mdp-123');
  await p.locator('#form-user [type=submit]').click();
  const ligne = p.locator('#table-users tr', { hasText: 'Essai UN' });
  await ligne.locator('.btn.icone').click();
  await vue('equipe-menu');
  await p.locator('.menu-actions:popover-open').getByRole('button', { name: "Couper l'accès" }).click();
  await p.locator('#table-users tr', { hasText: 'Accès coupé' }).waitFor();
  await aller('parametres/acces');
  await p.click('[data-ouvrir=cle-ajout]');
  await p.fill('#form-cle [name=nom]', 'Essai');
  await p.locator('#form-cle [type=submit]').click();
  await p.locator('#acces-secret').waitFor();
  assert.ok((await p.locator('#acces-secret').boundingBox()).y < 800, 'la clé créée doit être visible');
  await vue('cle-creee');
});

await etape('rien n’est parti, aucune erreur', async () => {
  assert.deepEqual(erreurs, []);
  assert.ok(lances.every((l) => /scrape/.test(l.url)));
});

// Téléphone : menu, fenêtres et fiche, à regarder autant qu'à vérifier.
const tel = await nav.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
const q = await tel.newPage();
q.setDefaultTimeout(4000);
q.on('pageerror', (e) => erreurs.push(e.message));
const vueTel = (nom) => q.screenshot({ path: resolve(CAPTURES, `tel-${nom}.jpg`), type: 'jpeg', quality: 72 });
await etape('Téléphone : menu, fiche, formulaire', async () => {
  await q.goto(`${BASE}/#carpimko`);
  await q.waitForTimeout(700);
  await q.tap('#btn-menu');
  await q.waitForTimeout(300);
  await vueTel('menu');
  await q.tap('.nav-item[data-tab=par-client]');
  await q.waitForTimeout(300);
  assert.equal(await q.evaluate(() => document.body.classList.contains('nav-open')), false);
  await q.locator('#table-par-client .lien-ligne').nth(3).tap();
  await q.waitForTimeout(400);
  await vueTel('fiche');
  await q.tap('#fiche-client [data-fermer]');
  await q.goto(`${BASE}/#carpimko`);
  await q.tap('[data-ouvrir=cp-ajout]');
  await vueTel('ajout');
  await q.keyboard.press('Escape');
  await q.locator('#table-carpimko-clients .btn.icone').first().tap();
  await vueTel('menu-ligne');
  const large = await q.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(large <= 390, `page large de ${large}px`);
});
await etape('Téléphone : filtres repliés, tri', async () => {
  await q.goto(`${BASE}/#impots`);
  await q.locator('#table-clients tbody tr').first().waitFor();
  assert.ok(await q.locator('#clients-filtre-cabinet').isHidden());
  await q.locator('#imp-vue-clients .filtres').tap();
  await q.selectOption('#clients-filtre-cabinet', { index: 1 });
  assert.equal(await q.locator('#imp-vue-clients .filtres').innerText(), 'Filtres (1)');
  await q.selectOption('#imp-vue-clients .choix-tri', 'nb_docs');
  await vueTel('filtres');
  const nb = (await q.locator('#table-clients tbody td.num').allInnerTexts()).map((x) => parseInt(x, 10));
  assert.deepEqual(
    nb,
    [...nb].sort((a, b) => b - a),
  );
});
await nav.close();
console.log(`${ok} étapes réussies, ${ko.length} en échec`);
process.exit(ko.length ? 1 : 0);
