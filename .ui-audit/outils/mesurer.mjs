// Une passe de mesure : captures + axe-core + contrôles du DOM (+ Lighthouse).
//   node .ui-audit/outils/mesurer.mjs <nom de la passe> [--lighthouse] [--captures=dossier]
// Écrit .ui-audit/mesures/<passe>.json et .ui-audit/captures/<passe>/*.jpg (non versionnées).
// axe-core, lighthouse et chrome-launcher viennent de UI_AUDIT_OUTILS (hors du dépôt : ce ne
// sont pas des dépendances du portail). Tout lancement de récupération est bloqué ici aussi.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer, request } from 'node:http';
import { createGzip } from 'node:zlib';
import { chromium } from 'playwright';

const ICI = dirname(fileURLToPath(import.meta.url));
const AUDIT = resolve(ICI, '..');
const passe = process.argv[2] || 'essai';
const avecLighthouse = process.argv.includes('--lighthouse');
// --apercu=tel/impots,portable/urssaf : quelques captures et leurs défauts, sans enregistrer de mesure.
const apercu = process.argv
  .find((a) => a.startsWith('--apercu='))
  ?.slice(9)
  .split(',')
  .map((x) => x.split('/'));
const outils = createRequire(pathToFileURL(resolve(process.env.UI_AUDIT_OUTILS || '/tmp/ui-audit/outils', 'x.js')));
const AXE = readFileSync(outils.resolve('axe-core/axe.min.js'), 'utf8');
const BASE = `http://localhost:${process.env.UI_AUDIT_PORT || 3980}`;
const COMPTE = { email: 'admin@test.local', password: 'Admin-mdp-123' };
const CHROME = process.env.UI_AUDIT_CHROME || (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : chromium.executablePath());
const CAPTURES = resolve(AUDIT, 'captures', passe);
mkdirSync(CAPTURES, { recursive: true });
mkdirSync(resolve(AUDIT, 'mesures'), { recursive: true });

const ONGLETS = ['dashboard', 'documents', 'messages', 'par-client', 'quarantaine', 'impots', 'urssaf', 'carpimko', 'carmf', 'carcdsf', 'carpv', 'ir'];
const REGLAGES = ['comptes', 'planif', 'users', 'acces', 'cabinet', 'moncompte'];
const PAGES = ['login', ...ONGLETS, ...REGLAGES.map((s) => `parametres-${s}`)];
const VUES = {
  bureau: { ctx: { viewport: { width: 1440, height: 900 } }, theme: 'light', palette: 'bordeaux', pages: PAGES },
  tel: { ctx: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, theme: 'light', palette: 'bordeaux', pages: PAGES },
  sombre: {
    ctx: { viewport: { width: 1440, height: 900 } },
    theme: 'dark',
    palette: 'ocean',
    pages: ['login', 'dashboard', 'documents', 'impots', 'carpimko', 'quarantaine', 'parametres-acces', 'parametres-moncompte'],
  },
  portable: {
    ctx: { viewport: { width: 1100, height: 720 } },
    theme: 'light',
    palette: 'sapin',
    pages: ONGLETS.concat(REGLAGES.map((s) => `parametres-${s}`)),
  },
};

// Contrôles exécutés dans la page affichée.
function controler() {
  const visible = (e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && e.getBoundingClientRect().width > 0;
  const tous = [...document.querySelectorAll('body *')].filter(visible);
  const nom = (e) =>
    `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : ''}`;
  const compte = (vals) => Object.fromEntries(Object.entries(vals.reduce((o, v) => ((o[v] = (o[v] || 0) + 1), o), {})).sort((a, b) => b[1] - a[1]));
  const avecTexte = tous.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
  const css = (e, p) => getComputedStyle(e)[p];
  const actifs = tous.filter((e) => e.matches('button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button]'));
  // Une case dans son libellé : c'est tout le libellé qui se clique.
  const cibles = actifs.map((e) => [e, (e.closest('label') || e).getBoundingClientRect()]);
  const lignes = [...document.querySelectorAll('tbody tr')].filter(visible).map((t) => t.getBoundingClientRect());
  const fixes = 'dialog[open], .toast-item';
  const chevauche = [];
  const petits = cibles.filter(([e, b]) => !e.closest(fixes) && b.width && b.top < 4000);
  for (let i = 0; i < petits.length; i++)
    for (let j = i + 1; j < Math.min(petits.length, i + 12); j++) {
      const [a, x] = petits[i],
        [b, y] = petits[j];
      if (a.contains(b) || b.contains(a) || a.closest('.topbar, .sidebar, thead') || b.closest('.topbar, .sidebar, thead')) continue;
      const l = Math.min(x.right, y.right) - Math.max(x.left, y.left),
        h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
      if (l > 1.5 && h > 1.5) chevauche.push(`${nom(a)} / ${nom(b)}`);
    }
  const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
  return {
    // screen.width, pas innerWidth : sur téléphone, un débordement élargit innerWidth et se cache lui-même.
    debordement: Math.max(0, document.documentElement.scrollWidth - screen.width),
    horsEcran: tous
      .filter((e) => e.getBoundingClientRect().right > screen.width + 1 && !e.closest('table, .onglets, .segments, pre, .nav'))
      .slice(0, 5)
      .map(nom),
    tronques: avecTexte
      .filter((e) => e.scrollWidth > e.clientWidth + 1 && css(e, 'overflowX') !== 'visible' && !e.matches('input, select, pre'))
      .slice(0, 8)
      .map((e) => `${nom(e)} « ${e.textContent.trim().slice(0, 40)} »`),
    champsTronques: [...document.querySelectorAll('input[placeholder]')]
      .filter((e) => visible(e) && !e.value)
      .filter((e) => {
        const c = document.createElement('canvas').getContext('2d');
        const s = getComputedStyle(e);
        c.font = `${s.fontSize} ${s.fontFamily}`;
        return c.measureText(e.placeholder).width > e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) + 2;
      })
      .map((e) => `${nom(e)} « ${e.placeholder} »`),
    ciblesPetites: cibles.filter(([, b]) => b.height < 24 || b.width < 24).map(([e]) => nom(e)),
    chevauchements: [...new Set(chevauche)].slice(0, 8),
    idsDoubles: ids.filter((x, i) => ids.indexOf(x) !== i),
    boutonsParLigne: lignes.length
      ? Math.max(...[...document.querySelectorAll('tbody tr')].filter(visible).map((t) => [...t.querySelectorAll('button, a.btn')].filter(visible).length))
      : 0,
    premiereLigneY: lignes.length ? Math.round(lignes[0].top + scrollY) : null,
    lignesVisibles: lignes.filter((b) => b.bottom <= innerHeight).length,
    hauteurLigne: lignes.length ? Math.round(lignes.map((b) => b.height).sort((a, b) => a - b)[lignes.length >> 1]) : null,
    hauteurPage: document.documentElement.scrollHeight,
    tailles: compte(avecTexte.map((e) => css(e, 'fontSize'))),
    graisses: compte(avecTexte.map((e) => css(e, 'fontWeight'))),
    rayons: compte(tous.filter((e) => css(e, 'borderTopLeftRadius') !== '0px').map((e) => css(e, 'borderTopLeftRadius'))),
    hauteursControles: compte(
      actifs
        .filter((e) => e.matches('button, a.btn, input:not([type=checkbox], [type=radio]), select'))
        .map((e) => Math.round(e.getBoundingClientRect().height)),
    ),
    couleursTexte: Object.keys(compte(avecTexte.map((e) => css(e, 'color')))).length,
  };
}

async function vue(nav, nomVue) {
  const v = VUES[nomVue];
  const ctx = await nav.newContext(v.ctx);
  await ctx.addInitScript(
    ([t, p]) => {
      try {
        localStorage.setItem('theme', t);
        localStorage.setItem('palette', p);
      } catch {}
    },
    [v.theme, v.palette],
  );
  // Ceinture et bretelles : jamais de récupération, de synchronisation ni d'envoi.
  await ctx.route(/\/(scrape|scrape-all|scrape-selection|sync|habilitations)(\/|$|\?)/, (r) => (r.request().method() === 'GET' ? r.continue() : r.abort()));
  await ctx.route('**/api/me/apparence', (r) => r.fulfill({ json: { ok: true } }));
  await ctx.route('**/api/me', async (r) => {
    const rep = await r.fetch();
    const j = await rep.json();
    r.fulfill({ response: rep, json: { ...j, apparence: { theme: v.theme, palette: v.palette } } });
  });
  const p = await ctx.newPage();
  const erreurs = new Set();
  p.on('pageerror', (e) => erreurs.add(e.message));
  p.on('console', (m) => m.type() === 'error' && !/401/.test(m.text()) && erreurs.add(m.text()));
  const res = {};
  const mesurer = async (page) => {
    await p.screenshot({ path: `${CAPTURES}/${nomVue}-${page}.jpg`, type: 'jpeg', quality: 82 });
    const dom = await p.evaluate(controler);
    await p.evaluate(AXE);
    const axe = await p.evaluate(() =>
      window.axe.run(document, { resultTypes: ['violations'], runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }),
    );
    res[page] = {
      ...dom,
      axe: axe.violations.map((x) => ({ id: x.id, impact: x.impact, n: x.nodes.length, ex: x.nodes.slice(0, 3).map((n) => n.target.join(' ')) })),
    };
  };
  if (v.pages.includes('login')) {
    await p.goto(`${BASE}/login.html`, { waitUntil: 'networkidle' });
    await mesurer('login');
  }
  const con = await p.request.post(`${BASE}/api/auth/login`, { data: COMPTE });
  if (!con.ok()) throw new Error(`connexion refusée (${con.status()})`);
  await p.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  for (const page of v.pages.filter((x) => x !== 'login')) {
    const [onglet, sous] = page.startsWith('parametres-') ? ['parametres', page.slice(11)] : [page];
    await p.evaluate(
      ([o, s]) => {
        document.querySelector(`[data-tab="${o}"]`).click();
        if (s) document.querySelector(`[data-subtab="${s}"]`).click();
        document.body.classList.remove('nav-open');
        scrollTo(0, 0);
      },
      [onglet, sous],
    );
    await p.waitForTimeout(350);
    // La bonne page est-elle vraiment à l'écran ? (sinon tout ce qui suit mesure autre chose)
    const montre = await p.evaluate(() => [document.querySelector('.tab-pane:not([hidden])')?.id, document.querySelector('.subtab-pane:not([hidden])')?.id]);
    if (montre[0] !== `tab-${onglet}` || (sous && montre[1] !== `sp-${sous}`)) throw new Error(`${nomVue}/${page} : page affichée ${montre}`);
    await mesurer(page);
  }
  await ctx.close();
  return { pages: res, erreurs: [...erreurs] };
}

// En production, Caddy compresse tout (« encode zstd gzip » du Caddyfile) ; le serveur d'essai, non.
// Ce relais remet la même compression, pour noter ce que les collaborateurs reçoivent vraiment.
const relais = () =>
  new Promise((pret) => {
    const s = createServer((q, r) => {
      const amont = request(BASE + q.url, { method: q.method, headers: { ...q.headers, 'accept-encoding': 'identity' } }, (a) => {
        const h = { ...a.headers };
        if (!/text|json|javascript|svg/.test(h['content-type'] || '')) return (r.writeHead(a.statusCode, h), a.pipe(r));
        delete h['content-length'];
        r.writeHead(a.statusCode, { ...h, 'content-encoding': 'gzip', vary: 'Accept-Encoding' });
        a.pipe(createGzip()).pipe(r);
      });
      amont.on('error', () => r.destroy());
      q.pipe(amont);
    }).listen(0, () => pret(s));
  });

async function lighthouse() {
  const compresse = await relais();
  const PAR = `http://localhost:${compresse.address().port}`;
  const lh = (await import(pathToFileURL(outils.resolve('lighthouse')).href)).default;
  const desktop = (await import(pathToFileURL(outils.resolve('lighthouse/core/config/desktop-config.js')).href)).default;
  const { launch } = await import(pathToFileURL(outils.resolve('chrome-launcher')).href);
  const chrome = await launch({ chromePath: CHROME, chromeFlags: ['--headless=new', '--no-sandbox'] });
  const rep = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(COMPTE) });
  const Cookie = rep.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const out = {};
  for (const [nom, url, config, en] of [
    ['connexion (mobile)', '/login.html', undefined, {}],
    ['portail (bureau)', '/', desktop, { Cookie }],
    ['portail (mobile)', '/', undefined, { Cookie }],
  ]) {
    // Portail mobile : médiane de trois, la seule des trois mesures qui varie d'une passe à l'autre.
    const essais = [];
    for (let i = 0; i < (nom === 'portail (mobile)' ? 3 : 1); i++) {
      const options = {
        port: chrome.port,
        extraHeaders: en,
        onlyCategories: i ? ['performance'] : ['performance', 'accessibility', 'best-practices'],
        logLevel: 'silent',
      };
      let { lhr } = await lh(PAR + url, options, config);
      if (lhr.runtimeError) ({ lhr } = await lh(PAR + url, options, config)); // trace perdue (NO_NAVSTART) : un second essai
      if (lhr.runtimeError) throw new Error(`Lighthouse, ${nom} : ${lhr.runtimeError.message}`);
      essais.push(lhr);
    }
    const complet = essais[0];
    const lhr = [...essais].sort((a, b) => a.categories.performance.score - b.categories.performance.score)[essais.length >> 1];
    lhr.categories = { ...complet.categories, performance: lhr.categories.performance };
    out[nom] = {
      ...Object.fromEntries(Object.values(lhr.categories).map((c) => [c.id, Math.round(c.score * 100)])),
      fcp: Math.round(lhr.audits['first-contentful-paint'].numericValue),
      lcp: Math.round(lhr.audits['largest-contentful-paint'].numericValue),
      tbt: Math.round(lhr.audits['total-blocking-time'].numericValue),
      // Lighthouse n'arrive pas toujours à calculer le CLS : le dire plutôt que perdre toute la passe.
      cls: Math.round(lhr.audits['cumulative-layout-shift'].numericValue * 1000) / 1000 || lhr.audits['cumulative-layout-shift'].errorMessage || 0,
      poidsKo: Math.round(lhr.audits['total-byte-weight'].numericValue / 1024),
      echecs: Object.values(lhr.audits)
        .filter((a) => a.score !== null && a.score < 0.9 && a.scoreDisplayMode !== 'informative')
        .map((a) => a.id),
    };
  }
  await chrome.kill();
  compresse.closeAllConnections();
  compresse.close();
  return out;
}

const nav = await chromium.launch({ executablePath: CHROME });
if (apercu) for (const v of Object.keys(VUES)) VUES[v].pages = apercu.filter(([x]) => x === v).map(([, p]) => p);
const vues = Object.fromEntries(await Promise.all(Object.keys(VUES).map(async (n) => [n, await vue(nav, n)])));
await nav.close();
if (apercu) {
  for (const [v, x] of Object.entries(vues))
    for (const [p, d] of Object.entries(x.pages))
      console.log(
        `${v}/${p}`,
        'axe:',
        d.axe.map((a) => `${a.id}×${a.n} ${a.ex[0]}`).join(' ; ') || 'rien',
        '| hors écran:',
        d.horsEcran.slice(0, 5).join(' ; ') || 'rien',
      );
  console.log(
    'erreurs JS :',
    Object.values(vues)
      .flatMap((x) => x.erreurs)
      .join(' | ') || 'aucune',
  );
  process.exit(0);
}
const lh = avecLighthouse ? await lighthouse() : null;

// Résumé
const parPage = Object.entries(vues).flatMap(([v, x]) => Object.entries(x.pages).map(([p, d]) => ({ v, p, ...d })));
const union = (cle, v = 'bureau') => [...new Set(parPage.filter((d) => d.v === v).flatMap((d) => Object.keys(d[cle])))];
const violations = {};
for (const d of parPage)
  for (const a of d.axe) {
    const x = (violations[a.id] ??= { impact: a.impact, noeuds: 0, pages: new Set(), ex: a.ex });
    x.noeuds += a.n;
    x.pages.add(`${d.v}/${d.p}`);
  }
const liste = (cle) => parPage.filter((d) => d[cle].length).map((d) => `${d.v}/${d.p} : ${[...new Set(d[cle])].slice(0, 4).join(' | ')}`);
const moy = (a) => Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10;
const org = parPage.filter((d) => d.v === 'bureau' && ['impots', 'urssaf', 'carpimko'].includes(d.p));
const resume = {
  passe,
  date: new Date().toISOString(),
  axe: {
    regles: Object.keys(violations).length,
    noeuds: Object.values(violations).reduce((n, x) => n + x.noeuds, 0),
    detail: Object.fromEntries(Object.entries(violations).map(([k, x]) => [k, { impact: x.impact, noeuds: x.noeuds, pages: x.pages.size, ex: x.ex }])),
  },
  erreursJs: [...new Set(Object.values(vues).flatMap((x) => x.erreurs))],
  debordements: parPage.filter((d) => d.debordement).map((d) => `${d.v}/${d.p} +${d.debordement}px`),
  horsEcran: liste('horsEcran'),
  chevauchements: liste('chevauchements'),
  tronques: liste('tronques'),
  champsTronques: liste('champsTronques'),
  ciblesPetites: liste('ciblesPetites'),
  idsDoubles: [...new Set(parPage.flatMap((d) => d.idsDoubles))],
  systeme: {
    tailles: union('tailles'),
    graisses: union('graisses'),
    rayons: union('rayons'),
    hauteursControles: union('hauteursControles'),
    couleursTexteMax: Math.max(...parPage.map((d) => d.couleursTexte)),
  },
  densite: {
    premiereLigneY: moy(org.map((d) => d.premiereLigneY)),
    lignesVisibles: moy(org.map((d) => d.lignesVisibles)),
    hauteurLigne: moy(org.map((d) => d.hauteurLigne)),
    boutonsParLigne: Math.max(...org.map((d) => d.boutonsParLigne)),
    hauteurPageTelImpots: vues.tel.pages.impots.hauteurPage,
  },
  lighthouse: lh,
};
writeFileSync(resolve(AUDIT, 'mesures', `${passe}.json`), JSON.stringify(resume, null, 2) + '\n');
console.log(JSON.stringify(resume, null, 1));
