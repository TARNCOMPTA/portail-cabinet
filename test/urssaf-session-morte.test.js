// Session URSSAF morte DERRIERE un tableau de bord qui s'affiche encore (src/scraper-urssaf.js,
// nuits du 21 et du 22/12/2026) : le champ de recherche reste visible, mais plus aucun compte ne
// sort. Trois clients presents la veille etaient mis en echec (« sorti du portefeuille ») avant
// que le robot se reconnecte, et n'etaient pas refaits. Faux site : les URL URSSAF sont
// INTERCEPTEES, aucun acces au vrai. Chromium headless (skip si indisponible).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const exe = () => (process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const html = (corps) => ({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${corps}</body></html>` });
const CLIENT = { nom: 'ZZTEST SESSION MORTE', siret: '12312312300029' };
const TEMOIN = { nom: 'ZZTEST AUTRE COMPTE', siret: '99988877700011' };
const ENCART = '<div class="carte"><p>Découvrir toutes les modalités d’utilisation</p><a href="#">Accéder</a></div>';

let browser;
let navigateurOk = true;
let urssaf;
let recupererAvecReprise;
let client;
let tmp;

before(async () => {
  urssaf = await import('../src/urssaf-db.js');
  ({ recupererAvecReprise } = await import('../src/scraper-urssaf.js'));
  client = urssaf.createClient(CLIENT);
  tmp = mkdtempSync(resolve(tmpdir(), 'urssaf-morte-'));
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
const runs = () => urssaf.listRuns(500).filter((r) => r.client_id === client.id);

// `vivante(n)` : la session repond-elle apres n reconnexions ? `presents` : comptes du
// portefeuille ; leur dossier ouvre une messagerie vide.
// `dossierOuvert(n, k)` : le dossier s'ouvre-t-il a la k-ieme visite apres n reconnexions, ou
// l'URSSAF redemande-t-elle une authentification ?
async function siteAvecSession({ vivante, presents, encart = ENCART, dossierOuvert = () => true }) {
  let reconnexions = 0;
  let ouvertures = 0;
  const journal = [];
  const context = await browser.newContext();
  await context.route(/urssaf\.fr/, (r) => {
    const u = new URL(r.request().url());
    if (u.hostname === 'login.urssaf.fr') return r.fulfill(html('<h1>Authentification</h1>'));
    if (u.hostname === 'webti.urssaf.fr' && !dossierOuvert(reconnexions, ++ouvertures))
      return r.fulfill(html(`<script>location.href = 'https://login.urssaf.fr/api/oauth/v1/providerLogin?requestOrigin=x'</script>`));
    if (u.hostname === 'webti.urssaf.fr')
      return r.fulfill(html('<h1>Compte</h1><a href="https://dcl.urssaf.fr/messagerie/Rico.action" target="_blank">Messagerie</a>'));
    if (u.hostname === 'dcl.urssaf.fr')
      return r.fulfill(html(`<div class="row urssaf-message" onclick="apercuMsg('1')"><div class="col-lg-5">Bienvenue</div></div>`));
    if (u.hostname !== 'tdbec.urssaf.fr') return r.fulfill({ status: 404, body: '' });
    if (!vivante(reconnexions)) return r.fulfill(html('<input id="recherche"><div id="res"></div>'));
    return r.fulfill(
      html(`<input id="recherche">${encart}<div id="res"></div><script>
        const comptes = ${JSON.stringify(presents)};
        document.getElementById('recherche').addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          const v = e.target.value.trim();
          document.getElementById('res').innerHTML = comptes.filter((c) => c.siret === v || c.nom === v)
            .map((c) => '<div class="ligne"><span>' + c.nom + ' ' + c.siret + '</span> <a href="https://webti.urssaf.fr/dossier" target="_blank">Accéder</a></div>').join('');
        });
      </script>`),
    );
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const accueil = () => page.goto('https://tdbec.urssaf.fr/accueil');
  await accueil();
  const lancer = (suiviRecherche) =>
    recupererAvecReprise(
      context,
      page,
      client,
      { baseFolder: tmp, navTimeout: 5000, log: (m) => journal.push(m), suiviRecherche, attenteRecherche: 1000, attenteLien: 1500 },
      async () => {
        reconnexions++;
        await accueil();
      },
    );
  return { context, journal, lancer, reconnexions: () => reconnexions, ouvertures: () => ouvertures };
}

test('recherche muette, le témoin a disparu aussi : reconnexion, puis échec « non vérifié » (pas « sorti du portefeuille »)', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const s = await siteAvecSession({ vivante: () => false, presents: [] });
  try {
    const avant = runs().length;
    const r = await s.lancer({ temoin: TEMOIN });
    assert.equal(r.ok, false);
    assert.ok(!r.absent);
    assert.equal(s.reconnexions(), 1, s.journal.join('\n'));
    assert.equal(runs().length, avant + 1, 'seule l’issue finale est enregistrée');
    assert.match(runs()[0].message, /Session URSSAF expiree .* meme apres reconnexion — client NON verifie/);
  } finally {
    await s.context.close();
  }
});

test('session morte puis rétablie : un client vraiment absent est reconnu grâce au témoin', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const s = await siteAvecSession({ vivante: (n) => n > 0, presents: [TEMOIN] });
  try {
    const r = await s.lancer({ temoin: TEMOIN });
    assert.equal(s.reconnexions(), 1, s.journal.join('\n'));
    assert.equal(r.absent, true);
    assert.match(runs()[0].message, /Aucun resultat correspondant/);
  } finally {
    await s.context.close();
  }
});

test('session morte puis rétablie : le client est refait tout de suite et son dossier s’ouvre', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const s = await siteAvecSession({ vivante: (n) => n > 0, presents: [CLIENT] });
  try {
    const suivi = {}; // des le premier client du lot : pas encore de temoin
    const r = await s.lancer(suivi);
    assert.equal(r.ok, true, s.journal.join('\n'));
    assert.equal(s.reconnexions(), 1);
    assert.equal(suivi.temoin?.siret, CLIENT.siret, 'client trouvé après la reconnexion');
    assert.equal(runs()[0].statut, 'succes');
  } finally {
    await s.context.close();
  }
});

test('session vivante : un client absent est mis en échec sans reconnexion', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const s = await siteAvecSession({ vivante: () => true, presents: [TEMOIN] });
  try {
    const r = await s.lancer({ temoin: TEMOIN });
    assert.equal(s.reconnexions(), 0, s.journal.join('\n'));
    assert.equal(r.absent, true, 'ne compte pas comme une panne du site');
    assert.match(runs()[0].message, /ne renvoie AUCUN compte/);
  } finally {
    await s.context.close();
  }
});

test('sans témoin et page toujours vide : une seule reconnexion pour tout le lot', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const s = await siteAvecSession({ vivante: () => true, presents: [], encart: '' });
  try {
    const suivi = {};
    await s.lancer(suivi);
    assert.equal(s.reconnexions(), 1);
    await s.lancer(suivi);
    assert.equal(s.reconnexions(), 1, s.journal.join('\n'));
  } finally {
    await s.context.close();
  }
});

// Tournees des 27 et 28/12/2026 : ~67 min apres la connexion, le tableau de bord et la recherche
// repondent encore, mais chaque dossier ouvert redemande une authentification. Le client etait
// rejoue trois fois sur la meme session morte, et les suivants aussi.
test('session morte à l’ouverture du dossier : reconnexion dès la deuxième déconnexion, client récupéré', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const s = await siteAvecSession({ vivante: () => true, presents: [CLIENT], dossierOuvert: (n) => n > 0 });
  try {
    const avant = runs().length;
    const r = await s.lancer({});
    assert.equal(r.ok, true, s.journal.join('\n'));
    assert.equal(s.reconnexions(), 1);
    assert.equal(s.ouvertures(), 3, 'deux déconnexions, puis le dossier');
    assert.equal(runs().length, avant + 1);
    assert.equal(runs()[0].statut, 'succes');
  } finally {
    await s.context.close();
  }
});

test('déconnexion passagère : un simple retour sur l’accueil suffit, sans reconnexion', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const s = await siteAvecSession({ vivante: () => true, presents: [CLIENT], dossierOuvert: (n, k) => k > 1 });
  try {
    const r = await s.lancer({});
    assert.equal(r.ok, true, s.journal.join('\n'));
    assert.equal(s.reconnexions(), 0);
  } finally {
    await s.context.close();
  }
});

test('déconnexion persistante : une seule reconnexion, puis échec', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const s = await siteAvecSession({ vivante: () => true, presents: [CLIENT], dossierOuvert: () => false });
  try {
    const r = await s.lancer({});
    assert.equal(r.ok, false);
    assert.equal(s.reconnexions(), 1, s.journal.join('\n'));
    assert.equal(s.ouvertures(), 3);
    assert.match(runs()[0].message, /^Deconnexion URSSAF a chaque tentative \(3 essais\)/);
  } finally {
    await s.context.close();
  }
});
