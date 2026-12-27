// Clients retirés du portail (sources SYNCHRONISÉES : impôts, URSSAF), dits « liste noire » :
// la synchronisation du portefeuille ne les recrée pas. Leur fiche, leurs documents et leur
// historique sont gardés avec l'entrée : « Réintégrer » les remet tels quels (mêmes numéros,
// donc mêmes fusions, mises de côté et messages lus). Les fichiers, eux, ne bougent pas.
// Factory : chaque source l'instancie sur SA base SQLite.
import { enLot } from './lot-sql.js';

export function creerListeNoire(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS liste_noire (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    siret      TEXT UNIQUE NOT NULL,
    nom        TEXT,
    cabinet_id INTEGER,
    ajoute_le  TEXT DEFAULT (datetime('now'))
  );`);
  const colonnes = (table) =>
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((c) => c.name);
  if (!colonnes('liste_noire').includes('sauvegarde')) db.exec('ALTER TABLE liste_noire ADD COLUMN sauvegarde TEXT');

  // Les comptes URSSAF personnels ont des lettres (« GQ… »), qu'on garde. Les entrées d'avant la
  // 1.13.59 les avaient perdues : on les reconnaît encore sur leurs seuls chiffres.
  const norm = (s) =>
    String(s || '')
      .toUpperCase()
      .replace(/[^0-9A-Z]/g, '');
  const cles = (s) => [norm(s), norm(s).replace(/\D/g, '')];
  const entreePar = (siret) => db.prepare("SELECT * FROM liste_noire WHERE siret IN (?, ?) AND siret != ''").get(...cles(siret));
  const lire = (entree) => (entree?.sauvegarde ? JSON.parse(entree.sauvegarde) : { client: null, documents: [], runs: [] });

  // Remet une ligne gardée ; une colonne disparue depuis est ignorée.
  function remettre(table, ligne) {
    const cols = colonnes(table).filter((c) => c in ligne);
    return db.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => ligne[c]));
  }

  const reintegrerEntree = (entree) =>
    enLot(db, () => {
      const garde = lire(entree);
      const present = db.prepare('SELECT id FROM clients WHERE siret = ?').get(garde.client?.siret ?? entree.siret);
      const cabinet = entree.cabinet_id && db.prepare('SELECT id FROM cabinets WHERE id = ?').get(entree.cabinet_id) ? entree.cabinet_id : null;
      let id = present?.id;
      if (!id) {
        const fiche = { nom: entree.nom || entree.siret, siret: entree.siret, ...garde.client, cabinet_id: cabinet };
        if (fiche.id && db.prepare('SELECT 1 FROM clients WHERE id = ?').get(fiche.id)) delete fiche.id;
        id = Number(remettre('clients', fiche).lastInsertRowid);
      }
      for (const d of garde.documents) remettre('documents', { ...d, client_id: id });
      for (const r of garde.runs) remettre('runs', { ...r, client_id: id });
      db.prepare('DELETE FROM liste_noire WHERE id = ?').run(entree.id);
      return { nom: entree.nom, client_id: id, documents: garde.documents.length, deja_present: !!present, sans_cabinet: !present && !cabinet };
    });

  return {
    listListeNoire: () =>
      db
        .prepare(
          `SELECT id, siret, nom, cabinet_id, ajoute_le, COALESCE(json_array_length(sauvegarde, '$.documents'), 0) AS nb_docs
           FROM liste_noire ORDER BY ajoute_le DESC, id DESC`,
        )
        .all(),
    estListeNoire: (siret) => !!entreePar(siret),
    // Retire un client : fiche, documents et historique passent dans l'entrée, puis quittent les listes.
    retirerClient: (id) =>
      enLot(db, () => {
        const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(id));
        if (!client) return null;
        const avant = lire(entreePar(client.siret)); // déjà retiré une fois sous ce SIRET : on ajoute
        const siens = (table) => db.prepare(`SELECT * FROM ${table} WHERE client_id = ? ORDER BY id`).all(client.id);
        const documents = siens('documents');
        const garde = { client, documents: [...avant.documents, ...documents], runs: [...avant.runs, ...siens('runs')] };
        db.prepare('DELETE FROM liste_noire WHERE siret IN (?, ?)').run(...cles(client.siret));
        db.prepare('INSERT INTO liste_noire (siret, nom, cabinet_id, sauvegarde) VALUES (?, ?, ?, ?)').run(
          norm(client.siret) || `SANS-SIRET-${client.id}`,
          client.nom,
          client.cabinet_id ?? null,
          JSON.stringify(garde),
        );
        db.prepare('DELETE FROM clients WHERE id = ?').run(client.id); // documents et runs suivent (CASCADE)
        return { nom: client.nom, siret: client.siret, documents: documents.length };
      }),
    reintegrer: (id) => {
      const entree = db.prepare('SELECT * FROM liste_noire WHERE id = ?').get(Number(id));
      return entree ? reintegrerEntree(entree) : null;
    },
    // Ajout ou import MANUEL d'un client retiré : geste volontaire, il revient avec ses documents.
    reintegrerParSiret: (siret) => {
      const entree = entreePar(siret);
      return entree ? reintegrerEntree(entree) : null;
    },
  };
}
