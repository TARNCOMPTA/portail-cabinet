// Routes de la planification des récupérations automatiques et de la vitesse des robots.
// (Le planificateur lui-même tourne dans server.js.)
import * as planif from '../planif-db.js';
import { rythme } from '../rythme.js';
import { requireAdmin } from '../auth.js';
import { getSetting, setSetting } from '../db.js';
import { lireReglage, ecrireReglage } from '../synchro-auto.js';

export const etatSynchroAuto = () => JSON.parse(getSetting('synchro_auto_etat', '') || 'null');

export function installerPlanification(app) {
  // ---- Planification des recuperations automatiques (plusieurs horaires/organisme) ----
  app.get('/api/planifications', (req, res) => res.json(planif.listPlanifs()));

  // Vitesse des robots (Parametres ▸ Planification) : etat par organisme et reglage
  // (adaptative, ou vitesse fixe). Reglage reserve aux administrateurs.
  app.get('/api/rythme', (req, res) => res.json(rythme.etat()));
  app.put('/api/rythme/:source', requireAdmin, (req, res) => {
    try {
      rythme.regler(req.params.source, String(req.body?.reglage || ''));
      res.json(rythme.etat());
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  // Deuxième essai des échecs passagers (src/relance-auto.js), coupé par défaut.
  app.get('/api/relance-auto', (req, res) => res.json({ actif: getSetting('relance_auto', '') === '1' }));
  app.put('/api/relance-auto', requireAdmin, (req, res) => {
    setSetting('relance_auto', req.body?.actif === true ? '1' : '');
    res.json({ actif: getSetting('relance_auto', '') === '1' });
  });
  // Synchronisation quotidienne de la liste des clients URSSAF (src/synchro-auto.js).
  const synchroAuto = () => ({ ...lireReglage(getSetting('synchro_auto', '')), etat: etatSynchroAuto() });
  app.get('/api/synchro-auto', (req, res) => res.json(synchroAuto()));
  app.put('/api/synchro-auto', requireAdmin, (req, res) => {
    const { actif, heure = synchroAuto().heure } = req.body || {};
    if (!(Number.isInteger(heure) && heure >= 0 && heure < 24)) return res.status(400).json({ error: 'Heure invalide.' });
    setSetting('synchro_auto', ecrireReglage({ actif: actif !== false, heure }));
    res.json(synchroAuto());
  });
  // L'interface envoie l'etat COMPLET du tableau (ajouts/modifs/suppressions en une fois).
  app.put('/api/planifications', (req, res) => {
    try {
      res.json(planif.setToutesPlanifs(req.body?.lignes));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
}
