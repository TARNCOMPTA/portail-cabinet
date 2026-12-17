// Base CARMF (retraite des medecins) : connexion par client (login + mot de passe chiffre).
// Schema et fonctions mutualises dans creer-source-db.js. Fichier separe data/carmf.db.
import { creerSourceDb } from './creer-source-db.js';

export const {
  enTransaction,
  listClients,
  clientVerrouille,
  getClient,
  getClientCredentials,
  createClient,
  updateClient,
  deleteClient,
  getClientByLogin,
  importClients,
  addDocument,
  listDocuments,
  listAllDocuments,
  getDocument,
  addRun,
  listRuns,
  stats,
} = creerSourceDb('carmf.db');
