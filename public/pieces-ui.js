// Onglet « Pièces clients » : RIB, pièces d'identité, cartes Vitale, Kbis, statuts, documents
// fiscaux… rangés par client (API /api/pieces, src/routes/pieces.js), plus les documents
// récupérés par les robots pour ce client. Chargé APRÈS app.js (helpers globaux $, api, esc,
// toast, SOURCES, norm, clientsUnifies, renderPagination, anneeDoc, infoDoc, hrefDoc,
// PC_ENDPOINTS) et shared-ui.js (fmtDate).
//
// Un « client » est un groupe de l'onglet Clients (mêmes fiches regroupées par nom ou fusion)
// ou un client sans robot. Les pièces sont rattachées à UNE fiche (source + id) : celle
// choisie par ficheDepot() ; le dossier affiche les pièces de toutes les fiches du groupe.

let piData = null; // réponse de GET /api/pieces
let piGroupes = []; // clients unifiés + clients sans robot
let piParRef = new Map(); // 'impots:12' -> groupe
let piOuvert = null; // clé du groupe dont le dossier est ouvert
let piFiltre = '';
let piFiltreType = '';
let piFiltreStatut = '';
let piPage = 1;
const PI_PAR_PAGE = 20;

// Icônes par type (classes écrites en clair : scripts/subset-phosphor.mjs les relève).
const PI_ICONES = {
  identite: '<i class="ph ph-identification-card"></i>',
  secu: '<i class="ph ph-first-aid-kit"></i>',
  rib: '<i class="ph ph-bank"></i>',
  kbis: '<i class="ph ph-certificate"></i>',
  statuts: '<i class="ph ph-scroll"></i>',
  fiscal: '<i class="ph ph-receipt"></i>',
  social: '<i class="ph ph-users-three"></i>',
  contrat: '<i class="ph ph-handshake"></i>',
  autre: '<i class="ph ph-file"></i>',
};

const PI_ETATS = {
  fichier: '<i class="ph ph-file"></i>',
  attente: '<i class="ph ph-hourglass"></i>',
  ok: '<i class="ph ph-check-circle"></i>',
  refus: '<i class="ph ph-x-circle"></i>',
};

const piRef = (src, id) => `${src}:${id}`;
const piLibType = (cle) => piData?.types.find((t) => t.cle === cle)?.libelle || 'Autre';
const piTaille = (o) => (o >= 1048576 ? `${(o / 1048576).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(o / 1024))} Ko`);
const piDateFr = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString('fr-FR') : '');
const piAujourdhui = () => new Date().toISOString().slice(0, 10);
const piDansJours = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

// Alertes d'une pièce : pièce d'identité expirée / bientôt, Kbis de plus de 3 mois.
function piAlerte(p) {
  if (p.expire_le) {
    if (p.expire_le < piAujourdhui()) return { classe: 'err', texte: 'Expirée' };
    if (p.expire_le <= piDansJours(60)) return { classe: 'warn', texte: 'Expire bientôt' };
  }
  if (p.type === 'kbis') {
    const date = p.date_document || String(p.created_at || '').slice(0, 10);
    if (date && date < piDansJours(-92)) return { classe: 'warn', texte: 'Plus de 3 mois' };
  }
  return null;
}
function piBadges(p) {
  const b = [];
  if (p.statut === 'a_classer') b.push('<span class="badge cab" title="Déposée par le client : vérifie le type et classe-la">À classer</span>');
  const a = piAlerte(p);
  if (a) b.push(`<span class="badge ${a.classe}">${a.texte}</span>`);
  return b.join(' ');
}

// ---- Chargement ---------------------------------------------------------------
function majCompteurPieces(c) {
  const badge = $('#nav-pieces-count');
  if (!badge || !c) return;
  badge.textContent = c.a_classer || '';
  badge.title = c.a_classer ? `${c.a_classer} pièce(s) déposée(s) par des clients, à classer` : '';
  badge.classList.toggle('alerte', c.a_classer > 0);
}

// avecClients = false après une action sur les pièces : la liste des clients des robots
// (une requête par source) n'a pas changé, seules les pièces sont relues.
let piClientsRobots = [];
let piChargement = Promise.resolve();
function chargerPieces(avecClients = true) {
  piChargement = lirePieces(avecClients);
  return piChargement;
}
async function lirePieces(avecClients) {
  try {
    const [data, groupes] = await Promise.all([api('/api/pieces'), avecClients || !piClientsRobots.length ? clientsUnifies() : null]);
    piData = data;
    if (groupes) piClientsRobots = [...groupes.values()];
  } catch (e) {
    toast(e.message, 'err');
    return;
  }
  piGroupes = [...piClientsRobots];
  for (const c of piData.clients_libres) {
    piGroupes.push({
      key: `libre:${c.id}`,
      nom: c.nom,
      libre: true,
      refs: [{ source: 'Sans robot', src: 'libre', id: c.id, ident: c.siren || '', nom: c.nom }],
      sources: new Set(['Sans robot']),
    });
  }
  piGroupes.sort((a, b) => a.nom.localeCompare(b.nom));
  piParRef = new Map();
  for (const g of piGroupes) for (const r of g.refs) piParRef.set(piRef(r.src, r.id), g);
  majCompteurPieces(piData.compteurs);
  remplirFiltreTypes();
  rendrePieces();
  rendreLiens();
  if (piOuvert) {
    if (piGroupes.some((g) => g.key === piOuvert)) rendreDossier();
    else fermerDossier();
  }
}

// Ouvre le dossier d'un client depuis un autre onglet (bouton « Pièces » de l'onglet Clients).
// eslint-disable-next-line no-unused-vars -- appelée par app.js
async function ouvrirPiecesClient(cle) {
  activerOnglet('pieces'); // lance chargerPieces()
  await piChargement;
  if (piGroupes.some((g) => g.key === cle)) ouvrirDossier(cle);
}

function remplirFiltreTypes() {
  const sel = $('#pi-filtre-type');
  if (sel.options.length > 1) return;
  for (const t of piData.types) sel.insertAdjacentHTML('beforeend', `<option value="${esc(t.cle)}">${esc(t.libelle)}</option>`);
}

// ---- Choix du client (recherche avec suggestions) -------------------------------
let piSuggestions = [];
let piSuggestionActive = -1;
function rendreSuggestions() {
  const ul = $('#pi-suggestions');
  const q = $('#pi-recherche').value.trim();
  if (!q || !piData) {
    ul.hidden = true;
    $('#pi-recherche').setAttribute('aria-expanded', 'false');
    return;
  }
  const n = norm(q);
  const chiffres = q.replace(/\s+/g, '');
  piSuggestions = piGroupes
    .filter((g) => norm(g.nom).includes(n) || (chiffres.length >= 3 && g.refs.some((r) => String(r.ident || '').includes(chiffres))))
    .slice(0, 8);
  if (piSuggestionActive >= piSuggestions.length) piSuggestionActive = piSuggestions.length - 1;
  const nbPieces = (g) => g.refs.reduce((s, r) => s + piData.pieces.filter((p) => p.source === r.src && p.client_id === r.id).length, 0);
  ul.innerHTML = piSuggestions.length
    ? piSuggestions
        .map((g, i) => {
          const nb = nbPieces(g);
          return `<li role="option" data-pi-cle="${esc(g.key)}" class="${i === piSuggestionActive ? 'actif' : ''}" aria-selected="${i === piSuggestionActive}">
            <strong>${esc(g.nom)}</strong>
            <span class="pi-sugg-sources">${[...g.sources].map((s) => `<span class="badge cab">${esc(s)}</span>`).join(' ')}</span>
            <span class="pi-sugg-nb">${nb ? `${nb} pièce${nb > 1 ? 's' : ''}` : ''}</span>
          </li>`;
        })
        .join('')
    : '<li class="pi-sugg-vide">Aucun client trouvé. Pour un client sans fiche dans les robots : bouton « Client sans robot ».</li>';
  ul.hidden = false;
  $('#pi-recherche').setAttribute('aria-expanded', 'true');
}
$('#pi-recherche')?.addEventListener('input', () => {
  piSuggestionActive = 0;
  rendreSuggestions();
});
$('#pi-recherche')?.addEventListener('focus', rendreSuggestions);
$('#pi-recherche')?.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!piSuggestions.length) return;
    piSuggestionActive = (piSuggestionActive + (e.key === 'ArrowDown' ? 1 : -1) + piSuggestions.length) % piSuggestions.length;
    rendreSuggestions();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const g = piSuggestions[Math.max(0, piSuggestionActive)];
    if (g) ouvrirDossier(g.key);
  } else if (e.key === 'Escape') {
    $('#pi-suggestions').hidden = true;
  }
});
$('#pi-suggestions')?.addEventListener('mousedown', (e) => {
  const li = e.target.closest('[data-pi-cle]');
  if (!li) return;
  e.preventDefault(); // garde le focus : pas de clignotement de la liste
  ouvrirDossier(li.dataset.piCle);
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.pi-choix')) $('#pi-suggestions').hidden = true;
});

// ---- Dossier d'un client ------------------------------------------------------------
const piGroupeOuvert = () => piGroupes.find((g) => g.key === piOuvert) || null;
const piPiecesDe = (g) => piData.pieces.filter((p) => g.refs.some((r) => r.src === p.source && r.id === p.client_id));

// Fiche qui reçoit les nouvelles pièces : celle qui en a déjà le plus, sinon la première
// (ordre des sources : impôts, URSSAF, caisses, IR).
function ficheDepot(g) {
  let meilleure = g.refs[0];
  let max = -1;
  for (const r of g.refs) {
    const n = piData.pieces.filter((p) => p.source === r.src && p.client_id === r.id).length;
    if (n > max) [meilleure, max] = [r, n];
  }
  return meilleure;
}

function ouvrirDossier(cle) {
  piOuvert = cle;
  $('#pi-recherche').value = '';
  $('#pi-suggestions').hidden = true;
  rendreDossier();
  chargerDocsRobots();
  $('#pi-dossier').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function fermerDossier() {
  piOuvert = null;
  $('#pi-dossier').hidden = true;
}
$('#pi-fermer')?.addEventListener('click', fermerDossier);

function rendreDossier() {
  const g = piGroupeOuvert();
  if (!g) return fermerDossier();
  $('#pi-dossier').hidden = false;
  $('#pi-dossier-nom').textContent = g.nom;
  const noms = [...new Set(g.refs.map((r) => r.nom))]; // noms des fiches, s'ils diffèrent
  $('#pi-dossier-sources').innerHTML =
    [...g.sources].map((s) => `<span class="badge cab">${esc(s)}</span>`).join(' ') +
    (noms.length > 1 ? ` <span class="aide" style="margin:0">${noms.map(esc).join(' · ')}</span>` : '');
  const pieces = piPiecesDe(g);
  const zip = $('#pi-zip');
  zip.href = `/api/pieces/zip?refs=${encodeURIComponent(g.refs.map((r) => piRef(r.src, r.id)).join(','))}`;
  zip.classList.toggle('desactive', pieces.length === 0);
  zip.setAttribute('aria-disabled', String(pieces.length === 0));

  // Une carte par type : on voit d'un coup d'œil ce qui manque au dossier.
  $('#pi-types').innerHTML = piData.types
    .map((t) => {
      const liste = pieces.filter((p) => p.type === t.cle);
      if (!liste.length && t.cle === 'autre') return '';
      return `<div class="pi-type ${liste.length ? '' : 'manquante'}">
        <div class="pi-type-tete">
          <span class="pi-type-ico">${PI_ICONES[t.cle] || PI_ICONES.autre}</span>
          <strong>${esc(t.libelle)}</strong>
          <span class="pi-type-nb">${liste.length || ''}</span>
          <button type="button" class="btn small ghost pi-ajout" data-pi-ajout="${esc(t.cle)}" title="Déposer : ${esc(t.libelle)}" aria-label="Déposer : ${esc(t.libelle)}">+</button>
        </div>
        ${
          liste.length
            ? `<ul class="pi-liste">${liste
                .map(
                  (p) => `<li>
            <a class="pi-nom" href="/api/pieces/${p.id}/fichier" target="_blank" rel="noopener" title="${esc(p.nom_fichier)}">${esc(p.libelle || p.nom_fichier)}</a>
            <span class="pi-meta">${esc(
              [
                p.date_document ? piDateFr(p.date_document) : `Déposée le ${fmtDate(p.created_at)}`,
                p.expire_le ? `valable jusqu'au ${piDateFr(p.expire_le)}` : '',
              ]
                .filter(Boolean)
                .join(' · '),
            )}${p.depose_par === 'client' ? ' · par le client' : ''}</span>
            <span class="pi-badges">${piBadges(p)}</span>
            <span class="pi-actions">
              ${p.statut === 'a_classer' ? `<button type="button" class="btn small" data-pi-classer="${p.id}" title="Type vérifié : marquer comme classée"><i class="ph ph-check-circle"></i></button>` : ''}
              <button type="button" class="btn small" data-pi-modif="${p.id}" title="Modifier le classement" aria-label="Modifier"><i class="ph ph-pencil-simple"></i></button>
              <button type="button" class="btn small danger" data-pi-suppr="${p.id}" title="Supprimer" aria-label="Supprimer"><i class="ph ph-trash"></i></button>
            </span>
          </li>`,
                )
                .join('')}</ul>`
            : '<p class="pi-manque">Aucune pièce</p>'
        }
      </div>`;
    })
    .join('');
}

// Documents récupérés par les robots pour les fiches du groupe (comme l'onglet Clients).
let piJetonRobots = 0;
async function chargerDocsRobots() {
  const g = piGroupeOuvert();
  if (!g) return;
  const jeton = ++piJetonRobots;
  const tb = $('#table-pi-robots tbody');
  const robots = g.refs.filter((r) => r.src !== 'libre');
  $('.pi-robots').hidden = robots.length === 0;
  if (!robots.length) return;
  tb.innerHTML = '<tr><td colspan="5" class="aide" style="margin:0;padding:12px 22px;">Chargement…</td></tr>';
  $('#pi-robots-vide').hidden = true;
  const listes = await Promise.all(robots.map((r) => api(`${PC_ENDPOINTS[r.source]}/${r.id}/documents`).catch(() => [])));
  if (jeton !== piJetonRobots) return; // un autre dossier a été ouvert entre-temps
  const docs = robots.flatMap((r, i) => listes[i].map((d) => ({ ...d, source: r.source, _annee: anneeDoc(d), _href: hrefDoc(r.source, d), ...infoDoc(d) })));
  docs.sort((a, b) => String(b._annee).localeCompare(String(a._annee)) || String(b._cle).localeCompare(String(a._cle)));
  tb.innerHTML = docs
    .map(
      (d) => `<tr>
      <td><strong>${esc(d._annee || '—')}</strong></td>
      <td><span class="badge cab">${esc(d.source)}</span></td>
      <td>${esc(d._libelle || '—')}</td>
      <td>${esc(d._date || '—')}</td>
      <td><a class="btn small primary" href="${esc(d._href)}" target="_blank" rel="noopener">Ouvrir</a></td>
    </tr>`,
    )
    .join('');
  $('#pi-robots-vide').hidden = docs.length !== 0;
}

// ---- Toutes les pièces -------------------------------------------------------------
function piecesAffichees() {
  let liste = piData.pieces;
  if (piFiltreType) liste = liste.filter((p) => p.type === piFiltreType);
  if (piFiltreStatut === 'a_classer') liste = liste.filter((p) => p.statut === 'a_classer');
  if (piFiltreStatut === 'alerte') liste = liste.filter((p) => piAlerte(p));
  if (piFiltre) {
    const q = norm(piFiltre);
    liste = liste.filter((p) => {
      const g = piParRef.get(piRef(p.source, p.client_id));
      return [g?.nom, p.client_nom, p.libelle, p.nom_fichier, piLibType(p.type)].some((s) => norm(s).includes(q));
    });
  }
  return liste;
}
function rendrePieces() {
  if (!piData) return;
  const liste = piecesAffichees();
  const totalPages = Math.max(1, Math.ceil(liste.length / PI_PAR_PAGE));
  piPage = Math.min(Math.max(1, piPage), totalPages);
  $('#table-pieces tbody').innerHTML = liste
    .slice((piPage - 1) * PI_PAR_PAGE, piPage * PI_PAR_PAGE)
    .map((p) => {
      const g = piParRef.get(piRef(p.source, p.client_id));
      return `<tr>
      <td>${g ? `<button type="button" class="lien-btn" data-pi-ouvrir="${esc(g.key)}">${esc(g.nom)}</button>` : `${esc(p.client_nom)} <span class="aide" style="margin:0">(fiche supprimée)</span>`}</td>
      <td>${esc(piLibType(p.type))}</td>
      <td>${esc(p.libelle || p.nom_fichier)}${p.libelle ? `<div class="aide" style="margin:0">${esc(p.nom_fichier)}</div>` : ''}</td>
      <td>${esc(p.date_document ? piDateFr(p.date_document) : fmtDate(p.created_at))}</td>
      <td>${piBadges(p) || '<span class="badge ok">Classée</span>'}</td>
      <td><span class="row-actions">
        <a class="btn small primary" href="/api/pieces/${p.id}/fichier" target="_blank" rel="noopener">Ouvrir</a>
        <button type="button" class="btn small" data-pi-modif="${p.id}" aria-label="Modifier" title="Modifier le classement"><i class="ph ph-pencil-simple"></i></button>
      </span></td>
    </tr>`;
    })
    .join('');
  $('#pi-vide').hidden = liste.length !== 0;
  $('#pi-vide').textContent = piData.pieces.length
    ? 'Aucune pièce ne correspond aux filtres.'
    : "Aucune pièce pour l'instant : ouvre le dossier d'un client pour en déposer.";
  renderPagination(
    $('#pi-pagination'),
    piPage,
    totalPages,
    (p) => {
      piPage = p;
      rendrePieces();
    },
    liste.length,
  );
}
$('#pi-filtre')?.addEventListener('input', (e) => {
  piFiltre = e.target.value.trim();
  piPage = 1;
  rendrePieces();
});
$('#pi-filtre-type')?.addEventListener('change', (e) => {
  piFiltreType = e.target.value;
  piPage = 1;
  rendrePieces();
});
$('#pi-filtre-statut')?.addEventListener('change', (e) => {
  piFiltreStatut = e.target.value;
  piPage = 1;
  rendrePieces();
});

// ---- Liens de dépôt envoyés ---------------------------------------------------------
function rendreLiens() {
  const liens = piData.liens || [];
  $('#pi-liens-panel').hidden = liens.length === 0;
  $('#table-liens tbody').innerHTML = liens
    .map((l) => {
      const g = piParRef.get(piRef(l.source, l.client_id));
      const etat = l.actif ? '<span class="badge ok">Actif</span>' : l.revoque ? '<span class="badge">Désactivé</span>' : '<span class="badge">Expiré</span>';
      return `<tr class="${l.actif ? '' : 'pi-inactif'}">
      <td>${g ? `<button type="button" class="lien-btn" data-pi-ouvrir="${esc(g.key)}">${esc(g.nom)}</button>` : esc(l.client_nom)}<div class="aide" style="margin:0">créé le ${esc(fmtDate(l.created_at))}${l.cree_par ? ` par ${esc(l.cree_par)}` : ''}</div></td>
      <td>${l.demandes.length ? l.demandes.map((c) => esc(piLibType(c))).join(', ') : '<span class="aide" style="margin:0">Libre</span>'}</td>
      <td>${l.nb_depots}</td>
      <td>${esc(new Date(l.expire_le).toLocaleDateString('fr-FR'))}</td>
      <td>${etat}</td>
      <td>${l.actif ? `<button type="button" class="btn small" data-pi-revoquer="${l.id}">Désactiver</button>` : ''}</td>
    </tr>`;
    })
    .join('');
}

// ---- Actions sur les pièces (délégation : dossier + tableaux) -----------------------
async function piAction(e) {
  const b = e.target.closest(
    'button[data-pi-ajout],button[data-pi-classer],button[data-pi-modif],button[data-pi-suppr],button[data-pi-ouvrir],button[data-pi-revoquer]',
  );
  if (!b) return;
  const d = b.dataset;
  try {
    if (d.piAjout) return ouvrirDepot(d.piAjout);
    if (d.piOuvrir) return ouvrirDossier(d.piOuvrir);
    if (d.piModif) return ouvrirModif(Number(d.piModif));
    if (d.piClasser) {
      await api(`/api/pieces/${d.piClasser}`, { method: 'PATCH', body: JSON.stringify({ statut: 'ok' }) });
      toast('Pièce classée.', 'ok');
    }
    if (d.piSuppr) {
      const p = piData.pieces.find((x) => x.id === Number(d.piSuppr));
      if (!confirm(`Supprimer définitivement « ${p?.libelle || p?.nom_fichier || 'cette pièce'} » ?`)) return;
      await api(`/api/pieces/${d.piSuppr}`, { method: 'DELETE' });
      toast('Pièce supprimée.', 'ok');
    }
    if (d.piRevoquer) {
      if (!confirm("Désactiver ce lien ? Le client ne pourra plus l'utiliser pour déposer.")) return;
      await api(`/api/pieces/liens/${d.piRevoquer}`, { method: 'DELETE' });
      toast('Lien désactivé.', 'ok');
    }
    await chargerPieces(false);
  } catch (err) {
    toast(err.message, 'err');
  }
}
$('#tab-pieces')?.addEventListener('click', piAction);
$('#pi-zip')?.addEventListener('click', (e) => {
  if (e.currentTarget.classList.contains('desactive')) {
    e.preventDefault();
    toast('Aucune pièce au dossier de ce client.', 'err');
  }
});

// ---- Dialogue : déposer / modifier une pièce --------------------------------------
let piModif = null; // pièce en cours de modification (sinon : dépôt)
function remplirTypes(select, choisi) {
  select.innerHTML = piData.types.map((t) => `<option value="${esc(t.cle)}">${esc(t.libelle)}</option>`).join('');
  select.value = choisi || 'autre';
}
function majChampExpire() {
  // « Valable jusqu'au » : utile pour les pièces d'identité (et les cartes, contrats…).
  const t = $('#piece-type').value;
  $('#piece-expire-champ').classList.toggle('pi-secondaire', !['identite', 'secu', 'contrat'].includes(t));
}
$('#piece-type')?.addEventListener('change', majChampExpire);

function ouvrirDepot(type) {
  const g = piGroupeOuvert();
  if (!g) return;
  piModif = null;
  piFichiers = [];
  const f = $('#form-piece');
  f.reset();
  $('#piece-titre').textContent = 'Déposer des pièces';
  $('#piece-client').textContent = g.refs.length > 1 ? `${g.nom} — rangées avec la fiche ${ficheDepot(g).source}` : g.nom;
  remplirTypes($('#piece-type'), type || 'identite');
  majChampExpire();
  $('#piece-zone-champ').hidden = false;
  $('#piece-envois').innerHTML = '';
  $('#piece-valider').textContent = 'Déposer';
  $('#piece-valider').hidden = false;
  $('#dialog-piece').showModal();
}
function ouvrirModif(id) {
  const p = piData.pieces.find((x) => x.id === id);
  if (!p) return;
  piModif = p;
  const f = $('#form-piece');
  f.reset();
  $('#piece-titre').textContent = 'Classer la pièce';
  $('#piece-client').textContent = `${piParRef.get(piRef(p.source, p.client_id))?.nom || p.client_nom} — ${p.nom_fichier} (${piTaille(p.taille)})`;
  remplirTypes($('#piece-type'), p.type);
  f.libelle.value = p.libelle || '';
  f.date_document.value = p.date_document || '';
  f.expire_le.value = p.expire_le || '';
  majChampExpire();
  $('#piece-zone-champ').hidden = true;
  $('#piece-valider').textContent = p.statut === 'a_classer' ? 'Enregistrer et classer' : 'Enregistrer';
  $('#piece-valider').hidden = false;
  $('#dialog-piece').showModal();
}
$('#pi-deposer')?.addEventListener('click', () => ouvrirDepot());
$('#piece-annuler')?.addEventListener('click', () => $('#dialog-piece').close());
$('#dialog-piece')?.addEventListener('close', () => {
  if (piEnvoisFaits) chargerPieces(false);
  piEnvoisFaits = false;
  piFichiers = [];
});

// Fichiers choisis (bouton ou glisser-déposer) : envoyés au clic sur « Déposer ».
let piFichiers = [];
let piEnvoisFaits = false;
function listerFichiersChoisis() {
  $('#piece-envois').innerHTML = piFichiers
    .map((f, i) => {
      const trop = f.size > piData.taille_max;
      return `<li data-pi-envoi="${i}" class="${trop ? 'err' : ''}">${trop ? PI_ETATS.refus : PI_ETATS.fichier}<span class="nom" title="${esc(f.name)}">${esc(f.name)}</span><span class="etat">${trop ? `Trop lourd (max ${piTaille(piData.taille_max)})` : piTaille(f.size)}</span></li>`;
    })
    .join('');
}
function choisirFichiers(liste) {
  piFichiers = [...piFichiers, ...liste];
  listerFichiersChoisis();
}
$('#piece-fichiers')?.addEventListener('change', (e) => {
  choisirFichiers([...e.target.files]);
  e.target.value = '';
});
const piZone = $('#piece-zone');
piZone?.addEventListener('dragover', (e) => {
  e.preventDefault();
  piZone.classList.add('survol');
});
piZone?.addEventListener('dragleave', () => piZone.classList.remove('survol'));
piZone?.addEventListener('drop', (e) => {
  e.preventDefault();
  piZone.classList.remove('survol');
  choisirFichiers([...(e.dataTransfer?.files || [])]);
});

$('#form-piece')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const champs = { type: f.type.value, libelle: f.libelle.value.trim(), date_document: f.date_document.value, expire_le: f.expire_le.value };
  const bouton = $('#piece-valider');
  if (piModif) {
    try {
      await api(`/api/pieces/${piModif.id}`, { method: 'PATCH', body: JSON.stringify({ ...champs, statut: 'ok' }) });
      toast('Pièce enregistrée.', 'ok');
      $('#dialog-piece').close();
      chargerPieces(false);
    } catch (err) {
      toast(err.message, 'err');
    }
    return;
  }
  const g = piGroupeOuvert();
  if (!g) return;
  if (!piFichiers.length) return toast('Choisis au moins un fichier.', 'err');
  const fiche = ficheDepot(g);
  bouton.disabled = true;
  let ok = 0;
  for (let i = 0; i < piFichiers.length; i++) {
    const fichier = piFichiers[i];
    const li = $(`#piece-envois [data-pi-envoi="${i}"]`);
    const etat = (classe, icone, texte) => {
      li.className = classe;
      li.querySelector('i').outerHTML = PI_ETATS[icone];
      li.querySelector('.etat').textContent = texte;
    };
    if (fichier.size > piData.taille_max || !fichier.size) {
      etat('err', 'refus', fichier.size ? 'Trop lourd' : 'Fichier vide');
      continue;
    }
    etat('encours', 'attente', 'Envoi…');
    const q = new URLSearchParams({ source: fiche.src, client_id: fiche.id, nom: fichier.name, ...champs });
    for (const [k, v] of [...q]) if (!v) q.delete(k);
    try {
      const r = await fetch(`/api/pieces?${q}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        credentials: 'same-origin',
        body: fichier,
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `Erreur ${r.status}`);
      etat('ok', 'ok', data.doublon ? 'Déjà au dossier' : 'Déposé');
      ok++;
    } catch (err) {
      etat('err', 'refus', err.message);
    }
  }
  piFichiers = [];
  bouton.disabled = false;
  if (ok) {
    piEnvoisFaits = true; // « Fermer » recharge le dossier
    toast(`${ok} pièce(s) déposée(s).`, 'ok');
  }
});

// ---- Dialogue : lien de dépôt pour le client ------------------------------------
function ouvrirLien() {
  const g = piGroupeOuvert();
  if (!g) return;
  const fiche = ficheDepot(g);
  $('#lien-client').textContent = g.nom;
  // Coche par défaut ce qui manque au dossier parmi les pièces courantes.
  const presents = new Set(piPiecesDe(g).map((p) => p.type));
  const usuels = ['identite', 'secu', 'rib', 'kbis'];
  $('#lien-types').innerHTML = piData.types
    .map(
      (t) =>
        `<label class="pi-case"><input type="checkbox" value="${esc(t.cle)}" ${usuels.includes(t.cle) && !presents.has(t.cle) ? 'checked' : ''} /> ${esc(t.libelle)}</label>`,
    )
    .join('');
  $('#lien-jours').innerHTML = piData.durees.map((j) => `<option value="${j}">${j} jours</option>`).join('');
  $('#lien-jours').value = '14';
  $('#lien-reglages').hidden = false;
  $('#lien-resultat').hidden = true;
  $('#lien-mail').hidden = true;
  $('#lien-creer').hidden = false;
  $('#form-lien').dataset.source = fiche.src;
  $('#form-lien').dataset.clientId = fiche.id;
  $('#dialog-lien').showModal();
}
$('#pi-lien')?.addEventListener('click', ouvrirLien);
$('#lien-annuler')?.addEventListener('click', () => $('#dialog-lien').close());
$('#form-lien')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const demandes = [...$('#lien-types').querySelectorAll('input:checked')].map((c) => c.value);
  try {
    const r = await api('/api/pieces/liens', {
      method: 'POST',
      body: JSON.stringify({ source: f.dataset.source, client_id: Number(f.dataset.clientId), jours: Number($('#lien-jours').value), demandes }),
    });
    $('#lien-url').value = r.url;
    $('#lien-reglages').hidden = true;
    $('#lien-resultat').hidden = false;
    $('#lien-creer').hidden = true;
    const cabinet = $('#brand-nom')?.textContent || 'Le cabinet';
    const fin = new Date(r.lien.expire_le).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
    const liste = demandes.length ? `\n\n${demandes.map((c) => `- ${piLibType(c)}`).join('\n')}` : '';
    const corps = `Bonjour,\n\nPour compléter votre dossier, merci de nous transmettre vos documents par ce lien sécurisé :${liste}\n\n${r.url}\n\nIl suffit d'ouvrir le lien (sur ordinateur ou téléphone) et d'ajouter les fichiers ou des photos. Il est valable jusqu'au ${fin}.\n\nBien cordialement,\n${cabinet}`;
    const mail = $('#lien-mail');
    mail.href = `mailto:?subject=${encodeURIComponent(`Documents à nous transmettre — ${cabinet}`)}&body=${encodeURIComponent(corps)}`;
    mail.hidden = false;
    $('#lien-url').select();
    chargerPieces(false);
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#lien-copier')?.addEventListener('click', async () => {
  const champ = $('#lien-url');
  try {
    await navigator.clipboard.writeText(champ.value);
  } catch {
    champ.select();
    document.execCommand?.('copy');
  }
  toast('Lien copié.', 'ok');
});

// ---- Dialogue : client sans robot -----------------------------------------------
$('#pi-nouveau-libre')?.addEventListener('click', () => {
  $('#form-client-libre').reset();
  $('#dialog-client-libre').showModal();
});
$('#client-libre-annuler')?.addEventListener('click', () => $('#dialog-client-libre').close());
$('#form-client-libre')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const c = await api('/api/pieces/clients-libres', { method: 'POST', body: JSON.stringify({ nom: f.nom.value.trim(), siren: f.siren.value.trim() }) });
    $('#dialog-client-libre').close();
    toast('Client créé.', 'ok');
    await chargerPieces(false);
    ouvrirDossier(`libre:${c.id}`);
  } catch (err) {
    toast(err.message, 'err');
  }
});

// Compteur « à classer » de la barre latérale, dès l'ouverture du portail.
api('/api/pieces/compteurs')
  .then(majCompteurPieces)
  .catch(() => {});
