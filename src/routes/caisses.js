// Routes des caisses « login / mot de passe » et de l'espace particulier impots (IR) : un
// routeur générique par source, monté sous /api/<source>. routeursSources sert aussi au
// planificateur (server.js).
import * as carpimko from '../carpimko-db.js';
import { scrapeClient as scrapeClientCarpimko } from '../scraper-carpimko.js';
import * as carmf from '../carmf-db.js';
import { scrapeClient as scrapeClientCarmf } from '../scraper-carmf.js';
import * as carcdsf from '../carcdsf-db.js';
import { scrapeClient as scrapeClientCarcdsf } from '../scraper-carcdsf.js';
import { creerTourneeTiers } from '../carcdsf-tiers.js';
import * as carpv from '../carpv-db.js';
import { scrapeClient as scrapeClientCarpv } from '../scraper-carpv.js';
import * as ir from '../ir-db.js';
import { scrapeClient as scrapeClientIr } from '../scraper-ir.js';
import { creerRouteurSourceLogin } from './source-login.js';
import { enCours, suiviDe, journalDe, demarrerSuivi, terminerSuivi, arretDemande, arrets } from '../suivi.js';

// ===========================================================================
//  SOURCES "par login / mot de passe" (CARPIMKO, CARMF, CARCDSF, CARPV)
//  Routes generiques mutualisees (src/routes/source-login.js). Etat de progression
//  partage via ctxPour. Ajouter une caisse = une entree dans routeursSources.
// ===========================================================================
// Un contexte PAR SOURCE : chaque caisse a son suivi, son journal et son arret.
// `progression` doit etre l'objet STABLE (le routeur capture la reference au boot) et
// les fonctions sont deja liees a la source — le routeur appelle demarrerSuivi(total,
// source), le 2e argument est simplement ignore.
const ctxPour = (source) => ({
  enCours,
  progression: suiviDe(source),
  progLog: journalDe(source),
  demarrerSuivi: (total) => demarrerSuivi(source, total),
  terminerSuivi: () => terminerSuivi(source),
  doitArreter: () => arretDemande(source),
  resetArret: () => arrets.delete(source),
});
export const routeursSources = {
  // navigateur: true -> le scraper pilote Chromium, donc UN navigateur partage par lot
  // (voir src/navigateur.js). CARCDSF/CARPV passent par une API JSON : aucun navigateur.
  carpimko: creerRouteurSourceLogin('carpimko', {
    db: carpimko,
    scraper: scrapeClientCarpimko,
    tousDocuments: true,
    navigateur: true,
    ctx: ctxPour('carpimko'),
  }),
  carmf: creerRouteurSourceLogin('carmf', { db: carmf, scraper: scrapeClientCarmf, navigateur: true, ctx: ctxPour('carmf') }),
  // Compte tiers delegataire configure -> une tournee unique sur le portefeuille (carcdsf-tiers.js).
  carcdsf: creerRouteurSourceLogin('carcdsf', {
    db: carcdsf,
    scraper: scrapeClientCarcdsf,
    ctx: ctxPour('carcdsf'),
    lancerTousPerso: creerTourneeTiers({ db: carcdsf, scraper: scrapeClientCarcdsf, ctx: ctxPour('carcdsf') }),
  }),
  carpv: creerRouteurSourceLogin('carpv', { db: carpv, scraper: scrapeClientCarpv, ctx: ctxPour('carpv') }),
  // Espace particulier impots.gouv (impot sur le revenu) : navigateur, un compte par client.
  ir: creerRouteurSourceLogin('ir', { db: ir, scraper: scrapeClientIr, navigateur: true, ctx: ctxPour('ir') }),
};

export function installerCaisses(app) {
  for (const [srcNom, obj] of Object.entries(routeursSources)) app.use('/api/' + srcNom, obj.router);
}
