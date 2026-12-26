// Double authentification, clés d'accès et jetons hachés, sur les vraies routes : connexion au
// portail, page d'autorisation d'un connecteur (Claude), « Mon compte », remise à zéro.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { resolve } from 'node:path';
import { createUser, deleteUser, doubleAuth, bannissementIp, createSession, getSessionUser, deleteUserSessions } from '../src/db.js';
import * as oauthDb from '../src/oauth-db.js';
import { hashPassword, installAuthRoutes, requireAuth } from '../src/auth.js';
import { installOAuth, requireBearer } from '../src/oauth.js';
import { installerUtilisateurs } from '../src/routes/utilisateurs.js';
import { installerSecuriteCompte } from '../src/routes/securite-compte.js';
import { emettreTicket, lireTicket, consommerTicket, hacherColonne } from '../src/jetons.js';
import { codePourPas, pasDe, pasDuCode, base32 } from '../src/totp.js';

const DATA = resolve(import.meta.dirname, '..', 'data');
const MDP = 'ZZtest-mot-de-passe-1';
const VERIFICATEUR = 'v'.repeat(50);
const RETOUR = 'http://localhost:3333/callback';
let srv, base, hote, clientId;
const comptes = [];
let numero = 0;

before(async () => {
  const app = express();
  app.set('trust proxy', true); // chaque appel choisit son IP : le blocage d'un test ne gêne pas les autres
  app.use(express.json());
  app.use((req, res, next) => {
    res.set('Content-Security-Policy', "default-src 'self'; form-action 'self'; frame-ancestors 'self'"); // comme server.js
    next();
  });
  installAuthRoutes(app);
  installOAuth(app);
  app.get('/essai-bearer', requireBearer, (req, res) => res.json({ user_id: req.oauth.user_id }));
  app.use(requireAuth);
  installerUtilisateurs(app);
  installerSecuriteCompte(app);
  srv = app.listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  hote = `localhost:${srv.address().port}`;
  base = `http://${hote}`;
  clientId = `dcr-zztest-2fa-${Date.now()}`;
  oauthDb.createClient({ client_id: clientId, redirect_uris: [RETOUR], name: 'ZZTest' });
});
after(() => {
  srv.close();
  oauthDb.supprimerClient(clientId);
  for (const c of comptes) {
    oauthDb.revoquerJetonsUtilisateur(c.id);
    deleteUser(c.id);
  }
  for (const b of bannissementIp.liste()) if (b.ip.startsWith('198.18.')) bannissementIp.debloquer(b.ip);
});

function nouveauCompte(role = 'membre') {
  numero++;
  const email = `zztest-2fa-${numero}-${Date.now()}@test.local`;
  const u = createUser({ email, nom: 'ZZTest', password_hash: hashPassword(MDP), role });
  const c = { id: u.id, email, ip: `198.18.0.${numero}` };
  comptes.push(c);
  return c;
}
async function appel(c, chemin, corps, { method = 'POST', cookie = c.cookie } = {}) {
  const r = await fetch(base + chemin, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': c.ip, ...(cookie ? { cookie } : {}) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(corps || {}) }),
  });
  const pose = r.headers.get('set-cookie');
  return { status: r.status, data: await r.json().catch(() => ({})), cookie: pose ? pose.split(';')[0] : '' };
}
const connexion = async (c) => {
  const r = await appel(c, '/api/auth/login', { email: c.email, password: MDP }, { cookie: '' });
  if (r.cookie) c.cookie = r.cookie;
  return r;
};
// Un code ne sert qu'une fois : les tests avancent d'un intervalle (le suivant est admis) ou
// remettent l'anti-rejeu à zéro.
const oublierDernierPas = (c) => {
  const db = new DatabaseSync(resolve(DATA, 'impots.db'));
  db.prepare('UPDATE users SET totp_dernier_pas = NULL WHERE id = ?').run(c.id);
  db.close();
};
const codeActuel = (c) => codePourPas(c.secret, pasDe());
async function activer(c) {
  await connexion(c);
  const p = await appel(c, '/api/me/securite/totp/preparer', { actuel: MDP });
  assert.equal(p.status, 200);
  c.secret = p.data.secret;
  const a = await appel(c, '/api/me/securite/totp/activer', { ticket: p.data.ticket, code: codeActuel(c) });
  assert.equal(a.status, 200);
  c.secours = a.data.codes_secours;
  oublierDernierPas(c);
  return a;
}

// ---- Appareil simulé : ce que fait un téléphone quand on crée ou utilise une clé d'accès ----
const b64 = (b) => Buffer.from(b).toString('base64url');
// Écriture CBOR minimale : entiers, octets, textes, dictionnaires.
function cbor(v) {
  const tete = (type, n) => {
    if (n < 24) return Buffer.from([(type << 5) | n]);
    if (n < 256) return Buffer.from([(type << 5) | 24, n]);
    return Buffer.from([(type << 5) | 25, n >> 8, n & 255]);
  };
  if (typeof v === 'number') return v < 0 ? tete(1, -1 - v) : tete(0, v);
  if (typeof v === 'string') return Buffer.concat([tete(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([tete(2, v.length), v]);
  return Buffer.concat([tete(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}
const attestation = (authData) =>
  b64(
    cbor(
      new Map([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ]),
    ),
  );
function appareil(rsa = 0) {
  const { publicKey, privateKey } = rsa ? crypto.generateKeyPairSync('rsa', { modulusLength: rsa }) : crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const o = (k) => Buffer.from(jwk[k], 'base64url');
  const cose = rsa ? [[1, 3], [3, -257], [-1, o('n')], [-2, o('e')]] : [[1, 2], [3, -7], [-1, 1], [-2, o('x')], [-3, o('y')]]; // prettier-ignore
  const id = crypto.randomBytes(16);
  const donnees = (rpId, indicateurs, compteur, suite = Buffer.alloc(0)) => {
    const n = Buffer.alloc(5);
    n[0] = indicateurs;
    n.writeUInt32BE(compteur, 1);
    return Buffer.concat([crypto.createHash('sha256').update(rpId).digest(), n, suite]);
  };
  const client = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    id: b64(id),
    creer({ challenge, rp }, { origin = base, indicateurs = 0x45, cle = cbor(new Map(cose)) } = {}) {
      const longueur = Buffer.alloc(2);
      longueur.writeUInt16BE(id.length);
      return {
        clientDataJSON: b64(client('webauthn.create', challenge, origin)),
        attestationObject: attestation(donnees(rp.id, indicateurs, 0, Buffer.concat([Buffer.alloc(16), longueur, id, cle]))),
      };
    },
    signer({ challenge, rpId }, { origin = base, indicateurs = 0x05, compteur = 0, cle = privateKey } = {}) {
      const clientDataJSON = client('webauthn.get', challenge, origin);
      const authenticatorData = donnees(rpId, indicateurs, compteur);
      const signature = crypto.sign('sha256', Buffer.concat([authenticatorData, crypto.createHash('sha256').update(clientDataJSON).digest()]), cle);
      return { id: b64(id), clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authenticatorData), signature: b64(signature) };
    },
  };
}
async function ajouterCle(c, app = appareil(), code) {
  const o = await appel(c, '/api/me/securite/passkeys/options', { actuel: MDP, code });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  const r = await appel(c, '/api/me/securite/passkeys', { ...app.creer(o.data), nom: 'Téléphone' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return app;
}
const defiConnexion = async (c) => (await appel(c, '/api/auth/passkey/options', {}, { cookie: '' })).data;
const connexionCle = async (c, app, options = {}) => appel(c, '/api/auth/passkey', app.signer(await defiConnexion(c), options), { cookie: '' });

// ---- Page d'autorisation d'un connecteur ----
async function autoriser(c, champs) {
  const r = await fetch(`${base}/oauth/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': c.ip },
    body: new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: RETOUR,
      code_challenge: crypto.createHash('sha256').update(VERIFICATEUR).digest('base64url'),
      code_challenge_method: 'S256',
      ...champs,
    }),
  });
  const vers = r.headers.get('location');
  const html = await r.text();
  return {
    csp: r.headers.get('content-security-policy'),
    status: r.status,
    code: vers ? new URL(vers).searchParams.get('code') : null,
    ticket: html.match(/name="ticket" value="([^"]+)"/)?.[1],
    html,
  };
}
const jetons = async (corps) => {
  const r = await fetch(`${base}/oauth/token`, { method: 'POST', body: new URLSearchParams({ client_id: clientId, ...corps }) });
  return { status: r.status, data: await r.json() };
};

test('TOTP : valeurs de référence de la RFC 6238', () => {
  const secret = base32(Buffer.from('12345678901234567890'));
  // La RFC donne 8 chiffres ; les applications en affichent les 6 derniers.
  for (const [s, attendu] of [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1234567890, '89005924'],
    [20000000000, '65353130'],
  ])
    assert.equal(codePourPas(secret, Math.floor(s / 30)), attendu.slice(2));
  assert.equal(pasDuCode(secret, codePourPas(secret, 100), 100 * 30000), 100);
  assert.equal(pasDuCode(secret, codePourPas(secret, 98), 100 * 30000), null, 'code vieux de plus de 30 s');
  assert.equal(pasDuCode('', codePourPas('', 100), 100 * 30000), null, 'secret illisible : aucun code valable');
});

test('tickets : usage, falsification, expiration, usage unique', () => {
  const t = emettreTicket('a', { id: 1 }, 1000);
  assert.deepEqual(lireTicket('a', t), { id: 1 });
  assert.equal(lireTicket('b', t), null, 'prévu pour un autre usage');
  assert.equal(lireTicket('a', t.slice(0, -2) + 'xx'), null);
  assert.equal(lireTicket('a', `${b64(JSON.stringify({ usage: 'a', donnees: { id: 2 }, exp: 9e15 }))}.${t.split('.')[1]}`), null);
  assert.equal(lireTicket('a', emettreTicket('a', {}, -1)), null, 'expiré');
  for (const x of ['', null, undefined, 'x', {}, '.']) assert.equal(lireTicket('a', x), null);
  consommerTicket(t);
  assert.equal(lireTicket('a', t), null, 'déjà utilisé');
});

test('sans double authentification : la connexion ne change pas', async () => {
  const c = nouveauCompte();
  const r = await connexion(c);
  assert.equal(r.status, 200);
  assert.equal((await appel(c, '/api/me', null, { method: 'GET' })).data.user.email, c.email);
});

test('double authentification : le mot de passe seul n’ouvre plus rien', async () => {
  const c = nouveauCompte();
  await connexion(c);
  const ancienneSession = c.cookie;
  await activer(c);
  assert.equal(c.secours.length, 10);
  assert.equal((await appel(c, '/api/me', null, { method: 'GET' })).status, 200, 'la session qui a activé reste ouverte');
  assert.equal((await appel(c, '/api/me', null, { method: 'GET', cookie: ancienneSession })).status, 401, 'les autres sont fermées');

  const r = await connexion(c);
  assert.equal(r.status, 401);
  assert.equal(r.cookie, '', 'aucun cookie de session');
  assert.equal(r.data.code_requis, true);
  assert.equal((await appel(c, '/api/auth/code', { ticket: r.data.ticket, code: '000000' }, { cookie: '' })).status, 401);
  assert.equal((await appel(c, '/api/auth/code', { ticket: 'faux', code: codeActuel(c) }, { cookie: '' })).data.expire, true);

  const code = codeActuel(c);
  const ok = await appel(c, '/api/auth/code', { ticket: r.data.ticket, code }, { cookie: '' });
  assert.equal(ok.status, 200);
  assert.equal((await appel(c, '/api/me', null, { method: 'GET', cookie: ok.cookie })).data.user.id, c.id);

  const r2 = await connexion(c);
  assert.equal((await appel(c, '/api/auth/code', { ticket: r2.data.ticket, code }, { cookie: '' })).status, 401, 'même code : refusé');
});

test('code de secours : une seule fois, casse et tirets indifférents', async () => {
  const c = nouveauCompte();
  await activer(c);
  const saisie = c.secours[0].toLowerCase().replace(/-/g, ' ');
  const essai = async (code) => (await appel(c, '/api/auth/code', { ticket: (await connexion(c)).data.ticket, code }, { cookie: '' })).status;
  assert.equal(await essai(saisie), 200);
  assert.equal(await essai(saisie), 401);
  assert.equal(doubleAuth.etat(c.id).codes_restants, 9);
});

test('essais de codes limités, même en ressaisissant le bon mot de passe et en changeant d’IP', async () => {
  const c = nouveauCompte();
  await activer(c);
  for (let i = 0; i < 5; i++) {
    c.ip = `198.18.1.${i}`;
    const { data } = await connexion(c);
    assert.equal((await appel(c, '/api/auth/code', { ticket: data.ticket, code: 'AAAA-AAAA-AAAA-AAAA' }, { cookie: '' })).status, 401);
  }
  c.ip = '198.18.1.99';
  const { data } = await connexion(c);
  assert.equal((await appel(c, '/api/auth/code', { ticket: data.ticket, code: codeActuel(c) }, { cookie: '' })).status, 429, 'même le bon code');
});

test('un changement de mot de passe annule l’étape du code en cours', async () => {
  const admin = nouveauCompte('admin');
  await connexion(admin);
  const c = nouveauCompte();
  await activer(c);
  const { data } = await connexion(c);
  assert.equal((await appel(admin, `/api/users/${c.id}`, { password: 'ZZtest-autre-mdp-2' }, { method: 'PUT' })).status, 200);
  assert.equal((await appel(c, '/api/auth/code', { ticket: data.ticket, code: codeActuel(c) }, { cookie: '' })).data.expire, true);
});

test('page d’autorisation de Claude : le code y est exigé aussi', async () => {
  const c = nouveauCompte();
  await activer(c);
  const e1 = await autoriser(c, { email: c.email, password: MDP });
  assert.equal(e1.code, null, 'aucun code d’autorisation avec le mot de passe seul');
  assert.ok(e1.ticket);
  assert.ok(!e1.html.includes(MDP), 'le mot de passe n’est pas recopié dans la page');
  assert.equal((await autoriser(c, { ticket: e1.ticket, code: '000000' })).status, 401);
  const e2 = await autoriser(c, { ticket: e1.ticket, code: codeActuel(c) });
  assert.equal(e2.status, 302);
  assert.match(e2.csp, /form-action 'self' http:\/\/localhost:3333;/);
  assert.ok(e2.code);
});

test('page d’autorisation : le navigateur a le droit de revenir vers le logiciel demandeur, et lui seul', async () => {
  const q = { client_id: clientId, response_type: 'code', redirect_uri: RETOUR, code_challenge: 'x', code_challenge_method: 'S256' };
  const csp = async (params) => (await fetch(`${base}/oauth/authorize?${new URLSearchParams(params)}`)).headers.get('content-security-policy');
  assert.match(await csp(q), /form-action 'self' http:\/\/localhost:3333;/);
  assert.match(await csp({ ...q, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' }), /form-action 'self' https:\/\/claude\.ai;/);
  assert.match(await csp({ ...q, redirect_uri: 'https://pirate.example/x' }), /form-action 'self';/, 'adresse refusée : règle inchangée');
});

test('jetons du connecteur : hachés en base, renouvelables, refresh à usage unique', async () => {
  const c = nouveauCompte();
  const { code } = await autoriser(c, { email: c.email, password: MDP });
  const db = new DatabaseSync(resolve(DATA, 'oauth.db'));
  assert.match(db.prepare('SELECT code FROM codes WHERE user_id = ?').get(c.id).code, /^sha256:/);
  const j = await jetons({ grant_type: 'authorization_code', code, redirect_uri: RETOUR, code_verifier: VERIFICATEUR });
  assert.equal(j.status, 200);
  const ligne = db.prepare('SELECT * FROM tokens WHERE user_id = ?').get(c.id);
  db.close();
  assert.match(ligne.access_token, /^sha256:/);
  assert.match(ligne.refresh_token, /^sha256:/);
  const bearer = async (t) => (await fetch(`${base}/essai-bearer`, { headers: { authorization: `Bearer ${t}` } })).status;
  assert.equal(await bearer(j.data.access_token), 200);
  assert.equal(await bearer(ligne.access_token), 401, 'la valeur lue en base ne sert à rien');
  const r = await jetons({ grant_type: 'refresh_token', refresh_token: j.data.refresh_token });
  assert.equal(r.status, 200);
  assert.equal(await bearer(r.data.access_token), 200);
  assert.equal(await bearer(j.data.access_token), 401, 'l’ancien jeton est retiré');
  assert.equal((await jetons({ grant_type: 'refresh_token', refresh_token: j.data.refresh_token })).status, 400, 'refresh déjà utilisé');
});

test('sessions et liens de téléchargement : hachés en base', () => {
  const c = nouveauCompte();
  createSession('zztest-session', c.id, new Date(Date.now() + 60000).toISOString());
  const db = new DatabaseSync(resolve(DATA, 'impots.db'));
  const { token } = db.prepare('SELECT token FROM sessions WHERE user_id = ?').get(c.id);
  db.close();
  assert.match(token, /^sha256:/);
  assert.equal(getSessionUser('zztest-session').id, c.id);
  assert.equal(getSessionUser(token), null);
  deleteUserSessions(c.id);
  oauthDb.saveDl({ token: 'zztest-dl', path: '/x', filename: 'x', expires_at: Date.now() + 60000 });
  assert.equal(oauthDb.takeDl('zztest-dl').path, '/x');
  assert.equal(oauthDb.takeDl('zztest-dl'), null, 'une seule fois');
});

test('migration : les jetons en clair sont hachés et restent valables, une seule fois', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE t (jeton TEXT PRIMARY KEY, autre TEXT); INSERT INTO t VALUES ('abc', '1'), ('def', '2')");
  assert.equal(hacherColonne(db, 't', 'jeton'), 2);
  const attendu = 'sha256:' + crypto.createHash('sha256').update('abc').digest('hex');
  assert.equal(db.prepare('SELECT autre FROM t WHERE jeton = ?').get(attendu).autre, '1');
  assert.equal(hacherColonne(db, 't', 'jeton'), 0, 'rien à refaire au démarrage suivant');
});

test('« Mon compte » : mot de passe et code redemandés, clé API refusée', async () => {
  const c = nouveauCompte();
  await connexion(c);
  assert.equal((await appel(c, '/api/me/securite/totp/preparer', { actuel: 'faux' })).status, 403);
  assert.equal((await appel(c, '/api/me/securite/passkeys/options', { actuel: 'faux' })).status, 403);
  await activer(c);
  assert.equal((await appel(c, '/api/me/securite/totp/desactiver', { actuel: MDP })).status, 403, 'code manquant');
  assert.equal((await appel(c, '/api/me/securite/passkeys/options', { actuel: MDP })).status, 403, 'code manquant');
  const n = await appel(c, '/api/me/securite/codes-secours', { actuel: MDP, code: c.secours[0] });
  assert.equal(n.data.codes_secours.length, 10);
  assert.ok(!n.data.codes_secours.includes(c.secours[1]), 'les anciens codes ne valent plus rien');
  assert.equal((await appel(c, '/api/me/securite/totp/desactiver', { actuel: MDP, code: codeActuel(c) })).status, 200);
  assert.equal((await connexion(c)).status, 200, 'retour au mot de passe seul');

  const k = oauthDb.creerCleApi({ nom: 'ZZTest', droits: 'admin' });
  const r = await fetch(`${base}/api/me/securite`, { headers: { 'X-API-Key': k.cle } });
  oauthDb.supprimerCleApi(k.id);
  assert.equal(r.status, 403);
});

test('clé d’accès : connexion au portail et autorisation de Claude, sans mot de passe', async () => {
  const c = nouveauCompte();
  await activer(c);
  const app = await ajouterCle(c, appareil(), c.secours[0]);
  const r = await connexionCle(c, app);
  assert.equal(r.status, 200);
  assert.equal((await appel(c, '/api/me', null, { method: 'GET', cookie: r.cookie })).data.user.id, c.id);
  const a = await autoriser(c, { passkey: JSON.stringify(app.signer(await defiConnexion(c))) });
  assert.ok(a.code);
  assert.equal((await autoriser(c, { passkey: '{illisible' })).status, 401);
});

test('clé d’accès : réponses refusées', async () => {
  const c = nouveauCompte();
  await connexion(c);
  const app = await ajouterCle(c);
  const autreCle = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const refus = async (options, raison) => assert.equal((await connexionCle(c, app, options)).status, 401, raison);
  await refus({ cle: autreCle }, 'signature d’une autre clé');
  await refus({ origin: 'https://faux-portail.example' }, 'page d’une autre adresse');
  await refus({ indicateurs: 0x01 }, 'personne non vérifiée (ni empreinte ni code PIN)');
  assert.equal((await connexionCle(c, appareil())).status, 401, 'clé inconnue');

  const defi = await defiConnexion(c);
  assert.equal((await appel(c, '/api/auth/passkey', app.signer({ ...defi, rpId: 'autre.example' }), { cookie: '' })).status, 401, 'autre domaine');
  assert.equal((await appel(c, '/api/auth/passkey', app.signer({ ...defi, challenge: b64('inventé') }), { cookie: '' })).status, 401, 'défi inventé');
  const reponse = app.signer(defi);
  assert.equal((await appel(c, '/api/auth/passkey', reponse, { cookie: '' })).status, 200);
  assert.equal((await appel(c, '/api/auth/passkey', reponse, { cookie: '' })).status, 401, 'réponse rejouée');

  assert.equal((await connexionCle(c, app, { compteur: 5 })).status, 200);
  await refus({ compteur: 5 }, 'compteur qui n’avance pas : clé copiée');
  assert.equal((await appel(c, '/api/auth/passkey', null, { cookie: '' })).status, 401, 'corps vide');
});

test('clé d’accès RSA (Windows Hello) : ajout puis connexion', async () => {
  const c = nouveauCompte();
  await connexion(c);
  const app = await ajouterCle(c, appareil(2048));
  assert.equal((await connexionCle(c, app)).status, 200);
});

test('clé d’accès : création refusée hors de la session qui l’a demandée', async () => {
  const c = nouveauCompte();
  const autre = nouveauCompte();
  await connexion(c);
  await connexion(autre);
  const app = appareil();
  const o = (await appel(c, '/api/me/securite/passkeys/options', { actuel: MDP })).data;
  assert.equal((await appel(autre, '/api/me/securite/passkeys', app.creer(o))).status, 400, 'défi d’un autre compte');
  assert.equal((await appel(c, '/api/me/securite/passkeys', app.creer(o, { origin: 'https://faux.example' }))).status, 400);
  assert.equal((await appel(c, '/api/me/securite/passkeys', app.creer(o, { indicateurs: 0x41 }))).status, 400, 'personne non vérifiée');
  const refusee = async (corps, quoi) => assert.equal((await appel(c, '/api/me/securite/passkeys', corps)).status, 400, quoi);
  await refusee({ ...app.creer(o), attestationObject: undefined }, 'attestation absente');
  await refusee({ ...app.creer(o), attestationObject: 'AAAA' }, 'attestation illisible');
  await refusee({ ...app.creer(o), attestationObject: app.creer(o).attestationObject.slice(0, -20) }, 'attestation tronquée');
  await refusee({ ...app.creer(o), attestationObject: b64(Buffer.alloc(5000, 0x81)) }, 'imbrication sans fin');
  await refusee({ ...app.creer(o), attestationObject: b64(Buffer.from('9affffffff', 'hex')) }, 'longueur mensongère');
  await refusee(app.creer(o, { cle: Buffer.alloc(0) }), 'clé absente');
  await refusee(app.creer(o, { cle: cbor(new Map([[1, 2], [3, -8], [-1, 6]])) }), 'algorithme non prévu'); // prettier-ignore
  await refusee(app.creer(o, { cle: cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.alloc(32, 1)], [-3, Buffer.alloc(32, 1)]])) }), 'point hors de la courbe'); // prettier-ignore
  await refusee(appareil(1024).creer(o), 'clé RSA trop courte');
  assert.equal((await appel(c, '/api/me/securite/passkeys', app.creer(o))).status, 201);
  assert.equal((await appel(c, '/api/me/securite/passkeys', app.creer(o))).status, 400, 'défi déjà utilisé');
  const [cle] = doubleAuth.etat(c.id).passkeys;
  assert.equal((await appel(autre, `/api/me/securite/passkeys/${cle.id}`, null, { method: 'DELETE' })).status, 404, 'clé d’un autre compte');
  assert.equal((await appel(c, `/api/me/securite/passkeys/${cle.id}`, null, { method: 'DELETE' })).status, 200);
  assert.equal((await connexionCle(c, app)).status, 401, 'clé supprimée');
});

test('compte désactivé : clé d’accès et code refusés', async () => {
  const admin = nouveauCompte('admin');
  await connexion(admin);
  const c = nouveauCompte();
  await activer(c);
  const app = await ajouterCle(c, appareil(), c.secours[0]);
  const { data } = await connexion(c);
  await appel(admin, `/api/users/${c.id}`, { actif: false }, { method: 'PUT' });
  assert.equal((await connexionCle(c, app)).status, 401);
  assert.equal((await appel(c, '/api/auth/code', { ticket: data.ticket, code: codeActuel(c) }, { cookie: '' })).status, 401);
});

test('mot de passe changé : clés d’accès supprimées, sauf demande contraire', async () => {
  const c = nouveauCompte();
  await connexion(c);
  await ajouterCle(c);
  assert.equal((await appel(c, '/api/me/password', { actuel: MDP, nouveau: MDP, garder_passkeys: true })).status, 200);
  assert.equal(doubleAuth.etat(c.id).passkeys.length, 1);
  await connexion(c);
  assert.equal((await appel(c, '/api/me/password', { actuel: MDP, nouveau: MDP })).status, 200);
  assert.equal(doubleAuth.etat(c.id).passkeys.length, 0);
});

test('téléphone perdu : un administrateur réinitialise, un collaborateur non', async () => {
  const admin = nouveauCompte('admin');
  await activer(admin);
  const c = nouveauCompte();
  await activer(c);
  await ajouterCle(c, appareil(), c.secours[0]);
  const reinit = { reinitialiser_double_auth: true };
  assert.equal((await appel(c, `/api/users/${admin.id}`, reinit, { method: 'PUT' })).status, 403);
  assert.equal((await appel(admin, `/api/users/${admin.id}`, reinit, { method: 'PUT' })).status, 400, 'pas pour soi-même');
  const liste = (await appel(admin, '/api/users', null, { method: 'GET' })).data;
  const ligne = liste.find((u) => u.id === c.id);
  assert.deepEqual([ligne.double_auth, ligne.nb_passkeys], [true, 1]);
  assert.ok(!/totp_secret|password_hash/.test(JSON.stringify(liste)), 'aucun secret dans la liste');
  assert.equal((await appel(admin, `/api/users/${c.id}`, reinit, { method: 'PUT' })).status, 200);
  assert.equal((await appel(c, '/api/me', null, { method: 'GET' })).status, 401, 'sessions fermées');
  assert.equal((await connexion(c)).status, 200);
  assert.equal(doubleAuth.etat(c.id).passkeys.length, 0);
});
