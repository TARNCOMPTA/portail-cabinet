// Routes de la quarantaine (documents rejetés par la vérification d'appartenance) : liste,
// tri automatique, réintégration, suppression ; documents en double entre clients.
import { basename } from 'node:path';
import { listClients, documentsPourDoublons, deleteDocument } from '../db.js';
import { resumerDoublons, regrouperDoublons, retirerCopies } from '../doublons.js';
import { listerQuarantaine, cheminSur, documentSur, reintegrer, supprimerQuarantaine, supprimerLot } from '../quarantaine.js';
import { indexerPortefeuille, analyserEntree, creerPause } from '../quarantaine-tri.js';
import { reintegrerEnLot } from '../quarantaine-lot.js';
import * as carpimko from '../carpimko-db.js';
import * as carmf from '../carmf-db.js';
import * as carcdsf from '../carcdsf-db.js';
import * as carpv from '../carpv-db.js';
import * as ir from '../ir-db.js';
import * as urssafDb from '../urssaf-db.js';
import { requireAdmin } from '../auth.js';
import { AJOUT_PAR_SOURCE, LOT_PAR_SOURCE } from '../sources.js';
import { envoyerFichierSite } from './documents.js';

// ---- Quarantaine (documents rejetes par la verification d'appartenance) -----
// Le scan du dossier est SYNCHRONE (des milliers de fichiers + leur manifeste) : le
// refaire a chaque affichage figerait la boucle d'evenements. On garde donc la liste en
// memoire, invalidee des qu'on y touche et rafraichie au bout d'une minute.
const CLIENTS_PAR_SOURCE = {
  impots: () => listClients(),
  urssaf: () => urssafDb.listClients(),
  carpimko: () => carpimko.listClients(),
  carmf: () => carmf.listClients(),
  carcdsf: () => carcdsf.listClients(),
  carpv: () => carpv.listClients(),
  ir: () => ir.listClients(),
};
const QUARANTAINE_TTL = 60_000;
let cacheQuarantaine = { liste: null, le: 0 };
function quarantaineListe(forcer = false) {
  if (forcer || !cacheQuarantaine.liste || Date.now() - cacheQuarantaine.le > QUARANTAINE_TTL) {
    cacheQuarantaine = { liste: listerQuarantaine(), le: Date.now() };
  }
  return cacheQuarantaine.liste;
}
const invaliderQuarantaine = () => {
  cacheQuarantaine = { liste: null, le: 0 };
};

// Etat du tri automatique (une seule analyse a la fois, comme les recuperations).
const tri = {
  actif: false,
  total: 0,
  fait: 0,
  demarre_le: null,
  fini_le: null,
  erreur: null,
  compte: {},
  verdicts: new Map(), // id de quarantaine -> { verdict, motif, proprietaire? }
};
let triArret = false;
const compteVide = () => ({ client: 0, autre: 0, indetermine: 0, illisible: 0, erreur: 0 });
const etatTri = () => ({
  actif: tri.actif,
  total: tri.total,
  fait: tri.fait,
  demarre_le: tri.demarre_le,
  fini_le: tri.fini_le,
  erreur: tri.erreur,
  compte: tri.compte,
  analyses: tri.verdicts.size,
});

// Selection commune a l'affichage et au vidage : le bouton « Vider » doit porter
// EXACTEMENT sur ce que l'ecran montre, sans quoi on supprimerait plus que prevu.
function filtrerQuarantaine({ source, verdict, q }, tout = quarantaineListe()) {
  const texte = String(q || '')
    .trim()
    .toLowerCase();
  let liste = tout;
  if (source) liste = liste.filter((d) => d.source === String(source).trim());
  if (verdict) liste = liste.filter((d) => (tri.verdicts.get(d.id)?.verdict || 'non_analyse') === String(verdict).trim());
  if (texte) liste = liste.filter((d) => `${d.clientNom} ${d.fichier} ${d.source} ${d.libelle || ''}`.toLowerCase().includes(texte));
  return liste;
}

// Analyse (a blanc) : chaque PDF est repasse dans la regle actuelle et, s'il est toujours
// rejete, on cherche a quel client du cabinet il appartient reellement. Rien n'est
// deplace ni supprime ici : l'utilisateur applique ensuite ce qu'il valide.
async function analyserQuarantaine() {
  const liste = quarantaineListe(true);
  tri.actif = true;
  tri.total = liste.length;
  tri.fait = 0;
  tri.demarre_le = new Date().toISOString();
  tri.fini_le = null;
  tri.erreur = null;
  tri.compte = compteVide();
  tri.verdicts = new Map();
  const portefeuilles = new Map(); // source -> { clients, index }
  const portefeuille = (source) => {
    if (!portefeuilles.has(source)) {
      let clients = [];
      try {
        clients = CLIENTS_PAR_SOURCE[source] ? CLIENTS_PAR_SOURCE[source]() : [];
      } catch {
        clients = [];
      }
      portefeuilles.set(source, { clients, index: indexerPortefeuille(clients) });
    }
    return portefeuilles.get(source);
  };
  const pause = creerPause();
  try {
    for (const e of liste) {
      if (triArret) break;
      const chemin = cheminSur(e.id);
      const { clients, index } = portefeuille(e.source);
      const client = e.clientId != null ? clients.find((c) => c.id === e.clientId) || null : null;
      const r = chemin ? await analyserEntree({ chemin, source: e.source, client, index }) : { verdict: 'erreur', motif: 'Chemin de quarantaine invalide.' };
      tri.verdicts.set(e.id, r);
      tri.compte[r.verdict] = (tri.compte[r.verdict] || 0) + 1;
      tri.fait++;
      // L'extraction PDF est gourmande : on rend la main des que 40 ms de calcul se sont
      // ecoulees (et non tous les N fichiers) pour que le portail reste reactif.
      await pause();
    }
  } catch (e) {
    tri.erreur = e.message;
  }
  tri.actif = false;
  tri.fini_le = new Date().toISOString();
}

// ---- Documents en double entre clients (impots, URSSAF) ----
// Meme reference de document (message n°…, piece jointe, avis) chez des clients de SIREN
// differents : copie laissee par une ancienne version (messagerie du dossier precedent).
// Voir src/doublons.js. Retirer = fichier en quarantaine (reintegrable) + ligne supprimee.
const DOUBLONS = {
  impots: { lister: documentsPourDoublons, supprimer: deleteDocument },
  urssaf: { lister: urssafDb.documentsPourDoublons, supprimer: urssafDb.deleteDocument },
};

export function installerQuarantaine(app) {
  app.get('/api/quarantaine', (req, res) => {
    const tout = quarantaineListe(req.query.rafraichir === '1');
    const liste = filtrerQuarantaine(req.query, tout);
    const taille = Math.min(200, Math.max(10, Number(req.query.taille) || 50));
    const pages = Math.max(1, Math.ceil(liste.length / taille));
    const page = Math.min(pages, Math.max(1, Number(req.query.page) || 1));
    const parSource = {};
    for (const d of tout) parSource[d.source] = (parSource[d.source] || 0) + 1;
    res.json({
      total: tout.length,
      filtres: liste.length,
      page,
      pages,
      taille,
      parSource,
      tri: etatTri(),
      elements: liste.slice((page - 1) * taille, page * taille).map((d) => ({ ...d, tri: tri.verdicts.get(d.id) || null })),
    });
  });

  app.post('/api/quarantaine/analyser', (req, res) => {
    if (tri.actif) return res.status(409).json({ error: 'Une analyse est déjà en cours.' });
    triArret = false;
    analyserQuarantaine().catch((e) => {
      tri.actif = false;
      tri.erreur = e.message;
    });
    res.json({ started: true });
  });

  app.get('/api/quarantaine/tri', (req, res) => res.json(etatTri()));

  app.post('/api/quarantaine/tri/stop', (req, res) => {
    triArret = true;
    res.json({ ok: true });
  });

  // Applique les verdicts choisis.
  //   « client » : le document est bien celui du client. Avec manifeste on le remet en
  //                place et on recree sa ligne ; sinon on le retire de la quarantaine — la
  //                prochaine recuperation le retelechargera et le classera proprement
  //                (avec son identifiant d'evenement, donc sans doublon).
  //   « autre »  : document d'un autre client, il n'a rien a faire la : suppression.
  app.post('/api/quarantaine/appliquer', (req, res) => {
    if (tri.actif) return res.status(409).json({ error: 'Analyse en cours — attends la fin avant d’appliquer.' });
    const demandes = Array.isArray(req.body?.verdicts) ? req.body.verdicts.filter((v) => v === 'client' || v === 'autre') : [];
    if (!demandes.length) return res.status(400).json({ error: 'Aucun verdict à appliquer.' });
    const bilan = { reintegres: 0, supprimes: 0, echecs: 0, details: [] };
    const echec = (e, message) => {
      bilan.echecs++;
      if (bilan.details.length < 20) bilan.details.push(`${e.clientNom} — ${e.fichier} : ${message}`);
    };
    const aTraiter = quarantaineListe().filter((e) => {
      const v = tri.verdicts.get(e.id);
      return v && demandes.includes(v.verdict);
    });
    const aReintegrer = aTraiter.filter((e) => tri.verdicts.get(e.id).verdict === 'client' && e.reintegrable);
    // Reintegrations : une transaction PAR SOURCE (chacune a sa base), donc un seul COMMIT
    // par source au lieu d'un par document (src/quarantaine-lot.js).
    const parSourceLot = new Map();
    for (const e of aReintegrer) parSourceLot.set(e.source, [...(parSourceLot.get(e.source) || []), e]);
    for (const [source, entrees] of parSourceLot) {
      const { faits, echecs } = reintegrerEnLot(entrees, { lot: LOT_PAR_SOURCE[source], ajouterPour: (src) => AJOUT_PAR_SOURCE[src], reintegrer });
      for (const e of faits) {
        bilan.reintegres++;
        tri.verdicts.delete(e.id);
      }
      for (const f of echecs) echec(f.entree, f.erreur);
    }
    // Les autres (documents d'un autre client, ou sans manifeste) : suppression.
    const reintegres = new Set(aReintegrer);
    for (const e of aTraiter) {
      if (reintegres.has(e)) continue;
      try {
        const r = supprimerQuarantaine(e.id);
        if (!r.ok) throw new Error(r.error);
        bilan.supprimes++;
        tri.verdicts.delete(e.id);
      } catch (err) {
        echec(e, err.message);
      }
    }
    invaliderQuarantaine();
    tri.compte = compteVide();
    for (const v of tri.verdicts.values()) tri.compte[v.verdict] = (tri.compte[v.verdict] || 0) + 1;
    res.json(bilan);
  });

  // Sert le PDF pour verification visuelle (chemin verrouille dans le dossier de quarantaine).
  app.get('/api/quarantaine/file', (req, res) => {
    const p = documentSur(String(req.query.id || ''));
    if (!p) return res.status(404).json({ error: 'Document introuvable.' });
    envoyerFichierSite(res, p);
  });
  app.get('/api/doublons', (req, res) => {
    const cfg = DOUBLONS[String(req.query.source || 'impots')];
    if (!cfg) return res.status(400).json({ error: 'Organisme non pris en charge (impots, urssaf).' });
    res.json(resumerDoublons(regrouperDoublons(cfg.lister())));
  });
  app.post('/api/doublons/retirer', requireAdmin, (req, res) => {
    const source = String(req.body?.source || '');
    const cfg = DOUBLONS[source];
    if (!cfg) return res.status(400).json({ error: 'Organisme non pris en charge (impots, urssaf).' });
    const ids = (Array.isArray(req.body?.document_ids) ? req.body.document_ids : [req.body?.document_id])
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) return res.status(400).json({ error: 'Aucun document indiqué.' });
    const bilan = retirerCopies({ source, ids, docs: cfg.lister(), supprimerLigne: cfg.supprimer });
    if (bilan.retires) invaliderQuarantaine();
    if (!bilan.retires && bilan.echecs.length)
      return res.status(400).json({ ...bilan, error: `Document ${bilan.echecs[0].document_id} : ${bilan.echecs[0].error}` });
    res.json(bilan);
  });

  // « C'est bien ce client » : remet le fichier a sa place ET recree la ligne en base
  // (sans quoi il serait retelecharge puis remis en quarantaine au passage suivant).
  app.post('/api/quarantaine/reintegrer', (req, res) => {
    const id = String(req.body?.id || '');
    const r = reintegrer(id);
    if (!r.ok) return res.status(400).json({ error: r.error });
    const ajouter = AJOUT_PAR_SOURCE[r.meta.source];
    if (!ajouter) {
      r.annuler();
      return res.status(400).json({ error: `Source inconnue : ${r.meta.source}` });
    }
    try {
      ajouter(r.meta.clientId, {
        libelle: r.meta.libelle || basename(r.destination),
        fichier: r.destination,
        eventid: r.meta.eventid || null,
        dateDoc: r.meta.dateDoc || null,
      });
    } catch (e) {
      r.annuler(); // la base a refuse : on remet le fichier en quarantaine
      return res.status(500).json({ error: `Enregistrement impossible : ${e.message}` });
    }
    tri.verdicts.delete(id);
    invaliderQuarantaine();
    res.json({ ok: true, destination: r.destination });
  });

  app.delete('/api/quarantaine', (req, res) => {
    const id = String(req.body?.id || req.query.id || '');
    if (!id) return res.status(400).json({ error: 'Aucun document indiqué.' });
    const r = supprimerQuarantaine(id);
    if (!r.ok) return res.status(400).json({ error: r.error });
    tri.verdicts.delete(id);
    invaliderQuarantaine();
    res.json({ ok: true });
  });

  // Vide la quarantaine : supprime tout ce que les filtres courants selectionnent (aucun
  // filtre = la totalite). Reserve aux administrateurs, comme les autres actions de masse.
  // Un document supprime n'est PAS perdu : n'ayant jamais ete enregistre en base, il sera
  // retelecharge puis reverifie a la recuperation suivante — a moins qu'il n'ait entre-temps
  // disparu du site de l'organisme.
  //
  // L'appelant DOIT annoncer le nombre de documents qu'il croit supprimer : on refuse si
  // notre propre selection en compte un autre. Sans ce garde-fou, un ecran laisse ouvert
  // supprimerait bien plus que ce qu'il affiche — le filtre « Pas encore analyse » s'inverse
  // en « tout » si l'analyse a ete relancee ou le portail redemarre entre-temps (l'etat des
  // verdicts vit en memoire), et un filtre modifie juste avant le clic decale la selection.
  app.delete('/api/quarantaine/tout', requireAdmin, (req, res) => {
    if (tri.actif) return res.status(409).json({ error: 'Analyse en cours — attends la fin avant de vider.' });
    const filtres = { source: req.body?.source || req.query.source, verdict: req.body?.verdict || req.query.verdict, q: req.body?.q ?? req.query.q };
    const attendu = Number(req.body?.attendu ?? req.query.attendu);
    if (!Number.isInteger(attendu) || attendu < 0) {
      return res.status(400).json({ error: 'Nombre de documents attendu manquant — actualise l’écran avant de vider.' });
    }
    const liste = filtrerQuarantaine(filtres);
    if (liste.length !== attendu) {
      return res.status(409).json({
        error: `La sélection a changé depuis l’affichage (${liste.length} document(s) au lieu de ${attendu}) — actualise l’écran avant de vider.`,
      });
    }
    if (!liste.length) return res.json({ supprimes: 0, echecs: 0, details: [] });
    const { supprimes, echecs } = supprimerLot(liste.map((d) => d.id));
    for (const d of liste) tri.verdicts.delete(d.id);
    tri.compte = compteVide();
    for (const v of tri.verdicts.values()) tri.compte[v.verdict] = (tri.compte[v.verdict] || 0) + 1;
    invaliderQuarantaine();
    res.json({ supprimes, echecs: echecs.length, details: echecs.slice(0, 20) });
  });
}
