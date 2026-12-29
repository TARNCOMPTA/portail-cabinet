import 'dotenv/config';
import express from 'express';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import {
  getSetting,
  setSetting,
  listCabinets,
  purgerSessionsExpirees,
  bannissementIp,
  setPaiementDocument,
  listCfeSansPaiement,
  resetPaiementCfe,
  invaliderRunsDefectueux,
} from './src/db.js';
import { verifierCle } from './src/crypto.js';
import * as planif from './src/planif-db.js';
import { verifierMaj, appliquerMaj, versionLocale } from './src/update.js';
import { installAuthRoutes, requireAuth } from './src/auth.js';
import { installOAuth, requireAccesMcp } from './src/oauth.js';
import { installMcp } from './src/mcp-http.js';
import * as oauthDb from './src/oauth-db.js';
import { nomCabinet, initialesCabinet } from './src/marque.js';
import { enCours, journalDe, aEuUnRunDepuis, suivis } from './src/suivi.js';
import { envoyerWebhook } from './src/webhook.js';
import { installerUtilisateurs } from './src/routes/utilisateurs.js';
import { installerSecuriteCompte } from './src/routes/securite-compte.js';
import { installerAcces } from './src/routes/acces.js';
import { installerCabinets } from './src/routes/cabinets.js';
import { installerClients } from './src/routes/clients.js';
import { installerDocuments } from './src/routes/documents.js';
import { installerQuarantaine } from './src/routes/quarantaine.js';
import { installerReglages } from './src/routes/reglages.js';
import { installerImpots } from './src/routes/impots.js';
import { installerTableauDeBord } from './src/routes/tableau-de-bord.js';
import { installerPlanification, etatSynchroAuto } from './src/routes/planification.js';
import { installerDiagnostic } from './src/routes/diagnostic.js';
import { installerCaisses, routeursSources } from './src/routes/caisses.js';
import * as urssafDb from './src/urssaf-db.js';
import { creerRelanceAuto } from './src/relance-auto.js';
import { creerSynchroAuto, lireReglage } from './src/synchro-auto.js';
import { installerLiensClient, installerLiensPublics } from './src/routes/liens-client.js';
import { installerUrssaf, lancerUrssafTous, synchroniserUrssaf } from './src/routes/urssaf.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(__dirname, 'public');
const app = express();
app.set('trust proxy', 1); // derriere le reverse proxy HTTPS : lire X-Forwarded-Proto (cookie Secure)
app.disable('x-powered-by'); // ne pas divulguer « Express »
// En-tetes de securite (sans dependance) : anti-sniffing, anti-clickjacking, referrer discret,
// HTTPS force (HSTS), reduction de la surface d'API navigateur, isolation d'origine.
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.set('Cross-Origin-Opener-Policy', 'same-origin');
  // Content-Security-Policy : defense en profondeur par-dessus l'echappement XSS deja en
  // place. Tout vient de la meme origine ; seules exceptions justifiees :
  //  - script/style 'unsafe-inline' : l'interface est servie en fichiers STATIQUES (pas
  //    de gabarit serveur pour poser un nonce) et embarque un script de theme inline +
  //    de nombreux styles inline. La CSP bloque tout de meme les scripts d'origine
  //    EXTERNE (injection/exfiltration), le detournement de <base>, <object>/<embed> ;
  //  - img data: : la captcha est renvoyee en data:image/png base64.
  // frame-ancestors 'self' double le X-Frame-Options ; connect-src/form-action 'self'
  // empechent l'exfiltration et la soumission de formulaire vers une origine tierce.
  res.set(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ].join('; '),
  );
  next();
});
// Anti-brute-force applicatif : bloque tôt toute IP bannie (bans escaladés persistants).
app.use((req, res, next) => bannissementIp.porte(req, res, next));
// JSON : 100 ko par defaut. La selection d'un telechargement groupe (milliers de documents)
// depasse cette limite (refus « 413 Payload Too Large ») : ces routes lisent leur corps
// elles-memes, avec une limite de 5 Mo, APRES la porte d'authentification
// (src/routes/documents.js).
const jsonStandard = express.json();
app.use((req, res, next) => (req.path.startsWith('/api/documents/zip') ? next() : jsonStandard(req, res, next)));
// Anti-CSRF : une requête qui MODIFIE (POST, PUT, PATCH, DELETE) l'API doit venir d'une page
// du portail lui-même. Le navigateur dit d'où vient la requête (Sec-Fetch-Site, à défaut
// Origin). SameSite=Lax seul laissait passer un formulaire posté depuis un autre
// sous-domaine du cabinet (même « site ») : lancement de récupérations, mise à jour,
// révocation de clés… Les logiciels connectés (clé API, n8n, MCP) n'envoient pas ces
// en-têtes de navigateur : ils ne sont pas concernés.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const refus = () => res.status(403).json({ error: 'Requête venue d’un autre site refusée.' });
  const site = req.get('sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'none' ? next() : refus();
  const origine = req.get('origin');
  if (!origine) return next();
  try {
    if (new URL(origine).host === req.get('host')) return next();
  } catch {
    /* Origin illisible (« null »…) : refus */
  }
  return refus();
});

// --- Marque blanche : nom du cabinet configurable (src/marque.js) ---
// Endpoint PUBLIC (la page de login en a besoin) : nom + initiales, rien de sensible.
app.get('/api/branding', (req, res) => res.json({ nom: nomCabinet(), initiales: initialesCabinet() }));
// Controle de sante PUBLIC (pas de donnee sensible) : permet a une surveillance externe
// (n8n, UptimeRobot, docker healthcheck) de verifier que le portail repond vraiment —
// un conteneur « demarre » mais fige repond en erreur ou pas du tout.
app.get('/api/sante', (req, res) => {
  try {
    listCabinets(); // touche la base : detecte un disque plein / une base verrouillee
    res.json({ ok: true, version: versionLocale(), uptime_min: Math.round(process.uptime() / 60) });
  } catch (e) {
    res.status(503).json({ ok: false, erreur: e.message });
  }
});
// Favicon genere a la volee avec les initiales du cabinet (couleur du cabinet).
app.get('/favicon.svg', (req, res) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="8" fill="#7c2d5e"/>
  <text x="32" y="43" font-family="system-ui, 'Segoe UI', sans-serif" font-size="30" font-weight="800" fill="#fff" text-anchor="middle" letter-spacing="-1">${initialesCabinet()}</text>
</svg>`;
  res.set('Content-Type', 'image/svg+xml').set('Cache-Control', 'max-age=3600').send(svg);
});

// --- Assets accessibles SANS connexion (page de login) ---
for (const f of ['login.html', 'login.js', 'passkey.js', 'mot-de-passe.html', 'mot-de-passe.js', 'style.css', 'favicon.ico']) {
  app.get('/' + f, (req, res) =>
    res.sendFile(resolve(PUBLIC_DIR, f), (e) => {
      if (e) res.status(404).end();
    }),
  );
}
// Polices + icônes hébergées localement : non sensibles, accessibles sans session
// (la page de login en a besoin elle aussi). Cache long (les fichiers sont versionnés).
app.use('/vendor', express.static(resolve(PUBLIC_DIR, 'vendor'), { maxAge: '30d', immutable: true }));
installAuthRoutes(app);

// --- Connecteur MCP distant (OAuth 2.1) : endpoints PUBLICS, proteges par leur
//     propre couche (PKCE + jeton Bearer). A monter AVANT la porte de session. ---
installOAuth(app);
installMcp(app, requireAccesMcp);
oauthDb.purge();

// --- Telechargement direct d'un document via jeton a usage unique (PUBLIC, gate
//     par le jeton genere cote authentifie ; 10 min, supprime apres usage). ---
app.get('/dl/:token', (req, res) => {
  const r = oauthDb.takeDl(String(req.params.token));
  if (!r || r.expires_at < Date.now() || !existsSync(r.path)) return res.status(404).send('Lien invalide ou expiré.');
  res.download(r.path, r.filename);
});

// --- Lien personnel d'un client (PUBLIC, coupé par défaut) : saisir son mot de passe, une fois.
installerLiensPublics(app, routeursSources);

// --- Porte d'authentification : tout le reste exige une session valide ---
purgerSessionsExpirees();
app.use(requireAuth);
// Dossier d'enregistrement propre à un client (champ « dossier ») : chemin LIBRE sur le
// disque du serveur, utilisé tel quel par les robots. Réservé aux administrateurs : un
// collaborateur (ou une clé « collaborateur ») pouvait sinon faire écrire les documents d'un
// client n'importe où — y compris dans un dossier servi sans authentification. L'interface
// ne propose pas ce champ ; il reste ouvert aux administrateurs par l'API.
// (Test du chemin DANS le middleware : app.use(/regex/) d'Express 4 ne reconnaît pas
// /api/clients/:id.)
app.use((req, res, next) => {
  if (req.user?.role !== 'admin' && /^\/api\/(?:[a-z]+\/)?clients(?:\/|$)/.test(req.path) && req.body && typeof req.body === 'object') {
    delete req.body.dossier;
    if (Array.isArray(req.body.clients)) for (const c of req.body.clients) if (c && typeof c === 'object') delete c.dossier;
  }
  next();
});

// --- Statique protege (index.html, app.js, ...) ---
app.use(express.static(PUBLIC_DIR));

// --- Routes de l'API, une famille par fichier (src/routes/) ---
// L'ORDRE compte : Express essaie les routes dans l'ordre de leur déclaration, et toutes
// sont derrière la porte d'authentification ci-dessus. L'état partagé des récupérations
// (en cours, avancement, arrêts) est dans src/suivi.js.
installerUtilisateurs(app);
installerSecuriteCompte(app);
installerAcces(app);
installerCabinets(app);
installerClients(app);
installerDocuments(app);
installerQuarantaine(app);
installerReglages(app);
installerImpots(app);
installerTableauDeBord(app);
installerPlanification(app);
installerDiagnostic(app);
installerCaisses(app);
installerLiensClient(app, routeursSources);
installerUrssaf(app);

// ---- Planificateur des recuperations automatiques (config en base, par organisme) ----
// Tourne sur le serveur (active par une variable SCHEDULE*). Lit chaque minute la config
// definie dans Parametres ▸ Planification (organisme actif, jour, heure ; fuseau Europe/Paris).
if (
  process.env.SCHEDULE ||
  process.env.SCHEDULE_CARPIMKO ||
  process.env.SCHEDULE_CARMF ||
  process.env.SCHEDULE_URSSAF ||
  process.env.SCHEDULE_CARCDSF ||
  process.env.SCHEDULE_CARPV ||
  process.env.SCHEDULE_IR
) {
  const LANCEURS = {
    urssaf: () => lancerUrssafTous(),
    // tousDocuments:true -> la tournee automatique recupere TOUS les documents CARPIMKO
    // (pas seulement les appels de cotisations), meme si la case "Tous les documents"
    // de l'onglet n'a pas ete cochee manuellement (elle ne persiste pas entre les visites).
    carpimko: () => routeursSources.carpimko.lancerTous({ tousDocuments: true }),
    carmf: () => routeursSources.carmf.lancerTous(),
    carcdsf: () => routeursSources.carcdsf.lancerTous(),
    carpv: () => routeursSources.carpv.lancerTous(),
    ir: () => routeursSources.ir.lancerTous(),
  };
  // Deuxième essai des échecs passagers (réglage coupé par défaut, src/relance-auto.js).
  // Pas de deuxième essai dans l'heure qui précède une tournée : elle trouverait l'organisme occupé.
  let ici = { jour: '', heure: -1, jourCle: '' }; // à Paris, au dernier passage
  const tourneeProche = (source) =>
    planif.listPlanifs().some((pl) => {
      if (!pl.actif || pl.source !== source) return false;
      const demain = JOURS_EN[(JOURS_EN.indexOf(ici.jour) % 7) + 1];
      const prochaine = JOURS_EN[pl.jour] === (ici.heure === 23 ? demain : ici.jour) && pl.heure === (ici.heure + 1) % 24;
      const due = JOURS_EN[pl.jour] === ici.jour && pl.heure === ici.heure && dernier[`${pl.source}:${pl.jour}:${pl.heure}`] !== ici.jourCle;
      return prochaine || due;
    });
  const relanceAuto = creerRelanceAuto({
    actif: (source) => getSetting('relance_auto', '') === '1' && !tourneeProche(source),
    enCours: (source) => [...enCours].some((k) => k === source || String(k).startsWith(`${source}:`)),
    lister: (source) => (source === 'urssaf' ? urssafDb : routeursSources[source].db).listClients(),
    lancer: (source, ids) =>
      source === 'urssaf' ? lancerUrssafTous({ ids }) : routeursSources[source].lancerTous(source === 'carpimko' ? { tousDocuments: true } : {}, { ids }),
  });
  // Liste des clients URSSAF, une fois par jour (src/synchro-auto.js).
  const synchroAuto = creerSynchroAuto({
    reglage: () => lireReglage(getSetting('synchro_auto', '')),
    occupe: () => [...enCours].some((k) => String(k).startsWith('urssaf')) || tourneeProche('urssaf'),
    comptes: () =>
      urssafDb
        .listCabinets()
        .filter((c) => urssafDb.getCabinetFull(c.id)?.password)
        .map((c) => ({ id: c.id, nom: c.libelle || c.login })),
    synchroniser: synchroniserUrssaf,
    lireEtat: etatSynchroAuto,
    ecrireEtat: (etat) => setSetting('synchro_auto_etat', JSON.stringify(etat)),
  });
  const JOURS_EN = [null, 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const dernier = {};
  setInterval(() => {
    try {
      const p = Object.fromEntries(
        new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/Paris',
          weekday: 'long',
          hour: '2-digit',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour12: false,
        })
          .formatToParts(new Date())
          .map((x) => [x.type, x.value]),
      );
      const jourCle = `${p.year}-${p.month}-${p.day}`;
      const heure = Number(p.hour);
      ici = { jour: p.weekday, heure, jourCle };
      synchroAuto
        .passer(ici)
        .then((etat) => {
          for (const c of Object.values(etat?.comptes || {}))
            journalDe('urssaf')(
              `Liste des clients (${c.nom}) : ${c.ok ? `${c.total} dossier(s), ${c.nouveaux.length} nouveau(x).` : `synchronisation non aboutie, ${c.message}`}`,
            );
        })
        .catch((e) => console.warn('[synchro] ' + e.message));
      for (const { source, nb } of relanceAuto.passer()) journalDe(source)(`Deuxième essai automatique : ${nb} client(s) dont l'échec était passager.`);
      for (const pl of planif.listPlanifs()) {
        if (!pl.actif || !LANCEURS[pl.source]) continue;
        // Plusieurs horaires par organisme : anti-redeclenchement par LIGNE (cle stable
        // source+jour+heure, valable meme si la planification est re-enregistree).
        const cle = `${pl.source}:${pl.jour}:${pl.heure}`;
        if (JOURS_EN[pl.jour] === p.weekday && heure === pl.heure && dernier[cle] !== jourCle) {
          dernier[cle] = jourCle; // une seule fois par jour
          console.log(`\n  [planif] Récupération ${pl.source.toUpperCase()} automatique — ${jourCle}`);
          const lance = LANCEURS[pl.source]();
          // APRES le lancement : demarrerSuivi vide le journal, une ligne ecrite avant
          // disparaissait aussitot. Et seulement si le lot a demarre (sinon ligne fantome).
          if (lance?.started !== false) {
            journalDe(pl.source)(`Récupération ${pl.source.toUpperCase()} automatique (planifiée).`);
            relanceAuto.noter(pl.source);
          }
        }
        // TOURNEE MANQUEE : 2 h apres l'heure prevue, si aucune recuperation de cette
        // source n'a eu lieu depuis, c'est que le portail etait eteint/fige ou que le
        // lancement a echoue. On alerte une fois par jour et par ligne. Le controle
        // s'appuie sur les RUNS en base (et non sur `dernier`, perdu au redemarrage —
        // or « le serveur etait eteint » est justement le cas qu'on veut detecter).
        const cleManque = `manque:${pl.source}:${pl.jour}:${pl.heure}`;
        if (JOURS_EN[pl.jour] === p.weekday && heure >= pl.heure + 2 && dernier[cleManque] !== jourCle) {
          dernier[cleManque] = jourCle;
          const depuis = Date.now() - (heure - pl.heure) * 3600000 - 15 * 60000; // marge 15 min
          if (!aEuUnRunDepuis(pl.source, depuis)) {
            console.warn(`  [planif] ⚠ Tournée ${pl.source.toUpperCase()} de ${pl.heure} h : AUCUNE exécution constatée.`);
            envoyerWebhook('tournee_manquee', {
              source: pl.source,
              prevue_a: `${String(pl.heure).padStart(2, '0')}:00`,
              jour: jourCle,
              message: `La récupération ${pl.source.toUpperCase()} planifiée à ${pl.heure} h n'a pas eu lieu (portail arrêté, figé, ou lancement refusé).`,
            }).catch(() => {});
          }
        }
      }
    } catch (e) {
      console.warn('[planif] ' + e.message);
    }
  }, 60000);
  console.log('  Planificateur actif (config : Paramètres ▸ Planification).');
}

// ---- Battement de coeur (« le portail est vivant ») -------------------------
// Le portail ne peut pas prevenir qu'il est TOMBE : c'est l'ABSENCE de ce signal qui
// doit alerter (interrupteur d'homme mort). Cote n8n : un workflow qui attend ce
// webhook et envoie un mail s'il ne recoit rien pendant ~2 h. Intervalle configurable
// (HEARTBEAT_MINUTES, 0 = desactive).
const HEARTBEAT_MIN = Number(process.env.HEARTBEAT_MINUTES ?? 60);
if (HEARTBEAT_MIN > 0) {
  const battre = () =>
    envoyerWebhook('portail_vivant', {
      version: versionLocale(),
      demarre_depuis_min: Math.round(process.uptime() / 60),
      recuperations_en_cours: [...suivis.values()].filter((s) => s.actif).map((s) => s.source),
    }).catch(() => {});
  setInterval(battre, HEARTBEAT_MIN * 60000);
  setTimeout(battre, 30000); // premier battement 30 s apres le demarrage
}

// Dernier filet : une erreur non rattrapée (JSON mal formé, exception dans une route…) répond
// en JSON, SANS la pile d'appels ni les chemins du serveur (la page d'erreur d'Express les
// affiche hors NODE_ENV=production, y compris avant la connexion).
// Express reconnaît un gestionnaire d'erreur à ses 4 paramètres (next inclus).
app.use((err, req, res, next) => {
  const status = Number(err?.status || err?.statusCode) || 500;
  if (status >= 500) console.error('  [erreur]', req.method, req.path, err?.message || err);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: status >= 500 ? 'Erreur interne du serveur.' : err?.expose && err?.message ? err.message : 'Requête invalide.' });
});

const PORT = Number(process.env.PORT || 3003);

// GARDE-FOU CLE DE CHIFFREMENT : si data/secret.key a ete perdue ou remplacee, tous les
// mots de passe clients deviennent illisibles (chaine vide) et le portail les traiterait
// comme « mot de passe vide » -> chaque client passe en echec_mdp donc verrouille, et les
// tournees se vident sans explication. Mieux vaut refuser de demarrer avec la consigne.
{
  const cle = verifierCle();
  if (!cle.ok) {
    console.error(`
  ============================================================
   ARRET : la cle de chiffrement ne correspond plus aux donnees
  ============================================================
   data/secret.key n'est pas celle qui a chiffre les mots de passe
   enregistres. Demarrer ainsi verrouillerait tous les comptes clients.

   Que faire :
    1. RESTAURER data/secret.key depuis la sauvegarde (solution normale),
       puis redemarrer ;
    2. si la cle est definitivement perdue : supprimer data/secret.check,
       redemarrer, puis RESSAISIR les mots de passe des comptes et des
       clients (ils sont irrecuperables sans la cle).
  ============================================================
`);
    process.exit(1);
  }
  if (cle.initialise) console.log('  Cle de chiffrement : temoin de controle initialise.');
}

// Mise a jour AUTOMATIQUE au demarrage : si une version plus recente est publiee, on
// l'installe sans rien demander (telechargement + staging + redemarrage applique par
// Demarrer.bat). Le serveur ne demarre pas tant que la maj n'est pas appliquee.
// Les donnees (data/, .env, downloads/) ne sont jamais touchees (hors de l'archive).
let majDeclenchee = false;
try {
  const etat = await verifierMaj();
  if (etat.updateAvailable && etat.url) {
    majDeclenchee = true;
    console.log(`\n  Mise a jour ${etat.latest} disponible — installation automatique...`);
    await appliquerMaj((m) => console.log('  ' + m));
    // appliquerMaj programme process.exit(0) : Demarrer.bat applique la maj puis relance.
  }
} catch (e) {
  console.log('  Verification de mise a jour ignoree (' + e.message + ').');
}

if (!majDeclenchee) {
  app.listen(PORT, () => console.log(`\n  Impots pro scraper -> http://localhost:${PORT}\n`));

  // Migration ponctuelle (v1.13.4) : recuperations impots de la 1.13.3 notees « succes » a tort
  // (avis jamais lus) -> repassees en « echec » pour que la reprise de 12 h ne les saute pas.
  // `depuis` = debut de la periode suspecte (publication de la 1.13.3, 12/10/2026, UTC).
  try {
    if (getSetting('fix_runs_1_13_4') !== '1') {
      const n = invaliderRunsDefectueux('2026-10-12 10:30:00');
      setSetting('fix_runs_1_13_4', '1');
      if (n) console.log(`  [impots] ${n} récupération(s) de la 1.13.3 invalidée(s) (avis non lus) — elles seront refaites.`);
    }
  } catch (e) {
    console.warn('  [impots] invalidation des récupérations défectueuses : ' + e.message);
  }

  // Retro-analyse des avis CFE deja telecharges : detecte le mode de paiement
  // (prelevement a l'echeance / mensualisation / aucun) dans le texte des PDF.
  // Tache de fond, une seule fois par document ('inconnu' si rien de detectable).
  //
  // ATTENTION AU COUT : jusqu'a 10 000 documents, et pdf.js analyse le PDF de facon
  // essentiellement SYNCHRONE. La boucle d'origine ne rendait jamais la main : le
  // serveur ecoutait deja (app.listen juste au-dessus) mais toutes les requetes de
  // l'interface restaient en file derriere l'analyse. Incrementer PAIEMENT_CFE_VERSION
  // relance en plus l'analyse de TOUS les avis au demarrage suivant.
  //
  // Deux garde-fous :
  //  - `setImmediate` tous les LOT_CFE documents : la boucle d'evenements traite les
  //    requetes en attente entre deux paquets ;
  //  - demarrage differe de quelques secondes, pour laisser l'interface se charger.
  (async () => {
    const LOT_CFE = 20;
    const ATTENTE_AVANT_MS = 5000;
    try {
      const { extraireTextePdf, detecterPaiementCfe, PAIEMENT_CFE_VERSION } = await import('./src/validation-pdf.js');
      // Motifs de detection revises ? On oublie les modes memorises pour que
      // TOUS les avis soient re-analyses avec les nouveaux motifs.
      if (getSetting('cfe_detection_version') !== String(PAIEMENT_CFE_VERSION)) {
        resetPaiementCfe();
        setSetting('cfe_detection_version', String(PAIEMENT_CFE_VERSION));
      }
      const aFaire = listCfeSansPaiement();
      if (!aFaire.length) return;
      await new Promise((r) => setTimeout(r, ATTENTE_AVANT_MS));
      console.log(`  [cfe] Analyse du mode de paiement de ${aFaire.length} avis CFE existants (tache de fond)...`);
      let detectes = 0;
      let traites = 0;
      for (const d of aFaire) {
        if (++traites % LOT_CFE === 0) await new Promise((r) => setImmediate(r));
        if (!existsSync(d.fichier)) {
          setPaiementDocument(d.id, 'inconnu');
          continue;
        }
        const texte = await extraireTextePdf(d.fichier).catch(() => null);
        const p = (texte && detecterPaiementCfe(texte)) || 'inconnu';
        setPaiementDocument(d.id, p);
        if (p !== 'inconnu') detectes++;
      }
      console.log(`  [cfe] Terminé : mode de paiement détecté sur ${detectes}/${aFaire.length} avis.`);
    } catch (e) {
      console.warn('  [cfe] retro-analyse : ' + e.message);
    }
  })();
}
