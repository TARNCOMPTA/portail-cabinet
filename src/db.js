// Base de donnees SQLite (module natif node:sqlite, Node >= 22).
// Stocke : clients (par SIRET), reglages (compte cabinet, dossier de destination),
// documents recuperes, et historique des executions.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { creerListeNoire } from './liste-noire.js';
import { etatClients } from './etat-clients.js';
import { creerBannissementIp } from './securite-ip.js';
import { creerCabinets } from './cabinets-db.js';
import { filtreRuns } from './filtre-runs.js';
import { enLot } from './lot-sql.js';
import { hacherJeton, hacherColonne, effacerTraces } from './jetons.js';
import { creerDoubleAuth } from './double-auth-db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(__dirname, '..', 'data');
mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(resolve(DATA_DIR, 'impots.db'));
db.exec('PRAGMA journal_mode = WAL;');

// Liste noire des clients supprimes (la synchro ne les recree pas).
export const listeNoire = creerListeNoire(db);

// Bannissement d'IP applicatif (anti-brute-force persistant).
export const bannissementIp = creerBannissementIp(db);

db.exec(`
  CREATE TABLE IF NOT EXISTS clients (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    nom        TEXT NOT NULL,
    siret      TEXT NOT NULL,
    dossier    TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS documents (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id   INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    libelle     TEXT,
    fichier     TEXT,
    eventid     TEXT,
    recupere_le TEXT DEFAULT (datetime('now')),
    UNIQUE(client_id, eventid)
  );
  CREATE TABLE IF NOT EXISTS runs (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE,
    statut    TEXT NOT NULL,
    message   TEXT,
    nb_docs   INTEGER DEFAULT 0,
    lance_le  TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS settings (
    cle    TEXT PRIMARY KEY,
    valeur TEXT
  );
`);

// Index de lecture. Sans eux, listClients() faisait 3 balayages COMPLETS de `runs`
// PAR client (les 3 sous-requetes correlees « dernier run »), avec tri temporaire a
// chaque fois — et `runs` grossit a chaque passage du planificateur, indefiniment.
// documents(client_id) est deja couvert par l'index implicite de UNIQUE(client_id, eventid).
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_runs_client      ON runs(client_id, lance_le DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_documents_recent ON documents(recupere_le DESC, id DESC);
`);

// Migration : mode de paiement detecte dans les avis CFE
// ('echeance' | 'mensualise' | 'aucun' | 'inconnu' | NULL = pas encore analyse).
try {
  db.exec('ALTER TABLE documents ADD COLUMN paiement TEXT');
} catch {
  /* colonne deja presente */
}

// Migration : phases (CFE, TF, messagerie) couvertes par un passage, voir src/passage-impots.js.
{
  const cols = db
    .prepare('PRAGMA table_info(runs)')
    .all()
    .map((c) => c.name);
  if (!cols.includes('phases')) db.exec('ALTER TABLE runs ADD COLUMN phases TEXT');
}

// Plusieurs ecritures en une transaction (voir src/lot-sql.js).
export const enTransaction = (fn) => enLot(db, fn);

// ---- Reglages -------------------------------------------------------------
export function getSetting(cle, def = null) {
  const r = db.prepare('SELECT valeur FROM settings WHERE cle = ?').get(cle);
  return r ? r.valeur : def;
}
export function setSetting(cle, valeur) {
  db.prepare(
    `INSERT INTO settings (cle, valeur) VALUES (?, ?)
              ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur`,
  ).run(cle, valeur ?? null);
}

// ---- Comptes espace pro impots.gouv.fr ------------------------------------
// Plusieurs comptes possibles ; chaque client est rattache a un compte. Connexion manuelle
// (captcha) : le mot de passe est facultatif (simple memo) et chiffre s'il est fourni.
db.exec(`CREATE TABLE IF NOT EXISTS cabinets (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  libelle      TEXT,
  login        TEXT NOT NULL,
  password_enc TEXT,
  created_at   TEXT DEFAULT (datetime('now'))
);`);
// Migration : rattachement des clients a un cabinet
{
  const cols = db
    .prepare('PRAGMA table_info(clients)')
    .all()
    .map((c) => c.name);
  if (!cols.includes('cabinet_id')) db.exec('ALTER TABLE clients ADD COLUMN cabinet_id INTEGER');
}
// Migration : ancien compte unique (settings) -> 1ere ligne de la table cabinets
{
  const nb = db.prepare('SELECT COUNT(*) AS n FROM cabinets').get().n;
  const oldLogin = getSetting('cabinet_login', '');
  const oldEnc = getSetting('cabinet_password_enc', '');
  if (nb === 0 && oldLogin && oldEnc) {
    const info = db.prepare('INSERT INTO cabinets (libelle, login, password_enc) VALUES (?, ?, ?)').run(oldLogin, oldLogin, oldEnc);
    db.prepare('UPDATE clients SET cabinet_id = ? WHERE cabinet_id IS NULL').run(info.lastInsertRowid);
  }
}
// Comptes cabinet (login + mot de passe chiffré) : CRUD mutualisé (voir cabinets-db.js).
// Impôts : connexion MANUELLE (captcha) -> un compte est utilisable dès qu'il existe
// (mot de passe facultatif) => exigeMotDePasse: false.
export const { listCabinets, getCabinetFull, getCabinetByLogin, createCabinet, updateCabinet, deleteCabinet, cabinetsConfigure } = creerCabinets(db, {
  indexName: 'idx_cabinets_login',
  exigeMotDePasse: false,
});

// ---- Clients --------------------------------------------------------------
export function listClients() {
  return db
    .prepare(
      `
    SELECT c.id, c.nom, c.siret, c.dossier, c.cabinet_id, c.created_at, c.updated_at,
           (SELECT libelle FROM cabinets cab WHERE cab.id = c.cabinet_id) AS cabinet_libelle,
           (SELECT COUNT(*) FROM documents d WHERE d.client_id = c.id) AS nb_docs,
           (SELECT paiement FROM documents d WHERE d.client_id = c.id AND d.paiement IS NOT NULL AND d.paiement != 'inconnu'
              ORDER BY d.recupere_le DESC, d.id DESC LIMIT 1) AS paiement_cfe,
           (SELECT lance_le FROM runs r WHERE r.client_id = c.id ORDER BY r.lance_le DESC, r.id DESC LIMIT 1) AS dernier_run,
           (SELECT statut   FROM runs r WHERE r.client_id = c.id ORDER BY r.lance_le DESC, r.id DESC LIMIT 1) AS dernier_statut,
           (SELECT message  FROM runs r WHERE r.client_id = c.id ORDER BY r.lance_le DESC, r.id DESC LIMIT 1) AS dernier_message,
           (SELECT phases   FROM runs r WHERE r.client_id = c.id ORDER BY r.lance_le DESC, r.id DESC LIMIT 1) AS dernier_phases
    FROM clients c
    ORDER BY c.nom COLLATE NOCASE
  `,
    )
    .all();
}
export function getClient(id) {
  return db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
}
export function getClientBySiret(siret) {
  return db.prepare('SELECT * FROM clients WHERE siret = ?').get(String(siret).replace(/\s+/g, ''));
}
export function createClient({ nom, siret, dossier, cabinet_id }) {
  const info = db
    .prepare('INSERT INTO clients (nom, siret, dossier, cabinet_id) VALUES (?, ?, ?, ?)')
    .run(nom, String(siret).replace(/\s+/g, ''), dossier ?? null, cabinet_id ?? null);
  return getClient(info.lastInsertRowid);
}
export function updateClient(id, { nom, siret, dossier, cabinet_id }) {
  const c = getClient(id);
  if (!c) return null;
  db.prepare(`UPDATE clients SET nom = ?, siret = ?, dossier = ?, cabinet_id = ?, updated_at = datetime('now') WHERE id = ?`).run(
    nom ?? c.nom,
    siret !== undefined ? String(siret).replace(/\s+/g, '') : c.siret,
    dossier !== undefined ? dossier : c.dossier,
    cabinet_id !== undefined ? cabinet_id : c.cabinet_id,
    id,
  );
  return getClient(id);
}
export function deleteClient(id) {
  db.prepare('DELETE FROM clients WHERE id = ?').run(id);
}

// Import en masse : lignes { nom, siret }, rattachees au cabinet cabinetId.
// EN UNE TRANSACTION : sans elle, chaque ligne etait sa propre transaction implicite,
// donc un COMMIT (et une synchro WAL sur le disque) par client — un import de 500
// clients faisait 500 commits la ou un seul suffit. Les lignes en erreur restent
// signalees ligne par ligne dans `bilan` et n'annulent pas les autres : seul un echec
// inattendu (base verrouillee, disque plein) declenche un ROLLBACK global.
export function importClients(rows, cabinetId = null) {
  const bilan = { crees: 0, maj: 0, ignores: 0, erreurs: [] };
  db.exec('BEGIN');
  try {
    rows.forEach((r, i) => {
      const ligne = i + 1;
      const nom = (r.nom ?? '').toString().trim();
      const siret = (r.siret ?? '').toString().replace(/\s+/g, '');
      if (!nom && !siret) {
        bilan.ignores++;
        return;
      }
      if (!nom || !siret) {
        bilan.erreurs.push({ ligne, raison: 'nom et SIRET requis', valeur: nom || siret });
        return;
      }
      try {
        const ex = getClientBySiret(siret);
        if (ex) {
          updateClient(ex.id, { nom, siret, cabinet_id: cabinetId ?? ex.cabinet_id });
          bilan.maj++;
        } else {
          createClient({ nom, siret, cabinet_id: cabinetId });
          bilan.crees++;
        }
      } catch (e) {
        bilan.erreurs.push({ ligne, raison: e.message, valeur: nom });
      }
    });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return bilan;
}

// ---- Documents & runs -----------------------------------------------------
export function addDocument(client_id, { libelle, fichier, eventid, paiement }) {
  db.prepare('INSERT OR IGNORE INTO documents (client_id, libelle, fichier, eventid, paiement) VALUES (?, ?, ?, ?, ?)').run(
    client_id,
    libelle ?? null,
    fichier,
    eventid ?? null,
    paiement ?? null,
  );
}
// ---- Mode de paiement des avis CFE (detecte dans le texte du PDF) ----------
export function setPaiementDocument(id, paiement) {
  db.prepare('UPDATE documents SET paiement = ? WHERE id = ?').run(paiement ?? null, Number(id));
}
// Avis CFE/TF pas encore analyses (retro-analyse au demarrage du serveur).
export function listCfeSansPaiement(limit = 10000) {
  return db
    .prepare(
      "SELECT id, fichier FROM documents WHERE (eventid LIKE 'CFE\\_%' ESCAPE '\\' OR eventid LIKE 'TF\\_%' ESCAPE '\\') AND paiement IS NULL AND fichier IS NOT NULL LIMIT ?",
    )
    .all(limit);
}
// Oubli des modes memorises : quand les motifs de detection changent
// (PAIEMENT_CFE_VERSION), la retro-analyse repart de zero sur tous les avis.
export function resetPaiementCfe() {
  db.prepare("UPDATE documents SET paiement = NULL WHERE eventid LIKE 'CFE\\_%' ESCAPE '\\' OR eventid LIKE 'TF\\_%' ESCAPE '\\'").run();
}
export function getDocumentByEventid(client_id, eventid) {
  return db.prepare('SELECT * FROM documents WHERE client_id = ? AND eventid = ?').get(client_id, eventid);
}
// Securite : ne sert un fichier par chemin QUE s'il correspond a un document enregistre
// (evite la lecture de fichier arbitraire sur /api/documents/file?path=...).
export function documentAvecChemin(fichier) {
  return db.prepare('SELECT id FROM documents WHERE fichier = ?').get(String(fichier || ''));
}
export function listDocuments(client_id) {
  return db.prepare('SELECT * FROM documents WHERE client_id = ? ORDER BY recupere_le DESC, id DESC').all(client_id);
}
// Tous les documents (tous clients), du plus recent au plus ancien, avec le nom du client.
export function listAllDocuments() {
  return db
    .prepare(
      `
    SELECT d.id, d.client_id, d.libelle, d.fichier, d.eventid, d.recupere_le, d.paiement, c.nom AS client_nom
    FROM documents d LEFT JOIN clients c ON c.id = d.client_id
    ORDER BY d.recupere_le DESC, d.id DESC
  `,
    )
    .all();
}
// Un document par id (avec le nom du client), pour servir un fichier directement.
export function getDocument(id) {
  return db.prepare('SELECT d.*, c.nom AS client_nom FROM documents d LEFT JOIN clients c ON c.id = d.client_id WHERE d.id = ?').get(Number(id));
}
// Documents en double entre clients (src/doublons.js) : tous les documents, avec le nom et
// le SIRET de leur client, sans plafond.
export function documentsPourDoublons() {
  return db
    .prepare(
      'SELECT d.id, d.client_id, d.libelle, d.fichier, d.eventid, d.recupere_le, c.nom AS client_nom, c.siret AS client_siret FROM documents d JOIN clients c ON c.id = d.client_id',
    )
    .all();
}
export function deleteDocument(id) {
  db.prepare('DELETE FROM documents WHERE id = ?').run(Number(id));
}
export function addRun(client_id, { statut, message, nb_docs, phases }) {
  db.prepare('INSERT INTO runs (client_id, statut, message, nb_docs, phases) VALUES (?, ?, ?, ?, ?)').run(
    client_id,
    statut,
    message ?? null,
    nb_docs ?? 0,
    phases || null,
  );
}
export function dernierRun(client_id) {
  return db.prepare('SELECT * FROM runs WHERE client_id = ? ORDER BY lance_le DESC, id DESC LIMIT 1').get(client_id);
}
// Migration ponctuelle (v1.13.4) : la v1.13.3 notait « succes » des clients dont les avis
// n'avaient en realite jamais ete lus (ouverture du dossier non verifiee). La reprise (12 h)
// les aurait sautes : on les repasse en « echec » — historique conserve, avec une mention.
// `depuis` : horodatage UTC (« YYYY-MM-DD HH:MM:SS ») du debut de la periode suspecte.
export function invaliderRunsDefectueux(depuis) {
  return db
    .prepare(
      "UPDATE runs SET statut = 'echec', message = 'Invalidé (récupération 1.13.3 défectueuse), à refaire : ' || COALESCE(message, '') WHERE statut = 'succes' AND lance_le >= ?",
    )
    .run(depuis).changes;
}
// `depuis` (AAAA-MM-JJ[ HH:MM:SS], UTC comme lance_le) : seulement les passages a partir de cette date.
// `clientId` : seulement ce client (tout son historique, pas les derniers passages de la source).
export function listRuns(limit = 50, depuis = null, clientId = null) {
  const { where, params } = filtreRuns(depuis, clientId);
  return db
    .prepare(
      `
    SELECT r.*, c.nom AS client_nom FROM runs r LEFT JOIN clients c ON c.id = r.client_id
    ${where} ORDER BY r.lance_le DESC, r.id DESC LIMIT ?
  `,
    )
    .all(...params, limit);
}

// Compteurs du tableau de bord. L'interface telechargeait les listes COMPLETES
// (clients + documents + runs, sur les 6 sources) toutes les 10 s pour n'en faire
// que des .length — soit jusqu'a plusieurs Mo de JSON par minute pour afficher
// trois entiers. Trois COUNT(*) sur index font le meme travail en 50 octets.
export function stats() {
  return {
    clients: db.prepare('SELECT COUNT(*) AS n FROM clients').get().n,
    documents: db.prepare('SELECT COUNT(*) AS n FROM documents').get().n,
    runs: db.prepare('SELECT COUNT(*) AS n FROM runs').get().n,
    ...etatClients(db),
  };
}

// ---- Utilisateurs (collaborateurs du cabinet) & sessions ------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT NOT NULL UNIQUE,
    nom           TEXT,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'membre',
    actif         INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT DEFAULT (datetime('now')),
    last_login    TEXT
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expire_le  TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// Migration : apparence choisie par le collaborateur (JSON { theme, palette }, voir
// src/apparence.js ; NULL = jamais choisie, le navigateur garde son propre réglage).
{
  const cols = db
    .prepare('PRAGMA table_info(users)')
    .all()
    .map((c) => c.name);
  if (!cols.includes('apparence')) db.exec('ALTER TABLE users ADD COLUMN apparence TEXT');
}

// Migration : les sessions étaient enregistrées en clair. Hachées sur place, elles restent
// ouvertes.
if (hacherColonne(db, 'sessions', 'token')) effacerTraces(db);

// Double authentification (codes à 6 chiffres, codes de secours) et clés d'accès.
export const doubleAuth = creerDoubleAuth(db);

export function countUsers() {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
}
export function listUsers() {
  return db
    .prepare(
      `SELECT id, email, nom, role, actif, created_at, last_login, totp_secret IS NOT NULL AS double_auth,
              (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = users.id) AS nb_passkeys
       FROM users ORDER BY email COLLATE NOCASE`,
    )
    .all()
    .map((u) => ({ ...u, actif: !!u.actif, double_auth: !!u.double_auth }));
}
export function getUserByEmail(email) {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(
    String(email || '')
      .trim()
      .toLowerCase(),
  );
}
export function getUserById(id) {
  return db.prepare('SELECT id, email, nom, role, actif FROM users WHERE id = ?').get(id);
}
export function createUser({ email, nom, password_hash, role }) {
  const info = db
    .prepare('INSERT INTO users (email, nom, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(String(email).trim().toLowerCase(), nom ?? null, password_hash, role || 'membre');
  return getUserById(info.lastInsertRowid);
}
export function updateUserPassword(id, password_hash) {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(password_hash, id);
}
export function setUserActif(id, actif) {
  db.prepare('UPDATE users SET actif = ? WHERE id = ?').run(actif ? 1 : 0, id);
}
export function setUserRole(id, role) {
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
}
/** Apparence enregistrée ({ theme, palette }) ou null. Non validée ici : voir src/apparence.js. */
export function getUserApparence(id) {
  const r = db.prepare('SELECT apparence FROM users WHERE id = ?').get(id);
  try {
    return r?.apparence ? JSON.parse(r.apparence) : null;
  } catch {
    return null;
  }
}
export function setUserApparence(id, apparence) {
  db.prepare('UPDATE users SET apparence = ? WHERE id = ?').run(apparence ? JSON.stringify(apparence) : null, id);
}
export function deleteUser(id) {
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
}
export function touchUserLogin(id) {
  db.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ?").run(id);
}

// Le jeton de session n'est enregistré que haché (src/jetons.js) : le clair est dans le cookie.
export function createSession(token, userId, expireISO) {
  db.prepare('INSERT INTO sessions (token, user_id, expire_le) VALUES (?, ?, ?)').run(hacherJeton(token), userId, expireISO);
}
export function getSessionUser(token) {
  const r = db
    .prepare(
      `SELECT u.id, u.email, u.nom, u.role, u.actif, s.expire_le
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    )
    .get(hacherJeton(token));
  if (!r) return null;
  if (Date.parse(r.expire_le) < Date.now()) {
    deleteSession(token);
    return null;
  }
  if (!r.actif) return null;
  return { id: r.id, email: r.email, nom: r.nom, role: r.role };
}
export function deleteSession(token) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(hacherJeton(token));
}
export function deleteUserSessions(userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}
/** Ferme les autres sessions du collaborateur (celle-ci reste ouverte). */
export function deleteOtherSessions(userId, token) {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(userId, hacherJeton(token));
}
export function purgerSessionsExpirees() {
  db.prepare("DELETE FROM sessions WHERE expire_le < datetime('now')").run();
}
