// Recuperation URSSAF (src/scraper-urssaf.js) face aux deux cas de l'audit du 02/12/2026,
// contre un FAUX tableau de bord : les URL URSSAF sont INTERCEPTEES (route du contexte),
// aucun acces au vrai site.
//  - session cabinet PERDUE : tdbec renvoie vers le site public
//    (www.urssaf.fr/accueil/creer-votre-espace-en-ligne.html). Le robot attendait 60 s le
//    champ de recherche puis mettait le client en echec, sans reprise ;
//  - recherche sans resultat : les encarts de services du tableau de bord (« Decouvrir
//    toutes les modalites d'utilisation… Acceder ») etaient comptes comme des comptes
//    (« 2 compte(s) affiche(s), aucun ne correspond »), ce qui faisait accuser le robot.
// Chromium headless (skip si indisponible). Base data/urssaf.db : client de test cree
// puis supprime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const exe = () => (process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const html = (corps) => ({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${corps}</body></html>` });
const PUBLIC = 'https://www.urssaf.fr/accueil/creer-votre-espace-en-ligne.html';
// Encart de services du tableau de bord, visible quand la recherche ne renvoie rien.
const ENCART =
  '<div class="carte"><p>Découvrir toutes les modalités d’utilisation</p><p>Pour qui ? Expert-comptable Comptable Gestionnaire de paie</p><a href="#">Accéder</a></div>';
const AUTRE_COMPTE = { nom: 'ZZTEST AUTRE COMPTE', siret: '99988877700011' };

let browser;
let navigateurOk = true;
let urssaf;
let attendreTableauBord;
let recupererAppelsClient;
let client;
let tmp;

before(async () => {
  urssaf = await import('../src/urssaf-db.js');
  ({ attendreTableauBord, recupererAppelsClient } = await import('../src/scraper-urssaf.js'));
  client = urssaf.createClient({ nom: 'ZZTEST SESSION PERDUE', siret: '12312312300011' });
  tmp = mkdtempSync(resolve(tmpdir(), 'urssaf-session-'));
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, ...exe() });
  } catch {
    navigateurOk = false;
  }
});
after(async () => {
  await browser?.close();
  if (client) urssaf.deleteClient(client.id);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

// Faux URSSAF. `accueil(n)` renvoie le contenu de la n-ieme visite de tdbec/accueil :
// 'public' = session perdue (renvoi vers le site public apres chargement), sinon le corps.
async function fauxUrssaf(accueil) {
  const context = await browser.newContext();
  const visites = { accueil: 0 };
  await context.route(/urssaf\.fr/, (r) => {
    const u = new URL(r.request().url());
    if (u.hostname === 'www.urssaf.fr') return r.fulfill(html('<h1>Créer votre espace en ligne</h1><input id="search" placeholder="Rechercher sur le site">'));
    if (u.hostname === 'tdbec.urssaf.fr' && u.pathname === '/accueil') {
      const corps = accueil(++visites.accueil);
      if (corps === 'public') return r.fulfill(html(`<p>Chargement…</p><script>setTimeout(() => (location.href = ${JSON.stringify(PUBLIC)}), 200)</script>`));
      return r.fulfill(html(corps));
    }
    return r.fulfill({ status: 404, body: '' });
  });
  const page = await context.newPage();
  return { context, page, visites };
}
// Tableau de bord : encart de services + recherche ; Entree n'affiche que les comptes
// dont le SIRET ou le nom correspond (ici, jamais le client de test).
const tableauDeBord = (comptes = []) => `<input id="recherche">${ENCART}<div id="res"></div><script>
  const comptes = ${JSON.stringify(comptes)};
  document.getElementById('recherche').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const v = e.target.value.trim();
    document.getElementById('res').innerHTML = comptes
      .filter((c) => (v.replace(/\\D/g, '') && c.siret.includes(v.replace(/\\D/g, ''))) || c.nom.toLowerCase() === v.toLowerCase() || v === '*')
      .map((c) => '<div class="ligne"><span>' + c.nom + ' ' + c.siret + '</span> <a href="#">Accéder</a></div>')
      .join('');
  });
</script>`;
const dernierRun = () => urssaf.listRuns(50).find((r) => r.client_id === client.id);
const nbRuns = () => urssaf.listRuns(500).filter((r) => r.client_id === client.id).length;

test('attendreTableauBord : renvoyé vers le site public, un retour sur tdbec suffit si la session vit', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { context, page, visites } = await fauxUrssaf(() => tableauDeBord());
  try {
    await page.goto(PUBLIC);
    const journal = [];
    const t0 = Date.now();
    assert.equal(await attendreTableauBord(page, (m) => journal.push(m)), true, journal.join(' | '));
    assert.equal(visites.accueil, 1);
    assert.ok(Date.now() - t0 < 8000, 'pas d’attente de 12 s sur la page publique');
  } finally {
    await context.close();
  }
});

test('attendreTableauBord : session perdue (tdbec renvoie toujours vers le site public) -> abandon rapide', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { context, page, visites } = await fauxUrssaf(() => 'public');
  try {
    await page.goto(PUBLIC);
    const journal = [];
    const t0 = Date.now();
    assert.equal(await attendreTableauBord(page, (m) => journal.push(m)), false);
    assert.equal(visites.accueil, 1, 'un seul retour sur tdbec, pas 4 rafraîchissements d’une page publique');
    assert.ok(
      journal.some((m) => /session cabinet perdue/.test(m)),
      journal.join(' | '),
    );
    assert.ok(Date.now() - t0 < 10000, `abandon rapide (${Date.now() - t0} ms)`);
  } finally {
    await context.close();
  }
});

test('session perdue pendant la recherche : client repris (bloque), pas mis en échec', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  // 1re visite : tableau de bord SANS champ de recherche (chargement), puis renvoi vers le
  // site public, comme dans le journal réel (tdbec/accueil -> creer-votre-espace-en-ligne).
  const { context, page } = await fauxUrssaf(() => 'public');
  page.setDefaultTimeout(3000); // le vrai robot attend 60 s
  try {
    const avant = nbRuns();
    await page.goto('https://tdbec.urssaf.fr/accueil');
    const journal = [];
    const r = await recupererAppelsClient(context, page, client, { baseFolder: tmp, navTimeout: 3000, log: (m) => journal.push(m) });
    assert.equal(r.bloque, true, journal.join('\n'));
    assert.equal(nbRuns(), avant, 'aucun échec enregistré : l’appelant reprend le client');
    assert.ok(
      journal.some((m) => /reprise a prevoir/.test(m)),
      journal.join('\n'),
    );
  } finally {
    await context.close();
  }
});

test('recherche sans résultat : les encarts du tableau de bord ne sont pas comptés comme des comptes', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { context, page } = await fauxUrssaf(() => tableauDeBord([AUTRE_COMPTE]));
  try {
    await page.goto('https://tdbec.urssaf.fr/accueil');
    const journal = [];
    const r = await recupererAppelsClient(context, page, client, { baseFolder: tmp, navTimeout: 5000, log: (m) => journal.push(m) });
    assert.equal(r.ok, false);
    const run = dernierRun();
    assert.equal(run.statut, 'echec');
    assert.match(run.message, /ne renvoie AUCUN compte/, run.message);
    assert.match(run.message, /encart\(s\) « Acceder » du tableau de bord ignore\(s\)/);
    assert.doesNotMatch(run.message, /compte\(s\) affiche\(s\)/);
  } finally {
    await context.close();
  }
});

test('compte affiché qui ne correspond pas : toujours signalé comme tel', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  // Le faux site affiche l'autre compte quelle que soit la recherche (« * »).
  const { context, page } = await fauxUrssaf(() => tableauDeBord([AUTRE_COMPTE]).replace('const v = e.target.value.trim();', "const v = '*';"));
  try {
    await page.goto('https://tdbec.urssaf.fr/accueil');
    const r = await recupererAppelsClient(context, page, client, { baseFolder: tmp, navTimeout: 5000, log: () => {} });
    assert.equal(r.ok, false);
    const run = dernierRun();
    assert.match(run.message, /1 compte\(s\) affiche\(s\), aucun ne correspond : « ZZTEST AUTRE COMPTE 99988877700011/, run.message);
    assert.doesNotMatch(run.message, /Decouvrir|Découvrir/, 'l’encart n’est pas cité comme un compte');
  } finally {
    await context.close();
  }
});
