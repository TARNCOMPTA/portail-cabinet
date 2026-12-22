// Routes des collaborateurs : session courante, changement de mot de passe, comptes
// (administrateurs), IP bannies par l'anti-brute-force.
import {
  deleteUserSessions,
  updateUserPassword,
  listUsers,
  getUserByEmail,
  createUser,
  getUserById,
  setUserRole,
  setUserActif,
  deleteUser,
  bannissementIp,
  getUserApparence,
  setUserApparence,
  doubleAuth,
} from '../db.js';
import { verifierMotDePasse, hashPassword, requireAdmin, requireSessionHumaine } from '../auth.js';
import * as oauthDb from '../oauth-db.js';
import { validerApparence } from '../apparence.js';

// Mot de passe changé, compte désactivé, supprimé ou rétrogradé : on ferme les sessions ET
// les connecteurs (jetons OAuth : Claude, ChatGPT…). Sans ça, un mot de passe volé puis
// changé laissait au voleur un connecteur renouvelable indéfiniment.
function couperAcces(userId) {
  deleteUserSessions(userId);
  oauthDb.revoquerJetonsUtilisateur(userId);
}

export function installerUtilisateurs(app) {
  // ---- Utilisateurs (collaborateurs) ----------------------------------------
  // /api/me sert aussi de porte à la vue du navigateur du serveur (noVNC) : Caddy l'interroge
  // (forward_auth, avec l'en-tête X-Forwarded-Method) avant d'ouvrir /vnc/. Cette vue donne le
  // clavier et la souris du robot, sur des pages où les mots de passe du cabinet sont saisis :
  // une personne connectée au portail seulement, jamais une clé API (une clé en lecture seule
  // passait jusqu'ici).
  app.get('/api/me', (req, res) => {
    if (req.get('x-forwarded-method') && req.user.viaApiKey)
      return res.status(403).json({ error: 'Vue du navigateur du serveur réservée à une session ouverte dans le portail.' });
    // apparence : celle du compte (null si jamais choisie, ou valeur devenue inconnue).
    const ap = req.user.viaApiKey ? null : validerApparence(getUserApparence(req.user.id)).apparence || null;
    res.json({ user: req.user, apparence: ap });
  });

  // Mode et jeu de couleurs du collaborateur (Paramètres ▸ Mon compte ▸ Apparence).
  app.put('/api/me/apparence', (req, res) => {
    if (req.user.viaApiKey) return res.status(403).json({ error: 'Apparence réservée à une session ouverte dans le portail.' });
    const v = validerApparence(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    setUserApparence(req.user.id, v.apparence);
    res.json({ ok: true, apparence: v.apparence });
  });

  app.post('/api/me/password', (req, res) => {
    const np = String(req.body?.nouveau || '');
    if (np.length < 8) return res.status(400).json({ error: 'Mot de passe trop court (8 caractères minimum).' });
    // Re-authentification : le mot de passe ACTUEL est exige avant tout changement. Sans
    // cela, une session detournee (poste non verrouille, cookie exfiltre) permettait de
    // changer le mot de passe sans connaitre l'ancien — donc de verrouiller le compte
    // legitime. L'acces par cle API (viaApiKey) n'a pas de mot de passe : on le refuse ici.
    if (req.user.viaApiKey) return res.status(403).json({ error: 'Changement de mot de passe indisponible via clé API.' });
    // Tentatives comptées comme une connexion (blocage puis bannissement de l'IP) : une session
    // détournée ne peut pas deviner le mot de passe actuel à volonté.
    const v = verifierMotDePasse(req, req.user.email, String(req.body?.actuel || ''));
    if (v.bloque) return res.status(429).json({ error: 'Trop de tentatives. Réessaie dans 15 minutes.' });
    if (!v.user || v.user.id !== req.user.id) return res.status(403).json({ error: 'Mot de passe actuel incorrect.' });
    updateUserPassword(req.user.id, hashPassword(np));
    couperAcces(req.user.id);
    // Clés d'accès supprimées aussi, sauf demande contraire : qui avait le mot de passe a pu
    // enregistrer la sienne, et elle ouvrirait encore le compte.
    if (req.body?.garder_passkeys !== true) doubleAuth.supprimerPasskeys(req.user.id);
    res.json({ ok: true });
  });

  // Gestion des comptes : administrateur connecté au portail, jamais une clé API. Une clé admin
  // volée pouvait sinon créer un compte administrateur (ou changer le mot de passe du vrai
  // administrateur), s'y connecter, puis se fabriquer clés et connecteurs.
  app.get('/api/users', requireAdmin, requireSessionHumaine, (req, res) => res.json(listUsers()));

  app.post('/api/users', requireAdmin, requireSessionHumaine, (req, res) => {
    const email = String(req.body?.email || '')
      .trim()
      .toLowerCase();
    const nom = String(req.body?.nom || '').trim();
    const pwd = String(req.body?.password || '');
    const role = req.body?.role === 'admin' ? 'admin' : 'membre';
    if (!email || !pwd) return res.status(400).json({ error: 'E-mail et mot de passe requis.' });
    if (pwd.length < 8) return res.status(400).json({ error: 'Mot de passe trop court (8 caractères minimum).' });
    if (getUserByEmail(email)) return res.status(409).json({ error: 'Un utilisateur avec cet e-mail existe déjà.' });
    res.status(201).json(createUser({ email, nom, password_hash: hashPassword(pwd), role }));
  });

  app.put('/api/users/:id', requireAdmin, requireSessionHumaine, (req, res) => {
    const id = Number(req.params.id);
    const u = getUserById(id);
    if (!u) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    if (typeof req.body?.role === 'string') {
      if (u.id === req.user.id && req.body.role !== 'admin') return res.status(400).json({ error: 'Tu ne peux pas retirer ton propre rôle admin.' });
      const role = req.body.role === 'admin' ? 'admin' : 'membre';
      setUserRole(id, role);
      if (u.role === 'admin' && role !== 'admin') oauthDb.revoquerJetonsUtilisateur(id);
    }
    if (typeof req.body?.actif === 'boolean') {
      if (u.id === req.user.id && !req.body.actif) return res.status(400).json({ error: 'Tu ne peux pas désactiver ton propre compte.' });
      setUserActif(id, req.body.actif);
      if (!req.body.actif) couperAcces(id);
    }
    if (req.body?.password) {
      if (String(req.body.password).length < 8) return res.status(400).json({ error: 'Mot de passe trop court (8 caractères minimum).' });
      updateUserPassword(id, hashPassword(String(req.body.password)));
      couperAcces(id);
      doubleAuth.supprimerPasskeys(id); // même raison que pour /api/me/password
    }
    // Téléphone perdu ou remplacé : le collaborateur se reconnecte avec son seul mot de passe,
    // puis réactive la double authentification. Pour soi-même : « Mon compte » (mot de passe et
    // code exigés), ou reinitialiser-2fa.js sur le serveur.
    if (req.body?.reinitialiser_double_auth === true) {
      if (u.id === req.user.id) return res.status(400).json({ error: 'Pour ton propre compte, passe par « Mon compte ».' });
      doubleAuth.desactiverTotp(id);
      doubleAuth.supprimerPasskeys(id);
      couperAcces(id);
    }
    res.json(getUserById(id));
  });

  app.delete('/api/users/:id', requireAdmin, requireSessionHumaine, (req, res) => {
    const id = Number(req.params.id);
    if (id === req.user.id) return res.status(400).json({ error: 'Tu ne peux pas supprimer ton propre compte.' });
    couperAcces(id);
    deleteUser(id);
    res.json({ ok: true });
  });

  // ---- Sécurité : IP bannies (anti-brute-force applicatif) ----
  app.get('/api/securite/ip-bannies', requireAdmin, (req, res) => res.json(bannissementIp.liste()));
  app.delete('/api/securite/ip-bannies/:ip', requireAdmin, (req, res) => {
    if (!bannissementIp.debloquer(req.params.ip)) return res.status(404).json({ error: 'IP non bannie' });
    res.json({ ok: true });
  });
}
