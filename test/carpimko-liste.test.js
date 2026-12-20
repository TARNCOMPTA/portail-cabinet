// Liste des documents CARPIMKO (src/scraper-carpimko.js, scrapeClient) contre un FAUX
// espace adherent (URL carpimko.com interceptees, PDF servis par un serveur local) :
// jamais de faux « aucun document » ni de liste tronquee / telechargement rate en succes.
//  - page « Mes documents » non atteinte (retour sur la connexion) : ECHEC, pas « Aucun document » ;
//  - vraie liste vide : succes ;
//  - telechargement en echec : une reprise, puis signale dans le message et statut echec ;
//  - pagination : plafond / clic sans effet = liste incomplete ; fin normale = aucun avertissement.
// Chromium headless (skip si indisponible). Base data/carpimko.db : client de test cree puis supprime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { Buffer } from 'node:buffer';

const exe = () => (process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});

// PDF minimal contenant un texte donne (meme fabrique que test/quarantaine.test.js).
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

const LOGIN = '7654322';
const MDP = 'Secret!43';
const annee = new Date().getFullYear();
const doc = (id, nom = 'APPEL DE COTISATIONS', mois = '01') => ({
  id,
  date: `15/${mois}/${annee}`,
  nom: `${nom} ${id}`,
  texte: `${nom} - ZZTEST LISTE CARPIMKO - adherent ${LOGIN}`,
});

// Scenario courant : { pages: [[docs page 1], [docs page 2]...], suivant: 'normal'|'inerte', retour: 'connexion'|undefined, echec: {id: nbEchecs} }
let scenario;
let srv;
let base;
let browser;
let navigateurOk = true;
let carpimko;
let scrapeClient;
let tmp;
let client;
const echecsRestants = {};

const html = (corps) => ({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${corps}</body></html>` });
const formulaire = html(`<form id="connexionForm" method="post" action="/Comptes/Connexion">
  <input type="text" id="Login" name="Login"><input type="password" id="MotDePasse" name="MotDePasse"><button type="submit">Se connecter</button></form>`);
function pageDocuments(u) {
  const n = Math.max(1, Number(u.searchParams.get('page') || 1));
  const docs = scenario.pages[n - 1] || [];
  const lignes = docs.map((d) => `<tr><td>${d.date}</td><td>${d.nom}</td><td><a href="${base}/download?id=${d.id}">Télécharger</a></td></tr>`).join('');
  let nav = '';
  if (scenario.suivant === 'inerte') nav = '<ul><li><a rel="next" href="#" onclick="return false">›</a></li></ul>';
  else if (n < scenario.pages.length)
    nav = `<ul><li><a rel="next" href="https://www2.carpimko.com/migration/MesDocuments?tab=docs&page=${n + 1}">›</a></li></ul>`;
  else nav = '<ul><li class="disabled"><a href="#" onclick="return false">›</a></li></ul>';
  return html(`<h1>Mes documents</h1><table>${lignes}</table>${nav}`);
}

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
      if (u.pathname === '/migration/MesDocuments') {
        if (scenario.retour === 'connexion')
          return r.fulfill({ status: 302, headers: { location: 'https://www2.carpimko.com/Comptes/Connexion?ReturnUrl=%2F' }, body: '' });
        return r.fulfill(pageDocuments(u));
      }
      return r.fulfill({ status: 404, body: '' });
    });
    return c;
  },
});

before(async () => {
  carpimko = await import('../src/carpimko-db.js');
  ({ scrapeClient } = await import('../src/scraper-carpimko.js'));
  tmp = mkdtempSync(resolve(tmpdir(), 'carpimko-liste-'));
  client = carpimko.createClient({ nom: 'ZZTEST LISTE CARPIMKO', login: LOGIN, password: MDP, dossier: tmp });
  srv = createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const id = u.searchParams.get('id');
    const d = scenario.pages.flat().find((x) => x.id === id);
    if (u.pathname !== '/download' || !d) return res.writeHead(404).end();
    if ((echecsRestants[id] ?? scenario.echec?.[id] ?? 0) > 0) {
      echecsRestants[id] = (echecsRestants[id] ?? scenario.echec[id]) - 1;
      return res.writeHead(500).end('erreur');
    }
    res.writeHead(200, { 'content-type': 'application/pdf' });
    res.end(pdf(d.texte));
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

async function recuperer(sc) {
  scenario = sc;
  for (const k of Object.keys(echecsRestants)) delete echecsRestants[k];
  const journal = [];
  const r = await scrapeClient({ ...client, login: LOGIN, password: MDP }, { browser: navigateurFaux(), tousDocuments: true, onLog: (m) => journal.push(m) });
  return { r, journal, run: carpimko.listRuns(50, null, client.id)[0] };
}

test('retour sur la page de connexion : ÉCHEC « page non atteinte », pas « Aucun document » en succès', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, run } = await recuperer({ pages: [[]], retour: 'connexion' });
  assert.equal(r.ok, false);
  assert.equal(run.statut, 'echec');
  assert.match(run.message, /Page « Mes documents » non atteinte/);
});

test('vraie liste vide : « Aucun document » reste un succès', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, run } = await recuperer({ pages: [[]] });
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(run.statut, 'succes', run.message);
});

test('téléchargement en échec passager : une reprise le récupère, aucun avertissement', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, run } = await recuperer({ pages: [[doc('p1'), doc('p2', 'ATTESTATION', '02')]], echec: { p2: 1 } });
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(r.docs.length, 2, journal.join('\n'));
  assert.equal(run.statut, 'succes', run.message);
  assert.ok(!/echec/i.test(run.message), run.message);
});

test('téléchargement en échec persistant : signalé dans le message, statut ÉCHEC, les autres documents récupérés', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, run } = await recuperer({ pages: [[doc('f1'), doc('f2', 'ATTESTATION', '03')]], echec: { f2: 99 } });
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(r.docs.length, 1, 'le document sain est récupéré');
  assert.equal(run.statut, 'echec');
  assert.match(run.message, /1 telechargement\(s\) en echec — .*ATTESTATION f2 \(HTTP 500\)/);
});

test('pagination normale sur 2 pages (dernière page à lien désactivé) : tous les documents, aucun avertissement', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, run } = await recuperer({ pages: [[doc('n1')], [doc('n2', 'ATTESTATION', '04')]] });
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(r.docs.length, 2, journal.join('\n'));
  assert.ok(!/incomplete/i.test(run.message), run.message);
});

test('lien « suivant » sans effet : liste déclarée INCOMPLÈTE', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal, run } = await recuperer({ pages: [[doc('i1')]], suivant: 'inerte' });
  assert.equal(r.ok, true, journal.join('\n'));
  assert.match(run.message, /Liste des documents incomplete \(la page 2 de la liste ne s'affiche pas\)/);
});

test('plafond de 30 pages atteint avec des pages restantes : liste déclarée INCOMPLÈTE', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const pages = Array.from({ length: 31 }, (_, i) => [doc(`c${i}`, 'ATTESTATION', '05')]);
  const { r, journal, run } = await recuperer({ pages });
  assert.equal(r.ok, true, journal.join('\n'));
  assert.match(run.message, /Liste des documents incomplete \(plafond de 30 pages atteint/);
});
