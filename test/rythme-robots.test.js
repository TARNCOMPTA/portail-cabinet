// Vitesse adaptative appliquee aux robots, contre de FAUX sites (aucun acces aux vrais) :
//  - sondes « page prete » du robot impots (tableau des avis, message deplie), sur des pages
//    statiques ;
//  - CARPIMKO a vitesse maximale sur un faux espace adherent LENT : liste des documents
//    affichee 1,2 s apres le chargement, page suivante precedee d'un etat « Chargement… »
//    sans document. Aucun document ne doit manquer (une pause raccourcie a l'aveugle les
//    aurait rates en SUCCES), et la vitesse maximale doit etre plus rapide que la normale.
// Chromium headless (skip si indisponible). Base data/carpimko.db : client de test cree
// puis supprime. Vitesse en memoire (NODE_TEST_CONTEXT) : data/rythme.json n'est pas touche.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { Buffer } from 'node:buffer';

const exe = () => (process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});

// PDF minimal contenant un texte donne (meme fabrique que test/carpimko-quarantaine.test.js).
function pdf(texte) {
  const flux = `BT /F1 12 Tf 72 720 Td (${texte.replace(/[()\\]/g, '')}) Tj ET`;
  const objets = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${flux.length} >>\nstream\n${flux}\nendstream`,
  ];
  let s = '%PDF-1.4\n';
  const off = [];
  objets.forEach((o, i) => {
    off.push(s.length);
    s += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = s.length;
  s += `xref\n0 ${objets.length + 1}\n0000000000 65535 f \n`;
  for (const o of off) s += `${String(o).padStart(10, '0')} 00000 n \n`;
  s += `trailer\n<< /Size ${objets.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(s, 'latin1');
}

const LOGIN = '7654999';
const MDP = 'Rythme!42';
const NOM = 'ZZTEST RYTHME';
const annee = new Date().getFullYear();
const PAGES = [
  [
    { id: 'p1a', date: `15/01/${annee}`, nom: 'APPEL DE COTISATIONS' },
    { id: 'p1b', date: `10/02/${annee}`, nom: 'ATTESTATION' },
  ],
  [
    { id: 'p2a', date: `04/04/${annee}`, nom: 'ECHEANCIER' },
    { id: 'p2b', date: `10/06/${annee}`, nom: 'RELEVE DE SITUATION' },
  ],
];

let srv;
let base;
let browser;
let navigateurOk = true;
let carpimko;
let scrapeClient;
let rythme;
let tableauAvisPret;
let messageDeplie;
let tableauAvisVide;
let tmp;
let client;

const html = (corps) => ({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${corps}</body></html>` });
const formulaire = html(`<form id="connexionForm" method="post" action="/Comptes/Connexion">
  <input type="text" id="Login" name="Login"><input type="password" id="MotDePasse" name="MotDePasse"><button type="submit">Se connecter</button></form>`);
// Espace lent : tableau rendu 1,2 s apres le chargement ; « › » affiche « Chargement… »
// (aucune ligne de document) pendant 400 ms, puis la page 2 apres 900 ms au total.
const pageDocuments = () => {
  const lignes = (docs) =>
    docs.map((d) => `<tr><td>${d.date}</td><td>${d.nom}</td><td><a href="${base}/download?id=${d.id}">Télécharger</a></td></tr>`).join('');
  return html(`<table id="docs"><tr><td>…</td></tr></table><div id="pagination"></div>
  <script>
    const t = document.getElementById('docs');
    const pag = document.getElementById('pagination');
    setTimeout(() => {
      t.innerHTML = ${JSON.stringify(lignes(PAGES[0]))};
      pag.innerHTML = '<a href="#" aria-label="Next">›</a>';
      pag.querySelector('a').addEventListener('click', (e) => {
        e.preventDefault();
        pag.innerHTML = '';
        t.innerHTML = '<tr><td>Chargement…</td></tr>';
        setTimeout(() => (t.innerHTML = '<tr><td>Chargement… (suite)</td></tr>'), 400);
        setTimeout(() => (t.innerHTML = ${JSON.stringify(lignes(PAGES[1]))}), 900);
      });
    }, 1200);
  </script>`);
};

// Navigateur « prete » a scrapeClient (opts.browser) : chaque contexte intercepte
// carpimko.com. Les telechargements (context.request) vont au serveur local.
const navigateurFaux = () => ({
  newContext: async (o) => {
    const c = await browser.newContext(o);
    await c.route(/carpimko\.com/, (r) => {
      const u = new URL(r.request().url());
      if (u.pathname === '/Comptes/Connexion' && r.request().method() === 'POST') {
        const champs = Object.fromEntries(new URLSearchParams(r.request().postData() || ''));
        if (champs.Login === LOGIN && champs.MotDePasse === MDP)
          return r.fulfill(html(`<script>location.href = 'https://www2.carpimko.com/migration/Accueil'</script>`));
        return r.fulfill(formulaire);
      }
      if (u.pathname === '/Comptes/Connexion') return r.fulfill(formulaire);
      if (u.pathname === '/migration/Accueil') return r.fulfill(html('<h1>Mon espace</h1>'));
      if (u.pathname === '/migration/MesDocuments') return r.fulfill(pageDocuments());
      return r.fulfill({ status: 404, body: '' });
    });
    return c;
  },
});

before(async () => {
  carpimko = await import('../src/carpimko-db.js');
  ({ scrapeClient } = await import('../src/scraper-carpimko.js'));
  ({ rythme } = await import('../src/rythme.js'));
  ({ tableauAvisPret, tableauAvisVide, messageDeplie } = await import('../src/scraper-impots.js'));
  tmp = mkdtempSync(resolve(tmpdir(), 'rythme-robots-'));
  client = carpimko.createClient({ nom: NOM, login: LOGIN, password: MDP, dossier: tmp });
  srv = createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const d = PAGES.flat().find((x) => x.id === u.searchParams.get('id'));
    if (u.pathname !== '/download' || !d) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/pdf' });
    res.end(pdf(`${d.nom} - ${NOM} - adherent ${LOGIN}`));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, ...exe() });
  } catch {
    navigateurOk = false;
  }
});

after(async () => {
  await browser?.close();
  srv?.close();
  if (client) carpimko.deleteClient(client.id);
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test('impôts : la page des avis n’est « prête » que si le tableau porte ses avis', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const page = await browser.newPage();
  try {
    const sel = '[id$="tableauAvisImposition_data"]';
    await page.setContent('<p>Chargement…</p>');
    assert.equal(await tableauAvisPret(page, sel), false, 'pas de tableau');
    await page.setContent('<table><tbody id="f:tableauAvisImposition_data"></tbody></table>');
    assert.equal(await tableauAvisPret(page, sel), false, 'tableau vide');
    await page.setContent('<table><tbody id="f:tableauAvisImposition_data"><tr class="ui-datatable-empty-message"><td>Aucun avis</td></tr></tbody></table>');
    assert.equal(await tableauAvisPret(page, sel), false, '« aucun avis » : pause complète (pas de raccourci sur un tableau vide)');
    await page.setContent('<table><tbody id="f:tableauAvisImposition_data"><tr><td>2026</td><td><a href="#">Avis</a></td></tr></tbody></table>');
    assert.equal(await tableauAvisPret(page, sel), true, 'avis affichés');
    await page.setContent('<table><tbody id="menu_data"><tr><td><a href="#">Mes dossiers</a></td></tr></tbody></table>');
    assert.equal(await tableauAvisPret(page, sel), false, 'un AUTRE tableau avec des liens ne compte pas');
  } finally {
    await page.close();
  }
});

test('impôts : tableau « vide » seulement si le site l’affirme, pour le dossier demandé', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const page = await browser.newPage();
  try {
    const sel = '[id$="tableauAvisTaxeFonciere_data"]';
    const vide = '<tr class="ui-datatable-empty-message"><td>Aucune information</td></tr>';
    const html = (lignes, siren = '111111111') => `<p>SIREN ou IDSP : ${siren}</p><table><tbody id="f:tableauAvisTaxeFonciere_data">${lignes}</tbody></table>`;
    const essai = async (contenu) => {
      await page.setContent(contenu);
      return tableauAvisVide(page, sel, '111111111');
    };
    assert.equal(await essai(html(vide)), true);
    assert.equal(await essai(html(vide, '222222222')), false, 'page d’un AUTRE dossier');
    assert.equal(await essai(html('')), false, 'tableau pas encore rempli');
    assert.equal(await essai(html('<tr><td><a href="#">Avis</a></td></tr>')), false, 'avis présents');
    assert.equal(await essai('<p>SIREN ou IDSP : 111111111</p>'), false, 'pas de tableau');
  } finally {
    await page.close();
  }
});

test('impôts : un message n’est « déplié » que lorsque SA ligne de détail est affichée', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const page = await browser.newPage();
  try {
    const liste = (detail) => `<table>
      <tr><td><a id="f:0:numDemande" href="#">N° 111</a></td></tr>${detail === 0 ? '<tr class="ui-expanded-row-content"><td>Ma demande N° 111 — Objet : CFE 2026, réponse de la DGFiP…</td></tr>' : ''}
      <tr><td><a id="f:1:numDemande" href="#">N° 222</a></td></tr>${detail === 1 ? '<tr class="ui-expanded-row-content"><td>Ma demande N° 222 — Objet : remboursement…</td></tr>' : ''}
    </table>`;
    await page.setContent(liste(null));
    assert.equal(await messageDeplie(page, 'f:1:numDemande'), false, 'rien de déplié');
    await page.setContent(liste(0));
    assert.equal(await messageDeplie(page, 'f:1:numDemande'), false, 'la ligne dépliée est celle d’un AUTRE échange');
    await page.setContent(liste(1));
    assert.equal(await messageDeplie(page, 'f:1:numDemande'), true);
  } finally {
    await page.close();
  }
});

const recuperer = async () => {
  const journal = [];
  const t0 = Date.now();
  const r = await scrapeClient({ ...client, login: LOGIN, password: MDP }, { browser: navigateurFaux(), tousDocuments: true, onLog: (m) => journal.push(m) });
  return { r, journal, duree: Date.now() - t0 };
};

test('CARPIMKO à vitesse maximale sur un site lent : aucun document manqué', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  rythme.regler('carpimko', 'maximale');
  const { r, journal } = await recuperer();
  assert.equal(r.ok, true, journal.join('\n'));
  assert.ok(
    journal.some((m) => /4 document\(s\) liste\(s\) au total/.test(m)),
    journal.join('\n'),
  );
  assert.equal(r.docs.length, 4, journal.join('\n'));
});

test('CARPIMKO : la vitesse maximale fait gagner du temps par rapport à la normale', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  // Documents deja recuperes : seule la lecture de la liste (pauses rythmees) compte.
  rythme.regler('carpimko', 'normale');
  const normale = await recuperer();
  rythme.regler('carpimko', 'maximale');
  const maximale = await recuperer();
  for (const x of [normale, maximale]) {
    assert.equal(x.r.ok, true, x.journal.join('\n'));
    assert.ok(
      x.journal.some((m) => /4 document\(s\) liste\(s\) au total/.test(m)),
      x.journal.join('\n'),
    );
  }
  // Attendu : liste 2,5 s -> ~1,2 s (rendu du site) ; page suivante 1,5 s -> ~0,9 s.
  assert.ok(maximale.duree < normale.duree - 1000, `maximale ${maximale.duree} ms contre normale ${normale.duree} ms`);
});

test('CARPIMKO en adaptative : les clients réussis sont comptés pour accélérer', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  rythme.regler('carpimko', 'auto');
  const { r } = await recuperer();
  assert.equal(r.ok, true);
  const e = rythme.etat().find((x) => x.source === 'carpimko');
  assert.equal(e.mode, 'auto');
  assert.equal(e.serie, 1, 'un client réussi de plus vers la vitesse supérieure');
});
