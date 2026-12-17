// Documents en double entre clients (src/doublons.js) : detection par reference d'evenement,
// retrait des copies vers la quarantaine (dossiers temporaires), et outil
// documents_en_double du connecteur (vrai client MCP contre une FAUSSE API locale).
// Cas reel (03/12/2026) : message n° 1225033478 et sa piece jointe de DESVERONNIERES SOLAL
// enregistres aussi chez DIALLO MAMADOU (juillet 2026, messagerie du dossier precedent).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { regrouperDoublons, resumerDoublons, retirerCopies } from '../src/doublons.js';

const SOLAL = { client_id: 655, client_nom: 'M DESVERONNIERES SOLAL', client_siret: '992649558' };
const DIALLO = { client_id: 439, client_nom: 'M DIALLO MAMADOU', client_siret: '851501551' };
const DIAS = { client_id: 166, client_nom: 'M DIAS CHRISTOPHE', client_siret: '503790255' };

// Base type « impots » : documents de SOLAL, leurs copies chez DIALLO 47 s plus tard, et des
// documents propres a chacun.
const base = (dir = '/srv') => [
  {
    id: 1272,
    ...SOLAL,
    eventid: 'MSG_1225033478_PJ1',
    libelle: 'PJ 15/01/2026 1447-C-SD_2025_SOLAL.pdf',
    fichier: `${dir}/SOLAL/Messagerie/15-01-2026_1447-C-SD_2025_SOLAL.pdf`,
    recupere_le: '2026-07-02 13:36:11',
  },
  {
    id: 1273,
    ...DIALLO,
    eventid: 'MSG_1225033478_PJ1',
    libelle: 'PJ 15/01/2026 1447-C-SD_2025_SOLAL.pdf',
    fichier: `${dir}/DIALLO/Messagerie/15-01-2026_1447-C-SD_2025_SOLAL.pdf`,
    recupere_le: '2026-07-02 13:36:58',
  },
  {
    id: 2595,
    ...SOLAL,
    eventid: 'MSG_1225033478',
    libelle: 'Message 15/01/2026 Déposer un document',
    fichier: `${dir}/SOLAL/Messagerie/15-01-2026_1225033478_D_poser_un_document.txt`,
    recupere_le: '2026-07-03 08:39:05',
  },
  {
    id: 2597,
    ...DIALLO,
    eventid: 'MSG_1225033478',
    libelle: 'Message 15/01/2026 Déposer un document',
    fichier: `${dir}/DIALLO/Messagerie/15-01-2026_1225033478_D_poser_un_document.txt`,
    recupere_le: '2026-07-03 08:39:52',
  },
  {
    id: 22042,
    ...SOLAL,
    eventid: 'CFE_2026_2681009064888',
    libelle: 'CFE 2026 2681009064888',
    fichier: `${dir}/SOLAL/CFE_2026_2681009064888.pdf`,
    recupere_le: '2026-11-05 08:51:05',
  },
  { id: 2600, ...DIAS, eventid: 'MSG_1115919425', libelle: 'Message 20/10/2021', fichier: `${dir}/DIAS/Messagerie/m.txt`, recupere_le: '2026-07-03 08:40:39' },
];

test('copie SOLAL -> DIALLO : détectée, original = premier enregistré', () => {
  const g = regrouperDoublons(base());
  assert.equal(g.length, 2, 'le message et sa pièce jointe');
  for (const cas of g) {
    assert.equal(cas.original.client, 'M DESVERONNIERES SOLAL');
    assert.deepEqual(
      cas.copies.map((c) => c.client),
      ['M DIALLO MAMADOU'],
    );
  }
  assert.deepEqual(g.map((x) => x.reference).sort(), ['MSG_1225033478', 'MSG_1225033478_PJ1']);
  assert.equal(g[0].reference, 'MSG_1225033478', 'le cas le plus récent en premier');
  const r = resumerDoublons(g);
  assert.equal(r.groupes, 2);
  assert.equal(r.copies, 2);
  assert.deepEqual(r.clients_touches, [{ client_id: 439, client: 'M DIALLO MAMADOU', copies: 2, originaux_de: ['M DESVERONNIERES SOLAL'] }]);
});

test('pas de faux doublon : même SIREN (fiche en double), déclarations TVA par date, sans référence', () => {
  const FICHE_BIS = { client_id: 900, client_nom: 'DESVERONNIERES SOLAL (bis)', client_siret: '99264955800010' };
  const docs = [
    { id: 1, ...SOLAL, eventid: 'MSG_1', fichier: '/a/1.txt', recupere_le: '2026-07-01 10:00:00' },
    { id: 2, ...FICHE_BIS, eventid: 'MSG_1', fichier: '/b/1.txt', recupere_le: '2026-07-01 10:01:00' },
    { id: 3, ...SOLAL, eventid: 'TVA_DECL_2026-05-05', fichier: '/a/tva.pdf', recupere_le: '2026-07-01 10:00:00' },
    { id: 4, ...DIALLO, eventid: 'TVA_DECL_2026-05-05', fichier: '/c/tva.pdf', recupere_le: '2026-07-01 10:05:00' },
    { id: 5, ...SOLAL, eventid: null, fichier: '/a/x.pdf', recupere_le: '2026-07-01 10:00:00' },
    { id: 6, ...DIALLO, eventid: '', fichier: '/c/x.pdf', recupere_le: '2026-07-01 10:05:00' },
  ];
  assert.deepEqual(regrouperDoublons(docs), []);
});

test('copie en cascade : un original, deux clients touchés ; même SIREN que l’original exclu', () => {
  const FICHE_BIS = { client_id: 901, client_nom: 'SOLAL bis', client_siret: '992649558' };
  const docs = [
    { id: 10, ...DIALLO, eventid: 'MSG_7', fichier: '/c/7.txt', recupere_le: '2026-07-02 09:00:30' },
    { id: 11, ...SOLAL, eventid: 'MSG_7', fichier: '/a/7.txt', recupere_le: '2026-07-02 09:00:00' },
    { id: 12, ...DIAS, eventid: 'MSG_7', fichier: '/d/7.txt', recupere_le: '2026-07-02 09:01:00' },
    { id: 13, ...FICHE_BIS, eventid: 'MSG_7', fichier: '/e/7.txt', recupere_le: '2026-07-02 09:02:00' },
  ];
  const [g] = regrouperDoublons(docs);
  assert.equal(g.original.document_id, 11);
  assert.deepEqual(
    g.copies.map((c) => c.document_id),
    [10, 12],
  );
});

// ---- Retrait des copies (fichiers reels dans un dossier temporaire) ----
let tmp;
before(() => {
  tmp = mkdtempSync(resolve(tmpdir(), 'doublons-'));
});
after(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const preparer = (nom) => {
  const dir = resolve(tmp, nom);
  const docs = base(dir);
  for (const d of docs) {
    mkdirSync(resolve(d.fichier, '..'), { recursive: true });
    writeFileSync(d.fichier, `contenu ${d.id}`);
  }
  return { dir, docs, quarantaineDir: resolve(dir, '_quarantaine') };
};

test('retrait : la copie part en quarantaine avec un manifeste réintégrable, l’original est intact', () => {
  const { docs, quarantaineDir } = preparer('retrait');
  const supprimees = [];
  const bilan = retirerCopies({ source: 'impots', ids: [1273, 2597], docs, supprimerLigne: (id) => supprimees.push(id), quarantaineDir });
  assert.equal(bilan.retires, 2, JSON.stringify(bilan.echecs));
  assert.deepEqual(supprimees, [1273, 2597]);
  for (const id of [1273, 2597]) assert.equal(existsSync(docs.find((d) => d.id === id).fichier), false, 'copie retirée du dossier de DIALLO');
  for (const id of [1272, 2595]) assert.equal(readFileSync(docs.find((d) => d.id === id).fichier, 'utf8'), `contenu ${id}`, 'original de SOLAL intact');
  const dossierQ = resolve(quarantaineDir, 'impots', '439_M_DIALLO_MAMADOU');
  const fichiers = readdirSync(dossierQ).sort();
  assert.deepEqual(fichiers, [
    '15-01-2026_1225033478_D_poser_un_document.txt',
    '15-01-2026_1225033478_D_poser_un_document.txt.json',
    '15-01-2026_1447-C-SD_2025_SOLAL.pdf',
    '15-01-2026_1447-C-SD_2025_SOLAL.pdf.json',
  ]);
  const meta = JSON.parse(readFileSync(resolve(dossierQ, '15-01-2026_1447-C-SD_2025_SOLAL.pdf.json'), 'utf8'));
  assert.equal(meta.source, 'impots');
  assert.equal(meta.clientId, 439);
  assert.equal(meta.eventid, 'MSG_1225033478_PJ1');
  assert.equal(meta.origine, docs.find((d) => d.id === 1273).fichier, 'réintégrable à sa place d’origine');
  assert.match(meta.raison, /Copie du document de M DESVERONNIERES SOLAL \(même référence MSG_1225033478_PJ1\) — retirée de M DIALLO MAMADOU/);
  assert.equal(bilan.details[0].original, 'M DESVERONNIERES SOLAL');
});

test('retrait refusé pour un original ou un document qui n’est pas en double', () => {
  const { docs, quarantaineDir } = preparer('refus');
  const supprimees = [];
  const bilan = retirerCopies({ source: 'impots', ids: [1272, 22042, 2600, 999999], docs, supprimerLigne: (id) => supprimees.push(id), quarantaineDir });
  assert.equal(bilan.retires, 0);
  assert.equal(bilan.echecs.length, 4);
  assert.match(bilan.echecs[0].error, /pas une copie détectée/);
  assert.deepEqual(supprimees, []);
  assert.equal(existsSync(quarantaineDir), false, 'rien déplacé');
});

test('copie qui pointe vers le MÊME fichier que l’original : seule la ligne est supprimée', () => {
  const { docs, quarantaineDir } = preparer('partage');
  const copie = docs.find((d) => d.id === 2597);
  copie.fichier = docs.find((d) => d.id === 2595).fichier;
  const supprimees = [];
  const bilan = retirerCopies({ source: 'impots', ids: [2597], docs, supprimerLigne: (id) => supprimees.push(id), quarantaineDir });
  assert.equal(bilan.retires, 1);
  assert.deepEqual(supprimees, [2597]);
  assert.equal(bilan.details[0].fichier_partage, true);
  assert.equal(bilan.details[0].en_quarantaine, false);
  assert.equal(readFileSync(copie.fichier, 'utf8'), 'contenu 2595', 'le fichier de SOLAL n’a pas bougé');
});

test('base qui refuse la suppression : le fichier revient à sa place', () => {
  const { docs, quarantaineDir } = preparer('rollback');
  const copie = docs.find((d) => d.id === 1273);
  const bilan = retirerCopies({
    source: 'impots',
    ids: [1273],
    docs,
    supprimerLigne: () => {
      throw new Error('database is locked');
    },
    quarantaineDir,
  });
  assert.equal(bilan.retires, 0);
  assert.match(bilan.echecs[0].error, /database is locked/);
  assert.equal(readFileSync(copie.fichier, 'utf8'), 'contenu 1273', 'fichier remis en place');
  assert.deepEqual(readdirSync(resolve(quarantaineDir, 'impots', '439_M_DIALLO_MAMADOU')), [], 'ni fichier ni manifeste en quarantaine');
});

test('lot : un identifiant répété n’est retiré qu’une fois, un fichier partagé n’est jamais déplacé', () => {
  const { docs, quarantaineDir } = preparer('lot');
  // Deux copies d'un meme original pointent vers le MEME fichier : la 1re ne le deplace pas
  // (l'autre ligne le reference encore), la 2e non plus (l'original le reference toujours).
  const original = docs.find((d) => d.id === 1272);
  const c1 = { ...DIAS, id: 7001, eventid: original.eventid, libelle: 'x', fichier: original.fichier, recupere_le: '2026-07-03 10:00:00' };
  const c2 = { ...DIALLO, id: 7002, eventid: original.eventid, libelle: 'x', fichier: original.fichier, recupere_le: '2026-07-03 11:00:00' };
  const supprimees = [];
  const bilan = retirerCopies({
    source: 'impots',
    ids: [7001, 7001, 7002],
    docs: [...docs, c1, c2],
    supprimerLigne: (id) => supprimees.push(id),
    quarantaineDir,
  });
  assert.equal(bilan.retires, 2);
  assert.deepEqual(supprimees, [7001, 7002]);
  assert.deepEqual(
    bilan.echecs.map((e) => e.document_id),
    [7001],
  ); // le doublon d'identifiant est refuse
  assert.ok(bilan.details.every((d) => d.fichier_partage && !d.en_quarantaine));
  assert.ok(existsSync(original.fichier));
});

test('volume : 300 copies parmi 25 000 documents en moins de 2 s (était quadratique, ~3 s)', () => {
  const docs = [];
  let id = 1;
  for (let c = 1; c <= 634; c++)
    for (let d = 0; d < 40; d++)
      docs.push({
        id: id++,
        client_id: c,
        client_nom: `S${c}`,
        client_siret: String(100000000 + c),
        eventid: `E_${c}_${d}`,
        libelle: 'L',
        fichier: `/inexistant/${c}/${d}.pdf`,
        recupere_le: '2026-01-01',
      });
  const ids = [];
  for (let k = 0; k < 300; k++) {
    const orig = docs[k * 10];
    docs.push({
      id: id++,
      client_id: orig.client_id + 1,
      client_nom: 'COPIE',
      client_siret: '999999999',
      eventid: orig.eventid,
      libelle: 'L',
      fichier: `/inexistant/copie/${k}.pdf`,
      recupere_le: '2026-02-01',
    });
    ids.push(id - 1);
  }
  const t = Date.now();
  const bilan = retirerCopies({ source: 'impots', ids, docs, supprimerLigne: () => {}, quarantaineDir: resolve(tmp, 'volume') });
  assert.equal(bilan.retires, 300);
  assert.equal(bilan.echecs.length, 0);
  assert.ok(Date.now() - t < 2000, `${Date.now() - t} ms`);
});

// ---- Outil documents_en_double du connecteur ----
let srv;
let client;
before(async () => {
  srv = createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname !== '/api/doublons') return res.writeHead(404).end('{}');
    const docs = u.searchParams.get('source') === 'urssaf' ? [] : base();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(resumerDoublons(regrouperDoublons(docs))));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  process.env.PORT = String(srv.address().port); // lu au chargement de mcp-http.js
  const { buildServer } = await import('../src/mcp-http.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const [cote1, cote2] = InMemoryTransport.createLinkedPair();
  await buildServer({ lectureSeule: true }).connect(cote1);
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(cote2);
});
after(async () => {
  await client?.close();
  srv?.close();
});

const appeler = async (args) => {
  const r = await client.callTool({ name: 'documents_en_double', arguments: args });
  assert.ok(!r.isError, r.content?.[0]?.text);
  return JSON.parse(r.content[0].text);
};

test('connecteur : documents_en_double (lecture seule) liste les copies, filtrable par client', async () => {
  const r = await appeler({});
  assert.equal(r.cas, 2);
  assert.equal(r.copies, 2);
  assert.equal(r.clients_touches[0].client, 'M DIALLO MAMADOU');
  assert.equal((await appeler({ client_id: 166 })).trouves, 0, 'DIAS : non touché');
  assert.equal((await appeler({ client_id: 655 })).trouves, 2, 'SOLAL : original des 2 cas');
  assert.equal((await appeler({ source: 'urssaf' })).cas, 0);
});
