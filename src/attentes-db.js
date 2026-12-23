// Dossiers mis de côté : « le client doit me répondre, ne m'en reparle pas avant le … ».
// Une mise de côté vaut pour UNE cause (mot de passe refusé, dossier introuvable, avis attendu…) :
// si le dossier est réglé, ou si son accès est modifié depuis, l'interface le montre de nouveau. Même base que les fusions
// (données transverses aux organismes). Aucune récupération n'en dépend.
import db from './fusions-db.js';
import { SOURCES } from './suivi.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS attentes (
    source    TEXT NOT NULL,
    client_id INTEGER NOT NULL,
    cause     TEXT NOT NULL,
    jusqu     TEXT NOT NULL,
    note      TEXT,
    par       TEXT,
    cree_le   TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (source, client_id, cause)
  );
`);

const aujourdhui = () => new Date().toISOString().slice(0, 10);

// Celles qui courent encore ; les autres sont effacées au passage. `jusqu` : le jour du retour.
export function listerAttentes() {
  db.prepare('DELETE FROM attentes WHERE jusqu <= ?').run(aujourdhui());
  return db.prepare('SELECT source, client_id, cause, jusqu, note, par, cree_le FROM attentes ORDER BY jusqu').all();
}

export function mettreDeCote({ source, client_id, cause, jusqu, note }, par) {
  const id = Number(client_id);
  if (!SOURCES.includes(source) || !Number.isInteger(id) || id < 1) throw new Error('Client inconnu.');
  if (!/^[a-z0-9]{1,30}$/.test(cause || '')) throw new Error('Motif inconnu.');
  if (!/^\d{4}-\d\d-\d\d$/.test(jusqu || '') || Number.isNaN(Date.parse(jusqu)) || jusqu <= aujourdhui()) throw new Error('Date invalide.');
  if (Date.parse(jusqu) > Date.now() + 800 * 86400000) throw new Error('Date trop lointaine.');
  db.prepare('INSERT OR REPLACE INTO attentes (source, client_id, cause, jusqu, note, par) VALUES (?, ?, ?, ?, ?, ?)').run(
    source,
    id,
    cause,
    jusqu,
    String(note || '')
      .trim()
      .slice(0, 300) || null,
    par || null,
  );
}

export function reprendre({ source, client_id, cause }) {
  db.prepare('DELETE FROM attentes WHERE source = ? AND client_id = ? AND cause = ?').run(String(source || ''), Number(client_id) || 0, String(cause || ''));
}
