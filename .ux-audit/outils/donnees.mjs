// Données FICTIVES en volume : node donnees.mjs <dossier de la copie>
// ~1 130 dossiers chez 7 organismes, ~6 000 documents, et un mélange d'échecs proche d'une nuit
// ordinaire. Tirage reproductible, aucun nom réel.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const A = process.argv[2];
const mod = (f) => import(pathToFileURL(`${A}/src/${f}.js`).href);
const im = await mod('db');
const ur = await mod('urssaf-db');
const planif = await mod('planif-db');
const { hashPassword } = await mod('auth');
const { encrypt } = await mod('crypto');
for (const s of ['carpimko', 'carmf', 'carcdsf', 'carpv', 'ir', 'fusions']) await mod(`${s}-db`);

let g = 11;
const r = (n) => (g = (g * 48271) % 2147483647) % n;
const pick = (a) => a[r(a.length)];
const NOMS =
  'ACACIA BELLERIVE CORNICHE DELMAS ESTEVE FONTANES GALINIER HAUTERIVE JONQUIERE LACOMBE MAZEL NAVES OUSTRY PUECH QUERBES ROUCAYROL SALVAGNAC TERRISSE VIALAR WILMOT ALBARET BOYSSE CAVALIE DOUZIECH ESPINASSE'.split(
    ' ',
  );
const PRENOMS = 'Anne Bruno Claire Denis Elise Fabien Hélène Julien Laure Marc Nadia Olivier Paule Rémi Sophie Thomas'.split(' ');
const ACTIVITES = ['BATIMENT', 'CONSEIL', 'IMMO', 'TRANSPORTS', 'ET FILS', 'PAYSAGE', 'MENUISERIE', 'SERVICES', 'HABITAT', 'ENERGIE'];
const melanger = (l) =>
  l
    .map((x) => [r(1e6), x])
    .sort((a, b) => a[0] - b[0])
    .map((x) => x[1]);
const gens = melanger(NOMS.flatMap((n) => PRENOMS.map((p) => `${n} ${p}`))); // 400 personnes
const boites = melanger(['SARL', 'SAS', 'EURL', 'SCI'].flatMap((f) => NOMS.flatMap((n) => ACTIVITES.map((a) => `${f} ${n} ${a}`)))); // 1 000 sociétés
const quand = (j, min) => new Date(Date.now() - j * 864e5 - min * 6e4).toISOString().slice(0, 19).replace('T', ' ');
// Le SIREN d'une personne est le même chez tous les organismes.
const siren = (nom) => String(300000000 + (gens.includes(nom) ? gens.indexOf(nom) : 1000 + boites.indexOf(nom)) * 7919);

const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>';
const TEXTE = 'Bonjour,\n\nVotre demande a bien été enregistrée.\n\nCordialement,\nService des impôts des entreprises';
const TEMPORAIRES = [
  'Le site a répondu « service momentanément indisponible »',
  'Page des avis restée vide après 30 s',
  'Session impôts expirée, dossier non lu',
];
const ABSENT = 'Aucun resultat correspondant a ce dossier : acces refuse pour ne pas melanger les dossiers.';
const HABILITATION = 'Habilitation manquante pour ce dossier (avis non accessibles)';

im.createUser({ email: 'admin@test.local', nom: 'Admin', password_hash: hashPassword('Admin-mdp-123'), role: 'admin' });
im.createUser({ email: 'collaborateur@test.local', nom: 'Collaborateur', password_hash: hashPassword('Collab-mdp-123'), role: 'membre' });
im.setSetting('fix_runs_1_13_4', '1'); // migration de la 1.13.4 : sans objet sur des données neuves
im.createCabinet({ libelle: 'Compte principal', login: 'pro1@cabinet.example', password: 'x' });
im.createCabinet({ libelle: 'Compte sociétés', login: 'pro2@cabinet.example', password: 'x' });
ur.createCabinet({ libelle: 'Tiers déclarant', login: 'urssaf@cabinet.example', password: 'x' });
planif.setToutesPlanifs(planif.listPlanifs().map((p) => ({ ...p, actif: false })));

const MDP_BON = encrypt('bon');
const MDP_ANCIEN = encrypt('ancien');

// Résultat du dernier passage, en nombre de clients. absents : le dossier n'existe pas sur le
// site ; temporaires : réussiront au prochain essai. jour : ancienneté du passage.
const ORGANISMES = {
  impots: { noms: [...boites.slice(0, 420), ...gens.slice(0, 220)], absents: 9, habilitation: 5, temporaires: 24, jamais: 12, jour: 1 },
  urssaf: { noms: gens.slice(0, 270), absents: 20, temporaires: 15, jamais: 4, jour: 0 },
  carpimko: { noms: gens.slice(20, 130), mdp: 7, temporaires: 5, jamais: 2, jour: 0 },
  carmf: { noms: gens.slice(130, 155), mdp: 2, temporaires: 1, jour: 0 },
  carcdsf: { noms: gens.slice(155, 175), mdp: 1, temporaires: 1, jour: 0 },
  carpv: { noms: gens.slice(175, 183), mdp: 1, jour: 0 },
  ir: { noms: gens.slice(200, 260), mdp: 5, temporaires: 3, jamais: 3, jour: 0 },
};
const jj = (a) => `${String(1 + r(28)).padStart(2, '0')}/${String(1 + r(12)).padStart(2, '0')}/${a}`;
// Environ un client sur huit a reçu le document de l'an dernier, mais pas encore celui de l'année.
const LIBELLES = {
  impots: (i) => [
    ...(i % 9 ? [`Avis CFE 2026 ${i}`] : []),
    `Avis CFE 2025 ${i}`,
    `Avis CFE 2024 ${i}`,
    ...(i % 3 ? [...(i % 11 ? [`TF 2026 ${i}`] : []), `TF 2025 ${i}`] : []),
    `Message ${jj(2026)} Votre demande de délai de paiement`,
    ...(i % 2 ? [`Message ${jj(2025)} Attestation de régularité fiscale`] : []),
  ],
  urssaf: () => [
    `${jj(2026)} — Appel de cotisations`,
    `${jj(2026)} — Régularisation 2025`,
    `${jj(2025)} — Appel de cotisations`,
    `${jj(2024)} — Appel de cotisations`,
  ],
  ir: (i) => [...(i % 8 ? ['Avis IR 2026 (revenus 2025)'] : []), 'Avis IR 2025 (revenus 2024)', 'Avis IR 2024 (revenus 2023)'],
  autres: (i) => [...(i % 7 ? ['Appel de cotisations 2026'] : []), 'Appel de cotisations 2025', 'Attestation de règlements 2025', 'Échéancier 2025'],
};
const eventid = (l, i, d) =>
  l.startsWith('Message') ? `MSG_${i}${d}` : l.startsWith('Avis CFE') ? `CFE_${i}_${d}` : l.startsWith('TF') ? `TF_${i}_${d}` : `D_${i}_${d}`;

for (const [source, o] of Object.entries(ORGANISMES)) {
  const db = new DatabaseSync(`${A}/data/${source}.db`);
  db.exec('PRAGMA synchronous=OFF; BEGIN');
  const comptes = ['impots', 'urssaf'].includes(source);
  const n = o.noms.length;
  const ordre = melanger(Array.from({ length: n }, (_, i) => i + 1));
  const lot = (k) => new Set(ordre.splice(0, k || 0));
  const [absents, habilitation, mdp, temporaires, jamais] = [o.absents, o.habilitation, o.mdp, o.temporaires, o.jamais].map(lot);
  const run = db.prepare('INSERT INTO runs(client_id,statut,message,nb_docs,lance_le) VALUES(?,?,?,?,?)');
  o.noms.forEach((nom, k) => {
    const i = k + 1;
    if (comptes)
      db.prepare('INSERT INTO clients(nom,siret,cabinet_id) VALUES(?,?,?)').run(
        nom,
        siren(nom) + (source === 'urssaf' ? '00012' : ''),
        source === 'impots' && i <= 420 ? 2 : 1,
      );
    else
      db.prepare('INSERT INTO clients(nom,login,password_enc,notes) VALUES(?,?,?,?)').run(
        nom,
        String(4000000 + i * 131),
        mdp.has(i) ? MDP_ANCIEN : MDP_BON,
        pick(['', 'Albi', 'kiné', 'remplaçant', '']),
      );
    if (jamais.has(i)) return;
    const durable = absents.has(i) ? ABSENT : habilitation.has(i) ? HABILITATION : '';
    const echec = durable || (temporaires.has(i) ? pick(TEMPORAIRES) : mdp.has(i) ? 'Mot de passe refusé par le site' : '');
    const dernier = quand(o.jour, 240 + Math.round((n - i) / 4));
    for (const j of [21, 14, 7]) run.run(i, durable ? 'echec' : 'succes', durable || 'OK', durable ? 0 : 1, quand(j + o.jour, n - i));
    run.run(i, mdp.has(i) ? 'echec_mdp' : echec ? 'echec' : 'succes', echec || 'OK', 0, dernier);
    if (durable) return;
    mkdirSync(`${A}/downloads/${source}/${i}`, { recursive: true });
    (LIBELLES[source] || LIBELLES.autres)(i).forEach((libelle, d) => {
      const msg = libelle.startsWith('Message');
      const fichier = `${A}/downloads/${source}/${i}/${d}.${msg ? 'txt' : 'pdf'}`;
      writeFileSync(fichier, msg ? TEXTE : PDF);
      // Un client sur six a reçu un document au dernier passage ; le reste est plus ancien.
      const le = d === 0 && i % 6 === 0 && !echec ? dernier : quand(o.jour + 7 * (1 + (d % 3)), r(600));
      if (comptes)
        db.prepare('INSERT INTO documents(client_id,libelle,fichier,eventid,recupere_le) VALUES(?,?,?,?,?)').run(
          i,
          libelle,
          fichier,
          eventid(libelle, i, d),
          le,
        );
      else
        db.prepare('INSERT INTO documents(client_id,libelle,fichier,date_doc,recupere_le) VALUES(?,?,?,?,?)').run(
          i,
          libelle,
          fichier,
          `${libelle.match(/20\d\d/)[0]}-0${1 + r(9)}-15`,
          le,
        );
    });
  });
  if (source === 'impots')
    db.exec(
      "UPDATE documents SET paiement = CASE client_id % 4 WHEN 0 THEN 'aucun' WHEN 1 THEN 'echeance' WHEN 2 THEN 'mensualise' ELSE 'inconnu' END WHERE libelle LIKE 'Avis CFE%' OR libelle LIKE 'TF %'",
    );
  db.prepare('UPDATE clients SET updated_at = ?').run(quand(60, 0));
  db.exec('COMMIT');
  db.close();
}

const nom = ORGANISMES.impots.noms[6];
const q = `${A}/downloads/_quarantaine/impots/7_${nom.replace(/ /g, '_')}`;
mkdirSync(q, { recursive: true });
for (const x of ['avis_cfe_2026', 'taxe_fonciere_2026']) {
  writeFileSync(`${q}/${x}.pdf`, PDF);
  const libelle = x.replace(/_/g, ' ');
  const raison = 'Ni le SIREN ni le nom du client dans le document';
  writeFileSync(`${q}/${x}.pdf.json`, JSON.stringify({ source: 'impots', clientId: 7, clientNom: nom, libelle, raison, date: '2026-12-20' }));
}
process.exit(0);
