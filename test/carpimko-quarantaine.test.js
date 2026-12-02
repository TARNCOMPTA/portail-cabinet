// Recuperation CARPIMKO d'un client (src/scraper-carpimko.js, scrapeClient) face a la
// QUARANTAINE, contre un FAUX espace adherent : les URL carpimko.com sont INTERCEPTEES
// (route du contexte), les PDF servis par un serveur local. Aucun acces au vrai site.
// Cas reel (audit du 02/12/2026) : un courrier sans le nom ni le n° du client
// (« SUITE IMPAYE DOIT REGULARISER ») repartait en quarantaine CHAQUE semaine, en une
// nouvelle copie (8 exemplaires), et le client restait en echec indefiniment.
// Chromium headless (skip si indisponible). Base data/carpimko.db : client de test cree
// puis supprime ; sa quarantaine est nettoyee.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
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

const LOGIN = '7654321';
const MDP = 'Secret!42';
const annee = new Date().getFullYear();
// Documents de l'espace, dans l'ordre d'affichage. Le courrier « impaye » ne porte ni le
// nom ni le n° du client : il part en quarantaine.
const DOCUMENTS = [
  { id: 'a1', date: `15/01/${annee}`, nom: 'APPEL DE COTISATIONS', texte: `Appel de cotisations - ZZTEST CARPIMKO - adherent ${LOGIN}` },
  { id: 'q1', date: `04/04/${annee}`, nom: 'SUITE IMPAYE DOIT REGULARISER', texte: 'Courrier de la caisse : merci de regulariser votre situation.' },
  { id: 'a2', date: `10/06/${annee}`, nom: 'ATTESTATION', texte: `Attestation - ZZTEST CARPIMKO - adherent ${LOGIN}` },
];

let srv;
let base;
let browser;
let navigateurOk = true;
let carpimko;
let scrapeClient;
let dossierQuarantaine;
let tmp;
let client;
const telecharges = [];

const html = (corps) => ({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${corps}</body></html>` });
const formulaire = html(`<form id="connexionForm" method="post" action="/Comptes/Connexion">
  <input type="text" id="Login" name="Login"><input type="password" id="MotDePasse" name="MotDePasse"><button type="submit">Se connecter</button></form>`);
const pageDocuments = () =>
  html(
    `<table>${DOCUMENTS.map((d) => `<tr><td>${d.date}</td><td>${d.nom}</td><td><a href="${base}/download?id=${d.id}">Télécharger</a></td></tr>`).join('')}</table>`,
  );

// Navigateur « prete » a scrapeClient (opts.browser) : chaque contexte cree intercepte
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
  ({ QUARANTAINE_DIR: dossierQuarantaine } = await import('../src/quarantaine.js'));
  tmp = mkdtempSync(resolve(tmpdir(), 'carpimko-quarantaine-'));
  client = carpimko.createClient({ nom: 'ZZTEST CARPIMKO', login: LOGIN, password: MDP, dossier: tmp });
  srv = createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const d = DOCUMENTS.find((x) => x.id === u.searchParams.get('id'));
    if (u.pathname !== '/download' || !d) return res.writeHead(404).end();
    telecharges.push(d.id);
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
  if (client) {
    carpimko.deleteClient(client.id);
    const dir = resolve(dossierQuarantaine, 'carpimko');
    let dossiers = [];
    try {
      dossiers = readdirSync(dir);
    } catch {
      /* rien en quarantaine */
    }
    for (const d of dossiers) if (d.startsWith(`${client.id}_`)) rmSync(resolve(dir, d), { recursive: true, force: true });
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const recuperer = async () => {
  const journal = [];
  const r = await scrapeClient({ ...client, login: LOGIN, password: MDP }, { browser: navigateurFaux(), tousDocuments: true, onLog: (m) => journal.push(m) });
  return { r, journal };
};
const pdfsEnQuarantaine = () => {
  const dir = resolve(dossierQuarantaine, 'carpimko');
  try {
    return readdirSync(dir)
      .filter((d) => d.startsWith(`${client.id}_`))
      .flatMap((d) => readdirSync(resolve(dir, d)).filter((f) => f.endsWith('.pdf')));
  } catch {
    return [];
  }
};
const dernierRun = () => carpimko.listRuns(50, null, client.id)[0];

test('1er passage : le courrier sans identifiant part en quarantaine, les autres sont récupérés', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const { r, journal } = await recuperer();
  assert.equal(r.ok, true, journal.join('\n'));
  assert.equal(r.docs.length, 2, journal.join('\n'));
  assert.deepEqual(telecharges, ['a1', 'q1', 'a2']);
  assert.equal(pdfsEnQuarantaine().length, 1);
  assert.equal(dernierRun().statut, 'echec', 'nouvelle quarantaine : signalée');
});

test('passage suivant : le courrier déjà en quarantaine n’est plus retéléchargé, le client n’est plus en échec', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  telecharges.length = 0;
  const { r, journal } = await recuperer();
  assert.equal(r.ok, true, journal.join('\n'));
  assert.deepEqual(telecharges, [], 'rien n’est retéléchargé');
  assert.equal(pdfsEnQuarantaine().length, 1, 'toujours un seul exemplaire en quarantaine');
  assert.ok(
    journal.some((m) => /Deja en quarantaine : .*SUITE IMPAYE/.test(m)),
    journal.join('\n'),
  );
  const run = dernierRun();
  assert.equal(run.statut, 'succes', run.message);
  assert.match(run.message, /2 deja present\(s\).*1 deja en quarantaine/);
});
