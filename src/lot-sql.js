// Execute `fn` dans UNE transaction SQLite : un seul COMMIT (et une seule synchro disque)
// pour tout le lot, au lieu d'un par ecriture. Annule tout si `fn` ou le COMMIT echoue.
export function enLot(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* transaction deja terminee (COMMIT parti en erreur) : rien a annuler */
    }
    throw e;
  }
}
