// Routes de la planification des récupérations automatiques et de la vitesse des robots.
// (Le planificateur lui-même tourne dans server.js.)
import * as planif from '../planif-db.js';
import { rythme } from '../rythme.js';
import { requireAdmin } from '../auth.js';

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
  // L'interface envoie l'etat COMPLET du tableau (ajouts/modifs/suppressions en une fois).
  app.put('/api/planifications', (req, res) => {
    try {
      res.json(planif.setToutesPlanifs(req.body?.lignes));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
}
