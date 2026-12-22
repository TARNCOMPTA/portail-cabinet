// Stockage OAuth 2.1 pour le connecteur MCP distant (Claude « custom connector »).
// Base SQLite separee data/oauth.db : clients (statique + DCR), codes d'autorisation
// (usage unique, courte duree) et jetons (acces + rafraichissement).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { hacherJeton, hacherColonne, effacerTraces } from './jetons.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(__dirname, '..', 'data');
mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(resolve(DATA_DIR, 'oauth.db'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS clients (
    client_id     TEXT PRIMARY KEY,
    client_secret TEXT,
    redirect_uris TEXT,            -- JSON array
    name          TEXT,
    statique      INTEGER DEFAULT 0,
    created_at    TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS codes (
    code           TEXT PRIMARY KEY,
    client_id      TEXT NOT NULL,
    redirect_uri   TEXT,
    code_challenge TEXT,
    scope          TEXT,
    user_id        INTEGER,
    resource       TEXT,
    expires_at     INTEGER         -- epoch ms
  );
  CREATE TABLE IF NOT EXISTS tokens (
    access_token  TEXT PRIMARY KEY,
    refresh_token TEXT,
    client_id     TEXT,
    user_id       INTEGER,
    scope         TEXT,
    expires_at    INTEGER          -- epoch ms (jeton d'acces)
  );
  CREATE TABLE IF NOT EXISTS download_tokens (
    token      TEXT PRIMARY KEY,
    path       TEXT,
    filename   TEXT,
    expires_at INTEGER             -- epoch ms (usage unique)
  );
`);

// Les lectures/suppressions par refresh_token (rafraichissement d'un jeton MCP)
// balayaient toute la table : refresh_token n'est pas la cle primaire.
db.exec('CREATE INDEX IF NOT EXISTS idx_tokens_refresh ON tokens(refresh_token);');

// Jetons, codes d'autorisation et liens de telechargement ne sont enregistres que HACHES
// (src/jetons.js) : le clair n'existe que chez leur porteur. Migration des jetons en clair
// d'avant la 1.13.49 : haches sur place, les connecteurs en service continuent de marcher.
// Codes (5 min) et liens (10 min) en clair : simplement supprimes.
{
  let n = hacherColonne(db, 'tokens', 'access_token') + hacherColonne(db, 'tokens', 'refresh_token');
  n += Number(db.prepare("DELETE FROM codes WHERE code NOT LIKE 'sha256:%'").run().changes);
  n += Number(db.prepare("DELETE FROM download_tokens WHERE token NOT LIKE 'sha256:%'").run().changes);
  if (n) effacerTraces(db);
}

const rnd = (n = 32) => crypto.randomBytes(n).toString('base64url');

// ---- Clients --------------------------------------------------------------
// Le client_secret est stocké HACHÉ (« sha256:<hex> ») : le clair n'est visible
// qu'à la création/régénération. Les anciens secrets en clair sont migrés au
// démarrage (hachés sur place) et restent valides.
const hashSecret = hacherJeton;
for (const row of db.prepare("SELECT client_id, client_secret FROM clients WHERE client_secret IS NOT NULL AND client_secret NOT LIKE 'sha256:%'").all()) {
  db.prepare('UPDATE clients SET client_secret = ? WHERE client_id = ?').run(hashSecret(row.client_secret), row.client_id);
}

export function getClient(clientId) {
  const r = db.prepare('SELECT * FROM clients WHERE client_id = ?').get(clientId);
  if (r) r.redirect_uris = JSON.parse(r.redirect_uris || '[]');
  return r || null;
}
// Vrai si le secret fourni correspond au hachage stocké (client confidentiel).
export function verifierSecret(client, secret) {
  if (!client?.client_secret) return false;
  const attendu = Buffer.from(client.client_secret);
  const fourni = Buffer.from(hashSecret(String(secret ?? '')));
  return attendu.length === fourni.length && crypto.timingSafeEqual(attendu, fourni);
}
export function createClient({ client_id, client_secret, redirect_uris = [], name = '', statique = 0 }) {
  db.prepare(
    `INSERT INTO clients (client_id, client_secret, redirect_uris, name, statique)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(client_id) DO UPDATE SET
                client_secret = excluded.client_secret,
                redirect_uris = excluded.redirect_uris,
                name = excluded.name`,
  ).run(client_id, client_secret ? hashSecret(client_secret) : null, JSON.stringify(redirect_uris), name, statique ? 1 : 0);
  return getClient(client_id);
}
// Client « statique » (les 2 cles affichees dans le portail). Cree au besoin.
// À la CRÉATION, le clair est renvoyé une seule fois dans client_secret_clair.
export function getOrCreateStaticClient(redirectUris) {
  let row = db.prepare('SELECT * FROM clients WHERE statique = 1 ORDER BY created_at LIMIT 1').get();
  if (!row) {
    const secret = rnd(32);
    const cree = createClient({
      client_id: 'mcp-' + rnd(12),
      client_secret: secret,
      redirect_uris: redirectUris,
      name: 'Connecteur MCP (organisation)',
      statique: 1,
    });
    return { ...cree, client_secret_clair: secret };
  }
  row.redirect_uris = JSON.parse(row.redirect_uris || '[]');
  return row;
}
// Plafond des clients enregistres dynamiquement (DCR, prefixe « dcr- »). /oauth/register
// etant public, sans borne la table grossissait indefiniment. On garde les N plus
// recents (les clients statiques ne sont jamais touches).
export function compterClientsDcr() {
  return db.prepare("SELECT COUNT(*) AS n FROM clients WHERE statique = 0 AND client_id LIKE 'dcr-%'").get().n;
}
/** Clients enregistrés dynamiquement, avec leurs URI de retour décodées. */
export function listerClientsDcr() {
  return db
    .prepare("SELECT client_id, name, redirect_uris FROM clients WHERE statique = 0 AND client_id LIKE 'dcr-%'")
    .all()
    .map((c) => ({ ...c, redirect_uris: JSON.parse(c.redirect_uris || '[]') }));
}
/** Supprime un client ET tout ce qu'il a émis (sinon ses jetons resteraient valables). */
export function supprimerClient(clientId) {
  db.prepare('DELETE FROM tokens WHERE client_id = ?').run(clientId);
  db.prepare('DELETE FROM codes WHERE client_id = ?').run(clientId);
  return db.prepare('DELETE FROM clients WHERE client_id = ? AND statique = 0').run(clientId).changes;
}
// Les clients qui ont encore des jetons (connecteurs en service) ne sont JAMAIS purgés :
// l'enregistrement étant public, quelques dizaines d'enregistrements bidons suffisaient sinon
// à évincer les connecteurs Claude des collaborateurs.
export function purgerClientsDcr(garder = 50) {
  db.prepare(
    `DELETE FROM clients WHERE statique = 0 AND client_id LIKE 'dcr-%'
       AND client_id NOT IN (SELECT DISTINCT client_id FROM tokens)
       AND client_id NOT IN (
         SELECT client_id FROM clients WHERE statique = 0 AND client_id LIKE 'dcr-%'
         ORDER BY created_at DESC, rowid DESC LIMIT ?
       )`,
  ).run(garder);
}

// ---- Connecteurs MCP geres par l'administrateur (un par logiciel) ----------
// statique = 1 : connecteur « organisation » historique (Claude) ; statique = 2 : connecteur
// cree a la main dans « Logiciels connectes » (ChatGPT, Le Chat, Copilot…), avec ses propres
// URL de retour, saisies par l'administrateur ; statique = 0 : clients auto-enregistres (DCR,
// Claude Code / Claude Desktop). droits : 'complet' (tous les outils) ou 'lecture' (outils
// de consultation seulement : ni ajout de client, ni lancement de recuperation, ni captcha).
{
  const cols = db
    .prepare('PRAGMA table_info(clients)')
    .all()
    .map((c) => c.name);
  if (!cols.includes('droits')) db.exec("ALTER TABLE clients ADD COLUMN droits TEXT DEFAULT 'complet'");
  if (!cols.includes('derniere_utilisation')) db.exec('ALTER TABLE clients ADD COLUMN derniere_utilisation TEXT');
}
export const DROITS_CONNECTEUR = ['complet', 'lecture'];

/** Tous les connecteurs MCP, avec le nombre de jetons et les collaborateurs qui les utilisent. */
export function listerConnecteurs() {
  const maintenant = Date.now();
  return db
    .prepare(
      'SELECT client_id, name, statique, droits, redirect_uris, created_at, derniere_utilisation, client_secret IS NOT NULL AS confidentiel FROM clients ORDER BY statique DESC, created_at',
    )
    .all()
    .map((c) => {
      const jetons = db.prepare('SELECT user_id, expires_at FROM tokens WHERE client_id = ?').all(c.client_id);
      return {
        ...c,
        confidentiel: !!c.confidentiel,
        droits: c.droits || 'complet',
        redirect_uris: JSON.parse(c.redirect_uris || '[]'),
        jetons_actifs: jetons.filter((t) => t.expires_at > maintenant).length,
        user_ids: [...new Set(jetons.map((t) => t.user_id).filter((u) => u != null))],
      };
    });
}
/** Nouveau connecteur gere : le Client Secret en clair n'est renvoye qu'ici. */
export function creerConnecteur({ name, droits = 'complet', redirect_uris = [] }) {
  const client_id = 'mcp-' + rnd(12);
  const secret = rnd(32);
  db.prepare('INSERT INTO clients (client_id, client_secret, redirect_uris, name, statique, droits) VALUES (?, ?, ?, ?, 2, ?)').run(
    client_id,
    hashSecret(secret),
    JSON.stringify(redirect_uris),
    name,
    DROITS_CONNECTEUR.includes(droits) ? droits : 'complet',
  );
  return { ...getClient(client_id), client_secret_clair: secret };
}
/** Nom, droits, URL de retour d'un connecteur gere ou du connecteur organisation. */
export function modifierConnecteur(clientId, { name, droits, redirect_uris } = {}) {
  const c = getClient(clientId);
  if (!c || !c.statique) return null;
  if (typeof name === 'string' && name.trim()) db.prepare('UPDATE clients SET name = ? WHERE client_id = ?').run(name.trim(), clientId);
  if (DROITS_CONNECTEUR.includes(droits)) db.prepare('UPDATE clients SET droits = ? WHERE client_id = ?').run(droits, clientId);
  if (Array.isArray(redirect_uris)) db.prepare('UPDATE clients SET redirect_uris = ? WHERE client_id = ?').run(JSON.stringify(redirect_uris), clientId);
  return getClient(clientId);
}
/**
 * Nouveau Client Secret (meme Client ID). Les jetons deja emis sont detruits : regenerer
 * sert surtout apres une fuite, et l'ancien secret ne doit plus rien ouvrir.
 */
export function regenererSecretConnecteur(clientId) {
  const c = getClient(clientId);
  if (!c || !c.statique) return null;
  const secret = rnd(32);
  db.prepare('UPDATE clients SET client_secret = ? WHERE client_id = ?').run(hashSecret(secret), clientId);
  db.prepare('DELETE FROM tokens WHERE client_id = ?').run(clientId);
  db.prepare('DELETE FROM codes WHERE client_id = ?').run(clientId);
  return { ...getClient(clientId), client_secret_clair: secret };
}
/** Supprime un connecteur gere (2) ou auto-enregistre (0), et tout ce qu'il a emis. */
export function supprimerConnecteur(clientId) {
  const c = getClient(clientId);
  if (!c || c.statique === 1) return 0; // le connecteur organisation se regenere, il ne se supprime pas
  db.prepare('DELETE FROM tokens WHERE client_id = ?').run(clientId);
  db.prepare('DELETE FROM codes WHERE client_id = ?').run(clientId);
  return db.prepare('DELETE FROM clients WHERE client_id = ?').run(clientId).changes;
}
// Date de derniere utilisation : ecrite au plus une fois par minute et par connecteur/cle
// (chaque appel MCP passe par la garde ; inutile d'ecrire en base a chaque requete).
const derniereEcriture = new Map();
const aNoter = (cle) => {
  const t = Date.now();
  if (t - (derniereEcriture.get(cle) || 0) < 60_000) return false;
  derniereEcriture.set(cle, t);
  return true;
};
export function noterUtilisationConnecteur(clientId) {
  if (aNoter(`c:${clientId}`)) db.prepare("UPDATE clients SET derniere_utilisation = datetime('now') WHERE client_id = ?").run(clientId);
}

// ---- Codes d'autorisation (usage unique) ----------------------------------
export function saveCode(o) {
  db.prepare(
    `INSERT INTO codes (code, client_id, redirect_uri, code_challenge, scope, user_id, resource, expires_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(hacherJeton(o.code), o.client_id, o.redirect_uri, o.code_challenge, o.scope, o.user_id, o.resource, o.expires_at);
}
export function takeCode(code) {
  // recupere puis supprime (usage unique)
  const r = db.prepare('SELECT * FROM codes WHERE code = ?').get(hacherJeton(code));
  if (r) db.prepare('DELETE FROM codes WHERE code = ?').run(r.code);
  return r || null;
}

// ---- Jetons ---------------------------------------------------------------
export function saveToken(o) {
  db.prepare(
    `INSERT INTO tokens (access_token, refresh_token, client_id, user_id, scope, expires_at)
              VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(hacherJeton(o.access_token), hacherJeton(o.refresh_token), o.client_id, o.user_id, o.scope, o.expires_at);
}
export function getByAccess(token) {
  return db.prepare('SELECT * FROM tokens WHERE access_token = ?').get(hacherJeton(token)) || null;
}
export function getByRefresh(token) {
  return db.prepare('SELECT * FROM tokens WHERE refresh_token = ?').get(hacherJeton(token)) || null;
}
/** Coupe tous les connecteurs d'un collaborateur (mot de passe changé, compte désactivé…). */
export function revoquerJetonsUtilisateur(userId) {
  db.prepare('DELETE FROM tokens WHERE user_id = ?').run(Number(userId));
  db.prepare('DELETE FROM codes WHERE user_id = ?').run(Number(userId));
}
export function deleteByRefresh(token) {
  db.prepare('DELETE FROM tokens WHERE refresh_token = ?').run(hacherJeton(token));
}

// ---- Jetons de telechargement (lien direct, usage unique) -----------------
export function saveDl(o) {
  db.prepare('INSERT INTO download_tokens (token, path, filename, expires_at) VALUES (?, ?, ?, ?)').run(hacherJeton(o.token), o.path, o.filename, o.expires_at);
}
export function takeDl(token) {
  // recupere puis supprime (usage unique)
  const r = db.prepare('SELECT * FROM download_tokens WHERE token = ?').get(hacherJeton(token));
  if (r) db.prepare('DELETE FROM download_tokens WHERE token = ?').run(r.token);
  return r || null;
}

export function purge() {
  const now = Date.now();
  db.prepare('DELETE FROM codes WHERE expires_at < ?').run(now);
  db.prepare('DELETE FROM download_tokens WHERE expires_at < ?').run(now);
  // jetons d'acces expires depuis > 60 j (on garde le refresh associe tant qu'il sert)
  db.prepare('DELETE FROM tokens WHERE expires_at < ?').run(now - 60 * 24 * 3600 * 1000);
}

// ---- Cles API nommees (une par logiciel connecte) -------------------------
// Remplace la cle API unique d'avant 1.13.30. Chaque logiciel (n8n, Claude Code, outil
// maison…) recoit SA cle : on sait qui appelle (derniere utilisation, IP), on coupe un
// logiciel sans toucher aux autres, et on limite ses droits :
//   'lecture'       : consultation seulement (GET), plus lien/ZIP de telechargement ;
//   'collaborateur' : comme un compte collaborateur (recuperations, clients…), sans
//                     les reglages reserves aux administrateurs ;
//   'admin'         : acces complet (sauf la gestion des cles elle-meme, toujours
//                     reservee a une session ouverte dans le portail).
// Seul le hachage SHA-256 est stocke : la cle en clair n'est visible qu'a la creation.
db.exec(`
  CREATE TABLE IF NOT EXISTS cles_api (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    nom                  TEXT NOT NULL,
    prefixe              TEXT NOT NULL,      -- debut de la cle, affiche pour la reconnaitre
    hash                 TEXT NOT NULL UNIQUE,
    droits               TEXT NOT NULL DEFAULT 'lecture',
    cree_le              TEXT DEFAULT (datetime('now')),
    cree_par             TEXT,
    expire_le            TEXT,               -- NULL : sans expiration
    derniere_utilisation TEXT,
    derniere_ip          TEXT,
    revoquee_le          TEXT
  );
`);
export const DROITS_CLE = ['lecture', 'collaborateur', 'admin'];
export const PREFIXE_CLE = 'pc_';
const hashCle = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const COLONNES_CLE = 'id, nom, prefixe, droits, cree_le, cree_par, expire_le, derniere_utilisation, derniere_ip, revoquee_le';
const etatCle = (r) =>
  r.revoquee_le ? 'revoquee' : r.expire_le && r.expire_le <= new Date().toISOString().slice(0, 19).replace('T', ' ') ? 'expiree' : 'active';

export function listerClesApi() {
  return db
    .prepare(`SELECT ${COLONNES_CLE} FROM cles_api ORDER BY revoquee_le IS NOT NULL, cree_le DESC, id DESC`)
    .all()
    .map((r) => ({ ...r, etat: etatCle(r) }));
}
export function getCleApi(id) {
  const r = db.prepare(`SELECT ${COLONNES_CLE} FROM cles_api WHERE id = ?`).get(Number(id));
  return r ? { ...r, etat: etatCle(r) } : null;
}
/**
 * Cree une cle. `expireJours` : nombre de jours de validite (vide = sans expiration).
 * @returns la ligne + `cle` en clair (seul moment ou elle existe).
 */
export function creerCleApi({ nom, droits = 'lecture', expireJours = null, creePar = null }) {
  const cle = PREFIXE_CLE + rnd(32);
  const jours = Number(expireJours);
  const r = db
    .prepare(
      `INSERT INTO cles_api (nom, prefixe, hash, droits, cree_par, expire_le)
       VALUES (?, ?, ?, ?, ?, CASE WHEN ? > 0 THEN datetime('now', '+' || ? || ' days') END)`,
    )
    .run(String(nom).trim(), cle.slice(0, 10), hashCle(cle), DROITS_CLE.includes(droits) ? droits : 'lecture', creePar, jours || 0, Math.floor(jours) || 0);
  return { ...getCleApi(r.lastInsertRowid), cle };
}
/** Reprend l'ancienne cle unique (deja hachee) : memes droits qu'avant (admin). */
export function importerCleHistorique(hash) {
  if (!hash || db.prepare('SELECT 1 FROM cles_api WHERE hash = ?').get(hash)) return null;
  const r = db
    .prepare(
      "INSERT INTO cles_api (nom, prefixe, hash, droits, cree_par) VALUES ('Clé API historique (MCP local / n8n)', '(ancienne)', ?, 'admin', 'migration')",
    )
    .run(hash);
  return getCleApi(r.lastInsertRowid);
}
/** Cle valide (ni revoquee ni expiree) correspondant au clair fourni, sinon null. */
export function trouverCleApi(clair) {
  if (!clair) return null;
  const r = db
    .prepare(
      `SELECT ${COLONNES_CLE} FROM cles_api WHERE hash = ? AND revoquee_le IS NULL
         AND (expire_le IS NULL OR expire_le > datetime('now'))`,
    )
    .get(hashCle(clair));
  return r ? { ...r, etat: 'active' } : null;
}
export function compterClesActives() {
  return db.prepare("SELECT COUNT(*) AS n FROM cles_api WHERE revoquee_le IS NULL AND (expire_le IS NULL OR expire_le > datetime('now'))").get().n;
}
export function modifierCleApi(id, { nom, droits } = {}) {
  if (!getCleApi(id)) return null;
  if (typeof nom === 'string' && nom.trim()) db.prepare('UPDATE cles_api SET nom = ? WHERE id = ?').run(nom.trim(), Number(id));
  if (DROITS_CLE.includes(droits)) db.prepare('UPDATE cles_api SET droits = ? WHERE id = ?').run(droits, Number(id));
  return getCleApi(id);
}
export function revoquerCleApi(id) {
  db.prepare("UPDATE cles_api SET revoquee_le = datetime('now') WHERE id = ? AND revoquee_le IS NULL").run(Number(id));
  return getCleApi(id);
}
export function supprimerCleApi(id) {
  return db.prepare('DELETE FROM cles_api WHERE id = ?').run(Number(id)).changes;
}
export function noterUtilisationCle(id, ip) {
  if (aNoter(`k:${id}`)) db.prepare("UPDATE cles_api SET derniere_utilisation = datetime('now'), derniere_ip = ? WHERE id = ?").run(ip || null, Number(id));
}

export { rnd, hashCle };
