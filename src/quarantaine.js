// Gestion des documents mis en QUARANTAINE par la vérification d'appartenance
// (src/validation-pdf.js) : lister, servir, réintégrer, supprimer.
//
// Arborescence : downloads/_quarantaine/<source>/<clientId_nom>/<fichier>.pdf
// avec, à côté de chaque PDF, un manifeste <fichier>.pdf.json (source, client, chemin
// d'origine, libellé, eventid/date du document, raison du rejet). Sans ce manifeste on
// pourrait remettre le fichier en place mais pas recréer sa ligne en base : il serait
// retéléchargé puis remis en quarantaine au passage suivant, en boucle.
import { readdirSync, statSync, existsSync, readFileSync, mkdirSync, renameSync, copyFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { resolve, dirname, basename, relative, sep } from 'node:path';
import { QUARANTAINE_DIR } from './validation-pdf.js';

export { QUARANTAINE_DIR };

/** Résout un identifiant relatif (« impots/12_DUPONT/avis.pdf ») en chemin absolu
 *  VERROUILLÉ dans le dossier de quarantaine. null si la cible en sort (anti-LFI). */
export function cheminSur(rel) {
  const cible = resolve(QUARANTAINE_DIR, String(rel || ''));
  const racine = resolve(QUARANTAINE_DIR);
  if (cible !== racine && !cible.startsWith(racine + sep)) return null;
  return cible;
}

/** Comme cheminSur, mais seulement pour un DOCUMENT : un fichier ordinaire, hors manifeste.
 *  Écarte la racine (identifiant vide), les dossiers (identifiant tronqué) et les .json :
 *  sans ça, supprimer « rien » tentait d'effacer le dossier de quarantaine (erreur 500). */
export function documentSur(rel) {
  const p = cheminSur(rel);
  if (!p || p.endsWith('.json')) return null;
  try {
    return statSync(p).isFile() ? p : null;
  } catch {
    return null;
  }
}

const relatif = (abs) => relative(QUARANTAINE_DIR, abs).split(sep).join('/');

/** Liste les documents en quarantaine, du plus récent au plus ancien. */
export function listerQuarantaine() {
  const out = [];
  const racine = resolve(QUARANTAINE_DIR);
  if (!existsSync(racine)) return out;
  const parcourir = (dir) => {
    let entrees = [];
    try {
      entrees = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entrees) {
      const p = resolve(dir, e.name);
      if (e.isDirectory()) {
        parcourir(p);
        continue;
      }
      if (e.name.endsWith('.json')) continue; // manifeste, listé avec son PDF
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      let meta = {};
      try {
        if (existsSync(`${p}.json`)) meta = JSON.parse(readFileSync(`${p}.json`, 'utf8'));
      } catch {
        /* manifeste illisible : on liste quand meme le fichier */
      }
      // Repli quand le manifeste manque (fichier mis en quarantaine avant cette version) :
      // la source et le client se deduisent du chemin <source>/<clientId_nom>/...
      const parts = relatif(p).split('/');
      const idDossier = (parts[1] || '').match(/^(\d+)_/);
      out.push({
        id: relatif(p),
        fichier: e.name,
        taille: st.size,
        date: (meta.date || st.mtime.toISOString()).slice(0, 19).replace('T', ' '),
        source: meta.source || parts[0] || '',
        // Le client sert au tri automatique meme sans manifeste ; la reintegration, elle,
        // reste conditionnee au manifeste (seul lui connait le chemin d'origine exact).
        clientId: meta.clientId ?? (idDossier ? Number(idDossier[1]) : null),
        clientNom: meta.clientNom || (parts[1] || '').replace(/^\d+_/, '').replace(/_/g, ' '),
        raison: meta.raison || 'Document non attribuable à ce client (vérification d’appartenance).',
        libelle: meta.libelle || null,
        origine: meta.origine || null,
        reintegrable: !!(meta.origine && meta.clientId),
      });
    }
  };
  parcourir(racine);
  return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

/** Identifiants (eventid) des documents d'un client DÉJÀ en quarantaine, lus dans les
 *  manifestes. Le robot ne les retélécharge pas : sans cela, un courrier générique
 *  (sans identifiant du client) repartait en quarantaine chaque nuit, en un nouvel
 *  exemplaire (cas réel URSSAF : 82 copies du même PDF pour un client). */
export function eventidsEnQuarantaine(source, clientId) {
  return new Set(
    manifestesClient(source, clientId)
      .filter((m) => m.eventid)
      .map((m) => String(m.eventid)),
  );
}

/** Noms des fichiers d'origine (chemin avant mise en quarantaine) des documents d'un client
 *  en quarantaine, limites a ceux dont l'eventid commence par `prefixeEventid` (ex. les PJ
 *  d'UN echange : « MSG_<num>_PJ »). Pour les pieces jointes, le nom est plus sur que
 *  l'eventid seul : celui-ci peut porter un RANG, qu'une reponse ajoutee a l'echange decale. */
export function fichiersEnQuarantaine(source, clientId, prefixeEventid = '') {
  return new Set(
    manifestesClient(source, clientId)
      .filter((m) => m.origine && String(m.eventid || '').startsWith(prefixeEventid))
      .map((m) => basename(String(m.origine))),
  );
}

/** Documents d'un client en quarantaine, comptés par LIBELLÉ (Map libellé -> nombre de
 *  documents distincts). Pour les sources sans identifiant stable : la CARPIMKO régénère
 *  le nom du fichier à chaque visite, son dédoublonnage en base se fait déjà sur le
 *  libellé (qui porte la date du document). Un même PDF remis en quarantaine chaque
 *  semaine (même fichier d'origine, cas réel : 8 copies) ne compte qu'une fois ; deux
 *  documents distincts au même libellé (fichiers d'origine « x.pdf » et « x (2).pdf »)
 *  comptent pour deux. */
export function libellesEnQuarantaine(source, clientId) {
  const origines = new Map();
  for (const m of manifestesClient(source, clientId)) {
    if (!m.libelle) continue;
    const lib = String(m.libelle);
    if (!origines.has(lib)) origines.set(lib, new Set());
    origines.get(lib).add(m.origine ? basename(String(m.origine)) : '');
  }
  return new Map([...origines].map(([lib, fichiers]) => [lib, fichiers.size]));
}

// Manifestes des documents d'un client en quarantaine (dossiers <id>_<nom> de la source).
function manifestesClient(source, clientId) {
  const out = [];
  const dir = resolve(QUARANTAINE_DIR, String(source));
  let dossiers = [];
  try {
    dossiers = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out; // aucune quarantaine pour cette source
  }
  for (const d of dossiers) {
    if (!d.isDirectory() || !d.name.startsWith(`${clientId}_`)) continue; // dossier <id>_<nom>
    let fichiers = [];
    try {
      fichiers = readdirSync(resolve(dir, d.name));
    } catch {
      continue;
    }
    for (const f of fichiers) {
      if (!f.endsWith('.json')) continue;
      try {
        const m = JSON.parse(readFileSync(resolve(dir, d.name, f), 'utf8'));
        if (m.clientId == null || Number(m.clientId) === Number(clientId)) out.push(m);
      } catch {
        /* manifeste illisible : ignore */
      }
    }
  }
  return out;
}

/** Une entrée précise (ou null). */
export function trouverQuarantaine(id) {
  return listerQuarantaine().find((q) => q.id === id) || null;
}

// Déplacement robuste (volumes différents -> copie + suppression).
export function deplacerFichier(de, vers) {
  mkdirSync(dirname(vers), { recursive: true });
  try {
    renameSync(de, vers);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    copyFileSync(de, vers);
    unlinkSync(de);
  }
}

/** Supprime définitivement un document en quarantaine (et son manifeste). */
export function supprimerQuarantaine(id) {
  const p = documentSur(id);
  if (!p) return { ok: false, error: 'Document introuvable.' };
  unlinkSync(p);
  if (existsSync(`${p}.json`)) unlinkSync(`${p}.json`);
  return { ok: true };
}

/** Retire les dossiers devenus vides (la racine de quarantaine, elle, est conservée).
 *  Sans ça, vider la quarantaine laisserait des centaines de dossiers clients vides. */
export function nettoyerDossiersVides() {
  const racine = resolve(QUARANTAINE_DIR);
  if (!existsSync(racine)) return 0;
  let retires = 0;
  const parcourir = (dir) => {
    let entrees = [];
    try {
      entrees = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entrees) if (e.isDirectory()) parcourir(resolve(dir, e.name));
    if (dir === racine) return; // on ne supprime jamais le dossier de quarantaine lui-même
    try {
      if (!readdirSync(dir).length) {
        rmdirSync(dir);
        retires++;
      }
    } catch {
      /* dossier verrouillé ou déjà parti : sans conséquence */
    }
  };
  parcourir(racine);
  return retires;
}

/** Suppression en lot (vidage de la quarantaine), dossiers vides nettoyés au passage.
 *  @returns {{supprimes:number, echecs:string[]}} */
export function supprimerLot(ids) {
  let supprimes = 0;
  const echecs = [];
  for (const id of ids || []) {
    try {
      const r = supprimerQuarantaine(id);
      if (r.ok) supprimes++;
      else echecs.push(`${id} : ${r.error}`);
    } catch (e) {
      echecs.push(`${id} : ${e.message}`);
    }
  }
  nettoyerDossiersVides();
  return { supprimes, echecs };
}

/**
 * Remet un document à sa place (le dossier du client). N'ENREGISTRE PAS en base :
 * l'appelant le fait avec les métadonnées renvoyées, car seul lui connaît la base de
 * la source. En cas d'échec d'enregistrement, `annuler()` remet le fichier en quarantaine.
 * @returns {{ok:true, destination:string, meta:object, annuler:Function}|{ok:false,error:string}}
 */
export function reintegrer(id) {
  const p = documentSur(id);
  if (!p) return { ok: false, error: 'Document introuvable.' };
  let meta = {};
  try {
    meta = JSON.parse(readFileSync(`${p}.json`, 'utf8'));
  } catch {
    return {
      ok: false,
      error:
        'Métadonnées absentes : impossible de réintégrer automatiquement (télécharge le document et classe-le à la main, puis supprime-le de la quarantaine).',
    };
  }
  if (!meta.origine || !meta.clientId) return { ok: false, error: 'Métadonnées incomplètes (origine ou client manquant).' };
  // Ne jamais ecraser un document deja present a destination.
  let dest = meta.origine;
  if (existsSync(dest)) {
    const ext = (basename(dest).match(/\.[a-z0-9]+$/i) || [''])[0];
    const base = ext ? dest.slice(0, -ext.length) : dest;
    let i = 2;
    while (existsSync(dest) && i < 100) dest = `${base} (${i++})${ext}`;
  }
  deplacerFichier(p, dest);
  if (existsSync(`${p}.json`)) unlinkSync(`${p}.json`);
  return {
    ok: true,
    destination: dest,
    meta,
    annuler: () => {
      try {
        deplacerFichier(dest, p);
      } catch {
        /* best-effort */
      }
    },
  };
}
