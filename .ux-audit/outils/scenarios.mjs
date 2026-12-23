// Les parcours mesurés. `avant` : le chemin le plus court dans la version de départ (absent :
// impossible dans le portail). `apres` : le chemin de la version de travail (absent : inchangé).
// `ideal` : cible fixée avant la première itération ; `humain` en secondes (KLM).
import assert from 'node:assert/strict';

const accueil = async (g, { BASE }) => {
  await g.p.goto(`${BASE}/`);
  await g.voir('#dash-traiter-table tbody tr');
};
const nav = (g, page) => g.clic(`.nav-item[data-tab=${page}]`);
const echecs = async (g, source, motif) =>
  (await g.api(source === 'impots' ? '/api/clients' : `/api/${source}/clients`)).filter(
    (c) => /^echec/.test(c.dernier_statut || '') && motif.test(c.dernier_message),
  );
const TEMPORAIRE = /indisponible|restée vide|expirée/;
const SOURCES = ['impots', 'urssaf', 'carpimko', 'carmf', 'carcdsf', 'carpv', 'ir'];
// Une captcha par compte du cabinet : on répond à chacune jusqu'à la fin de la récupération.
const captcha = async (g) => {
  let vue = '';
  await g.jusqua(async () => {
    const c = await g.api('/api/captcha');
    if (c.actif && c.depuis !== vue) {
      await g.voir('#panel-captcha:not([hidden])', { timeout: 12000 });
      vue = c.depuis;
      await g.saisir('#captcha-code', '123456', { clic: false }); // le champ prend le focus tout seul
      await g.touche('Enter');
      await g.p.waitForTimeout(200);
    }
    return vue && !(await g.api('/api/status')).enCours.some((k) => k === 'all' || k.startsWith('impots'));
  });
};

const quatreClients = async (g) =>
  (await g.api('/api/clients'))
    .filter((c) => c.nb_docs)
    .filter((_, i) => i % 90 === 5)
    .slice(0, 4)
    .map((c) => c.nom);

export const PARCOURS = [
  {
    id: 'anomalies',
    profil: 'cabinet',
    titre: 'Ouvrir le portail et voir ce qui attend quelqu’un',
    ideal: { clics: 0, ecrans: 0, frappes: 0, humain: 0 },
    async avant(g) {
      const t = Date.now();
      await g.p.goto('about:blank');
      await g.p.goto(`http://localhost:${g.port}/`);
      await g.voir('#dash-traiter-table tbody tr');
      return { affichage: Date.now() - t };
    },
    preparer: (g, { BASE }) => void (g.port = new URL(BASE).port),
  },
  {
    id: 'relancer',
    profil: 'cabinet',
    titre: 'Relancer tous les échecs passagers de la nuit (49 dossiers, 6 organismes)',
    ideal: { clics: 2, ecrans: 1, frappes: 14, humain: 9 },
    preparer: accueil,
    async avant(g) {
      // Le « Tout récupérer » de chaque organisme saute les réussites de moins de 12 h ; pour les
      // Impôts (passage de la veille), il referait tout : filtre, tout cocher, récupérer.
      for (const [page, bouton] of [
        ['urssaf', '#u-scrape-all'],
        ['carpimko', '#cp-scrape-all'],
        ['carmf', '#cm-scrape-all'],
        ['carcdsf', '#cc-scrape-all'],
        ['ir', '#ir-scrape-all'],
      ]) {
        await nav(g, page);
        await g.clic(bouton);
        await g.question('Tout récupérer');
      }
      await nav(g, 'impots');
      await g.clic('#imp-vue-clients .segments [data-valeur=echec]');
      await g.clic('#check-all');
      // Cinq échecs d'affilée arrêtent le lot : il faut décocher un à un les dossiers introuvables
      // ou sans habilitation, sinon la relance n'arrive jamais aux suivants.
      const perdus = g.p.locator('#table-clients tbody tr', { hasText: /introuvable|Habilitation/ }).locator('.row-check');
      for (let i = 0, n = await perdus.count(); i < n; i++) await g.clic(perdus.nth(i));
      await g.clic('#btn-scrape-selection');
      await g.question('Récupérer');
      await captcha(g);
      await g.repos();
    },
    async apres(g) {
      await g.clic('.cause [data-lot=relancer]');
      await g.question('Lancer');
      await captcha(g);
      await g.repos();
    },
    async verifier(g) {
      for (const s of SOURCES) assert.equal((await echecs(g, s, TEMPORAIRE)).length, 0, `${s} : il reste des échecs passagers`);
    },
  },
  {
    id: 'corriger',
    profil: 'cabinet',
    titre: 'Corriger cinq mots de passe refusés et relancer',
    ideal: { clics: 6, ecrans: 5, frappes: 60, humain: 34 },
    preparer: accueil,
    async avant(g) {
      const faits = [];
      for (let i = 0; i < 5; i++) {
        const b = g.p.locator('#dash-traiter-table').getByRole('button', { name: /^Corriger/ });
        faits.push(await b.first().getAttribute('data-pf'));
        await g.clic(b);
        await g.saisir('dialog[open] [name=password]', 'nouveau-mdp1', { clic: false }); // déjà au clavier
        await g.clic(g.p.locator('dialog[open]').getByRole('button', { name: 'Enregistrer et récupérer' }));
        await g.repos();
        await g.p.locator(`#dash-traiter-table [data-pf="${faits.at(-1)}"]`).waitFor({ state: 'detached', timeout: 12000 });
      }
    },
    async apres(g) {
      await g.clic('.cause [data-lot=mdp]');
      for (let i = 0; i < 5; i++) {
        await g.p.locator('dialog[open] h2', { hasText: `(${i + 1} sur` }).waitFor();
        await g.saisir('dialog[open] [name=password]', 'nouveau-mdp1', { clic: false });
        await g.touche('Enter');
      }
      await g.p.locator('dialog[open] h2', { hasText: '(6 sur' }).waitFor();
      await g.touche('Escape');
      await g.repos();
      await g.p.locator('.cause[data-cause=mdp] b', { hasText: '11' }).waitFor({ timeout: 12000 });
    },
    async verifier(g) {
      let n = 0;
      for (const s of SOURCES.slice(2)) n += (await echecs(g, s, /Mot de passe/)).length;
      assert.equal(n, 11);
    },
  },
  {
    id: 'nouveau',
    profil: 'cabinet',
    titre: 'Nouveau client chez trois organismes, première récupération lancée',
    ideal: { clics: 7, ecrans: 1, frappes: 45, humain: 26 },
    preparer: accueil,
    async avant(g) {
      const n = 'ZELLER Nouvelle';
      await nav(g, 'impots');
      await g.clic('[data-ouvrir=imp-ajout]');
      await g.saisir('#form-client [name=nom]', n);
      await g.saisir('#form-client [name=siret]', '812345678');
      await g.choisir('#client-cabinet', { index: 1 });
      await g.clic('#btn-submit');
      await g.saisir('#clients-recherche', 'zeller');
      await g.clic(g.p.locator('#table-clients tr', { hasText: n }).getByRole('button', { name: /^Récupérer/ }));
      await captcha(g);
      await nav(g, 'urssaf');
      await g.clic('[data-ouvrir=u-ajout]');
      await g.saisir('#form-urssaf-client [name=nom]', n);
      await g.saisir('#form-urssaf-client [name=siret]', '81234567800012');
      await g.choisir('#u-client-cabinet', { index: 1 });
      await g.clic('#u-submit');
      await g.saisir('#u-recherche', 'zeller');
      await g.clic(g.p.locator('#table-urssaf-clients tr', { hasText: n }).getByRole('button', { name: /^Récupérer/ }));
      await nav(g, 'carpimko');
      await g.clic('[data-ouvrir=cp-ajout]');
      await g.saisir('#form-carpimko [name=nom]', n);
      await g.saisir('#form-carpimko [name=login]', '7788990');
      await g.saisir('#form-carpimko [name=password]', 'motdepasse1');
      await g.clic('#cp-submit');
      await g.saisir('#cp-recherche', 'zeller');
      await g.clic(g.p.locator('#table-carpimko-clients tr', { hasText: n }).getByRole('button', { name: /^Récupérer/ }));
      await g.repos();
    },
    async apres(g) {
      await g.clic('#tab-dashboard [data-nouveau-client]');
      await g.saisir('#nouveau-client [name=nom]', 'ZELLER Nouvelle', { clic: false }); // déjà au clavier
      await g.saisir('#nouveau-client [name=siren]', '81234567800012');
      await g.clic('#nouveau-client [data-org=carpimko] .nc-coche');
      await g.saisir('#nouveau-client [name=carpimko-login]', '7788990', { clic: false });
      await g.saisir('#nouveau-client [name=carpimko-password]', 'motdepasse1');
      await g.clic('#nouveau-client [value=recuperer]');
      await captcha(g);
      await g.repos();
    },
    async verifier(g) {
      for (const s of ['impots', 'urssaf', 'carpimko']) {
        const c = (await g.api(s === 'impots' ? '/api/clients' : `/api/${s}/clients`)).filter((x) => x.nom === 'ZELLER Nouvelle');
        assert.equal(c.length, 1, s);
        assert.equal(c[0].dernier_statut, 'succes', s);
      }
    },
  },
  {
    id: 'nouveautes',
    profil: 'collaborateur',
    titre: 'Télécharger les documents arrivés cette nuit',
    ideal: { clics: 2, ecrans: 1, frappes: 0, humain: 4 },
    preparer: accueil,
    async avant(g) {
      // Aucun filtre par date d'arrivée : la recherche accepte la date de récupération telle
      // qu'elle est enregistrée (AAAA-MM-JJ), rien ne le dit à l'écran.
      await nav(g, 'documents');
      const jour = new Date().toISOString().slice(0, 10);
      await g.saisir('#search-docs', jour);
      const dl = g.p.waitForEvent('download');
      await g.clic('#docs-zip');
      await dl;
    },
    async apres(g) {
      const dl = g.p.waitForEvent('download');
      await g.clic('#dash-nouveaux');
      await dl;
    },
  },
  {
    id: 'dossier',
    profil: 'collaborateur',
    titre: 'Télécharger tout le dossier d’un client',
    ideal: { clics: 2, ecrans: 1, frappes: 7, humain: 6 },
    async preparer(g, c) {
      await accueil(g, c);
      const { nom } = (await g.api('/api/carmf/clients')).find((x) => x.nb_docs);
      return { nom };
    },
    async avant(g, { nom }) {
      await nav(g, 'documents');
      await g.saisir('#search-docs', nom);
      const dl = g.p.waitForEvent('download');
      await g.clic('#docs-zip');
      await dl;
    },
    async apres(g, { nom }) {
      await g.touche('/');
      await g.taper(nom);
      await g.voir('#global-resultats [role=option]');
      await g.touche('Enter');
      const dl = g.p.waitForEvent('download');
      await g.clic('#fiche-zip');
      await dl;
    },
  },
  {
    id: 'manquants',
    profil: 'collaborateur',
    titre: 'Savoir à quels clients il manque l’avis CFE de l’année',
    ideal: { clics: 2, ecrans: 1, frappes: 0, humain: 4 },
    preparer: accueil,
    async apres(g) {
      await g.clic('[data-manquants=cfe]');
      await g.voir('#table-manquants tbody tr');
      return { affiches: parseInt(await g.p.locator('#manquants-types [data-valeur=cfe] .compteur').innerText(), 10) };
    },
    async verifier(g, _, { affiches }) {
      const recus = {};
      for (const d of await g.api('/api/documents')) {
        const m = d.libelle.match(/^Avis CFE (\d{4})/);
        if (m) (recus[d.client_id] ??= new Set()).add(m[1]);
      }
      const attendus = Object.values(recus).filter((s) => s.has('2025') && !s.has('2026')).length;
      assert.ok(attendus > 20);
      assert.equal(affiches, attendus);
    },
  },
  {
    id: 'toutclient',
    profil: 'collaborateur',
    titre: 'Rafraîchir un client chez tous ses organismes',
    ideal: { clics: 1, ecrans: 1, frappes: 14, humain: 8 },
    async preparer(g, c) {
      await accueil(g, c);
      const impots = new Set((await g.api('/api/clients')).filter((x) => x.dernier_statut === 'succes').map((x) => x.nom));
      const urssaf = new Set((await g.api('/api/urssaf/clients')).filter((x) => x.dernier_statut === 'succes').map((x) => x.nom));
      const { nom } = (await g.api('/api/carpimko/clients')).find((x) => x.dernier_statut === 'succes' && impots.has(x.nom) && urssaf.has(x.nom));
      return { nom, depuis: new Date().toISOString().slice(0, 19).replace('T', ' ') };
    },
    async avant(g, { nom }) {
      await g.touche('/');
      await g.taper(nom.slice(0, 7));
      await g.p.locator('#global-search').fill(nom); // homonymes : le prénom est nécessaire
      g.m.frappes += nom.length - 7;
      await g.voir('#global-resultats [role=option]');
      await g.touche('Enter');
      await g.voir('#fiche-client[open]');
      for (const source of ['URSSAF', 'CARPIMKO', 'Impôts'])
        await g.clic(g.p.locator('#fiche-organismes tr', { hasText: source }).getByRole('button', { name: /^(Récupérer|Réessayer)/ }));
      await captcha(g);
      await g.repos();
    },
    async apres(g, { nom }) {
      await g.touche('/');
      await g.taper(nom);
      await g.voir('#global-resultats [role=option]');
      await g.touche('Enter');
      await g.clic('#fiche-tout');
      await captcha(g);
      await g.repos();
    },
    async verifier(g, { nom, depuis }) {
      for (const s of ['impots', 'urssaf', 'carpimko']) {
        const c = (await g.api(s === 'impots' ? '/api/clients' : `/api/${s}/clients`)).find((x) => x.nom === nom);
        assert.ok(c.dernier_run >= depuis, `${s} : pas de nouveau passage`);
      }
    },
  },
  {
    id: 'absents',
    profil: 'cabinet',
    titre: 'Retirer les 20 dossiers URSSAF qui n’existent pas sur le site',
    ideal: { clics: 3, ecrans: 1, frappes: 0, humain: 6 },
    preparer: accueil,
    async avant(g) {
      await nav(g, 'urssaf');
      await g.clic('#u-vue-clients .segments [data-valeur=echec]');
      const lignes = g.p.locator('#table-urssaf-clients tbody tr', { hasText: 'introuvable' });
      for (let n = await lignes.count(); n > 0; n--) {
        await g.clic(lignes.first().locator('.btn.icone'));
        await g.clic(g.p.locator('.menu-actions:popover-open').getByText('Retirer'));
        await g.question('Retirer');
        await g.jusqua(async () => (await lignes.count()) < n);
      }
    },
    async apres(g) {
      await g.clic('.cause [data-lot=introuvable]');
      await g.clic('.fenetre-choix [data-groupe=impots]'); // garder ceux des Impôts
      await g.clic('.fenetre-choix [type=submit]');
      await g.p.locator('.cause[data-cause=introuvable] b', { hasText: /^9$/ }).waitFor({ timeout: 12000 });
    },
    async verifier(g) {
      assert.equal((await echecs(g, 'urssaf', /Aucun resultat/)).length, 0);
      assert.equal((await g.api('/api/urssaf/liste-noire')).length, 20);
    },
  },
  {
    id: 'horaires',
    profil: 'cabinet',
    titre: 'Planifier l’URSSAF du lundi au vendredi à 2 h',
    ideal: { clics: 7, ecrans: 1, frappes: 0, humain: 11 },
    preparer: accueil,
    async avant(g) {
      await nav(g, 'parametres');
      await g.clic('#subtab-btn-planif');
      await g.voir('#table-planif tbody tr');
      for (let jour = 1; jour <= 5; jour++) {
        await g.clic('#planif-ajouter');
        if (jour > 1) await g.choisir(g.p.locator('#table-planif tbody tr').last().locator('.planif-jour'), String(jour));
      }
      await g.clic('#planif-save');
      await g.voir('#planif-save:disabled');
    },
    async apres(g) {
      await nav(g, 'parametres');
      await g.clic('#subtab-btn-planif');
      await g.voir('#table-planif tbody tr');
      await g.clic('#planif-ajouter');
      await g.clic('#planif-save');
      await g.voir('#planif-save:disabled');
    },
    async verifier(g) {
      const p = (await g.api('/api/planifications')).filter((x) => x.source === 'urssaf' && x.actif && x.heure === 2);
      assert.deepEqual(p.map((x) => x.jour).sort(), [1, 2, 3, 4, 5]);
    },
  },
  {
    id: 'attente',
    profil: 'collaborateur',
    titre: 'Mettre de côté un dossier en attendant une réponse du client',
    ideal: { clics: 3, ecrans: 1, frappes: 0, humain: 6 },
    preparer: accueil,
    async apres(g) {
      const nom = await g.p.locator('#dash-traiter-table tbody tr .nom').first().innerText();
      await g.clic(g.p.locator('#dash-traiter-table [data-cote]').first());
      await g.clic('#de-cote [type=submit]');
      await g.voir('.cause[data-cause=cote]');
      return { nom };
    },
    async verifier(g, _, { nom }) {
      const [a, ...reste] = await g.api('/api/attentes');
      assert.equal(reste.length, 0);
      assert.equal(a.cause, 'mdp');
      assert.ok(!(await g.p.locator('#dash-traiter-table tbody .nom').allInnerTexts()).includes(nom));
    },
  },
  {
    id: 'captcha',
    profil: 'cabinet',
    titre: 'Être prévenu d’une captcha alors qu’on travaille dans un autre onglet',
    ideal: { clics: 0, ecrans: 0, frappes: 7, humain: 3 },
    async preparer(g, c) {
      // Le navigateur sans écran ne cache jamais une page : on simule l'onglet en arrière-plan.
      await g.p.addInitScript(() => {
        window.cachee = false;
        Object.defineProperty(document, 'hidden', { get: () => window.cachee });
        window.avis = [];
        window.Notification = class {
          static permission = 'granted';
          constructor(titre) {
            window.avis.push(titre);
          }
          close() {}
        };
      });
      await accueil(g, c);
      const [client] = await g.api('/api/clients');
      await g.p.evaluate(
        (id) => fetch(`/api/clients/${id}/scrape`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"cfe":true}' }),
        client.id,
      );
      await g.p.evaluate(async () => {
        await window.suivreEtat();
        window.cachee = true;
        document.dispatchEvent(new Event('visibilitychange'));
      });
    },
    async apres(g) {
      await g.jusqua(async () => /^Code à saisir/.test(await g.p.title()), 25000);
      assert.deepEqual(await g.p.evaluate(() => window.avis), ['Un code est à saisir']);
      await g.p.evaluate(() => {
        window.cachee = false;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await g.saisir('#captcha-code', '123456', { clic: false });
      await g.touche('Enter');
      await g.repos();
    },
    async verifier(g) {
      await g.jusqua(async () => !/^Code/.test(await g.p.title()), 10000);
    },
  },
  {
    id: 'client',
    profil: 'client',
    titre: 'Le client transmet lui-même son nouveau mot de passe',
    ideal: { clics: 2, ecrans: 0, frappes: 12, humain: 7 },
    // Côté cabinet : l'administrateur a autorisé les liens, un collaborateur en a envoyé un.
    async preparer(g, { BASE, ouvrir }) {
      const admin = await ouvrir('cabinet');
      const post = async (url, data) => (await admin.page.request.post(BASE + url, { data })).json();
      const c = (await (await admin.page.request.get(`${BASE}/api/carpimko/clients`)).json()).find((x) => x.verrouille);
      await post('/api/reglage-lien-client', { actif: true });
      const { url } = await post('/api/liens-client', { source: 'carpimko', client_id: c.id });
      return { url, c, admin, post };
    },
    async apres(g, { url }) {
      await g.p.goto(url);
      g.m.clics++; // le lien, dans son message
      await g.voir('#forme');
      await g.saisir('#forme [name=password]', 'Nouveau-12ab', { clic: false });
      await g.clic('#forme [type=submit]');
      await g.voir('#fin');
    },
    async verifier(g, { c, admin, post }) {
      const maintenant = (await (await admin.page.request.get(`http://localhost:${new URL(g.p.url()).port}/api/carpimko/clients`)).json()).find(
        (x) => x.id === c.id,
      );
      assert.equal(maintenant.verrouille, false);
      assert.ok(!(await g.p.content()).includes(c.nom), 'le nom du client n’est pas affiché');
      assert.equal((await g.p.request.get(`${new URL(g.p.url()).origin}/api/clients`)).status(), 401);
      await post('/api/reglage-lien-client', { actif: false });
      await admin.ctx.close();
    },
  },
  {
    id: 'retrouver',
    profil: 'collaborateur',
    titre: 'Ouvrir le dernier avis CFE d’un client (parcours témoin)',
    ideal: { clics: 1, ecrans: 1, frappes: 12, humain: 6 },
    async preparer(g, c) {
      await accueil(g, c);
      return { nom: (await g.api('/api/documents')).find((d) => /^Avis CFE 2026/.test(d.libelle)).client_nom };
    },
    async avant(g, { nom }) {
      await g.touche('/');
      await g.taper(nom);
      await g.voir('#global-resultats [role=option]');
      await g.touche('Enter');
      const onglet = g.p.waitForEvent('popup');
      await g.clic(g.p.locator('#fiche-docs a', { hasText: 'Avis CFE 2026' }));
      await onglet;
    },
  },
  // Ajouté à l'itération 11, donc sans cible fixée d'avance : mesuré, jamais noté.
  {
    id: 'groupe',
    horsNote: true,
    profil: 'collaborateur',
    titre: 'Télécharger en une fois les documents de 4 clients sans rapport entre eux',
    preparer: accueil,
    async avant(g) {
      for (const nom of await quatreClients(g)) {
        if (!(await g.p.locator('#search-docs').isVisible())) await nav(g, 'documents');
        await g.p.fill('#search-docs', '');
        await g.saisir('#search-docs', nom);
        await g.p.waitForTimeout(400);
        const d = g.p.waitForEvent('download');
        await g.clic('#docs-zip');
        await d;
      }
    },
    async apres(g) {
      const noms = await quatreClients(g);
      await nav(g, 'par-client');
      for (const nom of noms) {
        await g.p.fill('#pc-recherche', '');
        await g.saisir('#pc-recherche', nom);
        await g.clic(g.p.locator('#table-par-client tbody tr', { has: g.p.getByRole('button', { name: nom, exact: true }) }).locator('.pc-check'));
      }
      const d = g.p.waitForEvent('download');
      await g.clic('#pc-zip');
      await d;
    },
  },
];
