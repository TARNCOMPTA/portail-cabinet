// Rejoue les parcours réels dans un navigateur et mesure l'effort.
//   node parcours.mjs avant|apres <nom de la mesure> [--seul=id,id]
// « avant » : la version de départ (port 3981), avec le chemin le PLUS COURT qu'un utilisateur
// expert y trouverait. « apres » : la version de travail (port 3982). Chaque parcours vérifie son
// résultat par l'API : un parcours plus court mais faux est un échec.
// Écrit .ux-audit/mesures/<nom>.json. Temps humain = estimation KLM (voir README.md).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { PARCOURS } from './scenarios.mjs';
import { noter } from './noter.mjs';

const ICI = dirname(fileURLToPath(import.meta.url));
const version = process.argv[2];
const nom = process.argv[3] || 'essai';
const seul = process.argv
  .find((a) => a.startsWith('--seul='))
  ?.slice(7)
  .split(',');
const BASE = `http://localhost:${version === 'avant' ? 3981 : process.env.UX_AUDIT_PORT || 3982}`;
const COMPTES = { cabinet: ['admin@test.local', 'Admin-mdp-123'], collaborateur: ['collaborateur@test.local', 'Collab-mdp-123'] };

// KLM (Card, Moran et Newell) : pointer 1,1 s, cliquer 0,2 s, frappe 0,28 s, passer du clavier à la
// souris 0,4 s, réfléchir 1,35 s (compté à chaque nouvel écran).
const KLM = { clic: 1.3, touche: 0.28, main: 0.4, ecran: 1.35 };

class Geste {
  constructor(page) {
    this.p = page;
    this.m = { clics: 0, frappes: 0, saisies: 0, ecrans: 0, erreurs: 0 };
    this.vue = null;
  }
  // Un écran : une page du portail, ou une fenêtre ouverte.
  async ecran() {
    const v = await this.p
      .evaluate(
        () => `${location.pathname}${location.hash.split('/')[0]}|${[...document.querySelectorAll('dialog[open]')].map((d) => d.id || d.className).join()}`,
      )
      .catch(() => this.vue);
    if (this.vue !== null && v !== this.vue && !(v.split('|')[0] === this.vue.split('|')[0] && v.endsWith('|'))) this.m.ecrans++;
    this.vue = v;
  }
  loc = (s) => (typeof s === 'string' ? this.p.locator(s) : s);
  async clic(s) {
    if (this.vue === null) await this.ecran();
    await this.loc(s).first().click();
    this.m.clics++;
    await this.ecran();
  }
  async choisir(s, v) {
    await this.loc(s).first().selectOption(v);
    this.m.clics += 2; // ouvrir la liste, choisir
  }
  async saisir(s, texte, { clic = true } = {}) {
    if (this.vue === null) await this.ecran();
    if (clic) {
      await this.loc(s).first().click();
      this.m.clics++;
    }
    await this.loc(s).first().fill(texte);
    this.m.frappes += texte.length;
    this.m.saisies++;
    await this.ecran();
  }
  async touche(t) {
    if (this.vue === null) await this.ecran();
    await this.p.keyboard.press(t);
    this.m.frappes++;
    await this.p.waitForTimeout(30);
    await this.ecran();
  }
  async taper(texte) {
    await this.p.keyboard.type(texte);
    this.m.frappes += texte.length;
    this.m.saisies++;
  }
  voir = (s, o) => this.loc(s).first().waitFor(o);
  question = (nomBouton) => this.clic(this.p.locator('dialog.fenetre-question[open]').getByRole('button', { name: nomBouton, exact: true }));
  api = async (url) => (await this.p.request.get(BASE + url)).json();
  // Attend qu'une condition vraie côté serveur (fin d'une récupération simulée…).
  async jusqua(fn, ms = 60000) {
    const t = Date.now();
    while (Date.now() - t < ms) {
      if (await fn()) return;
      await this.p.waitForTimeout(150);
    }
    throw new Error('condition jamais atteinte');
  }
  repos = () => this.jusqua(async () => !(await this.api('/api/status')).enCours.length);
}

const nav = await chromium.launch({ executablePath: existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined });
const sessions = {};
async function ouvrir(profil) {
  const ctx = await nav.newContext({
    viewport: { width: 1440, height: 900 },
    storageState: sessions[profil],
    acceptDownloads: true,
    permissions: ['notifications'],
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  if (COMPTES[profil] && !sessions[profil]) {
    await page.goto(`${BASE}/login.html`);
    await page.fill('input[type=email]', COMPTES[profil][0]);
    await page.fill('input[type=password]', COMPTES[profil][1]);
    await page.keyboard.press('Enter');
    await page.waitForURL((u) => !u.pathname.includes('login'));
    sessions[profil] = await ctx.storageState();
  }
  // Un poste de bureau ordinaire, relié au serveur par une ligne correcte.
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 2.5e6, uploadThroughput: 1.2e6 });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 });
  return { ctx, page };
}

const resultats = {};
for (const s of PARCOURS) {
  if (seul && !seul.includes(s.id)) continue;
  const chemin = version === 'avant' ? s.avant : s.apres || s.avant;
  if (!chemin) {
    resultats[s.id] = { possible: false };
    console.log(`  --  ${s.id.padEnd(12)} impossible dans le portail`);
    continue;
  }
  const { ctx, page } = await ouvrir(s.profil);
  const g = new Geste(page);
  const erreursPage = [];
  page.on('pageerror', (e) => erreursPage.push(e.message));
  try {
    const contexte = (await s.preparer?.(g, { BASE, ouvrir })) || {};
    const t = Date.now();
    const retour = (await chemin(g, contexte)) || {};
    const machine = (Date.now() - t) / 1000;
    await s.verifier?.(g, contexte, retour);
    assert.deepEqual(erreursPage, []);
    const m = g.m;
    const humain = m.clics * KLM.clic + m.frappes * KLM.touche + m.saisies * KLM.main + m.ecrans * KLM.ecran;
    resultats[s.id] = { possible: true, ...m, humain: Math.round(humain * 10) / 10, machine: Math.round(machine * 100) / 100, ...retour };
    console.log(`  ok  ${s.id.padEnd(12)} ${JSON.stringify(resultats[s.id])}`);
  } catch (e) {
    resultats[s.id] = { possible: false, erreur: String(e.message).split('\n').slice(0, 3).join(' ') };
    console.log(`  KO  ${s.id.padEnd(12)} ${String(e.message).split('\n').slice(0, 8).join('\n      ')}`);
    await page.screenshot({ path: resolve(ICI, '..', 'mesures', `ko-${s.id}.png`) }).catch(() => {});
  }
  await ctx.close();
}

// Accessibilité : axe-core sur les pages, si l'outil est disponible (hors du dépôt).
let axe = null;
if (!seul && process.env.UI_AUDIT_OUTILS) {
  const AXE = readFileSync(createRequire(pathToFileURL(resolve(process.env.UI_AUDIT_OUTILS, 'x.js'))).resolve('axe-core/axe.min.js'), 'utf8');
  axe = {};
  const { ctx, page } = await ouvrir('cabinet');
  for (const o of ['dashboard', 'documents', 'par-client', 'impots', 'urssaf', 'carpimko', 'parametres/planif', 'parametres/cabinet']) {
    await page.goto(`${BASE}/#${o}`);
    await page.reload();
    await page.waitForTimeout(1500);
    await page.addScriptTag({ content: AXE });
    const v = await page.evaluate(() =>
      axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }).then((r) => r.violations.map((x) => `${x.id} (${x.nodes.length})`)),
    );
    if (v.length) axe[o] = v;
  }
  await ctx.close();
  console.log('  axe', JSON.stringify(axe));
}
await nav.close();
const notes = noter(resultats, axe);
if (!seul) {
  const sortie = { nom, version, le: new Date().toISOString(), notes, axe, parcours: resultats };
  writeFileSync(resolve(ICI, '..', 'mesures', `${nom}.json`), JSON.stringify(sortie, null, 1) + '\n');
}
console.log('  notes', JSON.stringify(notes));
process.exit(0);
