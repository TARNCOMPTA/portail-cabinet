// Tables par source (impots, urssaf, caisses, ir) : listes de documents, résolution d'un
// document par id, enregistrement d'un document.
import { listAllDocuments, getDocument, addDocument as addDocumentImpots, enTransaction as enTransactionImpots } from './db.js';
import * as carpimko from './carpimko-db.js';
import * as carmf from './carmf-db.js';
import * as carcdsf from './carcdsf-db.js';
import * as carpv from './carpv-db.js';
import * as ir from './ir-db.js';
import * as urssafDb from './urssaf-db.js';

// Toutes les listes de documents, par cle de source (resolution serveur par id).
export const DOCS_PAR_SOURCE = {
  impots: listAllDocuments,
  carpimko: carpimko.listAllDocuments,
  carmf: carmf.listAllDocuments,
  urssaf: urssafDb.listAllDocuments,
  carcdsf: carcdsf.listAllDocuments,
  carpv: carpv.listAllDocuments,
  ir: ir.listAllDocuments,
};
// Resolution d'UN document par id : toujours en direct dans la base (les listes
// ci-dessus peuvent etre plafonnees — un document ancien en sortirait et
// deviendrait impossible a ouvrir alors que son fichier est intact).
export const DOC_PAR_SOURCE = {
  impots: getDocument,
  carpimko: carpimko.getDocument,
  carmf: carmf.getDocument,
  urssaf: urssafDb.getDocument,
  carcdsf: carcdsf.getDocument,
  carpv: carpv.getDocument,
  ir: ir.getDocument,
};
// Enregistrement d'un document, par source (utilise par la reintegration depuis la
// quarantaine). Impots et URSSAF indexent par `eventid`, les caisses par `date_doc`.
export const AJOUT_PAR_SOURCE = {
  impots: (clientId, m) => addDocumentImpots(clientId, { libelle: m.libelle, fichier: m.fichier, eventid: m.eventid }),
  urssaf: (clientId, m) => urssafDb.addDocument(clientId, { libelle: m.libelle, fichier: m.fichier, eventid: m.eventid }),
  carpimko: (clientId, m) => carpimko.addDocument(clientId, { libelle: m.libelle, fichier: m.fichier, date_doc: m.dateDoc }),
  carmf: (clientId, m) => carmf.addDocument(clientId, { libelle: m.libelle, fichier: m.fichier, date_doc: m.dateDoc }),
  carcdsf: (clientId, m) => carcdsf.addDocument(clientId, { libelle: m.libelle, fichier: m.fichier, date_doc: m.dateDoc }),
  carpv: (clientId, m) => carpv.addDocument(clientId, { libelle: m.libelle, fichier: m.fichier, date_doc: m.dateDoc }),
  ir: (clientId, m) => ir.addDocument(clientId, { libelle: m.libelle, fichier: m.fichier, date_doc: m.dateDoc }),
};
// Plusieurs ecritures d'une meme source en UNE transaction (reintegration en masse depuis la
// quarantaine : un COMMIT pour tout le lot). Chaque source a sa propre base.
export const LOT_PAR_SOURCE = {
  impots: enTransactionImpots,
  urssaf: urssafDb.enTransaction,
  carpimko: carpimko.enTransaction,
  carmf: carmf.enTransaction,
  carcdsf: carcdsf.enTransaction,
  carpv: carpv.enTransaction,
  ir: ir.enTransaction,
};
