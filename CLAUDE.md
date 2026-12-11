# Consignes pour Claude

## Revue de code automatique : désactivée

Le cabinet ne veut pas de revue automatique « Claude Code Review » sur ce
dépôt (décision du 11 décembre 2026).

- Ne pas la déclencher : aucun commentaire `@claude review`, aucune relance de
  la vérification « Claude Code Review ».
- Ne pas l'attendre pour fusionner. Si elle apparaît encore sur une PR
  (« neutral », « Code review skipped »), l'ignorer : elle ne bloque rien.
- Les contrôles qui comptent sont les tests et le lint du dépôt
  (`npm test`, `npm run lint`), lancés avant chaque push.
