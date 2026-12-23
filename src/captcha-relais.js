// Relais captcha : pendant la connexion impôts, le scraper publie ici l'IMAGE du
// captcha (capture de l'élément) et un handler de saisie. L'interface du portail
// l'affiche (GET /api/captcha) et renvoie le code tapé par l'utilisateur
// (POST /api/captcha) — le robot le recopie dans la vraie page et se connecte.
// Le code est saisi par un HUMAIN : on ne fait que déporter l'affichage,
// exactement comme noVNC (qui reste disponible en secours).
// Une seule session à la fois : qui en a besoin attend que la place soit libre (attendreLibre), et
// ne ferme que la sienne (ouvrir la rend, fermer la reprend).
// Sert aussi au code de double authentification CARCDSF (src/carcdsf-tiers.js) : pas
// d'image, seulement un titre et un message affichés dans le même bandeau.

let session = null; // { image?: Buffer, titre?, message?, soumettre(code), rafraichir(), depuis, expire }

export function ouvrir({ image, titre, message, soumettre, rafraichir, attenteMs }) {
  // `attenteMs` : temps que le robot laisse à la saisie ; l'interface affiche ce qu'il en reste.
  const expire = attenteMs ? new Date(Date.now() + attenteMs).toISOString() : null;
  session = { image, titre, message, soumettre, rafraichir, depuis: new Date().toISOString(), expire };
  return session;
}
/** Faux si le bandeau est resté occupé pendant `delaiMs`, ou si `arret()` devient vrai. */
export async function attendreLibre(delaiMs, arret) {
  const limite = Date.now() + delaiMs;
  while (session) {
    if (Date.now() > limite || arret?.()) return false;
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  return true;
}
export function majImage(image) {
  if (session && image) session.image = image;
}
export function fermer(sienne) {
  if (sienne && sienne === session) session = null;
}
export function etat() {
  if (!session) return { actif: false };
  return {
    actif: true,
    image: session.image ? 'data:image/png;base64,' + session.image.toString('base64') : null,
    titre: session.titre || null,
    message: session.message || null,
    depuis: session.depuis,
    expire: session.expire,
  };
}
export async function soumettre(code) {
  if (!session) return { ok: false, error: 'Aucune captcha en attente.' };
  try {
    return await session.soumettre(String(code || '').trim());
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
export async function rafraichir() {
  if (!session) return { ok: false, error: 'Aucune captcha en attente.' };
  await session.rafraichir?.();
  return { ok: true, ...etat() };
}
