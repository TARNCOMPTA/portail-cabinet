# MCP « Portail Cabinet »

Serveur MCP pour piloter le Portail Cabinet (clients + récupérations) **depuis un chat Claude**
(Claude Desktop, Claude Code…). Il dialogue avec l'API HTTP du portail.

## Outils exposés

- **lister_clients** — liste/recherche les clients d'un organisme (impots, urssaf, carpimko, carmf).
- **ajouter_client** — enregistre un nouveau client.
  - carpimko / carmf : `identifiant` = identifiant de connexion + `mot_de_passe` (obligatoire).
  - impots / urssaf : `identifiant` = SIRET/SIREN (+ `cabinet_id` pour le rattacher à un compte).
- **recuperer_documents** — lance la récupération des documents d'un client (par `client_id`).
- **etat_recuperation** — avancement de la récupération en cours.

## Installation

```bash
cd mcp-portail
npm install
```

## Authentification : clé API (recommandé)

Dans le portail, va dans **Paramètres ▸ Logiciels connectés** (admin), crée une clé
(par ex. « MCP local — poste de l'accueil », droits _Collaborateur_) et copie-la : elle n'est
affichée qu'une fois. Chaque poste ou logiciel a sa propre clé, révocable sans toucher
aux autres — c'est la méthode recommandée.

> Plus simple encore : sans ce dossier, Claude Code se branche directement sur le serveur
> MCP du portail : `claude mcp add --transport http portail-cabinet https://portail.cabinet.example/mcp --header "Authorization: Bearer <la clé>"`.

## Configuration du client Claude

Ajouter ce serveur dans la config MCP (ex. Claude Desktop : `claude_desktop_config.json`) :

```json
{
  "mcpServers": {
    "portail-cabinet": {
      "command": "node",
      "args": ["X:/portail-cabinet/mcp-portail/index.mjs"],
      "env": {
        "PORTAIL_URL": "https://portail.cabinet.example",
        "PORTAIL_API_KEY": "la-cle-generee-dans-le-portail"
      }
    }
  }
}
```

- `PORTAIL_URL` = adresse du portail, **obligatoire** (aucune valeur par défaut).
- `PORTAIL_API_KEY` = clé générée dans le portail (en-tete `X-API-Key`).
- Repli possible sans clé : `PORTAIL_EMAIL` + `PORTAIL_PASSWORD` (compte collaborateur). Impossible si ce compte a la **double authentification** : utiliser une clé API.
- Redémarrer le client Claude après modification de la config.
- Pour **Claude Code** : `claude mcp add portail-cabinet -s user -e PORTAIL_URL=https://portail.cabinet.example -e PORTAIL_API_KEY=la-cle -- node X:/portail-cabinet/mcp-portail/index.mjs`

## Exemples d'usage (dans le chat)

- « Ajoute le client Dr DUPONT à CARMF, identifiant 123456X, mot de passe xxxx. »
- « Récupère les documents du client CARPIMKO n°12. »
- « Liste les clients URSSAF qui contiennent “albi”. »
- « Où en est la récupération en cours ? »

> Sécurité : le serveur tourne sur ta machine et n'envoie les identifiants qu'au portail
> (HTTPS). Ne partage pas ta config (elle contient le mot de passe du portail).
