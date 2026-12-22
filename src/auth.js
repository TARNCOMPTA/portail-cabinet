// Authentification des collaborateurs du cabinet (multi-utilisateurs).
// Mots de passe haches (scrypt), sessions par cookie httpOnly stockees en base.
import crypto from 'node:crypto';
import {
  getUserByEmail,
  getUserById,
  touchUserLogin,
  createSession,
  getSessionUser,
  deleteSession,
  getSetting,
  setSetting,
  bannissementIp,
  doubleAuth,
} from './db.js';
import * as oauthDb from './oauth-db.js';
import { emettreTicket, lireTicket, consommerTicket } from './jetons.js';
import { defiDe, verifierConnexion } from './webauthn.js';

// ---- Clés API (une par logiciel connecté) ----
// Les clés sont gérées dans « Logiciels connectés » (src/oauth-db.js, table cles_api) :
// plusieurs clés nommées, chacune avec ses droits (lecture / collaborateur / admin), sa
// date d'expiration et sa dernière utilisation. Envoyées dans l'en-tête X-API-Key (ou
// Authorization: Bearer). Seul le HACHAGE (SHA-256) est stocké.
// Migration : l'ancienne clé unique (setting api_key_hash, ou api_key en clair avant
// cela) devient une clé nommée « historique », droits admin : rien ne change pour les
// configurations qui l'utilisent (MCP local, n8n).
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function migrerCleHistorique() {
  const claire = getSetting('api_key', '') || '';
  const hash = claire ? sha256(claire) : getSetting('api_key_hash', '') || '';
  if (!hash) return;
  oauthDb.importerCleHistorique(hash);
  setSetting('api_key_hash', '');
  setSetting('api_key', '');
}
migrerCleHistorique();
export function apiKeyDefinie() {
  return oauthDb.compterClesActives() > 0;
}
// Clé en LECTURE SEULE : méthodes de consultation, plus les POST qui ne font que
// préparer un téléchargement (lien à usage unique, archive ZIP).
const POST_LECTURE = new Set(['/api/documents/lien', '/api/documents/zip/preparer', '/api/documents/zip']);
export function refusLectureSeule(methode, chemin) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(String(methode).toUpperCase())) return '';
  if (String(methode).toUpperCase() === 'POST' && POST_LECTURE.has(chemin)) return '';
  return 'Clé API en lecture seule : modification refusée.';
}
// Clé de service INTERNE (appels du MCP HTTP vers l'API locale) : générée en
// mémoire à chaque démarrage, jamais stockée ni exposée.
const CLE_INTERNE = crypto.randomBytes(24).toString('hex');
export function getCleInterne() {
  return CLE_INTERNE;
}
function cleDeRequete(req) {
  const h = req.headers['x-api-key'];
  if (h) return String(h).trim();
  const m = String(req.headers['authorization'] || '').match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

const COOKIE = 'portail_session';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000; // 7 jours

export function hashPassword(pwd) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(String(pwd), salt, 64);
  return `scrypt$${salt.toString('hex')}$${dk.toString('hex')}`;
}
export function verifyPassword(pwd, stored) {
  try {
    const [algo, saltHex, hashHex] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const dk = crypto.scryptSync(String(pwd), Buffer.from(saltHex, 'hex'), 64);
    const ref = Buffer.from(hashHex, 'hex');
    return ref.length === dk.length && crypto.timingSafeEqual(ref, dk);
  } catch {
    return false;
  }
}

function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const p of h.split(';')) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  }
  return out;
}
function secureReq(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}
function setCookie(req, res, token, maxAgeMs) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
  if (secureReq(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
function clearCookie(req, res) {
  const parts = [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secureReq(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

/** Jeton de la session en cours (cookie), ou chaîne vide. */
export const jetonSession = (req) => parseCookies(req)[COOKIE] || '';
export function currentUser(req) {
  const token = jetonSession(req);
  return token ? getSessionUser(token) : null;
}

// Routes publiques d'authentification (connexion / deconnexion / qui-suis-je).
// ---- Anti-brute-force : throttle des connexions (en memoire) ----
// Deux compteurs independants : par IP (attaquant unique) ET par compte vise
// (attaque distribuee sur un meme e-mail depuis beaucoup d'adresses).
export function creerThrottle({ max, fenetreMs }) {
  const echecs = new Map(); // cle -> { n, resetAt }
  return {
    bloque(cle) {
      const e = echecs.get(cle);
      if (!e) return false;
      if (Date.now() > e.resetAt) {
        echecs.delete(cle);
        return false;
      }
      return e.n >= max;
    },
    echec(cle) {
      const e = echecs.get(cle);
      if (!e || Date.now() > e.resetAt) echecs.set(cle, { n: 1, resetAt: Date.now() + fenetreMs });
      else e.n++;
    },
    reussite(cle) {
      echecs.delete(cle);
    },
  };
}
const LOGIN_FENETRE = 15 * 60 * 1000; // fenetre de 15 min
const throttleIp = creerThrottle({ max: 10, fenetreMs: LOGIN_FENETRE });
const throttleCompte = creerThrottle({ max: 5, fenetreMs: LOGIN_FENETRE });

// Codes de double authentification : compteurs PROPRES au compte, que le bon mot de passe ne
// remet pas a zero. Sinon quelqu'un qui connait le mot de passe pourrait essayer des codes
// sans fin en se reconnectant entre deux essais. Le plafond par jour vise l'attaque lente
// depuis beaucoup d'adresses.
const throttleCode = creerThrottle({ max: 5, fenetreMs: LOGIN_FENETRE });
const throttleCodeJour = creerThrottle({ max: 20, fenetreMs: 24 * 60 * 60 * 1000 });
const ipDe = (req) => req.ip || req.socket?.remoteAddress || 'inconnu';

function noterEchec(req, motif) {
  throttleIp.echec(ipDe(req));
  bannissementIp.echec(req, 2, motif); // alimente le bannissement escaladé
}
function noterReussite(req) {
  throttleIp.reussite(ipDe(req)); // succes : on remet les compteurs a zero
  bannissementIp.reussite(req);
}

// Verification du MOT DE PASSE seul, avec anti-brute-force. Ne suffit pas a ouvrir un acces :
// pour une connexion, passer par verifierIdentifiants (double authentification).
//
// Renvoie { bloque } si l'IP ou le compte a depasse le seuil (message identique dans les
// deux cas : ne revele pas l'existence de l'e-mail), { user: null } sur identifiants
// invalides (compteurs incrementes), ou { user } sur succes.
export function verifierMotDePasse(req, email, pwd) {
  if (throttleIp.bloque(ipDe(req)) || throttleCompte.bloque(email)) return { bloque: true };
  const u = getUserByEmail(email);
  if (!u || !u.actif || !verifyPassword(String(pwd), u.password_hash)) {
    throttleCompte.echec(email);
    noterEchec(req, 'connexion échouée');
    return { user: null };
  }
  throttleCompte.reussite(email);
  // Double authentification active : l'IP n'est blanchie qu'apres le code.
  if (!doubleAuth.totpActif(u.id)) noterReussite(req);
  return { user: u };
}

/** Code a 6 chiffres ou code de secours d'un collaborateur, avec anti-brute-force. */
export function verifierCode(req, userId, code) {
  if (throttleIp.bloque(ipDe(req)) || throttleCode.bloque(userId) || throttleCodeJour.bloque(userId)) return { bloque: true };
  if (!doubleAuth.utiliserCode(userId, code)) {
    throttleCode.echec(userId);
    throttleCodeJour.echec(userId);
    noterEchec(req, 'code de double authentification refusé');
    return { ok: false };
  }
  throttleCode.reussite(userId);
  noterReussite(req);
  return { ok: true };
}

// Connexion, mutualisee entre le portail (/api/auth/login) et la page de consentement OAuth
// (/oauth/authorize). Les deux ouvrent un acces complet : sans ce point d'entree unique, la
// page OAuth court-circuitait entierement le throttle + le bannissement (elle est publique et
// un client_id s'obtient librement via /oauth/register), et contournerait aujourd'hui la
// double authentification.
//
// Etape 1 : { bloque }, { user: null } ou { user } comme verifierMotDePasse. Si le compte a la
// double authentification : { user: null, codeRequis: true, ticket }. `user` reste null expres :
// un appelant qui oublierait cette etape refuse la connexion au lieu de l'ouvrir.
const TICKET_CODE = 'code';
const DUREE_ETAPE = 5 * 60 * 1000;
// Un ticket ne survit pas a un changement de mot de passe.
const empreinteMdp = (u) => sha256(u.password_hash).slice(0, 16);
export function verifierIdentifiants(req, email, pwd) {
  const r = verifierMotDePasse(req, email, pwd);
  if (!r.user || !doubleAuth.totpActif(r.user.id)) return r;
  return { user: null, codeRequis: true, ticket: emettreTicket(TICKET_CODE, { id: r.user.id, mdp: empreinteMdp(r.user) }, DUREE_ETAPE) };
}
// Etape 2 : { bloque }, { expire } (recommencer au mot de passe), { user: null } ou { user }.
export function verifierDeuxiemeEtape(req, ticket, code) {
  const t = lireTicket(TICKET_CODE, ticket);
  const u = t && getUserByEmail(getUserById(t.id)?.email);
  if (!u || !u.actif || empreinteMdp(u) !== t.mdp) return { expire: true };
  const r = verifierCode(req, u.id, code);
  if (r.bloque) return r;
  if (!r.ok) return { user: null };
  consommerTicket(ticket);
  return { user: u };
}

// ---- Clés d'accès (passkeys) ----
// Une clé d'accès remplace le mot de passe ET le code : elle réunit déjà deux facteurs
// (l'appareil, et l'empreinte / le visage / le code PIN qu'il a vérifié).
// Adresse du portail vue par le navigateur (en-tête Host, transmis tel quel par Caddy ; la
// protection anti-CSRF s'y fie déjà). La falsifier ne sert à rien : l'appareil signe
// lui-même l'adresse de la page où il se trouve.
export function adressePortail(req) {
  const hote = String(req.get('host') || '');
  return { hote, rpId: hote.replace(/:\d+$/, '') };
}
const DEFI_CONNEXION = 'passkey-connexion';
/** Options à donner au navigateur ; aucune liste de clés : rien n'est révélé sur les comptes. */
export function optionsConnexionPasskey(req) {
  const defi = emettreTicket(DEFI_CONNEXION, {}, DUREE_ETAPE);
  return { challenge: Buffer.from(defi).toString('base64url'), rpId: adressePortail(req).rpId, userVerification: 'required', timeout: DUREE_ETAPE };
}
/** { bloque }, { user: null } ou { user }. */
export function verifierPasskey(req, reponse) {
  if (throttleIp.bloque(ipDe(req))) return { bloque: true };
  try {
    const { hote, rpId } = adressePortail(req);
    const defi = defiDe(reponse);
    if (!lireTicket(DEFI_CONNEXION, defi)) throw new Error('défi expiré ou déjà utilisé');
    const cle = doubleAuth.trouverPasskey(reponse?.id);
    if (!cle || cle.adresse !== rpId) throw new Error('clé inconnue');
    const { compteur } = verifierConnexion(reponse, cle, { defi, hote, rpId });
    const u = getUserById(cle.user_id);
    if (!u?.actif) throw new Error('compte désactivé');
    consommerTicket(defi);
    doubleAuth.noterPasskey(cle.id, compteur);
    noterReussite(req);
    return { user: u };
  } catch (e) {
    // Raison au journal du serveur seulement : la réponse ne dit pas ce qui a échoué. Pas de
    // compteur ni de bannissement : une signature ne se devine pas, et une clé supprimée du
    // portail mais restée sur un téléphone bloquerait l'adresse IP de tout le cabinet.
    console.warn(`  [connexion] clé d'accès refusée : ${e.message}`);
    return { user: null };
  }
}

const TROP = 'Trop de tentatives. Réessaie dans 15 minutes.';
export function installAuthRoutes(app) {
  const ouvrirSession = (req, res, u) => {
    const token = crypto.randomBytes(32).toString('hex');
    createSession(token, u.id, new Date(Date.now() + SESSION_MS).toISOString());
    touchUserLogin(u.id);
    setCookie(req, res, token, SESSION_MS);
    res.json({ user: { id: u.id, email: u.email, nom: u.nom, role: u.role } });
  };

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '')
      .trim()
      .toLowerCase();
    const r = verifierIdentifiants(req, email, String(req.body?.password || ''));
    // Meme message pour IP et compte bloques : ne revele pas si l'e-mail existe.
    if (r.bloque) return res.status(429).json({ error: TROP });
    if (r.codeRequis) return res.status(401).json({ error: 'Code de double authentification requis.', code_requis: true, ticket: r.ticket });
    if (!r.user) return res.status(401).json({ error: 'E-mail ou mot de passe incorrect.' });
    ouvrirSession(req, res, r.user);
  });

  app.post('/api/auth/code', (req, res) => {
    const r = verifierDeuxiemeEtape(req, req.body?.ticket, req.body?.code);
    if (r.bloque) return res.status(429).json({ error: TROP });
    if (r.expire) return res.status(401).json({ error: 'Délai dépassé : saisis à nouveau ton mot de passe.', expire: true });
    if (!r.user) return res.status(401).json({ error: 'Code incorrect ou déjà utilisé : attends le suivant.' });
    ouvrirSession(req, res, r.user);
  });

  app.post('/api/auth/passkey/options', (req, res) => res.json(optionsConnexionPasskey(req)));
  app.post('/api/auth/passkey', (req, res) => {
    const r = verifierPasskey(req, req.body);
    if (r.bloque) return res.status(429).json({ error: TROP });
    if (!r.user) return res.status(401).json({ error: 'Clé d’accès refusée. Utilise ton mot de passe.' });
    ouvrirSession(req, res, r.user);
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = jetonSession(req);
    if (token) deleteSession(token);
    clearCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    const u = currentUser(req);
    if (!u) return res.status(401).json({ error: 'Non authentifié.' });
    res.json({ user: u });
  });
}

// Porte : exige une session valide (sinon 401 pour l'API, redirection sinon).
export function requireAuth(req, res, next) {
  // Accès par clé (logiciel connecté / MCP local / n8n) : en-tête X-API-Key ou Bearer.
  const fournie = cleDeRequete(req);
  if (fournie) {
    // Clé interne (outils du MCP HTTP) : comparaison sur les hachages, longueur constante.
    if (crypto.timingSafeEqual(Buffer.from(sha256(fournie)), Buffer.from(sha256(CLE_INTERNE)))) {
      req.user = { id: 0, email: 'api', nom: 'Accès API interne', role: 'admin', viaApiKey: true };
      return next();
    }
    const cle = oauthDb.trouverCleApi(fournie);
    if (cle) {
      oauthDb.noterUtilisationCle(cle.id, req.ip || req.socket?.remoteAddress);
      if (cle.droits === 'lecture') {
        const refus = refusLectureSeule(req.method, req.path);
        if (refus) return res.status(403).json({ error: refus });
      }
      req.user = {
        id: 0,
        email: `cle-api-${cle.id}`,
        nom: `Clé API « ${cle.nom} »`,
        role: cle.droits === 'admin' ? 'admin' : 'membre',
        viaApiKey: true,
        cleApi: { id: cle.id, nom: cle.nom, droits: cle.droits },
      };
      return next();
    }
  }
  const u = currentUser(req);
  if (!u) {
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Non authentifié.' });
    return res.redirect('/login.html');
  }
  req.user = u;
  next();
}
// Réservé à une personne connectée au portail (pas à une clé API) : la gestion des clés
// et des connecteurs. Sinon une clé admin volée pourrait se fabriquer d'autres accès.
export function requireSessionHumaine(req, res, next) {
  if (req.user?.viaApiKey) return res.status(403).json({ error: 'Gestion des accès réservée à une session ouverte dans le portail.' });
  next();
}
// Exige le role admin (a placer apres requireAuth).
export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: 'Réservé aux administrateurs.' });
  next();
}
