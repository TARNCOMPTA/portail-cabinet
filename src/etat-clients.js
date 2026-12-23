// État des clients d'une source d'après leur DERNIER passage, pour le tableau de bord :
// { a_jour, echecs, jamais, dernier_run }. Même définition du « dernier passage » que
// listClients() ; la recherche s'appuie sur l'index idx_runs_client.
export function etatClients(db) {
  const e = { a_jour: 0, echecs: 0, jamais: 0, dernier_run: null };
  const lignes = db
    .prepare(
      `
    SELECT r.statut AS statut, COUNT(*) AS n, MAX(r.lance_le) AS dernier
    FROM clients c
    LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE client_id = c.id ORDER BY lance_le DESC, id DESC LIMIT 1)
    GROUP BY r.statut
  `,
    )
    .all();
  for (const l of lignes) {
    if (!l.statut) e.jamais += l.n;
    else if (l.statut.startsWith('echec')) e.echecs += l.n;
    else e.a_jour += l.n;
    if (l.dernier && (!e.dernier_run || l.dernier > e.dernier_run)) e.dernier_run = l.dernier;
  }
  return e;
}
