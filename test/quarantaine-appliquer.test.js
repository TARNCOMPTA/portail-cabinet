// POST /api/quarantaine/appliquer de bout en bout (src/routes/quarantaine.js) : vrais PDF dans la
// quarantaine, vraie base impots, analyse puis application. Les « client » sont remis en place et
// enregistres (en une transaction), les « autre » supprimes. Client de test cree puis supprime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { Buffer } from 'node:buffer';
import express from 'express';
import { createClient, deleteClient, listDocuments } from '../src/db.js';
import { QUARANTAINE_DIR } from '../src/quarantaine.js';
import { installerQuarantaine } from '../src/routes/quarantaine.js';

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

let srv, base, tmp, client, dossierQuarantaine, autre;
const SIREN = '987654321';

before(async () => {
  tmp = mkdtempSync(resolve(tmpdir(), 'appliquer-'));
  client = createClient({ nom: 'ZZTEST APPLIQUER', siret: `${SIREN}00019` });
  autre = createClient({ nom: 'ZZTEST AUTRE SOCIETE', siret: '123456782' + '00011' });
  dossierQuarantaine = resolve(QUARANTAINE_DIR, 'impots', `${client.id}_ZZTEST_APPLIQUER`);
  mkdirSync(dossierQuarantaine, { recursive: true });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { id: 1, role: 'admin' };
    next();
  });
  installerQuarantaine(app);
  srv = app.listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => {
  srv?.close();
  rmSync(tmp, { recursive: true, force: true });
  rmSync(dossierQuarantaine, { recursive: true, force: true });
  if (client) deleteClient(client.id);
  if (autre) deleteClient(autre.id);
});

// Depose un document en quarantaine, avec manifeste (origine = dossier temporaire du client).
function deposer(nom, texte, eventid) {
  const chemin = resolve(dossierQuarantaine, nom);
  writeFileSync(chemin, pdf(texte));
  const origine = resolve(tmp, 'client', nom);
  writeFileSync(
    `${chemin}.json`,
    JSON.stringify({
      source: 'impots',
      clientId: client.id,
      clientNom: client.nom,
      origine,
      libelle: `Document ${nom}`,
      eventid,
      raison: 'rejet de test',
      date: new Date().toISOString(),
    }),
  );
  return { chemin, origine };
}
const analyser = async () => {
  await fetch(`${base}/api/quarantaine/analyser`, { method: 'POST' });
  for (let i = 0; i < 200; i++) {
    const t = await (await fetch(`${base}/api/quarantaine/tri`)).json();
    if (!t.actif && t.fini_le) return t;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('analyse trop longue');
};

test('appliquer : les « client » sont remis en place et enregistres, les « autre » supprimes', async () => {
  mkdirSync(resolve(tmp, 'client'), { recursive: true });
  const bons = [1, 2, 3].map((i) =>
    deposer(`avis-${i}.pdf`, `Avis ZZTEST APPLIQUER SIREN ${SIREN} document ${i} adresse 12 rue des Lilas 81000 ALBI`, `EV_${i}`),
  );
  const etranger = deposer('etranger.pdf', 'Avis ZZTEST AUTRE SOCIETE SIREN 123 456 782 adresse 3 rue des Fleurs 81000 ALBI montant', 'EV_9');
  // Le numero 123 456 782 est celui d'un AUTRE client du portefeuille, dont le nom figure aussi dans le document.
  assert.ok(autre.id);

  const t = await analyser();
  assert.equal(t.compte.client, 3, JSON.stringify(t.compte));
  assert.equal(t.compte.autre, 1, JSON.stringify(t.compte));

  const rep = await fetch(`${base}/api/quarantaine/appliquer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ verdicts: ['client', 'autre'] }),
  });
  assert.equal(rep.status, 200);
  const bilan = await rep.json();
  assert.equal(bilan.reintegres, 3, JSON.stringify(bilan));
  assert.equal(bilan.supprimes, 1, JSON.stringify(bilan));
  assert.equal(bilan.echecs, 0, JSON.stringify(bilan));

  for (const b of bons) {
    assert.ok(existsSync(b.origine), 'remis a sa place dans le dossier du client');
    assert.ok(!existsSync(b.chemin) && !existsSync(`${b.chemin}.json`), 'sorti de la quarantaine');
  }
  assert.ok(!existsSync(etranger.chemin) && !existsSync(`${etranger.chemin}.json`), 'document d’un autre client supprime');
  const docs = listDocuments(client.id);
  assert.deepEqual(docs.map((d) => d.eventid).sort(), ['EV_1', 'EV_2', 'EV_3'], 'lignes recreees en base');
});
