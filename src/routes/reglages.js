// Routes des réglages : intégration n8n, MyUnisoft, compte tiers CARCDSF, boîte des codes
// 2FA, nom du cabinet, dossier de destination.
import { getSetting, setSetting } from '../db.js';
import { etatMyunisoft, enregistrerMyunisoft, testerMyunisoft } from '../myunisoft.js';
import { etatTiers, enregistrerTiers, testerTiers } from '../carcdsf-tiers.js';
import { etatBoite, enregistrerBoite, testerBoite } from '../boite-codes.js';
import { requireAdmin, apiKeyDefinie, requireSessionHumaine } from '../auth.js';
import { baseUrl } from '../oauth.js';
import { envoyerWebhook } from '../webhook.js';
import { journalDe } from '../suivi.js';
import { nomCabinet, initialesCabinet } from '../marque.js';

export function installerReglages(app) {
  // ---- Integration n8n : webhook sortant + rappels API ------------------------
  app.get('/api/integration', requireAdmin, (req, res) =>
    res.json({
      webhook_url: getSetting('webhook_url', '') || '',
      webhook_secret_defini: !!(getSetting('webhook_secret', '') || ''),
      base_api: `${baseUrl(req)}/api`,
      cle_api_definie: apiKeyDefinie(),
    }),
  );
  app.post('/api/integration', requireAdmin, requireSessionHumaine, (req, res) => {
    if (typeof req.body?.webhook_url === 'string') setSetting('webhook_url', req.body.webhook_url.trim());
    if (typeof req.body?.webhook_secret === 'string' && req.body.webhook_secret !== '') setSetting('webhook_secret', req.body.webhook_secret.trim());
    if (req.body?.effacer_secret === true) setSetting('webhook_secret', '');
    res.json({ ok: true, webhook_url: getSetting('webhook_url', '') || '', webhook_secret_defini: !!(getSetting('webhook_secret', '') || '') });
  });
  app.post('/api/integration/test', requireAdmin, async (req, res) => {
    res.json(await envoyerWebhook('test', { message: 'Webhook du portail opérationnel.' }));
  });

  // ---- Connexion API MyUnisoft (jeton chiffre, jamais renvoye) ----------------
  app.get('/api/myunisoft', requireAdmin, (req, res) => res.json(etatMyunisoft()));
  // Ces réglages décident OÙ partent des secrets (jeton MyUnisoft, secret du webhook) :
  // administrateur connecté au portail, jamais une clé API.
  app.post('/api/myunisoft', requireAdmin, requireSessionHumaine, (req, res) => {
    try {
      res.json({ ok: true, ...enregistrerMyunisoft(req.body || {}) });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post('/api/myunisoft/test', requireAdmin, async (req, res) => res.json(await testerMyunisoft()));

  // ---- Compte tiers delegataire CARCDSF (mot de passe et jeton 2FA chiffres, jamais renvoyes) ----
  app.get('/api/carcdsf-tiers', requireAdmin, (req, res) => res.json(etatTiers()));
  app.post('/api/carcdsf-tiers', requireAdmin, (req, res) => res.json(enregistrerTiers(req.body || {})));
  // En tache de fond : la connexion peut attendre le code 2FA (bandeau), resultat via GET.
  app.post('/api/carcdsf-tiers/test', requireAdmin, (req, res) => {
    testerTiers({ base: req.body?.base, log: journalDe('carcdsf') });
    res.json({ started: true });
  });

  // ---- Boite des codes 2FA (Microsoft 365 / Graph, lecture seule ; secret chiffre) ----
  app.get('/api/boite-codes', requireAdmin, (req, res) => res.json(etatBoite()));
  app.post('/api/boite-codes', requireAdmin, (req, res) => {
    try {
      res.json(enregistrerBoite(req.body || {}));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post('/api/boite-codes/test', requireAdmin, async (req, res) => res.json(await testerBoite()));

  // ---- Reglages -------------------------------------------------------------
  // Nom du cabinet (marque blanche) — lecture publique via /api/branding (avant auth).
  app.post('/api/branding', requireAdmin, (req, res) => {
    const nom = String(req.body?.nom || '')
      .trim()
      .slice(0, 60);
    setSetting('nom_cabinet', nom);
    res.json({ nom: nomCabinet(), initiales: initialesCabinet() });
  });
  app.get('/api/settings', (req, res) => res.json({ destinationFolder: getSetting('destination_folder', '') }));
  app.post('/api/settings', requireAdmin, (req, res) => {
    if (typeof req.body?.destinationFolder === 'string') setSetting('destination_folder', req.body.destinationFolder.trim());
    res.json({ destinationFolder: getSetting('destination_folder', '') });
  });
}
