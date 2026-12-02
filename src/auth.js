// Authentification des collaborateurs du cabinet (multi-utilisateurs).
// Mots de passe haches (scrypt), sessions par cookie httpOnly stockees en base.
import crypto from 'node:crypto';
import { getUserByEmail, touchUserLogin, createSession, getSessionUser, deleteSession, getSetting, setSetting, bannissementIp } from './db.js';
import * as oauthDb from './oauth-db.js';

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

export function currentUser(req) {
  const token = parseCookies(req)[COOKIE];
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

// Verification d'identifiants collaborateur AVEC anti-brute-force, mutualisee entre la
// connexion au portail (/api/auth/login) et la page de consentement OAuth
// (/oauth/authorize). Les deux verifient le meme mot de passe : sans ce point d'entree
// unique, la page OAuth court-circuitait entierement le throttle + le bannissement
// (elle est publique et un client_id s'obtient librement via /oauth/register).
//
// Renvoie { bloque } si l'IP ou le compte a depasse le seuil (message identique dans les
// deux cas : ne revele pas l'existence de l'e-mail), { user: null } sur identifiants
// invalides (compteurs incrementes), ou { user } sur succes (compteurs remis a zero).
export function verifierIdentifiants(req, email, pwd) {
  const ip = req.ip || req.socket?.remoteAddress || 'inconnu';
  if (throttleIp.bloque(ip) || throttleCompte.bloque(email)) return { bloque: true };
  const u = getUserByEmail(email);
  if (!u || !u.actif || !verifyPassword(String(pwd), u.password_hash)) {
    throttleIp.echec(ip);
    throttleCompte.echec(email);
    bannissementIp.echec(req, 2, 'connexion échouée'); // alimente le bannissement escaladé
    return { user: null };
  }
  throttleIp.reussite(ip); // succes : on remet les compteurs a zero
  throttleCompte.reussite(email);
  bannissementIp.reussite(req);
  return { user: u };
}

export function installAuthRoutes(app) {
  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '')
      .trim()
      .toLowerCase();
    const r = verifierIdentifiants(req, email, String(req.body?.password || ''));
    // Meme message pour IP et compte bloques : ne revele pas si l'e-mail existe.
    if (r.bloque) return res.status(429).json({ error: 'Trop de tentatives. Réessaie dans 15 minutes.' });
    if (!r.user) return res.status(401).json({ error: 'E-mail ou mot de passe incorrect.' });
    const u = r.user;
    const token = crypto.randomBytes(32).toString('hex');
    createSession(token, u.id, new Date(Date.now() + SESSION_MS).toISOString());
    touchUserLogin(u.id);
    setCookie(req, res, token, SESSION_MS);
    res.json({ user: { id: u.id, email: u.email, nom: u.nom, role: u.role } });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = parseCookies(req)[COOKIE];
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
