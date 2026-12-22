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
  await p.locator('.menu-actions:popover-open').getByText('Supprimer').click();
  await vue('question-danger');
  await question().getByRole('button', { name: 'Supprimer' }).click();
  await bulle(/liste noire/);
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
  await p.click('[data-ouvrir=cp-import]');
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
  await p.locator('.menu-actions:popover-open').getByText('Supprimer').click();
  await question().getByRole('button', { name: 'Supprimer' }).click();
  await bulle(/liste noire/);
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

await etape('fenêtre des documents d’un client', async () => {
  await aller('impots');
  await p.fill('#clients-recherche', '');
  await p.locator('#table-clients td .lien').first().click();
  await p.locator('#dialog-docs[open]').waitFor();
  await p.waitForTimeout(200);
  await vue('fenetre-documents');
  await p.keyboard.press('Escape');
});

await etape('Tableau de bord : liste à traiter, corriger, réessayer', async () => {
  await aller('dashboard');
  const nb = Number(await texte('#dash-traiter-nb'));
  await p.click('#dash-traiter-plus');
  assert.equal(await lignes('#dash-traiter-table').count(), nb);
  await p
    .locator('#dash-traiter-table')
    .getByRole('button', { name: /^Corriger/ })
    .first()
    .click();
  assert.equal(await p.evaluate(() => document.activeElement.name), 'password');
  await p.keyboard.press('Escape');
  const avant = lances.length;
  await p
    .locator('#dash-traiter-table tr', { hasText: 'URSSAF' })
    .first()
    .getByRole('button', { name: /^Réessayer/ })
    .click();
  await bulle(/Récupération lancée/);
  assert.match(lances[avant].url, /^\/api\/urssaf\/clients\/\d+\/scrape$/);
  await p.click('#dash-traiter-plus');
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

await etape('Fiche fusionnée : séparer', async () => {
  await aller('par-client');
  await p.getByRole('button', { name: 'AAE FUSION' }).click();
  await p.click('#fiche-separer');
  await question().getByRole('button', { name: 'Séparer' }).click();
  await bulle(/séparées/);
  await p.locator('#table-par-client', { hasText: 'AAE FUSION' }).waitFor({ state: 'detached' });
});

await etape('Paramètres : planification et collaborateurs', async () => {
  await aller('parametres/planif');
  const n = await lignes('#table-planif').count();
  await p.click('#planif-ajouter');
  assert.equal(await lignes('#table-planif').count(), n + 1);
  await aller('parametres/users');
  await p.locator('#table-users tbody tr').first().waitFor();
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
await nav.close();
console.log(`${ok} étapes réussies, ${ko.length} en échec`);
process.exit(ko.length ? 1 : 0);
