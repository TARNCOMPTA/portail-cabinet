// Pièces des clients (onglet « Pièces clients ») : RIB, pièces d'identité, Sécurité sociale,
// Kbis, statuts, documents fiscaux et sociaux… déposées par le cabinet, ou par le client
// lui-même grâce à un LIEN DE DÉPÔT à durée limitée (page publique, src/routes/depot.js).
//
// Les fichiers sont CHIFFRÉS sur le disque (data/pieces/, AES-256-GCM, src/crypto.js) : ce
// sont des données personnelles sensibles, illisibles hors du portail (copie du disque,
// sauvegarde). Métadonnées dans data/pieces.db. Une pièce est rattachée à une fiche client
// d'une source (source + client_id, comme les fusions) ou à un « client sans robot »
// (source « libre ») ; le nom du client y est recopié pour rester lisible si la fiche
// disparaît.
//
// Sur le disque, le nom de chaque fichier est tiré au hasard : aucun chemin ne vient jamais
// du navigateur, et le contenu est vérifié (PDF, JPEG, PNG ou WebP, d'après ses premiers
// octets — pas d'après le nom ou le type annoncés).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync, readFileSync, unlinkSync, renameSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { chiffrerOctets, dechiffrerOctets } from './crypto.js';

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data');
export const PIECES_DIR = resolve(DATA_DIR, 'pieces');
mkdirSync(PIECES_DIR, { recursive: true });

const db = new DatabaseSync(resolve(DATA_DIR, 'pieces.db'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS clients_libres (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    nom        TEXT NOT NULL,
    siren      TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS liens_depot (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    hash       TEXT NOT NULL UNIQUE,          -- SHA-256 du jeton : le jeton lui-même n'est pas conservé
    source     TEXT NOT NULL,
    client_id  INTEGER NOT NULL,
    client_nom TEXT NOT NULL,
    demandes   TEXT NOT NULL DEFAULT '[]',    -- types de pièces demandées (JSON)
    expire_le  TEXT NOT NULL,                 -- ISO
    revoque    INTEGER NOT NULL DEFAULT 0,
    nb_depots  INTEGER NOT NULL DEFAULT 0,
    octets     INTEGER NOT NULL DEFAULT 0,
    cree_par   TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS pieces (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    source        TEXT NOT NULL,
    client_id     INTEGER NOT NULL,
    client_nom    TEXT NOT NULL,
    type          TEXT NOT NULL,
    libelle       TEXT,
    nom_fichier   TEXT NOT NULL,              -- nom d'origine, nettoyé (affichage, téléchargement)
    fichier       TEXT NOT NULL,              -- nom aléatoire dans data/pieces/
    mime          TEXT NOT NULL,
    taille        INTEGER NOT NULL,
    sha256        TEXT NOT NULL,              -- du contenu en clair : repère les doublons
    date_document TEXT,                       -- AAAA-MM-JJ
    expire_le     TEXT,                       -- AAAA-MM-JJ (pièce d'identité…)
    statut        TEXT NOT NULL DEFAULT 'ok', -- 'a_classer' : déposée par le client, à vérifier
    depose_par    TEXT NOT NULL,              -- e-mail du collaborateur, ou 'client'
    lien_id       INTEGER,
    created_at    TEXT DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_pieces_client ON pieces(source, client_id);
`);

export const TYPES = [
  { cle: 'identite', libelle: "Pièce d'identité" },
  { cle: 'secu', libelle: 'Sécurité sociale' },
  { cle: 'rib', libelle: 'RIB' },
  { cle: 'kbis', libelle: 'Kbis' },
  { cle: 'statuts', libelle: 'Statuts et actes' },
  { cle: 'fiscal', libelle: 'Documents fiscaux' },
  { cle: 'social', libelle: 'Documents sociaux' },
  { cle: 'contrat', libelle: 'Contrats et baux' },
  { cle: 'autre', libelle: 'Autre' },
];
const CLES_TYPES = new Set(TYPES.map((t) => t.cle));
export const libelleType = (cle) => TYPES.find((t) => t.cle === cle)?.libelle || 'Autre';
// Fiches client auxquelles une pièce peut se rattacher (clés de src/sources.js + « libre »).
export const SOURCES_PIECES = ['impots', 'urssaf', 'carpimko', 'carmf', 'carcdsf', 'carpv', 'ir', 'libre'];
export const TAILLE_MAX = 25 * 1024 * 1024; // par fichier
export const LIEN_MAX_FICHIERS = 40; // par lien de dépôt
export const LIEN_MAX_OCTETS = 200 * 1024 * 1024;
export const LIEN_DUREES = [7, 14, 30]; // jours
const EXTENSIONS = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/** Erreur « de saisie » : message montrable tel quel, code HTTP 400 par défaut. */
function refus(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  e.expose = true;
  return e;
}

/** Format réel d'après les premiers octets (le nom et le type annoncés ne comptent pas). */
export function formatDe(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  // Un PDF peut être précédé de quelques octets parasites : %PDF- dans le premier Ko.
  if (buf.subarray(0, 1024).includes('%PDF-')) return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Nom de fichier affichable et sûr (téléchargement, ZIP), avec l'extension du vrai format. */
export function nomPropre(nom, mime) {
  let n = String(nom || '')
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex -- caractères de contrôle retirés volontairement
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  if (!n || /^\.+$/.test(n)) n = 'document';
  const ext = EXTENSIONS[mime] || '';
  const deja = ext && (n.toLowerCase().endsWith(ext) || (mime === 'image/jpeg' && /\.jpe?g$/i.test(n)));
  if (ext && !deja) n = n.replace(/\.[a-z0-9]{1,5}$/i, '') + ext;
  return n;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function dateOuNull(v, champ) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v);
  if (!DATE.test(s) || Number.isNaN(Date.parse(s + 'T00:00:00Z'))) throw refus(`${champ} invalide (format AAAA-MM-JJ).`);
  return s;
}
const texteOuNull = (v, max = 200) => {
  const s = String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
  return s || null;
};
const sansFichier = ({ fichier, ...p }) => p; // le chemin disque ne sort pas
const cheminDe = (fichier) => resolve(PIECES_DIR, fichier);

// ---- Clients sans robot -----------------------------------------------------
export function listerClientsLibres() {
  return db.prepare('SELECT id, nom, siren, created_at FROM clients_libres ORDER BY nom COLLATE NOCASE').all();
}
export function getClientLibre(id) {
  return db.prepare('SELECT id, nom, siren FROM clients_libres WHERE id = ?').get(Number(id)) || null;
}
export function creerClientLibre({ nom, siren } = {}) {
  const n = texteOuNull(nom, 120);
  if (!n) throw refus('Nom du client obligatoire.');
  const s = String(siren ?? '').replace(/\s+/g, '');
  if (s && !/^\d{9}(\d{5})?$/.test(s)) throw refus('SIREN (9 chiffres) ou SIRET (14 chiffres) invalide.');
  const info = db.prepare('INSERT INTO clients_libres (nom, siren) VALUES (?, ?)').run(n, s || null);
  return getClientLibre(info.lastInsertRowid);
}
export function supprimerClientLibre(id) {
  const n = db.prepare("SELECT COUNT(*) AS n FROM pieces WHERE source = 'libre' AND client_id = ?").get(Number(id)).n;
  if (n) throw refus(`Ce client a encore ${n} pièce(s) : supprime-les d'abord.`, 409);
  db.prepare("UPDATE liens_depot SET revoque = 1 WHERE source = 'libre' AND client_id = ?").run(Number(id));
  return db.prepare('DELETE FROM clients_libres WHERE id = ?').run(Number(id)).changes > 0;
}

// ---- Pièces -----------------------------------------------------------------
/**
 * Enregistre (chiffré) un fichier déposé. Renvoie la pièce, avec doublon: true si ce même
 * contenu est déjà au dossier de ce client (rien n'est alors réenregistré).
 */
export function ajouterPiece({
  source,
  client_id,
  client_nom,
  type,
  contenu,
  nom,
  libelle,
  date_document,
  expire_le,
  statut = 'ok',
  depose_par,
  lien_id = null,
}) {
  if (!SOURCES_PIECES.includes(source)) throw refus('Fiche client inconnue.');
  const clientId = Number(client_id);
  if (!Number.isInteger(clientId) || clientId <= 0) throw refus('Fiche client inconnue.');
  if (!CLES_TYPES.has(type)) throw refus('Type de pièce inconnu.');
  if (!Buffer.isBuffer(contenu) || !contenu.length) throw refus('Fichier vide.');
  if (contenu.length > TAILLE_MAX) throw refus(`Fichier trop lourd (${Math.round(TAILLE_MAX / 1048576)} Mo maximum).`, 413);
  const mime = formatDe(contenu);
  if (!mime) throw refus('Format non accepté : PDF, JPEG, PNG ou WebP uniquement.', 415);
  const dateDoc = dateOuNull(date_document, 'Date du document');
  const finValidite = dateOuNull(expire_le, 'Date de fin de validité');
  const sha256 = createHash('sha256').update(contenu).digest('hex');
  const existante = db.prepare('SELECT * FROM pieces WHERE source = ? AND client_id = ? AND sha256 = ?').get(source, clientId, sha256);
  if (existante) return { ...sansFichier(existante), doublon: true };
  const fichier = `${randomUUID()}.enc`;
  const temporaire = cheminDe(`${fichier}.tmp`);
  writeFileSync(temporaire, chiffrerOctets(contenu), { mode: 0o600 });
  renameSync(temporaire, cheminDe(fichier));
  try {
    const info = db
      .prepare(
        `INSERT INTO pieces (source, client_id, client_nom, type, libelle, nom_fichier, fichier, mime, taille, sha256, date_document, expire_le, statut, depose_par, lien_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        source,
        clientId,
        texteOuNull(client_nom, 160) || 'Client',
        type,
        texteOuNull(libelle),
        nomPropre(nom, mime),
        fichier,
        mime,
        contenu.length,
        sha256,
        dateDoc,
        finValidite,
        statut === 'a_classer' ? 'a_classer' : 'ok',
        String(depose_par || 'inconnu').slice(0, 160),
        lien_id,
      );
    return getPiece(info.lastInsertRowid);
  } catch (e) {
    unlinkSync(cheminDe(fichier)); // la base a refusé : pas de fichier orphelin
    throw e;
  }
}

/** Pièces (sans chemin disque), les plus récentes d'abord ; filtrables par fiche client. */
export function listerPieces({ source, client_id } = {}) {
  const rows =
    source && client_id
      ? db.prepare('SELECT * FROM pieces WHERE source = ? AND client_id = ? ORDER BY created_at DESC, id DESC').all(String(source), Number(client_id))
      : db.prepare('SELECT * FROM pieces ORDER BY created_at DESC, id DESC').all();
  return rows.map(sansFichier);
}
export function getPiece(id) {
  const p = db.prepare('SELECT * FROM pieces WHERE id = ?').get(Number(id));
  return p ? sansFichier(p) : null;
}
/** { piece, contenu } déchiffré, ou null si la pièce n'existe pas (erreur si illisible). */
export function lirePiece(id) {
  const p = db.prepare('SELECT * FROM pieces WHERE id = ?').get(Number(id));
  if (!p) return null;
  return { piece: sansFichier(p), contenu: dechiffrerOctets(readFileSync(cheminDe(p.fichier))) };
}
/** Modifie le classement d'une pièce (type, libellé, dates, statut). */
export function modifierPiece(id, modif = {}) {
  const p = db.prepare('SELECT * FROM pieces WHERE id = ?').get(Number(id));
  if (!p) return null;
  const v = {
    type: modif.type !== undefined ? String(modif.type) : p.type,
    libelle: modif.libelle !== undefined ? texteOuNull(modif.libelle) : p.libelle,
    date_document: modif.date_document !== undefined ? dateOuNull(modif.date_document, 'Date du document') : p.date_document,
    expire_le: modif.expire_le !== undefined ? dateOuNull(modif.expire_le, 'Date de fin de validité') : p.expire_le,
    statut: modif.statut !== undefined ? String(modif.statut) : p.statut,
  };
  if (!CLES_TYPES.has(v.type)) throw refus('Type de pièce inconnu.');
  if (!['ok', 'a_classer'].includes(v.statut)) throw refus('Statut inconnu.');
  db.prepare('UPDATE pieces SET type = ?, libelle = ?, date_document = ?, expire_le = ?, statut = ? WHERE id = ?').run(
    v.type,
    v.libelle,
    v.date_document,
    v.expire_le,
    v.statut,
    p.id,
  );
  return getPiece(p.id);
}
export function supprimerPiece(id) {
  const p = db.prepare('SELECT * FROM pieces WHERE id = ?').get(Number(id));
  if (!p) return false;
  db.prepare('DELETE FROM pieces WHERE id = ?').run(p.id);
  try {
    unlinkSync(cheminDe(p.fichier));
  } catch {
    /* déjà absent */
  }
  return true;
}
export function compteurs() {
  const r = db.prepare("SELECT COUNT(*) AS total, SUM(statut = 'a_classer') AS a_classer FROM pieces").get();
  return { total: r.total, a_classer: r.a_classer || 0 };
}
/** Fichier chiffré présent ? (contrôle de cohérence, tests) */
export const fichierPresent = (id) => {
  const p = db.prepare('SELECT fichier FROM pieces WHERE id = ?').get(Number(id));
  return !!p && existsSync(cheminDe(p.fichier));
};
export const cheminChiffre = (id) => {
  const p = db.prepare('SELECT fichier FROM pieces WHERE id = ?').get(Number(id));
  return p ? cheminDe(p.fichier) : null;
};

// ---- Liens de dépôt ---------------------------------------------------------
const FORMAT_JETON = /^[A-Za-z0-9_-]{32}$/;
const hacher = (jeton) => createHash('sha256').update(String(jeton)).digest('hex');
const lienLisible = (l) => {
  if (!l) return null;
  const { hash, ...reste } = l; // l'empreinte du jeton ne sort pas
  let demandes = [];
  try {
    demandes = JSON.parse(l.demandes || '[]');
  } catch {
    demandes = [];
  }
  const expire = Date.parse(l.expire_le) <= Date.now();
  return { ...reste, demandes, revoque: !!l.revoque, expire, actif: !l.revoque && !expire };
};

/** Crée un lien ; le JETON n'est renvoyé qu'ici (seule son empreinte est conservée). */
export function creerLien({ source, client_id, client_nom, jours = 14, demandes = [], cree_par }) {
  if (!SOURCES_PIECES.includes(source)) throw refus('Fiche client inconnue.');
  const clientId = Number(client_id);
  if (!Number.isInteger(clientId) || clientId <= 0) throw refus('Fiche client inconnue.');
  const j = Number(jours);
  if (!LIEN_DUREES.includes(j)) throw refus(`Durée invalide (${LIEN_DUREES.join(', ')} jours).`);
  const types = [...new Set((Array.isArray(demandes) ? demandes : []).map(String))];
  if (types.some((t) => !CLES_TYPES.has(t))) throw refus('Type de pièce inconnu.');
  const jeton = randomBytes(24).toString('base64url'); // 32 caractères, 192 bits
  const expire_le = new Date(Date.now() + j * 86400000).toISOString();
  const info = db
    .prepare('INSERT INTO liens_depot (hash, source, client_id, client_nom, demandes, expire_le, cree_par) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(
      hacher(jeton),
      source,
      clientId,
      texteOuNull(client_nom, 160) || 'Client',
      JSON.stringify(types),
      expire_le,
      cree_par ? String(cree_par).slice(0, 160) : null,
    );
  return { jeton, lien: getLien(info.lastInsertRowid) };
}
export function getLien(id) {
  return lienLisible(db.prepare('SELECT * FROM liens_depot WHERE id = ?').get(Number(id)));
}
/** Lien correspondant à un jeton (actif ou non), ou null si le jeton ne correspond à rien. */
export function lienParJeton(jeton) {
  if (!FORMAT_JETON.test(String(jeton || ''))) return null;
  return lienLisible(db.prepare('SELECT * FROM liens_depot WHERE hash = ?').get(hacher(jeton)));
}
export function listerLiens() {
  return db.prepare('SELECT * FROM liens_depot ORDER BY created_at DESC, id DESC LIMIT 200').all().map(lienLisible);
}
export function revoquerLien(id) {
  return db.prepare('UPDATE liens_depot SET revoque = 1 WHERE id = ?').run(Number(id)).changes > 0;
}
/** Vérifie qu'un nouveau dépôt de `taille` octets tient dans le quota du lien (sinon lève 429). */
export function verifierQuota(lien, taille) {
  if (lien.nb_depots >= LIEN_MAX_FICHIERS) throw refus(`Nombre maximal de documents atteint pour ce lien (${LIEN_MAX_FICHIERS}). Contactez le cabinet.`, 429);
  if (lien.octets + taille > LIEN_MAX_OCTETS) throw refus('Volume maximal atteint pour ce lien. Contactez le cabinet.', 429);
}
export function compterDepot(id, taille) {
  db.prepare('UPDATE liens_depot SET nb_depots = nb_depots + 1, octets = octets + ? WHERE id = ?').run(Number(taille), Number(id));
}
/** Pièces déposées par le client via ce lien (nom, type, date : de quoi lui confirmer la réception). */
export function depotsDuLien(id) {
  return db.prepare('SELECT type, nom_fichier, created_at FROM pieces WHERE lien_id = ? ORDER BY id').all(Number(id));
}
