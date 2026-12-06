// Routes de diagnostic, réservées aux administrateurs : captures des robots, dernier passage
// IR d'un client.
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync, statSync, existsSync } from 'node:fs';
import * as ir from '../ir-db.js';
import { lireDiagnostic as lireDiagnosticIr } from '../scraper-ir.js';
import { requireAdmin } from '../auth.js';

// Racine du projet (dossier de server.js) : les robots enregistrent dans <racine>/downloads.
const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// ---- Captures de debug (diagnostic scraping) ------------------------------
// Sert la capture .png la plus recente d'une source, pour la consulter dans le
// navigateur sans scp. ?source=carpimko|urssaf|impots ; ?list=1 pour la liste.
const DEBUG_DIRS = {
  carpimko: resolve(RACINE, 'downloads', 'carpimko'),
  urssaf: resolve(RACINE, 'downloads', 'urssaf'),
  impots: resolve(RACINE, 'downloads'),
};
function listerCaptures(base) {
  const out = [];
  const walk = (d) => {
    let entrees = [];
    try {
      entrees = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entrees) {
      const p = resolve(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.png$/i.test(e.name)) {
        try {
          out.push({ path: p, mtime: statSync(p).mtimeMs });
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(base);
  return out.sort((a, b) => b.mtime - a.mtime);
}

export function installerDiagnostic(app) {
  // Captures de diagnostic (screenshots des sessions de scraping) : elles peuvent montrer
  // des ecrans de connexion aux caisses, donc des identifiants/PII clients. Reservees aux
  // admins (avant : accessibles a tout collaborateur authentifie). Non appelees par l'UI.
  app.get('/api/debug/captures', requireAdmin, (req, res) => {
    const base = DEBUG_DIRS[String(req.query.source || '').toLowerCase()] || DEBUG_DIRS.carpimko;
    res.json(
      listerCaptures(base)
        .slice(0, 50)
        .map((c) => ({ fichier: c.path.split(/[\\/]/).pop(), date: new Date(c.mtime).toISOString(), path: c.path })),
    );
  });
  app.get('/api/debug/last', requireAdmin, (req, res) => {
    const base = DEBUG_DIRS[String(req.query.source || '').toLowerCase()] || DEBUG_DIRS.carpimko;
    const caps = listerCaptures(base);
    if (!caps.length) return res.status(404).send('Aucune capture de debug pour cette source.');
    res.sendFile(caps[0].path);
  });
  app.get('/api/debug/file', requireAdmin, (req, res) => {
    // Sert une capture par chemin, en verrouillant l'acces au dossier downloads/.
    // Le confinement teste `racine + sep` : `startsWith(racine)` seul laissait passer un
    // dossier FRERE prefixe (ex. downloads-autre/…), une traversee hors du dossier vise.
    const p = resolve(String(req.query.path || ''));
    const racine = resolve(RACINE, 'downloads');
    if ((p !== racine && !p.startsWith(racine + sep)) || !/\.(png|json|txt)$/i.test(p) || !existsSync(p)) return res.status(404).end();
    res.type(/\.png$/i.test(p) ? 'image/png' : 'text/plain').sendFile(p);
  });
  // Diagnostic du dernier passage IR d'un client (pages vues, liens, fichiers tentes) : sert a
  // cartographier l'espace particulier. Admin seulement (donnees personnelles du client).
  app.get('/api/ir-diagnostic/:id', requireAdmin, (req, res) => {
    const c = ir.getClient(Number(req.params.id));
    if (!c) return res.status(404).json({ error: 'Client introuvable.' });
    res.json(lireDiagnosticIr(c) || { vide: true });
  });
}
