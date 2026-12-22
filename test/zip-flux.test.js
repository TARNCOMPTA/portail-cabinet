// Archive ZIP en flux du telechargement groupe (src/zip-flux.js) : relue par JSZip (CRC
// verifies) et par le module zipfile de Python (s'il est disponible), y compris avec les
// structures ZIP64 forcees (utilisees au-dela de 4 Go ou 65 535 fichiers).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import JSZip from 'jszip';
import { fluxZip, entreesZip, ZIP_MAX_DOCUMENTS } from '../src/zip-flux.js';

let tmp;
const contenus = {};
before(() => {
  tmp = mkdtempSync(resolve(tmpdir(), 'zip-flux-'));
  contenus['avis.pdf'] = Buffer.from('%PDF-1.4 avis CFE');
  contenus['é accentué.txt'] = Buffer.from('Message de la DGFiP — réponse', 'utf8');
  contenus['vide.pdf'] = Buffer.alloc(0);
  contenus['gros.pdf'] = randomBytes(3 * 1024 * 1024 + 17); // plusieurs morceaux de lecture
  for (const [nom, buf] of Object.entries(contenus)) writeFileSync(resolve(tmp, nom), buf);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const lire = async (flux) => {
  const morceaux = [];
  for await (const m of flux) morceaux.push(m);
  return Buffer.concat(morceaux);
};
const entrees = () => [
  { nom: 'SAS EXEMPLAÏ/avis.pdf', fichier: resolve(tmp, 'avis.pdf') },
  { nom: 'SAS EXEMPLAÏ/é accentué.txt', fichier: resolve(tmp, 'é accentué.txt') },
  { nom: 'SARL FICTIVE/vide.pdf', fichier: resolve(tmp, 'vide.pdf') },
  { nom: 'SARL FICTIVE/gros.pdf', fichier: resolve(tmp, 'gros.pdf') },
  { nom: 'SARL FICTIVE/disparu.pdf', fichier: resolve(tmp, 'disparu.pdf') }, // supprime depuis
];
const pythonVerifie = (buf, attendu) => {
  const py = spawnSync('python3', ['--version']);
  if (py.status !== 0) return null; // python indisponible : verification sautee
  const f = resolve(tmp, `archive-${Date.now()}.zip`);
  writeFileSync(f, buf);
  const code =
    'import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename:i.file_size for i in z.infolist()}))';
  const r = spawnSync('python3', ['-I', '-c', code, f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), attendu);
  return true;
};

for (const forcerZip64 of [false, true]) {
  test(`fluxZip${forcerZip64 ? ' (ZIP64 forcé)' : ''} : archive valide, contenus et noms UTF-8 intacts, fichier disparu sauté`, async () => {
    const buf = await lire(fluxZip(entrees(), { forcerZip64 }));
    const zip = await JSZip.loadAsync(buf, { checkCRC32: true });
    const noms = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    assert.deepEqual(noms.sort(), ['SARL FICTIVE/gros.pdf', 'SARL FICTIVE/vide.pdf', 'SAS EXEMPLAÏ/avis.pdf', 'SAS EXEMPLAÏ/é accentué.txt']);
    for (const n of noms) assert.ok((await zip.file(n).async('nodebuffer')).equals(contenus[n.split('/')[1]]), n);
    const attendu = Object.fromEntries(noms.map((n) => [n, contenus[n.split('/')[1]].length]));
    pythonVerifie(buf, attendu);
  });
}

test('fluxZip : aucune entrée -> archive vide valide', async () => {
  const buf = await lire(fluxZip([]));
  assert.equal(buf.length, 22, 'seul l’enregistrement de fin');
  const zip = await JSZip.loadAsync(buf);
  assert.equal(Object.keys(zip.files).length, 0);
});

test('entreesZip : rangement par client, noms uniques, doublons et fichiers manquants', () => {
  const docs = {
    1: { fichier: resolve(tmp, 'avis.pdf'), client_nom: 'SAS EXEMPLAÏ' },
    2: { fichier: resolve(tmp, 'avis.pdf'), client_nom: 'SAS EXEMPLAÏ' }, // meme nom de fichier
    3: { fichier: resolve(tmp, 'absent.pdf'), client_nom: 'SAS EXEMPLAÏ' },
    4: { fichier: resolve(tmp, 'vide.pdf'), client_nom: 'A/B:C' },
  };
  const r = entreesZip(
    [
      { source: 'impots', id: 1 },
      { source: 'impots', id: 1 }, // demande deux fois
      { source: 'impots', id: 2 },
      { source: 'impots', id: 3 },
      { source: 'impots', id: 4 },
      { source: 'impots', id: 99 },
    ],
    { impots: (id) => docs[id] },
  );
  assert.equal(r.erreur, undefined);
  assert.deepEqual(
    r.entrees.map((e) => e.nom),
    ['SAS EXEMPLAÏ/avis.pdf', 'SAS EXEMPLAÏ/avis (2).pdf', 'A_B_C/vide.pdf'],
  );
  assert.equal(r.manquants, 2);
});

test('entreesZip : refus explicites (vide, source inconnue, trop de documents)', () => {
  assert.match(entreesZip([], {}).erreur, /Aucun document/);
  assert.match(entreesZip([{ source: 'x', id: 1 }], { impots: () => null }).erreur, /Source inconnue/);
  const trop = Array.from({ length: ZIP_MAX_DOCUMENTS + 1 }, (_, i) => ({ source: 'impots', id: i }));
  assert.match(entreesZip(trop, { impots: () => null }).erreur, /Trop de documents/);
});
