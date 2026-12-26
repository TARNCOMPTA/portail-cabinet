// Acces a la messagerie URSSAF d'un client (src/scraper-urssaf.js) contre un FAUX
// tableau de bord / dossier / messagerie : les URL URSSAF sont INTERCEPTEES (route du
// contexte), aucun acces au vrai site, aucun telechargement.
// Cas reel (nuits du 22/11 et du 02/12/2026) : le dossier s'ouvrait sans lien
// « Messagerie » ; le robot attendait ~2 min 10 (20 s + clic 60 s + 15 s + 20 s) puis
// notait « Aucun document disponible » EN SUCCES pour des clients qui ont d'habitude
// 6 a 53 pieces jointes : documents jamais verifies, echec invisible.
// Chromium headless (skip si indisponible). Base data/urssaf.db : client de test cree
// puis supprime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const exe = () => (process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const html = (corps) => ({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${corps}</body></html>` });
const CLIENT = { nom: 'ZZTEST MESSAGERIE', siret: '32132132100019' };

let browser;
let navigateurOk = true;
let urssaf;
let recupererAppelsClient;
let recupererAvecReprise;
let client;
let tmp;

before(async () => {
  urssaf = await import('../src/urssaf-db.js');
  ({ recupererAppelsClient, recupererAvecReprise } = await import('../src/scraper-urssaf.js'));
  client = urssaf.createClient(CLIENT);
  tmp = mkdtempSync(resolve(tmpdir(), 'urssaf-messagerie-'));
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

// Faux URSSAF. `dossier` : 'sans-lien' (dossier ouvert sans lien « Messagerie »),
// 'lien-mort' (le lien n'ouvre rien), 'vide' (vraie messagerie, aucun message).
async function fauxUrssaf(dossier, { pages } = {}) {
  const context = await browser.newContext();
  const visites = { dossier: 0, messagerie: 0, pagesDemandees: [] };
  await context.route(/urssaf\.fr/, (r) => {
    const u = new URL(r.request().url());
    if (u.hostname === 'tdbec.urssaf.fr' && u.pathname === '/accueil')
      return r.fulfill(
        html(`<input id="recherche"><div id="res"></div><script>
          document.getElementById('recherche').addEventListener('keydown', (e) => {
            if (e.key !== 'Enter') return;
            document.getElementById('res').innerHTML =
              '<div class="ligne"><span>${CLIENT.nom} ${CLIENT.siret}</span> <a href="https://webti.urssaf.fr/dossier" target="_blank">Accéder</a></div>';
          });
        </script>`),
      );
    if (u.hostname === 'webti.urssaf.fr') {
      visites.dossier++;
      if (dossier === 'sans-lien') return r.fulfill(html('<h1>Compte cotisant</h1><a href="#">Mes déclarations</a>'));
      if (dossier === 'lien-mort') return r.fulfill(html('<h1>Compte cotisant</h1><a href="#" onclick="return false">Messagerie</a>'));
      return r.fulfill(html('<h1>Compte cotisant</h1><a href="https://dcl.urssaf.fr/messagerie/Rico.action" target="_blank">Messagerie</a>'));
    }
    if (u.hostname === 'dcl.urssaf.fr' && pages) {
      // Messagerie paginee : `pages(n)` renvoie les messages de la page n (page affichee = page 1)
      // ou un objet de reponse brut ({status, ...}) pour simuler une erreur.
      if (u.pathname.endsWith('/Rico.action')) {
        visites.messagerie++;
        return r.fulfill(html(blocsMessages(pages(1, 1))));
      }
      if (u.pathname.endsWith('/RicoFil.action')) {
        const n = Number(u.searchParams.get('pageEnCours'));
        visites.pagesDemandees.push(n);
        const rep = pages(n, visites.pagesDemandees.filter((x) => x === n).length);
        return r.fulfill(Array.isArray(rep) ? html(blocsMessages(rep)) : rep);
      }
    }
    if (u.hostname === 'dcl.urssaf.fr') {
      if (u.pathname.endsWith('/Rico.action')) visites.messagerie++;
      return r.fulfill(html('<p>Vous n’avez aucun message.</p>'));
    }
    return r.fulfill({ status: 404, body: '' });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto('https://tdbec.urssaf.fr/accueil');
  return { context, page, visites };
}
const blocsMessages = (eids) =>
  eids
    .map(
      (e) => `<div class="row urssaf-message" onclick="apercuMsg('${e}')"><div class="col-lg-5">Appel ${e}</div>
        <span class="urssaf_date_echange">${String(1 + (Number(e) % 28)).padStart(2, '0')}/12/2000</span><a href="/messagerie/showAttachement.action?EVENTID=${e}&DOCUMENTID=D${e}">pj</a></div>`,
    )
    .join('');
const runsDuClient = () => urssaf.listRuns(500).filter((r) => r.client_id === client.id);

test('dossier sans lien « Messagerie » : une reprise, puis ÉCHEC (plus de faux « Aucun document »), sans attendre 2 min', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { context, page, visites } = await fauxUrssaf('sans-lien');
  try {
    const avant = runsDuClient().length;
    const journal = [];
    let reconnexions = 0;
    const t0 = Date.now();
    const r = await recupererAvecReprise(context, page, client, { baseFolder: tmp, navTimeout: 5000, log: (m) => journal.push(m) }, async () => {
      reconnexions++;
    });
    const duree = Date.now() - t0;
    assert.equal(r.ok, false, journal.join('\n'));
    assert.equal(visites.dossier, 2, 'essai + une reprise');
    assert.equal(reconnexions, 0, 'tableau de bord accessible : pas de reconnexion');
    const runs = runsDuClient();
    assert.equal(runs.length, avant + 1, 'un seul passage enregistré (l’issue finale)');
    assert.equal(runs[0].statut, 'echec');
    assert.match(
      runs[0].message,
      /Messagerie URSSAF non atteinte \(lien « Messagerie » absent du dossier\) a chaque tentative \(2 essais\) — documents NON verifies/,
    );
    assert.ok(duree < 70000, `abandon rapide (${Math.round(duree / 1000)} s pour 2 essais, contre ~2 min 10 pour un seul avant)`);
  } finally {
    await context.close();
  }
});

test('lien « Messagerie » qui n’ouvre rien : messagerie non atteinte, client à reprendre', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { context, page } = await fauxUrssaf('lien-mort');
  try {
    const avant = runsDuClient().length;
    const journal = [];
    const r = await recupererAppelsClient(context, page, client, { baseFolder: tmp, navTimeout: 5000, log: (m) => journal.push(m) });
    assert.equal(r.bloque, true, journal.join('\n'));
    assert.equal(r.motif, 'messagerie');
    assert.match(r.error, /aucun onglet de messagerie ouvert/);
    assert.equal(runsDuClient().length, avant, 'rien d’enregistré : l’appelant reprend le client');
  } finally {
    await context.close();
  }
});

test('vraie messagerie vide : « Aucun document disponible » reste un succès', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { context, page, visites } = await fauxUrssaf('vide');
  try {
    const journal = [];
    const r = await recupererAppelsClient(context, page, client, { baseFolder: tmp, navTimeout: 5000, log: (m) => journal.push(m) });
    assert.equal(r.ok, true, journal.join('\n'));
    assert.equal(visites.messagerie, 1);
    const run = runsDuClient()[0];
    assert.equal(run.statut, 'succes');
    assert.equal(run.message, 'Aucun document disponible');
  } finally {
    await context.close();
  }
});

// ---- Liste des messages paginee (RicoFil.action) : jamais de « fin de liste » silencieuse ----

// Messages datés de 2000 : hors période, donc listés mais jamais téléchargés (le téléchargement
// passe par l'API de requête du navigateur, que le faux site interceptant les pages ne couvre pas).
// Jours CROISSANTS : la liste n'est pas triée, donc pas d'arrêt anticipé « hors période ».
const detectes = (journal) => Number(journal.join('\n').match(/(\d+) document\(s\) detecte\(s\)/)?.[1]);
async function recupererPagine(pages) {
  const { context, page, visites } = await fauxUrssaf('pagine', { pages });
  try {
    const journal = [];
    const r = await recupererAppelsClient(context, page, client, { baseFolder: tmp, navTimeout: 5000, log: (m) => journal.push(m) });
    return { r, journal, visites, run: runsDuClient()[0] };
  } finally {
    await context.close();
  }
}

test('page de la liste en erreur HTTP : retentée une fois, puis liste déclarée INCOMPLÈTE (documents déjà lus conservés)', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, visites, run } = await recupererPagine((n) => {
    if (n === 1) return ['9101', '9102'];
    return { status: 500, contentType: 'text/html', body: 'erreur' };
  });
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(detectes(journal), 2, 'les messages des pages lisibles sont listés');
  assert.equal(visites.pagesDemandees.filter((x) => x === 2).length, 2, 'page 2 : essai + une reprise');
  assert.match(run.message, /Liste des messages incomplete \(page 2 de la liste illisible \(HTTP 500\)\)/);
  assert.ok(journal.some((l) => /Liste des messages INCOMPLETE/.test(l)));
});

test('page de la liste en échec passager : la reprise la lit, aucun avertissement', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, run } = await recupererPagine((n, tentative) => {
    if (n === 1) return ['9201'];
    if (n === 2) return tentative === 1 ? { status: 503, contentType: 'text/html', body: '' } : ['9202'];
    return [];
  });
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(detectes(journal), 2);
  assert.ok(!/incomplete/i.test(run.message), run.message);
});

test('plafond de 30 pages atteint avec des messages restants : liste déclarée INCOMPLÈTE', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, run } = await recupererPagine((n) => [String(9300 + n)]);
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(detectes(journal), 30, 'page affichée + pages 2 à 30');
  assert.match(run.message, /Liste des messages incomplete \(plafond de 30 pages atteint/);
});

test('dernière page répétée par le site : fin de liste, aucun avertissement, pas 30 pages lues pour rien', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  // Le site renvoie la 3e et dernière page pour tout numéro au-delà.
  const { r, journal, visites, run } = await recupererPagine((n) => [String(9500 + Math.min(Math.max(n, 1), 3))]);
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(detectes(journal), 3);
  assert.deepEqual(visites.pagesDemandees, [2, 3, 4, 5], 'page 1 déjà affichée ; deux pages répétées, puis arrêt');
  assert.ok(!/incomplete/i.test(run.message), run.message);
});

test('une seule page répétée au milieu de la liste : la suite est quand même lue', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, run } = await recupererPagine((n) => (n > 5 ? [] : [String(9600 + (n === 3 ? 2 : n))]));
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(detectes(journal), 4, 'pages 1, 2, 4 et 5');
  assert.ok(!/incomplete/i.test(run.message), run.message);
});

test('fin de liste normale (page vide) : aucun avertissement', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, run } = await recupererPagine((n) => (n <= 2 ? [String(9400 + n)] : []));
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(detectes(journal), 2);
  assert.ok(!/incomplete/i.test(run.message), run.message);
});
