// Avis CFE / taxe fonciere (src/scraper-impots.js, telechargerAvis) : le « numero » lu sur la
// ligne du tableau n'est pas toujours propre a l'avis. Pour un client MENSUALISE, c'est le
// numero de son contrat de prelevement mensuel, identique d'une annee sur l'autre (cas reel :
// SARL EXEMPLE, « M0 81 0000000 25 » -> 081000000025 sur les avis 2025 et 2026). Sans
// l'annee dans l'identifiant, l'avis 2026 passait pour deja present et n'etait jamais
// telecharge. Faux tableau d'avis servi en local : aucun acces au vrai site. Chromium
// headless (skip si indisponible). Base data/impots.db : client de test cree puis supprime.
/* global document, window */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, basename } from 'node:path';
import { Buffer } from 'node:buffer';

const exe = () => (process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const SIREN = '933333339';
const CONTRAT = '081000000025'; // numero de contrat de prelevement mensuel, le meme chaque annee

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

// Lignes du tableau des avis (comme ADELIE : annee, intitule, numero, lien).
const AVIS = [
  { id: 'a2026', annee: '2026', numero: CONTRAT, intitule: 'Avis de CFE - etablissement principal' },
  { id: 'b2026', annee: '2026', numero: CONTRAT, intitule: 'Avis de CFE - second etablissement' },
  { id: 'a2025', annee: '2025', numero: CONTRAT, intitule: 'Avis de CFE' },
  { id: 'a2024', annee: '2024', numero: '2400000000001', intitule: 'Avis de CFE' },
];
const telecharges = [];

function site() {
  return createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/avis') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      const lignes = AVIS.map(
        (a) => `<tr><td>${a.annee}</td><td>${a.intitule}</td><td>${a.numero}</td><td><a href="/pdf?id=${a.id}">Télécharger</a></td></tr>`,
      ).join('');
      return res.end(`<!doctype html><html><body><table id="tab_avis">${lignes}</table></body></html>`);
    }
    if (u.pathname === '/pdf') {
      const a = AVIS.find((x) => x.id === u.searchParams.get('id'));
      telecharges.push(a.id);
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="avis_${a.id}.pdf"` });
      return res.end(pdf(`Avis d impot ${a.annee} cotisation fonciere des entreprises - SARL ZZTEST AVIS - SIREN ${SIREN}`));
    }
    res.writeHead(404).end();
  });
}

let srv;
let base;
let browser;
let navigateurOk = true;
let db;
let telechargerAvis;
let client;
let dir;

before(async () => {
  srv = site();
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
  db = await import('../src/db.js');
  ({ telechargerAvis } = await import('../src/scraper-impots.js'));
  client = db.createClient({ nom: 'SARL ZZTEST AVIS', siret: SIREN });
  dir = mkdtempSync(resolve(tmpdir(), 'impots-avis-'));
  // Avis 2025 deja recupere AVANT la correction : identifiant sans l'annee (numero de contrat).
  const f2025 = resolve(dir, `CFE_2025_${CONTRAT}.pdf`);
  writeFileSync(f2025, pdf(`Avis 2025 - SIREN ${SIREN}`));
  db.addDocument(client.id, { libelle: `CFE 2025 ${CONTRAT}`, fichier: f2025, eventid: `CFE_${CONTRAT}` });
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
  if (client) db.deleteClient(client.id);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function passage() {
  const context = await browser.newContext();
  const page = await context.newPage();
  const journal = [];
  try {
    await page.goto(`${base}/avis`);
    const r = await telechargerAvis(page, client, dir, 'CFE', '#tab_avis', 15000, (m) => journal.push(m));
    return { ...r, journal };
  } finally {
    await context.close();
  }
}
const fichiersEnBase = () => db.listDocuments(client.id).map((d) => basename(d.fichier));

test('client mensualisé : l’avis 2026 (même numéro de contrat que 2025) est téléchargé', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const r = await passage();
  assert.deepEqual(telecharges.sort(), ['a2024', 'a2026', 'b2026'], r.journal.join('\n'));
  assert.equal(r.existants, 1, 'l’avis 2025 déjà présent est reconnu');
  assert.ok(existsSync(resolve(dir, `CFE_2026_${CONTRAT}.pdf`)));
  assert.ok(existsSync(resolve(dir, `CFE_2026_${CONTRAT}_2.pdf`)), 'second avis 2026 au même numéro : distingué');
  assert.equal(fichiersEnBase().filter((f) => f === `CFE_2025_${CONTRAT}.pdf`).length, 1, 'pas de doublon pour l’avis 2025');
});

test('passage suivant : tout est reconnu, rien n’est retéléchargé ni dupliqué', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  telecharges.length = 0;
  const avant = fichiersEnBase().length;
  const r = await passage();
  assert.deepEqual(telecharges, [], r.journal.join('\n'));
  assert.equal(r.existants, 4);
  assert.equal(fichiersEnBase().length, avant);
});

// Tableau tel que releve le 26/12/2026 : « PAYER » sur l'avis encore payable, references avec une
// lettre. Un clic sur PAYER est compte par la page.
const lignePayable = (a, i) =>
  `<tr><td>${a.annee}</td><td>${a.ref}</td><td><a href="/pdf?id=${a.id}">Rôle général</a></td><td>${a.payer ? `<a href="#" id="p${i}" onclick="window.payes=(window.payes||0)+1;return false">${a.payer}</a>` : ''}</td></tr>`;
async function surTableau(avis, prefixe, { entete = '', cible = client, dossier = dir } = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const journal = [];
  try {
    await page.goto(`${base}/avis`);
    await page.evaluate((h) => (document.body.innerHTML = h), `<table>${entete}<tbody id="tab_avis">${avis.map(lignePayable).join('')}</tbody></table>`);
    const t0 = Date.now();
    const r = await telechargerAvis(page, cible, dossier, prefixe, '#tab_avis', 4000, (m) => journal.push(m));
    return { ...r, journal, duree: Date.now() - t0, payes: await page.evaluate(() => window.payes || 0) };
  } finally {
    await context.close();
  }
}

test('bouton PAYER : jamais cliqué, aucune attente, l’avis de la ligne est bien téléchargé', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  telecharges.length = 0;
  const r = await surTableau([{ id: 'a2026', annee: '2026', ref: '2600000000011', payer: 'PAYER' }], 'CFE');
  assert.equal(r.payes, 0);
  assert.deepEqual(telecharges, ['a2026']);
  assert.equal(r.docs.length, 1, r.journal.join('\n'));
  assert.ok(r.duree < 4000, `aucune attente de téléchargement (${r.duree} ms)`);
});

test('colonne « Paiement » (taxe foncière) : lien sans libellé jamais cliqué', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const entete = '<thead><tr><th>Année</th><th>Référence</th><th>Avis principal</th><th>Paiement</th></tr></thead>';
  const r = await surTableau([{ id: 'a2026', annee: '2026', ref: '2600000000012', payer: '€' }], 'TF', { entete });
  assert.equal(r.payes, 0);
  assert.equal(r.docs.length, 1, r.journal.join('\n'));
});

test('référence avec une lettre : lue, et l’avis déjà classé sous un rang n’est pas retéléchargé', async (t) => {
  if (!navigateurOk) return t.skip('Chromium indisponible');
  const autre = db.createClient({ nom: 'SARL ZZTEST AVIS RANG', siret: SIREN });
  const dossier = mkdtempSync(resolve(tmpdir(), 'impots-avis-rang-'));
  try {
    db.addDocument(autre.id, { libelle: 'CFE 2025 CFE3', fichier: resolve(dossier, 'CFE_2025_CFE3.pdf'), eventid: 'CFE_2025_CFE3' });
    telecharges.length = 0;
    const avis = [
      { id: 'a2026', annee: '2026', ref: '2600V00000001' },
      { id: 'a2025', annee: '2025', ref: '2500V00000001' },
    ];
    const r = await surTableau(avis, 'CFE', { cible: autre, dossier });
    assert.deepEqual(telecharges, ['a2026'], r.journal.join('\n'));
    assert.equal(r.existants, 1);
    assert.ok(db.getDocumentByEventid(autre.id, 'CFE_2026_2600V00000001'));
    // Deux avis de ce type la meme annee : impossible de savoir lequel est « CFE3 », on ne perd rien.
    telecharges.length = 0;
    await surTableau([avis[1], { id: 'a2024', annee: '2025', ref: '2500V00000002' }], 'CFE', { cible: autre, dossier });
    assert.deepEqual(telecharges.sort(), ['a2024', 'a2025']);
  } finally {
    db.deleteClient(autre.id);
    rmSync(dossier, { recursive: true, force: true });
  }
});
