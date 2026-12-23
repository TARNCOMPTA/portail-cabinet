#!/usr/bin/env bash
# Portail d'ESSAI de l'audit UX : données fictives en volume, connecteurs SIMULÉS.
#   serveur.sh avant         version de départ (REF ci-dessous), données neuves
#   serveur.sh apres         copie de travail actuelle, données neuves
#   serveur.sh avant|apres stop
# Aucun robot réel n'est présent dans la copie : chaque src/scraper-<organisme>.js y est remplacé
# par connecteurs.js. En plus : pas de navigateur (CHROMIUM_PATH), pas de réseau sortant
# (mandataire inexistant), pas de planification, pas de mise à jour.
set -euo pipefail
REF=${UX_AUDIT_REF:-8c121f7}
R=$(cd "$(dirname "$0")/../.." && pwd)
V=${1:?avant ou apres}
case "$V" in avant) P=3981 ;; apres) P=${UX_AUDIT_PORT:-3982} ;; *) echo "avant ou apres" >&2; exit 2 ;; esac
T=${UX_AUDIT_TRAVAIL:-/tmp/ux-audit}
A="${T:?}/copie-${V:?}"
mkdir -p "$T"
if [ -f "$T/$V.pid" ]; then
  kill "$(cat "$T/$V.pid")" 2>/dev/null && sleep 0.4 || true
  rm -f "${T:?}/${V:?}.pid"
fi
[ "${2:-}" = stop ] && exit 0
rm -rf "${T:?}/copie-${V:?}"
mkdir -p "$A"
if [ "$V" = avant ]; then
  git -C "$R" archive "$REF" src public server.js package.json version.json | tar xf - -C "$A"
else
  cp -r "$R/src" "$R/public" "$R/server.js" "$R/package.json" "$R/version.json" "$A/"
fi
ln -s "$R/node_modules" "$A/node_modules"
cp "$R/.ux-audit/outils/connecteurs.js" "$A/src/connecteurs.js"
for s in impots urssaf carpimko carmf carcdsf carpv ir; do
  echo "export * from './connecteurs.js'; import { connecteur } from './connecteurs.js'; export const { scrapeClient, scrapeAll, listerClients } = connecteur('$s');" >"$A/src/scraper-$s.js"
done
# ~9 000 documents à écrire : fabriqués à chaque démarrage, les chemins dépendent de la copie.
UPDATE_DISABLED=1 node --no-warnings "$R/.ux-audit/outils/donnees.mjs" "$A"
cd "$A"
CHROMIUM_PATH=/bin/false HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 UPDATE_DISABLED=1 HEARTBEAT_MINUTES=0 PORT=$P SIM_MS=${SIM_MS:-40} \
  nohup node --no-warnings server.js >"$T/$V.log" 2>&1 &
echo $! >"$T/$V.pid"
for _ in $(seq 100); do curl -sfo /dev/null "http://localhost:$P/login.html" && break; sleep 0.1; done
echo "$V : http://localhost:$P (pid $(cat "$T/$V.pid"))"
