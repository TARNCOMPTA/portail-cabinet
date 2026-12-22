// Codes à 6 chiffres des applications d'authentification (TOTP, RFC 6238 : SHA-1, 30 s) :
// Google Authenticator, Microsoft Authenticator, Bitwarden, 1Password…
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // base32 (RFC 4648)
const PAS_S = 30;

export function base32(octets) {
  let bits = 0;
  let valeur = 0;
  let sortie = '';
  for (const o of octets) {
    valeur = (valeur << 8) | o;
    bits += 8;
    while (bits >= 5) {
      sortie += ALPHABET[(valeur >>> (bits - 5)) & 31];
      bits -= 5;
    }
    valeur &= (1 << bits) - 1;
  }
  if (bits) sortie += ALPHABET[(valeur << (5 - bits)) & 31];
  return sortie;
}
function depuisBase32(texte) {
  const octets = [];
  let bits = 0;
  let valeur = 0;
  for (const c of texte) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) return Buffer.alloc(0);
    valeur = (valeur << 5) | i;
    bits += 5;
    if (bits >= 8) {
      octets.push((valeur >>> (bits - 8)) & 255);
      bits -= 8;
    }
    valeur &= (1 << bits) - 1;
  }
  return Buffer.from(octets);
}

export const genererSecret = () => base32(crypto.randomBytes(20));

/** Numéro de l'intervalle de 30 s contenant cet instant. */
export const pasDe = (ms = Date.now()) => Math.floor(ms / 1000 / PAS_S);

export function codePourPas(secret, pas) {
  const compteur = Buffer.alloc(8);
  compteur.writeBigUInt64BE(BigInt(pas));
  const h = crypto.createHmac('sha1', depuisBase32(secret)).update(compteur).digest();
  const debut = h[h.length - 1] & 15;
  return String((h.readUInt32BE(debut) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/**
 * Intervalle auquel correspond le code (le précédent et le suivant sont admis : horloge du
 * téléphone un peu décalée), ou null. L'appelant doit refuser un intervalle déjà utilisé.
 */
export function pasDuCode(secret, code, ms = Date.now()) {
  // Secret vide = clé de chiffrement perdue : aucun code n'est valable.
  if (!secret || !/^\d{6}$/.test(code)) return null;
  const actuel = pasDe(ms);
  for (const pas of [actuel, actuel - 1, actuel + 1]) {
    if (crypto.timingSafeEqual(Buffer.from(codePourPas(secret, pas)), Buffer.from(code))) return pas;
  }
  return null;
}

/** Adresse lue par l'application d'authentification (contenu du QR code). */
export function uriOtpauth({ secret, compte, emetteur }) {
  const nom = String(emetteur).replace(/:/g, ' ');
  return `otpauth://totp/${encodeURIComponent(nom)}:${encodeURIComponent(compte)}?secret=${secret}&issuer=${encodeURIComponent(nom)}`;
}
