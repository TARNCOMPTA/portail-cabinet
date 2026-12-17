// Documents EN DOUBLE ENTRE CLIENTS : le meme document (meme reference d'evenement :
// message n°…, piece jointe d'un message, avis) enregistre chez des clients de SIREN
// differents.
//
// Cause connue (impots) : en juillet 2026, avant le controle du SIREN affiche (12/10/2026),
// la messagerie du dossier PRECEDENT restait affichee pour le dossier suivant quand celui-ci
// n'avait pas l'habilitation messagerie. Cas reel : le message n° 1225033478 et sa piece
// jointe « 1447-C-SD_2025_SOLAL.pdf » de DESVERONNIERES SOLAL enregistres aussi chez
// DIALLO MAMADOU, 47 s plus tard. Un numero de message est propre a un dossier : le meme
// numero chez deux SIREN differents est une copie.
//
// L'ORIGINAL est l'exemplaire enregistre en premier (la copie arrive chez le client suivant
// de la tournee) ; les exemplaires d'un autre SIREN enregistres apres sont des copies
// probables. Les clients de meme SIREN (fiches en double, voir « fusions ») ne sont pas
// concernes. Retirer une copie : son fichier part en QUARANTAINE avec un manifeste
// (reintegrable depuis l'onglet Quarantaine), puis sa ligne est supprimee de la base du
// client. Le fichier de l'original n'est jamais touche.
import { existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { QUARANTAINE_DIR, mettreEnQuarantaine } from './validation-pdf.js';
import { sanitize } from './scraper-commun.js';
import { deplacerFichier } from './quarantaine.js';

const sirenDe = (siret) =>
  String(siret || '')
    .replace(/\D/g, '')
    .slice(0, 9);
// References legitimement communes a plusieurs clients : declarations de TVA reperees par
// leur seule date de depot.
const REF_NON_UNIQUE = /^TVA_DECL_/;

const vue = (d) => ({
  document_id: d.id,
  client_id: d.client_id,
  client: d.client_nom || `client ${d.client_id}`,
  fichier: basename(String(d.fichier || '')),
  recupere_le: d.recupere_le,
});

/**
 * Regroupe les documents par reference d'evenement et garde les groupes partages par des
 * clients de SIREN differents.
 * @param {Array<{id:number, client_id:number, client_nom?:string, client_siret?:string,
 *   libelle?:string, fichier?:string, eventid?:string, recupere_le?:string}>} docs
 * @returns {Array<{reference:string, libelle:string, original:object, copies:object[]}>}
 *   du plus recent au plus ancien (date de la derniere copie).
 */
export function regrouperDoublons(docs) {
  const parRef = new Map();
  for (const d of docs || []) {
    const ref = String(d.eventid || '').trim();
    if (!ref || REF_NON_UNIQUE.test(ref)) continue;
    if (!parRef.has(ref)) parRef.set(ref, []);
    parRef.get(ref).push(d);
  }
  const groupes = [];
  for (const [ref, liste] of parRef) {
    if (new Set(liste.map((d) => d.client_id)).size < 2) continue;
    const tries = [...liste].sort((a, b) => String(a.recupere_le || '').localeCompare(String(b.recupere_le || '')) || a.id - b.id);
    const original = tries[0];
    const sOrig = sirenDe(original.client_siret);
    const copies = tries.slice(1).filter((d) => d.client_id !== original.client_id && !(sOrig && sirenDe(d.client_siret) === sOrig));
    if (!copies.length) continue;
    groupes.push({ reference: ref, libelle: original.libelle || basename(String(original.fichier || '')), original: vue(original), copies: copies.map(vue) });
  }
  const derniere = (g) => g.copies.reduce((m, c) => (String(c.recupere_le) > m ? String(c.recupere_le) : m), '');
  return groupes.sort((a, b) => derniere(b).localeCompare(derniere(a)));
}

/** Synthese pour l'API / le connecteur : totaux + clients touches (copies par client). */
export function resumerDoublons(groupes) {
  const parClient = new Map();
  for (const g of groupes)
    for (const c of g.copies) {
      const k = c.client_id;
      if (!parClient.has(k)) parClient.set(k, { client_id: k, client: c.client, copies: 0, originaux_de: new Set() });
      const e = parClient.get(k);
      e.copies++;
      e.originaux_de.add(g.original.client);
    }
  return {
    groupes: groupes.length,
    copies: groupes.reduce((n, g) => n + g.copies.length, 0),
    clients_touches: [...parClient.values()].map((e) => ({ ...e, originaux_de: [...e.originaux_de] })).sort((a, b) => b.copies - a.copies),
    details: groupes,
  };
}

/**
 * Retire des copies detectees : fichier -> quarantaine (manifeste reintegrable), puis
 * suppression de la ligne. Refuse tout document qui n'est pas une copie detectee (un
 * original, ou un document qui n'est plus en double).
 * @param {{source:string, ids:number[], docs:object[], supprimerLigne:(id:number)=>void,
 *   quarantaineDir?:string}} p  docs = TOUS les documents de la source (avec client_nom,
 *   client_siret), pour reperer les fichiers partages.
 * @returns {{retires:number, echecs:Array<{document_id:number, error:string}>, details:object[]}}
 */
export function retirerCopies({ source, ids, docs, supprimerLigne, quarantaineDir = QUARANTAINE_DIR }) {
  // Un seul regroupement pour tout le lot : le refaire a chaque copie (et chercher
  // `restants` en lineaire) rendait le retrait quadratique — ~3 s, serveur fige, pour 300
  // copies parmi 25 000 documents. Retirer une copie ne change ni l'original de son groupe
  // ni ses autres copies : les groupes restent valides tout au long du lot.
  const parId = new Map();
  const nbParFichier = new Map(); // chemin -> nombre de lignes qui le referencent
  for (const d of docs || []) {
    parId.set(d.id, d);
    const f = String(d.fichier || '');
    if (f) nbParFichier.set(f, (nbParFichier.get(f) || 0) + 1);
  }
  const groupeDeCopie = new Map(); // id de la copie -> groupe
  for (const g of regrouperDoublons(docs)) for (const c of g.copies) groupeDeCopie.set(c.document_id, g);
  const bilan = { retires: 0, echecs: [], details: [] };
  for (const brut of ids || []) {
    const id = Number(brut);
    try {
      const groupe = groupeDeCopie.get(id);
      if (!groupe) throw new Error('pas une copie détectée (original, ou plus en double)');
      const doc = parId.get(id);
      const fichier = String(doc.fichier || '');
      // Meme chemin reference par une autre ligne (l'original, en general) : on ne deplace
      // surtout pas le fichier, seule la ligne de la copie est supprimee.
      const partage = !!fichier && nbParFichier.get(fichier) > 1;
      let dest = null;
      if (fichier && !partage && existsSync(fichier)) {
        dest = mettreEnQuarantaine(fichier, resolve(quarantaineDir, source, sanitize(`${doc.client_id}_${doc.client_nom || ''}`)));
        try {
          writeFileSync(
            `${dest}.json`,
            JSON.stringify(
              {
                source,
                clientId: doc.client_id,
                clientNom: doc.client_nom || null,
                origine: fichier,
                libelle: doc.libelle || null,
                eventid: doc.eventid || null,
                dateDoc: doc.date_doc || null,
                raison: `Copie du document de ${groupe.original.client} (même référence ${groupe.reference}) — retirée de ${doc.client_nom || 'ce client'}`,
                date: new Date().toISOString(),
              },
              null,
              2,
            ),
            'utf8',
          );
        } catch {
          /* manifeste best-effort, comme pour la quarantaine des robots */
        }
      }
      try {
        supprimerLigne(id);
      } catch (e) {
        // Ligne toujours en base : le fichier retourne a sa place.
        if (dest) {
          deplacerFichier(dest, fichier);
          if (existsSync(`${dest}.json`)) unlinkSync(`${dest}.json`);
        }
        throw e;
      }
      groupeDeCopie.delete(id);
      parId.delete(id);
      if (fichier) nbParFichier.set(fichier, nbParFichier.get(fichier) - 1);
      bilan.retires++;
      bilan.details.push({
        document_id: id,
        client: doc.client_nom,
        fichier: basename(fichier),
        original: groupe.original.client,
        en_quarantaine: !!dest,
        fichier_partage: partage,
      });
    } catch (e) {
      bilan.echecs.push({ document_id: id, error: e.message });
    }
  }
  return bilan;
}
