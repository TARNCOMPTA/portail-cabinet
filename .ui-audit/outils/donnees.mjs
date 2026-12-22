// Données FICTIVES du portail d'essai : node donnees.mjs <dossier de la copie>
// (noms composés au hasard, SIREN/SIRET aléatoires, tirage reproductible).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const A = process.argv[2];
const mod = (f) => import(pathToFileURL(`${A}/src/${f}.js`).href);
const im = await mod('db');
const ur = await mod('urssaf-db');
const planif = await mod('planif-db');
const { hashPassword } = await mod('auth');
for (const s of ['carpimko', 'carmf', 'carcdsf', 'carpv', 'ir']) await mod(`${s}-db`);

let g = 7;
const r = (n) => (g = (g * 48271) % 2147483647) % n;
const pick = (a) => a[r(a.length)];
const NOMS =
  'ACACIA BELLERIVE CORNICHE DELMAS ESTEVE FONTANES GALINIER HAUTERIVE JONQUIERE LACOMBE MAZEL NAVES OUSTRY PUECH QUERBES ROUCAYROL SALVAGNAC TERRISSE VIALAR WILMOT'.split(
    ' ',
  );
const PRENOMS = 'Anne Bruno Claire Denis Elise Fabien Hélène Julien Laure Marc Nadia Olivier'.split(' ');
const ACTIVITES = ['BATIMENT', 'CONSEIL', 'IMMO', 'TRANSPORTS', 'ET FILS', 'PAYSAGE', 'MENUISERIE'];
const societe = () => `${pick(['SARL', 'SAS', 'EURL', 'SCI'])} ${pick(NOMS)} ${pick(ACTIVITES)}`;
const personne = () => `${pick(NOMS)} ${pick(PRENOMS)}`;
const num = (n) => Array.from({ length: n }, (_, i) => (i ? r(10) : 9)).join('');
const quand = (j, min) => new Date(Date.now() - j * 864e5 - min * 6e4).toISOString().slice(0, 19).replace('T', ' ');

const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>';
const MESSAGE = `Bonjour,

Votre demande de délai de paiement concernant la cotisation foncière des entreprises 2026 a bien été enregistrée.

Un échéancier en trois mensualités vous est proposé. Sans réponse de votre part sous quinze jours, il sera réputé accepté.

Cordialement,
Service des impôts des entreprises`;
const ECHECS = [
  'Page des avis restée vide après 30 s',
  'Le site a répondu « service momentanément indisponible »',
  'Aucun resultat correspondant a ce dossier : acces refuse pour ne pas melanger les dossiers.',
];

im.createUser({ email: 'admin@test.local', nom: 'Admin', password_hash: hashPassword('Admin-mdp-123'), role: 'admin' });
im.createUser({ email: 'collaborateur@test.local', nom: 'Collaborateur', password_hash: hashPassword('Collab-mdp-123'), role: 'membre' });
im.setSetting('fix_runs_1_13_4', '1'); // migration de la 1.13.4 : sans objet sur des données neuves
im.createCabinet({ libelle: 'Compte principal', login: 'pro1@cabinet.example', password: 'x' });
im.createCabinet({ libelle: 'Compte sociétés', login: 'pro2@cabinet.example', password: 'x' });
ur.createCabinet({ libelle: 'Tiers déclarant', login: 'urssaf@cabinet.example', password: 'x' });
planif.setToutesPlanifs(planif.listPlanifs().map((p) => ({ ...p, actif: false }))); // aucun passage automatique

function document(db, source, i, libelle, k) {
  const cols = db
    .prepare('PRAGMA table_info(documents)')
    .all()
    .map((c) => c.name);
  const msg = libelle.startsWith('Message');
  mkdirSync(`${A}/downloads/${source}/${i}`, { recursive: true });
  const fichier = `${A}/downloads/${source}/${i}/${k}.${msg ? 'txt' : 'pdf'}`;
  writeFileSync(fichier, msg ? MESSAGE : PDF);
  const le = quand(2 + (k % 3) * 7, r(600));
  if (cols.includes('eventid')) {
    const id = msg ? `MSG_${i}${k}` : `${i}-${k}`;
    db.prepare('INSERT INTO documents(client_id,libelle,fichier,eventid,recupere_le) VALUES(?,?,?,?,?)').run(i, libelle, fichier, id, le);
    if (msg && k === 3) {
      const pj = fichier.replace('.txt', '_pj.pdf');
      writeFileSync(pj, PDF);
      db.prepare('INSERT INTO documents(client_id,libelle,fichier,eventid,recupere_le) VALUES(?,?,?,?,?)').run(
        i,
        'PJ 12/11/2026 echeancier.pdf',
        pj,
        `${id}_PJ1`,
        le,
      );
    }
  } else
    db.prepare('INSERT INTO documents(client_id,libelle,fichier,date_doc,recupere_le) VALUES(?,?,?,?,?)').run(
      i,
      libelle,
      fichier,
      `2026-${String(1 + r(12)).padStart(2, '0')}-15`,
      le,
    );
}

function remplir(source, n, inserer, libelles, mdp = false) {
  const db = new DatabaseSync(`${A}/data/${source}.db`);
  for (let i = 1; i <= n; i++) {
    inserer(db, i);
    const t = r(20);
    if (t < 1) continue; // jamais récupéré
    // Impôts lancés à la main avant-hier ; URSSAF et caisses, la nuit dernière ou tout à l'heure.
    const dernier = source === 'impots' ? 2 : source === 'urssaf' ? 1 : 0;
    for (const j of [9, dernier]) {
      const statut = j === dernier && t < 4 ? (mdp && t < 3 ? 'echec_mdp' : 'echec') : 'succes';
      const message = statut === 'succes' ? 'OK' : statut === 'echec_mdp' ? 'Mot de passe refusé par le site' : pick(ECHECS);
      db.prepare('INSERT INTO runs(client_id,statut,message,nb_docs,lance_le) VALUES(?,?,?,?,?)').run(
        i,
        statut,
        message,
        statut === 'succes' ? r(4) : 0,
        quand(j, n - i),
      );
    }
    libelles().forEach((l, k) => document(db, source, i, l, k));
  }
  db.prepare('UPDATE clients SET updated_at = ?').run(quand(30, 0)); // fiches antérieures aux passages
  db.close();
}

const IMPOTS = [
  'Avis CFE 2026',
  'Avis CFE 2025',
  'Taxe foncière 2026',
  'Message 12/11/2026 Votre demande de délai de paiement',
  'Message 03/12/2026 Attestation de régularité fiscale',
];
remplir(
  'impots',
  64,
  (db, i) => db.prepare('INSERT INTO clients(nom,siret,cabinet_id) VALUES(?,?,?)').run(i % 3 ? societe() : personne(), num(9), 1 + (i % 2)),
  () => IMPOTS.slice(0, 2 + r(4)),
);
const imdb = new DatabaseSync(`${A}/data/impots.db`);
imdb.exec(
  "UPDATE documents SET paiement=CASE client_id%4 WHEN 0 THEN 'aucun' WHEN 1 THEN 'echeance' WHEN 2 THEN 'mensualise' ELSE 'inconnu' END WHERE libelle LIKE 'Avis CFE%'",
);
const attendu = imdb.prepare('SELECT nom FROM clients WHERE id = 7').get().nom; // quarantaine, plus bas
imdb.close();
const suite = (choix) => () => Array.from({ length: 1 + r(4) }, () => pick(choix));
remplir(
  'urssaf',
  41,
  (db) => db.prepare('INSERT INTO clients(nom,siret,cabinet_id) VALUES(?,?,1)').run(personne(), num(14)),
  suite(['Appel de cotisations T4 2026', 'Appel de cotisations T3 2026', 'Régularisation 2025']),
);
for (const [s, n] of [
  ['carpimko', 23],
  ['carmf', 9],
  ['carcdsf', 6],
  ['carpv', 4],
  ['ir', 12],
])
  remplir(
    s,
    n,
    (db) =>
      db
        .prepare('INSERT INTO clients(nom,login,password_enc,notes) VALUES(?,?,?,?)')
        .run(personne(), num(7), 'x', pick(['', 'Albi', 'kiné', 'remplaçant', ''])),
    suite(s === 'ir' ? ['Avis IR 2025', 'Avis IR 2024'] : ['Appel de cotisations 2026', 'Attestation de paiement 2025', 'Échéancier 2026']),
    true,
  );

const dossier = `7_${attendu.replace(/ /g, '_')}`;
const q = `${A}/downloads/_quarantaine/impots/${dossier}`;
mkdirSync(q, { recursive: true });
['avis_cfe_2026', 'avis_cfe_2025', 'taxe_fonciere_2026', 'avis_cfe_2024'].forEach((n) => {
  writeFileSync(`${q}/${n}.pdf`, PDF);
  writeFileSync(
    `${q}/${n}.pdf.json`,
    JSON.stringify({
      source: 'impots',
      clientId: 7,
      clientNom: attendu,
      libelle: n.replace(/_/g, ' ').replace('avis cfe', 'Avis CFE').replace('taxe fonciere', 'Taxe foncière'),
      raison: 'Ni le SIREN ni le nom du client dans le document',
      ...(/2024|2025/.test(n) && { origine: `downloads/impots/${dossier}/${n}.pdf` }), // reclassable
      date: '2026-12-20',
    }),
  );
});
process.exit(0);
