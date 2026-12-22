// Jetons d'accès : hachage au repos et tickets signés de courte durée.
import crypto from 'node:crypto';

const PREFIXE = 'sha256:';

/**
 * Forme sous laquelle un jeton (session, connecteur OAuth, lien de téléchargement) est
 * enregistré en base. Le clair n'existe que chez son porteur : lire la base (ou une
 * sauvegarde) ne permet pas de se connecter. Un SHA-256 simple suffit : ces jetons sont
 * tirés au hasard (au moins 192 bits), contrairement à un mot de passe.
 */
export const hacherJeton = (jeton) => PREFIXE + crypto.createHash('sha256').update(String(jeton)).digest('hex');

/**
 * Migration : hache sur place les jetons encore en clair d'une colonne. Les jetons restent
 * valables (personne n'est déconnecté). Sans effet une fois faite.
 * @returns le nombre de jetons convertis
 */
export function hacherColonne(db, table, colonne) {
  const lignes = db.prepare(`SELECT rowid AS id, ${colonne} AS jeton FROM ${table} WHERE ${colonne} IS NOT NULL AND ${colonne} NOT LIKE '${PREFIXE}%'`).all();
  const maj = db.prepare(`UPDATE ${table} SET ${colonne} = ? WHERE rowid = ?`);
  for (const l of lignes) maj.run(hacherJeton(l.jeton), l.id);
  return lignes.length;
}

/**
 * Après une migration : réécrit le fichier de base et vide son journal. SQLite laisse sinon
 * les anciennes valeurs dans les pages libérées et dans le fichier -wal. Au mieux : un échec
 * (disque plein, base occupée) ne doit pas empêcher le portail de démarrer.
 */
export function effacerTraces(db) {
  try {
    db.exec('VACUUM;');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch (e) {
    console.warn(`[sécurité] anciens jetons hachés, mais nettoyage du fichier de base impossible : ${e.message}`);
  }
}

// ---- Tickets signés -------------------------------------------------------
// Entre deux étapes d'une connexion (mot de passe accepté, code attendu ; défi d'une clé
// d'accès), le serveur ne garde rien en mémoire : l'information part chez le navigateur,
// signée. Des inconnus peuvent donc demander autant de défis qu'ils veulent sans rien
// remplir. La clé est tirée à chaque démarrage : un redémarrage annule les étapes en cours.
const CLE_TICKETS = crypto.randomBytes(32);
const signer = (corps) => crypto.createHmac('sha256', CLE_TICKETS).update(corps).digest('base64url');
const consommes = new Map(); // ticket déjà utilisé -> date d'expiration

/** `usage` : à quoi sert le ticket ; il n'est accepté que pour cet usage. */
export function emettreTicket(usage, donnees, dureeMs) {
  const corps = Buffer.from(JSON.stringify({ usage, donnees, exp: Date.now() + dureeMs, n: crypto.randomBytes(16).toString('hex') })).toString('base64url');
  return `${corps}.${signer(corps)}`;
}
/** Données du ticket, ou null s'il est faux, expiré, déjà utilisé ou prévu pour un autre usage. */
export function lireTicket(usage, ticket) {
  const [corps, signature, reste] = String(ticket || '').split('.');
  if (!corps || !signature || reste !== undefined) return null;
  const attendue = Buffer.from(signer(corps));
  const fournie = Buffer.from(signature);
  if (attendue.length !== fournie.length || !crypto.timingSafeEqual(attendue, fournie)) return null;
  const t = JSON.parse(Buffer.from(corps, 'base64url').toString());
  if (t.usage !== usage || t.exp < Date.now() || consommes.has(ticket)) return null;
  return t.donnees;
}
/** À appeler quand le ticket a servi avec succès : il ne servira plus. */
export function consommerTicket(ticket) {
  const maintenant = Date.now();
  for (const [t, exp] of consommes) if (exp < maintenant) consommes.delete(t);
  consommes.set(ticket, JSON.parse(Buffer.from(ticket.split('.')[0], 'base64url').toString()).exp);
}
