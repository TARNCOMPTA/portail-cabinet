// « Logiciels connectes » : cles API nommees (une par logiciel) et connecteurs MCP OAuth
// (src/oauth-db.js, src/auth.js, src/oauth.js, src/mcp-http.js). Ce qui est verifie, ce
// sont les points ou une erreur ouvrirait un acces : cle revoquee ou expiree encore
// acceptee, cle « lecture seule » qui modifie, cle qui gere les cles, connecteur dont
// l'ancien secret ou les anciens jetons restent valables, outil d'ecriture visible en MCP
// lecture seule. Base data/oauth.db (et data/portail.db pour la migration) : lignes de
// test creees puis supprimees.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import express from 'express';
import * as oauthDb from '../src/oauth-db.js';
import { getSetting, setSetting, createUser, deleteUser } from '../src/db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const brut = new DatabaseSync(resolve(__dirname, '..', 'data', 'oauth.db'));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Migration : l'ancienne cle unique doit etre posee AVANT le chargement de src/auth.js
// (la reprise se fait a l'import). Import dynamique pour garder cet ordre.
const ANCIENNE = 'zztest-ancienne-cle-' + crypto.randomBytes(8).toString('hex');
let auth;
let oauth;
let srv;
let base;
const aNettoyer = [];
const connecteursANettoyer = [];
let userId;

before(async () => {
  setSetting('api_key', '');
  setSetting('api_key_hash', sha(ANCIENNE));
  auth = await import('../src/auth.js');
  oauth = await import('../src/oauth.js');
  const app = express();
  app.use(express.json());
  // Comme server.js : /mcp a sa propre garde et est monte AVANT la porte de session.
  app.post('/mcp', oauth.requireAccesMcp, (req, res) => res.json(req.accesMcp));
  app.use(auth.requireAuth);
  app.get('/api/x', (req, res) => res.json({ role: req.user.role, nom: req.user.nom, viaApiKey: !!req.user.viaApiKey }));
  app.post('/api/x', (req, res) => res.json({ ok: true, role: req.user.role }));
  app.post('/api/documents/lien', (req, res) => res.json({ ok: true }));
  app.get('/api/admin', auth.requireAdmin, auth.requireSessionHumaine, (req, res) => res.json({ ok: true }));
  srv = app.listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
  userId = createUser({ email: `zztest-acces-${Date.now()}@test.local`, nom: 'ZZTest', password_hash: 'x', role: 'membre' }).id;
});
after(() => {
  srv?.close();
  for (const id of aNettoyer) oauthDb.supprimerCleApi(id);
  brut.prepare('DELETE FROM cles_api WHERE hash = ?').run(sha(ANCIENNE));
  for (const c of connecteursANettoyer) brut.prepare('DELETE FROM clients WHERE client_id = ?').run(c);
  if (userId) deleteUser(userId);
});

const cle = (droits, opts = {}) => {
  const r = oauthDb.creerCleApi({ nom: `ZZTest ${droits}`, droits, creePar: 'test', ...opts });
  aNettoyer.push(r.id);
  return r;
};
const appel = (chemin, { methode = 'GET', entetes = {} } = {}) =>
  fetch(`${base}${chemin}`, { method: methode, headers: { 'content-type': 'application/json', ...entetes }, body: methode === 'GET' ? undefined : '{}' });

test('l’ancienne clé unique est reprise (droits admin) et continue de fonctionner', async () => {
  assert.equal(getSetting('api_key_hash', ''), '', 'le réglage historique est vidé');
  const reprise = oauthDb.trouverCleApi(ANCIENNE);
  assert.ok(reprise, 'la clé historique est devenue une clé nommée');
  assert.equal(reprise.droits, 'admin');
  const r = await appel('/api/x', { entetes: { 'X-API-Key': ANCIENNE } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).role, 'admin');
  assert.equal(oauthDb.importerCleHistorique(sha(ANCIENNE)), null, 'pas de doublon si la reprise se rejoue');
});

test('nouvelle clé : préfixe pc_, seul le hachage est stocké, visible une fois', () => {
  const k = cle('lecture');
  assert.match(k.cle, /^pc_[A-Za-z0-9_-]{40,}$/);
  assert.equal(k.prefixe, k.cle.slice(0, 10));
  const ligne = brut.prepare('SELECT * FROM cles_api WHERE id = ?').get(k.id);
  assert.equal(ligne.hash, sha(k.cle));
  assert.ok(!JSON.stringify(ligne).includes(k.cle), 'la clé en clair n’est nulle part en base');
  assert.ok(!('cle' in oauthDb.getCleApi(k.id)) && !('hash' in oauthDb.getCleApi(k.id)), 'ni clé ni hachage dans les lectures');
});

test('clé « lecture seule » : consulte, prépare un téléchargement, mais ne modifie rien', async () => {
  const k = cle('lecture');
  const h = { 'X-API-Key': k.cle };
  assert.equal((await appel('/api/x', { entetes: h })).status, 200);
  assert.equal((await appel('/api/documents/lien', { methode: 'POST', entetes: h })).status, 200, 'lien de téléchargement autorisé');
  const refus = await appel('/api/x', { methode: 'POST', entetes: h });
  assert.equal(refus.status, 403);
  assert.match((await refus.json()).error, /lecture seule/);
  for (const m of ['PUT', 'PATCH', 'DELETE']) assert.equal(auth.refusLectureSeule(m, '/api/x') !== '', true, m);
});

test('clé « collaborateur » = membre (pas admin) ; clé « admin » = admin ; en-tête Bearer accepté', async () => {
  const c = cle('collaborateur');
  const r = await appel('/api/x', { methode: 'POST', entetes: { Authorization: `Bearer ${c.cle}` } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).role, 'membre');
  assert.equal((await appel('/api/admin', { entetes: { 'X-API-Key': c.cle } })).status, 403, 'pas de réglage admin');
  const a = cle('admin');
  assert.equal((await (await appel('/api/x', { entetes: { 'X-API-Key': a.cle } })).json()).role, 'admin');
});

test('gestion des accès : refusée à toute clé, même administrateur', async () => {
  const a = cle('admin');
  const r = await appel('/api/admin', { entetes: { 'X-API-Key': a.cle } });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /session ouverte/);
});

test('clé révoquée, expirée ou supprimée : refusée immédiatement', async () => {
  const k = cle('admin');
  assert.equal((await appel('/api/x', { entetes: { 'X-API-Key': k.cle } })).status, 200);
  oauthDb.revoquerCleApi(k.id);
  assert.equal(oauthDb.getCleApi(k.id).etat, 'revoquee');
  assert.equal((await appel('/api/x', { entetes: { 'X-API-Key': k.cle } })).status, 401);

  const e = cle('admin', { expireJours: 30 });
  assert.ok(e.expire_le, 'date d’expiration posée');
  assert.equal((await appel('/api/x', { entetes: { 'X-API-Key': e.cle } })).status, 200);
  brut.prepare("UPDATE cles_api SET expire_le = datetime('now', '-1 minute') WHERE id = ?").run(e.id);
  assert.equal(oauthDb.getCleApi(e.id).etat, 'expiree');
  assert.equal((await appel('/api/x', { entetes: { 'X-API-Key': e.cle } })).status, 401);

  const s = cle('admin');
  oauthDb.supprimerCleApi(s.id);
  assert.equal((await appel('/api/x', { entetes: { 'X-API-Key': s.cle } })).status, 401);
  assert.equal((await appel('/api/x', { entetes: { 'X-API-Key': 'pc_inventee' } })).status, 401);
});

test('changement de droits et dernière utilisation (date + IP)', async () => {
  const k = cle('admin');
  oauthDb.modifierCleApi(k.id, { droits: 'lecture', nom: 'ZZTest renommée' });
  assert.equal((await appel('/api/x', { methode: 'POST', entetes: { 'X-API-Key': k.cle } })).status, 403, 'passée en lecture seule');
  const l = oauthDb.getCleApi(k.id);
  assert.equal(l.nom, 'ZZTest renommée');
  assert.ok(l.derniere_utilisation, 'date de dernière utilisation notée');
  assert.match(l.derniere_ip || '', /127\.0\.0\.1/);
});

test('/mcp : clé API acceptée (Bearer ou X-API-Key), lecture seule transmise ; sans clé : défi OAuth', async () => {
  const l = cle('lecture');
  const c = cle('collaborateur');
  const r1 = await appel('/mcp', { methode: 'POST', entetes: { Authorization: `Bearer ${l.cle}` } });
  assert.equal(r1.status, 200);
  assert.deepEqual(await r1.json(), { type: 'cle', logiciel: 'ZZTest lecture', lectureSeule: true, admin: false });
  const r2 = await appel('/mcp', { methode: 'POST', entetes: { 'X-API-Key': c.cle } });
  assert.deepEqual(await r2.json(), { type: 'cle', logiciel: 'ZZTest collaborateur', lectureSeule: false, admin: false });
  const a = cle('admin');
  const r2b = await appel('/mcp', { methode: 'POST', entetes: { 'X-API-Key': a.cle } });
  assert.equal((await r2b.json()).admin, true, 'clé admin : outils réservés aux administrateurs');
  const r3 = await appel('/mcp', { methode: 'POST' });
  assert.equal(r3.status, 401);
  assert.match(r3.headers.get('www-authenticate') || '', /resource_metadata=/, 'découverte OAuth de Claude préservée');
  oauthDb.revoquerCleApi(l.id);
  assert.equal((await appel('/mcp', { methode: 'POST', entetes: { Authorization: `Bearer ${l.cle}` } })).status, 401);
});

test('connecteur MCP géré : droits appliqués, nouveau secret = anciens jetons et ancien secret invalides', async () => {
  const c = oauthDb.creerConnecteur({ name: 'ZZTest ChatGPT', droits: 'lecture', redirect_uris: ['https://exemple.test/callback'] });
  connecteursANettoyer.push(c.client_id);
  assert.ok(oauthDb.verifierSecret(oauthDb.getClient(c.client_id), c.client_secret_clair));
  const jeton = 'zztest-acces-' + crypto.randomBytes(8).toString('hex');
  oauthDb.saveToken({
    access_token: jeton,
    refresh_token: jeton + '-r',
    client_id: c.client_id,
    user_id: userId,
    scope: 'mcp',
    expires_at: Date.now() + 60000,
  });
  const r = await appel('/mcp', { methode: 'POST', entetes: { Authorization: `Bearer ${jeton}` } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { type: 'oauth', logiciel: 'ZZTest ChatGPT', lectureSeule: true, admin: false }, 'collaborateur (membre) : pas admin');
  const liste = oauthDb.listerConnecteurs().find((x) => x.client_id === c.client_id);
  assert.equal(liste.jetons_actifs, 1);
  assert.deepEqual(liste.user_ids, [userId]);
  assert.ok(oauthDb.getClient(c.client_id).derniere_utilisation, 'dernière utilisation notée');

  oauthDb.modifierConnecteur(c.client_id, { droits: 'complet' });
  assert.equal((await (await appel('/mcp', { methode: 'POST', entetes: { Authorization: `Bearer ${jeton}` } })).json()).lectureSeule, false);

  const n = oauthDb.regenererSecretConnecteur(c.client_id);
  assert.equal(n.client_id, c.client_id, 'même Client ID');
  assert.ok(!oauthDb.verifierSecret(oauthDb.getClient(c.client_id), c.client_secret_clair), 'ancien secret refusé');
  assert.ok(oauthDb.verifierSecret(oauthDb.getClient(c.client_id), n.client_secret_clair), 'nouveau secret accepté');
  assert.equal((await appel('/mcp', { methode: 'POST', entetes: { Authorization: `Bearer ${jeton}` } })).status, 401, 'sessions ouvertes coupées');

  assert.equal(oauthDb.supprimerConnecteur(c.client_id), 1);
  assert.equal(oauthDb.getClient(c.client_id), null);
});

test('connecteur organisation : jamais supprimé (seulement régénéré) ; auto-enregistré : non modifiable', () => {
  const org = oauthDb.getOrCreateStaticClient(['https://claude.ai/api/mcp/auth_callback']);
  assert.equal(oauthDb.supprimerConnecteur(org.client_id), 0);
  assert.ok(oauthDb.getClient(org.client_id));
  const dcr = 'dcr-zztest' + crypto.randomBytes(4).toString('hex');
  oauthDb.createClient({ client_id: dcr, client_secret: null, redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], name: 'ZZTest DCR', statique: 0 });
  connecteursANettoyer.push(dcr);
  assert.equal(oauthDb.modifierConnecteur(dcr, { droits: 'lecture' }), null);
  assert.equal(oauthDb.regenererSecretConnecteur(dcr), null);
  assert.equal(oauthDb.supprimerConnecteur(dcr), 1, 'mais supprimable pour couper l’accès');
});

test('MCP en lecture seule : les outils qui modifient sont absents', async () => {
  const { buildServer, OUTILS_ECRITURE } = await import('../src/mcp-http.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const outils = async (lectureSeule) => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buildServer({ lectureSeule }).connect(a);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(b);
    const noms = (await client.listTools()).tools.map((t) => t.name);
    await client.close();
    return noms;
  };
  const complet = await outils(false);
  const lecture = await outils(true);
  for (const o of OUTILS_ECRITURE) {
    assert.ok(complet.includes(o), `${o} présent en accès complet`);
    assert.ok(!lecture.includes(o), `${o} absent en lecture seule`);
  }
  assert.ok(lecture.includes('lister_documents') && lecture.includes('telecharger_document'), 'la consultation reste disponible');
  assert.equal(lecture.length, complet.length - OUTILS_ECRITURE.size);
});

test('page d’autorisation : nom du connecteur créé par l’administrateur, échappé ; « Claude » sinon', () => {
  const html = oauth.pageAutorisation(null, { client_id: 'x' }, '', 'ChatGPT <b>');
  assert.ok(html.includes('Connecter <span class="app">ChatGPT &lt;b&gt;</span>'));
  assert.ok(!html.includes('ChatGPT <b>'));
  assert.ok(oauth.pageAutorisation(null, {}).includes('<span class="app">Claude</span>'), 'par défaut : Claude');
});
