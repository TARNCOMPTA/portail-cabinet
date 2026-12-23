// Routes du lien personnel (src/liens-client.js) : deux routes PUBLIQUES, montées avant la porte
// d'authentification, et celles du portail (créer un lien, régler).
import { lienClientActif, reglerLienClient, creerLien, lireLien, consommerLien } from '../liens-client.js';
import { requireAdmin, requireSessionHumaine } from '../auth.js';
import { baseUrl } from '../oauth.js';
import { nomCabinet } from '../marque.js';

const NOMS = { carpimko: 'CARPIMKO', carmf: 'CARMF', carcdsf: 'CARCDSF', carpv: 'CARPV', ir: 'impots.gouv.fr (espace particulier)' };
const INVALIDE =
  'Ce lien n’est plus valable : il a déjà servi, il a plus de 7 jours, ou votre cabinet a déjà mis à jour cet accès. En cas de besoin, demandez-en un nouveau à votre cabinet.';

// Frein par adresse IP. Un jeton ne se devine pas : il s'agit d'éviter l'abus, pas de bannir
// (le cabinet et ses clients peuvent partager une adresse).
const FENETRE_MS = 15 * 60 * 1000;
const MAX = 40;
const passages = new Map(); // ip -> { n, fin }
function frein(req, res, next) {
  const maintenant = Date.now();
  if (passages.size > 5000) for (const [ip, p] of passages) if (p.fin < maintenant) passages.delete(ip);
  const ip = req.ip || '';
  const p = passages.get(ip);
  if (!p || p.fin < maintenant) passages.set(ip, { n: 1, fin: maintenant + FENETRE_MS });
  else if (++p.n > MAX) return res.status(429).json({ error: 'Trop d’essais. Réessayez dans un quart d’heure.' });
  res.set('Cache-Control', 'no-store');
  next();
}

export function installerLiensPublics(app, routeurs) {
  // Le cabinet a corrigé l'accès depuis l'envoi (au téléphone, par exemple) : le lien ne sert plus.
  const lire = (jeton) => {
    const l = lireLien(jeton);
    const c = l && routeurs[l.source].db.getClient(l.client_id);
    const modifie = c?.acces_modifie_le ? Date.parse(c.acces_modifie_le.replace(' ', 'T') + 'Z') : 0;
    return c && !(modifie > l.cree) ? l : null;
  };
  app.post('/api/lien-client/voir', frein, (req, res) => {
    const l = lire(req.body?.jeton);
    if (!l) return res.status(404).json({ error: INVALIDE });
    res.json({ organisme: NOMS[l.source], cabinet: nomCabinet() });
  });
  app.post('/api/lien-client', frein, (req, res) => {
    const { jeton, password } = req.body || {};
    const l = lire(jeton);
    if (!l) return res.status(404).json({ error: INVALIDE });
    if (typeof password !== 'string' || !password.trim() || password.length > 200) return res.status(400).json({ error: 'Saisissez votre mot de passe.' });
    const { db } = routeurs[l.source];
    if (!consommerLien(jeton)) return res.status(404).json({ error: INVALIDE });
    db.updateClient(l.client_id, { password });
    console.log(`[lien client] mot de passe ${l.source} transmis (client ${l.client_id})`);
    res.json({ ok: true });
  });
}

export function installerLiensClient(app, routeurs) {
  app.get('/api/reglage-lien-client', (req, res) => res.json({ actif: lienClientActif() }));
  app.post('/api/reglage-lien-client', requireAdmin, requireSessionHumaine, (req, res) => {
    reglerLienClient(req.body?.actif === true);
    res.json({ actif: lienClientActif() });
  });
  // Le jeton n'est rendu qu'ici, une fois, à une personne connectée au portail.
  app.post('/api/liens-client', requireSessionHumaine, (req, res) => {
    if (!lienClientActif()) return res.status(403).json({ error: 'Les liens pour les clients sont désactivés (Paramètres, Cabinet).' });
    const { source } = req.body || {};
    const id = Number(req.body?.client_id);
    if (!Object.hasOwn(NOMS, source) || !routeurs[source].db.getClient(id)) return res.status(404).json({ error: 'Client introuvable.' });
    const adresse = baseUrl(req);
    if (!/^https:|^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(adresse)) return res.status(400).json({ error: 'Le portail doit être ouvert en HTTPS.' });
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ url: `${adresse}/mot-de-passe.html#${creerLien(source, id, req.user.email)}` });
  });
}
