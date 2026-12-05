// Correctifs de l'audit de securite du 05/12/2026 (version 1.13.35), testes sans serveur :
// connecteurs coupes au changement de mot de passe, enregistrements publics qui n'evincent
// plus les connecteurs en service, outils reserves aux administrateurs, archive de mise a
// jour limitee au depot, noms « .. », tag GCM tronque, secrets MyUnisoft lies a leur hote.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import * as oauthDb from '../src/oauth-db.js';
import { getSetting, setSetting } from '../src/db.js';

const jetonsCrees = [];
const clientsCrees = [];
after(() => {
  for (const id of clientsCrees) oauthDb.supprimerClient(id);
});

const jeton = (client_id, user_id) => {
  const t = 'zztest-audit-' + crypto.randomBytes(8).toString('hex');
  oauthDb.saveToken({ access_token: t, refresh_token: `${t}-r`, client_id, user_id, scope: 'mcp', expires_at: Date.now() + 60000 });
  jetonsCrees.push(t);
  return t;
};
const clientDcr = () => {
  const id = 'dcr-zztest-audit-' + crypto.randomBytes(4).toString('hex');
  oauthDb.createClient({ client_id: id, client_secret: null, redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], name: 'ZZTest audit', statique: 0 });
  clientsCrees.push(id);
  return id;
};

test('mot de passe changé / compte coupé : tous les jetons OAuth du collaborateur sont révoqués', () => {
  const c = clientDcr();
  const a = jeton(c, 990001);
  const b = jeton(c, 990001);
  const autre = jeton(c, 990002);
  oauthDb.revoquerJetonsUtilisateur(990001);
  assert.equal(oauthDb.getByAccess(a), null);
  assert.equal(oauthDb.getByRefresh(`${b}-r`), null, 'refresh compris : plus de renouvellement');
  assert.ok(oauthDb.getByAccess(autre), 'les autres collaborateurs gardent leurs connecteurs');
});

test('enregistrement public (DCR) : la purge n’évince jamais un connecteur qui a des jetons', () => {
  const enService = clientDcr();
  const inutilise = clientDcr();
  jeton(enService, 990003);
  oauthDb.purgerClientsDcr(0);
  assert.ok(oauthDb.getClient(enService), 'connecteur en service conservé');
  assert.equal(oauthDb.getClient(inutilise), null, 'client jamais utilisé purgé');
});

test('MCP : diagnostic_ir (données personnelles, route admin) réservé aux administrateurs', async () => {
  const { buildServer, OUTILS_ADMIN } = await import('../src/mcp-http.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const outils = async (opts) => {
    const [x, y] = InMemoryTransport.createLinkedPair();
    await buildServer(opts).connect(x);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(y);
    const noms = (await client.listTools()).tools.map((t) => t.name);
    await client.close();
    return noms;
  };
  const membre = await outils({ admin: false });
  const admin = await outils({ admin: true });
  assert.ok(OUTILS_ADMIN.has('diagnostic_ir'));
  assert.ok(!membre.includes('diagnostic_ir'), 'absent pour un collaborateur ou une clé non admin');
  assert.ok(admin.includes('diagnostic_ir'), 'présent pour un administrateur');
  assert.ok(!(await outils({})).includes('diagnostic_ir'), 'par défaut : pas admin');
});

test('mise à jour : l’archive doit venir du même dossier du dépôt que le manifeste', async () => {
  const { urlArchiveAutorisee } = await import('../src/update.js');
  const M = 'https://raw.githubusercontent.com/TARNCOMPTA/portail-cabinet/main/update/version.json';
  const ok = 'https://raw.githubusercontent.com/TARNCOMPTA/portail-cabinet/main/update/app.zip';
  assert.equal(urlArchiveAutorisee(ok, M), ok);
  assert.equal(urlArchiveAutorisee('app.zip', M), ok, 'URL relative au manifeste');
  for (const mauvaise of [
    'https://evil.example/app.zip',
    'https://raw.githubusercontent.com/AUTRE/depot/main/update/app.zip',
    'https://raw.githubusercontent.com/TARNCOMPTA/portail-cabinet/main/update/../../x/app.zip',
    'https://raw.githubusercontent.com/TARNCOMPTA/portail-cabinet/main/update.evil/app.zip',
    'javascript:alert(1)',
  ])
    assert.throws(() => urlArchiveAutorisee(mauvaise, M), /hors du depot/, mauvaise);
});

test('noms « . » / « .. » venus d’un client ou d’un site : jamais un chemin qui remonte', async () => {
  const { sanitize } = await import('../src/scraper-commun.js');
  assert.equal(sanitize('..'), '_');
  assert.equal(sanitize('.'), '_');
  assert.equal(sanitize('..\\..\\Startup'), '.._.._Startup', 'antislash neutralisé');
  assert.equal(sanitize('15-01-2026'), '15-01-2026', 'dates et noms usuels inchangés');
  assert.equal(sanitize('M DUPONT.pdf'), 'M_DUPONT.pdf');

  const { entreesZip } = await import('../src/zip-flux.js');
  const dir = mkdtempSync(resolve(tmpdir(), 'audit-zip-'));
  try {
    const f = resolve(dir, 'avis.pdf');
    writeFileSync(f, '%PDF-1.4');
    const r = entreesZip([{ source: 'impots', id: 1 }], { impots: () => ({ fichier: f, client_nom: '..' }) });
    assert.deepEqual(
      r.entrees.map((e) => e.nom),
      ['_/avis.pdf'],
      'pas d’entrée « ../avis.pdf » (zip-slip)',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chiffrement : un tag GCM tronqué est refusé', async () => {
  const { encrypt, decrypt } = await import('../src/crypto.js');
  const c = encrypt('mot de passe client');
  assert.equal(decrypt(c), 'mot de passe client');
  const [iv, tag, data] = c.split(':');
  assert.equal(decrypt([iv, tag.slice(0, 8), data].join(':')), '', 'tag de 4 octets : refusé');
});

test('MyUnisoft : changer d’hôte efface le jeton et le secret (sauf s’ils sont ressaisis)', async () => {
  const { enregistrerMyunisoft, etatMyunisoft, BASE_PAR_DEFAUT } = await import('../src/myunisoft.js');
  const cles = ['myunisoft_base_url', 'myunisoft_token_enc', 'myunisoft_secret_tiers_enc'];
  const avant = Object.fromEntries(cles.map((k) => [k, getSetting(k, '')]));
  try {
    enregistrerMyunisoft({ base_url: '', token: 'jeton-test', secret_tiers: 'secret-test' });
    assert.equal(etatMyunisoft().token_defini, true);
    enregistrerMyunisoft({ base_url: `${BASE_PAR_DEFAUT}/` });
    assert.equal(etatMyunisoft().token_defini, true, 'même hôte : secrets conservés');
    enregistrerMyunisoft({ base_url: 'https://serveur-pirate.example/api' });
    assert.equal(etatMyunisoft().token_defini, false, 'nouvel hôte : jeton effacé');
    assert.equal(etatMyunisoft().secret_tiers_defini, false, 'nouvel hôte : secret effacé');
    enregistrerMyunisoft({ base_url: BASE_PAR_DEFAUT, token: 'nouveau-jeton' });
    assert.equal(etatMyunisoft().token_defini, true, 'jeton ressaisi avec le changement : gardé');
  } finally {
    for (const k of cles) setSetting(k, avant[k] || '');
  }
});
