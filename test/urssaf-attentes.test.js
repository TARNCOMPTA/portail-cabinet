// Attentes et lecture de la messagerie URSSAF (src/scraper-urssaf.js), contre un FAUX site qui
// reproduit ce qui a ete constate sur le vrai le 26/12/2026 :
//  - le dossier s'ouvre dans le MEME onglet (le robot attendait 12 s un nouvel onglet) ;
//  - messagerie vide : « aucun echange » est aussi present pendant le chargement et sous une
//    liste remplie (le robot attendait 20 s) ;
//  - chaque page porte TOUS les messages mais les pieces jointes de 6 d'entre eux seulement, et
//    les liens portent un horodatage (lecture arretee a 18 pieces, la 1re page comptee deux fois).
// URL interceptees : aucun acces au vrai site, aucun telechargement. Donnees fictives.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const exe = () => (process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const html = (corps) => ({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${corps}</body></html>` });
const CLIENT = { nom: 'ZZTEST ATTENTES', siret: '32132132100027' };
const NUMERO = '971000001234567890';
const BANDEAU = `<p>Nom du compte Zztest Attentes N° de Travailleur Indépendant ${NUMERO} Type de compte TI Sélectionner un compte</p>`;
const VIDE = '<div class="chargementPasDeMessage">Vous n\'avez aucun échange.</div>';

let browser;
let navigateurOk = true;
let urssaf;
let robot;
let client;
let tmp;

before(async () => {
  urssaf = await import('../src/urssaf-db.js');
  robot = await import('../src/scraper-urssaf.js');
  client = urssaf.createClient(CLIENT);
  tmp = mkdtempSync(resolve(tmpdir(), 'urssaf-attentes-'));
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

// Chaque message figure DEUX fois (ecran large, puis mobile, sans date), comme sur le vrai site.
// Messages dates (JJ/MM/AAAA), du plus recent au plus ancien ; `pj: false` = sans piece jointe.
const page6 = (msgs, p) =>
  msgs
    .map((m, i) => {
      const lien =
        m.pj !== false && Math.floor(i / 6) + 1 === p
          ? `<a href="/messagerie/showAttachement.action?pageEnCours=${p}&timestamp=${Math.random()}&EVENTID=${i + 1}&DOCUMENTID=D${i + 1}">pj</a>`
          : '';
      const bloc = (date) => `<div class="row urssaf-message" onclick="apercuMsg('${i + 1}')"><div class="col-lg-5">Appel</div>${date}${lien}</div>`;
      return [bloc(`<span class="urssaf_date_echange">${m.date}</span>`), bloc('')];
    })
    .reduce((s, [large, mobile]) => [s[0] + large, s[1] + mobile], ['', ''])
    .join('');

async function recuperer({ messagerie, msgs = [], suiviMessagerie }) {
  const context = await browser.newContext();
  const pages = [];
  await context.route(/urssaf\.fr/, (r) => {
    const u = new URL(r.request().url());
    if (u.hostname === 'api.urssaf.fr')
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ listeActive: [{ siret: CLIENT.siret, raisonSociale: CLIENT.nom, numcot: NUMERO }] }),
      });
    if (u.hostname === 'tdbec.urssaf.fr')
      return r.fulfill(
        html(`<input id="recherche"><div id="res"></div><script>
          document.getElementById('recherche').addEventListener('keydown', async (e) => {
            if (e.key !== 'Enter') return;
            await (await fetch('https://api.urssaf.fr/api-tdbec/v1/comptes?etat=ACTIFS&recherche=x')).json();
            document.getElementById('res').innerHTML = '<div><span>${CLIENT.nom} ${CLIENT.siret}</span> <button onclick="location.href=\\'https://webti.urssaf.fr/dashboard\\'">Accéder</button></div>';
          });
        </script>`),
      );
    if (u.hostname === 'webti.urssaf.fr')
      return r.fulfill(html('<h1>Compte</h1><a href="https://www.dcl.urssaf.fr/messagerie/Rico.action" target="_blank">Messagerie</a>'));
    if (u.pathname.endsWith('/Rico.action')) return r.fulfill(html(messagerie));
    if (u.pathname.endsWith('/RicoFil.action')) {
      const p = Number(u.searchParams.get('pageEnCours'));
      pages.push(p);
      return r.fulfill(html(msgs.length ? page6(msgs, p) : VIDE));
    }
    return r.fulfill({ status: 404, body: '' });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.goto('https://tdbec.urssaf.fr/accueil');
    const journal = [];
    const t0 = Date.now();
    const r = await robot.recupererAppelsClient(context, page, client, { baseFolder: tmp, navTimeout: 5000, log: (m) => journal.push(m), suiviMessagerie });
    const run = urssaf.listRuns(500).find((x) => x.client_id === client.id);
    return {
      r,
      run,
      pages,
      duree: Date.now() - t0,
      journal: journal.join('\n'),
      detectes: Number(journal.join('\n').match(/(\d+) document\(s\) detecte/)?.[1]),
    };
  } finally {
    await context.close();
  }
}

test('dossier ouvert dans le même onglet et messagerie vide : ni 12 s ni 20 s d’attente, succès', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, run, duree, journal } = await recuperer({ messagerie: BANDEAU + VIDE });
  assert.equal(r.ok, true, journal);
  assert.equal(run.message, 'Aucun document disponible');
  assert.match(journal, /Messagerie vide/);
  assert.ok(duree < 11000, `sous l'ancienne attente de 12 s (${duree} ms)`);
});

test('« aucun échange » affiché pendant le chargement : le robot attend les messages', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const msgs = [{ date: '05/01/2001' }, { date: '04/01/2001' }];
  const { detectes, journal } = await recuperer({
    msgs,
    messagerie: `${BANDEAU}${VIDE}<div id="waiterSpinner">chargement</div><div id="liste"></div><script>
      setTimeout(() => { document.getElementById('waiterSpinner').style.display = 'none'; document.getElementById('liste').innerHTML = ${JSON.stringify(page6(msgs, 1))}; }, 2500);
    </script>`,
  });
  assert.equal(detectes, 2, journal);
  assert.doesNotMatch(journal, /Messagerie vide/);
});

test('plus de 18 pièces jointes : toutes lues, chacune comptée une fois, page 1 non relue', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  // Dates croissantes : liste non triée, donc lue jusqu'au bout. Page 3 sans aucune pièce.
  const msgs = Array.from({ length: 34 }, (_, i) => ({ date: `${String(1 + (i % 28)).padStart(2, '0')}/01/2001`, pj: Math.floor(i / 6) !== 2 }));
  const { detectes, pages, run, journal } = await recuperer({ msgs, messagerie: BANDEAU + page6(msgs, 1) });
  assert.equal(detectes, 28, journal);
  assert.deepEqual(pages, [2, 3, 4, 5, 6, 7], 'une seule page de plus que les 6 attendues');
  assert.doesNotMatch(run.message, /incomplete/i);
});

test('liste triée, page entièrement hors période : la suite, plus ancienne, n’est pas lue', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const msgs = Array.from({ length: 30 }, (_, i) => ({ date: `${String(28 - (i % 28)).padStart(2, '0')}/01/${i < 28 ? 2003 : 2002}` }));
  const { pages, run } = await recuperer({ msgs, messagerie: BANDEAU + page6(msgs, 1) });
  assert.deepEqual(pages, [2]);
  assert.doesNotMatch(run.message, /incomplete/i);
});

test('messagerie d’un AUTRE compte : rien n’est téléchargé, reconnexion demandée', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const autre = '<p>Nom du compte Martin Durand N° de Travailleur Indépendant 972000009999999999 Type de compte TI Sélectionner un compte</p>';
  for (const contenu of [page6([{ date: '05/01/2001' }], 1), VIDE]) {
    const { r, run, pages } = await recuperer({ messagerie: autre + contenu });
    assert.equal(r.sessionSuspecte, true);
    assert.equal(run.statut, 'echec');
    assert.match(run.message, /AUTRE compte/);
    assert.deepEqual(pages, [], 'la liste n’est même pas lue');
  }
});

test('même liste que le client précédent : signalée malgré l’horodatage des liens, sauf compte vérifié', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const msgs = [{ date: '05/01/2001' }];
  const sansBandeau = await recuperer({ msgs, messagerie: page6(msgs, 1), suiviMessagerie: { empreinte: 'D1' } });
  assert.equal(sansBandeau.r.sessionSuspecte, true, sansBandeau.journal);
  const verifie = await recuperer({ msgs, messagerie: BANDEAU + page6(msgs, 1), suiviMessagerie: { empreinte: 'D1' } });
  assert.equal(verifie.r.ok, true, verifie.journal);
});

test('compteAffiche : numéro, SIREN ou nom confirment ; le nom seul ne rejette jamais', () => {
  const f = { siret: '32132132100027', noms: ['ZZTEST ATTENTES'], numeros: ['971 000001234567890'] };
  assert.equal(robot.compteAffiche(`Autre Nom N° ${NUMERO}`, f), 'confirme');
  assert.equal(robot.compteAffiche('Autre Nom N° de Siret 321 321 321 00035', f), 'confirme');
  assert.equal(robot.compteAffiche('Attentes Zztest N° 972000009999999999', f), 'confirme');
  assert.equal(robot.compteAffiche('Martin Durand N° 972000009999999999', f), 'autre');
  assert.equal(robot.compteAffiche('Martin Durand N° 972000009999999999', { ...f, numeros: [] }), 'illisible');
  assert.equal(robot.compteAffiche('Martin Durand', f), 'illisible');
  assert.equal(robot.compteAffiche('', f), 'illisible');
});
