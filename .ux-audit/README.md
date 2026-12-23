# Audit UX du portail

Mesure l'effort demandé par les parcours réels du portail, avant et après modification.

- `PROGRESSION.md` : ce qui a changé, itération par itération, avec les chiffres.
- `etat.json` : où reprendre.
- `mesures/` : `avant.json` (version de départ, commit `8c121f7`) et les mesures suivantes.
- `outils/` : le banc.

## Rejouer

```bash
bash .ux-audit/outils/serveur.sh apres        # copie de travail, données neuves, port 3982
node .ux-audit/outils/parcours.mjs apres essai [--seul=relancer,nouveau]
bash .ux-audit/outils/serveur.sh apres stop
```

`avant` à la place de `apres` : la version de départ, port 3981. Relancer le serveur avant chaque
mesure : les parcours modifient les données. Rien d'autre de lourd en même temps sur la machine :
les délais sont de 8 s.

## Ce qui est simulé

Aucun robot réel n'est présent dans la copie d'essai : chaque `src/scraper-*.js` y est remplacé par
`outils/connecteurs.js`. Ni navigateur, ni réseau sortant, ni planification. Les données sont
inventées par `outils/donnees.mjs` : 690 clients, 1 133 dossiers chez 7 organismes, 5 241 documents,
des échecs de chaque sorte.

## Comment c'est noté

Chaque parcours vérifie son résultat par l'API : plus court mais faux, il est compté en échec.

| Critère       | Mesure                                                                       |
| ------------- | ---------------------------------------------------------------------------- |
| Simplicité    | clics, par rapport à la cible du parcours                                    |
| Rapidité      | temps humain estimé, et affichage des anomalies en 1 s                       |
| Intuitivité   | écrans traversés ; un parcours impossible compte 0                           |
| Efficacité    | caractères saisis                                                            |
| Accessibilité | 100 moins 10 par type de défaut axe-core (WCAG 2.1 AA) et par page           |

Les cibles (`ideal`, dans `outils/scenarios.mjs`) ont été fixées avant la première itération.

## Limites

- Le temps humain est une **estimation** (modèle KLM : clic 1,3 s, frappe 0,28 s, nouvel écran
  1,35 s), pas un chronométrage de vraies personnes.
- La note est une échelle maison. Elle compare deux versions du portail, rien d'autre. 98/100 veut
  dire « proche des cibles choisies », pas « parfait ».
- L'intuitivité est approchée par le nombre d'écrans. Seul un essai avec des collaborateurs la
  mesurerait vraiment.
- Les connecteurs simulés répondent en quelques millisecondes : la durée des vraies récupérations
  n'est pas mesurée ici.
- Le nombre de caractères varie un peu d'une mesure à l'autre avec les noms tirés.
