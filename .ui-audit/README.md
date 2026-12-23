# Audit visuel du portail

Banc d'essai et carnet de bord de l'optimisation de l'interface. Rien ici n'est livré aux
instances (`.gitattributes`, `.dockerignore`).

| Fichier                            | Rôle                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------- |
| `etat.json`                        | état de la boucle : passes, notes, ce qui reste. **Le point de reprise.** |
| `PROGRESSION.md`                   | la même chose, lisible                                                    |
| `mesures/`                         | une mesure par passe : axe-core, Lighthouse, contrôles du DOM             |
| `captures/avant`, `captures/apres` | captures du départ et de l'arrivée (les autres se regénèrent)             |
| `outils/serveur.sh`                | portail d'essai avec données fictives                                     |
| `outils/mesurer.mjs`               | captures, axe-core, débordements, cibles, densité, Lighthouse             |
| `outils/flux.mjs`                  | 33 parcours dans le navigateur, téléphone compris                         |
| `outils/noter.mjs`                 | calcule les notes et met à jour le carnet                                 |

## Aucune récupération réelle

Le portail d'essai tourne sur une copie dans `/tmp`, avec des clients inventés. Trois barrières :
`CHROMIUM_PATH` pointe sur un programme qui échoue (aucun robot ne peut ouvrir de navigateur),
la planification est désactivée dans les données, et les scripts bloquent les appels
`scrape`, `sync` et `habilitations` avant qu'ils n'atteignent le serveur.

## Reprendre la boucle

```sh
# une fois : outils de mesure, hors du dépôt
mkdir -p /tmp/ui-audit/outils && cd /tmp/ui-audit/outils && npm init -y && npm i axe-core@4.10.3 lighthouse@12.6.1 chrome-launcher@1.2.0
# depuis le dépôt
bash .ui-audit/outils/serveur.sh neuf
node .ui-audit/outils/mesurer.mjs 07-sujet --lighthouse
node .ui-audit/outils/flux.mjs
node .ui-audit/outils/noter.mjs 07-sujet --sujet="…" --esthetique=… --ergonomie=… --coherence=…
bash .ui-audit/outils/serveur.sh stop
```

`mesurer.mjs --apercu=impots,dashboard` ne refait que ces captures, sans mesure. Lighthouse passe
par un relais qui compresse, comme Caddy en production, et recommence une fois si sa trace est perdue.

## Notes sur 100

- **Accessibilité** (calculée) : 100 moins 12 / 8 / 3 / 2 points par règle axe critique / sérieuse /
  modérée / mineure en défaut, moins les pages avec cibles de moins de 24 px ou textes d'invite coupés.
- **Performance** (calculée) : moyenne Lighthouse, connexion mobile, portail bureau, portail mobile.
- **Cohérence** : moyenne d'un calcul (nombre de tailles, hauteurs, graisses, rayons ; débordements,
  chevauchements) et d'un jugement sur captures.
- **Esthétique, ergonomie** : jugement sur captures. « relecteur » = un agent distinct qui ne voit que
  les images, pas le code ; « auteur » = auto-évaluation, à lire avec prudence.
