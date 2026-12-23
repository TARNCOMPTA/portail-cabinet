// Note une passe et tient le carnet de bord (etat.json + PROGRESSION.md).
//   node .ui-audit/outils/noter.mjs <passe> --sujet="…" --esthetique=72 --ergonomie=59 --coherence=65 [--juge=relecteur] [--decision=gardée] [--defauts="…"]
// Accessibilité, performance et une moitié de la cohérence sont CALCULÉES depuis la mesure ;
// esthétique, ergonomie et l'autre moitié de la cohérence sont jugées sur captures.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AUDIT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [passe, ...args] = process.argv.slice(2);
const o = Object.fromEntries(args.map((a) => a.replace(/^--/, '').split(/=(.*)/s).slice(0, 2)));
const m = JSON.parse(readFileSync(`${AUDIT}/mesures/${passe}.json`, 'utf8'));
const borner = (n) => Math.max(0, Math.min(100, Math.round(n)));
const POIDS = { critical: 12, serious: 8, moderate: 3, minor: 2 };
const sys = m.systeme;

const accessibilite = borner(
  100 -
    Object.values(m.axe.detail).reduce((n, r) => n + POIDS[r.impact], 0) -
    Math.min(10, m.ciblesPetites.length / 2) -
    Math.min(10, m.champsTronques.length / 2),
);
const lh = m.lighthouse && Object.values(m.lighthouse);
const mesuree = borner(
  100 -
    3 * Math.max(0, sys.tailles.length - 6) -
    4 * Math.max(0, sys.hauteursControles.length - 4) -
    3 * Math.max(0, sys.graisses.length - 3) -
    3 * Math.max(0, sys.rayons.length - 3) -
    5 * (m.debordements.length + m.chevauchements.length + m.horsEcran.length),
);
const f = `${AUDIT}/etat.json`;
const etat = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { objectif: 95, iterations: [], reste: [] };
const avant = etat.iterations.filter((i) => i.passe !== passe).at(-1);
const notes = {
  esthetique: Number(o.esthetique),
  ergonomie: Number(o.ergonomie),
  coherence: borner((Number(o.coherence) + mesuree) / 2),
  accessibilite,
  performance: lh ? borner(lh.reduce((n, x) => n + x.performance, 0) / lh.length) : avant?.notes.performance,
};
const total = Math.round((Object.values(notes).reduce((a, b) => a + b, 0) / 5) * 10) / 10;
const it = {
  passe,
  date: m.date.slice(0, 10),
  sujet: o.sujet,
  notes,
  total,
  juge: o.juge || 'auteur',
  decision: o.decision || 'gardée',
  defauts: o.defauts || '',
};
etat.iterations = [...etat.iterations.filter((i) => i.passe !== passe), it];
if (o.reste) etat.reste = o.reste.split('|').map((x) => x.trim());
writeFileSync(f, JSON.stringify(etat, null, 2) + '\n');

const ligne = (i) =>
  `| ${i.passe} | ${i.sujet} | ${i.notes.esthetique} | ${i.notes.ergonomie} | ${i.notes.coherence} | ${i.notes.accessibilite} | ${i.notes.performance} | **${i.total}** | ${i.juge} | ${i.decision} |`;
writeFileSync(
  `${AUDIT}/PROGRESSION.md`,
  `# Progression de la boucle

Objectif : ${etat.objectif}/100, ou arrêt après quatre cycles sans progrès. Fichier produit par \`outils/noter.mjs\` ; la source est \`etat.json\`.

| Passe | Sujet | Esth. | Ergo. | Cohér. | Access. | Perf. | Total | Jugé par | Décision |
|---|---|---|---|---|---|---|---|---|---|
${etat.iterations.map(ligne).join('\n')}

## Défauts relevés à chaque passe

${etat.iterations
  .filter((i) => i.defauts)
  .map((i) => `- **${i.passe}** : ${i.defauts}`)
  .join('\n')}

## Reste à faire

${etat.reste.map((r) => `- ${r}`).join('\n') || '- rien de prévu'}
`,
);
console.log(it.passe, notes, 'total', total, avant ? `(avant : ${avant.total})` : '');
