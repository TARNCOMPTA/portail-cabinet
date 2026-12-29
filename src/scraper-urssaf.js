// Connecteur URSSAF (tiers mandate) : recuperation des appels de cotisations PDF.
//
// Parcours (verifie sur compte reel) :
//   1. urssaf.fr/accueil/se-connecter -> combobox "Tiers mandate" -> login cabinet
//   2. tdbec.urssaf.fr/accueil -> recherche par SIRET (repli sur le nom) -> "Acceder"
//   3. webti.urssaf.fr -> onglet "Messagerie" -> dcl.urssaf.fr/messagerie
//   4. messages "APPEL DE COTISATIONS" (apercuMsg) -> showAttachement.action -> PDF.
//
// Fonctions exportees :
//   - listerClients(cabinet)        : liste tout le portefeuille (nom + SIRET) via l'API tdbec.
//   - scrapeClient(client, opts)    : un client (connexion dediee).
//   - scrapeAll(clients, opts)      : tous les clients sur UNE SEULE session cabinet (rapide).

import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDocument, addRun, getDocumentByEventid, listClients } from './urssaf-db.js';
import { launchArgs } from './navigateur.js';
import { sanitize, dateIso, dansPeriode, anneeMinimale } from './scraper-commun.js';
import { verifierEtClasser, correspondanceNom } from './validation-pdf.js';
import { eventidsEnQuarantaine } from './quarantaine.js';
import { analyserEntree, indexerPortefeuille } from './quarantaine-tri.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DOWNLOADS_DIR = resolve(__dirname, '..', 'downloads', 'urssaf');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const TDBEC_ACCUEIL = 'https://tdbec.urssaf.fr/accueil';

// Nom de fichier lisible : garde les accents et les tirets (pour les dates),
// retire seulement les caracteres interdits par Windows.
function nomFichierDoc(libelle) {
  const base =
    String(libelle || 'document')
      .replace(/[<>:"/\\|?*]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 130) || 'document';
  return `${base}.pdf`;
}
function addRunSafe(clientId, run) {
  try {
    addRun(clientId, run);
  } catch (e) {
    console.warn(`(historique non enregistre: ${e.message})`);
  }
}

// Contexts dont le bandeau cookies a deja ete accepte : les appels suivants font une
// seule passe rapide au lieu de 8 x 400 ms a vide (~3 s x plusieurs fois PAR CLIENT).
const cookiesAcceptes = new WeakSet();
async function fermerCookies(page) {
  const ctx = page.context();
  const dejaFait = cookiesAcceptes.has(ctx);
  for (let i = 0; i < (dejaFait ? 1 : 8); i++) {
    let done = false;
    for (const fr of page.frames()) {
      if (!/privacy|tmg|consent/i.test(fr.url())) continue;
      const b = fr.locator('button:has-text("Tout accepter")').first();
      if (await b.isVisible().catch(() => false)) {
        await b.click().catch(() => {});
        done = true;
        break;
      }
    }
    if (!done) {
      const b = page.locator('button:has-text("Tout accepter")').first();
      if (await b.isVisible().catch(() => false)) {
        await b.click().catch(() => {});
        done = true;
      }
    }
    if (done) {
      cookiesAcceptes.add(ctx);
      break;
    }
    if (dejaFait) break;
    await page.waitForTimeout(400);
  }
  await page
    .evaluate(() => {
      const c = document.querySelector('#privacy-container, #privacy-iframe');
      if (c) c.remove();
    })
    .catch(() => {});
}

function dossierClient(client, baseFolder) {
  if (client.dossier && client.dossier.trim()) return client.dossier.trim();
  if (baseFolder && baseFolder.trim()) return resolve(baseFolder.trim(), sanitize(client.nom));
  return resolve(DOWNLOADS_DIR, sanitize(`${client.id}_${client.nom}`));
}

// Page d'actualites affichee a la connexion (mon.urssaf.fr/actualites?mode=new) :
// bouton « Continuer » (onclick="backToHome();"). On la passe pour atteindre le tableau de bord.
async function passerActualites(page, log) {
  for (let i = 0; i < 4; i++) {
    if (!/\/actualites/i.test(page.url())) return; // deja sorti des actualites
    const btn = page.locator('button:has-text("Continuer"), [alt="Continuer"], button.btn-primary-urssaf').first();
    // Le bouton peut apparaitre apres un court delai : on l'attend (jusqu'a 6 s).
    const visible = await btn
      .waitFor({ state: 'visible', timeout: 6000 })
      .then(() => true)
      .catch(() => false);
    if (visible) {
      log?.("Page d'actualites — clic sur « Continuer ».");
      await Promise.all([page.waitForLoadState('domcontentloaded').catch(() => {}), btn.click().catch(() => {})]);
    } else {
      // Repli : appeler directement la fonction backToHome() de la page.
      await page
        .evaluate(() => {
          try {
            if (typeof backToHome === 'function') backToHome();
          } catch {}
        })
        .catch(() => {});
    }
    // PAS de networkidle ici : les pages URSSAF ont des requetes continues -> il
    // expirait en timeout (45 s perdues). On attend la sortie de /actualites.
    await page.waitForURL((u) => !/\/actualites/i.test(String(u)), { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(400);
  }
  // Toujours bloque sur les actualites -> on force la sortie vers le tableau de bord.
  if (/\/actualites/i.test(page.url())) {
    log?.('Actualites toujours affichees — navigation forcee vers le tableau de bord.');
    await page.goto(TDBEC_ACCUEIL, { waitUntil: 'domcontentloaded' }).catch(() => {});
  }
}

// « Deconnexion » intempestive cote URSSAF (probleme interne a leur SSO) : au lieu du
// tableau de bord, la page part sur une NOUVELLE demande d'authentification
// (login.urssaf.fr/api/oauth/...). La recharger ne sert a rien (elle reboucle a
// l'identique) ; revenir sur https://tdbec.urssaf.fr/accueil retablit la session
// (constate manuellement), puis on reprend la recuperation en cours.
export const surDemandeAuthentification = (url) => /login\.urssaf\.fr\/api\/oauth\//i.test(String(url || ''));
// Session cabinet PERDUE (expiree cote URSSAF) : tdbec ne propose plus de nouvelle
// authentification, il renvoie vers le SITE PUBLIC (cas reel : www.urssaf.fr/accueil/
// creer-votre-espace-en-ligne.html). Pendant le traitement d'un client, l'onglet
// principal n'a rien a faire sur www.urssaf.fr (la connexion initiale, elle, y passe).
export const surSitePublic = (url) => /^https?:\/\/www\.urssaf\.fr\//i.test(String(url || ''));
// Session interrompue pendant un client : un onglet sur l'authentification, ou l'onglet
// principal renvoye vers le site public. Le client est alors repris, pas mis en echec.
const contexteBloque = (context, page) => context.pages().some((p) => surDemandeAuthentification(p.url())) || (!!page && surSitePublic(page.url()));

// Retour sur l'accueil du tableau de bord (debloque une « deconnexion » URSSAF).
async function revenirAccueilTdbec(page, log) {
  await page.goto(TDBEC_ACCUEIL, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await fermerCookies(page);
  await passerActualites(page, log);
}

// Attend le champ de recherche du tableau de bord tdbec. La page reste parfois
// bloquee en chargement (« la roue tourne ») apres une navigation automatique :
// un rafraichissement la debloque (constate manuellement). Sur une « deconnexion »
// URSSAF (page de nouvelle authentification), on revient sur tdbec/accueil.
export async function attendreTableauBord(page, log) {
  let sitePublic = 0;
  for (let essai = 0; essai < 4; essai++) {
    // Deja sur la page d'authentification : inutile d'attendre 12 s le champ de recherche.
    if (surDemandeAuthentification(page.url())) {
      log?.(`Deconnexion URSSAF (page d'authentification) — retour sur ${TDBEC_ACCUEIL} (essai ${essai + 1}/4)...`);
      await revenirAccueilTdbec(page, log);
    }
    const champ = page.locator('#recherche, input.input-search').first();
    // Champ de recherche visible, OU bascule vers l'authentification ou le site public
    // (souvent APRES le chargement de tdbec/accueil) : on n'attend pas 12 s pour rien.
    const pret = await Promise.race([
      champ
        .waitFor({ state: 'visible', timeout: 12000 })
        .then(() => true)
        .catch(() => false),
      page
        .waitForURL((u) => surDemandeAuthentification(u) || surSitePublic(u), { timeout: 12000 })
        .then(() => false)
        .catch(() => false),
    ]);
    if (pret) return true;
    // Redirection vers l'authentification : retour sur l'accueil au tour suivant.
    if (surDemandeAuthentification(page.url())) continue;
    // Renvoye vers le site public : un rafraichissement y laisse (inutile). Un retour sur
    // tdbec/accueil, une fois ; si l'URSSAF y renvoie encore, la session cabinet est
    // perdue : on rend la main tout de suite (l'appelant se reconnecte) au lieu de
    // passer ~1 min a rafraichir une page publique.
    if (surSitePublic(page.url())) {
      if (++sitePublic >= 2) {
        log?.(`Renvoye vers le site public (${page.url().split('?')[0]}) : session cabinet perdue.`);
        return false;
      }
      log?.(`Renvoye vers le site public (${page.url().split('?')[0]}) — retour sur ${TDBEC_ACCUEIL}...`);
      await revenirAccueilTdbec(page, log);
      continue;
    }
    log?.(`Tableau de bord pas encore pret — rafraichissement (essai ${essai + 1}/4)...`);
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await fermerCookies(page);
    await passerActualites(page, log);
  }
  return await page
    .locator('#recherche, input.input-search')
    .first()
    .isVisible()
    .catch(() => false);
}

// Connexion au compte cabinet (tiers mandate) -> portail mon.urssaf.fr / tableau de bord.
// Exportee pour les scripts de maintenance/diagnostic (scripts/*.mjs).
export async function connecterCabinet(page, cabinet, navTimeout, log) {
  log('Connexion au compte cabinet (tiers mandate)');
  await page.goto('https://www.urssaf.fr/accueil/se-connecter.html', { waitUntil: 'domcontentloaded' });
  await page
    .locator('#public-combo-search')
    .waitFor({ state: 'visible', timeout: navTimeout })
    .catch(() => {});
  await fermerCookies(page);
  await page
    .locator('#public-combo-search')
    .click()
    .catch(() => {});
  // Attendre l'apparition de l'option « Tiers mandate » (au lieu d'un delai fixe).
  await page
    .waitForFunction(() => !!document.querySelector('[role="option"][data-value="login-tiers-declarant-tiers-mandate"]'), null, { timeout: 8000 })
    .catch(() => {});
  const ok = await page.evaluate(() => {
    const o = document.querySelector('[role="option"][data-value="login-tiers-declarant-tiers-mandate"]');
    if (o) {
      o.scrollIntoView();
      o.click();
      return true;
    }
    return false;
  });
  if (!ok) throw new Error("Option 'Tiers mandate' introuvable (page URSSAF modifiee ?).");
  await fermerCookies(page);
  // Attendre le champ identifiant (formulaire tiers mandate affiche).
  await page.locator('#login-tiers-declarant-tiers-mandate-identifiant').waitFor({ state: 'visible', timeout: 10000 });
  // Le formulaire URSSAF vide parfois les champs juste apres la saisie (echec
  // « Le champ doit etre renseigne ») : on verifie les valeurs et on re-remplit.
  const champId = page.locator('#login-tiers-declarant-tiers-mandate-identifiant');
  const champMdp = page.locator('#login-tiers-declarant-tiers-mandate-password');
  for (let t = 0; t < 3; t++) {
    await champId.fill(cabinet.login);
    await champMdp.fill(cabinet.password);
    await page.waitForTimeout(300);
    const idOk = (await champId.inputValue().catch(() => '')) === cabinet.login;
    const mdpOk = ((await champMdp.inputValue().catch(() => '')) || '').length > 0;
    if (idOk && mdpOk) break;
    log(`Champs de connexion vides apres saisie — nouvelle saisie (${t + 1}/3)...`);
  }
  await Promise.all([page.waitForLoadState('domcontentloaded').catch(() => {}), champMdp.press('Enter')]);
  // Redirection post-login : on attend de QUITTER la page de connexion (identifiants
  // acceptes) plutot qu'un networkidle qui expirait en timeout (~45 s perdues).
  await page.waitForURL((u) => !/se-connecter|Comptes\/Connexion/i.test(String(u)), { timeout: 25000 }).catch(() => {});
  await fermerCookies(page);

  // Echec d'authentification : on est reste sur la page de connexion.
  if (/se-connecter|Comptes\/Connexion/i.test(page.url())) {
    let urssafErr = '';
    try {
      urssafErr = await page.evaluate(() => {
        const sels = ['.error', '.alert', '[class*="erreur"]', '[class*="error"]', '.notification', '[role="alert"]'];
        for (const s of sels) {
          for (const e of document.querySelectorAll(s)) {
            const t = (e.innerText || '').trim();
            if (t) return t;
          }
        }
        return '';
      });
    } catch {
      /* ignore */
    }
    let shot = '';
    try {
      const dbg = resolve(DOWNLOADS_DIR, '_debug');
      mkdirSync(dbg, { recursive: true });
      shot = resolve(dbg, `login_${Date.now()}.png`);
      await page.screenshot({ path: shot, fullPage: true });
    } catch {
      /* ignore */
    }
    if (urssafErr) log(`URSSAF affiche : ${urssafErr.replace(/\s+/g, ' ').slice(0, 300)}`);
    if (shot) log(`Capture de la page de connexion : ${shot}`);
    const e = new Error('Connexion cabinet refusee (identifiants cabinet ?)' + (urssafErr ? ` — URSSAF: ${urssafErr.replace(/\s+/g, ' ').slice(0, 160)}` : ''));
    e.kind = 'mdp';
    throw e;
  }

  // Connexion OK. Le portail URSSAF a migre (mon.urssaf.fr) : une page d'actualites
  // s'affiche a la connexion. On la passe, puis on s'assure d'etre sur le tableau de
  // bord tiers declarant (champ de recherche present), quel que soit le domaine.
  await passerActualites(page, log);
  await fermerCookies(page);
  let pret = await page
    .locator('#recherche, input.input-search')
    .first()
    .isVisible()
    .catch(() => false);
  if (!pret) {
    // Acces au tableau de bord tiers declarant. On PRIVILEGIE le lien « Tableau de
    // bord » du portail mon.urssaf.fr (qui etablit la session SSO vers tdbec) ; la
    // navigation directe vers tdbec peut tourner dans le vide (SSO non propage).
    const lienTdb = page.locator('a:has-text("Tableau de bord"), a[href*="tdbec"]').first();
    if (await lienTdb.isVisible().catch(() => false)) {
      log('Ouverture du tableau de bord via le lien du portail...');
      await Promise.all([page.waitForLoadState('domcontentloaded').catch(() => {}), lienTdb.click().catch(() => {})]);
    } else {
      log('Ouverture du tableau de bord tiers declarant (navigation directe)...');
      await page.goto(TDBEC_ACCUEIL, { waitUntil: 'domcontentloaded' }).catch(() => {});
    }
    await fermerCookies(page);
    await passerActualites(page, log);
    pret = await attendreTableauBord(page, log); // attend la recherche, avec rafraichissements si bloque
  }
  if (!pret) {
    try {
      const dbg = resolve(DOWNLOADS_DIR, '_debug');
      mkdirSync(dbg, { recursive: true });
      // Diagnostic : champs/boutons visibles de la page (pour trouver le bon selecteur de recherche).
      try {
        const diag = await page.evaluate(() => ({
          url: location.href,
          inputs: [...document.querySelectorAll('input')]
            .filter((e) => e.offsetParent)
            .slice(0, 12)
            .map((e) => ({ id: e.id, name: e.name, type: e.type, placeholder: e.placeholder, cls: e.className })),
          boutons: [...document.querySelectorAll('button, a.btn')]
            .filter((e) => e.offsetParent)
            .slice(0, 12)
            .map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30)),
        }));
        writeFileSync(resolve(dbg, 'dashboard_diag.json'), JSON.stringify(diag, null, 2), 'utf8');
        // url omise ici (deja loguee, en entier, juste apres) : sur une redirection OAuth
        // elle depasse a elle seule les 600 caracteres et evincait inputs/boutons du log.
        log(`Diag tableau de bord : ${JSON.stringify({ inputs: diag.inputs, boutons: diag.boutons }).slice(0, 600)}`);
      } catch (e) {
        log(`(diag tableau de bord : ${e.message})`);
      }
      const shot = resolve(dbg, `dashboard_${Date.now()}.png`);
      await page.screenshot({ path: shot, fullPage: true });
      log(`Tableau de bord introuvable (${page.url().split('?')[0]}) — capture : ${shot}`);
    } catch {
      /* ignore */
    }
    if (surDemandeAuthentification(page.url()))
      throw new Error(
        `Tableau de bord tiers declarant introuvable : l'URSSAF renvoie toujours vers une nouvelle demande d'authentification, malgre 4 retours sur ${TDBEC_ACCUEIL}. ` +
          'Reessayer plus tard (incident cote URSSAF) ; si cela persiste sur ce compte, verifier qu’il donne bien acces au tableau de bord tiers declarant.',
      );
    throw new Error(`Tableau de bord tiers declarant introuvable apres connexion (${page.url()}).`);
  }
  log('Connecte au tableau de bord cabinet.');
}

/**
 * Liste TOUS les clients du portefeuille cabinet (nom + SIRET) via l'API tdbec.
 * @param {{login:string,password:string}} cabinet
 * @returns {Promise<Array<{nom:string, siret:string}>>}
 */
export async function listerClients(cabinet, opts = {}) {
  const log = (m) => {
    const line = `[sync] ${m}`;
    console.log(line);
    opts.onLog?.(line);
  };
  // Visible par defaut (sur serveur : ecran :99 -> noVNC). HEADLESS=true pour forcer l'invisible.
  const headless = String(process.env.HEADLESS ?? 'false').toLowerCase() === 'true';
  const navTimeout = Number(process.env.NAV_TIMEOUT ?? 45000);
  if (!cabinet?.login || !cabinet?.password) throw new Error('Compte cabinet URSSAF non configure.');

  const browser = await chromium.launch({ headless, args: launchArgs() });
  const context = await browser.newContext({ userAgent: UA, viewport: { width: 1600, height: 1000 }, locale: 'fr-FR' });
  const page = await context.newPage();
  page.setDefaultTimeout(navTimeout);

  let token = null,
    comptesUrl = null;
  page.on('request', (r) => {
    if (/api-tdbec\/v1\//i.test(r.url())) {
      const a = r.headers()['authorization'];
      if (a) token = a;
    }
    if (/api-tdbec\/v1\/comptes/i.test(r.url())) comptesUrl = r.url();
  });

  try {
    await connecterCabinet(page, cabinet, navTimeout, log);
    for (let i = 0; i < 20 && !token; i++) await page.waitForTimeout(500);
    if (!token) throw new Error("Jeton d'authentification non capture (page modifiee ?).");

    const base = (comptesUrl || 'https://api.urssaf.fr/api-tdbec/v1/comptes?etat=ACTIFS&page=0&size=10').replace(/([?&])size=\d+/, '$1size=100');
    const rows = [];
    const vus = new Set();
    let totalPages = 1;
    let reprises = 0;
    // Page de la liste en echec : si l'URSSAF a « deconnecte » le navigateur (page
    // d'authentification) ou refuse le jeton, retour sur tdbec/accueil (le jeton est
    // recapture au chargement du tableau de bord) et nouvelle demande de la MEME page.
    // Sans cela, la synchronisation s'arretait sur une liste partielle sans le dire.
    const reprendre = async (p, motif) => {
      if (reprises >= REPRISES_MAX) return false;
      reprises++;
      log(`(page ${p} : ${motif}) — retour sur ${TDBEC_ACCUEIL} puis reprise (${reprises}/${REPRISES_MAX})...`);
      token = null;
      await revenirAccueilTdbec(page, log);
      if (!(await attendreTableauBord(page, log))) return false;
      for (let i = 0; i < 20 && !token; i++) await page.waitForTimeout(500);
      return !!token;
    };
    for (let p = 0; p < 50; p++) {
      const url = base.replace(/([?&])page=\d+/, '$1page=' + p);
      // Requete faite DANS la page (fetch du navigateur), PAS context.request : l'URSSAF a
      // recemment durci son filtrage et coupe (ECONNRESET, sans reponse HTTP) le client HTTP
      // separe de Playwright — meme User-Agent affiche, empreinte TLS differente d'un vrai
      // Chrome. Le fetch depuis la page (meme CORS que la vraie appli tdbec) passe, comme deja
      // constate pour la pagination de la messagerie dcl plus bas dans ce fichier.
      let j;
      try {
        const r = await page.evaluate(
          async ({ u, tok }) => {
            const resp = await fetch(u, { headers: { authorization: tok } });
            return { ok: resp.ok, statut: resp.status, corps: resp.ok ? await resp.json() : null };
          },
          { u: url, tok: token },
        );
        if (!r.ok) {
          if (await reprendre(p, `HTTP ${r.statut}`)) {
            p--;
            continue;
          }
          log(`⚠️ Liste interrompue page ${p + 1}/${totalPages} (HTTP ${r.statut}) — synchronisation INCOMPLETE, a relancer.`);
          rows.incomplete = true;
          break;
        }
        j = r.corps;
      } catch (e) {
        if (await reprendre(p, e.message.split('\n')[0])) {
          p--;
          continue;
        }
        log(`⚠️ Liste interrompue page ${p + 1}/${totalPages} (${e.message.split('\n')[0]}) — synchronisation INCOMPLETE, a relancer.`);
        rows.incomplete = true;
        break;
      }
      totalPages = j.totalPages ?? totalPages;
      const arr = j.listeActive || j.content || j.comptes || [];
      for (const c of arr) {
        const nom = (c.raison_sociale || c.raisonSociale || c.nom || c.libelle || '').toString().trim();
        const siret = String(c.siret || c.siren || '').replace(/\s+/g, '');
        if (nom && siret && !vus.has(siret)) {
          vus.add(siret);
          rows.push({ nom, siret });
        }
      }
      log(`Page ${p + 1}/${totalPages} : ${rows.length} client(s) cumules`);
      if (p >= totalPages - 1 || arr.length === 0) break;
    }
    log(`${rows.length} client(s) listes.`);
    return rows;
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

// Diagnostic ecrit dans le dossier du client quand la messagerie ne donne rien (0 document,
// ou messagerie non atteinte) : structure de la page, liens du dossier (webti), HTML.
// Sert a comprendre les cas particuliers (praticiens PAMC, presentation modifiee...).
async function ecrireDiagnostic(msg, cli, clientDir, log, motif) {
  try {
    const diag = { url: msg.url(), genere_le: new Date().toISOString(), contextes: [] };
    let cibleHtml = msg;
    for (const fr of [msg, ...msg.frames()]) {
      const info = await fr
        .evaluate(() => {
          const ex = (sel, attr) => {
            const e = document.querySelector(sel);
            return e ? (attr === 'html' ? e.outerHTML.slice(0, 300) : (e.getAttribute(attr) || e.href || e.textContent || '').toString().slice(0, 200)) : null;
          };
          return {
            url: location.href,
            nbApercu: document.querySelectorAll('[onclick*="apercuMsg"]').length,
            nbShowAttach: document.querySelectorAll('a[href*="showAttachement"]').length,
            nbLiensPdf: document.querySelectorAll('a[href*=".pdf"], a[href*="PDF"], a[href*="ocument"]').length,
            nbOnclick: document.querySelectorAll('[onclick]').length,
            exOnclick: ex('[onclick]', 'onclick'),
            exLienPdf: ex('a[href*=".pdf"], a[href*="ocument"], a[href*="ttach"]', 'href'),
            texteCourt: document.body ? document.body.innerText.replace(/\s+/g, ' ').trim().slice(0, 400) : '',
          };
        })
        .catch(() => null);
      if (info) {
        diag.contextes.push(info);
        if ((info.nbApercu > 0 || info.nbShowAttach > 0) && cibleHtml === msg && fr !== msg) cibleHtml = fr;
      }
    }
    // Page du dossier client (webti) : URL + onglets/liens visibles, pour
    // voir par ou atteindre les documents des praticiens PAMC.
    try {
      diag.dossier = {
        url: cli.url(),
        liens: await cli.evaluate(() =>
          [...document.querySelectorAll('a, button, [role="tab"], [role="menuitem"]')]
            .filter((e) => e.offsetParent !== null)
            .map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim())
            .filter((t) => t && t.length < 45)
            .slice(0, 80),
        ),
      };
      const htmlDossier = await cli.content().catch(() => '');
      if (htmlDossier) writeFileSync(resolve(clientDir, '_diagnostic_dossier.html'), htmlDossier, 'utf8');
    } catch (e) {
      diag.dossier = { erreur: e.message };
    }
    writeFileSync(resolve(clientDir, '_diagnostic.txt'), JSON.stringify(diag, null, 2), 'utf8');
    const html = await cibleHtml.content().catch(() => '');
    if (html) writeFileSync(resolve(clientDir, '_diagnostic_messagerie.html'), html, 'utf8');
    log(`Diagnostic (${motif}) ecrit dans ${clientDir}.`);
  } catch (e) {
    log(`(diagnostic non ecrit : ${e.message})`);
  }
}

// Une ligne « Acceder » du tableau de bord est-elle celle d'un COMPTE ? Oui si elle porte
// un identifiant : SIREN/SIRET (9 chiffres et plus, ou groupes « 123 456 789 ») ou
// identifiant de praticien (« GQ8387317… »). Les encarts de services n'en ont pas.
// Sert au seul diagnostic d'echec : la selection du compte, elle, reste inchangee.
export const ligneDeCompte = (texte) => /\d{9,}|\b\d{3} \d{3} \d{3}\b|\b[A-Z]{2}\d{7,}/.test(String(texte || ''));

// Compte affiche par la messagerie (bandeau « Nom du compte … N° de … ») : est-ce celui du client ?
//  - 'confirme'  : son numero de compte (donne par la recherche tdbec), son SIREN ou son nom y figure ;
//  - 'autre'     : numeros connus des deux cotes, et ni le numero, ni le SIREN, ni le nom ne correspondent ;
//  - 'illisible' : bandeau absent ou numero inconnu — on ne conclut rien (le nom SEUL ne suffit
//    pas a rejeter : l'URSSAF affiche parfois un autre nom que la fiche, cas reel).
export function compteAffiche(bandeau, { siret, noms = [], numeros = [] }) {
  const texte = String(bandeau || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!texte) return 'illisible';
  const chiffres = texte.replace(/\D/g, '');
  const connus = numeros.map((n) => String(n || '').replace(/\D/g, '')).filter((n) => n.length >= 8);
  const siren = String(siret || '')
    .replace(/\D/g, '')
    .slice(0, 9);
  if (connus.some((n) => chiffres.includes(n)) || (siren.length === 9 && chiffres.includes(siren))) return 'confirme';
  if (noms.some((n) => n && correspondanceNom(texte, n))) return 'confirme';
  return connus.length && chiffres.length >= 8 ? 'autre' : 'illisible';
}

// Traite UN client sur une page deja connectee (positionnee sur le tableau de bord tdbec).
// Recherche -> Acceder -> Messagerie -> telechargement des appels. Enregistre le run.
// Ne ferme PAS les onglets : c'est l'appelant qui nettoie et revient au tableau de bord.
// Au-dela de ce nombre de PDF rejetes (sans identifiant) dans UNE messagerie, ce n'est
// plus un courrier generique isole : messagerie suspecte (session collante probable).
const ISOLES_MAX = 3;
// Clic « Acceder » : duree d'un essai (duree totale : attenteClic).
const CLIC_ACCEDER_ESSAI = 3000;

export async function recupererAppelsClient(
  context,
  page,
  client,
  { baseFolder, navTimeout, log, suiviMessagerie, suiviRecherche, attenteRecherche = 8000, attenteClic = 20000, attenteLien = 20000 },
) {
  const docs = [];
  const siret = String(client.siret || '').replace(/\s+/g, '');
  const clientDir = dossierClient(client, baseFolder);
  mkdirSync(clientDir, { recursive: true });
  let finEcoute = () => {};

  try {
    // 1. Recherche (par identifiant, repli sur le nom). On ne clique JAMAIS le
    // premier « Acceder » venu : pendant que la recherche s'execute, la liste
    // affiche encore le resultat PRECEDENT (ou le portefeuille par defaut) ;
    // cliquer a l'aveugle ouvrait alors le mauvais dossier et classait ses
    // documents chez ce client (cas reel : 53 PDF d'une autre cliente chez une association).
    // Chaque bouton est valide par le texte de sa ligne : SIRET/SIREN du client,
    // ou correspondance de nom (memes regles que la quarantaine PDF).
    // Lignes « Acceder » vues a chaque recherche infructueuse : versees dans le message
    // d'echec (le journal du robot n'est pas consultable apres coup).
    const vues = [];
    // Comptes renvoyes par la recherche (nom et numero de compte) : servent a verifier que la
    // messagerie ouverte ensuite est bien celle de ce client.
    const comptesTrouves = [];
    const noterComptes = async (rep) => {
      if (!/\/api-tdbec\/v1\/comptes\?/i.test(rep.url())) return;
      const j = await rep.json().catch(() => null);
      for (const c of j?.listeActive || []) comptesTrouves.push({ siret: String(c.siret || '').replace(/\D/g, ''), nom: c.raisonSociale, numero: c.numcot });
    };
    page.on('response', noterComptes);
    finEcoute = () => page.off('response', noterComptes);
    const moi = { siret, nom: client.nom };
    // Lignes « Acceder » affichees a cet instant, et le bouton de la ligne de `cible` (null si
    // absente). Marque chaque « Acceder » visible (data-pc-acceder=index) et remonte le texte
    // de sa ligne (premier ancetre portant plus que le libelle du bouton).
    async function reperer(cible) {
      const lignes = await page
        .evaluate(() => {
          document.querySelectorAll('[data-pc-acceder]').forEach((e) => e.removeAttribute('data-pc-acceder'));
          const boutons = [...document.querySelectorAll('a, button')].filter((e) => /acc[eé]der/i.test(e.textContent || '') && e.offsetParent !== null);
          return boutons.map((b, i) => {
            b.setAttribute('data-pc-acceder', String(i));
            let row = b;
            for (let k = 0; k < 8 && row.parentElement && row.parentElement !== document.body; k++) {
              row = row.parentElement;
              if ((row.textContent || '').replace(/\s+/g, ' ').trim().length > (b.textContent || '').trim().length + 10) break;
            }
            return (row.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 500);
          });
        })
        .catch(() => []);
      // Identifiants avec lettres (praticiens PAMC : « GQ8387317...Z01 ») : la
      // comparaison se fait sur les chiffres seuls, comme la ligne affichee.
      const chiffres = String(cible.siret || '').replace(/\D/g, '');
      const siren = chiffres.length >= 9 ? chiffres.slice(0, 9) : '';
      const i = lignes.findIndex((ligne) => {
        const digits = ligne.replace(/\D/g, '');
        const parNumero = (chiffres.length >= 8 && digits.includes(chiffres)) || (siren && digits.includes(siren));
        return parNumero || (cible.nom && correspondanceNom(ligne, cible.nom));
      });
      return { lignes, bouton: i < 0 ? null : page.locator(`[data-pc-acceder="${i}"]`) };
    }
    async function rechercher(terme, cible = moi) {
      // ⚠️ DEUX champs de recherche coexistent sur la page : #search (recherche
      // EDITORIALE du site public urssaf.fr — y valider ejecte du tableau de
      // bord) et #recherche (la vraie recherche du portefeuille, appli tdbec).
      // Declenchement par la touche Entree ; PAS de clic sur « Rechercher »
      // (c'est le bouton du formulaire du site public).
      const champ = page.locator('#recherche, input.input-search').first();
      await champ.fill('');
      await champ.fill(terme);
      await champ.press('Enter').catch(() => {});
      const finAttente = Date.now() + attenteRecherche;
      let dernieresLignes = [];
      while (Date.now() < finAttente) {
        const { lignes, bouton } = await reperer(cible);
        if (bouton) return bouton;
        if (lignes.length) dernieresLignes = lignes;
        await page.waitForTimeout(400);
      }
      if (cible.temoin) return null;
      // Echec : trace de ce que la page affichait REELLEMENT (valeur du champ +
      // lignes des boutons « Acceder »), pour diagnostiquer sans acces a l'ecran.
      try {
        const valeur = await champ.inputValue().catch(() => '?');
        const apercu =
          dernieresLignes
            .slice(0, 4)
            .map((l) => `« ${l.slice(0, 100)} »`)
            .join(' | ') || '(aucune ligne avec « Acceder »)';
        log(`(diag : champ="${valeur}" ; ${dernieresLignes.length} ligne(s) affichee(s) : ${apercu})`);
        vues.push({ terme, lignes: dernieresLignes });
      } catch {
        /* diagnostic best effort */
      }
      return null;
    }
    log(`Recherche du compte ${siret}`);
    let terme = siret;
    let acceder = await rechercher(terme);
    if (!acceder && client.nom) {
      log(`Aucun resultat correspondant par identifiant — recherche par nom « ${client.nom} »`);
      terme = client.nom;
      acceder = await rechercher(terme);
    }
    if (!acceder) {
      // Distinguer les deux cas pour le diagnostic : AUCUN compte affiche (le compte n'est
      // plus dans le portefeuille tiers declarant) ou des comptes affiches mais aucun qui
      // corresponde (fiche du portail a corriger, ou presentation du site modifiee).
      // Seules les lignes portant un identifiant sont des COMPTES : sans resultat, le
      // tableau de bord affiche encore ses encarts de services (« Decouvrir toutes les
      // modalites d'utilisation… Acceder »), qui etaient comptes a tort comme des comptes
      // (« 2 compte(s) affiche(s), aucun ne correspond ») et faisaient soupconner le robot.
      const affiches = [...new Set(vues.flatMap((v) => v.lignes))];
      const comptes = affiches.filter(ligneDeCompte);
      const encarts = affiches.length - comptes.length;
      // Session URSSAF morte (~1 h apres la connexion, parfois des la premiere) : le champ de
      // recherche reste affiche mais ne renvoie plus RIEN. Des clients presents la veille
      // passaient alors pour « sortis du portefeuille », par series de trois (nuits du 21 et du
      // 22/12/2026). On cherche donc un TEMOIN, le dernier client trouve dans ce lot : s'il a
      // disparu aussi, l'appelant se reconnecte et refait ce client. Sans temoin, une page
      // entierement vide (pas meme les encarts) vaut une reconnexion, une seule fois.
      let sessionVerifiee = false;
      if (suiviRecherche) {
        const { temoin } = suiviRecherche;
        if (temoin) sessionVerifiee = !!(await rechercher(temoin.siret, { ...temoin, temoin: true }));
        const morte = temoin ? !sessionVerifiee : !affiches.length && !suiviRecherche.reconnecteSansTemoin;
        if (morte) {
          if (!temoin) suiviRecherche.reconnecteSansTemoin = true;
          log('La recherche URSSAF ne renvoie plus aucun compte : session probablement expiree — reconnexion puis reprise du client.');
          return { ok: false, bloque: true, motif: 'recherche', error: 'Session URSSAF expiree : la recherche ne renvoie plus aucun compte', docs };
        }
      }
      const detail = comptes.length
        ? `${comptes.length} compte(s) affiche(s), aucun ne correspond : ${comptes
            .slice(0, 3)
            .map((l) => `« ${l.slice(0, 90)} »`)
            .join(' | ')}`
        : `la recherche ne renvoie AUCUN compte, ni par identifiant ni par nom${encarts ? ` (${encarts} encart(s) « Acceder » du tableau de bord ignore(s))` : ''} : ` +
          'compte probablement sorti du portefeuille tiers declarant (mandat termine, compte radie, etablissement ferme ou SIRET modifie) — a verifier sur tdbec.urssaf.fr';
      const absent = new Error(`Aucun resultat correspondant a ${siret} / ${client.nom} — acces refuse pour ne pas melanger les dossiers. (${detail})`);
      absent.compteAbsent = sessionVerifiee;
      throw absent;
    }
    if (suiviRecherche) suiviRecherche.temoin = { siret, nom: client.nom };

    // 2. Acceder au dossier client (webti). PAS de networkidle (requetes continues
    // sur ces pages -> il expirait systematiquement en timeout) : on attend
    // directement le lien « Messagerie », seul signal utile.
    // Le dossier s'ouvre dans le MEME onglet (constate le 26/12/2026) ou dans un nouveau :
    // attendre d'abord un nouvel onglet coutait 12 s a chaque client. On continue des que le
    // lien est visible HORS du tableau de bord. Les delais maximums sont inchanges : 12 s pour
    // quitter le tableau de bord (navTimeout si le dossier est en cours de chargement), puis
    // 20 s pour le lien.
    const hote = (u) => {
      try {
        return new URL(u).host;
      } catch {
        return '';
      }
    };
    const hoteTableau = hote(page.url());
    let ongletDossier = null;
    const noterOnglet = (p) => (ongletDossier ??= p);
    page.once('popup', noterOnglet);
    let navigation = false; // le dossier commence a se charger dans cet onglet
    const noterNavigation = (r) => {
      if (r.isNavigationRequest() && r.frame() === page.mainFrame() && hote(r.url()) !== hoteTableau) navigation = true;
    };
    page.on('request', noterNavigation);
    finEcoute = () => {
      page.off('response', noterComptes);
      page.off('request', noterNavigation);
    };

    // Messagerie NON ATTEINTE : ce n'est pas « aucun document ». Cas reel (nuits du 22/11 et
    // du 02/12/2026) : des dizaines de clients qui ont d'habitude 6 a 53 pieces jointes
    // notes « Aucun document disponible », en SUCCES, apres ~2 min 10 d'attentes (lien
    // absent 20 s, clic 60 s, onglet 15 s, messages 20 s) : documents jamais verifies.
    // Desormais : abandon immediat, diagnostic ecrit, et l'appelant reprend le client
    // (retour sur tdbec) ; s'il echoue encore, il est enregistre en ECHEC.
    const messagerieNonAtteinte = async (raison, pageMsg) => {
      // Un onglet renvoye vers l'authentification (ou le site public) : c'est une
      // deconnexion, traitee comme telle (reprises habituelles).
      if (contexteBloque(context, page)) {
        log(`Deconnexion URSSAF a l’ouverture du dossier (${raison}) — reprise a prevoir.`);
        return { ok: false, bloque: true, error: 'Deconnexion URSSAF pendant la recuperation', docs };
      }
      await ecrireDiagnostic(pageMsg, ongletDossier || page, clientDir, log, 'messagerie non atteinte');
      log(`Messagerie non atteinte (${raison}) — reprise a prevoir.`);
      return { ok: false, bloque: true, motif: 'messagerie', error: `Messagerie URSSAF non atteinte (${raison})`, docs };
    };
    // Le tableau de bord redessine sa liste apres la recherche : le bouton repere disparait
    // et l'attendre ne sert a rien (60 s perdues puis echec, 25 et 27/12/2026). A chaque essai
    // manque, on RETROUVE donc la ligne de ce client (jamais « le meme rang » : la ligne a pu
    // changer), en refaisant la recherche si elle n'est plus affichee. Au bout du delai,
    // reprise habituelle depuis l'accueil. noWaitAfter : un clic parti n'est jamais refait
    // parce que la page suivante est lente.
    const finClic = Date.now() + attenteClic;
    for (;;) {
      const clique = await acceder
        ?.click({ timeout: CLIC_ACCEDER_ESSAI, noWaitAfter: true })
        .then(() => true)
        .catch(() => false);
      if (clique || navigation || ongletDossier) break;
      if (Date.now() >= finClic) {
        page.off('popup', noterOnglet);
        return await messagerieNonAtteinte('bouton « Acceder » instable', page);
      }
      log('Liste redessinee pendant le clic « Acceder » — ligne du client recherchee a nouveau.');
      acceder = (await reperer(moi)).bouton || (await rechercher(terme));
    }
    const lienMessagerie = (p) => p.locator('a:visible, button:visible', { hasText: 'Messagerie' }).first();
    const debutOuverture = Date.now();
    let finLien = 0;
    let lienVisible = false;
    while (!lienVisible) {
      const ouvert = !!ongletDossier || hote(page.url()) !== hoteTableau;
      if (!finLien && (ouvert || Date.now() >= debutOuverture + (navigation ? navTimeout : 12000))) finLien = Date.now() + attenteLien;
      if (finLien) {
        lienVisible = await lienMessagerie(ongletDossier || page)
          .isVisible()
          .catch(() => false);
        if (!lienVisible && Date.now() >= finLien) break;
      }
      if (!lienVisible) await page.waitForTimeout(100);
    }
    page.off('popup', noterOnglet);
    const cli = ongletDossier || page;
    await cli.waitForLoadState('domcontentloaded').catch(() => {});
    await fermerCookies(cli);
    const lienMsg = lienMessagerie(cli);
    log('Acces au dossier client.');

    if (!lienVisible) return await messagerieNonAtteinte('lien « Messagerie » absent du dossier', cli);

    // 3. Messagerie : s'ouvre dans un nouvel onglet via une redirection a token
    // (RedirectionFromTeledep.action -> Rico.action). La reference du popup est parfois
    // ephemere -> on SONDE les onglets ouverts jusqu'a trouver celui de la messagerie
    // (dcl.urssaf.fr / Rico.action), sans recharger (ce qui casserait la page a token)
    // et sans networkidle (la messagerie a des requetes continues).
    const popup2P = cli.waitForEvent('popup', { timeout: 12000 }).catch(() => null);
    log('Ouverture de la messagerie...');
    await lienMsg.click({ timeout: 10000 }).catch(() => {});
    let popupResolu = null;
    popup2P.then((p) => (popupResolu = p)).catch(() => {});
    const estMessagerie = (p) => p && !p.isClosed() && /dcl\.urssaf\.fr\/messagerie|Rico\.action/.test(p.url());
    let msg = null;
    const finRecherche = Date.now() + 15000;
    while (!msg && Date.now() < finRecherche) {
      if (estMessagerie(popupResolu)) msg = popupResolu;
      else msg = context.pages().find(estMessagerie) || null;
      if (!msg) await cli.waitForTimeout(300);
    }
    if (!msg) msg = popupResolu && !popupResolu.isClosed() ? popupResolu : cli;
    await msg.waitForLoadState('domcontentloaded').catch(() => {});
    // On attend les messages (apercuMsg) OU les pieces jointes (showAttachement) : 20 s sur
    // la messagerie ou un onglet qui vient de s'ouvrir (redirection lente) ; 3 s seulement
    // quand le clic n'a rien ouvert (page du dossier), au cas ou elle afficherait la liste.
    // Messagerie VIDE : le site affiche « Vous n'avez aucun echange ». Ce texte est aussi
    // present pendant le chargement ET sous une liste remplie : on ne conclut que si la page est
    // chargee, l'indicateur de chargement masque, le texte visible et aucun message present, le
    // tout pendant 500 ms de suite. Sinon, l'attente maximale reste la meme.
    const etatMsg = await msg
      .waitForFunction(
        () => {
          if (document.querySelectorAll('[onclick*="apercuMsg"], a[href*="showAttachement"]').length > 0) return 'messages';
          const visible = (sel) => [...document.querySelectorAll(sel)].some((e) => e.getClientRects().length > 0);
          const vide =
            document.readyState === 'complete' &&
            !visible('#waiterSpinner, .loadingMessagePanel') &&
            [...document.querySelectorAll('.chargementPasDeMessage, .chargementPasDeMessageXS')].some(
              (e) => e.getClientRects().length > 0 && /aucun [ée]change/i.test(e.textContent || ''),
            );
          if (!vide) window.__pcVideDepuis = 0;
          else if (!window.__pcVideDepuis) window.__pcVideDepuis = Date.now();
          return vide && Date.now() - window.__pcVideDepuis >= 500 ? 'vide' : false;
        },
        null,
        { timeout: estMessagerie(msg) || msg !== cli ? 20000 : 3000, polling: 100 },
      )
      .then((h) => h.jsonValue())
      .catch(() => null);
    const pretMsg = !!etatMsg;
    if (!pretMsg && !estMessagerie(msg)) return await messagerieNonAtteinte(`aucun onglet de messagerie ouvert, page ${msg.url().split('?')[0]}`, msg);
    if (!pretMsg) log('Avertissement : liste des messages non detectee.');
    if (etatMsg === 'vide') log('Messagerie vide (« aucun echange »).');

    // Le compte affiche doit etre celui du client : sinon, session restee sur un autre dossier.
    // Rien n'est telecharge, l'appelant se reconnecte et refait ce client.
    const bandeau = await msg
      .evaluate(
        () =>
          ((document.body?.innerText || '').replace(/\s+/g, ' ').match(/Nom du compte (.{0,330}?)(?:S[ée]lectionner un compte|Messagerie|$)/) || [])[1] || '',
      )
      .catch(() => '');
    const chiffresSiret = siret.replace(/\D/g, '');
    const siens = comptesTrouves.filter(
      (c) => chiffresSiret.length >= 8 && c.siret && (c.siret === chiffresSiret || c.siret.slice(0, 9) === chiffresSiret.slice(0, 9)),
    );
    const compte = compteAffiche(bandeau, { siret, noms: [client.nom, ...siens.map((c) => c.nom)], numeros: siens.map((c) => c.numero) });
    if (compte === 'autre') {
      const msgErr = "La messagerie ouverte est celle d'un AUTRE compte (nom et numero differents) — aucun telechargement, reconnexion necessaire.";
      addRunSafe(client.id, { statut: 'echec', message: msgErr, nb_docs: 0 });
      log(`ERREUR : ${msgErr}`);
      return { ok: false, error: msgErr, docs, sessionSuspecte: true };
    }
    if (compte === 'illisible') log('(compte affiche par la messagerie non verifiable — controle par le contenu des PDF)');

    // 4. Tous les documents de la messagerie -> PDF.
    // Les liens de pieces jointes (showAttachement.action) sont DEJA presents
    // dans la liste des messages : on les recupere directement, sans ouvrir
    // chaque message (apercuMsg soumet un formulaire et recharge la page).
    // On lit le DOM affiche + la pagination RicoFil.action.
    const { liste: docsTrouves, incomplet: listeIncomplete } = await msg.evaluate(async (anneeMin) => {
      // Extrait, par message, {href, eid, objet, date}. Chaque message est un
      // bloc « div.row.urssaf-message » porteur de l'onclick apercuMsg, contenant
      // l'objet (.col-lg-5 / .col-md-6), la date (.urssaf_date_echange) et le
      // lien de la piece jointe (a[href*=showAttachement]).
      function texte(el) {
        return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
      }
      function extraire(racine) {
        // 1. Liens de pieces jointes groupes par EVENTID (resout l'association
        //    objet/date <-> document de facon fiable).
        const liensParId = {};
        for (const a of racine.querySelectorAll('a[href*="showAttachement"]')) {
          let href = a.getAttribute('href') || a.href || '';
          if (!href) continue;
          if (!/^https?:/i.test(href)) href = href.startsWith('/') ? location.origin + href : location.origin + '/messagerie/' + href;
          const id = (href.match(/[?&]EVENTID=([^&]+)/i) || href.match(/[?&]COURRIERID=([^&]+)/i) || [])[1] || '';
          (liensParId[id] = liensParId[id] || []).push(href);
        }
        // 2. Messages : objet + date, associes a leurs liens par identifiant.
        const items = [];
        for (const el of racine.querySelectorAll('[onclick*="apercuMsg"]')) {
          const m = (el.getAttribute('onclick') || '').match(/apercuMsg\('?(\d+)'?\)/);
          if (!m) continue;
          const eid = m[1];
          const hrefs = liensParId[eid];
          if (!hrefs || !hrefs.length) continue; // message sans piece jointe -> ignore
          const objet = texte(el.querySelector('.col-lg-5') || el.querySelector('.col-md-6'));
          const date = texte(el.querySelector('.urssaf_date_echange'));
          for (const href of hrefs) items.push({ href, eid, objet, date });
        }
        return items;
      }

      // Cle d'une piece jointe : son DOCUMENTID. Le lien, lui, porte un horodatage : la meme
      // piece vue deux fois avait deux liens differents et etait comptee deux fois.
      const cle = (href) => (href.match(/[?&]DOCUMENTID=([^&]+)/i) || [])[1] || href.replace(/([?&])(pageEnCours|timestamp)=[^&]*/gi, '$1');
      const vus = new Set();
      const out = [];
      const ajouter = (liste) => {
        const nouvelles = [];
        for (const it of liste) {
          const c = cle(it.href);
          if (vus.has(c)) continue;
          vus.add(c);
          out.push({ ...it, cle: c });
          nouvelles.push(it);
        }
        return nouvelles;
      };
      const messagesVus = new Set();
      const noterMessages = (racine) => {
        const avant = messagesVus.size;
        for (const el of racine.querySelectorAll('[onclick*="apercuMsg"]')) messagesVus.add(el.getAttribute('onclick'));
        return messagesVus.size - avant;
      };
      // Annee « 20xx » d'une date affichee (null si illisible) ; liste triee du plus recent au plus ancien ?
      const annee = (d) => Number((d.match(/\b(20\d{2})\b/) || [])[1]) || null;
      const jour = (d) => (d.match(/(\d{2})\/(\d{2})\/(\d{4})/) || []).slice(1).reverse().join('');
      const decroissante = () => out.every((it, i) => jour(it.date) && (!i || jour(out[i - 1].date) >= jour(it.date)));

      ajouter(extraire(document)); // a) DOM affiche (= page 1)
      const nbAffiches = noterMessages(document);

      // b) pagination SEQUENTIELLE (RicoFil garde un etat de session cote serveur :
      // des requetes paralleles se perturbent -> pages incoherentes, documents rates).
      // Une page illisible (erreur reseau, HTTP non OK, redirection hors messagerie)
      // est retentee une fois ; si elle reste illisible, ou si le plafond de pages est
      // atteint alors qu'il en reste, la liste est declaree INCOMPLETE (jamais un faux
      // « fin de liste » silencieux).
      // CHAQUE page porte TOUS les messages, mais les pieces jointes de 6 d'entre eux seulement
      // (constate le 26/12/2026). Chercher des MESSAGES nouveaux arretait donc toujours la
      // lecture a la page 3, soit 18 pieces. On cherche des PIECES nouvelles, au moins jusqu'au
      // nombre de pages attendu (des messages peuvent ne porter aucune piece). Au-dela, une page
      // sans aucune piece = fin ; une page REPETEE doit l'etre deux fois de suite, la pagination
      // ayant deja rendu des pages incoherentes.
      const PAGES_MAX = 30;
      const MESSAGES_PAR_PAGE = 6;
      let sansNouveau = 0;
      let incomplet = null;
      for (let p = nbAffiches ? 2 : 1; p <= PAGES_MAX; p++) {
        let html = null;
        let cause = '';
        for (let essai = 0; essai < 2 && html === null; essai++) {
          try {
            const r = await fetch(`/messagerie/RicoFil.action?pageEnCours=${p}&timestamp=${Date.now()}`, { credentials: 'include' });
            if (!r.ok) cause = `HTTP ${r.status}`;
            else if (r.redirected && !/\/messagerie\//.test(new URL(r.url).pathname)) cause = 'redirigee hors de la messagerie';
            else html = await r.text();
          } catch (e) {
            cause = e.message || 'erreur reseau';
          }
        }
        if (html === null) {
          incomplet = `page ${p} de la liste illisible (${cause})`;
          break;
        }
        if (!html || !/apercuMsg|showAttachement/i.test(html)) break;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const pieces = extraire(doc);
        const nouvelles = ajouter(pieces);
        const nouveaux = nouvelles.length + noterMessages(doc);
        if (!/apercuMsg/i.test(html)) break;
        // (Chaque message figure deux fois, la version mobile sans date : on regarde les pieces
        // retenues, pas tous les liens.) Page entierement anterieure a la periode, liste bien triee : la suite est
        // plus ancienne encore, elle serait ignoree de toute facon.
        if (nouvelles.length && nouvelles.every((it) => annee(it.date) && annee(it.date) < anneeMin) && decroissante()) break;
        sansNouveau = nouveaux ? 0 : sansNouveau + 1;
        const attendues = Math.ceil(messagesVus.size / MESSAGES_PAR_PAGE);
        if (!nouveaux && p > attendues && (!pieces.length || sansNouveau >= 2)) break;
        if (p === PAGES_MAX) incomplet = `plafond de ${PAGES_MAX} pages atteint (des messages plus anciens peuvent manquer)`;
      }

      return { liste: out, incomplet };
    }, anneeMinimale());

    log(`${docsTrouves.length} document(s) detecte(s) dans la messagerie.`);
    if (listeIncomplete) log(`⚠️ Liste des messages INCOMPLETE : ${listeIncomplete} — documents manquants possibles, reverifie au prochain passage.`);

    // Session dcl COLLANTE : la redirection a jeton vers la messagerie echoue
    // parfois silencieusement et la page affiche la messagerie du client
    // PRECEDENT (cas reel : les memes 22 pieces jointes telechargees pour des
    // dizaines de clients d'affilee). Une liste de pieces jointes strictement
    // identique a celle du client precedent est le signal le plus fiable : on
    // ne telecharge RIEN et on demande a l'appelant de se reconnecter.
    // (Compte verifie : la liste est bien la sienne, meme si le portail a deux fiches pour lui.)
    if (suiviMessagerie && docsTrouves.length) {
      const empreinte = docsTrouves
        .map((d) => d.cle)
        .sort()
        .join('|');
      if (compte !== 'confirme' && empreinte === suiviMessagerie.empreinte) {
        const msgErr = 'Messagerie identique a celle du client precedent (session URSSAF collante) — aucun telechargement, reconnexion necessaire.';
        addRunSafe(client.id, { statut: 'echec', message: msgErr, nb_docs: 0 });
        log(`ERREUR : ${msgErr}`);
        return { ok: false, error: msgErr, docs, sessionSuspecte: true };
      }
      suiviMessagerie.empreinte = empreinte;
    }

    // Diagnostic : si 0 document, on dump la structure de la messagerie pour
    // comprendre les cas particuliers (praticiens PAMC : infirmiers, osteo...).
    if (docsTrouves.length === 0) await ecrireDiagnostic(msg, cli, clientDir, log, '0 doc');

    let existants = 0;
    const quarantaines = []; // PDF d'un AUTRE compte : messagerie suspecte
    const isoles = []; // courriers sans identifiant de ce client (generiques) : quarantaine seule
    let dejaQuarantaine = 0;
    let nonVerifiables = 0;
    let deconnecte = false;
    const utilises = new Set();
    // Documents de ce client deja en quarantaine : on ne les retelecharge pas chaque nuit.
    const enQuarantaine = eventidsEnQuarantaine('urssaf', client.id);
    // Index du portefeuille (identifiant -> client), construit au premier PDF rejete.
    let index = null;
    const indexPortefeuille = () => (index ??= indexerPortefeuille(listClients()));
    for (const { href, eid, objet, date } of docsTrouves) {
      // Cle unique du document : DOCUMENTID si present, sinon EVENTID, sinon le lien.
      const docId = (href.match(/[?&]DOCUMENTID=([^&]+)/i) || [])[1] || eid || href;
      // Nom : « AAAA-MM-JJ Objet » (date en premier, comme l'URSSAF).
      const nomBase = [dateIso(date), objet || 'Document URSSAF'].filter(Boolean).join(' ');
      const libelleDoc = [date, objet].filter(Boolean).join(' — ').slice(0, 200) || 'Document URSSAF';
      if (!dansPeriode(date)) continue; // anterieur aux 3 dernieres annees
      try {
        // Economie : deja recupere ? (cle = identifiant unique du document)
        const deja = getDocumentByEventid(client.id, docId);
        if (deja && deja.fichier && existsSync(deja.fichier)) {
          existants++;
          log(`Deja present : ${deja.fichier.split(/[\\/]/).pop()} (ignore)`);
          continue;
        }
        if (enQuarantaine.has(String(docId))) {
          dejaQuarantaine++;
          log(`Deja en quarantaine : ${libelleDoc} (ignore — a traiter dans l’onglet Quarantaine)`);
          continue;
        }
        // Nom de fichier lisible, unique dans le dossier.
        let dest = resolve(clientDir, nomFichierDoc(nomBase));
        if (utilises.has(dest.toLowerCase()) || existsSync(dest)) {
          const base = nomFichierDoc(nomBase).replace(/\.pdf$/i, '');
          let i = 2;
          do {
            dest = resolve(clientDir, `${base} (${i++}).pdf`);
          } while ((utilises.has(dest.toLowerCase()) || existsSync(dest)) && i < 100);
        }
        utilises.add(dest.toLowerCase());

        const resp = await msg.request.get(href, { timeout: navTimeout });
        // « Deconnexion » URSSAF en plein telechargement : la requete est redirigee vers
        // l'authentification (l'onglet, lui, ne bouge pas). Les documents suivants
        // echoueraient tous : on arrete et on fait reprendre ce client.
        if (surDemandeAuthentification(resp.url())) {
          deconnecte = true;
          break;
        }
        if (!resp.ok()) throw new Error(`HTTP ${resp.status()}`);
        const buf = await resp.body();
        if (buf.length < 100 || buf.subarray(0, 4).toString() !== '%PDF') throw new Error('reponse non-PDF');
        writeFileSync(dest, buf);
        // Verification d'appartenance : le PDF doit mentionner le SIRET/SIREN ou le nom.
        const verif = await verifierEtClasser({ fichier: dest, source: 'urssaf', client, meta: { libelle: libelleDoc, eventid: docId } });
        if (verif.verdict === 'quarantaine') {
          // Un PDF d'un AUTRE client du portefeuille (son identifiant ET son nom dedans) =
          // toute la messagerie est suspecte (session dcl restee sur un autre dossier cote
          // URSSAF) : on n'insiste pas, les documents suivants viendraient de la meme
          // messagerie. Un courrier GENERIQUE (aucun identifiant, ni de ce client ni d'un
          // autre) n'est pas un signe de session collante : il part seul en quarantaine.
          // Le traiter comme tel faisait reconnecter, retenter puis rejeter le client
          // chaque nuit, sans jamais recuperer ses documents suivants (cas reel).
          const proprio = await analyserEntree({ chemin: verif.fichier, source: 'urssaf', client, index: indexPortefeuille() }).catch(() => ({
            verdict: 'erreur',
          }));
          if (proprio.verdict === 'autre' || isoles.length + 1 >= ISOLES_MAX) {
            quarantaines.push(proprio.verdict === 'autre' ? `${verif.raison} (${proprio.motif})` : verif.raison);
            log(
              `⚠️ QUARANTAINE : ${verif.raison}${proprio.verdict === 'autre' ? ` — ${proprio.motif}` : ` — ${ISOLES_MAX} PDF rejetes dans cette messagerie`}`,
            );
            log('Telechargements interrompus pour ce client — messagerie d’un autre compte.');
            break;
          }
          isoles.push(verif.raison);
          log(`⚠️ QUARANTAINE (courrier sans identifiant de ce client, isole) : ${verif.raison} — a verifier ; il ne sera plus retelecharge.`);
          continue;
        }
        if (verif.verdict === 'non_verifiable') nonVerifiables++;
        try {
          addDocument(client.id, { libelle: libelleDoc, fichier: dest, eventid: docId });
        } catch (e) {
          log(`(doc non enregistre: ${e.message})`);
        }
        docs.push({ libelle: libelleDoc, fichier: dest });
        log(`OK : ${dest.split(/[\\/]/).pop()} (${Math.round(buf.length / 1024)} Ko)`);
      } catch (e) {
        log(`Echec document ${eid || docId} : ${e.message}`);
      }
    }

    const total = docsTrouves.length;
    // Telechargements rediriges vers l'authentification, ou messagerie vide parce que
    // l'URSSAF a « deconnecte » un onglet : ce n'est ni un succes ni un vrai « aucun
    // document ». Pas de run enregistre, l'appelant revient sur tdbec/accueil et
    // recommence ce client (les documents deja recus sont reconnus, pas de doublon).
    if (deconnecte || (total === 0 && contexteBloque(context, page))) {
      log('Deconnexion URSSAF pendant la recuperation (page d’authentification) — reprise a prevoir.');
      return { ok: false, bloque: true, error: 'Deconnexion URSSAF pendant la recuperation', docs };
    }
    let message;
    if (total === 0) {
      log('Aucun document (piece jointe) dans la messagerie de ce client.');
      message = 'Aucun document disponible';
    } else message = `${docs.length} nouveau(x) document(s), ${existants} deja present(s) sur ${total} piece(s) jointe(s)`;
    if (listeIncomplete) message = `⚠️ Liste des messages incomplete (${listeIncomplete}) — documents possiblement manquants. ${message}`;
    if (nonVerifiables > 0) message += ` (${nonVerifiables} non verifiable(s) : PDF sans texte)`;
    if (dejaQuarantaine > 0) message += ` (${dejaQuarantaine} deja en quarantaine, ignore(s))`;
    if (isoles.length > 0 && quarantaines.length === 0)
      message = `⚠️ ${isoles.length} courrier(s) sans identifiant du client mis en quarantaine (a verifier) — ${isoles.join(' ; ').slice(0, 300)}. ${message}`;
    if (quarantaines.length > 0) message = `⚠️ ${quarantaines.length} PDF mis en quarantaine — ${quarantaines.join(' ; ').slice(0, 300)}. ${message}`;
    addRunSafe(client.id, { statut: quarantaines.length > 0 ? 'echec' : 'succes', message, nb_docs: docs.length });
    log(`Termine : ${docs.length} nouveau(x), ${existants} deja present(s) sur ${total} document(s).`);
    // Des PDF d'un AUTRE compte mis en quarantaine = messagerie/session suspecte :
    // l'appelant (scrapeAll) purge les cookies, se reconnecte et retente une fois.
    if (quarantaines.length > 0) return { ok: false, error: message, docs, sessionSuspecte: true };
    return { ok: true, docs };
  } catch (err) {
    // Echec cause par une « deconnexion » URSSAF (un onglet sur la page d'authentification,
    // ou l'onglet principal renvoye vers le site public — cas reel : recherche bloquee 60 s
    // puis client en echec) : pas de run enregistre, l'appelant revient sur tdbec/accueil
    // (reconnexion si besoin) et recommence ce client.
    if (contexteBloque(context, page)) {
      log(`Deconnexion URSSAF pendant la recuperation (${err.message.split('\n')[0]}) — reprise a prevoir.`);
      return { ok: false, bloque: true, error: err.message, docs };
    }
    const shot = resolve(clientDir, `_debug_${Date.now()}.png`);
    await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    addRunSafe(client.id, { statut: err.kind === 'mdp' ? 'echec_mdp' : 'echec', message: err.message, nb_docs: docs.length });
    log(`ERREUR : ${err.message}`);
    return { ok: false, error: err.message, docs, absent: !!err.compteAbsent };
  } finally {
    finEcoute();
  }
}

// Deconnexion PROPRE de la messagerie dcl : detruit la session « dossier courant »
// cote URSSAF. Sans ca, une session fantome survit (~1 h et plus si des acces la
// rafraichissent) et ressert le MAUVAIS dossier aux clients suivants, meme apres
// une reconnexion complete du compte cabinet (constate en reel). Best effort.
async function deconnecterMessagerie(context, log) {
  for (const p of context.pages()) {
    if (p.isClosed() || !/dcl\.urssaf\.fr/.test(p.url())) continue;
    const fait = await p
      .evaluate(() => {
        const el = [...document.querySelectorAll('a, button, [onclick]')].find((e) =>
          /d[ée]connexion|se d[ée]connecter|quitter/i.test(`${e.textContent || ''} ${e.getAttribute('href') || ''} ${e.getAttribute('onclick') || ''}`),
        );
        if (el) {
          el.click();
          return true;
        }
        return false;
      })
      .catch(() => false);
    if (fait) {
      log?.('Deconnexion de la messagerie (fermeture de la session dossier cote URSSAF)...');
      await p.waitForTimeout(1500);
    }
  }
}

// Nombre de reprises d'un client apres une « deconnexion » URSSAF.
const REPRISES_MAX = 2;
// Messagerie non atteinte : UNE reprise (un nouvel essai coute ~30 s). Si elle echoue
// encore, le client est en echec et sera retente au prochain passage ; trois echecs de
// suite declenchent la reconnexion du compte cabinet (scrapeAll).
const REPRISES_MESSAGERIE = 1;
// Recherche muette : UNE reprise, apres reconnexion du compte cabinet.
const REPRISES_RECHERCHE = 1;

// Recupere UN client ; si l'URSSAF « deconnecte » le navigateur en cours de route (page
// d'authentification) ou si la messagerie n'est pas atteinte, ferme les onglets
// secondaires, revient sur tdbec/accueil et recommence ce client depuis le debut. Si le
// tableau de bord reste inaccessible, ou a la deuxieme deconnexion, le compte cabinet est
// reconnecte (`reconnecter`).
// Seule l'issue finale est enregistree.
export async function recupererAvecReprise(context, page, client, opts, reconnecter) {
  const { log, suiviMessagerie } = opts;
  // Empreinte de la messagerie du client PRECEDENT : une tentative interrompue a pu
  // memoriser celle de CE client, qui serait prise a tort pour une session collante.
  const empreinteAvant = suiviMessagerie?.empreinte ?? null;
  const recus = []; // documents recus lors des tentatives interrompues
  for (let reprise = 0; ; reprise++) {
    const r = await recupererAppelsClient(context, page, client, opts);
    if (!r.bloque) return recus.length ? { ...r, docs: [...recus, ...(r.docs || [])] } : r;
    recus.push(...(r.docs || []));
    if (suiviMessagerie) suiviMessagerie.empreinte = empreinteAvant;
    const max = r.motif === 'messagerie' ? REPRISES_MESSAGERIE : r.motif === 'recherche' ? REPRISES_RECHERCHE : REPRISES_MAX;
    if (reprise >= max) {
      const message =
        r.motif === 'messagerie'
          ? `${r.error} a chaque tentative (${reprise + 1} essais) — documents NON verifies, nouvel essai au prochain passage.`
          : r.motif === 'recherche'
            ? `${r.error}, meme apres reconnexion — client NON verifie, nouvel essai au prochain passage.`
            : `Deconnexion URSSAF a chaque tentative (${reprise + 1} essais) — client incomplet, a relancer plus tard.`;
      addRunSafe(client.id, { statut: 'echec', message, nb_docs: recus.length });
      log(`ERREUR : ${message}`);
      return { ok: false, error: message, docs: recus };
    }
    log(`Retour sur ${TDBEC_ACCUEIL} puis reprise du client (${reprise + 1}/${max})...`);
    for (const p of context.pages()) if (p !== page) await p.close().catch(() => {});
    // Recherche muette : le tableau de bord s'affiche encore, seule une vraie reconnexion aide.
    // De meme a la DEUXIEME deconnexion d'un client : revenir sur l'accueil suffit pour une
    // coupure passagere, pas quand la session a expire (~67 min apres la connexion, tournees des
    // 27 et 28/12/2026 : accueil et recherche repondent, chaque dossier redemande une
    // authentification ; trois clients de suite en echec avant la reconnexion).
    let pret = false;
    const sessionExpiree = !r.motif && reprise >= 1;
    if (sessionExpiree) log('Deuxieme deconnexion de suite : session probablement expiree — reconnexion du compte cabinet...');
    if (r.motif !== 'recherche' && !sessionExpiree) {
      await revenirAccueilTdbec(page, log);
      pret = await attendreTableauBord(page, log);
      if (!pret) log('Tableau de bord toujours inaccessible — reconnexion du compte cabinet...');
    }
    if (!pret) {
      await context.clearCookies().catch(() => {});
      try {
        await reconnecter();
      } catch (e) {
        const message = `Deconnexion URSSAF, reconnexion impossible : ${e.message}`;
        addRunSafe(client.id, { statut: 'echec', message, nb_docs: recus.length });
        log(`ERREUR : ${message}`);
        return { ok: false, error: message, docs: recus };
      }
    }
  }
}

// Ferme les onglets secondaires (webti/dcl) et revient au tableau de bord pour le client suivant.
async function retourTableauBord(context, page, navTimeout) {
  for (const p of context.pages()) {
    if (p !== page) await p.close().catch(() => {});
  }
  await page.goto(TDBEC_ACCUEIL, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await passerActualites(page);
  // Attend le champ de recherche, avec rafraichissement si la page reste bloquee.
  await attendreTableauBord(page);
}

// La session cabinet URSSAF expire apres ~1h. On la considere vivante si on est
// bien sur tdbec avec le champ de recherche visible ; sinon il faut se reconnecter
// (sans quoi toutes les recherches suivantes echouent en « Aucun client trouve »).
async function sessionVivante(page) {
  if (!/tdbec\.urssaf\.fr/.test(page.url())) return false;
  const champ = page.locator('#recherche, input.input-search').first();
  return await champ.isVisible().catch(() => false);
}

/**
 * Recupere les appels de cotisations d'UN client (connexion dediee).
 * @param {{id:number, nom:string, siret:string, dossier?:string}} client
 * @param {{onLog?:(m:string)=>void, baseFolder?:string, cabinet?:{login:string,password:string}}} [opts]
 */
export async function scrapeClient(client, opts = {}) {
  const log = (m) => {
    const line = `[${client.nom}] ${m}`;
    console.log(line);
    opts.onLog?.(line);
  };
  // Visible par defaut (sur serveur : ecran :99 -> noVNC). HEADLESS=true pour forcer l'invisible.
  const headless = String(process.env.HEADLESS ?? 'false').toLowerCase() === 'true';
  const navTimeout = Number(process.env.NAV_TIMEOUT ?? 45000);
  const cabinet = opts.cabinet;
  if (!cabinet?.login || !cabinet?.password) {
    addRunSafe(client.id, { statut: 'echec', message: 'Compte cabinet URSSAF non configure (Reglages).', nb_docs: 0 });
    return { ok: false, error: 'Compte cabinet URSSAF manquant. Renseigne-le dans les reglages.' };
  }
  const browser = await chromium.launch({ headless, args: launchArgs() });
  const context = await browser.newContext({ acceptDownloads: true, userAgent: UA, viewport: { width: 1600, height: 1000 }, locale: 'fr-FR' });
  const page = await context.newPage();
  page.setDefaultTimeout(navTimeout);
  try {
    await connecterCabinet(page, cabinet, navTimeout, log);
    await page.waitForTimeout(200);
    return await recupererAvecReprise(context, page, client, { baseFolder: opts.baseFolder, navTimeout, log, suiviRecherche: {} }, () =>
      connecterCabinet(page, cabinet, navTimeout, log),
    );
  } catch (err) {
    addRunSafe(client.id, { statut: err.kind === 'mdp' ? 'echec_mdp' : 'echec', message: err.message, nb_docs: 0 });
    log(`ERREUR : ${err.message}`);
    return { ok: false, error: err.message, docs: [] };
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

/**
 * Recupere les appels de cotisations de TOUS les clients sur UNE SEULE session cabinet.
 * @param {Array<{id:number,nom:string,siret:string,dossier?:string}>} clients
 * @param {{onLog?:(m:string)=>void, baseFolder?:string, cabinet?:{login:string,password:string}, shouldStop?:()=>boolean}} [opts]
 */
export async function scrapeAll(clients, opts = {}) {
  const log = (m) => {
    const line = `[lot] ${m}`;
    console.log(line);
    opts.onLog?.(line);
  };
  // Visible par defaut (sur serveur : ecran :99 -> noVNC). HEADLESS=true pour forcer l'invisible.
  const headless = String(process.env.HEADLESS ?? 'false').toLowerCase() === 'true';
  const navTimeout = Number(process.env.NAV_TIMEOUT ?? 45000);
  const cabinet = opts.cabinet;
  const resume = { total: clients.length, traites: 0, avecDocs: 0, docs: 0, echecs: 0 };
  if (!cabinet?.login || !cabinet?.password) return { ok: false, error: 'Compte cabinet URSSAF manquant.', resume };

  const browser = await chromium.launch({ headless, args: launchArgs() });
  const context = await browser.newContext({ acceptDownloads: true, userAgent: UA, viewport: { width: 1600, height: 1000 }, locale: 'fr-FR' });
  const page = await context.newPage();
  page.setDefaultTimeout(navTimeout);

  try {
    await connecterCabinet(page, cabinet, navTimeout, log);
    log(`Traitement de ${clients.length} client(s) sur une seule session...`);
    await page.waitForTimeout(200);

    let echecsConsecutifs = 0;
    // Detection de la session dcl collante (messagerie d'un autre dossier) :
    // empreinte des pieces jointes partagee entre clients + un seul re-essai chacun.
    // Le collage est COTE URSSAF (dossier courant memorise par compte cabinet,
    // survit a une reconnexion complete — constate en reel) : si deux clients l'ont
    // subi malgre leur nouvelle tentative, insister ne sert a rien -> arret du lot.
    const suiviMessagerie = { empreinte: null };
    const suiviRecherche = {}; // dernier client trouve : temoin d'une session vivante
    const clientsRetentes = new Set();
    let collagesDefinitifs = 0;
    for (let i = 0; i < clients.length; i++) {
      if (opts.shouldStop && opts.shouldStop()) {
        log('Arret demande, fin du lot.');
        break;
      }
      const client = clients[i];
      const clog = (m) => {
        const line = `[${client.nom}] ${m}`;
        console.log(line);
        opts.onLog?.(line);
      };

      // Avant chaque client : si la session a expire (ou apres une serie d'echecs),
      // on se reconnecte au compte cabinet pour ne pas rater tout le reste du lot.
      if (!(await sessionVivante(page)) || echecsConsecutifs >= 3) {
        log(echecsConsecutifs >= 3 ? "Plusieurs echecs d'affilee -> reconnexion du compte cabinet..." : 'Session cabinet expiree -> reconnexion...');
        // Si la session est encore active, la page de connexion redirige et le
        // formulaire n'apparait jamais (echec « champ identifiant invisible ») :
        // cookies purges pour garantir une VRAIE page de connexion.
        await context.clearCookies().catch(() => {});
        // La page de connexion URSSAF echoue parfois de facon transitoire
        // (« Le champ doit etre renseigne ») : 2 tentatives avant d'abandonner.
        let reconnecte = false;
        for (let t = 0; t < 2 && !reconnecte; t++) {
          try {
            await connecterCabinet(page, cabinet, navTimeout, log);
            await page.waitForTimeout(300);
            echecsConsecutifs = 0;
            reconnecte = true;
          } catch (e) {
            log(`Echec de la reconnexion (${e.message})${t === 0 ? ' — nouvel essai dans 5 s...' : ''}`);
            if (t === 0) await page.waitForTimeout(5000);
          }
        }
        if (!reconnecte) {
          log('Reconnexion impossible apres 2 tentatives. Arret du lot.');
          break;
        }
      }

      clog(`(${i + 1}/${clients.length})`);
      opts.onClient?.(client.nom);
      const r = await recupererAvecReprise(context, page, client, { baseFolder: opts.baseFolder, navTimeout, log: clog, suiviMessagerie, suiviRecherche }, () =>
        connecterCabinet(page, cabinet, navTimeout, log),
      );
      let arretCollage = false;
      if (r.sessionSuspecte) {
        // Documents d'un autre compte : la session dcl est collante. On DETRUIT
        // la session fantome cote URSSAF (deconnexion messagerie), puis cookies
        // purges (la simple reconnexion ne suffit pas, le contexte les garde)
        // -> reconnexion complete en tete de boucle, et UNE nouvelle tentative.
        suiviMessagerie.empreinte = null;
        await deconnecterMessagerie(context, clog).catch(() => {});
        await context.clearCookies().catch(() => {});
        echecsConsecutifs = 3; // force la reconnexion avant le prochain passage
        if (!clientsRetentes.has(client.id)) {
          clientsRetentes.add(client.id);
          clog('Documents d’un autre compte detectes — reconnexion complete puis nouvelle tentative...');
          for (const p of context.pages()) if (p !== page) await p.close().catch(() => {});
          i--;
          continue;
        }
        // Nouvelle tentative deja consommee : collage cote URSSAF confirme.
        collagesDefinitifs++;
        arretCollage = collagesDefinitifs >= 2;
      } else if (r.ok) collagesDefinitifs = 0;
      echecsConsecutifs = r.ok || r.absent ? 0 : echecsConsecutifs + 1; // absent : session verifiee
      resume.traites++;
      if (r.ok) {
        if (r.docs && r.docs.length) {
          resume.avecDocs++;
          resume.docs += r.docs.length;
        }
      } else resume.echecs++;
      opts.onResult?.({
        nom: client.nom,
        ok: !!r.ok,
        absent: !!r.absent,
        message: r.ok ? `${r.docs?.length ?? 0} document(s)` : r.error || 'erreur',
        nb_docs: r.docs?.length ?? 0,
      });
      if (arretCollage) {
        log(
          "⚠️ La messagerie URSSAF renvoie toujours le dossier d'un AUTRE compte malgre les reconnexions : session bloquee cote URSSAF (dossier courant memorise par compte cabinet). " +
            'Arret du lot — attendre ~1 h (expiration de la session URSSAF) avant de relancer, et ne JAMAIS lancer deux recuperations en parallele sur le meme compte cabinet.',
        );
        break;
      }
      // Retour au tableau de bord (ferme les onglets webti/dcl) pour le client suivant.
      await retourTableauBord(context, page, navTimeout).catch((e) => log(`(retour tableau de bord: ${e.message})`));
    }
    log(`Termine : ${resume.docs} document(s) pour ${resume.avecDocs}/${resume.traites} client(s) ; ${resume.echecs} echec(s).`);
    return { ok: true, resume };
  } catch (err) {
    log(`ERREUR session : ${err.message}`);
    return { ok: false, error: err.message, resume };
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}
