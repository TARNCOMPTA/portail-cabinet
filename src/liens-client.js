// Lien personnel envoyé à un client pour qu'il saisisse LUI-MÊME son nouveau mot de passe (caisse
// de retraite, espace particulier), au lieu de le dicter ou de l'écrire dans un e-mail.
//
// DÉSACTIVÉ par défaut (réglage « lien_client », administrateur). C'est une entrée publique :
//  - le jeton (256 bits) n'existe que dans le lien ; la base n'en garde que l'empreinte ;
//  - il est dans la partie « # » de l'adresse : ni journal de serveur, ni en-tête Referer ;
//  - il ne permet QUE de remplacer un mot de passe, une seule fois, pendant 7 jours. Il ne montre
//    ni nom, ni identifiant, ni document : seulement l'organisme et le nom du cabinet ;
//  - un nouveau lien pour le même client annule le précédent ; couper le réglage les coupe tous.
import crypto from 'node:crypto';
import db from './fusions-db.js';
import { getSetting, setSetting } from './db.js';
import { hacherJeton } from './jetons.js';

const DUREE_MS = 7 * 24 * 60 * 60 * 1000;
db.exec(`
  CREATE TABLE IF NOT EXISTS liens_client (
    jeton      TEXT PRIMARY KEY,            -- empreinte SHA-256, jamais le jeton
    source     TEXT NOT NULL,
    client_id  INTEGER NOT NULL,
    expire     INTEGER NOT NULL,            -- epoch ms
    cree_par   TEXT
  );
`);

export const lienClientActif = () => getSetting('lien_client', '') === '1';
export function reglerLienClient(actif) {
  setSetting('lien_client', actif ? '1' : '');
  if (!actif) db.exec('DELETE FROM liens_client');
}

export function creerLien(source, clientId, par) {
  const jeton = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM liens_client WHERE expire < ? OR (source = ? AND client_id = ?)').run(Date.now(), source, clientId);
  db.prepare('INSERT INTO liens_client (jeton, source, client_id, expire, cree_par) VALUES (?, ?, ?, ?, ?)').run(
    hacherJeton(jeton),
    source,
    clientId,
    Date.now() + DUREE_MS,
    par || null,
  );
  return jeton;
}
// { source, client_id, cree (ms) }, ou null : lien faux, expiré, déjà utilisé, remplacé, ou réglage coupé.
export function lireLien(jeton) {
  if (!lienClientActif() || typeof jeton !== 'string' || jeton.length !== 43) return null;
  const l = db.prepare('SELECT source, client_id, expire FROM liens_client WHERE jeton = ? AND expire > ?').get(hacherJeton(jeton), Date.now());
  return l ? { source: l.source, client_id: l.client_id, cree: l.expire - DUREE_MS } : null;
}
// À usage unique : vrai pour le premier appel seulement.
export const consommerLien = (jeton) => db.prepare('DELETE FROM liens_client WHERE jeton = ?').run(hacherJeton(jeton)).changes === 1;
