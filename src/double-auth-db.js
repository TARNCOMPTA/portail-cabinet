// Double authentification et clés d'accès des collaborateurs (tables de data/impots.db).
import crypto from 'node:crypto';
import { encrypt, decrypt } from './crypto.js';
import { hacherJeton } from './jetons.js';
import { base32, pasDuCode } from './totp.js';

const NB_CODES_SECOURS = 10;
// « abcd-EFGH … » : majuscules, espaces et tirets indifférents à la saisie.
const normaliserSecours = (code) =>
  String(code || '')
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, '');

export function creerDoubleAuth(db) {
  const cols = db
    .prepare('PRAGMA table_info(users)')
    .all()
    .map((c) => c.name);
  if (!cols.includes('totp_secret')) db.exec('ALTER TABLE users ADD COLUMN totp_secret TEXT'); // chiffré (src/crypto.js)
  if (!cols.includes('totp_depuis')) db.exec('ALTER TABLE users ADD COLUMN totp_depuis TEXT');
  if (!cols.includes('totp_dernier_pas')) db.exec('ALTER TABLE users ADD COLUMN totp_dernier_pas INTEGER');
  db.exec(`
    CREATE TABLE IF NOT EXISTS codes_secours (
      hash    TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS passkeys (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      credential_id        TEXT NOT NULL UNIQUE,
      cle_publique         TEXT NOT NULL,   -- SPKI, base64url
      algorithme           INTEGER NOT NULL,
      adresse              TEXT NOT NULL,   -- nom de domaine où la clé a été créée
      nom                  TEXT,
      compteur             INTEGER NOT NULL DEFAULT 0,
      cree_le              TEXT DEFAULT (datetime('now')),
      derniere_utilisation TEXT
    );
  `);

  const totpActif = (userId) => !!db.prepare('SELECT 1 FROM users WHERE id = ? AND totp_secret IS NOT NULL').get(userId);

  /** Nouveaux codes de secours (les anciens ne valent plus rien). Le clair n'existe qu'ici. */
  function renouvelerCodesSecours(userId) {
    db.prepare('DELETE FROM codes_secours WHERE user_id = ?').run(userId);
    const codes = Array.from({ length: NB_CODES_SECOURS }, () => base32(crypto.randomBytes(10))); // 80 bits, 16 caractères
    const ajout = db.prepare('INSERT INTO codes_secours (hash, user_id) VALUES (?, ?)');
    for (const c of codes) ajout.run(hacherJeton(c), userId);
    return codes.map((c) => c.match(/.{4}/g).join('-'));
  }

  return {
    totpActif,
    renouvelerCodesSecours,

    /** État affiché dans « Mon compte ». */
    etat(userId) {
      const u = db.prepare('SELECT totp_depuis FROM users WHERE id = ?').get(userId);
      return {
        totp: totpActif(userId),
        totp_depuis: u?.totp_depuis || null,
        codes_restants: db.prepare('SELECT COUNT(*) AS n FROM codes_secours WHERE user_id = ?').get(userId).n,
        passkeys: db.prepare('SELECT id, nom, adresse, cree_le, derniere_utilisation FROM passkeys WHERE user_id = ? ORDER BY id').all(userId),
      };
    },

    /** Active la double authentification. `pas` : intervalle du code de confirmation (déjà utilisé). */
    activerTotp(userId, secret, pas) {
      db.prepare("UPDATE users SET totp_secret = ?, totp_depuis = datetime('now'), totp_dernier_pas = ? WHERE id = ?").run(encrypt(secret), pas, userId);
      return renouvelerCodesSecours(userId);
    },
    desactiverTotp(userId) {
      db.prepare('UPDATE users SET totp_secret = NULL, totp_depuis = NULL, totp_dernier_pas = NULL WHERE id = ?').run(userId);
      db.prepare('DELETE FROM codes_secours WHERE user_id = ?').run(userId);
    },

    /**
     * Vérifie ET consomme un code : un code à 6 chiffres ne sert qu'une fois (même vu par
     * quelqu'un pendant la saisie), un code de secours disparaît après usage.
     */
    utiliserCode(userId, code) {
      const chiffres = String(code || '').replace(/\s/g, '');
      if (/^\d{6}$/.test(chiffres)) {
        const u = db.prepare('SELECT totp_secret FROM users WHERE id = ?').get(userId);
        const pas = u?.totp_secret ? pasDuCode(decrypt(u.totp_secret), chiffres) : null;
        if (pas === null) return false;
        return (
          db.prepare('UPDATE users SET totp_dernier_pas = ? WHERE id = ? AND (totp_dernier_pas IS NULL OR totp_dernier_pas < ?)').run(pas, userId, pas)
            .changes === 1
        );
      }
      const secours = normaliserSecours(code);
      if (secours.length !== 16) return false;
      return db.prepare('DELETE FROM codes_secours WHERE hash = ? AND user_id = ?').run(hacherJeton(secours), userId).changes === 1;
    },

    // ---- Clés d'accès ----
    ajouterPasskey(userId, { credential_id, cle_publique, algorithme, compteur, adresse, nom }) {
      const r = db
        .prepare('INSERT INTO passkeys (user_id, credential_id, cle_publique, algorithme, compteur, adresse, nom) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(userId, credential_id, cle_publique, algorithme, compteur, adresse, nom);
      return Number(r.lastInsertRowid);
    },
    trouverPasskey: (credentialId) => db.prepare('SELECT * FROM passkeys WHERE credential_id = ?').get(String(credentialId || '')) || null,
    identifiantsPasskeys: (userId, adresse) =>
      db
        .prepare('SELECT credential_id FROM passkeys WHERE user_id = ? AND adresse = ?')
        .all(userId, adresse)
        .map((p) => p.credential_id),
    noterPasskey(id, compteur) {
      db.prepare("UPDATE passkeys SET compteur = ?, derniere_utilisation = datetime('now') WHERE id = ?").run(compteur, id);
    },
    supprimerPasskey: (userId, id) => db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(Number(id), userId).changes,
    supprimerPasskeys: (userId) => db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(userId).changes,
  };
}
