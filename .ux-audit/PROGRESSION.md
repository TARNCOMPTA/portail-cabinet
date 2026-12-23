# Progression

Départ : **57/100**. Après 12 itérations : **98/100** (`mesures/iteration-12.json`).

| Critère       | Avant | Après |
| ------------- | ----: | ----: |
| Simplicité    |    40 |   100 |
| Rapidité      |    40 |    97 |
| Intuitivité   |    54 |   100 |
| Efficacité    |    53 |    92 |
| Accessibilité |   100 |   100 |

## Parcours

| Parcours                                      | Clics avant | après | Temps estimé avant |  après |
| --------------------------------------------- | ----------: | ----: | -----------------: | -----: |
| Voir ce qui attend quelqu'un                  |           0 |     0 |             0,73 s | 0,94 s |
| Relancer 49 échecs passagers                  |          34 |     2 |               65 s |    9 s |
| Corriger 5 mots de passe refusés              |          10 |     1 |               39 s |   29 s |
| Nouveau client chez 3 organismes              |          26 |     5 |               77 s |   25 s |
| Télécharger les documents arrivés depuis hier |           3 |     1 |                9 s |    1 s |
| Tous les documents d'un client                |           3 |     1 |                9 s |    7 s |
| Rafraîchir un client partout                  |           3 |     1 |               12 s |    9 s |
| Retirer 20 dossiers introuvables              |          62 |     3 |              109 s |    5 s |
| Planifier un organisme plusieurs jours        |          16 |     4 |               22 s |    7 s |
| À qui manque l'avis CFE de l'année            |  impossible |     1 |                  — |    3 s |
| Mettre un dossier de côté                     |  impossible |     2 |                  — |    4 s |
| Être prévenu d'une captcha, onglet caché      |  impossible |     0 |                  — |    2 s |
| Le client transmet son mot de passe           |  impossible |     2 |                  — |    6 s |
| Ouvrir le dernier avis d'un client (témoin)   |           1 |     1 |                8 s |    7 s |

Première ligne : temps d'affichage mesuré, pas estimé. Il varie de 0,7 à 1 s selon la charge.

## Itérations

1. **« À traiter » rangé par cause**, relance groupée sur tous les organismes.
2. **Mots de passe corrigés à la suite**, une fenêtre après l'autre.
3. **Dossiers introuvables retirés en une fois** (réintégrables).
4. **Planification** : une ligne par organisme et heure, jours à cocher.
5. **Fiche client** : tout récupérer, tout télécharger ; documents arrivés depuis hier.
6. **Avis manquants** : qui a reçu celui de l'an dernier et pas celui de l'année.
7. **Nouveau client** : un seul formulaire pour tous les organismes.
8. **Code à saisir** : l'onglet caché prévient, avec notification si la personne l'accepte.
9. **Mise de côté** d'un dossier en attendant le client, avec le message à lui envoyer.
10. **Lien personnel** : le client saisit lui-même son mot de passe. Coupé par défaut.
11. **Page Clients** : actions sur la sélection, filtre par organisme. Mesuré après coup, sans cible :
    9 à 10 clics comme avant pour 4 clients choisis à la main. Aucun gain sur ce cas ; l'apport est
    l'action groupée sur un organisme ou un état.
12. **Deuxième essai automatique** des échecs passagers. Coupé par défaut. Essai avec le planificateur
    réel et des connecteurs simulés : 30 échecs passagers sur 270 ramenés à 0.
13. **Portail neuf** : les étapes pour démarrer, au lieu d'un faux « tout va bien ». Hors mesure.

## Coupé par défaut, à décider par un administrateur

- Liens pour les clients (Paramètres, Cabinet) : ouvre une page publique.
- Deuxième essai (Paramètres, Planification) : lance des récupérations sans personne.

## Relecture critique (itération 14)

Une relecture du diff complet a trouvé douze défauts, corrigés. Les plus sérieux :

- CARCDSF, compte tiers : une sélection rouvrait une connexion par client, donc rejouait jusqu'à cinq
  fois un mot de passe refusé. Une seule connexion par sélection, et un refus n'est jamais rejoué.
- Impôts : deux sessions pouvaient se voler la captcha. Chacune attend maintenant son tour.
- Une mise de côté pouvait cacher un second refus après un mot de passe corrigé.
- Un lien client restait valable après correction de l'accès par le cabinet.
- CARPIMKO : un lancement groupé ne prenait que les appels, et la tournée de nuit croyait le client à jour.
