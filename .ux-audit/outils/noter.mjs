// Note sur 100. Les cibles de chaque parcours (scenarios.mjs, champ `ideal`) ont été fixées AVANT la
// première itération, et ne bougent plus : la note ne monte que si l'effort mesuré baisse.
//   simplicité    clics par rapport à la cible
//   rapidité      temps humain estimé par rapport à la cible, et anomalies affichées en 1 s
//   intuitivité   écrans traversés par rapport à la cible (un parcours impossible compte 0)
//   efficacité    caractères saisis et interventions par rapport à la cible
//   accessibilité 100 moins 10 par type de défaut axe-core (WCAG 2.1 AA) et par page
import { PARCOURS } from './scenarios.mjs';

const ratio = (cible, reel) => (reel <= cible ? 1 : (cible + 1) / (reel + 1));
export function noter(resultats, axe) {
  const mesures = PARCOURS.filter((s) => resultats[s.id] && !s.horsNote).map((s) => [s.ideal, resultats[s.id]]);
  const moyenne = (fn) => {
    const v = mesures.map(([i, r]) => (r.possible ? fn(i, r) : 0)).filter((x) => x !== null);
    return Math.round((100 * v.reduce((a, b) => a + b, 0)) / Math.max(1, v.length));
  };
  const n = {
    simplicite: moyenne((i, r) => ratio(i.clics, r.clics)),
    rapidite: moyenne((i, r) => (r.affichage ? Math.min(1, 1000 / r.affichage) : ratio(i.humain, r.humain))),
    intuitivite: moyenne((i, r) => ratio(i.ecrans, r.ecrans)),
    efficacite: moyenne((i, r) => ratio(i.frappes, r.frappes)),
    accessibilite: axe ? Math.max(0, 100 - 10 * Object.values(axe).flat().length) : null,
  };
  const v = Object.values(n).filter((x) => x !== null);
  return { ...n, total: Math.round(v.reduce((a, b) => a + b, 0) / v.length) };
}
