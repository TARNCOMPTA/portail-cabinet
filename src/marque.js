// Marque blanche : nom du cabinet configurable (Paramètres ▸ Collaborateurs) et ses
// initiales (logo, favicon, page de connexion, bilan envoyé au webhook).
import { getSetting } from './db.js';

export const nomCabinet = () => (getSetting('nom_cabinet', '') || 'Portail Cabinet').trim();
export const initialesCabinet = () => {
  const mots = nomCabinet().split(/\s+/).filter(Boolean);
  return ((mots[0]?.[0] || 'P') + (mots[1]?.[0] || mots[0]?.[1] || 'C')).toUpperCase();
};
