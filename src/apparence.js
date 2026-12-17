// Apparence choisie par chaque collaborateur (Paramètres ▸ Mon compte ▸ Apparence) : mode
// clair / sombre / automatique et jeu de couleurs. Enregistrée avec son COMPTE, pour le
// suivre d'un poste à l'autre ; le navigateur en garde une copie (localStorage) pour
// l'appliquer avant l'affichage, page de connexion comprise.
// Les palettes sont dessinées dans public/style.css ([data-palette='…']) et proposées dans
// public/index.html : test/apparence.test.js vérifie que ces listes concordent avec celle-ci.
export const MODES = ['light', 'dark', 'auto'];
export const PALETTES = ['bordeaux', 'ocean', 'lagon', 'sapin', 'lavande', 'ardoise', 'olive', 'prune', 'taupe'];

/** { apparence: { theme, palette } } si les deux valeurs sont connues, sinon { error }. */
export function validerApparence(v) {
  const theme = String(v?.theme ?? '');
  const palette = String(v?.palette ?? '');
  if (!MODES.includes(theme)) return { error: 'Mode inconnu (light, dark ou auto).' };
  if (!PALETTES.includes(palette)) return { error: 'Jeu de couleurs inconnu.' };
  return { apparence: { theme, palette } };
}
