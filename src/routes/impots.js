// Routes des récupérations impots (espace professionnel) : captcha relayée dans le portail,
// un client, tout le portefeuille ou une sélection, arrêt.
import { getClient, getCabinetFull, getSetting, cabinetsConfigure, listClients } from '../db.js';
import { scrapeClient, scrapeAll } from '../scraper-impots.js';
import { phasesCouvertes } from '../passage-impots.js';
import { creerDisjoncteur, ECHECS_CONSECUTIFS_MAX, filtrerReprise, REPRISE_HEURES } from '../reprise.js';
import * as captchaRelais from '../captcha-relais.js';
import {
  enCours,
  estReserve,
  suiviImpots,
  demarrerSuivi,
  journalImpots,
  terminerSuivi,
  reserverClients,
  arretDemande,
  libererClients,
  SOURCES,
  arrets,
} from '../suivi.js';
import { envoyerWebhook } from '../webhook.js';

// ---- Recuperation ---------------------------------------------------------
// Phases impots demandees (defaut : tout) — { cfe, tf, messagerie }, chaque phase
// est incluse sauf « false » explicite. Permet des lots courts par type de document.
function phasesImpots(body) {
  // TVA : opt-in (récupérée seulement si explicitement demandée — case décochée par défaut).
  return { cfe: body?.cfe !== false, tf: body?.tf !== false, messagerie: body?.messagerie !== false, tva: body?.tva === true };
}
async function lancer(clientId, res, phases = {}) {
  const c = getClient(clientId);
  if (!c) return res?.status(404).json({ error: 'Client introuvable.' });
  if (!c.cabinet_id) return res?.status(400).json({ error: "Ce client n'est rattaché à aucun cabinet." });
  const cab = getCabinetFull(c.cabinet_id);
  if (!cab) return res?.status(400).json({ error: 'Le cabinet de ce client est introuvable.' });
  // Cle en CHAINE prefixee comme toutes les autres (avant : nombre brut, incoherent).
  const cle = `impots:${clientId}`;
  if (enCours.has(cle)) return res?.status(409).json({ error: 'Récupération déjà en cours pour ce client.' });
  if (estReserve('impots', clientId))
    return res
      ?.status(409)
      .json({ error: 'Ce client est traité par la récupération globale en cours — attends la fin (deux sessions impôts en parallèle détournent la captcha).' });
  enCours.add(cle);
  res?.json({ started: true, client: c.nom });
  const suiviLocal = !suiviImpots.actif; // ne pas ecraser un suivi de lot deja en cours
  if (suiviLocal) {
    demarrerSuivi('impots', 1);
    suiviImpots.courant = c.nom;
  }
  try {
    const r = await scrapeClient(c, { cabinet: cab, baseFolder: getSetting('destination_folder'), onLog: journalImpots, phases });
    if (suiviLocal)
      suiviImpots.resultats.push({
        nom: c.nom,
        ok: !!r?.ok,
        message: r?.ok ? `${r.docs?.length ?? 0} document(s)` : r?.error || 'erreur',
        nb_docs: r?.docs?.length ?? 0,
      });
  } finally {
    enCours.delete(cle);
    if (suiviLocal) {
      suiviImpots.fait = 1;
      terminerSuivi('impots');
    }
  }
}

// Traite un lot de clients : groupe par cabinet, UNE session par cabinet.
// Disjoncteur : N echecs consecutifs = site impots indisponible/session perdue -> arret
// du lot (la reprise repartira du premier dossier non recupere au prochain lancement).
async function lancerLot(clients, phases = {}, { habilitations = false } = {}) {
  const baseFolder = getSetting('destination_folder');
  const disj = creerDisjoncteur();
  let arretAuto = false;
  const parCabinet = new Map();
  for (const c of clients) {
    if (!c.cabinet_id) continue;
    if (!parCabinet.has(c.cabinet_id)) parCabinet.set(c.cabinet_id, []);
    parCabinet.get(c.cabinet_id).push(c);
  }
  // Reserve les clients du lot : le bouton « Recuperer » d'un de ces clients sera
  // refuse tant que le lot tourne (deux sessions impots = captcha detournee).
  const idsLot = clients.filter((c) => c.cabinet_id).map((c) => c.id);
  reserverClients('impots', idsLot);
  try {
    for (const [cabinetId, sousClients] of parCabinet) {
      if (arretDemande('impots') || arretAuto) break;
      const cab = getCabinetFull(cabinetId);
      if (!cab) continue;
      await scrapeAll(sousClients, {
        cabinet: cab,
        baseFolder,
        shouldStop: () => arretDemande('impots') || arretAuto,
        phases,
        habilitations, // tableau d'habilitations : une fois par compte, seulement en « Tout récupérer »
        onLog: journalImpots,
        onClient: (nom) => {
          suiviImpots.courant = nom;
        },
        // Session impots expiree en cours de lot : le robot attend une nouvelle captcha (bandeau) ;
        // alerte n8n si un webhook est configure.
        onAlerte: (evenement, message) => envoyerWebhook(evenement, { source: 'impots', message }).catch(() => {}),
        onResult: (r) => {
          suiviImpots.resultats.push(r);
          if (!r.repris) suiviImpots.fait++; // dossier refait apres reconnexion : deja compte
          disj.noter(!!r.ok);
          if (disj.declenche() && !arretAuto) {
            arretAuto = true;
            journalImpots(
              `⚠ ${ECHECS_CONSECUTIFS_MAX} échecs consécutifs : le site des impôts semble indisponible ou la session déconnectée — arrêt du lot. La prochaine récupération reprendra au premier dossier non récupéré.`,
            );
          }
        },
      });
    }
  } finally {
    libererClients('impots', idsLot);
  }
}

// Un client récupéré seul occupe déjà une session impôts : un lot en ouvrirait une seconde.
const unSeulEnCours = () => [...enCours].some((k) => /^impots:\d+$/.test(k));
const UN_SEUL = 'Un client Impôts est en cours de récupération : attends sa fin avant de lancer les autres.';

export function installerImpots(app) {
  // ---- Captcha impots relayee dans le portail --------------------------------
  // L'image du captcha est capturee par le robot et affichee dans l'interface ;
  // le code tape par l'utilisateur est recopie dans la vraie page (voir
  // src/captcha-relais.js). noVNC reste disponible en secours.
  app.get('/api/captcha', (req, res) => res.json(captchaRelais.etat()));
  app.post('/api/captcha', async (req, res) => res.json(await captchaRelais.soumettre(req.body?.code)));
  app.post('/api/captcha/rafraichir', async (req, res) => res.json(await captchaRelais.rafraichir()));

  // Toutes les phases par defaut ; envoyer { cfe/tf/messagerie: false } pour en sauter.
  app.post('/api/clients/:id/scrape', (req, res) => lancer(Number(req.params.id), res, phasesImpots(req.body)));

  // Tout recuperer : tous les clients de tous les cabinets. Reprise automatique :
  // les clients deja recuperes avec succes recemment sont sautes (voir src/reprise.js).
  app.post('/api/scrape-all', async (req, res) => {
    if (!cabinetsConfigure()) return res.status(400).json({ error: "Configure d'abord au moins un compte cabinet." });
    if (enCours.has('all')) return res.status(409).json({ error: 'Une récupération globale est déjà en cours.' });
    if (unSeulEnCours()) return res.status(409).json({ error: UN_SEUL });
    const phases = phasesImpots(req.body);
    const { aFaire, ignores } = filtrerReprise(listClients(), (c) => phasesCouvertes(c.dernier_phases, phases));
    const total = aFaire.filter((c) => c.cabinet_id).length;
    enCours.add('all');
    demarrerSuivi('impots', total);
    if (ignores) journalImpots(`Reprise : ${ignores} dossier(s) déjà récupéré(s) il y a moins de ${REPRISE_HEURES} h, ignoré(s).`);
    const cabinets = new Set(aFaire.filter((c) => c.cabinet_id).map((c) => c.cabinet_id)).size;
    res.json({ started: true, total, cabinets, ignores });
    try {
      await lancerLot(aFaire, phases, { habilitations: req.body?.habilitations !== false });
    } finally {
      enCours.delete('all');
      terminerSuivi('impots');
    }
  });

  // Recuperer une SELECTION de clients (par ids).
  app.post('/api/scrape-selection', async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
    if (!ids.length) return res.status(400).json({ error: 'Aucun client sélectionné.' });
    if (!cabinetsConfigure()) return res.status(400).json({ error: "Configure d'abord au moins un compte cabinet." });
    if (enCours.has('all')) return res.status(409).json({ error: 'Une récupération est déjà en cours.' });
    if (unSeulEnCours()) return res.status(409).json({ error: UN_SEUL });
    const clients = ids.map((id) => getClient(id)).filter(Boolean);
    enCours.add('all');
    demarrerSuivi('impots', clients.filter((c) => c.cabinet_id).length);
    res.json({ started: true, total: clients.filter((c) => c.cabinet_id).length });
    try {
      await lancerLot(clients, phasesImpots(req.body));
    } finally {
      enCours.delete('all');
      terminerSuivi('impots');
    }
  });

  // Arret d'une recuperation. { source: 'carmf' } n'arrete QUE cette source ; sans
  // source (anciens appels), on arrete tout. La source est normalisee et validee :
  // une valeur inconnue renverrait « ok » sans rien arreter — le pire pour ce bouton.
  app.post('/api/scrape-all/stop', (req, res) => {
    const brut = String(req.body?.source || '')
      .trim()
      .toLowerCase();
    if (!brut) {
      for (const s of SOURCES) arrets.add(s);
      return res.json({ ok: true, sources: SOURCES });
    }
    if (!SOURCES.includes(brut)) return res.status(400).json({ error: `Source inconnue : ${brut}` });
    arrets.add(brut);
    res.json({ ok: true, sources: [brut] });
  });
}
