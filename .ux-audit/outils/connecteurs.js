// Connecteurs SIMULÉS de l'audit UX (jamais livrés, jamais utilisés hors de la copie d'essai).
// Même contrat que les vrais robots, sans réseau ni navigateur : ils attendent SIM_MS, puis
// écrivent un passage et, parfois, un document fictif. Le résultat dépend du dernier échec :
//   mot de passe « ancien »  -> refusé ; dossier introuvable -> toujours introuvable
//   site indisponible, délai, session expirée -> réussi au nouvel essai.
// Impôts : une captcha est demandée (code attendu : 123456).
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as captcha from './captcha-relais.js';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MS = Number(process.env.SIM_MS || 40);
const attendre = (ms) => new Promise((ok) => setTimeout(ok, ms));
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>';
// 1 x 1 px gris : l'image de la captcha n'a pas besoin d'être lisible, le code est connu.
const IMAGE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mM8c+bMfwAG3AL/0pXkUwAAAABJRU5ErkJggg==', 'base64');

const base = (source) => (source === 'impots' ? import('./db.js') : import(`./${source}-db.js`));
const DURABLE = /aucun r[ée]sultat|introuvable|habilitation/i;

async function passer(source, client, log) {
  await attendre(MS);
  const db = await base(source);
  const dernier = db.listRuns(1, null, client.id)[0];
  const refuse = client.password === 'ancien';
  const fiche = db.getClient(client.id);
  const durable = dernier?.statut === 'echec' && DURABLE.test(dernier.message || '') && !(fiche.updated_at > dernier.lance_le);
  if (refuse || durable) {
    const message = refuse ? 'Mot de passe refusé par le site' : dernier.message;
    db.addRun(client.id, { statut: refuse ? 'echec_mdp' : 'echec', message, nb_docs: 0 });
    log(`[${client.nom}] ${message}`);
    return { ok: false, error: message, docs: [] };
  }
  const docs = [];
  if (dernier?.statut !== 'succes') {
    const dossier = `${RACINE}/downloads/${source}/${client.id}`;
    mkdirSync(dossier, { recursive: true });
    const n = db.listDocuments(client.id).length + 1;
    const fichier = `${dossier}/sim-${n}.pdf`;
    writeFileSync(fichier, PDF);
    const libelle = source === 'impots' ? `Avis CFE 2026 ${client.id}` : source === 'ir' ? 'Avis IR 2026 (revenus 2025)' : 'Appel de cotisations 2026';
    db.addDocument(client.id, { libelle, fichier, eventid: `SIM_${client.id}_${n}`, date_doc: '2026-12-01' });
    docs.push({ libelle, fichier });
  }
  db.addRun(client.id, { statut: 'succes', message: 'OK', nb_docs: docs.length, phases: 'cfe,tf,messagerie' });
  log(`[${client.nom}] ${docs.length} document(s)`);
  return { ok: true, docs };
}

// La saisie de la captcha, par le même relais que le vrai robot.
function connexionImpots(arret) {
  return new Promise((ok) => {
    const fin = (r) => {
      clearInterval(veille);
      captcha.fermer(bandeau);
      ok(r);
    };
    const veille = setInterval(() => arret?.() && fin(false), 100);
    const bandeau = captcha.ouvrir({
      image: IMAGE,
      attenteMs: 300000,
      soumettre: async (code) => {
        if (code !== '123456') return { ok: false, refuse: true, error: 'Code refusé. Une nouvelle image est affichée.' };
        setTimeout(() => fin(true), 50);
        return { ok: true, connecte: true };
      },
      rafraichir: async () => {},
    });
  });
}

export function connecteur(source) {
  const journal = (opts) => (m) => opts.onLog?.(m);
  return {
    async scrapeClient(client, opts = {}) {
      if (source === 'impots') await connexionImpots(opts.shouldStop);
      return passer(source, client, journal(opts));
    },
    async scrapeAll(clients, opts = {}) {
      if (source === 'impots' && !(await connexionImpots(opts.shouldStop))) return { ok: false };
      for (const c of clients) {
        if (opts.shouldStop?.()) break;
        opts.onClient?.(c.nom);
        const r = await passer(source, c, journal(opts));
        opts.onResult?.({
          nom: c.nom,
          ok: r.ok,
          absent: DURABLE.test(r.error || ''),
          message: r.error || `${r.docs.length} document(s)`,
          nb_docs: r.docs.length,
        });
      }
      return { ok: true };
    },
    async listerClients(cab) {
      await attendre(MS * 5);
      return Array.from({ length: 30 }, (_, i) => ({ nom: `SYNCHRO ${cab.id} ${String(i).padStart(2, '0')}`, siret: String(700000000 + cab.id * 1000 + i) }));
    },
  };
}
// Le reste de l'interface publique des robots, sans effet.
export const HABILITATIONS_DIR = resolve(RACINE, 'downloads', '_habilitations');
export const dossierHabilitations = (cab) => resolve(HABILITATIONS_DIR, String(cab?.id ?? cab));
export const recupererHabilitations = async () => ({ ok: true });
export const NOM_DIAGNOSTIC = 'diagnostic.json';
export const dossierClient = () => RACINE;
export const lireDiagnostic = () => null;
