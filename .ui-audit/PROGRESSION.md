# Progression de la boucle

Objectif : 95/100, ou arrêt après quatre cycles sans progrès. Fichier produit par `outils/noter.mjs` ; la source est `etat.json`.

| Passe | Sujet | Esth. | Ergo. | Cohér. | Access. | Perf. | Total | Jugé par | Décision |
|---|---|---|---|---|---|---|---|---|---|
| 00-depart | Point de départ (refonte 1.13.50) | 72 | 59 | 63 | 35 | 96 | **65** | relecteur | départ |
| 01-systeme | Système de design : échelles de texte, de hauteurs, de rayons ; pages resserrées | 74 | 62 | 76 | 43 | 96 | **70.2** | auteur | gardée |
| 02-structure | Pages organismes : onglets, fenêtres, menus de ligne, états et motifs, adresses | 79 | 78 | 82 | 90 | 95 | **84.8** | auteur | gardée |
| 03-pilotage | Tableau de bord « À traiter », fiche client, recherche globale, fenêtres accessibles de partout | 82 | 85 | 85 | 90 | 90 | **86.4** | auteur | gardée |
| 04-reglages | Messages en deux volets, quarantaine en onglets, réglages rangés par sujet | 85 | 88 | 85 | 89 | 85 | **86.4** | auteur | gardée |
| 05-performance | Démarrage : 202 Ko au lieu de 737, 53 requêtes au lieu de 68, plus aucun décalage | 85 | 89 | 85 | 77 | 97 | **86.6** | auteur | gardée |
| 06-suivi-partout | Téléphone, suivi d'une récupération depuis toutes les pages, critique indépendante (points 1 à 4) | 86 | 88 | 83 | 89 | 98 | **88.8** | auteur | gardée |
| 07-outils-communs | Mêmes outils sur toutes les pages d'organismes : tri, choix des documents, ajout et import, notifications | 87 | 90 | 85 | 89 | 98 | **89.8** | auteur | gardée |
| 08-telephone | Listes, planification et collaborateurs sur téléphone ; icônes inutilisées retirées | 88 | 91 | 85 | 89 | 98 | **90.2** | auteur | gardée |
| 09-calme | Seconde critique : identifiants pour distinguer les lignes, motifs d'échec courts, listes à traiter et clients filtrables, fiche unique, couleur réservée aux anomalies, filtres repliés au téléphone | 89 | 93 | 86 | 90 | 97 | **91** | auteur | gardée |
| 10-cibles | Cibles : toute la cellule coche la case, liens d'au moins 24 px ; rayons et tailles ramenés à l'échelle | 89 | 94 | 91 | 100 | 98 | **94.4** | auteur | gardée |
| 11-regler | Troisième critique (84/76/85) : corriger puis relancer d'un geste, état « à relancer », échecs et mots de passe comptés à part, heure des passages, confirmations qui nomment le client, cases redessinées | 89 | 91 | 90 | 100 | 98 | **93.6** | auteur | gardée |
| 12-fidele | Quatrième critique (88/82/86) : sélection fidèle à l'écran, dossier introuvable à modifier, mot de passe relisible, chiffres identiques partout, arrêt depuis le tableau de bord | 89 | 91 | 90 | 100 | 98 | **93.6** | auteur | gardée |
| 13-partout | Cinquième critique (88/85/86) et relecture des régressions : même action partout, client cliquable partout, listes relues en fin de récupération, captcha jamais masqué | 89 | 92 | 90 | 100 | 98 | **93.8** | auteur | gardée |
| 14-reglages | Connexion dans la colonne du menu, réglages simples en deux colonnes | 90 | 92 | 90 | 100 | 98 | **94** | auteur | gardée |

## Défauts relevés à chaque passe

- **00-depart** : cases et listes sans nom accessible ; en-tête de table décalé à 1100 px (Collaborateurs) ; aucun état sur les lignes Impôts ; échecs dispersés sans motif ; quatre actions par ligne ; premier client à 690 px au téléphone ; trois formats de date ; doublons avant la quarantaine
- **01-systeme** : premier client encore à 346 px ; quatre actions par ligne ; noms accessibles absents
- **11-regler** : Relecteur indépendant sévère sur l'ergonomie : la note que je m'étais donnée (94) était trop haute, elle est ramenée à 91 après corrections.
- **12-fidele** : Bug trouvé : après « Désélectionner », les cases restaient cochées à l'écran (rendu jugé identique). Corrigé et couvert par un parcours.
- **13-partout** : Deux régressions trouvées à la lecture du code et corrigées : états périmés en fin de récupération, captcha impossible à saisir derrière une fiche ouverte.
- **14-reglages** : Arrêt : quatre tours (11 à 14) entre 93,6 et 94, sans dépasser le tour 10.

## Reste à faire

- Relance groupée des échecs (demande une route serveur)
- Verrou « mot de passe refusé » levé par toute modification de la fiche (règle serveur)
