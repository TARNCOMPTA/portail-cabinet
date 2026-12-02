// Vitesse adaptative des robots (src/rythme.js) : niveaux, acceleration quand ça passe,
// ralentissement sur erreur technique, plafond anti yo-yo, echecs « metier » neutres,
// persistance, et pauses (jamais raccourcies sans sonde « page prete »). Sans navigateur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { creerRythme, estEchecTechnique, ACCELERER_APRES, PLAFOND_CLIENTS } from '../src/rythme.js';

const OK = { statut: 'succes', message: '0 nouveau(x), 3 deja present(s)' };
const TECH = { statut: 'echec', message: 'page.waitForEvent: Timeout 60000ms exceeded while waiting for event "download"' };
const vitesse = (r, s = 'impots') => r.etat().find((e) => e.source === s).vitesse.id;
const reussir = (r, n, s = 'impots') => {
  for (let i = 0; i < n; i++) r.noterRun(s, OK);
};

test('classement des échecs : technique (la vitesse peut l’expliquer) ou métier (neutre)', () => {
  for (const m of [
    TECH.message,
    'ADELIE répond « Erreur technique » sur la page des avis CFE — avis non lus.',
    'page.goto: net::ERR_CONNECTION_RESET at https://cfspro.impots.gouv.fr/',
    'locator.click: Target page, context or browser has been closed',
    'Messagerie URSSAF non atteinte (aucun onglet de messagerie ouvert) a chaque tentative',
  ])
    assert.equal(estEchecTechnique(m), true, m);
  for (const m of [
    'Session impôts expirée (pas de nouvelle connexion) : à refaire',
    'Mot de passe refusé par la CARPIMKO',
    '⚠️ 1 PDF mis en quarantaine — nom du client absent',
    'Contexte ADELIE incohérent : le site affiche le SIREN 123456789 au lieu de 987654321',
    'avis : pas d’habilitation CFE/TF pour ce dossier',
    'Code de sécurité impots.gouv non saisi à temps — relance la récupération de ce client.',
    'SIREN invalide (9 chiffres requis).',
    '',
  ])
    assert.equal(estEchecTechnique(m), false, m);
});

test('ça passe : une vitesse de plus tous les 10 clients réussis d’affilée, jusqu’à la maximale', () => {
  const r = creerRythme();
  const journal = [];
  r.surChangement((source, ligne) => journal.push(`${source}|${ligne}`));
  assert.equal(vitesse(r), 'normale');
  assert.equal(r.facteur('impots'), 1);
  reussir(r, ACCELERER_APRES - 1);
  assert.equal(vitesse(r), 'normale', 'pas avant 10');
  reussir(r, 1);
  assert.equal(vitesse(r), 'rapide');
  assert.equal(r.facteur('impots'), 0.7);
  assert.match(journal[0], /^impots\|Vitesse : rapide \(pauses ×0,7\) — 10 clients réussis d’affilée, on accélère\.$/);
  reussir(r, ACCELERER_APRES * 10);
  assert.equal(vitesse(r), 'maximale', 'plafonne à la vitesse maximale');
  assert.equal(r.facteur('impots'), 0.3);
  assert.equal(vitesse(r, 'carpimko'), 'normale', 'chaque organisme a sa propre vitesse');
});

test('ça ne passe pas : on ralentit tout de suite, le client est refait plus lentement, pas de yo-yo', () => {
  const r = creerRythme();
  reussir(r, ACCELERER_APRES * 2);
  assert.equal(vitesse(r), 'tres_rapide');
  const journal = [];
  r.surChangement((_s, ligne) => journal.push(ligne));
  r.noterRun('impots', TECH);
  assert.equal(vitesse(r), 'rapide');
  assert.match(journal[0], /Vitesse : rapide \(pauses ×0,7\) — erreur technique \(page\.waitForEvent: Timeout 60000ms exceeded/);
  assert.equal(r.aRefairePlusLent('impots'), true, 'raté à vitesse accélérée : à refaire');
  assert.equal(r.aRefairePlusLent('impots'), false, 'une seule fois');
  // La vitesse fautive (très rapide) est interdite pendant PLAFOND_CLIENTS clients.
  reussir(r, ACCELERER_APRES * 3);
  assert.equal(vitesse(r), 'rapide', 'pas de retour immédiat à la vitesse fautive');
  assert.equal(r.etat()[0].plafond.id, 'rapide');
  // 30 clients deja comptes : le plafond tombe au 50e, et la serie acquise fait
  // reaccelerer aussitot.
  reussir(r, PLAFOND_CLIENTS - ACCELERER_APRES * 3 - 1);
  assert.equal(vitesse(r), 'rapide');
  reussir(r, 1);
  assert.equal(r.etat()[0].plafond, null, 'plafond levé après 50 clients');
  assert.equal(vitesse(r), 'tres_rapide', 'puis on réaccélère');
});

test('erreur technique à vitesse normale : vitesse prudente, sans « refaire » (la vitesse n’y était pour rien)', () => {
  const r = creerRythme();
  r.noterRun('impots', TECH);
  assert.equal(vitesse(r), 'prudente');
  assert.equal(r.facteur('impots'), 1.5);
  assert.equal(r.aRefairePlusLent('impots'), false);
  r.noterRun('impots', TECH);
  assert.equal(vitesse(r), 'prudente', 'plancher');
  reussir(r, ACCELERER_APRES);
  assert.equal(vitesse(r), 'normale', 'retour à la normale quand ça repasse');
});

test('échecs métier et organismes non rythmés : aucun effet', () => {
  const r = creerRythme();
  reussir(r, ACCELERER_APRES);
  assert.equal(vitesse(r), 'rapide');
  r.noterRun('impots', { statut: 'echec', message: 'Session impôts expirée (pas de nouvelle connexion) : à refaire' });
  r.noterRun('impots', { statut: 'echec_mdp', message: 'Timeout du formulaire de connexion' });
  r.noterRun('impots', { statut: 'echec', message: '⚠️ 1 PDF mis en quarantaine' });
  assert.equal(vitesse(r), 'rapide');
  assert.equal(r.aRefairePlusLent('impots'), false);
  for (let i = 0; i < 50; i++) r.noterRun('urssaf', TECH);
  assert.equal(r.facteur('urssaf'), 1, 'URSSAF : pas de vitesse réglable');
  assert.equal(r.aRefairePlusLent('urssaf'), false);
  assert.deepEqual(
    r.etat().map((e) => e.source),
    ['impots', 'carpimko'],
  );
});

test('incident en cours de client (avis non téléchargé) : ralentit ; un succès ensuite efface le « refaire »', () => {
  const r = creerRythme();
  reussir(r, ACCELERER_APRES);
  r.noterIncident('impots', 'CFE 2 : page.waitForEvent: Timeout 60000ms exceeded');
  assert.equal(vitesse(r), 'normale');
  r.noterRun('impots', OK); // le client se termine quand meme en succes
  assert.equal(r.aRefairePlusLent('impots'), false, 'client réussi : rien à refaire');
});

test('vitesse fixe : réglage manuel respecté, plus d’adaptation ; retour en adaptative = vitesse normale', () => {
  const r = creerRythme();
  r.regler('carpimko', 'tres_rapide');
  assert.equal(r.facteur('carpimko'), 0.5);
  r.noterRun('carpimko', TECH);
  reussir(r, ACCELERER_APRES * 3, 'carpimko');
  assert.equal(vitesse(r, 'carpimko'), 'tres_rapide');
  assert.equal(r.etat()[1].mode, 'fixe');
  r.regler('carpimko', 'auto');
  assert.equal(r.etat()[1].mode, 'auto');
  assert.equal(vitesse(r, 'carpimko'), 'normale');
  assert.throws(() => r.regler('carpimko', 'supersonique'), /Vitesse inconnue/);
  assert.throws(() => r.regler('urssaf', 'rapide'), /sans vitesse réglable/);
});

test('état mémorisé : la tournée suivante repart de la dernière vitesse sûre', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'rythme-'));
  try {
    const fichier = resolve(dir, 'rythme.json');
    const r1 = creerRythme({ fichier });
    reussir(r1, ACCELERER_APRES * 3);
    r1.noterRun('impots', TECH); // maximale -> tres rapide, plafond
    r1.regler('carpimko', 'prudente');
    const brut = JSON.parse(readFileSync(fichier, 'utf8'));
    assert.equal(brut.impots.niveau, 3);
    const r2 = creerRythme({ fichier });
    assert.equal(vitesse(r2), 'tres_rapide');
    assert.equal(r2.etat()[0].plafond.id, 'tres_rapide');
    assert.equal(r2.etat()[0].plafond_clients, PLAFOND_CLIENTS);
    assert.equal(vitesse(r2, 'carpimko'), 'prudente');
    assert.equal(r2.etat()[1].mode, 'fixe');
    // Fichier illisible : vitesse normale partout, sans planter.
    const r3 = creerRythme({ fichier: resolve(dir, 'absent.json') });
    assert.equal(vitesse(r3), 'normale');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Fausse page : seul waitForTimeout sert a patienter().
const fausePage = () => ({ waitForTimeout: (ms) => new Promise((ok) => setTimeout(ok, ms)) });
const chrono = async (fn) => {
  const t0 = Date.now();
  await fn();
  return Date.now() - t0;
};

test('pauses : raccourcies seulement quand la page est prête, jamais à l’aveugle', async () => {
  const r = creerRythme();
  const page = fausePage();
  // Vitesse normale : pause complète, sonde ou pas.
  let d = await chrono(() => r.patienter(page, 'impots', 400, { pret: async () => true }));
  assert.ok(d >= 390, `normale : ${d} ms`);
  r.regler('impots', 'maximale');
  // Page prete tout de suite : 30 % de la pause.
  d = await chrono(() => r.patienter(page, 'impots', 1000, { pret: async () => true }));
  assert.ok(d >= 290 && d < 600, `maximale + page prête : ${d} ms`);
  // Page prete au bout de ~500 ms : on rend la main peu apres.
  const t0 = Date.now();
  d = await chrono(() => r.patienter(page, 'impots', 1000, { pret: async () => Date.now() - t0 > 500 }));
  assert.ok(d >= 490 && d < 800, `maximale + page prête à 500 ms : ${d} ms`);
  // Page jamais prete : pause complete (comme a vitesse normale).
  d = await chrono(() => r.patienter(page, 'impots', 600, { pret: async () => false }));
  assert.ok(d >= 590, `maximale + page jamais prête : ${d} ms`);
  // Sonde en erreur : consideree « pas prete ».
  d = await chrono(() =>
    r.patienter(page, 'impots', 600, {
      pret: async () => {
        throw new Error('Execution context was destroyed');
      },
    }),
  );
  assert.ok(d >= 590, `sonde en erreur : ${d} ms`);
  // Sans sonde : JAMAIS raccourcie.
  d = await chrono(() => r.patienter(page, 'impots', 500));
  assert.ok(d >= 490, `sans sonde : ${d} ms`);
  // Prudente : allongee (×1,5), avec ou sans sonde.
  r.regler('impots', 'prudente');
  d = await chrono(() => r.patienter(page, 'impots', 400, { pret: async () => true }));
  assert.ok(d >= 590, `prudente : ${d} ms`);
  // Organisme non rythme : pause d'origine.
  d = await chrono(() => r.patienter(page, 'urssaf', 300));
  assert.ok(d >= 290 && d < 500, `urssaf : ${d} ms`);
});
