// Routes « Logiciels connectés » : clés API nommées et connecteurs MCP (OAuth).
import { getUserById } from '../db.js';
import { requireAdmin, requireSessionHumaine } from '../auth.js';
import { CALLBACK_HOSTE, baseUrl } from '../oauth.js';
import * as oauthDb from '../oauth-db.js';

// ---- Logiciels connectés : clés API nommées + connecteurs MCP (OAuth) ------
// Réservé aux administrateurs ET à une session ouverte dans le portail : une clé API,
// même admin, ne peut ni lire ni fabriquer d'autres accès. Les secrets (clé, Client
// Secret) ne sont renvoyés qu'à la création ou à la régénération, jamais ensuite.
const gardeAcces = [requireAdmin, requireSessionHumaine];
const nomLogiciel = (v) =>
  String(v ?? '')
    .trim()
    .slice(0, 80);
// URL de retour d'un connecteur créé à la main : https uniquement (ou la boucle locale),
// sans fragment. Saisies par l'administrateur, elles disent OÙ le portail peut envoyer un
// code d'autorisation : on refuse tout ce qui n'est pas une URL nette.
function urlsRetour(v) {
  const brutes = (Array.isArray(v) ? v : String(v ?? '').split(/[\s,]+/)).map((x) => String(x).trim()).filter(Boolean);
  const ok = [];
  for (const x of brutes) {
    let u;
    try {
      u = new URL(x);
    } catch {
      throw new Error(`URL de retour invalide : ${x}`);
    }
    const locale = u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);
    if ((u.protocol !== 'https:' && !locale) || x.includes('#') || u.username || u.password)
      throw new Error(`URL de retour refusée (https obligatoire, sans #) : ${x}`);
    // Gardee TELLE QUELLE (pas u.toString(), qui ajoute un « / » final a une origine nue) :
    // le logiciel renvoie l'URL qu'il connait, comparee caractere pour caractere.
    if (!ok.includes(x)) ok.push(x);
  }
  return ok.length ? ok.slice(0, 10) : [CALLBACK_HOSTE];
}
function connecteurPublic(c, emails) {
  return {
    client_id: c.client_id,
    nom: c.name || c.client_id,
    type: c.statique === 1 ? 'organisation' : c.statique === 2 ? 'gere' : 'auto',
    droits: c.droits || 'complet',
    redirect_uris: c.redirect_uris,
    confidentiel: c.confidentiel,
    cree_le: c.created_at,
    derniere_utilisation: c.derniere_utilisation,
    jetons_actifs: c.jetons_actifs,
    utilisateurs: (c.user_ids || []).map((id) => emails(id)).filter(Boolean),
  };
}

export function installerAcces(app) {
  app.get('/api/acces', gardeAcces, (req, res) => {
    const org = oauthDb.getOrCreateStaticClient([CALLBACK_HOSTE]); // créé au premier affichage
    const emails = (id) => getUserById(id)?.email || null;
    res.json({
      url_mcp: `${baseUrl(req)}/mcp`,
      base_api: `${baseUrl(req)}/api`,
      cles: oauthDb.listerClesApi(),
      connecteurs: oauthDb.listerConnecteurs().map((c) => connecteurPublic(c, emails)),
      // Connecteur organisation tout juste créé : son secret n'existe en clair que maintenant.
      secret_nouveau: org.client_secret_clair ? { client_id: org.client_id, client_secret: org.client_secret_clair, nom: org.name } : null,
    });
  });
  app.post('/api/acces/cles', gardeAcces, (req, res) => {
    const nom = nomLogiciel(req.body?.nom);
    if (!nom) return res.status(400).json({ error: 'Indique le nom du logiciel.' });
    const droits = String(req.body?.droits || '');
    if (!oauthDb.DROITS_CLE.includes(droits)) return res.status(400).json({ error: 'Droits inconnus.' });
    const jours = Number(req.body?.expire_jours) || null;
    if (jours != null && (!Number.isInteger(jours) || jours < 1 || jours > 3650)) return res.status(400).json({ error: "Durée d'expiration invalide." });
    res.json(oauthDb.creerCleApi({ nom, droits, expireJours: jours, creePar: req.user.email }));
  });
  app.patch('/api/acces/cles/:id', gardeAcces, (req, res) => {
    const droits = req.body?.droits;
    if (droits != null && !oauthDb.DROITS_CLE.includes(droits)) return res.status(400).json({ error: 'Droits inconnus.' });
    const r = oauthDb.modifierCleApi(req.params.id, { nom: req.body?.nom != null ? nomLogiciel(req.body.nom) : undefined, droits });
    if (!r) return res.status(404).json({ error: 'Clé introuvable.' });
    res.json(r);
  });
  app.post('/api/acces/cles/:id/revoquer', gardeAcces, (req, res) => {
    const r = oauthDb.revoquerCleApi(req.params.id);
    if (!r) return res.status(404).json({ error: 'Clé introuvable.' });
    res.json(r);
  });
  app.delete('/api/acces/cles/:id', gardeAcces, (req, res) => {
    if (!oauthDb.supprimerCleApi(req.params.id)) return res.status(404).json({ error: 'Clé introuvable.' });
    res.json({ ok: true });
  });
  app.post('/api/acces/connecteurs', gardeAcces, (req, res) => {
    const nom = nomLogiciel(req.body?.nom);
    if (!nom) return res.status(400).json({ error: 'Indique le nom du logiciel.' });
    const droits = String(req.body?.droits || 'complet');
    if (!oauthDb.DROITS_CONNECTEUR.includes(droits)) return res.status(400).json({ error: 'Droits inconnus.' });
    let redirect_uris;
    try {
      redirect_uris = urlsRetour(req.body?.redirect_uris);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    const c = oauthDb.creerConnecteur({ name: nom, droits, redirect_uris });
    res.json({ client_id: c.client_id, client_secret: c.client_secret_clair, nom: c.name, url_mcp: `${baseUrl(req)}/mcp` });
  });
  app.patch('/api/acces/connecteurs/:id', gardeAcces, (req, res) => {
    const droits = req.body?.droits;
    if (droits != null && !oauthDb.DROITS_CONNECTEUR.includes(droits)) return res.status(400).json({ error: 'Droits inconnus.' });
    let redirect_uris;
    try {
      if (req.body?.redirect_uris != null) redirect_uris = urlsRetour(req.body.redirect_uris);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    const c = oauthDb.modifierConnecteur(String(req.params.id), { name: req.body?.nom != null ? nomLogiciel(req.body.nom) : undefined, droits, redirect_uris });
    if (!c) return res.status(404).json({ error: 'Connecteur introuvable (ou auto-enregistré : non modifiable).' });
    res.json({ ok: true });
  });
  app.post('/api/acces/connecteurs/:id/secret', gardeAcces, (req, res) => {
    const c = oauthDb.regenererSecretConnecteur(String(req.params.id));
    if (!c) return res.status(404).json({ error: 'Connecteur introuvable (ou auto-enregistré : sans secret).' });
    res.json({ client_id: c.client_id, client_secret: c.client_secret_clair, nom: c.name, url_mcp: `${baseUrl(req)}/mcp` });
  });
  app.delete('/api/acces/connecteurs/:id', gardeAcces, (req, res) => {
    if (!oauthDb.supprimerConnecteur(String(req.params.id)))
      return res.status(404).json({ error: 'Connecteur introuvable (le connecteur organisation ne se supprime pas : régénère son secret).' });
    res.json({ ok: true });
  });
}
