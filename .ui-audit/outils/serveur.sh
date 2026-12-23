#!/usr/bin/env bash
# Portail d'ESSAI (données fictives) pour la boucle d'audit visuel.
#   serveur.sh neuf      recrée la copie et les données, puis démarre
#   serveur.sh           recopie src/ et server.js, puis redémarre
#   serveur.sh stop
# Aucune récupération réelle n'est possible : CHROMIUM_PATH pointe sur un programme qui échoue
# (les robots ne peuvent pas ouvrir de navigateur), la planification est désactivée et la sortie
# réseau passe par un mandataire inexistant.
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
T=${UI_AUDIT_TRAVAIL:-/tmp/ui-audit}
P=${UI_AUDIT_PORT:-3980}
A=$T/app
mkdir -p "$T"
[ -f "$T/pid" ] && kill "$(cat "$T/pid")" 2>/dev/null && sleep 0.4 || true
[ "${1:-}" = stop ] && { rm -f "$T/pid"; exit 0; }
if [ "${1:-}" = neuf ] || [ ! -d "$A/data" ]; then
  rm -rf "$A"; mkdir -p "$A"
  ln -s "$R/public" "$A/public"; ln -s "$R/node_modules" "$A/node_modules"
  cp "$R/package.json" "$R/version.json" "$A/"
  cp -r "$R/src" "$A/src"; cp "$R/server.js" "$A/"
  node --no-warnings "$R/.ui-audit/outils/donnees.mjs" "$A"
fi
rm -rf "$A/src"; cp -r "$R/src" "$A/src"; cp "$R/server.js" "$R/version.json" "$A/"
cd "$A"
CHROMIUM_PATH=/bin/false HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 UPDATE_DISABLED=1 HEARTBEAT_MINUTES=0 PORT=$P \
  nohup node --no-warnings server.js >"$T/serveur.log" 2>&1 &
echo $! >"$T/pid"
for _ in $(seq 40); do curl -sfo /dev/null "http://localhost:$P/login.html" && break; sleep 0.1; done
echo "portail d'essai : http://localhost:$P (pid $(cat "$T/pid"))"
