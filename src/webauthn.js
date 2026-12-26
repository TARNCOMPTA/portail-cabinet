// Clés d'accès (« passkeys », WebAuthn niveau 2) : vérification des réponses du navigateur.
// Fonctions pures, sans base ni requête. Écrites avec node:crypto pour ne pas ajouter de
// dépendance : l'application Windows (Démarrer.bat) ne réinstalle pas les modules après une
// mise à jour en ligne, un module manquant empêcherait le portail de démarrer.
//
// Ce qui fait la sécurité d'une clé d'accès :
//  - la clé privée ne quitte pas l'appareil (ou le trousseau) : le portail n'a que la clé
//    publique, inutile à un voleur ;
//  - le navigateur ne la propose que sur l'adresse où elle a été créée : une fausse page de
//    connexion n'obtient rien ;
//  - l'appareil a vérifié la personne (empreinte, visage, code PIN) : exigé ici (indicateur UV).
import crypto from 'node:crypto';

// Algorithmes acceptés (numéros COSE) : ES256 (téléphones, Mac, clés USB), RS256 (Windows Hello).
export const ALGORITHMES = [-7, -257];
const PRESENCE = 0x01;
const PERSONNE_VERIFIEE = 0x04;
const CLE_JOINTE = 0x40;

const octets = (b64url) => Buffer.from(String(b64url || ''), 'base64url');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const refuser = (raison) => {
  throw new Error(raison);
};

/** Défi signé par l'appareil, tel que le navigateur l'a reçu (null si illisible). */
export function defiDe(reponse) {
  try {
    return octets(JSON.parse(octets(reponse?.clientDataJSON).toString()).challenge).toString();
  } catch {
    return null;
  }
}

function verifierContexte(reponse, { type, defi, hote, rpId }) {
  const client = JSON.parse(octets(reponse.clientDataJSON).toString());
  if (client.type !== type) refuser('type de réponse inattendu');
  if (!defi || octets(client.challenge).toString() !== defi) refuser('défi inattendu');
  if (new URL(client.origin).host !== hote) refuser('réponse venue d’une autre adresse');
  if (client.crossOrigin === true) refuser('réponse venue d’une page intégrée');

  const donnees = octets(reponse.authenticatorData);
  if (donnees.length < 37) refuser('données tronquées');
  if (!donnees.subarray(0, 32).equals(sha256(rpId))) refuser('clé d’une autre adresse');
  const indicateurs = donnees[32];
  if (!(indicateurs & PRESENCE) || !(indicateurs & PERSONNE_VERIFIEE)) refuser('personne non vérifiée par l’appareil');
  return { donnees, indicateurs, compteur: donnees.readUInt32BE(33) };
}

/**
 * Lecture CBOR (RFC 8949) limitée à ce que contient une réponse WebAuthn : entiers, octets,
 * textes, tableaux, dictionnaires et valeurs simples, tous de longueur annoncée.
 * Renvoie { valeur, fin } ; toute lecture hors du tampon est refusée.
 */
function lireCbor(b, debut = 0, profondeur = 0) {
  if (profondeur > 8) refuser('données illisibles');
  let i = debut;
  const prendre = (n) => {
    if (i + n > b.length) refuser('données tronquées');
    i += n;
    return b.subarray(i - n, i);
  };
  const tete = prendre(1)[0];
  const type = tete >> 5;
  let n = tete & 0x1f;
  if (n > 27) refuser('données illisibles');
  if (n >= 24) {
    const suite = prendre(2 ** (n - 24));
    n = suite.length === 8 ? Number(suite.readBigUInt64BE()) : suite.readUIntBE(0, suite.length);
  }
  const element = () => {
    const r = lireCbor(b, i, profondeur + 1);
    i = r.fin;
    return r.valeur;
  };
  let valeur;
  if (type === 0) valeur = n;
  else if (type === 1) valeur = -1 - n;
  else if (type === 2) valeur = prendre(n);
  else if (type === 3) valeur = prendre(n).toString();
  else if (type === 4) {
    valeur = [];
    for (let k = 0; k < n; k++) valeur.push(element());
  } else if (type === 5) {
    valeur = new Map();
    for (let k = 0; k < n; k++) {
      const cle = element();
      valeur.set(cle, element());
    }
  } else if (type === 7) valeur = null;
  else refuser('données illisibles');
  return { valeur, fin: i };
}

/** Clé publique COSE (RFC 9052) → { algorithme, spki }. */
function depuisCose(cose) {
  if (!(cose instanceof Map)) refuser('clé illisible');
  const texte = (k) => (Buffer.isBuffer(cose.get(k)) ? cose.get(k).toString('base64url') : refuser('clé illisible'));
  const algorithme = cose.get(3);
  let jwk;
  if (algorithme === -7 && cose.get(1) === 2 && cose.get(-1) === 1) jwk = { kty: 'EC', crv: 'P-256', x: texte(-2), y: texte(-3) };
  else if (algorithme === -257 && cose.get(1) === 3) jwk = { kty: 'RSA', n: texte(-1), e: texte(-2) };
  else refuser('type de clé non pris en charge');
  const spki = crypto.createPublicKey({ key: jwk, format: 'jwk' }).export({ format: 'der', type: 'spki' });
  return { algorithme, spki: spki.toString('base64url') };
}

function clePublique(spki, algorithme) {
  const cle = crypto.createPublicKey({ key: octets(spki), format: 'der', type: 'spki' });
  const d = cle.asymmetricKeyDetails;
  const bonne =
    (algorithme === -7 && cle.asymmetricKeyType === 'ec' && d.namedCurve === 'prime256v1') ||
    (algorithme === -257 && cle.asymmetricKeyType === 'rsa' && d.modulusLength >= 2048);
  if (!bonne) refuser('type de clé non pris en charge');
  return cle;
}

/**
 * Création d'une clé d'accès. Lève une erreur si la réponse n'est pas acceptable.
 * L'attestation (preuve de la marque de l'appareil) n'est pas demandée : la clé publique
 * vient donc du navigateur, et c'est la session + le mot de passe qui autorisent l'ajout.
 * Tout est lu dans attestationObject, seul champ obligatoire de la norme : les raccourcis
 * getPublicKey() / getAuthenticatorData() manquent dans certains navigateurs et quand un
 * gestionnaire de mots de passe crée la clé à la place du navigateur.
 */
export function verifierCreation(reponse, contexte) {
  const attestation = lireCbor(octets(reponse?.attestationObject)).valeur;
  const authData = attestation instanceof Map ? attestation.get('authData') : null;
  if (!Buffer.isBuffer(authData)) refuser('données illisibles');
  const { donnees, indicateurs, compteur } = verifierContexte(
    { clientDataJSON: reponse.clientDataJSON, authenticatorData: authData.toString('base64url') },
    { ...contexte, type: 'webauthn.create' },
  );
  if (!(indicateurs & CLE_JOINTE) || donnees.length < 55) refuser('clé absente de la réponse');
  // 37 octets d'en-tête, 16 d'identifiant de modèle, 2 de longueur, puis l'identifiant.
  const longueur = donnees.readUInt16BE(53);
  const id = donnees.subarray(55, 55 + longueur);
  if (!longueur || id.length !== longueur) refuser('identifiant de clé illisible');
  const { algorithme, spki } = depuisCose(lireCbor(donnees, 55 + longueur).valeur);
  clePublique(spki, algorithme); // mêmes exigences qu'à la connexion (courbe, taille)
  return { credential_id: id.toString('base64url'), cle_publique: spki, algorithme, compteur };
}

/** Connexion avec une clé d'accès enregistrée. Lève une erreur si la signature n'est pas bonne. */
export function verifierConnexion(reponse, passkey, contexte) {
  const { donnees, compteur } = verifierContexte(reponse, { ...contexte, type: 'webauthn.get' });
  const signe = Buffer.concat([donnees, sha256(octets(reponse.clientDataJSON))]);
  if (!crypto.verify('sha256', signe, clePublique(passkey.cle_publique, passkey.algorithme), octets(reponse.signature))) refuser('signature invalide');
  // Compteur : les clés synchronisées restent à 0. Sinon il doit augmenter ; un retour en
  // arrière signale une copie de la clé.
  if ((compteur || passkey.compteur) && compteur <= passkey.compteur) refuser('clé possiblement copiée (compteur en recul)');
  return { compteur };
}
