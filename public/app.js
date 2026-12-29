const $ = (s) => document.querySelector(s);

async function api(url, opts = {}) {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', ...opts });
  if (res.status === 401) {
    location.replace('/login.html');
    throw new Error('Session expirée.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
}
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast-item ' + type;
  el.textContent = msg;
  const pile = $('#toast');
  for (const autre of [...pile.children]) if (autre.textContent === msg) autre.remove();
  pile.append(el);
  // Couche supérieure du navigateur : un message reste lisible au-dessus d'une fenêtre ouverte.
  if (pile.matches(':popover-open')) pile.hidePopover();
  pile.showPopover();
  while (pile.children.length > 2) pile.firstChild.remove(); // jamais une colonne de messages
  setTimeout(() => el.remove(), type === 'err' ? 9000 : 4500); // une erreur se lit plus lentement
}

// ---- Apparence : mode clair / sombre / automatique + jeu de couleurs ----
// Enregistrée avec le COMPTE (PUT /api/me/apparence, relue par /api/me dans chargerMoi) pour
// suivre le collaborateur d'un poste à l'autre. Le navigateur en garde une copie
// (localStorage), posée avant l'affichage par le script en tête de index.html et login.html.
// Les palettes elles-mêmes sont dans style.css ([data-palette='...']).
const apparence = (() => {
  const racine = document.documentElement;
  const systemeSombre = matchMedia('(prefers-color-scheme: dark)');
  const lire = (cle, defaut) => {
    try {
      return localStorage.getItem(cle) || defaut;
    } catch {
      return defaut;
    }
  };
  const ecrire = (cle, val) => {
    try {
      localStorage.setItem(cle, val);
    } catch {
      /* navigation privée stricte : le choix vaut pour la page ouverte (et le compte) */
    }
  };
  const cocher = (nom, val) => {
    const r = document.querySelector(`input[name="${nom}"][value="${val}"]`);
    if (r) r.checked = true;
  };
  const actuel = { theme: lire('theme', 'light'), palette: lire('palette', 'bordeaux') };
  let compte = null; // id du collaborateur, connu une fois /api/me lu
  let envoi = null;
  function appliquer() {
    racine.setAttribute('data-theme', actuel.theme === 'auto' ? (systemeSombre.matches ? 'dark' : 'light') : actuel.theme);
    racine.setAttribute('data-palette', actuel.palette);
    cocher('mode', actuel.theme);
    cocher('palette', actuel.palette);
  }
  // Copie locale, marquée du compte qui l'a choisie (voir depuisCompte).
  function retenir() {
    ecrire('theme', actuel.theme);
    ecrire('palette', actuel.palette);
    if (compte !== null) ecrire('apparence_compte', String(compte));
  }
  // Envoi au compte, regroupé : plusieurs clics rapides ne font qu'un enregistrement.
  function enregistrer() {
    if (compte === null) return;
    clearTimeout(envoi);
    envoi = setTimeout(async () => {
      try {
        await api('/api/me/apparence', { method: 'PUT', body: JSON.stringify(actuel) });
      } catch (e) {
        toast(`Apparence non enregistrée sur ton compte : ${e.message}`, 'err');
      }
    }, 400);
  }
  function changer(modif) {
    Object.assign(actuel, modif);
    appliquer();
    retenir();
    enregistrer();
  }
  // Appelée par chargerMoi() : l'apparence du compte l'emporte sur celle de l'appareil.
  // Compte sans apparence enregistrée : on garde celle de l'appareil — sauf si un AUTRE
  // collaborateur l'a choisie sur ce poste (retour aux couleurs par défaut) ; un choix fait
  // ici avant la 1.13.39 (non marqué) est repris sur le compte, pour le suivre ailleurs.
  function depuisCompte(id, duCompte) {
    const auteur = lire('apparence_compte', '');
    compte = id;
    if (duCompte) Object.assign(actuel, duCompte);
    else if (auteur && auteur !== String(id)) Object.assign(actuel, { theme: 'light', palette: 'bordeaux' });
    else if (lire('theme', '') || lire('palette', '')) enregistrer();
    appliquer();
    retenir();
  }
  appliquer();
  // Mode automatique : suivre l'ordinateur/le téléphone quand il bascule.
  systemeSombre.addEventListener('change', () => {
    if (actuel.theme === 'auto') appliquer();
  });
  document.addEventListener('change', (e) => {
    const r = e.target;
    if (!r.closest?.('#panel-apparence')) return;
    if (r.name === 'mode') changer({ theme: r.value });
    else if (r.name === 'palette') changer({ palette: r.value });
  });
  return { changer, depuisCompte };
})();
// Bouton soleil/lune de la barre du haut : bascule rapide (quitte le mode automatique).
$('#btn-theme').addEventListener('click', () => {
  apparence.changer({ theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark' });
});

// ---- Comptes cabinet ------------------------------------------------------
let cabinetsCache = [];
let remoteBrowser = false; // serveur en mode navigateur distant (captcha via noVNC)

async function chargerCabinets() {
  cabinetsCache = await api('/api/cabinets');
  const tbody = $('#table-cabinets tbody');
  tbody.innerHTML = '';
  $('#table-cabinets').hidden = cabinetsCache.length === 0;
  $('.vide-cab').hidden = cabinetsCache.length !== 0;
  for (const c of cabinetsCache) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="nom">${esc(c.libelle || c.login)}</td>
      <td>${esc(c.login)}</td>
      <td class="num">${c.nb_clients}</td>
      <td><div class="row-actions">
        <button type="button" class="btn small primary" data-cab="sync" data-id="${c.id}">Synchroniser</button>
        ${menuLigne(
          `cab-${c.id}`,
          c.libelle || c.login,
          `<button type="button" data-cab="habilitations" data-id="${c.id}" data-nom="${esc(c.libelle || c.login)}">Habilitations</button>
          <button type="button" class="reserve-admin" data-cab="edit" data-id="${c.id}">Modifier</button>
          <button type="button" class="danger reserve-admin" data-cab="del" data-id="${c.id}">Supprimer</button>`,
        )}
      </div></td>`;
    tbody.appendChild(tr);
  }
  remplirSelectCabinets();
}

function remplirSelectCabinets() {
  const sel = $('#client-cabinet');
  const courant = sel.value;
  sel.innerHTML = cabinetsCache.length
    ? cabinetsCache.map((c) => `<option value="${c.id}">${esc(c.libelle || c.login)}</option>`).join('')
    : '<option value="">Ajoute d’abord un compte</option>';
  if (courant) sel.value = courant;
}

const formCab = $('#form-cabinet');
formCab.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!e.isTrusted) return; // soumission de script/extension (gestionnaire de mdp), pas d'un clic
  const btn = $('#cab-submit');
  if (btn.disabled) return; // anti double-soumission (double-clic / Entrée repete)
  const payload = { libelle: formCab.libelle.value.trim(), login: formCab.login.value.trim(), password: formCab.password.value };
  const id = formCab.id.value;
  if (!id && !payload.login) return toast('Identifiant (e-mail) du compte requis.', 'err');
  btn.disabled = true;
  try {
    if (id) {
      await api(`/api/cabinets/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('Compte mis à jour.', 'ok');
    } else {
      await api('/api/cabinets', { method: 'POST', body: JSON.stringify(payload) });
      toast('Compte ajouté.', 'ok');
    }
    formCab.closest('dialog').close();
    chargerCabinets();
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.disabled = false;
  }
});
function resetCab() {
  formCab.reset();
  formCab.id.value = '';
  $('#cab-ajout-titre').textContent = 'Ajouter un compte Impôts';
  $('#cab-submit').textContent = 'Ajouter le compte';
}
formCab.closest('dialog').addEventListener('close', resetCab);

$('#table-cabinets').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-cab]');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const act = btn.dataset.cab;
  const cab = cabinetsCache.find((c) => c.id === id);
  if (act === 'sync') {
    btn.disabled = true;
    btn.textContent = 'Synchronisation…';
    if (remoteBrowser) toast('Fenêtre impôts ouverte côté serveur : clique sur « Captcha » (en haut) pour saisir le captcha.', 'ok');
    try {
      const r = await api(`/api/cabinets/${id}/sync`, { method: 'POST' });
      let msg = `${pluriel(r.total, 'client')} : ${pluriel(r.crees, 'ajouté')}, ${r.maj} mis à jour`;
      if (r.liste_noire) msg += `, ${pluriel(r.liste_noire, 'retiré', 'retirés')}`;
      if (r.erreurs?.length) msg += `, ${pluriel(r.erreurs.length, 'erreur')}`;
      toast(msg, 'ok');
      rafraichir();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Synchroniser';
    }
  } else if (act === 'habilitations') {
    ouvrirHabilitations(id, btn.dataset.nom);
  } else if (act === 'edit') {
    formCab.id.value = cab.id;
    formCab.libelle.value = cab.libelle || '';
    formCab.login.value = cab.login;
    formCab.password.value = '';
    $('#cab-ajout-titre').textContent = 'Modifier le compte Impôts';
    $('#cab-submit').textContent = 'Enregistrer';
    formCab.closest('dialog').showModal();
  } else if (act === 'del') {
    if (
      await confirmer(
        `Supprimer le compte ${cab.libelle || cab.login} ?\nSes clients restent dans le portail, mais ne seront plus rattachés à un compte.`,
        'Supprimer',
        { danger: true },
      )
    ) {
      await api(`/api/cabinets/${id}`, { method: 'DELETE' });
      toast('Compte supprimé.', 'ok');
      rafraichir();
    }
  }
});

// ---- Clients --------------------------------------------------------------
let clientsAll = [];
let clientsPage = 1;
const selection = new Set();

// Badge du mode de paiement CFE/TF (détecté dans le texte de l'avis) — helper GLOBAL.
// Par DOCUMENT uniquement : un même dossier peut mêler CFE et TF avec des modes
// différents, un badge au niveau client serait trompeur.
function badgePaiementCfe(p) {
  if (p === 'echeance') return '<span class="badge" title="L\'avis indique un prélèvement à l\'échéance">Prélevé à l\'échéance</span>';
  if (p === 'mensualise') return '<span class="badge" title="L\'avis indique une mensualisation">Mensualisé</span>';
  if (p === 'aucun') return '<span class="badge err" title="L\'avis indique : pas d\'adhésion à un prélèvement automatique">Pas de prélèvement</span>';
  return '';
}

// Renvoie la liste filtree + triee (sans pagination).
function clientsFiltres() {
  const q = ($('#clients-recherche').value || '').toLowerCase().trim();
  const cabFiltre = $('#clients-filtre-cabinet').value;
  const cfe = $('#clients-filtre-cfe').value; // mode détecté sur le dernier avis CFE du client
  const etat = $('#clients-filtre-etat').value;
  let liste = clientsAll.slice();
  if (cabFiltre) liste = liste.filter((c) => String(c.cabinet_id) === cabFiltre);
  if (cfe) liste = liste.filter((c) => c.paiement_cfe === cfe);
  // Sans accents : « exemplai » trouve « SAS EXEMPLAÏ ».
  if (q) liste = liste.filter((c) => norm(`${c.nom} ${c.siret} ${c.cabinet_libelle || ''}`).includes(norm(q)));
  majSegments($('#clients-filtre-etat'), liste);
  if (etat) liste = liste.filter((c) => etatClient(c) === etat);
  return trierClients(liste);
}

function renderClients() {
  const liste = clientsFiltres();
  const taille = Number($('#clients-taille').value) || 50;
  const totalPages = Math.max(1, Math.ceil(liste.length / taille));
  if (clientsPage > totalPages) clientsPage = totalPages;
  if (clientsPage < 1) clientsPage = 1;
  const debut = (clientsPage - 1) * taille;
  const slice = liste.slice(debut, debut + taille);

  $('#clients-compte').textContent = clientsAll.length || '';
  $('#nav-impots-count').textContent = clientsAll.length || '';
  majVide($('#clients-vide'), {
    total: clientsAll.length,
    affiches: liste.length,
    rien: "Aucun client Impôts pour l'instant. Ajoute un compte espace pro dans Paramètres puis « Synchroniser », ou ajoute un client par son SIREN.",
    table: $('#table-clients'),
  });
  rendreSiChange(
    $('#table-clients tbody'),
    slice
      .map(
        (c) => `<tr${selection.has(c.id) ? ' class="selectionne"' : ''}>
      <td class="col-check"><label class="case"><input type="checkbox" class="row-check" data-id="${c.id}" aria-label="Sélectionner ${esc(c.nom)}" ${selection.has(c.id) ? 'checked' : ''} /></label></td>
      <td class="nom">${lienClient('impots', c)}</td>
      <td class="siret">${esc(c.siret)}</td>
      <td>${c.cabinet_libelle ? esc(c.cabinet_libelle) : '<span class="badge err">Aucun compte</span>'}</td>
      <td class="num">${lienDocs(c, `data-act="docs" data-id="${c.id}" data-nom="${esc(c.nom)}"`)}</td>
      <td>${celluleEtat(c)}</td>
      <td><div class="row-actions">
        ${boutonRecuperer('impots', c, `data-act="scrape" data-id="${c.id}"`)}
        ${menuLigne(
          `imp-${c.id}`,
          c.nom,
          `${relancerQuandMeme(c, `data-act="scrape" data-id="${c.id}"`)}<button type="button" data-act="docs" data-id="${c.id}" data-nom="${esc(c.nom)}">Voir les documents</button>
          <button type="button" data-act="edit" data-id="${c.id}">Modifier</button>
          <button type="button" data-act="del" data-id="${c.id}">Retirer</button>`,
        )}
      </div></td>
    </tr>`,
      )
      .join(''),
  );
  // Case "tout selectionner" : cochee si tous les filtres sont selectionnes
  const idsFiltres = liste.map((c) => c.id);
  $('#check-all').checked = idsFiltres.length > 0 && idsFiltres.every((id) => selection.has(id));
  majBoutonSelection();
  renderPagination(
    $('#clients-pagination'),
    clientsPage,
    totalPages,
    (p) => {
      clientsPage = p;
      renderClients();
    },
    liste.length,
  );
}

// Barre du bas de liste : n'existe que lorsqu'une sélection est en cours.
function majBoutonSelection() {
  const n = selection.size;
  $('#clients-selection').hidden = !n;
  $('#clients-selection-nb').textContent = pluriel(n, 'client sélectionné', 'clients sélectionnés');
}
$('#btn-selection-vider').addEventListener('click', () => {
  selection.clear();
  renderClients();
});

// Impôts et URSSAF : le mot de passe est celui d'un compte du cabinet, pas du client.
function corrigerCompte() {
  $('#fiche-client').close();
  aller('parametres/comptes');
}
async function chargerClients() {
  clientsAll = await api('/api/clients');
  // Purge la selection des clients disparus
  const ids = new Set(clientsAll.map((c) => c.id));
  for (const id of [...selection]) if (!ids.has(id)) selection.delete(id);
  // Filtre par cabinet (alimente depuis le cache des cabinets)
  const sel = $('#clients-filtre-cabinet');
  const courant = sel.value;
  sel.innerHTML =
    '<option value="">Tous les comptes</option>' + cabinetsCache.map((c) => `<option value="${c.id}">${esc(c.libelle || c.login)}</option>`).join('');
  sel.value = courant;
  publierClients('impots', clientsAll, { recuperer: recupererImpots, editer: remplir, corriger: corrigerCompte, recharger: chargerClients });
  renderClients();
}

for (const id of ['recherche', 'filtre-cabinet', 'filtre-cfe', 'filtre-etat', 'taille'])
  $(`#clients-${id}`).addEventListener(id === 'recherche' ? 'input' : 'change', () => {
    clientsPage = 1;
    renderClients();
  });

const trierClients = triable($('#table-clients'), () => renderClients());

// Selection : cases a cocher
$('#table-clients').addEventListener('change', (e) => {
  const cb = e.target.closest('.row-check');
  if (!cb) return;
  const id = Number(cb.dataset.id);
  if (cb.checked) selection.add(id);
  else selection.delete(id);
  cb.closest('tr').classList.toggle('selectionne', cb.checked);
  $('#check-all').checked = clientsFiltres().every((c) => selection.has(c.id));
  majBoutonSelection();
});
$('#check-all').addEventListener('change', (e) => {
  const ids = clientsFiltres().map((c) => c.id);
  if (e.target.checked) ids.forEach((id) => selection.add(id));
  else ids.forEach((id) => selection.delete(id));
  renderClients();
});

// Export CSV de la liste filtree
$('#btn-export-csv').addEventListener('click', () => {
  const liste = clientsFiltres();
  if (!liste.length) return toast('Aucun client à exporter.', 'err');
  // Une cellule qui commence par = + - @ serait lue par Excel comme une FORMULE (nom de
  // client piégé) : on la neutralise avec une apostrophe.
  const esc2 = (v) => {
    const t = String(v ?? '');
    return '"' + (/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""') + '"';
  };
  const lignes = [['Nom', 'SIREN', 'Compte', 'Documents', 'État', 'Dernière récupération'].map(esc2).join(';')];
  for (const c of liste) {
    lignes.push(
      [c.nom, c.siret, c.cabinet_libelle || '', c.nb_docs, ETATS[etatClient(c)].nom, c.dernier_run ? new Date(c.dernier_run + 'Z').toLocaleString('fr-FR') : '']
        .map(esc2)
        .join(';'),
    );
  }
  const blob = new Blob(['﻿' + lignes.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `clients_impots_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(`${pluriel(liste.length, 'client exporté', 'clients exportés')}.`, 'ok');
});

// Recuperer la selection
$('#btn-scrape-selection').addEventListener('click', async () => {
  const ids = [...selection];
  if (!ids.length) return;
  const phases = phasesImpotsCochees();
  if (!phases) return;
  if (!(await confirmer(`Récupérer les documents de ${pluriel(ids.length, 'client')} ?\n${resumePhases()}.`, 'Récupérer'))) return;
  try {
    const r = await api('/api/scrape-selection', { method: 'POST', body: JSON.stringify({ ids, ...phases }) });
    toast(`Récupération lancée pour ${pluriel(r.total, 'client')}.`, 'ok');
    majEtatGlobal(true);
  } catch (err) {
    toast(err.message, 'err');
  }
});

async function recupererImpots(id) {
  const phases = phasesImpotsCochees();
  if (!phases) return;
  try {
    await api(`/api/clients/${id}/scrape`, { method: 'POST', body: JSON.stringify(phases) });
    toast('Récupération lancée.', 'ok');
    suivreEtat();
  } catch (err) {
    toast(err.message, 'err');
  }
}
$('#table-clients').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const act = btn.dataset.act;
  if (act === 'scrape') {
    btn.disabled = true; // le temps que l'avancement prenne le relais : pas de double lancement
    await recupererImpots(id);
    setTimeout(() => {
      btn.disabled = false;
      rafraichir();
    }, 1500);
  } else if (act === 'docs') {
    ouvrirFicheDe('impots', id);
  } else if (act === 'edit') {
    remplir(id);
  } else if (act === 'del') {
    const nom = clientsAll.find((c) => c.id === id)?.nom || 'ce client';
    if (
      await confirmer(
        `Retirer ${nom} des Impôts ?\nLa synchronisation ne le recréera pas. Tu peux le réintégrer à tout moment depuis « Clients retirés », avec ses documents.`,
        'Retirer',
      )
    ) {
      await api(`/api/clients/${id}`, { method: 'DELETE' });
      toast('Client retiré. Il reste dans « Clients retirés ».', 'ok');
      chargerClients();
      chargerListeNoire('/api', 'imp');
    }
  }
});

// ---- Formulaire client ----
const form = $('#form-client');
function remplir(id) {
  const c = clientsAll.find((x) => x.id === id);
  if (!c) return;
  form.id.value = c.id;
  form.nom.value = c.nom;
  form.siret.value = c.siret;
  remplirSelectCabinets();
  if (c.cabinet_id) form.cabinet_id.value = c.cabinet_id;
  $('#imp-form-titre').textContent = `Modifier ${c.nom}`;
  $('#imp-ajout').showModal();
}
function reset() {
  form.reset();
  form.id.value = '';
  $('#imp-form-titre').textContent = 'Ajouter un client Impôts';
}
$('#imp-ajout').addEventListener('close', reset);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    nom: form.nom.value.trim(),
    siret: form.siret.value.replace(/\s+/g, ''),
    cabinet_id: form.cabinet_id.value ? Number(form.cabinet_id.value) : null,
  };
  if (!/^\d{9,14}$/.test(payload.siret)) return toast('SIREN invalide : 9 chiffres attendus (un SIRET convient aussi).', 'err');
  if (!payload.cabinet_id) return toast('Choisis un compte de rattachement.', 'err');
  const id = form.id.value;
  try {
    if (id) {
      await api(`/api/clients/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('Client mis à jour.', 'ok');
    } else {
      await api('/api/clients', { method: 'POST', body: JSON.stringify(payload) });
      toast('Client ajouté.', 'ok');
    }
    $('#imp-ajout').close();
    chargerClients();
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ---- Tout récupérer (une session par cabinet) ----
// Phases impots cochées (CFE / TF / messagerie) — null si aucune (avec toast).
function phasesImpotsCochees() {
  const p = { cfe: !!$('#chk-cfe')?.checked, tf: !!$('#chk-tf')?.checked, messagerie: !!$('#chk-messagerie')?.checked, tva: !!$('#chk-tva')?.checked };
  if (!p.cfe && !p.tf && !p.messagerie && !p.tva) {
    toast('Choisis au moins un type de document à récupérer.', 'err');
    return null;
  }
  return p;
}
// Ce que la récupération va chercher, écrit sur le bouton du menu et dans les confirmations.
const NOMS_PHASES = { cfe: 'CFE', tf: 'taxe foncière', messagerie: 'messagerie', tva: 'TVA' };
const nomsPhases = (p) =>
  Object.keys(NOMS_PHASES)
    .filter((k) => p[k])
    .map((k) => NOMS_PHASES[k])
    .join(', ');
const phasesChoisies = () => nomsPhases(Object.fromEntries(Object.keys(NOMS_PHASES).map((k) => [k, $(`#chk-${k}`).checked])));
function resumePhases() {
  const t = phasesChoisies();
  return t ? t[0].toUpperCase() + t.slice(1) : 'Rien à récupérer';
}
const majPhases = () => ($('#phases-resume').textContent = phasesChoisies() || 'rien');
$('#menu-phases').addEventListener('change', majPhases);
majPhases();
$('#btn-scrape-all').addEventListener('click', async () => {
  const phases = phasesImpotsCochees();
  if (!phases) return;
  if (
    !(await confirmer(
      `Récupérer les documents Impôts de tous les clients ?\n${resumePhases()}, pour ${pluriel(clientsAll.length, 'client')}. Un captcha sera à saisir pour chaque compte du cabinet. Les clients récupérés depuis moins de 12 h sont ignorés.`,
      'Tout récupérer',
    ))
  )
    return;
  try {
    const r = await api('/api/scrape-all', { method: 'POST', body: JSON.stringify(phases) });
    let msg = `Récupération lancée : ${pluriel(r.total, 'client')} sur ${pluriel(r.cabinets, 'compte')}.`;
    if (r.ignores) msg += ` ${r.ignores} déjà à jour, ${r.ignores > 1 ? 'ignorés' : 'ignoré'}.`;
    toast(msg, 'ok');
    majEtatGlobal(true);
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#btn-stop-all').addEventListener('click', async () => {
  try {
    // Arrêt de la source IMPÔTS seulement : les autres organismes continuent.
    await api('/api/scrape-all/stop', { method: 'POST', body: JSON.stringify({ source: 'impots' }) });
    toast("Arrêt demandé. Le client en cours est terminé d'abord.", 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
});
function majEtatGlobal(enCours) {
  $('#btn-scrape-all').disabled = enCours;
  $('#btn-stop-all').hidden = !enCours;
}
// ---- Sondes periodiques -----------------------------------------------------
// Toutes les sondes de l'interface passaient par un setInterval inconditionnel : elles
// tournaient onglet navigateur cache, sans recuperation en cours, sur des sections non
// affichees — environ 350 requetes/minute par onglet ouvert, chacune traversant
// l'authentification puis SQLite (synchrone, donc sur la boucle d'evenements).
//
// `sonde()` corrige deux choses :
//  - onglet cache (document.hidden) : le minuteur est reellement arrete, avec un appel
//    de rattrapage immediat au retour de l'utilisateur ;
//  - `actifSi` : le minuteur continue de battre (cout nul) mais la requete n'est
//    emise que si la condition est vraie — section affichee, recuperation en cours...
function sonde(fn, ms, { actifSi } = {}) {
  let id = null;
  const demarrer = () => {
    if (id === null) id = setInterval(() => (!actifSi || actifSi()) && fn(), ms);
  };
  const arreter = () => {
    if (id !== null) {
      clearInterval(id);
      id = null;
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return arreter();
    if (!actifSi || actifSi()) fn(); // rattrapage : pas d'attente d'un cycle complet
    demarrer();
  });
  if (!document.hidden) demarrer();
  return { demarrer, arreter };
}

// Signal maitre : /api/status est la sonde la moins couteuse (un Set en memoire, aucune
// requete SQL de liste). Elle tourne donc en permanence et sert de reveil aux autres —
// y compris pour une tournee declenchee par le PLANIFICATEUR, sans action utilisateur.
let quelqueChoseTourne = false;
// Liste brute des cles « en cours » (`impots`, `carmf:12`, `all`...). Publiee en global
// et DIFFUSEE a chaque changement : les sections URSSAF et caisses en avaient chacune
// leur propre sonde /api/status toutes les 6 s (5 sondes redondantes, 60 requetes/minute)
// alors qu'elles lisaient exactement la meme reponse que celle-ci.
let sourcesEnCours = [];
async function suivreEtat() {
  try {
    const s = await api('/api/status');
    const liste = Array.isArray(s.enCours) ? s.enCours : [];
    const change = liste.join(',') !== sourcesEnCours.join(',');
    sourcesEnCours = liste;
    quelqueChoseTourne = liste.length > 0 || !!s.saisie;
    majEtatGlobal(liste.includes('all'));
    // Sur changement uniquement : les abonnes se remettent a jour aussitot, sans
    // attendre leur propre cycle — donc plus reactif qu'avant, et sans requete.
    if (change) dispatchEvent(new CustomEvent('etat-sources', { detail: liste }));
  } catch {
    /* ignore */
  }
}
sonde(suivreEtat, 4000);
// Plus rien ne tourne : un dernier relevé de l'avancement, qui déclenche la relecture des tableaux.
addEventListener('etat-sources', (e) => e.detail.length || suivreProgression());

// ---- Documents ----
const dialogDocs = $('#dialog-docs');
// ---- Habilitations (tableau par compte espace pro) ----
// Reutilise la modale #dialog-docs : liste des tableaux deja telecharges + bouton pour
// en recuperer un nouveau (ouvre une session captcha cote serveur).
async function ouvrirHabilitations(id, nom) {
  $('#docs-titre').textContent = `Habilitations de ${nom || 'ce compte'}`;
  const ul = $('#docs-liste');
  ul.innerHTML = '<li class="vide">Chargement…</li>';
  dialogDocs.showModal();
  try {
    const files = await api(`/api/cabinets/${id}/habilitations`);
    ul.innerHTML = `<li><button type="button" class="btn small primary" data-hab-run="${id}"><i class="ph ph-download-simple"></i> Récupérer le tableau maintenant</button></li>`;
    if (!files.length) {
      ul.innerHTML += '<li class="vide">Aucun tableau téléchargé pour l’instant.</li>';
    } else {
      for (const f of files) {
        const li = document.createElement('li');
        li.innerHTML = `<span><span class="lib">${esc(f.nom)}</span><br/>
          <span class="date">${fmtDate(f.modifie)}</span></span>
          <a class="btn small" href="/api/cabinets/${id}/habilitations/file?name=${encodeURIComponent(f.nom)}" target="_blank" rel="noopener">Ouvrir</a>`;
        ul.appendChild(li);
      }
    }
  } catch (err) {
    ul.innerHTML = `<li class="vide">${esc(err.message)}</li>`;
  }
}
$('#docs-liste').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-hab-run]');
  if (!btn) return;
  const id = Number(btn.dataset.habRun);
  btn.disabled = true;
  btn.textContent = '…';
  if (remoteBrowser) toast('Fenêtre impôts ouverte côté serveur : clique sur « Captcha » (en haut) pour saisir le captcha.', 'ok');
  try {
    await api(`/api/cabinets/${id}/habilitations`, { method: 'POST' });
    toast('Récupération lancée. Saisis le captcha : le tableau se téléchargera ensuite.', 'ok');
    majEtatGlobal(true);
    dialogDocs.close();
  } catch (err) {
    toast(err.message, 'err');
    btn.disabled = false;
    btn.textContent = 'Récupérer le tableau maintenant';
  }
});

// ---- Liste noire (clients supprimés, protégés de la synchro) ----------------
// Helper GLOBAL (impôts prefix 'imp' + URSSAF prefix 'u' via urssaf.js).
async function chargerListeNoire(apiBase, prefix) {
  try {
    const lignes = await api(`${apiBase}/liste-noire`);
    const table = $(`#${prefix}-ln-table`);
    if (!table) return;
    table.querySelector('tbody').innerHTML = lignes
      .map(
        (l) => `
      <tr>
        <td>${esc(l.nom || '—')}</td>
        <td class="siret">${esc(l.siret)}</td>
        <td class="num">${l.nb_docs || ''}</td>
        <td>${fmtJour(l.ajoute_le)}</td>
        <td><button type="button" class="btn small" data-ln-reintegrer="${l.id}" data-ln-base="${apiBase}" data-ln-prefix="${prefix}">Réintégrer</button></td>
      </tr>`,
      )
      .join('');
    table.hidden = !lignes.length;
    const vide = $(`#${prefix}-ln-vide`);
    if (vide) vide.hidden = !!lignes.length;
    const compte = $(`#${prefix}-ln-compte`);
    if (compte) compte.textContent = lignes.length || '';
  } catch {
    /* ignore */
  }
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-ln-reintegrer]');
  if (!btn) return;
  btn.disabled = true;
  try {
    const r = await api(`${btn.dataset.lnBase}/liste-noire/${btn.dataset.lnReintegrer}/reintegrer`, { method: 'POST' });
    toast(
      `${r.nom || 'Client'} réintégré${r.documents ? ` avec ${pluriel(r.documents, 'document')}` : ''}${r.sans_cabinet ? '. Pense à le rattacher à un compte' : ''}.`,
      'ok',
    );
    chargerListeNoire(btn.dataset.lnBase, btn.dataset.lnPrefix);
    if (btn.dataset.lnPrefix === 'imp') chargerClients();
    else window.dispatchEvent(new Event('urssaf-rafraichir'));
  } catch (err) {
    toast(err.message, 'err');
    btn.disabled = false;
  }
});

// ---- Historique des récupérations -------------------------------------------
// Présentation façon « récupération en cours » : les lignes (1 par client) sont
// regroupées en SESSIONS (écart > 30 min = nouvelle récupération), chacune rendue
// comme le panneau d'avancement : barre, compteur, badges succès/échecs, détail.
// Helper GLOBAL : utilisé aussi par source-ui.js et urssaf.js.
const HIST_PAUSE_MIN = 30;
const HIST_PAR_PAGE = 8;
function renderHistorique(el, runs) {
  if (!el) return;
  const limite = Number(el.dataset.limite) || HIST_PAR_PAGE;
  const tries = [...runs].sort((a, b) => String(b.lance_le || '').localeCompare(String(a.lance_le || '')));
  const sessions = [];
  let s = null;
  for (const r of tries) {
    const t = new Date(String(r.lance_le || '').replace(' ', 'T') + 'Z').getTime() || 0;
    if (!s || s.minMs - t > HIST_PAUSE_MIN * 60 * 1000) {
      s = { runs: [], minMs: t, maxMs: t };
      sessions.push(s);
    }
    s.runs.push(r);
    s.minMs = Math.min(s.minMs, t);
    s.maxMs = Math.max(s.maxMs, t);
  }
  if (!sessions.length) {
    el.innerHTML = '<p class="vide">Aucune récupération pour l\'instant.</p>';
    return;
  }
  const libStatut = (r) => ({ echec: 'Échec sans explication du site', echec_mdp: 'Mot de passe refusé' })[r.statut] || r.statut;
  const html = sessions
    .slice(0, limite)
    .map((se) => {
      const ok = se.runs.filter((r) => r.statut === 'succes');
      const ko = se.runs.filter((r) => r.statut !== 'succes');
      const docs = se.runs.reduce((n, r) => n + (r.nb_docs || 0), 0);
      const pct = Math.round((ok.length / se.runs.length) * 100);
      const dureeMin = Math.round((se.maxMs - se.minMs) / 60000);
      const duree = dureeMin >= 60 ? `, ${Math.floor(dureeMin / 60)} h ${String(dureeMin % 60).padStart(2, '0')}` : dureeMin > 0 ? `, ${dureeMin} min` : '';
      return `
    <div class="hist-session">
      <div class="hist-tete">
        <strong>${new Date(se.minMs).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</strong>
        <span>${pluriel(se.runs.length, 'client')}, ${pluriel(docs, 'nouveau document', 'nouveaux documents')}${duree}</span>
      </div>
      <div class="hist-resume">
        <div class="progress-barre"><div class="progress-fill" style="width:${pct}%"></div></div>
        <span class="progress-compteur">${ok.length} / ${se.runs.length}</span>
      </div>
      <div class="hist-bilan">
        ${ok.length ? `<span class="statut ok"><i class="ph ph-check" aria-hidden="true"></i>${ok.length} à jour</span>` : ''}
        ${ko.length ? `<span class="statut ko"><i class="ph ph-warning" aria-hidden="true"></i>${ko.length} en échec</span>` : ''}
      </div>
      ${
        ko.length
          ? `<details class="hist-echecs"><summary>Détail des échecs</summary><ul>${ko
              .map((r) => `<li><strong>${esc(r.client_nom || '—')}</strong> ${esc(r.message || libStatut(r))}</li>`)
              .join('')}</ul></details>`
          : ''
      }
    </div>`;
    })
    .join('');
  const reste = sessions.length - limite;
  el.innerHTML =
    html +
    (reste > 0
      ? `<div class="hist-plus"><button type="button" class="btn small" data-hist-plus>Afficher les ${Math.min(reste, HIST_PAR_PAGE)} précédentes</button></div>`
      : '');
  el.querySelector('[data-hist-plus]')?.addEventListener('click', () => {
    el.dataset.limite = limite + HIST_PAR_PAGE;
    renderHistorique(el, runs);
  });
}

const chargerRuns = historique('imp', async () => renderHistorique($('#hist-impots'), await api('/api/runs')));

// ---- Suivi d'avancement (journal en direct) -------------------------------
let progressMasque = false;
let dernierDemarrage = null;
let recupEnCours = false;
async function suivreProgression() {
  let p;
  try {
    p = await api('/api/progress');
  } catch {
    return;
  }
  if (p.demarre_le && p.demarre_le !== dernierDemarrage) {
    dernierDemarrage = p.demarre_le;
    progressMasque = false;
  }
  if (p.actif) recupEnCours = true;
  else if (recupEnCours) {
    recupEnCours = false;
    rafraichir();
  } // fin de recup -> rafraichit les tableaux
  const nomsActifs = (p.actives || []).map((s) => SOURCES.find((o) => o.key === s)?.label || s);
  majPrevenir();
  $('#avancement').hidden = !p.actif || ongletActif === 'dashboard';
  $('#avancement-nom').textContent = nomsActifs.length > 1 ? `${nomsActifs.length} organismes` : nomsActifs[0] || 'Récupération';
  $('#avancement-fill').style.width = `${p.total > 0 ? Math.round((p.fait / p.total) * 100) : 0}%`;
  $('#avancement-compteur').textContent = p.total ? `${p.fait} / ${p.total}` : '';
  // Le panneau d'avancement ne s'affiche que sur le tableau de bord.
  const aMontrer = (p.actif || (p.fini_le && p.resultats.length > 0)) && !progressMasque && ongletActif === 'dashboard';
  $('#panel-progress').hidden = !aMontrer;
  if (!aMontrer) return;
  const pct = p.total > 0 ? Math.round((p.fait / p.total) * 100) : 0;
  $('#progress-fill').style.width = pct + '%';
  $('#progress-compteur').textContent = `${p.fait} / ${p.total}`;
  // Plusieurs organismes peuvent tourner en parallèle : on nomme ceux qui sont actifs.
  if (p.actif) {
    $('#progress-titre').textContent = `${nomsActifs.length ? `${nomsActifs.join(', ')} : r` : 'R'}écupération en cours`;
    $('#progress-courant').textContent = p.courant ? `Client en cours : ${p.courant}` : '';
    $('#progress-masquer').hidden = true;
  } else {
    $('#progress-titre').textContent = 'Récupération terminée';
    $('#progress-courant').textContent = '';
    $('#progress-masquer').hidden = false;
  }
  // Détail par organisme (barre + compteur + client en cours), utile dès qu'il y en a
  // plusieurs dans la même fenêtre ; masqué s'il n'y en a qu'un (affichage inchangé).
  const detail = $('#progress-sources');
  const parSource = Object.values(p.sources || {});
  if (detail) {
    detail.hidden = parSource.length < 2;
    detail.innerHTML = detail.hidden
      ? ''
      : parSource
          .map((s) => {
            const pc = s.total > 0 ? Math.min(100, Math.round((s.fait / s.total) * 100)) : 0;
            const etat = s.actif ? (s.courant ? esc(s.courant) : 'démarrage…') : 'terminé';
            return `<div class="progress-src">
              <span class="progress-src-nom">${esc(SOURCES.find((o) => o.key === s.source)?.label || s.source)}</span>
              <div class="progress-barre"><div class="progress-fill" style="width:${pc}%"></div></div>
              <span class="progress-compteur">${s.fait} / ${s.total}</span>
              <span class="aide progress-src-etat">${etat}</span>
            </div>`;
          })
          .join('');
  }
  // Un lot s'arrête d'ici ; un client seul se termine de lui-même.
  rendreSiChange(
    $('#progress-arrets'),
    parSource
      .filter((s) => s.actif && s.total > 1)
      .map(
        (s) =>
          `<button type="button" class="btn small" data-arreter="${esc(s.source)}">Arrêter ${esc(SOURCES.find((o) => o.key === s.source)?.label || s.source)}</button>`,
      )
      .join(''),
  );
  const ok = p.resultats.filter((r) => r.ok);
  const ko = p.resultats.filter((r) => !r.ok);
  let bilan = `<span class="statut ok"><i class="ph ph-check" aria-hidden="true"></i>${ok.length} à jour</span> `;
  if (ko.length) {
    bilan += `<span class="statut ko"><i class="ph ph-warning" aria-hidden="true"></i>${ko.length} en échec</span>`;
    bilan += '<ul class="progress-echecs">' + ko.map((r) => `<li><strong>${esc(r.nom)}</strong> ${esc(r.message)}</li>`).join('') + '</ul>';
  }
  $('#progress-bilan').innerHTML = bilan;
  const logEl = $('#progress-log');
  const enBas = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
  logEl.textContent = p.logs.join('\n');
  if (enBas) logEl.scrollTop = logEl.scrollHeight;
}
$('#progress-arrets').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-arreter]');
  if (!b) return;
  b.disabled = true;
  try {
    await api('/api/scrape-all/stop', { method: 'POST', body: JSON.stringify({ source: b.dataset.arreter }) });
    toast("Arrêt demandé. Le client en cours est terminé d'abord.", 'ok');
    dernierRendu.delete($('#progress-arrets')); // bouton neuf au prochain lot
  } catch (err) {
    b.disabled = false;
    toast(err.message, 'err');
  }
});
$('#progress-masquer').addEventListener('click', () => {
  progressMasque = true;
  $('#panel-progress').hidden = true;
});

// ---- Captcha impôts relayée dans le portail ---------------------------------
// L'image est capturée par le robot ; le code tapé ici est recopié dans la vraie
// page de connexion. Le bandeau s'affiche sur TOUS les onglets (action requise).
let captchaVisible = false;
let codeAttendu = false; // porté par le titre de l'onglet
let codeAnnonce = ''; // captcha déjà signalée
const aideCaptchaDefaut = $('#captcha-aide')?.textContent || '';
async function suivreCaptcha() {
  try {
    const c = await api('/api/captcha');
    const p = $('#panel-captcha');
    if (!p) return;
    if (codeAttendu !== !!c.actif) {
      codeAttendu = !!c.actif;
      titrer();
    }
    if (c.actif && c.depuis !== codeAnnonce) {
      codeAnnonce = c.depuis;
      prevenir('Un code est à saisir', 'La récupération en cours l’attend pour continuer.');
    }
    if (c.actif) {
      const reste = c.expire ? Math.max(1, Math.ceil((Date.parse(c.expire) - Date.now()) / 60000)) : 0;
      $('#captcha-reste').textContent = reste ? `Encore ${reste} min pour le saisir` : '';
      // Image = captcha impots ; sans image = code recu par e-mail (CARCDSF).
      const img = $('#captcha-img');
      img.hidden = !c.image;
      $('#captcha-rafraichir').hidden = !c.image;
      if (c.image && img.src !== c.image) img.src = c.image;
      $('#captcha-titre').textContent = c.titre || 'Captcha impôts : recopie le code';
      $('#captcha-aide').textContent = c.message || aideCaptchaDefaut;
      if (!captchaVisible) {
        captchaVisible = true;
        p.hidden = false;
        $('#captcha-code').value = '';
        $('#captcha-msg').textContent = '';
        // Une fenêtre ouverte rendrait le code impossible à saisir. La fiche se referme sans rien
        // perdre ; un formulaire en cours de saisie, non : on prévient.
        $('#fiche-client').close();
        if (document.querySelector('dialog:modal')) toast('Un code est à saisir : ferme cette fenêtre.', 'err');
        $('#captcha-code').focus();
      }
    } else if (captchaVisible) {
      captchaVisible = false;
      p.hidden = true;
    }
  } catch {
    /* ignore */
  }
}
async function validerCaptcha() {
  const code = $('#captcha-code').value.trim();
  if (!code) return;
  $('#captcha-valider').disabled = true;
  $('#captcha-msg').textContent = 'Envoi du code…';
  try {
    const r = await api('/api/captcha', { method: 'POST', body: JSON.stringify({ code }) });
    if (r.connecte) {
      $('#captcha-msg').textContent = 'Connecté. La récupération continue.';
      toast('Captcha validée, connexion réussie.', 'ok');
    } else if (r.refuse) {
      $('#captcha-msg').textContent = r.error || 'Code refusé. Une nouvelle image est affichée.';
      if (r.image) $('#captcha-img').src = r.image;
      $('#captcha-code').value = '';
      $('#captcha-code').focus();
    } else if (r.error) {
      $('#captcha-msg').textContent = r.error;
    }
  } catch (err) {
    $('#captcha-msg').textContent = err.message;
  } finally {
    $('#captcha-valider').disabled = false;
  }
}
$('#captcha-valider')?.addEventListener('click', validerCaptcha);
$('#captcha-code')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') validerCaptcha();
});
$('#captcha-rafraichir')?.addEventListener('click', async () => {
  try {
    const r = await api('/api/captcha/rafraichir', { method: 'POST' });
    if (r.image) $('#captcha-img').src = r.image;
  } catch {
    /* ignore */
  }
});
// La captcha ne peut apparaitre que pendant une recuperation. Hors tournee, cette
// sonde interrogeait le serveur 20 fois par minute pour rien.
// `captchaVisible` maintient la sonde active tant que le panneau est affiche, meme si
// la tournee se termine (l'utilisateur doit pouvoir voir le panneau se refermer).
sonde(suivreCaptcha, 3000, { actifSi: () => quelqueChoseTourne || captchaVisible });

// ---- Prévenir quelqu'un qui travaille ailleurs ------------------------------
// Pendant une récupération, l'onglet caché garde un relevé lent : le titre change, et une
// notification du navigateur part si la personne l'a demandé. Rien hors récupération, ni aucun nom
// de client dans la notification (elle s'affiche aussi écran verrouillé).
const notifiable = 'Notification' in window && isSecureContext;
function prevenir(titre, corps) {
  if (!document.hidden || !notifiable || Notification.permission !== 'granted') return;
  const n = new Notification(titre, { body: corps, tag: 'portail' });
  n.onclick = () => {
    window.focus();
    n.close();
  };
}
const majPrevenir = () => ($('#btn-prevenir').hidden = !notifiable || Notification.permission !== 'default' || !quelqueChoseTourne);
$('#btn-prevenir').addEventListener('click', async () => {
  const r = await Notification.requestPermission();
  majPrevenir();
  toast(
    r === 'granted'
      ? 'Tu seras prévenu si un code est à saisir, et à la fin.'
      : 'Le navigateur refuse les notifications. Le titre de l’onglet changera quand même.',
    r === 'granted' ? 'ok' : '',
  );
});
setInterval(async () => {
  if (!document.hidden || !quelqueChoseTourne) return;
  await suivreCaptcha();
  await suivreEtat();
  if (quelqueChoseTourne) return;
  const p = await api('/api/progress').catch(() => null);
  const ko = p?.resultats.filter((r) => !r.ok).length;
  if (p) prevenir('Récupération terminée', `${p.resultats.length - ko} à jour${ko ? `, ${ko} en échec` : ''}`);
}, 10000);

// ---- Documents (onglet global) --------------------------------------------
let tousDocs = [];
let pageDocs = 1;
let filtreDocs = '';
let filtreAnnee = '';
const DOCS_PAR_PAGE = 20;

// Année d'un document : date du document (carpimko), sinon année (20xx) dans le
// libellé / nom de fichier, sinon année de récupération.
function anneeDoc(d) {
  if (d.date_doc && /^\d{4}/.test(d.date_doc)) return d.date_doc.slice(0, 4);
  const m = `${d.libelle || ''} ${d.fichier || ''}`.match(/\b(20\d{2})\b/);
  if (m) return m[1];
  if (d.recupere_le && /^\d{4}/.test(d.recupere_le)) return d.recupere_le.slice(0, 4);
  return '—';
}
// Beaucoup de libellés commencent par la date du document (« JJ/MM/AAAA — objet » URSSAF/
// CARPIMKO, « Message JJ/MM/AAAA objet » / « PJ JJ/MM/AAAA nom » impôts) : on l'extrait pour
// la colonne Date (plus parlante que la date de récupération) et on nettoie le libellé.
// Renvoie { _date (affichage), _cle (tri AAAA-MM-JJ), _libelle }.
function infoDoc(d) {
  const brut = d.libelle || (d.fichier ? d.fichier.split(/[\\/]/).pop() : '—');
  const m = brut.match(/^(Message|PJ)?\s*(\d{2})\/(\d{2})\/(\d{4})\s*(?:—\s*)?(.*)$/);
  if (m) {
    const genre = { Message: 'Message', PJ: 'Pièce jointe' }[m[1]];
    const reste = [genre, m[5].replace(/\.pdf$/i, '')].filter(Boolean).join(' : ');
    return { _date: `${m[2]}/${m[3]}/${m[4]}`, _cle: `${m[4]}-${m[3]}-${m[2]}`, _libelle: reste || brut };
  }
  return { _date: d.recupere_le ? new Date(d.recupere_le + 'Z').toLocaleDateString('fr-FR') : '—', _cle: String(d.recupere_le || ''), _libelle: brut };
}
function remplirAnnees() {
  const sel = $('#docs-filtre-annee');
  if (!sel) return;
  const annees = [...new Set(tousDocs.map((d) => d._annee).filter((a) => a && a !== '—'))].sort((a, b) => b.localeCompare(a));
  const cur = sel.value;
  sel.innerHTML = '<option value="">Toutes les années</option>' + annees.map((a) => `<option value="${a}">${a}</option>`).join('');
  sel.value = annees.includes(cur) ? cur : '';
}

function norm(s) {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

// Liste centrale des sources agrégées (Documents, Clients, Tableau de bord).
// Ajouter une caisse ici suffit pour qu'elle apparaisse dans toutes les vues transverses.
const SOURCES = [
  {
    key: 'impots',
    label: 'Impôts',
    clients: '/api/clients',
    docs: '/api/documents',
    runs: '/api/runs',
    cleId: 'siret',
    hrefDoc: (d) => `/api/documents/file?path=${encodeURIComponent(d.fichier)}`,
  },
  {
    key: 'urssaf',
    label: 'URSSAF',
    clients: '/api/urssaf/clients',
    docs: '/api/urssaf/documents',
    runs: '/api/urssaf/runs',
    cleId: 'siret',
    hrefDoc: (d) => `/api/urssaf/documents/${d.id}/file`,
  },
  {
    key: 'carpimko',
    label: 'CARPIMKO',
    clients: '/api/carpimko/clients',
    docs: '/api/carpimko/documents',
    runs: '/api/carpimko/runs',
    cleId: 'login',
    hrefDoc: (d) => `/api/carpimko/documents/${d.id}/file`,
  },
  {
    key: 'carmf',
    label: 'CARMF',
    clients: '/api/carmf/clients',
    docs: '/api/carmf/documents',
    runs: '/api/carmf/runs',
    cleId: 'login',
    hrefDoc: (d) => `/api/carmf/documents/${d.id}/file`,
  },
  {
    key: 'carcdsf',
    label: 'CARCDSF',
    clients: '/api/carcdsf/clients',
    docs: '/api/carcdsf/documents',
    runs: '/api/carcdsf/runs',
    cleId: 'login',
    hrefDoc: (d) => `/api/carcdsf/documents/${d.id}/file`,
  },
  {
    key: 'carpv',
    label: 'CARPV',
    clients: '/api/carpv/clients',
    docs: '/api/carpv/documents',
    runs: '/api/carpv/runs',
    cleId: 'login',
    hrefDoc: (d) => `/api/carpv/documents/${d.id}/file`,
  },
  {
    key: 'ir',
    label: 'Impôt sur le revenu',
    clients: '/api/ir/clients',
    docs: '/api/ir/documents',
    runs: '/api/ir/runs',
    cleId: 'login',
    hrefDoc: (d) => `/api/ir/documents/${d.id}/file`,
  },
];

$('#docs-filtre-source').insertAdjacentHTML('beforeend', SOURCES.map((s) => `<option value="${s.key}">${esc(s.label)}</option>`).join(''));

async function chargerDocuments() {
  try {
    const listesDocs = await Promise.all(SOURCES.map((s) => api(s.docs).catch(() => [])));
    tousDocs = SOURCES.flatMap((s, i) => listesDocs[i].map((d) => ({ ...d, source: s.label, _src: s.key, _href: s.hrefDoc(d) }))).map((d) => ({
      ...d,
      _annee: anneeDoc(d),
      ...infoDoc(d),
    }));
    // Classement par année (du plus récent au plus ancien), puis par date du document.
    tousDocs.sort((a, b) => b._annee.localeCompare(a._annee) || b._cle.localeCompare(a._cle));
    remplirAnnees();
  } catch {
    tousDocs = [];
  }
  rendreDerniersDocuments();
  afficherPageDocs();
  calculerManquants();
}
// Récupérés depuis N jours, à compter du matin : 0 = aujourd'hui, 1 = depuis hier matin (la nuit comprise).
function recusDepuis(jours) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - jours);
  const seuil = d.toISOString().slice(0, 19).replace('T', ' '); // recupere_le est en UTC
  return (doc) => String(doc.recupere_le || '') >= seuil;
}
function docsAffiches() {
  let liste = tousDocs;
  if (filtreAnnee) liste = liste.filter((d) => d._annee === filtreAnnee);
  const src = $('#docs-filtre-source').value;
  if (src) liste = liste.filter((d) => d._src === src);
  const recus = $('#docs-filtre-recus').value;
  if (recus) liste = liste.filter(recusDepuis(Number(recus)));
  const fPaiement = $('#docs-filtre-paiement').value;
  if (fPaiement) liste = liste.filter((d) => d.paiement === fPaiement);
  if (filtreDocs) {
    const q = norm(filtreDocs);
    liste = liste.filter((d) =>
      norm(
        `${d.client_nom || ''} ${d.libelle || ''} ${d._libelle || ''} ${d._date || ''} ${d.fichier || ''} ${d.recupere_le || ''} ${d.source || ''} ${d._annee || ''}`,
      ).includes(q),
    );
  }
  return liste;
}
function afficherPageDocs() {
  const liste = docsAffiches();
  const tbody = $('#table-docs tbody');
  if (!tbody) return;
  majVide($('#vide-docs-all'), {
    total: tousDocs.length,
    affiches: liste.length,
    rien: "Aucun document récupéré pour l'instant.",
    table: $('#table-docs'),
  });
  const nbPages = Math.max(1, Math.ceil(liste.length / DOCS_PAR_PAGE));
  if (pageDocs > nbPages) pageDocs = nbPages;
  if (pageDocs < 1) pageDocs = 1;
  const debut = (pageDocs - 1) * DOCS_PAR_PAGE;
  rendreSiChange(
    tbody,
    liste
      .slice(debut, debut + DOCS_PAR_PAGE)
      .map((d) => {
        const cle = `${d._src}:${d.id}`;
        return `<tr${docsSelection.has(cle) ? ' class="selectionne"' : ''}>
      <td><label class="case"><input type="checkbox" data-doc-coche="${cle}" aria-label="Sélectionner ${esc(d._libelle)} de ${esc(d.client_nom || '')}" ${docsSelection.has(cle) ? 'checked' : ''} /></label></td>
      <td><a class="lien-ligne" href="${d._href}" target="_blank" rel="noopener">${esc(d._libelle || '—')}</a> ${badgePaiementCfe(d.paiement)}</td>
      <td>${nomClient(d._src, d.client_id, d.client_nom)}</td>
      <td>${esc(d.source || '—')}</td>
      <td><span class="date">${esc(d._date || '—')}</span></td>
    </tr>`;
      })
      .join(''),
  );
  majBoutonZip();
  renderPagination(
    $('#pagination-docs'),
    pageDocs,
    nbPages,
    (p) => {
      pageDocs = p;
      afficherPageDocs();
    },
    liste.length,
  );
}
// ---- Recherche globale : clients d'abord, documents ensuite -------------------------
// Entrée ouvre la proposition choisie (la première par défaut) ; « / » ou Ctrl+K y amènent.
(function rechercheGlobale() {
  const champ = $('#global-search');
  const liste = $('#global-resultats');
  let choix = [];
  let actif = 0;
  const fermer = () => {
    liste.hidden = true;
    champ.setAttribute('aria-expanded', 'false');
    champ.removeAttribute('aria-activedescendant');
  };
  function marquer(i) {
    actif = (i + choix.length) % choix.length;
    liste.querySelectorAll('[role=option]').forEach((o, k) => o.setAttribute('aria-selected', k === actif));
    champ.setAttribute('aria-activedescendant', `res-${actif}`);
    document.getElementById(`res-${actif}`).scrollIntoView({ block: 'nearest' });
  }
  function chercher() {
    const saisie = champ.value.trim();
    if (saisie.length < 2) return fermer();
    const mots = norm(saisie).split(/\s+/);
    const contient = (t) => mots.every((m) => t.includes(m));
    const clients = pcClients.filter((c) => contient(norm(`${c.nom} ${c.refs.map((r) => `${r.ident} ${r.nom}`).join(' ')}`)));
    const docs = tousDocs.filter((d) => contient(norm(`${d.client_nom || ''} ${d._libelle || ''} ${d.source} ${d._annee}`)));
    const numeroDossier = (d) => PORTEFEUILLE[d._src]?.clients.find((c) => c.id === d.client_id)?.[SOURCES.find((s) => s.key === d._src).cleId] || '';
    // Deux dossiers du même client chez un organisme : sans le numéro, leurs documents se confondent.
    const dossiers = new Map();
    for (const d of docs) dossiers.set(`${d.client_nom}|${d.source}`, (dossiers.get(`${d.client_nom}|${d.source}`) || new Set()).add(d.client_id));
    const numero = (d) => (dossiers.get(`${d.client_nom}|${d.source}`).size > 1 ? ` ${esc(numeroDossier(d))}` : '');
    choix = [
      ...clients.slice(0, 6).map((c) => ({
        html: `<b>${esc(c.nom)}</b><span>${c.refs.map((r) => `${esc(r.source)} ${esc(r.ident)}`).join(', ')}</span>`,
        ouvrir: () => ouvrirFiche(c.key),
      })),
      ...docs.slice(0, 5).map((d) => ({
        html: `<b>${esc(d._libelle)}</b><span>${esc(d.client_nom || '')}, ${esc(d.source)}${numero(d)}, ${esc(d._date)}</span>`,
        ouvrir: () => open(d._href, '_blank', 'noopener'),
      })),
      {
        html: `<b>${docs.length ? `Voir ${docs.length > 1 ? `les ${docs.length} documents` : 'le document'}` : 'Chercher dans les documents'}</b><span>« ${esc(saisie)} »</span>`,
        ouvrir() {
          aller('documents');
          $('#search-docs').value = saisie;
          $('#search-docs').dispatchEvent(new Event('input'));
          $('#search-docs').focus();
        },
      },
    ];
    const titre = (t) => `<li role="presentation" class="titre">${t}</li>`;
    const nbC = Math.min(clients.length, 6);
    liste.innerHTML = choix
      .map(
        (c, i) => `${i === 0 && nbC ? titre('Clients') : ''}${i === nbC ? titre('Documents') : ''}<li role="option" id="res-${i}" data-i="${i}">${c.html}</li>`,
      )
      .join('');
    liste.hidden = false;
    champ.setAttribute('aria-expanded', 'true');
    marquer(0);
  }
  function ouvrir(i) {
    const c = choix[i];
    fermer();
    champ.value = '';
    champ.blur();
    c?.ouvrir();
  }
  champ.addEventListener('input', chercher);
  champ.addEventListener('focus', chercher);
  addEventListener('portefeuille', () => !liste.hidden && !actif && chercher()); // listes arrivées pendant la frappe
  champ.addEventListener('blur', () => setTimeout(() => document.activeElement !== champ && fermer(), 120)); // laisse passer le clic sur une proposition
  champ.addEventListener('keydown', (e) => {
    if (liste.hidden) return;
    if (e.key === 'ArrowDown') marquer(actif + 1);
    else if (e.key === 'ArrowUp') marquer(actif - 1);
    else if (e.key === 'Enter') ouvrir(actif);
    else if (e.key === 'Escape') fermer();
    else return;
    e.preventDefault();
  });
  liste.addEventListener('mousedown', (e) => {
    const o = e.target.closest('[role=option]');
    e.preventDefault();
    if (o) ouvrir(Number(o.dataset.i));
  });
  addEventListener('keydown', (e) => {
    const raccourci = (e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !e.target.closest('input, textarea, select, dialog'));
    if (!raccourci || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    champ.focus();
  });
})();
$('#search-docs').addEventListener('input', (e) => {
  filtreDocs = e.target.value.trim();
  pageDocs = 1;
  afficherPageDocs();
});
$('#docs-filtre-annee')?.addEventListener('change', (e) => {
  filtreAnnee = e.target.value;
  pageDocs = 1;
  afficherPageDocs();
});
for (const id of ['source', 'recus', 'paiement'])
  $(`#docs-filtre-${id}`).addEventListener('change', () => {
    pageDocs = 1;
    // Le mode de paiement n'est lu que sur les avis d'impôts : ailleurs, le filtre n'a pas de sens.
    const src = $('#docs-filtre-source').value;
    const sansPaiement = !!src && src !== 'impots';
    if (sansPaiement) $('#docs-filtre-paiement').value = '';
    $('#docs-filtre-paiement').hidden = sansPaiement;
    afficherPageDocs();
  });

// ---- Avis manquants ---------------------------------------------------------
// Un avis annuel « attendu » : le client a reçu celui de l'an dernier. L'année en cours est la plus
// récente déjà reçue par quelqu'un (la campagne est ouverte) : aucun calendrier à tenir à jour.
const AVIS_ANNUELS = [
  { cle: 'cfe', source: 'impots', nom: 'CFE', forme: /^(?:avis )?CFE\s+(20\d\d)/i },
  { cle: 'tf', source: 'impots', nom: 'Taxe foncière', forme: /^(?:avis )?TF\s+(20\d\d)/i },
  { cle: 'ir', source: 'ir', nom: 'Impôt sur le revenu', forme: /^(?!.*(fonci|habitation|logements? vacant)).*avis/i },
  ...['carpimko', 'carmf', 'carcdsf', 'carpv'].map((s) => ({
    cle: s,
    source: s,
    nom: `Appel ${s.toUpperCase()}`,
    forme: /appels? de cotisations?/i,
  })),
];
let avisAttendus = []; // [{ ...type, annee, recus, manquants: [{ o, c }] }]
let avisChoisi = '';
let manquantsPage = 1;
function calculerManquants() {
  avisAttendus = AVIS_ANNUELS.flatMap((t) => {
    const o = SOURCES.find((s) => s.key === t.source);
    const annees = new Map(); // client -> années reçues
    let annee = 0;
    for (const d of tousDocs) {
      if (d._src !== t.source) continue;
      const m = String(d.libelle || '').match(t.forme);
      if (!m) continue;
      const a = Number(m[1] || d._annee) || 0;
      if (!annees.has(d.client_id)) annees.set(d.client_id, new Set());
      annees.get(d.client_id).add(a);
      annee = Math.max(annee, a);
    }
    if (!annee) return [];
    const suivis = (PORTEFEUILLE[t.source]?.clients || []).filter((c) => annees.has(c.id));
    const cause = t.cle + annee;
    const attendus = suivis.filter((c) => annees.get(c.id).has(annee - 1) && !annees.get(c.id).has(annee)).map((c) => ({ o, c }));
    const manquants = attendus.filter((x) => !enAttente(t.source, x.c.id, cause));
    return [
      {
        ...t,
        annee,
        cause,
        recus: suivis.filter((c) => annees.get(c.id).has(annee)).length,
        manquants,
        ecartes: attendus.filter((x) => !manquants.includes(x)),
      },
    ];
  });
  rendreAttendus();
  rendreManquants();
}
function rendreAttendus() {
  $('#dash-attendus').hidden = !avisAttendus.length;
  const part = (nb, classe) => (nb ? `<span class="${classe}" style="flex:${nb}"></span>` : '');
  rendreSiChange(
    $('#dash-attendus tbody'),
    avisAttendus
      .map(
        (t) => `<tr>
        <td><b>${esc(t.nom)} ${t.annee}</b></td>
        <td><div class="etat"><div class="etat-barre" aria-hidden="true">${part(t.recus, '')}${part(t.manquants.length, 'jamais')}</div>
          <span class="etat-texte">${pluriel(t.recus, 'reçu')}${t.manquants.length ? `, ${pluriel(t.manquants.length, 'manquant')}` : ''}</span></div></td>
        <td><div class="row-actions">${t.manquants.length ? `<button type="button" class="btn small" data-manquants="${t.cle}">Voir ${t.manquants.length > 1 ? `les ${t.manquants.length} manquants` : 'le manquant'}</button>` : ''}</div></td>
      </tr>`,
      )
      .join(''),
  );
}
$('#dash-attendus').addEventListener('click', (e) => {
  const b = e.target.closest('[data-manquants]');
  if (!b) return;
  avisChoisi = b.dataset.manquants;
  manquantsPage = 1;
  aller('documents/manquants');
  rendreManquants();
});
function rendreManquants() {
  const types = avisAttendus.filter((t) => t.manquants.length || t.ecartes.length);
  const total = types.reduce((n, t) => n + t.manquants.length, 0);
  $('#docs-manquants-compte').textContent = total || '';
  const t = types.find((x) => x.cle === avisChoisi) || types[0];
  $('#manquants-vide').hidden = !!t;
  for (const id of ['#manquants-types', '#manquants-aide', '#manquants-lot', '#table-manquants']) $(id).hidden = !t;
  if (!t) return void ($('#pagination-manquants').hidden = true);
  rendreSiChange(
    $('#manquants-types'),
    types
      .map(
        (x) =>
          `<button type="button" data-valeur="${x.cle}" aria-pressed="${x === t}">${esc(x.nom)} ${x.annee} <span class="compteur">${x.manquants.length}</span></button>`,
      )
      .join(''),
  );
  $('#manquants-aide').textContent = `Ces clients ont reçu celui de ${t.annee - 1}, pas encore celui de ${t.annee}.`;
  $('#manquants-lot').hidden = !t.manquants.length;
  $('#manquants-ecartes').hidden = !t.ecartes.length;
  $('#manquants-ecartes').textContent = `Reprendre ${t.ecartes.length > 1 ? `les ${t.ecartes.length} écartés` : 'l’écarté'}`;
  $('#manquants-lot').textContent = t.manquants.length > 1 ? `Récupérer les ${t.manquants.length}` : 'Récupérer';
  const par = 20;
  const pages = Math.max(1, Math.ceil(t.manquants.length / par));
  manquantsPage = Math.min(manquantsPage, pages);
  rendreSiChange(
    $('#table-manquants tbody'),
    [...t.manquants]
      .sort((a, b) => a.c.nom.localeCompare(b.c.nom))
      .slice((manquantsPage - 1) * par, manquantsPage * par)
      .map(
        ({ o, c }) => `<tr>
        <td class="nom">${lienClient(o.key, c)}</td>
        <td class="siret">${esc(c[o.cleId] || '')}</td>
        <td>${celluleEtat(c)}</td>
        <td><div class="row-actions"><button type="button" class="btn small" data-ecarter="${c.id}" title="Ce client ne recevra pas d’avis cette année">Ne plus attendre</button>${boutonClient(o.key, c)}</div></td>
      </tr>`,
      )
      .join(''),
  );
  renderPagination(
    $('#pagination-manquants'),
    manquantsPage,
    pages,
    (p) => {
      manquantsPage = p;
      rendreManquants();
    },
    t.manquants.length,
  );
}
$('#manquants-types').addEventListener('click', (e) => {
  const b = e.target.closest('[data-valeur]');
  if (!b) return;
  avisChoisi = b.dataset.valeur;
  manquantsPage = 1;
  rendreManquants();
  $(`#manquants-types [data-valeur="${avisChoisi}"]`).focus();
});
const avisAffiche = () => avisAttendus.find((x) => x.cle === $('#manquants-types [aria-pressed=true]').dataset.valeur);
$('#table-manquants').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ecarter]');
  if (!b) return;
  const t = avisAffiche();
  b.disabled = true;
  await deCote('/api/attentes', { source: t.source, client_id: b.dataset.ecarter, cause: t.cause, jusqu: `${t.annee + 2}-01-01` });
});
$('#manquants-ecartes').addEventListener('click', async () => {
  const t = avisAffiche();
  for (const x of t.ecartes) await deCote('/api/attentes/reprendre', { source: t.source, client_id: x.c.id, cause: t.cause });
});
$('#manquants-lot').addEventListener('click', () => {
  const t = avisAffiche();
  // Impôts : on ne cherche que l'avis qui manque, quelles que soient les cases de la page Impôts.
  const phases = t.source === 'impots' ? Object.fromEntries(Object.keys(NOMS_PHASES).map((k) => [k, k === t.cle])) : undefined;
  recupererEnsemble(
    t.manquants.filter((x) => etatClient(x.c) !== 'bloque'),
    { phases },
  );
});

// ---- Téléchargement en masse (ZIP) -----------------------------------------
// Cases à cocher (persistantes entre pages/filtres) ; le bouton prend la
// sélection si non vide, sinon TOUT le résultat filtré courant.
const docsSelection = new Set(); // clés `${source}:${id}`
function majBoutonZip() {
  const lib = $('#docs-zip-lib');
  if (!lib) return;
  const n = docsSelection.size;
  const tous = docsAffiches().length;
  lib.textContent = `Télécharger les ${pluriel(tous, 'document')} en ZIP`;
  $('#docs-zip').hidden = !!n || !tous;
  $('#docs-selection').hidden = !n;
  $('#docs-selection-nb').textContent = pluriel(n, 'document sélectionné', 'documents sélectionnés');
  const tout = $('#docs-cocher-tout');
  if (tout) {
    const affiches = docsAffiches();
    tout.checked = affiches.length > 0 && affiches.every((d) => docsSelection.has(`${d._src}:${d.id}`));
  }
}
$('#table-docs')?.addEventListener('change', (e) => {
  const cb = e.target.closest('input[data-doc-coche]');
  if (!cb) return;
  if (cb.checked) docsSelection.add(cb.dataset.docCoche);
  else docsSelection.delete(cb.dataset.docCoche);
  cb.closest('tr').classList.toggle('selectionne', cb.checked);
  majBoutonZip();
});
$('#docs-cocher-tout')?.addEventListener('change', (e) => {
  for (const d of docsAffiches()) {
    if (e.target.checked) docsSelection.add(`${d._src}:${d.id}`);
    else docsSelection.delete(`${d._src}:${d.id}`);
  }
  afficherPageDocs();
});
$('#docs-selection-vider').addEventListener('click', () => {
  docsSelection.clear();
  afficherPageDocs();
});
$('#docs-selection-zip').addEventListener('click', () => $('#docs-zip').click());
$('#docs-zip')?.addEventListener('click', async () => {
  const items = docsSelection.size
    ? [...docsSelection].map((c) => ({ source: c.split(':')[0], id: Number(c.split(':')[1]) }))
    : docsAffiches().map((d) => ({ source: d._src, id: d.id }));
  await telechargerZip(items, $('#docs-zip'));
  majBoutonZip();
});
// Le même téléchargement partout : items [{ source, id }], bouton désactivé pendant la préparation.
async function telechargerZip(items, btn) {
  if (!items.length) return toast('Aucun document à télécharger.', 'err');
  btn.disabled = true;
  toast(`Préparation du ZIP (${pluriel(items.length, 'document')})…`, 'ok');
  try {
    // 1) Le serveur valide la sélection et renvoie un lien ; 2) le navigateur suit ce lien et
    // enregistre l'archive (produite en flux) avec son gestionnaire de téléchargements. Avant,
    // tout le ZIP était gardé en mémoire dans la page : échec sur les gros volumes.
    const r = await fetch('/api/documents/zip/preparer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ items }),
    });
    const prep = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(prep.error || `Erreur ${r.status}`);
    const a = document.createElement('a');
    a.href = prep.url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(
      `Téléchargement de ${pluriel(prep.nb, 'document')} lancé${prep.manquants ? ` (${pluriel(prep.manquants, 'fichier')} introuvable sur le serveur, laissé de côté)` : ''}. Suis-le dans les téléchargements du navigateur.`,
      'ok',
    );
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

// ---- Messages (messagerie impôts sécurisée) -------------------------------
let tousMessages = [];
async function chargerMessages() {
  try {
    tousMessages = await api('/api/messages');
  } catch {
    tousMessages = [];
  }
  const nav = document.getElementById('nav-messages-count');
  if (nav) nav.textContent = tousMessages.length || '';
  afficherMessages();
}
// Libellé stocké = « Message JJ/MM/AAAA objet » : on en extrait la date du message
// (celle des impôts, pas celle de la récupération) et l'objet nettoyé.
function infoMessage(m) {
  const brut = (m.libelle || '').replace(/^Message\s*/, '');
  const md = brut.match(/^(\d{2})\/(\d{2})\/(\d{4})\s*(.*)$/);
  if (md) return { date: `${md[1]}/${md[2]}/${md[3]}`, cle: `${md[3]}-${md[2]}-${md[1]}`, objet: md[4] || brut };
  return { date: m.recupere_le ? new Date(m.recupere_le + 'Z').toLocaleDateString('fr-FR') : '—', cle: String(m.recupere_le || ''), objet: brut };
}
let msgPage = 1;
const MSG_PAR_PAGE = 25;
let msgOuvert = 0;
function afficherMessages() {
  const q = norm($('#msg-search')?.value || '');
  const liste = (q ? tousMessages.filter((m) => norm(`${m.client_nom || ''} ${m.libelle || ''}`).includes(q)) : tousMessages)
    .map((m) => ({ ...m, ...infoMessage(m) }))
    .sort((a, b) => b.cle.localeCompare(a.cle));
  const tb = $('#table-messages tbody');
  if (!tb) return;
  const totalPages = Math.max(1, Math.ceil(liste.length / MSG_PAR_PAGE));
  if (msgPage > totalPages) msgPage = totalPages;
  if (msgPage < 1) msgPage = 1;
  const debut = (msgPage - 1) * MSG_PAR_PAGE;
  rendreSiChange(
    tb,
    liste
      .slice(debut, debut + MSG_PAR_PAGE)
      .map(
        (m) => `<tr${m.id === msgOuvert ? ' class="ouverte"' : ''}>
      <td class="nom">${esc(m.client_nom || '—')}</td>
      <td><button type="button" class="lien-ligne" data-msg="${m.id}">${esc(m.objet)}</button>${m.pieces?.length ? ` <span class="ref"><i class="ph ph-paperclip" aria-hidden="true"></i> ${pluriel(m.pieces.length, 'pièce jointe', 'pièces jointes')}</span>` : ''}</td>
      <td class="date">${m.date}</td>
    </tr>`,
      )
      .join(''),
  );
  majVide($('#msg-vide'), {
    total: tousMessages.length,
    affiches: liste.length,
    rien: 'Aucun message. Coche « Messagerie » dans le choix des documents Impôts, puis lance une récupération.',
    table: $('#table-messages'),
  });
  const pag = $('#msg-pagination');
  if (pag)
    renderPagination(
      pag,
      msgPage,
      totalPages,
      (p) => {
        msgPage = p;
        afficherMessages();
      },
      liste.length,
    );
}
$('#msg-search')?.addEventListener('input', () => {
  msgPage = 1;
  afficherMessages();
});
// Assez large : le message s'ouvre à côté de la liste, qu'on continue de parcourir. Sinon, en fenêtre.
const deuxVolets = matchMedia('(min-width: 1200px)');
const lecture = $('#msg-lecture');
deuxVolets.addEventListener('change', () => lecture.close());
lecture.addEventListener('close', () => {
  msgOuvert = 0;
  afficherMessages();
});
$('#table-messages').addEventListener('click', async (e) => {
  const b = e.target.closest('tr')?.querySelector('[data-msg]');
  if (!b) return;
  const id = Number(b.dataset.msg);
  const m = tousMessages.find((x) => x.id === id);
  const inf = infoMessage(m);
  try {
    const r = await api(`/api/messages/${id}/texte`);
    $('#msg-lecture-titre').textContent = inf.objet;
    $('#msg-lecture-info').innerHTML = `${nomClient('impots', m.client_id, m.client_nom || 'Client inconnu')}, le ${esc(inf.date)}`;
    $('#msg-lecture-corps').textContent = r.texte || 'Ce message est vide.';
    $('#msg-lecture-pj').innerHTML = (m.pieces || [])
      .map(
        (p) =>
          `<a class="btn small" href="/api/documents/file?path=${encodeURIComponent(p.fichier)}" target="_blank" rel="noopener"><i class="ph ph-paperclip" aria-hidden="true"></i> ${esc(p.nom)}</a>`,
      )
      .join('');
    msgOuvert = id;
    afficherMessages();
    lecture.scrollTop = 0;
    if (!lecture.open) deuxVolets.matches ? lecture.show() : lecture.showModal();
    // show() déplace le focus : on le rend à la liste pour enchaîner les messages au clavier.
    if (deuxVolets.matches) document.querySelector(`[data-msg="${id}"]`)?.focus();
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ---- Vue « Clients » transverse : tous les documents d'un client, toutes sources -----
let pcClients = [];
let pcFiltre = '';
let pcPage = 1;
const pcSelection = new Set();
const PC_PAR_PAGE = 50;
const PC_ENDPOINTS = Object.fromEntries(SOURCES.map((s) => [s.label, s.clients]));
function hrefDoc(source, d) {
  const s = SOURCES.find((x) => x.label === source);
  return s ? s.hrefDoc(d) : '#';
}
let fusions = [];
async function chargerParClient() {
  fusions = await api('/api/fusions').catch(() => fusions);
  regrouperClients();
}
addEventListener('portefeuille', regrouperClients);
// Une fiche par personne ou société : même nom chez plusieurs organismes, ou fusion décidée à la main.
const GRAVITE = ['bloque', 'echec', 'corrige', 'succes', 'jamais'];
const pireDe = (refs) => [...refs].sort((a, b) => GRAVITE.indexOf(etatClient(a.client)) - GRAVITE.indexOf(etatClient(b.client)))[0];
// Filtre par organisme : l'état affiché et les actions groupées ne portent alors que sur lui.
$('#pc-filtre-source').insertAdjacentHTML('beforeend', SOURCES.map((s) => `<option value="${s.key}">${esc(s.label)}</option>`).join(''));
const pcRefs = (c) => {
  const s = $('#pc-filtre-source').value;
  return s ? c.refs.filter((r) => r.cle === s) : c.refs;
};
const pcPire = (c) => ($('#pc-filtre-source').value ? pireDe(pcRefs(c)) : c.pire);
function regrouperClients() {
  const fusionDe = new Map(); // une fusion manuelle prime sur le regroupement par nom
  for (const f of fusions) for (const m of f.membres) fusionDe.set(`${m.source}:${m.client_id}`, f);
  const groups = new Map();
  for (const s of SOURCES)
    for (const c of PORTEFEUILLE[s.key]?.clients || []) {
      const f = fusionDe.get(`${s.label}:${c.id}`);
      const key = f ? `fusion:${f.id}` : `nom:${norm(c.nom)}`;
      if (!groups.has(key)) groups.set(key, { nom: f ? f.nom : c.nom, key, fusionId: f ? f.id : null, refs: [], nb_docs: 0 });
      const g = groups.get(key);
      g.refs.push({ source: s.label, cle: s.key, id: c.id, ident: c[s.cleId] || '', nom: c.nom, client: c });
      g.nb_docs += c.nb_docs || 0;
    }
  pcClients = [...groups.values()].sort((a, b) => a.nom.localeCompare(b.nom));
  // L'état d'une fiche est celui de son organisme le plus en difficulté.
  for (const g of pcClients) g.pire = pireDe(g.refs);
  $('#nav-parclient-count').textContent = pcClients.length || '';
  for (const k of [...pcSelection]) if (!groups.has(k)) pcSelection.delete(k);
  rendreParClient();
  rendreResume();
}
function pcAffiches() {
  const q = norm(pcFiltre);
  const candidats = $('#pc-filtre-source').value ? pcClients.filter((c) => pcRefs(c).length) : pcClients;
  const liste = q ? candidats.filter((c) => norm(c.nom).includes(q) || c.refs.some((r) => String(r.ident || '').includes(pcFiltre))) : candidats;
  const filtre = $('#pc-filtre-etat');
  majSegments(
    filtre,
    liste.map((c) => pcPire(c).client),
  );
  return trierFiches(filtre.value ? liste.filter((c) => etatClient(pcPire(c).client) === filtre.value) : liste);
}
const trierFiches = triable($('#table-par-client'), () => {
  pcPage = 1;
  rendreParClient();
});
for (const id of ['#pc-filtre-etat', '#pc-filtre-source'])
  $(id).addEventListener('change', () => {
    pcPage = 1;
    rendreParClient();
  });
function majBoutonFusion() {
  const b = $('#pc-fusionner');
  if (b) {
    const n = pcSelection.size;
    b.disabled = n < 2;
    b.title = n < 2 ? 'Coche deux fiches du même client pour n’en faire qu’une' : '';
    $('#pc-selection').hidden = !n;
    const org = SOURCES.find((s) => s.key === $('#pc-filtre-source').value);
    $('#pc-selection-nb').textContent = pluriel(n, 'client') + (org ? `, ${org.label} seulement` : ''); // ce que feront les boutons
  }
}
function rendreParClient() {
  const liste = pcAffiches();
  const tb = $('#table-par-client tbody');
  if (!tb) return;
  const totalPages = Math.max(1, Math.ceil(liste.length / PC_PAR_PAGE));
  if (pcPage > totalPages) pcPage = totalPages;
  if (pcPage < 1) pcPage = 1;
  rendreSiChange(
    tb,
    liste
      .slice((pcPage - 1) * PC_PAR_PAGE, pcPage * PC_PAR_PAGE)
      .map((c) => {
        const pire = pcPire(c);
        const etat = etatClient(pire.client);
        return `<tr${pcSelection.has(c.key) ? ' class="selectionne"' : ''}>
      <td class="col-check"><label class="case"><input type="checkbox" class="pc-check" aria-label="Sélectionner ${esc(c.nom)}" data-key="${esc(c.key)}" ${pcSelection.has(c.key) ? 'checked' : ''}></label></td>
      <td class="nom"><button type="button" class="lien-ligne" data-pc="${esc(c.key)}">${esc(c.nom)}</button>${c.fusionId ? ' <span class="badge">Fusionné</span>' : ''}</td>
      <td class="refs">${c.refs.map((r) => `<span class="ref">${esc(r.source)} <span class="siret">${esc(r.ident)}</span></span>`).join(' ')}</td>
      <td class="num">${c.nb_docs}<span class="sur-tel">&nbsp;${c.nb_docs > 1 ? 'documents' : 'document'}</span></td>
      <td><span class="etat-client">${statut(etat)}${c.refs.length > 1 && ['bloque', 'echec'].includes(etat) ? `<span class="date">${esc(pire.source)}</span>` : ''}</span></td>
    </tr>`;
      })
      .join(''),
  );
  majVide($('#pc-vide'), {
    total: pcClients.length,
    affiches: liste.length,
    rien: "Aucun client pour l'instant. Ajoute le premier avec « Nouveau client ».",
    table: $('#table-par-client'),
  });
  const choisis = liste.filter((c) => pcSelection.has(c.key)).length;
  $('#pc-tout').checked = choisis > 0 && choisis === liste.length;
  $('#pc-tout').indeterminate = choisis > 0 && choisis < liste.length;
  majBoutonFusion();
  const pag = document.getElementById('pc-pagination');
  if (pag)
    renderPagination(
      pag,
      pcPage,
      totalPages,
      (p) => {
        pcPage = p;
        rendreParClient();
      },
      liste.length,
    );
}
// Fiche client : ses organismes (état, action) et tous ses documents.
let ficheOuverte = '';
let ficheDocs = [];
let ficheSource = ''; // organisme dont on montre les documents ('' : tous)
// Depuis la page d'un organisme : la fiche du client, sur les documents de cet organisme.
function ouvrirFicheDe(source, id) {
  const fiche = pcClients.find((c) => c.refs.some((r) => r.cle === source && r.id === id));
  if (fiche) ouvrirFiche(fiche.key, SOURCES.find((s) => s.key === source).label);
}
// Tous les organismes du client en un clic, sauf ceux dont le mot de passe est à corriger d'abord.
const ficheRecuperables = (c) =>
  c.refs
    .filter((r) => etatClient(r.client) !== 'bloque' && !sansCompte(r.cle, r.client))
    .map((r) => ({ o: SOURCES.find((s) => s.key === r.cle), c: r.client }));
$('#fiche-tout').addEventListener('click', () => recupererEnsemble(ficheRecuperables(pcClients.find((x) => x.key === ficheOuverte)), { demander: false }));
$('#fiche-zip').addEventListener('click', (e) =>
  telechargerZip(
    ficheDocs.filter((d) => !ficheSource || d.source === ficheSource).map((d) => ({ source: d._src, id: d.id })),
    e.currentTarget,
  ),
);
function rendreFiche() {
  const c = pcClients.find((x) => x.key === ficheOuverte);
  if (!c) return;
  $('#fiche-titre').textContent = c.nom;
  $('#fiche-separer').hidden = !c.fusionId;
  $('#fiche-tout').hidden = !ficheRecuperables(c).length;
  rendreSiChange(
    $('#fiche-organismes tbody'),
    c.refs
      .map(
        (r) => `<tr>
        <td class="nom">${esc(r.source)}</td>
        <td class="siret">${esc(r.ident)}${r.nom === c.nom ? '' : `<br /><span class="aide">${esc(r.nom)}</span>`}</td>
        <td>${celluleEtat(r.client, { complet: true })}</td>
        <td><div class="row-actions">
          ${aCorriger(r.client) ? relancerQuandMeme(r.client, `class="btn small" data-pf="recuperer:${r.cle}:${r.id}"`) : `<button type="button" class="btn small" data-pf="editer:${r.cle}:${r.id}" aria-label="Modifier : ${esc(r.source)}">Modifier</button>`}
          ${boutonClient(r.cle, r.client)}
        </div></td>
      </tr>`,
      )
      .join(''),
  );
}
addEventListener('portefeuille', () => $('#fiche-client').open && rendreFiche());
async function ouvrirFiche(key, source = '') {
  const c = pcClients.find((x) => x.key === key);
  if (!c) return;
  ficheOuverte = key;
  ficheSource = source;
  ficheDocs = [];
  rendreFiche();
  $('#fiche-sources').hidden = true;
  $('#fiche-docs').hidden = $('#fiche-zip').hidden = true;
  $('#fiche-vide').hidden = false;
  $('#fiche-vide').textContent = 'Chargement…';
  $('#fiche-client').showModal();
  const listes = await Promise.all(
    c.refs.map(async (r) => {
      const ds = await api(`${PC_ENDPOINTS[r.source]}/${r.id}/documents`).catch((err) => {
        toast(`${r.source} : ${err.message}`, 'err'); // sinon la fiche affirmerait « aucun document »
        return [];
      });
      return ds.map((d) => ({ ...d, _src: r.cle, source: r.source, ident: r.ident, _annee: anneeDoc(d), _href: hrefDoc(r.source, d), ...infoDoc(d) }));
    }),
  );
  if (ficheOuverte !== key) return; // une autre fiche a été ouverte entre-temps
  ficheDocs = listes.flat().sort((a, b) => String(b._cle).slice(0, 10).localeCompare(String(a._cle).slice(0, 10))); // la date affichée
  rendreFicheDocs();
}
function rendreFicheDocs() {
  const c = pcClients.find((x) => x.key === ficheOuverte);
  if (!c) return;
  const sources = [...new Set(c.refs.map((r) => r.source))];
  const nb = (s) => ficheDocs.filter((d) => !s || d.source === s).length;
  $('#fiche-sources').hidden = sources.length < 2;
  $('#fiche-sources').innerHTML = ['', ...sources]
    .map(
      (s) =>
        `<button type="button" data-fiche-source="${esc(s)}" aria-pressed="${s === ficheSource}">${esc(s || 'Tous')} <span class="compteur">${nb(s)}</span></button>`,
    )
    .join('');
  // Deux comptes chez le même organisme : sans leur numéro, leurs documents se confondent.
  const double = (s) => c.refs.filter((r) => r.source === s).length > 1;
  const docs = ficheDocs.filter((d) => !ficheSource || d.source === ficheSource);
  $('#fiche-docs tbody').innerHTML = docs
    .map(
      (d) => `<tr>
      <td><a class="lien-ligne" href="${d._href}" target="_blank" rel="noopener">${esc(d._libelle || '—')}</a> ${badgePaiementCfe(d.paiement)}</td>
      <td>${esc(d.source)}${double(d.source) ? ` <span class="siret">${esc(d.ident)}</span>` : ''}</td>
      <td><span class="date">${esc(d._date || '—')}</span></td>
    </tr>`,
    )
    .join('');
  $('#fiche-docs').hidden = !docs.length;
  $('#fiche-zip').hidden = !docs.length;
  $('#fiche-vide').hidden = !!docs.length;
  $('#fiche-vide').textContent = 'Aucun document récupéré pour ce client.';
}
$('#fiche-sources').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fiche-source]');
  if (!b) return;
  ficheSource = b.dataset.ficheSource;
  rendreFicheDocs();
  $(`#fiche-sources [data-fiche-source="${ficheSource}"]`).focus();
});
$('#fiche-separer').addEventListener('click', async () => {
  const c = pcClients.find((x) => x.key === ficheOuverte);
  if (!(await confirmer("Séparer à nouveau ces fiches ?\nChaque organisme retrouve sa propre fiche ; aucun document n'est perdu.", 'Séparer'))) return;
  try {
    await api(`/api/fusions/${c.fusionId}`, { method: 'DELETE' });
    $('#fiche-client').close();
    toast('Fiches séparées.', 'ok');
    chargerParClient();
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#table-par-client').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-pc]');
  if (b) ouvrirFiche(b.dataset.pc);
});
$('#table-par-client')?.addEventListener('change', (e) => {
  const cb = e.target.closest('.pc-check');
  if (!cb) return;
  if (cb.checked) pcSelection.add(cb.dataset.key);
  else pcSelection.delete(cb.dataset.key);
  rendreParClient();
  $(`.pc-check[data-key="${CSS.escape(cb.dataset.key)}"]`)?.focus();
});
// La case du haut prend toute la liste filtrée, pas seulement la page affichée : le nombre est dit.
$('#pc-tout').addEventListener('change', (e) => {
  for (const c of pcAffiches())
    if (e.target.checked) pcSelection.add(c.key);
    else pcSelection.delete(c.key);
  rendreParClient();
});
const pcChoisis = () => pcClients.filter((c) => pcSelection.has(c.key));
$('#pc-recuperer').addEventListener('click', () => {
  const siens = pcChoisis().flatMap((c) => ficheRecuperables({ refs: pcRefs(c) }));
  if (!siens.length) return toast('Mot de passe refusé ou compte manquant : à corriger avant de récupérer.', 'err');
  recupererEnsemble(siens);
});
$('#pc-zip').addEventListener('click', (e) => {
  const refs = new Set(pcChoisis().flatMap((c) => pcRefs(c).map((r) => `${r.cle}:${r.id}`)));
  telechargerZip(
    tousDocs.filter((d) => refs.has(`${d._src}:${d.client_id}`)).map((d) => ({ source: d._src, id: d.id })),
    e.currentTarget,
  );
});
$('#pc-retirer').addEventListener('click', () => {
  const refs = pcChoisis().flatMap(pcRefs);
  const restent = [...new Set(refs.filter((r) => !['impots', 'urssaf'].includes(r.cle)).map((r) => r.source))];
  retirerEnsemble(
    refs.map((r) => ({ o: SOURCES.find((s) => s.key === r.cle), c: r.client })),
    {
      titre: 'Retirer des clients',
      aide: restent.length ? ` Leurs fiches ${restent.join(', ')} restent : elles se suppriment une par une, depuis la page de l’organisme.` : '',
      coche: () => true,
    },
  );
});
$('#pc-fusionner')?.addEventListener('click', async () => {
  const groupes = pcClients.filter((c) => pcSelection.has(c.key));
  if (groupes.length < 2) return;
  const membres = groupes.flatMap((g) => g.refs.map((r) => ({ source: r.source, id: r.id })));
  const nomDefaut = groupes.map((g) => g.nom).sort((a, b) => b.length - a.length)[0];
  const nom = await demander(
    `Réunir ces ${groupes.length} fiches sous quel nom ?\n${groupes.map((g) => `${g.nom} : ${g.refs.map((r) => `${r.source} ${r.ident}`).join(', ')}`).join('\n')}\nTu pourras les séparer depuis la fiche du client.`,
    nomDefaut,
    'Fusionner',
  );
  if (nom === null) return;
  try {
    await api('/api/fusions', { method: 'POST', body: JSON.stringify({ nom: nom.trim() || nomDefaut, membres }) });
    pcSelection.clear();
    toast('Clients fusionnés.', 'ok');
    chargerParClient();
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#pc-vider').addEventListener('click', () => {
  pcSelection.clear();
  rendreParClient();
});
$('#pc-recherche')?.addEventListener('input', (e) => {
  pcFiltre = e.target.value.trim();
  pcPage = 1;
  rendreParClient();
});

// ---- Navigation --------------------------------------------------------------
// Chaque page a son adresse (#documents, #impots/historique, #parametres/planif) : le bouton
// Précédent, les favoris et l'actualisation retombent au bon endroit.
let ongletActif = '';
let nomCabinet = 'Portail Cabinet';
function titrer() {
  const h1 = document.querySelector(`#tab-${ongletActif} h1`)?.textContent.trim();
  document.title = `${codeAttendu ? 'Code à saisir | ' : ''}${h1 ? `${h1} | ` : ''}${nomCabinet}`;
}
function activerOnglet(nom) {
  const change = nom !== ongletActif;
  ongletActif = nom;
  for (const b of document.querySelectorAll('.nav-item')) {
    if (b.dataset.tab === nom) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  document.querySelectorAll('.tab-pane').forEach((p) => {
    p.hidden = p.id !== `tab-${nom}`;
  });
  if (change) scrollTo(0, 0);
  titrer();
  // Le panneau « Récupération en cours » n'est visible que sur le tableau de bord.
  if (nom === 'dashboard') {
    suivreProgression();
    debutLu = false; // de retour des Paramètres : un compte a pu être ajouté
    rendreATraiter();
  } else {
    $('#panel-progress').hidden = true;
    if (recupEnCours) suivreProgression();
  }
  if (nom === 'par-client') chargerParClient();
  if (nom === 'messages') chargerMessages();
  if (nom === 'documents') chargerDocuments();
  if (nom === 'quarantaine') chargerQuarantaine();
  if (nom === 'parametres') chargerReglages();
}
const vueDe = (tab) => tab.dataset.subtab || tab.id.split('-onglet-')[1];
function suivreAdresse() {
  const [page, vue] = location.hash.slice(1).split('/');
  const pane = document.getElementById(`tab-${page}`);
  const nom = pane ? page : 'dashboard';
  const change = nom !== ongletActif;
  if (change) activerOnglet(nom);
  if (!pane) return;
  const tabs = [...pane.querySelectorAll('[role=tab]:not([hidden])')];
  const cible = tabs.find((b) => vueDe(b) === vue) || tabs[0];
  if (cible && (change || cible.getAttribute('aria-selected') !== 'true')) cible.click();
}
const aller = (adresse) => {
  // pushState plutôt que location.hash : la page change tout de suite, pas au prochain tour.
  if (location.hash.slice(1) !== adresse) history.pushState(null, '', `#${adresse}`);
  suivreAdresse();
};
addEventListener('hashchange', suivreAdresse);
addEventListener('popstate', suivreAdresse);
document.addEventListener('click', (e) => {
  const page = e.target.closest('.nav-item');
  if (page) return aller(page.dataset.tab);
  const vers = e.target.closest('[data-goto]');
  if (vers) return aller(vers.dataset.goto);
  // Changement d'onglet dans une page : l'adresse suit, sans remplir l'historique.
  const tab = e.target.closest('.tab-pane [role=tab]');
  if (tab) history.replaceState(null, '', `#${ongletActif}${tab.previousElementSibling ? `/${vueDe(tab)}` : ''}`);
});

// ---- Menu mobile (tiroir) ----
const fermerNav = () => document.body.classList.remove('nav-open');
$('#btn-menu')?.addEventListener('click', () => document.body.classList.toggle('nav-open'));
$('#nav-overlay')?.addEventListener('click', fermerNav);
document.querySelectorAll('.sidebar .nav-item').forEach((b) => b.addEventListener('click', fermerNav));
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') fermerNav();
});

// Sous-onglets (page Paramètres)
function activerSousOnglet(nom) {
  if (nom === 'planif') {
    chargerPlanifs();
    chargerReglagesPlanif();
  }
}
function chargerReglagesPlanif() {
  chargerRythme();
  chargerRelanceAuto();
  chargerSynchroAuto();
}
document.querySelectorAll('.subtab-btn').forEach((b) => b.addEventListener('click', () => activerSousOnglet(b.dataset.subtab)));

// ---- Vitesse des robots (Paramètres ▸ Planification) ----
const RYTHME_REGLAGES = [
  ['auto', 'Adaptative (recommandé)'],
  ['prudente', 'Toujours prudente'],
  ['normale', 'Toujours normale'],
  ['rapide', 'Toujours rapide'],
  ['tres_rapide', 'Toujours très rapide'],
  ['maximale', 'Toujours maximale'],
];
const facteurTxt = (f) => `×${String(f).replace('.', ',')}`;
async function chargerRythme() {
  let lignes = [];
  try {
    lignes = await api('/api/rythme');
  } catch {
    return;
  }
  const tb = $('#table-rythme tbody');
  if (!tb) return;
  const admin = moi?.role === 'admin';
  tb.innerHTML = lignes
    .map((l) => {
      const reglage = l.mode === 'auto' ? 'auto' : l.vitesse.id;
      const detail =
        l.mode === 'auto'
          ? `accélère après ${pluriel(l.accelerer_apres - l.serie, 'client réussi', 'clients réussis')}${l.plafond ? `, sans dépasser « ${l.plafond.libelle} » pendant ${pluriel(l.plafond_clients, 'client')}` : ''}`
          : 'réglage fixe';
      return `<tr data-source="${esc(l.source)}">
        <td>${esc(l.libelle)}</td>
        <td><strong>${esc(l.vitesse.libelle)}</strong> <span class="aide">pauses ${facteurTxt(l.vitesse.facteur)}, ${esc(detail)}</span></td>
        <td><select class="rythme-reglage" aria-label="Réglage de la vitesse, ${esc(l.libelle)}" ${admin ? '' : 'disabled title="Réservé aux administrateurs"'}>${RYTHME_REGLAGES.map(([v, t]) => `<option value="${v}" ${v === reglage ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
        <td>${l.dernier ? `${esc(new Date(l.dernier.le).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }))} ${esc(l.dernier.texte)}` : 'Aucun'}</td>
      </tr>`;
    })
    .join('');
}
$('#table-rythme')?.addEventListener('change', async (e) => {
  const sel = e.target.closest('.rythme-reglage');
  if (!sel) return;
  const source = sel.closest('tr')?.dataset.source;
  try {
    await api(`/api/rythme/${encodeURIComponent(source)}`, { method: 'PUT', body: JSON.stringify({ reglage: sel.value }) });
    $('#rythme-info').textContent = 'Enregistré, appliqué dès le prochain client.';
  } catch (err) {
    $('#rythme-info').textContent = `Réglage refusé : ${err.message}`;
  }
  chargerRythme();
});

// ---- Planification des récupérations (Paramètres ▸ Planification) ----
const PLANIF_LBL = { urssaf: 'URSSAF', carpimko: 'CARPIMKO', carmf: 'CARMF', carcdsf: 'CARCDSF', carpv: 'CARPV', ir: 'Impôt sur le revenu' };
let planifs = null; // horaires enregistrés, partagés avec le tableau de bord
const PLANIF_JOURS = ['', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const PLANIF_ORDRE = ['urssaf', 'carpimko', 'carmf', 'carcdsf', 'carpv', 'ir'];
// Une ligne = un organisme, une heure et ses jours cochés. Le serveur garde un horaire par jour :
// on regroupe à l'affichage, on redéplie à l'enregistrement (horairesSaisis).
function lignePlanif(
  p = { source: PLANIF_ORDRE.find((s) => !horairesPlanif().some((h) => h.source === s && h.actif)) || 'urssaf', actif: true, jours: [1, 2, 3, 4, 5], heure: 2 },
) {
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><select class="planif-source" aria-label="Organisme">${PLANIF_ORDRE.map((s) => `<option value="${s}" ${p.source === s ? 'selected' : ''}>${PLANIF_LBL[s]}</option>`).join('')}</select></td>
    <td><label class="case"><input type="checkbox" class="planif-actif" aria-label="Horaire actif" ${p.actif ? 'checked' : ''}></label></td>
    <td><div class="planif-jours" role="group" aria-label="Jours">${PLANIF_JOURS.slice(1)
      .map(
        (j, i) =>
          `<label title="${j}"><input type="checkbox" value="${i + 1}" aria-label="${j}" ${p.jours.includes(i + 1) ? 'checked' : ''}><span>${j.slice(0, 2)}</span></label>`,
      )
      .join('')}</div></td>
    <td><select class="planif-heure" aria-label="Heure">${Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${p.heure === h ? 'selected' : ''}>${String(h).padStart(2, '0')}h00</option>`).join('')}</select></td>
    <td class="planif-suite"></td>
    <td><button type="button" class="btn small icone planif-suppr" aria-label="Retirer cet horaire" title="Retirer cet horaire"><i class="ph ph-trash" aria-hidden="true"></i></button></td>`;
  return tr;
}
const horairesSaisis = (tr) =>
  [...tr.querySelectorAll('.planif-jours input:checked')].map((c) => ({
    source: tr.querySelector('.planif-source').value,
    actif: tr.querySelector('.planif-actif').checked,
    jour: Number(c.value),
    heure: Number(tr.querySelector('.planif-heure').value),
  }));
const horairesPlanif = () => [...document.querySelectorAll('#table-planif tbody tr')].flatMap(horairesSaisis);
// Ce que donnera chaque ligne une fois enregistrée ; `modifie` : l'écran diffère du serveur.
function majPlanif(modifie) {
  const lignes = [...document.querySelectorAll('#table-planif tbody tr')];
  for (const tr of lignes) {
    const actifs = horairesSaisis(tr).filter((h) => h.actif);
    tr.classList.toggle('inactive', !actifs.length);
    tr.querySelector('.planif-suite').innerHTML = actifs.length ? prochainPassage(actifs[0].source, actifs) : 'Aucun';
  }
  $('#table-planif').hidden = !lignes.length;
  $('#planif-aucune').hidden = horairesPlanif().some((h) => h.actif);
  $('#planif-info').textContent = modifie ? 'Modifications non enregistrées.' : '';
  $('#planif-save').disabled = !modifie;
}
$('#table-planif').addEventListener('change', () => majPlanif(true));
async function chargerPlanifs() {
  let pls = [];
  try {
    pls = await api('/api/planifications');
  } catch {
    return;
  }
  const tb = $('#table-planif tbody');
  if (!tb) return;
  pls.sort((a, b) => PLANIF_ORDRE.indexOf(a.source) - PLANIF_ORDRE.indexOf(b.source) || a.jour - b.jour || a.heure - b.heure);
  tb.innerHTML = '';
  const groupes = new Map();
  for (const p of pls) {
    const cle = [p.source, p.heure, !!p.actif].join();
    if (!groupes.has(cle)) groupes.set(cle, { ...p, jours: [] });
    groupes.get(cle).jours.push(p.jour);
  }
  for (const p of groupes.values()) tb.appendChild(lignePlanif(p));
  majPlanif(false);
}
$('#planif-ajouter')?.addEventListener('click', () => {
  $('#table-planif tbody')?.appendChild(lignePlanif());
  majPlanif(true);
});
$('#table-planif')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.planif-suppr');
  if (!btn) return;
  btn.closest('tr').remove();
  majPlanif(true);
});
// Synchronisation quotidienne de la liste des clients URSSAF.
$('#synchro-heure').innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, '0')}h00</option>`).join('');
async function chargerSynchroAuto() {
  const s = await api('/api/synchro-auto').catch(() => null);
  const admin = moi?.role === 'admin';
  $('#synchro-auto').disabled = !s || !admin;
  $('#synchro-heure').disabled = !s?.actif || !admin;
  if (!s) return;
  $('#synchro-auto').checked = s.actif;
  $('#synchro-heure').value = s.heure;
  const comptes = Object.values(s.etat?.comptes || {});
  const quand = s.etat?.le ? new Date(s.etat.le).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const bilan = (c) => {
    const ajouts = c.nouveaux.length ? ` : ${c.nouveaux.slice(0, 10).join(', ')}${c.nouveaux.length > 10 ? '…' : ''}` : '';
    const lus = c.ok ? pluriel(c.total, 'dossier') : `non aboutie (${c.message})`;
    return `${comptes.length > 1 ? `${c.nom}, ` : ''}${lus}, ${c.nouveaux.length ? pluriel(c.nouveaux.length, 'nouveau', 'nouveaux') : 'aucun nouveau'}${ajouts}`;
  };
  $('#synchro-etat').textContent = quand
    ? `Dernière synchronisation le ${quand} : ${comptes.map(bilan).join(' ; ')}.`
    : 'Pas encore de synchronisation automatique.';
}
$('#panel-synchro').addEventListener('change', async () => {
  const actif = $('#synchro-auto').checked;
  try {
    await api('/api/synchro-auto', { method: 'PUT', body: JSON.stringify({ actif, heure: Number($('#synchro-heure').value) }) });
    toast(actif ? 'La liste des clients URSSAF sera relue chaque jour.' : 'Synchronisation quotidienne désactivée.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
  chargerSynchroAuto();
});
async function chargerRelanceAuto() {
  $('#relance-auto').disabled = moi?.role !== 'admin';
  $('#relance-auto').checked = (await api('/api/relance-auto').catch(() => ({}))).actif === true;
}
$('#relance-auto').addEventListener('change', async (e) => {
  const actif = e.target.checked;
  try {
    await api('/api/relance-auto', { method: 'PUT', body: JSON.stringify({ actif }) });
    toast(actif ? 'Les échecs passagers seront repris une fois.' : 'Deuxième essai désactivé.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
  chargerRelanceAuto();
});
$('#planif-save')?.addEventListener('click', async () => {
  const btn = $('#planif-save');
  btn.disabled = true;
  try {
    await api('/api/planifications', { method: 'PUT', body: JSON.stringify({ lignes: horairesPlanif() }) });
    await chargerPlanifs();
    planifs = null;
    chargerDashboard(); // prochains passages
    toast('Planification enregistrée.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
    btn.disabled = false;
  }
});

// ---- Tableau de bord (indicateurs) ----------------------------------------
// Indicateurs du tableau de bord : UN appel a /api/stats (des COUNT(*) cote serveur).
// Avant : 20 requetes toutes les 10 s, dont les listes INTEGRALES de documents des
// 6 sources (plafond URSSAF : 50 000 lignes), uniquement pour en faire des .length.
// Une ligne par organisme : résultat du dernier passage de chaque client, et passage suivant.
// « lundi 28/12 à 2 h » : le premier des horaires actifs de cet organisme (heure du serveur, Paris).
function prochainPassage(source, horaires = planifs) {
  if (source === 'impots') return '<span title="La connexion demande un captcha">À la main</span>';
  const maintenant = new Date();
  const dates = (horaires || [])
    .filter((p) => p.actif && p.source === source)
    .map((p) => {
      const d = new Date(maintenant);
      d.setHours(p.heure, 0, 0, 0);
      d.setDate(d.getDate() + ((p.jour - (d.getDay() || 7) + 7) % 7));
      if (d <= maintenant) d.setDate(d.getDate() + 7);
      return d;
    })
    .sort((a, b) => a - b);
  if (!dates.length) return '<button type="button" class="lien discret" data-goto="parametres/planif">Non planifié</button>';
  const jour = dates[0].toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit' });
  return `<span class="date">${jour} à ${dates[0].getHours()} h</span>`;
}
let derniersTotaux = null;
function rendreOrganismes(parSource = derniersTotaux) {
  derniersTotaux = parSource;
  if (!parSource) return;
  rendreSiChange(
    $('#dash-sources tbody'),
    SOURCES.map((o) => {
      const s = { ...parSource[o.key] };
      // Dès que la liste est là, on compte dessus : les mêmes chiffres que « À traiter » et le menu.
      const liste = PORTEFEUILLE[o.key]?.clients;
      const nb = (etat) => liste?.filter((c) => etatClient(c) === etat).length || 0;
      const refus = nb('bloque');
      const relance = nb('corrige');
      if (liste) Object.assign(s, { clients: liste.length, a_jour: nb('succes'), echecs: nb('echec'), jamais: nb('jamais') });
      const n = s.clients || 0;
      const part = (nb, classe) => (nb ? `<span class="${classe}" style="flex:${nb}"></span>` : '');
      const texte = [
        s.a_jour ? `${s.a_jour} à jour` : '',
        s.echecs ? `<b>${s.echecs} en échec</b>` : '',
        refus ? `<b>${pluriel(refus, 'mot de passe refusé', 'mots de passe refusés')}</b>` : '',
        relance ? `${relance} à relancer` : '',
        s.jamais ? pluriel(s.jamais, 'jamais récupéré', 'jamais récupérés') : '',
      ];
      const etat = n
        ? `<div class="etat"><div class="etat-barre" aria-hidden="true">${part(s.a_jour, '')}${part(s.echecs + refus, 'ko')}${part(relance + s.jamais, 'jamais')}</div>
          <span class="etat-texte">${texte.filter(Boolean).join(', ')}</span></div>`
        : '<span class="aide">Aucun client</span>';
      return `<tr data-goto="${o.key}">
        <td><button type="button" class="org-nom">${esc(o.label)}</button></td>
        <td>${etat}</td>
        <td class="num">${n}<span class="sur-tel">&nbsp;${n > 1 ? 'clients' : 'client'}</span></td>
        <td class="num">${s.documents || 0}<span class="sur-tel">&nbsp;documents</span></td>
        <td><span class="date">${fmtPassage(s.dernier_run)}</span></td>
        <td>${prochainPassage(o.key)}</td>
      </tr>`;
    }).join(''),
  );
}

// ---- À traiter : tout ce qui attend quelqu'un, rangé par cause, avec l'action qui règle ----
// Une cause = une même façon d'en sortir. Dans l'ordre : ce que seul un humain peut régler, puis
// ce qu'un clic relance pour tout le monde. La première s'ouvre ; une seule est ouverte à la fois.
const CAUSES = [
  {
    cle: 'mdp',
    nom: (n) => (n > 1 ? 'mots de passe refusés' : 'mot de passe refusé'),
    aide: 'Le client a changé son mot de passe : saisis le nouveau.',
    texteLot: (n) => (n > 1 ? 'Corriger à la suite' : 'Corriger'),
    agir: corrigerALaSuite,
  },
  {
    cle: 'relancer',
    nom: (n) => (n > 1 ? 'échecs passagers' : 'échec passager'),
    aide: 'Site indisponible ou session coupée : un nouvel essai suffit le plus souvent.',
    texteLot: (n) => (n > 1 ? `Relancer les ${n}` : 'Relancer'),
    agir: recupererEnsemble,
  },
  {
    cle: 'introuvable',
    nom: (n) => (n > 1 ? 'dossiers introuvables sur le site' : 'dossier introuvable sur le site'),
    aide: 'Identifiant à vérifier, ou client qui n’est plus suivi.',
    texteLot: () => 'Retirer…',
    agir: retirerEnsemble,
  },
  {
    cle: 'voir',
    nom: (n) => (n > 1 ? 'dossiers à débloquer chez l’organisme' : 'dossier à débloquer chez l’organisme'),
    aide: 'Habilitation manquante ou compte bloqué : relancer n’y changera rien.',
  },
  {
    cle: 'jamais',
    nom: (n) => (n > 1 ? 'clients jamais récupérés' : 'client jamais récupéré'),
    aide: 'Ajoutés, mais aucune récupération n’a encore eu lieu.',
    texteLot: (n) => (n > 1 ? `Récupérer les ${n}` : 'Récupérer'),
    agir: recupererEnsemble,
  },
  {
    cle: 'cote',
    nom: (n) => (n > 1 ? 'dossiers mis de côté' : 'dossier mis de côté'),
    aide: 'De retour à la date prévue, ou plus tôt si l’état change.',
  },
];
// Ce qui dépend de quelqu'un d'autre peut attendre ; le reste se règle d'un bouton.
const REPORTABLES = ['mdp', 'introuvable', 'voir'];

// ---- Dossiers mis de côté ----------------------------------------------------
let attentes = [];
let attentesLues = false;
const enAttente = (source, id, cause) => attentes.find((a) => a.source === source && a.client_id === id && a.cause === cause);
async function chargerAttentes() {
  attentes = await api('/api/attentes').catch(() => attentes);
  attentesLues = true;
  rendreATraiter();
  calculerManquants();
}
sonde(chargerAttentes, 5 * 60000); // échéances, et mises de côté des collègues
// Dossier réglé, ou accès modifié depuis : la mise de côté tombe, pour ne pas cacher un nouvel incident.
function reglerAttentes(source, id) {
  for (const cause of REPORTABLES) {
    const a = enAttente(source, id, cause);
    if (!a) continue;
    attentes = attentes.filter((x) => x !== a);
    api('/api/attentes/reprendre', { method: 'POST', body: JSON.stringify({ source, client_id: id, cause }) }).catch(() => {});
  }
}
async function deCote(url, corps) {
  try {
    await api(url, { method: 'POST', body: JSON.stringify(corps) });
  } catch (err) {
    toast(err.message, 'err');
  }
  await chargerAttentes();
}
const dialogCote = $('#de-cote');
let coteChoisi = null; // { o, c, cause }
let lienClientActif = false; // réglage administrateur, coupé par défaut
const messageClient = (lien) =>
  `Bonjour,\n\nVotre mot de passe ${coteChoisi.o.label} a changé : nous ne pouvons plus récupérer vos documents.\n` +
  (lien
    ? `Vous pouvez saisir le nouveau ici (lien personnel, valable 7 jours, à usage unique) :\n${lien}\n\nEn cas de doute, appelez-nous. Merci de ne pas envoyer votre mot de passe par e-mail ni par SMS.`
    : `Pouvez-vous appeler le cabinet pour nous donner le nouveau ? Merci de ne pas l’envoyer par e-mail ni par SMS.`) +
  `\n\nCordialement,\n${nomCabinet}`;
$('#de-cote-lien').addEventListener('click', async (e) => {
  e.currentTarget.disabled = true;
  try {
    const { url } = await api('/api/liens-client', { method: 'POST', body: JSON.stringify({ source: coteChoisi.o.key, client_id: coteChoisi.c.id }) });
    $('#de-cote-message').value = messageClient(url);
    $('#de-cote-copier').focus();
  } catch (err) {
    toast(err.message, 'err');
    $('#de-cote-lien').disabled = false;
  }
});
function ouvrirDeCote(x) {
  coteChoisi = x;
  dialogCote.querySelector('form').reset();
  $('#de-cote-titre').textContent = `Mettre de côté ${x.c.nom}`;
  const demander = x.cause === 'mdp' && !PORTEFEUILLE[x.o.key].corriger; // le mot de passe du client, pas celui du cabinet
  $('#de-cote-client').hidden = !demander;
  if (demander) $('#de-cote-message').value = messageClient();
  $('#de-cote-lien').hidden = !lienClientActif;
  $('#de-cote-lien').disabled = false;
  dialogCote.showModal();
  dialogCote.querySelector('[type=submit]').focus();
}
$('#de-cote-copier').addEventListener('click', async () => {
  const zone = $('#de-cote-message');
  try {
    await navigator.clipboard.writeText(zone.value);
    toast('Message copié.', 'ok');
  } catch {
    zone.select(); // presse-papiers refusé : le texte est prêt pour Ctrl+C
  }
});
dialogCote.querySelector('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { o, c, cause } = coteChoisi;
  const d = new Date();
  d.setDate(d.getDate() + Number(e.target.jours.value));
  const jusqu = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  dialogCote.close();
  await deCote('/api/attentes', { source: o.key, client_id: c.id, cause, jusqu, note: e.target.note.value });
});
const texteAttente = (a) =>
  `<span class="aide">De retour le ${a.jusqu.split('-').reverse().slice(0, 2).join('/')}${a.par ? `, par ${esc(a.par)}` : ''}${a.note ? ` : ${esc(a.note)}` : ''}</span>`;
function causeDe(source, c) {
  const etat = etatClient(c);
  if (etat === 'succes') return '';
  if (etat === 'bloque') return 'mdp';
  if (sansCompte(source, c)) return 'voir';
  if (etat === 'jamais') return 'jamais';
  if (attendAction(c)) return 'relancer';
  return ficheAVerifier(c) ? 'introuvable' : 'voir';
}
// Portail neuf : les étapes dans l'ordre, chacune mène à l'endroit où elle se fait.
let debutLu = false;
async function rendreDebut() {
  if (debutLu) return;
  debutLu = true;
  const [impots, urssaf] = await Promise.all(['/api/cabinets', '/api/urssaf/cabinets'].map((u) => api(u).catch(() => [])));
  const etapes = [
    {
      fait: impots.length || urssaf.length,
      nom: 'Connecter les comptes du cabinet',
      aide: 'Impôts et URSSAF : un compte ouvre tous les dossiers qui te sont délégués.',
      action: `<button type="button" class="btn small" data-goto="parametres/comptes">Ajouter un compte</button>`,
    },
    {
      nom: 'Faire venir les clients',
      aide: 'La liste se lit sur le site de l’organisme : rien à saisir, une fois le compte ajouté.',
      action: `${impots.length ? '<button type="button" class="btn small" data-goto="impots">Depuis les Impôts</button>' : ''} ${urssaf.length ? '<button type="button" class="btn small" data-goto="urssaf">Depuis l’URSSAF</button>' : ''}`,
    },
    {
      nom: 'Ajouter les clients des caisses',
      aide: 'CARPIMKO, CARMF, CARCDSF, CARPV, impôt sur le revenu : avec l’identifiant de chacun.',
      action: `<button type="button" class="btn small" data-nouveau-client>Nouveau client</button>`,
    },
    {
      nom: 'Choisir les horaires',
      aide: 'Ensuite, le portail travaille seul et ne montre ici que ce qui attend quelqu’un.',
      action: `<button type="button" class="btn small" data-goto="parametres/planif">Planifier</button>`,
    },
  ];
  $('#dash-debut').innerHTML = etapes
    .map(
      (e) => `<li class="cause">
        <span class="cause-nom">${e.fait ? '<i class="ph ph-check" aria-label="Fait"></i> ' : ''}${e.nom}</span>
        <span class="aide">${e.aide}</span>
        <span class="row-actions">${e.action}</span>
      </li>`,
    )
    .join('');
}
const A_TRAITER = 6;
let enQuarantaine = null; // inconnu tant que la quarantaine n'a pas répondu
let toutATraiter = false;
let causeOuverte = null; // null : la première ; '' : toutes repliées
let parCause = {};
// Rien ne s'affiche avant que toutes les listes de clients soient là : sinon la page se construit
// par à-coups et les lignes bougent sous le curseur. Au-delà de 8 s, on montre ce qu'on a.
let toutMontrer = false;
setTimeout(() => {
  toutMontrer = true;
  rendreATraiter();
}, 8000);
function rendreATraiter() {
  if (!toutMontrer && !(totaux && enQuarantaine !== null && attentesLues && SOURCES.every((o) => PORTEFEUILLE[o.key]))) return;
  $('#tab-dashboard').classList.remove('attente');
  parCause = {};
  for (const o of SOURCES)
    for (const c of PORTEFEUILLE[o.key]?.clients || []) {
      const cause = causeDe(o.key, c);
      let attente = enAttente(o.key, c.id, cause);
      if (['succes', 'corrige'].includes(etatClient(c)) || (attente && c.acces_modifie_le > attente.cree_le)) {
        reglerAttentes(o.key, c.id);
        attente = undefined;
      }
      if (!cause) continue;
      (parCause[attente ? 'cote' : cause] ??= []).push({ o, c, cause, attente });
    }
  const presentes = CAUSES.filter((k) => parCause[k.cle]);
  if (causeOuverte === null || (causeOuverte && !parCause[causeOuverte])) {
    causeOuverte = presentes[0]?.cle ?? null; // la cause ouverte vient d'être réglée
    toutATraiter = false;
  }
  const table = $('#dash-traiter-table');
  const plus = $('#dash-traiter-plus');
  const zone = $('#dash-causes');
  // La quarantaine a sa page : même ligne que les autres causes, mais le bouton y mène.
  const quarantaine = enQuarantaine
    ? `<div class="cause" data-cause="quarantaine">
        <span class="cause-nom"><b>${enQuarantaine}</b> ${enQuarantaine > 1 ? 'documents en quarantaine' : 'document en quarantaine'}</span>
        <span class="aide">Récupérés, mais le client n’y a pas été reconnu.</span>
        <button type="button" class="btn small" data-goto="quarantaine">Vérifier</button>
      </div>`
    : '';
  // La table loge sous la cause ouverte : on la met à l'abri avant de réécrire les causes.
  const html = presentes
    .map((k) => {
      const n = parCause[k.cle].length;
      return `<div class="cause" data-cause="${k.cle}">
        <button type="button" class="cause-nom" aria-expanded="${k.cle === causeOuverte}"><i class="ph ph-caret-down" aria-hidden="true"></i><b>${n}</b> ${k.nom(n)}</button>
        <span class="aide">${k.aide}</span>
        ${k.agir ? `<button type="button" class="btn small${['mdp', 'relancer'].includes(k.cle) ? ' primary' : ''}" data-lot="${k.cle}">${k.texteLot(n)}</button>` : ''}
      </div>`;
    })
    .join('')
    .concat(quarantaine);
  if (dernierRendu.get(zone) !== html) {
    const focus = zone.contains(document.activeElement) && document.activeElement.closest('.cause')?.dataset.cause;
    zone.after(table, plus);
    rendreSiChange(zone, html);
    if (focus) zone.querySelector(`[data-cause="${focus}"] .cause-nom`)?.focus();
  }
  zone.querySelector(`[data-cause="${causeOuverte}"]`)?.after(table, plus);

  const lignes = (parCause[causeOuverte] || []).sort((a, b) => String(b.c.dernier_run || '').localeCompare(String(a.c.dernier_run || '')));
  const n = lignes.length;
  table.hidden = !n;
  const vide = SOURCES.every((o) => PORTEFEUILLE[o.key] && !PORTEFEUILLE[o.key].clients.length);
  $('#dash-traiter-titre').textContent = vide ? 'Pour commencer' : 'À traiter';
  $('#dash-traiter-vide').hidden = !!html || vide;
  $('#dash-debut').hidden = !vide;
  if (vide) rendreDebut();
  rendreSiChange(
    table.querySelector('tbody'),
    (toutATraiter ? lignes : lignes.slice(0, A_TRAITER))
      .map(
        ({ o, c, cause, attente }) => `<tr>
        <td class="nom">${lienClient(o.key, c)}</td>
        <td>${esc(o.label)} <span class="siret">${esc(c[o.cleId] || '')}</span></td>
        <td>${celluleEtat(c)}${attente ? ` ${texteAttente(attente)}` : ''}</td>
        <td><div class="row-actions">${
          attente
            ? `<button type="button" class="btn small" data-reprendre="${o.key}:${c.id}">Reprendre</button>`
            : REPORTABLES.includes(cause)
              ? `<button type="button" class="btn small" data-cote="${o.key}:${c.id}">Mettre de côté</button>`
              : ''
        }${boutonClient(o.key, c)}</div></td>
      </tr>`,
      )
      .join(''),
  );
  plus.hidden = n <= A_TRAITER;
  plus.textContent = toutATraiter ? 'Réduire la liste' : `Afficher les ${n - A_TRAITER} autres`;
}
$('#dash-causes').addEventListener('click', (e) => {
  const cause = e.target.closest('.cause')?.dataset.cause;
  if (e.target.closest('[data-lot]')) return CAUSES.find((k) => k.cle === cause).agir(parCause[cause]);
  if (!e.target.closest('.cause-nom')) return;
  causeOuverte = causeOuverte === cause ? '' : cause;
  toutATraiter = false;
  rendreATraiter();
});
$('#dash-traiter-table').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cote], [data-reprendre]');
  if (!b) return;
  const ref = b.dataset.cote || b.dataset.reprendre;
  const x = (parCause[causeOuverte] || []).find((y) => `${y.o.key}:${y.c.id}` === ref);
  if (b.dataset.cote) ouvrirDeCote(x);
  else deCote('/api/attentes/reprendre', { source: x.o.key, client_id: x.c.id, cause: x.cause });
});
$('#dash-traiter-plus').addEventListener('click', () => {
  toutATraiter = !toutATraiter;
  rendreATraiter();
});

// Lance la récupération d'une liste [{ o: organisme, c: client }], tous organismes mêlés. Chaque
// organisme reçoit SA sélection et la traite client après client, sur une seule session.
async function recupererEnsemble(liste, { demander = true, phases = null } = {}) {
  const lots = SOURCES.map((o) => ({ o, ids: liste.filter((x) => x.o === o).map((x) => x.c.id) })).filter((l) => l.ids.length);
  phases ??= lots.some((l) => l.o.key === 'impots') ? phasesImpotsCochees() : {};
  if (!phases) return;
  const detail = lots.map((l) => `${l.o.label} ${l.ids.length}`).join(', ');
  const saisie = lots.some((l) => l.o.key === 'impots') ? `\nImpôts (${nomsPhases(phases)}) : un captcha sera à saisir pour chaque compte du cabinet.` : '';
  if (demander && !(await confirmer(`Lancer ${pluriel(liste.length, 'récupération')} ?\n${detail}.${saisie}`, 'Lancer'))) return;
  const bilan = await Promise.allSettled(
    lots.map((l) =>
      api(l.o.key === 'impots' ? '/api/scrape-selection' : `/api/${l.o.key}/scrape-selection`, {
        method: 'POST',
        // CARPIMKO : tous ses documents, comme la tournée de nuit, qui sinon croirait le client à jour.
        body: JSON.stringify({ ids: l.ids, ...(l.o.key === 'impots' ? phases : l.o.key === 'carpimko' ? { tousDocuments: true } : {}) }),
      }),
    ),
  );
  const refus = bilan.flatMap((r, i) => (r.status === 'rejected' ? [`${lots[i].o.label} : ${r.reason.message}`] : []));
  const lances = bilan.reduce((t, r) => t + (r.value?.total || 0), 0);
  if (refus.length) toast(refus.join('\n'), 'err');
  else toast(`${pluriel(lances, 'récupération lancée', 'récupérations lancées')}.`, 'ok');
  suivreEtat();
}
// Les mots de passe refusés, l'un après l'autre : la fenêtre du client suivant s'ouvre dès que le
// précédent est enregistré. Les récupérations partent ensemble à la fin, une session par organisme.
async function corrigerALaSuite(liste) {
  const serie = liste.filter((x) => !PORTEFEUILLE[x.o.key].corriger); // Impôts, URSSAF : le compte du cabinet
  if (!serie.length) return corrigerCompte();
  const corriges = [];
  for (const [i, x] of serie.entries()) {
    const fin = await PORTEFEUILLE[x.o.key].editer(x.c.id, { rang: i + 1, total: serie.length });
    if (fin === 'corrige') corriges.push(x);
    else if (fin !== 'passer') break;
  }
  if (corriges.length) await recupererEnsemble(corriges, { demander: false });
}

// Choisir dans une liste [{ o, c }] : une case par client, une case par organisme.
function choisirParmi({ titre, aide, action, liste, coche = () => true }) {
  const d = document.createElement('dialog');
  d.className = 'fenetre fenetre-choix';
  d.setAttribute('aria-labelledby', 'choix-titre');
  const groupes = SOURCES.map((o) => [o, liste.filter((x) => x.o === o)]).filter(([, l]) => l.length);
  d.innerHTML = `<form method="dialog">
      <h2 id="choix-titre">${esc(titre)}</h2>
      <p class="aide">${esc(aide)}</p>
      <div class="choix-liste">${groupes
        .map(
          ([
            o,
            l,
          ]) => `<fieldset><legend><label><input type="checkbox" data-groupe="${o.key}" /> ${esc(o.label)} <span class="compteur">${l.length}</span></label></legend>
        ${l
          .map(
            (x) =>
              `<label><input type="checkbox" name="choix" data-org="${o.key}" value="${o.key}:${x.c.id}"${coche(x) ? ' checked' : ''} /> ${esc(x.c.nom)} <span class="siret">${esc(x.c[o.cleId] || '')}</span>${x.c.nb_docs ? `<span class="aide">${pluriel(x.c.nb_docs, 'document')}</span>` : ''}</label>`,
          )
          .join('')}</fieldset>`,
        )
        .join('')}</div>
      <div class="form-actions">
        <button type="button" class="btn" data-fermer>Annuler</button>
        <button type="submit" class="btn primary" value="oui"></button>
      </div>
    </form>`;
  const cases = [...d.querySelectorAll('[name=choix]')];
  const maj = () => {
    for (const g of d.querySelectorAll('[data-groupe]')) {
      const siennes = cases.filter((c) => c.dataset.org === g.dataset.groupe);
      const n = siennes.filter((c) => c.checked).length;
      g.checked = n === siennes.length;
      g.indeterminate = n > 0 && !g.checked;
    }
    const n = cases.filter((c) => c.checked).length;
    const valider = d.querySelector('[type=submit]');
    valider.disabled = !n;
    valider.textContent = n > 1 ? `${action} les ${n}` : action;
  };
  d.addEventListener('change', (e) => {
    const g = e.target.dataset.groupe;
    if (g) for (const c of cases) if (c.dataset.org === g) c.checked = e.target.checked;
    maj();
  });
  maj();
  document.body.append(d);
  d.showModal();
  d.querySelector('[type=submit]').focus();
  return new Promise((ok) =>
    d.addEventListener('close', () => {
      const choisis = new Set(cases.filter((c) => c.checked).map((c) => c.value));
      ok(d.returnValue === 'oui' ? liste.filter((x) => choisis.has(`${x.o.key}:${x.c.id}`)) : []);
      d.remove();
    }),
  );
}

// Dossiers introuvables : ceux de l'URSSAF et des Impôts se retirent d'un coup, et se réintègrent
// depuis « Clients retirés ». Un client qui a déjà des documents n'est pas coché d'office : s'il
// existait hier, c'est l'identifiant ou le compte qui a changé. Les caisses n'ont pas de retour en
// arrière (suppression) : elles restent à traiter une par une.
async function retirerEnsemble(liste, { titre = 'Retirer les dossiers introuvables', aide = '', coche = (x) => !x.c.nb_docs } = {}) {
  const retirables = liste.filter((x) => ['impots', 'urssaf'].includes(x.o.key));
  if (!retirables.length) return toast('Seuls les clients Impôts et URSSAF se retirent ainsi. Pour une caisse, ouvre sa page.', 'err');
  const choisis = await choisirParmi({
    titre,
    aide: `Ils ne seront plus récupérés ni recréés par la synchronisation. Tu peux les réintégrer depuis « Clients retirés », avec leurs documents.${aide}`,
    action: 'Retirer',
    liste: retirables,
    coche,
  });
  let faits = 0;
  try {
    for (const { o, c } of choisis) {
      await api(o.key === 'impots' ? `/api/clients/${c.id}` : `/api/urssaf/clients/${c.id}`, { method: 'DELETE' });
      faits++;
    }
  } catch (err) {
    toast(err.message, 'err');
  }
  if (!faits) return;
  toast(`${pluriel(faits, 'client retiré', 'clients retirés')}.`, 'ok');
  PORTEFEUILLE.urssaf.recharger();
  chargerListeNoire('/api', 'imp');
  chargerListeNoire('/api/urssaf', 'u');
  rafraichir();
}
addEventListener('portefeuille', () => {
  rendreOrganismes(); // avant l'affichage d'ensemble : rien ne se décale ensuite
  rendreATraiter();
});
addEventListener('portefeuille', () => {
  // Les noms deviennent des liens dès que les listes de clients sont là.
  rendreDerniersDocuments();
  afficherPageDocs();
  calculerManquants();
  rendreQuarantaine();
});

$('#dash-nouveaux').addEventListener('click', (e) =>
  telechargerZip(
    tousDocs.filter(recusDepuis(1)).map((d) => ({ source: d._src, id: d.id })),
    e.currentTarget,
  ),
);
const DASH_DOCS = 8;
function rendreDerniersDocuments() {
  const derniers = [...tousDocs].sort((a, b) => String(b.recupere_le || '').localeCompare(String(a.recupere_le || ''))).slice(0, DASH_DOCS);
  $('#dash-recents').hidden = !derniers.length;
  const nouveaux = tousDocs.filter(recusDepuis(1));
  $('#dash-nouveaux').hidden = !nouveaux.length;
  $('#dash-nouveaux').textContent = `Télécharger ${nouveaux.length > 1 ? `les ${nouveaux.length} arrivés` : 'celui arrivé'} depuis hier`;
  rendreSiChange(
    $('#dash-docs tbody'),
    derniers
      .map(
        (d) => `<tr>
        <td><a class="lien-ligne" href="${d._href}" target="_blank" rel="noopener">${esc(d._libelle || '—')}</a></td>
        <td>${nomClient(d._src, d.client_id, d.client_nom)}</td>
        <td>${esc(d.source)}</td>
        <td><span class="date">${fmtDate(d.recupere_le)}</span></td>
      </tr>`,
      )
      .join(''),
  );
}

let totaux = null;
// Le même nombre de clients que la page Clients : une personne suivie par deux organismes compte une fois.
function rendreResume() {
  if (totaux && pcClients.length)
    $('#dash-resume').textContent =
      `${pluriel(pcClients.length, 'client')} chez ${pluriel(totaux.organismes, 'organisme')}, ${pluriel(totaux.documents, 'document récupéré', 'documents récupérés')}.`;
}
async function chargerDashboard() {
  try {
    const [s, p] = await Promise.all([api('/api/stats'), planifs ?? api('/api/planifications').catch(() => [])]);
    planifs ??= p;
    totaux = { organismes: SOURCES.filter((o) => s.parSource?.[o.key]?.clients).length, documents: s.documents };
    rendreResume();
    const nav = document.getElementById('nav-docs-count');
    if (nav) nav.textContent = s.documents || '';
    // Compteurs par organisme dans la barre laterale : renseignes ici pour les
    // onglets pas encore ouverts (chaque section les rafraichit ensuite elle-meme).
    for (const [src, st] of Object.entries(s.parSource || {})) {
      const c = document.getElementById(`nav-${src}-count`);
      if (c && !c.textContent) c.textContent = st.clients || '';
    }
    rendreOrganismes(s.parSource || {});
    if ($('#tab-dashboard').classList.contains('attente')) rendreATraiter();
  } catch {
    /* ignore */
  }
}

// ---- Marque blanche : nom du cabinet ----------------------------------------
async function chargerBranding() {
  try {
    const b = await fetch('/api/branding').then((r) => r.json());
    appliquerBranding(b);
    const champ = $('#branding-nom');
    if (champ && !champ.value) champ.value = b.nom;
  } catch {
    /* ignore */
  }
}
function appliquerBranding(b) {
  if (!b?.nom) return;
  nomCabinet = b.nom;
  titrer();
  $('#brand-nom').textContent = b.nom;
}
$('#branding-enregistrer')?.addEventListener('click', async () => {
  try {
    const b = await api('/api/branding', { method: 'POST', body: JSON.stringify({ nom: $('#branding-nom').value.trim() }) });
    appliquerBranding(b);
    toast('Nom du cabinet enregistré.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ---- Liens pour les clients (coupés par défaut) ------------------------------
async function chargerLienClient() {
  lienClientActif = (await api('/api/reglage-lien-client').catch(() => ({}))).actif === true;
  $('#lien-client-actif').checked = lienClientActif;
}
$('#lien-client-actif').addEventListener('change', async (e) => {
  const actif = e.target.checked;
  try {
    await api('/api/reglage-lien-client', { method: 'POST', body: JSON.stringify({ actif }) });
    toast(actif ? 'Liens autorisés.' : 'Liens désactivés, ceux déjà envoyés sont annulés.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
  chargerLienClient();
});

// ---- Version (pied de page + sidebar) ---------------------------------------
// La mise a jour est desormais installee AUTOMATIQUEMENT au demarrage du serveur
// (cote server.js) : plus de bandeau ni de bouton « Installer » dans l'interface.
async function afficherVersion() {
  try {
    const v = await api('/api/version');
    $('#pied-version').textContent = 'v' + v.version;
    const bv = $('#brand-version');
    if (bv && !bv.classList.contains('maj-dispo')) bv.textContent = `Version ${v.version}`;
  } catch {
    /* ignore */
  }
}

// ---- Compte connecté & administration des collaborateurs ------------------
let moi = null;
async function chargerMoi() {
  let r;
  try {
    r = await api('/api/me');
    moi = r.user;
  } catch {
    return;
  }
  if (!moi.viaApiKey) apparence.depuisCompte(moi.id, r.apparence);
  $('#user-email').textContent = moi.email;
  $('#user-email').title = moi.email;
  $('#user-role').textContent = moi.role === 'admin' ? 'Administrateur' : 'Collaborateur';
  $('#user-chip').hidden = false;
  document.body.classList.toggle('est-admin', moi.role === 'admin'); // montre les .reserve-admin (style.css)
  if (moi.role === 'admin') {
    majBoutonVider(); // la quarantaine a pu se charger avant qu'on connaisse le rôle
    $('#panel-users').hidden = false;
    const sb = $('#subtab-btn-users');
    if (sb) sb.hidden = false;
    const sbAcces = $('#subtab-btn-acces');
    if (sbAcces) sbAcces.hidden = false;
    $('#panel-acces').hidden = false;
    $('#panel-maj').hidden = false;
    chargerMaj();
    $('#subtab-btn-cabinet').hidden = false;
    $('#panel-branding').hidden = false;
    $('#panel-lien-client').hidden = false;
    $('#panel-n8n').hidden = false;
    $('#panel-myunisoft').hidden = false;
    $('#panel-carcdsf-tiers').hidden = false;
    $('#panel-boite-codes').hidden = false;
    if (ongletActif === 'parametres') chargerReglages();
    // Page ouverte directement : ses réglages se sont affichés grisés, faute de connaître le rôle.
    if (ongletActif === 'parametres' && !$('#sp-planif').hidden) chargerReglagesPlanif();
  }
}
// Rien de tout cela ne sert ailleurs que dans les réglages. Les formulaires ne sont remplis
// qu'une fois : revenir sur la page n'efface pas une saisie en cours.
let reglagesRemplis = false;
function chargerReglages() {
  if (moi?.role !== 'admin') return;
  chargerUsers();
  chargerAcces();
  if (reglagesRemplis) return;
  reglagesRemplis = true;
  chargerIntegration();
  chargerMyunisoft();
  chargerCarcdsfTiers();
  chargerBoiteCodes();
}

// ---- Intégration n8n (webhook sortant + API) --------------------------------
async function chargerIntegration() {
  try {
    const r = await api('/api/integration');
    $('#n8n-url').value = r.webhook_url || '';
    $('#n8n-secret').placeholder = r.webhook_secret_defini ? 'Défini, laisser vide pour le garder' : '';
    if (!r.cle_api_definie) $('#n8n-etat').textContent = 'Pour les appels depuis n8n, crée-lui une clé API ci-dessus.';
  } catch {
    /* ignore */
  }
}
$('#n8n-enregistrer')?.addEventListener('click', async () => {
  try {
    const corps = { webhook_url: $('#n8n-url').value.trim() };
    const secret = $('#n8n-secret').value.trim();
    if (secret) corps.webhook_secret = secret;
    await api('/api/integration', { method: 'POST', body: JSON.stringify(corps) });
    $('#n8n-secret').value = '';
    toast('Intégration enregistrée.', 'ok');
    chargerIntegration();
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#n8n-tester')?.addEventListener('click', async () => {
  $('#n8n-etat').textContent = 'Envoi du test…';
  try {
    const r = await api('/api/integration/test', { method: 'POST' });
    $('#n8n-etat').textContent = r.ok ? `Reçu par le webhook (HTTP ${r.statut}).` : `Échec : ${r.error || 'HTTP ' + r.statut}`;
  } catch (err) {
    $('#n8n-etat').textContent = err.message;
  }
});

// ---- Connexion API MyUnisoft -------------------------------------------------
async function chargerMyunisoft() {
  try {
    const r = await api('/api/myunisoft');
    $('#mu-base').value = r.base_url || '';
    $('#mu-token').placeholder = r.token_defini ? 'Défini, laisser vide pour le garder' : 'Colle ici le jeton Bearer';
    $('#mu-tiers').placeholder = r.secret_tiers_defini ? 'Défini, laisser vide pour le garder' : '';
    for (const b of ['#mu-tester', '#mu-effacer']) $(b).hidden = !r.token_defini;
    $('#mu-etat').textContent = r.token_defini ? 'Jeton enregistré.' : 'Aucun jeton enregistré.';
  } catch {
    /* ignore */
  }
}
$('#mu-enregistrer')?.addEventListener('click', async () => {
  try {
    const corps = { base_url: $('#mu-base').value.trim() };
    const token = $('#mu-token').value.trim();
    const tiers = $('#mu-tiers').value.trim();
    if (token) corps.token = token;
    if (tiers) corps.secret_tiers = tiers;
    await api('/api/myunisoft', { method: 'POST', body: JSON.stringify(corps) });
    $('#mu-token').value = '';
    $('#mu-tiers').value = '';
    toast('Connexion MyUnisoft enregistrée.', 'ok');
    chargerMyunisoft();
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#mu-tester')?.addEventListener('click', async () => {
  $('#mu-etat').textContent = 'Test en cours…';
  try {
    const r = await api('/api/myunisoft/test', { method: 'POST' });
    $('#mu-etat').textContent = r.ok
      ? `Connecté (HTTP ${r.statut})${r.societes != null ? `, ${pluriel(r.societes, 'société accessible', 'sociétés accessibles')}` : ''}.`
      : `Échec : ${r.error || 'HTTP ' + r.statut}`;
  } catch (err) {
    $('#mu-etat').textContent = err.message;
  }
});
$('#mu-effacer')?.addEventListener('click', async () => {
  if (!(await confirmer('Effacer le jeton et le secret MyUnisoft ?\nLa connexion à MyUnisoft cessera de fonctionner.', 'Effacer', { danger: true }))) return;
  try {
    await api('/api/myunisoft', { method: 'POST', body: JSON.stringify({ effacer: true }) });
    toast('Secrets MyUnisoft effacés.', 'ok');
    chargerMyunisoft();
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ---- Comptes tiers délégataires CARCDSF (un par espace) -----------------------
const espaceTiers = () => Number($('#ct-base')?.value || 0);
function texteCompteTiers(c) {
  const nom = c.base === 1 ? 'Sages-femmes' : 'Dentistes';
  if (!c.configure) return `${nom} : non configuré.`;
  const t = c.dernier_test;
  const test = !t
    ? ''
    : t.en_cours
      ? ' Test en cours (code à saisir dans le bandeau s’il est demandé)…'
      : ` Dernier test : ${t.ok ? 'réussi' : 'échec'}, ${t.message}`;
  return `${nom} : enregistré, ${c.appareil_memorise ? 'appareil mémorisé.' : 'un code sera demandé à la prochaine connexion.'}${test}`;
}
async function chargerCarcdsfTiers() {
  try {
    const r = await api('/api/carcdsf-tiers');
    const c = r.comptes.find((x) => x.base === espaceTiers()) || r.comptes[0];
    $('#ct-login').value = c.login || '';
    $('#ct-password').value = '';
    $('#ct-password').placeholder = c.mot_de_passe_defini ? 'Défini, laisser vide pour le garder' : '';
    for (const b of ['#ct-tester', '#ct-oublier', '#ct-effacer']) $(b).hidden = !c.configure;
    $('#ct-etat').textContent = r.comptes.map(texteCompteTiers).join(' ');
    return c;
  } catch {
    return null;
  }
}
$('#ct-base')?.addEventListener('change', chargerCarcdsfTiers);
$('#ct-enregistrer')?.addEventListener('click', async () => {
  try {
    const corps = { base: espaceTiers(), login: $('#ct-login').value.trim() };
    const mdp = $('#ct-password').value;
    if (mdp) corps.password = mdp;
    await api('/api/carcdsf-tiers', { method: 'POST', body: JSON.stringify(corps) });
    toast('Compte tiers CARCDSF enregistré.', 'ok');
    chargerCarcdsfTiers();
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#ct-tester')?.addEventListener('click', async () => {
  try {
    await api('/api/carcdsf-tiers/test', { method: 'POST', body: JSON.stringify({ base: espaceTiers() }) });
    toast('Test lancé. Si la CARCDSF envoie un code par e-mail, il est lu dans la boîte des codes ou à saisir dans le bandeau en haut.', 'ok');
    // Le test peut attendre le code (jusqu'à 10 min) : on suit son état.
    const fin = Date.now() + 11 * 60 * 1000;
    const suivre = async () => {
      const c = await chargerCarcdsfTiers();
      if (c?.dernier_test && !c.dernier_test.en_cours) return toast(c.dernier_test.message, c.dernier_test.ok ? 'ok' : 'err');
      if (Date.now() < fin) setTimeout(suivre, 3000);
    };
    setTimeout(suivre, 1500);
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#ct-oublier')?.addEventListener('click', async () => {
  if (!(await confirmer('Oublier l’appareil mémorisé pour cet espace ?\nLa CARCDSF redemandera un code par e-mail à la prochaine connexion.', 'Oublier')))
    return;
  try {
    await api('/api/carcdsf-tiers', { method: 'POST', body: JSON.stringify({ base: espaceTiers(), oublier_appareil: true }) });
    chargerCarcdsfTiers();
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#ct-effacer')?.addEventListener('click', async () => {
  if (!(await confirmer('Effacer le compte tiers CARCDSF de cet espace ?', 'Effacer', { danger: true }))) return;
  try {
    await api('/api/carcdsf-tiers', { method: 'POST', body: JSON.stringify({ base: espaceTiers(), effacer: true }) });
    toast('Compte tiers CARCDSF effacé.', 'ok');
    chargerCarcdsfTiers();
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ---- Boîte des codes 2FA (Microsoft 365) -------------------------------------
async function chargerBoiteCodes() {
  try {
    const r = await api('/api/boite-codes');
    $('#bc-boite').value = r.boite || '';
    $('#bc-tenant').value = r.tenant || '';
    $('#bc-client').value = r.client_id || '';
    $('#bc-boite-ir').value = r.adresse_impots || '';
    $('#bc-secret').placeholder = r.secret_defini ? 'Défini, laisser vide pour le garder' : '';
    for (const b of ['#bc-tester', '#bc-effacer']) $(b).hidden = !r.configuree;
    $('#bc-etat').textContent = r.configuree
      ? 'Configurée. Les codes CARCDSF sont lus automatiquement.'
      : 'Non configurée. Les codes se saisissent dans le bandeau.';
  } catch {
    /* ignore */
  }
}
$('#bc-enregistrer')?.addEventListener('click', async () => {
  try {
    const corps = {
      boite: $('#bc-boite').value.trim(),
      tenant: $('#bc-tenant').value.trim(),
      client_id: $('#bc-client').value.trim(),
      adresse_impots: $('#bc-boite-ir').value.trim(),
    };
    const secret = $('#bc-secret').value.trim();
    if (secret) corps.client_secret = secret;
    await api('/api/boite-codes', { method: 'POST', body: JSON.stringify(corps) });
    $('#bc-secret').value = '';
    toast('Boîte des codes enregistrée.', 'ok');
    chargerBoiteCodes();
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#bc-tester')?.addEventListener('click', async () => {
  $('#bc-etat').textContent = 'Test en cours…';
  try {
    const r = await api('/api/boite-codes/test', { method: 'POST' });
    $('#bc-etat').textContent = r.ok ? r.message : `Échec : ${r.message}`;
  } catch (err) {
    $('#bc-etat').textContent = err.message;
  }
});
$('#bc-effacer')?.addEventListener('click', async () => {
  if (
    !(await confirmer('Effacer la configuration de la boîte des codes ?\nLes codes devront être saisis à la main dans le bandeau.', 'Effacer', {
      danger: true,
    }))
  )
    return;
  try {
    await api('/api/boite-codes', { method: 'POST', body: JSON.stringify({ effacer: true }) });
    toast('Boîte des codes effacée.', 'ok');
    chargerBoiteCodes();
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ---- Mise à jour en ligne (admin) ------------------------------------------
// Deux points d'entrée : le panneau Paramètres et le badge version de la sidebar
// (cliquable ; mis en évidence quand une mise à jour est disponible).
let etatMaj = null;
function setEtatMaj(t) {
  const e = $('#maj-etat');
  if (e) e.textContent = t;
}
function majBadgeVersion() {
  const bv = $('#brand-version');
  if (!bv) return;
  if (etatMaj?.updateAvailable) {
    bv.textContent = `Installer la version ${etatMaj.latest}`;
    bv.classList.add('maj-dispo');
    bv.title = `Version ${etatMaj.current} installée`;
  } else if (etatMaj?.current) {
    bv.textContent = `Version ${etatMaj.current}`;
    bv.classList.remove('maj-dispo');
    bv.title = 'Le portail est à jour (cliquer pour revérifier)';
  }
}
async function chargerMaj() {
  setEtatMaj('Vérification…');
  try {
    const r = await api('/api/update/check');
    etatMaj = r;
    if ($('#maj-actuelle')) {
      $('#maj-actuelle').value = 'v' + (r.current || '?');
      $('#maj-derniere').value = r.latest ? 'v' + r.latest : 'Inconnue';
      $('#maj-notes').value = r.notes || '';
      $('#maj-notes-bloc').hidden = !r.notes;
      $('#maj-installer').hidden = !r.updateAvailable;
    }
    setEtatMaj(
      r.erreur
        ? 'Vérification impossible : ' + r.erreur
        : r.updateAvailable
          ? 'Une mise à jour est disponible.'
          : r.latest
            ? 'Le portail est à jour.'
            : 'Aucune version publiée trouvée.',
    );
    majBadgeVersion();
  } catch (err) {
    setEtatMaj(err.message);
  }
}
async function installerMaj() {
  if (!etatMaj?.updateAvailable) return;
  if (
    !(await confirmer(
      `Installer la version ${etatMaj.latest} maintenant ?\nLe portail redémarre tout seul, après quelques secondes d'interruption.`,
      'Installer',
    ))
  )
    return;
  const btn = $('#maj-installer');
  if (btn) btn.disabled = true;
  setEtatMaj('Téléchargement et installation…');
  toast(`Installation de la v${etatMaj.latest}…`, 'ok');
  try {
    const r = await api('/api/update/apply', { method: 'POST' });
    setEtatMaj(`Version ${r.version} installée, redémarrage en cours…`);
    const bv = $('#brand-version');
    if (bv) bv.textContent = 'Redémarrage…';
    // Le serveur s'arrête pour appliquer la maj : on attend qu'il revienne avec la nouvelle version.
    const debut = Date.now();
    const attendre = setInterval(async () => {
      try {
        const v = await fetch('/api/version').then((x) => x.json());
        if (v.version === r.version) {
          clearInterval(attendre);
          toast(`Mise à jour v${r.version} appliquée.`, 'ok');
          setTimeout(() => location.reload(), 1200);
        }
      } catch {
        /* serveur en cours de redémarrage */
      }
      if (Date.now() - debut > 3 * 60 * 1000) {
        clearInterval(attendre);
        setEtatMaj('Le redémarrage prend plus de temps que prévu. Recharge la page dans un instant.');
        if (btn) btn.disabled = false;
      }
    }, 3000);
  } catch (err) {
    toast(err.message, 'err');
    setEtatMaj(err.message);
    if (btn) btn.disabled = false;
  }
}
$('#maj-verifier')?.addEventListener('click', chargerMaj);
$('#maj-installer')?.addEventListener('click', installerMaj);
// Badge version de la sidebar : installe si une maj est connue, sinon revérifie.
$('#brand-version')?.addEventListener('click', async () => {
  if (!moi || moi.role !== 'admin') return;
  if (etatMaj?.updateAvailable) return installerMaj();
  await chargerMaj();
  if (etatMaj?.updateAvailable) installerMaj();
  else toast(etatMaj?.latest ? `Le portail est à jour (v${etatMaj.current}).` : $('#maj-etat').textContent, etatMaj?.latest ? 'ok' : 'err');
});

// ---- Logiciels connectés : clés API nommées + connecteurs MCP (OAuth) ------
// Sécurité : clés et Client Secret ne sont visibles qu'à la création / régénération
// (stockés hachés côté serveur) ; ce volet les affiche une fois, puis les oublie.
const DROITS_CLE_LBL = { lecture: 'Lecture seule', collaborateur: 'Collaborateur', admin: 'Administrateur' };
const DROITS_CONN_LBL = { complet: 'Tous les outils', lecture: 'Consultation seulement' };
const TYPE_CONN_LBL = { organisation: 'Organisation', gere: 'Créé ici', auto: 'Auto-enregistré' };
let accesUrls = { url_mcp: '', base_api: '' };
const dateAcces = (s, avecHeure = true) => (s ? new Date(s.replace(' ', 'T') + 'Z')[avecHeure ? 'toLocaleString' : 'toLocaleDateString']('fr-FR') : '—');
const selectDroits = (lbls, valeur, attrs) =>
  `<select class="acces-droits" aria-label="Droits" ${attrs}>${Object.entries(lbls)
    .map(([v, l]) => `<option value="${v}"${v === valeur ? ' selected' : ''}>${esc(l)}</option>`)
    .join('')}</select>`;

async function copierTexte(t) {
  try {
    await navigator.clipboard.writeText(t);
    toast('Copié.', 'ok');
  } catch {
    toast('Copie impossible : sélectionne le texte et copie-le à la main.', 'err');
  }
}
// Encadré « à copier maintenant » : champs + exemples de configuration.
function afficherSecret(titre, champs, exemples) {
  const boite = $('#acces-secret');
  $('#acces-secret-titre').textContent = titre;
  $('#acces-secret-champs').innerHTML = champs
    .map(
      ([lbl, val], i) => `<div class="acces-champ"><span>${esc(lbl)}</span>
        <input type="text" readonly value="${esc(val)}" data-champ="${i}" aria-label="${esc(lbl)}" />
        <button type="button" class="btn small" data-copier="${i}">Copier</button></div>`,
    )
    .join('');
  $('#acces-secret-exemples').textContent = exemples;
  boite.dataset.tout = champs.map(([l, v]) => `${l} : ${v}`).join('\n');
  boite.hidden = false;
  boite.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function masquerSecret() {
  const boite = $('#acces-secret');
  boite.hidden = true;
  $('#acces-secret-champs').innerHTML = '';
  $('#acces-secret-exemples').textContent = '';
  delete boite.dataset.tout;
}
$('#acces-secret')?.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-copier]');
  if (b) copierTexte($(`#acces-secret-champs input[data-champ="${b.dataset.copier}"]`).value);
});
$('#acces-secret-tout')?.addEventListener('click', () => copierTexte($('#acces-secret').dataset.tout || ''));
$('#acces-secret-fermer')?.addEventListener('click', masquerSecret);

function montrerCle(nom, cle) {
  const { url_mcp, base_api } = accesUrls;
  afficherSecret(
    `Clé API créée pour « ${nom} »`,
    [
      ['Clé API', cle],
      ['Serveur MCP', url_mcp],
      ['API REST', base_api],
    ],
    `API REST (n8n « HTTP Request », Make, scripts…)
  En-tête :  X-API-Key: ${cle}
  Exemple :  curl -H "X-API-Key: ${cle}" ${base_api}/clients

Serveur MCP (Claude Code, Cursor, n8n « MCP Client », Copilot Studio…)
  URL :      ${url_mcp}
  En-tête :  Authorization: Bearer ${cle}
  Claude Code :
    claude mcp add --transport http portail-cabinet ${url_mcp} --header "Authorization: Bearer ${cle}"

MCP local (dossier mcp-portail) : variable PORTAIL_API_KEY=${cle}`,
  );
}
function montrerConnecteur(r) {
  afficherSecret(
    `Connecteur MCP « ${r.nom} »`,
    [
      ['URL du serveur MCP', r.url_mcp || accesUrls.url_mcp],
      ['Client ID', r.client_id],
      ['Client Secret', r.client_secret],
    ],
    `Dans le logiciel, ajoute un connecteur MCP personnalisé (« custom connector ») :
  URL du serveur :  ${r.url_mcp || accesUrls.url_mcp}
  Client ID :       ${r.client_id}
  Client Secret :   ${r.client_secret}

Claude.ai : Paramètres ▸ Connecteurs ▸ Ajouter un connecteur personnalisé, puis
« Paramètres avancés » pour le Client ID et le Client Secret.
À la première utilisation, le collaborateur se connecte avec son compte du portail.`,
  );
}

async function chargerAcces() {
  let r;
  try {
    r = await api('/api/acces');
  } catch (err) {
    toast(err.message, 'err');
    return;
  }
  accesUrls = { url_mcp: r.url_mcp, base_api: r.base_api };
  $('#acces-url-mcp').value = r.url_mcp;
  $('#acces-url-api').value = r.base_api;
  if (r.secret_nouveau) montrerConnecteur({ ...r.secret_nouveau, url_mcp: r.url_mcp });

  const tc = $('#table-cles tbody');
  tc.innerHTML = '';
  $('#table-cles').hidden = !r.cles.length;
  $('#cles-vide').hidden = !!r.cles.length;
  for (const k of r.cles) {
    const active = k.etat === 'active';
    const etat = {
      active: '<span class="badge ok">Active</span>',
      revoquee: '<span class="badge err">Révoquée</span>',
      expiree: '<span class="badge err">Expirée</span>',
    }[k.etat];
    const tr = document.createElement('tr');
    if (!active) tr.className = 'acces-inactif';
    tr.innerHTML = `<td><strong>${esc(k.nom)}</strong>${k.cree_par ? `<br><span class="aide">par ${esc(k.cree_par)}</span>` : ''}</td>
      <td><code>${esc(k.prefixe)}…</code></td>
      <td>${active ? selectDroits(DROITS_CLE_LBL, k.droits, `data-cle="${k.id}"`) : esc(DROITS_CLE_LBL[k.droits] || k.droits)}</td>
      <td>${dateAcces(k.cree_le, false)}</td>
      <td>${dateAcces(k.derniere_utilisation)}${k.derniere_ip ? `<br><span class="aide">${esc(k.derniere_ip)}</span>` : ''}</td>
      <td>${k.expire_le ? dateAcces(k.expire_le, false) : 'Jamais'}</td>
      <td>${etat}</td>
      <td><div class="row-actions">
        ${menuLigne(
          `cle-${k.id}`,
          k.nom,
          `<button type="button" data-kact="renommer" data-id="${k.id}" data-nom="${esc(k.nom)}">Renommer</button>
          ${active ? `<button type="button" class="danger" data-kact="revoquer" data-id="${k.id}" data-nom="${esc(k.nom)}">Révoquer</button>` : ''}
          <button type="button" class="danger" data-kact="suppr" data-id="${k.id}" data-nom="${esc(k.nom)}">Supprimer</button>`,
        )}
      </div></td>`;
    tc.appendChild(tr);
  }

  const tn = $('#table-connecteurs tbody');
  tn.innerHTML = '';
  for (const c of r.connecteurs) {
    const modifiable = c.type !== 'auto';
    const tr = document.createElement('tr');
    const retours = c.redirect_uris.length ? c.redirect_uris.join('\n') : '';
    tr.innerHTML = `<td><strong>${esc(c.nom)}</strong></td>
      <td>${esc(TYPE_CONN_LBL[c.type] || c.type)}</td>
      <td><code title="${esc(retours)}">${esc(c.client_id)}</code></td>
      <td>${modifiable ? selectDroits(DROITS_CONN_LBL, c.droits, `data-conn="${esc(c.client_id)}"`) : esc(DROITS_CONN_LBL[c.droits] || c.droits)}</td>
      <td>${c.utilisateurs.length ? c.utilisateurs.map(esc).join('<br>') : '—'}${c.jetons_actifs ? `<br><span class="aide">${pluriel(c.jetons_actifs, 'session active', 'sessions actives')}</span>` : ''}</td>
      <td>${dateAcces(c.derniere_utilisation)}</td>
      <td><div class="row-actions">
        ${menuLigne(
          `conn-${tn.rows.length}`,
          c.nom,
          `${modifiable ? `<button type="button" data-cact="renommer" data-id="${esc(c.client_id)}" data-nom="${esc(c.nom)}">Renommer</button>` : ''}
        ${c.type === 'gere' ? `<button type="button" data-cact="retours" data-id="${esc(c.client_id)}" data-retours="${esc(retours)}">URL de retour</button>` : ''}
        ${modifiable ? `<button type="button" data-cact="secret" data-id="${esc(c.client_id)}" data-nom="${esc(c.nom)}">Nouveau secret</button>` : ''}
        ${c.type !== 'organisation' ? `<button type="button" class="danger" data-cact="suppr" data-id="${esc(c.client_id)}" data-nom="${esc(c.nom)}">Supprimer</button>` : ''}`,
        )}
      </div></td>`;
    tn.appendChild(tr);
  }
}

$('#form-cle')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const r = await api('/api/acces/cles', {
      method: 'POST',
      body: JSON.stringify({ nom: f.nom.value, droits: f.droits.value, expire_jours: f.expire_jours.value ? Number(f.expire_jours.value) : null }),
    });
    f.reset();
    f.closest('dialog').close();
    await chargerAcces();
    montrerCle(r.nom, r.cle);
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#form-connecteur')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const r = await api('/api/acces/connecteurs', {
      method: 'POST',
      body: JSON.stringify({ nom: f.nom.value, droits: f.droits.value, redirect_uris: f.redirect_uris.value }),
    });
    f.reset();
    f.closest('dialog').close();
    await chargerAcces();
    montrerConnecteur(r);
  } catch (err) {
    toast(err.message, 'err');
  }
});

// Changement de droits directement dans le tableau.
$('#panel-acces')?.addEventListener('change', async (e) => {
  const sel = e.target.closest('select.acces-droits');
  if (!sel) return;
  const url = sel.dataset.cle ? `/api/acces/cles/${sel.dataset.cle}` : `/api/acces/connecteurs/${encodeURIComponent(sel.dataset.conn)}`;
  try {
    await api(url, { method: 'PATCH', body: JSON.stringify({ droits: sel.value }) });
    toast('Droits modifiés.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
    chargerAcces();
  }
});

$('#table-cles')?.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-kact]');
  if (!b) return;
  const { id, nom } = b.dataset;
  try {
    if (b.dataset.kact === 'renommer') {
      const n = await demander('Nouveau nom du logiciel', nom, 'Renommer');
      if (!n || !n.trim()) return;
      await api(`/api/acces/cles/${id}`, { method: 'PATCH', body: JSON.stringify({ nom: n }) });
    } else if (b.dataset.kact === 'revoquer') {
      if (!(await confirmer(`Révoquer la clé de ${nom} ?\nLe logiciel perd l'accès immédiatement.`, 'Révoquer', { danger: true }))) return;
      await api(`/api/acces/cles/${id}/revoquer`, { method: 'POST' });
      toast('Clé révoquée.', 'ok');
    } else if (b.dataset.kact === 'suppr') {
      if (
        !(await confirmer(`Supprimer la clé de ${nom} et son historique ?\nLe logiciel perd l'accès, et la suppression est définitive.`, 'Supprimer', {
          danger: true,
        }))
      )
        return;
      await api(`/api/acces/cles/${id}`, { method: 'DELETE' });
    }
    chargerAcces();
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#table-connecteurs')?.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-cact]');
  if (!b) return;
  const { id, nom } = b.dataset;
  const url = `/api/acces/connecteurs/${encodeURIComponent(id)}`;
  try {
    if (b.dataset.cact === 'renommer') {
      const n = await demander('Nouveau nom du logiciel', nom, 'Renommer');
      if (!n || !n.trim()) return;
      await api(url, { method: 'PATCH', body: JSON.stringify({ nom: n }) });
    } else if (b.dataset.cact === 'retours') {
      const n = await demander('URL de retour, séparées par des espaces', (b.dataset.retours || '').replace(/\n/g, ' '));
      if (n == null) return;
      await api(url, { method: 'PATCH', body: JSON.stringify({ redirect_uris: n }) });
      toast('URL de retour enregistrées.', 'ok');
    } else if (b.dataset.cact === 'secret') {
      if (
        !(await confirmer(
          `Générer un nouveau Client Secret pour ${nom} ?\nL'ancien cesse de fonctionner et les sessions ouvertes sont coupées : il faudra reconfigurer le logiciel.`,
          'Générer',
          { danger: true },
        ))
      )
        return;
      const r = await api(`${url}/secret`, { method: 'POST' });
      await chargerAcces();
      montrerConnecteur(r);
      return;
    } else if (b.dataset.cact === 'suppr') {
      if (!(await confirmer(`Supprimer le connecteur ${nom} ?\nLe logiciel perd l'accès immédiatement.`, 'Supprimer', { danger: true }))) return;
      await api(url, { method: 'DELETE' });
    }
    chargerAcces();
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#btn-logout').addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch {}
  location.replace('/login.html');
});
$('#form-moncompte').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/me/password', {
      method: 'POST',
      body: JSON.stringify({
        actuel: e.target.actuel.value,
        nouveau: e.target.nouveau.value,
        garder_passkeys: !e.target.supprimer_passkeys.checked,
      }),
    });
    e.target.reset();
    toast('Mot de passe changé. Reconnecte-toi.', 'ok');
    setTimeout(() => location.replace('/login.html'), 1200);
  } catch (err) {
    toast(err.message, 'err');
  }
});
async function chargerUsers() {
  const users = await api('/api/users');
  const tbody = $('#table-users tbody');
  tbody.innerHTML = '';
  for (const u of users) {
    const tr = document.createElement('tr');
    const acte = (nom, libelle, plus = '') => `<button type="button" data-uact="${nom}" data-id="${u.id}" ${plus}>${libelle}</button>`;
    tr.innerHTML = `<td class="nom">${esc(u.nom || u.email)}</td>
      <td>${esc(u.email)}</td>
      <td>${u.role === 'admin' ? 'Administrateur' : 'Collaborateur'}${u.actif ? '' : ' <strong class="verdict err">Accès coupé</strong>'}</td>
      <td>${[u.double_auth && 'Double authentification', u.nb_passkeys && pluriel(u.nb_passkeys, "clé d'accès", "clés d'accès")].filter(Boolean).join(', ') || 'Mot de passe seul'}</td>
      <td class="date">${u.last_login ? fmtDate(u.last_login) : 'Jamais'}</td>
      <td><div class="row-actions">${menuLigne(
        `collab-${u.id}`,
        u.nom || u.email,
        acte('pwd', 'Changer le mot de passe') +
          acte('role', u.role === 'admin' ? 'Passer collaborateur' : 'Passer administrateur', `data-role="${u.role}"`) +
          ((u.double_auth || u.nb_passkeys) && u.id !== moi?.id ? acte('2fa', 'Réinitialiser la double authentification') : '') +
          acte('actif', u.actif ? "Couper l'accès" : "Rétablir l'accès", `data-actif="${u.actif}"`) +
          acte('del', 'Supprimer', 'class="danger"'),
      )}</div></td>`;
    tbody.appendChild(tr);
  }
}
const tableUsers = $('#table-users');
if (tableUsers)
  tableUsers.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-uact]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const act = btn.dataset.uact;
    try {
      if (act === 'pwd') {
        const np = await demander("Nouveau mot de passe, 8 caractères au moins\nLes clés d'accès de ce compte seront supprimées.");
        if (!np) return;
        await api(`/api/users/${id}`, { method: 'PUT', body: JSON.stringify({ password: np }) });
        toast('Mot de passe réinitialisé.', 'ok');
      } else if (act === 'role') {
        await api(`/api/users/${id}`, { method: 'PUT', body: JSON.stringify({ role: btn.dataset.role === 'admin' ? 'membre' : 'admin' }) });
        chargerUsers();
      } else if (act === 'actif') {
        await api(`/api/users/${id}`, { method: 'PUT', body: JSON.stringify({ actif: btn.dataset.actif !== 'true' }) });
        chargerUsers();
      } else if (act === '2fa') {
        if (
          !(await confirmer(
            "Retirer la double authentification et les clés d'accès de ce collaborateur ?\nSon mot de passe suffira pour se connecter.",
            'Retirer',
            { danger: true },
          ))
        )
          return;
        await api(`/api/users/${id}`, { method: 'PUT', body: JSON.stringify({ reinitialiser_double_auth: true }) });
        toast('Double authentification réinitialisée.', 'ok');
        chargerUsers();
      } else if (act === 'del') {
        if (
          !(await confirmer('Supprimer ce collaborateur ?\nSon compte et ses sessions sont supprimés ; les documents récupérés restent.', 'Supprimer', {
            danger: true,
          }))
        )
          return;
        await api(`/api/users/${id}`, { method: 'DELETE' });
        chargerUsers();
      }
    } catch (err) {
      toast(err.message, 'err');
    }
  });
const formUser = $('#form-user');
if (formUser)
  formUser.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          email: f.email.value.trim(),
          nom: f.nom.value.trim(),
          password: f.password.value,
          role: f.role.value,
        }),
      });
      toast('Collaborateur ajouté.', 'ok');
      f.reset();
      f.closest('dialog').close();
      chargerUsers();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

// Vue navigateur a distance (noVNC) : revele le bouton si le serveur l'expose.
async function chargerConfig() {
  try {
    const c = await api('/api/config');
    remoteBrowser = !!c.remoteBrowser;
    if (remoteBrowser) {
      for (const sel of ['#btn-voir-navigateur', '#aide-captcha', '#btn-captcha-global']) {
        const el = $(sel);
        if (el) el.hidden = false;
      }
    }
  } catch {
    /* ignore */
  }
}

// ---- Quarantaine : documents rejetés par la vérification d'appartenance -----
// Sans cet écran, un document mis de côté n'apparaissait NULLE PART dans le portail :
// il fallait fouiller le serveur en ligne de commande pour le récupérer.
// La quarantaine peut compter des MILLIERS de lignes : tout est filtré et paginé côté
// serveur (afficher la liste entière figeait la page, au point qu'une suppression
// semblait sans effet).
let quarantainePage = 1;
let quarantaineFiltre = '';
let quarantaineSource = '';
let quarantaineVerdict = '';
let quarantaineElements = [];
// Compte ET filtres du dernier affichage, mémorisés ensemble : le bouton « Vider » doit
// raisonner sur ce que l'écran montre, pas sur des filtres modifiés depuis.
let quarantaineTotaux = { total: 0, filtres: 0, params: {} };
let triTimer = null;
const LIB_SOURCE = { impots: 'Impôts', urssaf: 'URSSAF', carpimko: 'CARPIMKO', carmf: 'CARMF', carcdsf: 'CARCDSF', carpv: 'CARPV', ir: 'Impôt sur le revenu' };
const LIB_VERDICT = {
  client: 'Appartient bien à ce client',
  autre: 'Appartient à un autre client',
  indetermine: 'Indéterminé',
  illisible: 'PDF sans texte',
  erreur: 'Illisible',
};

// ---- Documents en double entre clients (Quarantaine ▸ Documents en double) ----
let doublonsCopies = []; // ids des copies affichées (pour « Retirer toutes les copies »)
const dateCourte = (s) => (s ? new Date(`${String(s).replace(' ', 'T')}Z`).toLocaleString('fr-FR') : '');
async function chercherDoublons() {
  const source = $('#q-doublons-source').value;
  const etat = $('#q-doublons-etat');
  const table = $('#q-doublons-table');
  etat.textContent = 'Recherche en cours…';
  let r;
  try {
    r = await api(`/api/doublons?source=${encodeURIComponent(source)}`);
  } catch (e) {
    etat.textContent = `Recherche impossible : ${e.message}`;
    return;
  }
  const admin = moi?.role === 'admin';
  doublonsCopies = r.details.flatMap((g) => g.copies.map((c) => c.document_id));
  table.hidden = !r.copies;
  $('#q-doublons-tout').hidden = !(admin && r.copies);
  if (!r.copies) {
    etat.textContent = 'Aucun document en double entre clients de SIREN différents.';
    return;
  }
  const touches = r.clients_touches.map((c) => `${c.client} (${c.copies})`).join(', ');
  etat.textContent = `${pluriel(r.copies, 'copie')} chez ${pluriel(r.clients_touches.length, 'client')} : ${touches}.`;
  table.querySelector('tbody').innerHTML = r.details
    .flatMap((g) =>
      g.copies.map(
        (c) => `<tr>
        <td><strong>${esc(c.client)}</strong><br><span class="aide">${esc(dateCourte(c.recupere_le))}</span></td>
        <td>${esc(g.libelle)}<br><span class="aide">${esc(c.fichier)} réf. ${esc(g.reference)}</span></td>
        <td>${esc(g.original.client)}<br><span class="aide">${esc(dateCourte(g.original.recupere_le))}</span></td>
        <td>${admin ? `<button type="button" class="btn small danger" data-doublon="${c.document_id}">Retirer de ${esc(c.client)}</button>` : ''}</td>
      </tr>`,
      ),
    )
    .join('');
}
async function retirerDoublons(ids) {
  const source = $('#q-doublons-source').value;
  try {
    const r = await api('/api/doublons/retirer', { method: 'POST', body: JSON.stringify({ source, document_ids: ids }) });
    toast(
      `${pluriel(r.retires, 'copie placée', 'copies placées')} en quarantaine${r.echecs.length ? `, ${pluriel(r.echecs.length, 'échec')} : ${r.echecs[0].error}` : ''}.`,
      r.echecs.length ? 'err' : 'ok',
    );
  } catch (e) {
    toast(`Retrait impossible : ${e.message}`, 'err');
  }
  await chercherDoublons();
  chargerQuarantaine(true);
}
$('#q-doublons-chercher')?.addEventListener('click', chercherDoublons);
$('#q-doublons-source')?.addEventListener('change', chercherDoublons);
$('#q-doublons-table')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-doublon]');
  if (!btn) return;
  if (
    !(await confirmer(
      'Retirer cette copie du client ?\nLe fichier part en quarantaine, d’où tu peux le remettre. L’original reste chez son client.',
      'Retirer',
      { danger: true },
    ))
  )
    return;
  retirerDoublons([Number(btn.dataset.doublon)]);
});
$('#q-doublons-tout')?.addEventListener('click', async () => {
  if (!doublonsCopies.length) return;
  if (
    !(await confirmer(
      `Retirer ${pluriel(doublonsCopies.length, 'copie')} ?\nLes fichiers partent en quarantaine, d’où tu peux les remettre. Les originaux restent chez leurs clients.`,
      'Tout retirer',
      { danger: true },
    ))
  )
    return;
  retirerDoublons(doublonsCopies);
});

async function chargerQuarantaine(forcer = false) {
  let d;
  const p = new URLSearchParams({ page: quarantainePage, taille: 50 });
  if (quarantaineFiltre) p.set('q', quarantaineFiltre);
  if (quarantaineSource) p.set('source', quarantaineSource);
  if (quarantaineVerdict) p.set('verdict', quarantaineVerdict);
  if (forcer) p.set('rafraichir', '1');
  try {
    d = await api(`/api/quarantaine?${p}`);
  } catch {
    return;
  }
  quarantaineElements = d.elements || [];
  quarantainePage = d.page;
  const badge = $('#nav-quarantaine-count');
  if (badge) badge.textContent = d.total || '';
  if (d.total !== enQuarantaine) {
    enQuarantaine = d.total;
    rendreATraiter();
  }
  // Le filtre par organisme se remplit avec ce qui existe réellement.
  const sel = $('#q-filtre-source');
  if (sel && sel.options.length <= 1) {
    for (const [src, n] of Object.entries(d.parSource || {})) {
      sel.insertAdjacentHTML('beforeend', `<option value="${esc(src)}">${esc(LIB_SOURCE[src] || src)} (${n})</option>`);
    }
    sel.value = quarantaineSource;
  }
  $('#q-compte').textContent = d.filtres === d.total ? d.total : `${d.filtres} sur ${d.total}`;
  $('#q-trier').disabled = !d.total;
  majVide($('#q-vide'), {
    total: d.total,
    affiches: d.filtres,
    rien: 'Rien à vérifier : chaque document récupéré porte bien le nom ou l’identifiant de son client.',
    table: $('#table-quarantaine'),
  });
  quarantaineTotaux = { total: d.total, filtres: d.filtres, params: { q: quarantaineFiltre, source: quarantaineSource, verdict: quarantaineVerdict } };
  majBoutonVider();
  rendreQuarantaine();
  renderPagination(
    $('#q-pagination'),
    d.page,
    d.pages,
    (n) => {
      quarantainePage = n;
      chargerQuarantaine();
    },
    d.filtres,
  );
  majTri(d.tri);
}

function rendreQuarantaine() {
  const tb = $('#table-quarantaine tbody');
  if (!tb) return;
  rendreSiChange(
    tb,
    quarantaineElements
      .map((d) => {
        const t = d.tri;
        const ton = { autre: 'err', client: 'ok' }[t?.verdict] || '';
        const nom = d.libelle || d.fichier;
        return `<tr>
        <td class="nom">${nomClient(d.source, d.clientId, d.clientNom)}</td>
        <td>${esc(LIB_SOURCE[d.source] || d.source)}</td>
        <td><a class="lien-ligne" href="/api/quarantaine/file?id=${encodeURIComponent(d.id)}" target="_blank" rel="noopener" title="${esc(d.fichier)}">${esc(nom)}</a></td>
        <td class="aide">${esc(d.raison)}${t ? `<br /><strong class="verdict ${ton}">${esc(LIB_VERDICT[t.verdict] || t.verdict)}</strong> ${esc(t.motif)}` : ''}${
          d.reintegrable ? '' : '<br />À supprimer : il sera récupéré à nouveau.'
        }</td>
        <td class="date">${fmtJour(d.date)}</td>
        <td><span class="row-actions">
          <a class="btn small" href="/api/quarantaine/file?id=${encodeURIComponent(d.id)}" target="_blank" rel="noopener">Ouvrir</a>
          ${d.reintegrable ? `<button type="button" class="btn small primary" data-q-ok="${esc(d.id)}" title="Le classer dans le dossier du client">C’est ce client</button>` : ''}
          <button type="button" class="btn small danger" data-q-del="${esc(d.id)}" aria-label="Supprimer ${esc(nom)}">Supprimer</button>
        </span></td>
      </tr>`;
      })
      .join(''),
  );
}

// ---- Vidage de la quarantaine (admin) --------------------------------------
// Le bouton porte sur la SÉLECTION affichée : sans filtre il vide tout, avec un filtre il
// se limite à ce qu'on voit — pour pouvoir ne purger qu'un organisme ou qu'un verdict.
const aDesFiltres = (p = {}) => !!(p.q || p.source || p.verdict);

function majBoutonVider() {
  const b = $('#q-vider');
  if (!b) return;
  const { total, filtres, params } = quarantaineTotaux;
  const n = aDesFiltres(params) ? filtres : total;
  b.hidden = moi?.role !== 'admin' || !n;
  b.textContent = aDesFiltres(params) ? `Supprimer les ${n} documents affichés` : `Vider la quarantaine (${n})`;
}

$('#q-vider')?.addEventListener('click', async () => {
  // Compte ET filtres proviennent du même affichage : si l'utilisateur a changé un filtre
  // depuis, le serveur comptera autre chose que `attendu` et refusera plutôt que d'élargir.
  const { total, filtres, params } = quarantaineTotaux;
  const filtree = aDesFiltres(params);
  const n = filtree ? filtres : total;
  if (!n) return;
  const quoi = filtree ? `${pluriel(n, 'document')} (la sélection affichée)` : `toute la quarantaine, soit ${pluriel(n, 'document')}`;
  if (
    !(await confirmer(
      `Supprimer définitivement ${quoi} ?\n` +
        'Ces documents n’ont jamais été classés : ils seront retéléchargés et revérifiés à la prochaine récupération. ' +
        'Seuls ceux qui auraient disparu du site entre-temps seraient perdus.',
      'Supprimer',
      { danger: true },
    ))
  )
    return;
  const b = $('#q-vider');
  b.disabled = true;
  try {
    const p = new URLSearchParams({ attendu: String(n) });
    if (params.q) p.set('q', params.q);
    if (params.source) p.set('source', params.source);
    if (params.verdict) p.set('verdict', params.verdict);
    const r = await api(`/api/quarantaine/tout?${p}`, { method: 'DELETE' });
    toast(`${pluriel(r.supprimes, 'document supprimé', 'documents supprimés')}${r.echecs ? `, ${pluriel(r.echecs, 'échec')}` : ''}.`, r.echecs ? 'err' : 'ok');
    if (r.details?.length) console.warn('Échecs du vidage :', r.details);
  } catch (e) {
    toast(e.message, 'err');
  }
  b.disabled = false;
  quarantainePage = 1;
  await chargerQuarantaine(true);
});

// ---- Tri automatique de la quarantaine -------------------------------------
function majTri(t) {
  const panneau = $('#q-tri-panneau');
  if (!panneau || !t) return;
  // Une analyse vient de se terminer : on arrête le rafraîchissement automatique.
  const finAnalyse = !t.actif && triTimer;
  if (finAnalyse) {
    clearInterval(triTimer);
    triTimer = null;
  }
  // Plus rien d'analysé (quarantaine vidée, ou verdicts tous appliqués) : le panneau
  // afficherait des chiffres périmés et des boutons qui ne feraient plus rien.
  if (!t.actif && !t.analyses) {
    panneau.hidden = true;
    if (finAnalyse) chargerQuarantaine(true);
    return;
  }
  panneau.hidden = false;
  const pct = t.total ? Math.round((t.fait / t.total) * 100) : 0;
  $('#q-tri-fill').style.width = `${pct}%`;
  $('#q-tri-encours').hidden = !t.actif;
  $('#q-tri-resultat').hidden = t.actif;
  $('#q-tri-etat').textContent = t.actif
    ? `Analyse en cours : ${t.fait} sur ${pluriel(t.total, 'document')}…`
    : t.erreur
      ? `Analyse interrompue : ${t.erreur}`
      : `${pluriel(t.analyses, 'document analysé', 'documents analysés')}.`;
  const c = t.compte || {};
  $('#q-tri-compte').innerHTML = Object.entries(LIB_VERDICT)
    .filter(([k]) => c[k])
    .map(([k, lib]) => `<li><strong>${c[k]}</strong> ${esc(lib)}</li>`)
    .join('');
  $('#q-appliquer-client').disabled = !c.client;
  $('#q-appliquer-autre').disabled = !c.autre;
  $('#q-appliquer-client').textContent = c.client ? `Classer ${pluriel(c.client, 'document')} chez leur client` : 'Aucun document à classer';
  $('#q-appliquer-autre').textContent = c.autre ? `Supprimer ${pluriel(c.autre, 'document')} d’autres clients` : 'Aucun document d’un autre client';
  // Pendant l'analyse on rafraîchit tout seul (l'arrêt est géré en tête de fonction).
  if (t.actif && !triTimer) triTimer = setInterval(async () => majTri(await api('/api/quarantaine/tri').catch(() => null)), 2000);
  if (finAnalyse) chargerQuarantaine(true);
}

$('#q-trier')?.addEventListener('click', async () => {
  if (
    !(await confirmer(
      'Analyser tous les documents en quarantaine ?\nChaque PDF est relu pour déterminer à qui il appartient. Rien n’est supprimé ni déplacé : tu verras le bilan avant de décider.',
      'Analyser',
    ))
  )
    return;
  try {
    await api('/api/quarantaine/analyser', { method: 'POST' });
    toast('Analyse lancée.', 'ok');
    majTri(await api('/api/quarantaine/tri'));
  } catch (e) {
    toast(e.message, 'err');
  }
});
$('#q-tri-stop')?.addEventListener('click', async () => {
  await api('/api/quarantaine/tri/stop', { method: 'POST' }).catch(() => {});
  toast('Arrêt demandé.', 'ok');
});
$('#q-tri-fermer')?.addEventListener('click', () => {
  $('#q-tri-panneau').hidden = true;
});

async function appliquerTri(verdict, question) {
  if (!(await confirmer(question, verdict === 'client' ? 'Classer' : 'Supprimer', { danger: verdict !== 'client' }))) return;
  const btn = verdict === 'client' ? $('#q-appliquer-client') : $('#q-appliquer-autre');
  btn.disabled = true;
  try {
    const r = await api('/api/quarantaine/appliquer', { method: 'POST', body: JSON.stringify({ verdicts: [verdict] }) });
    const parts = [];
    if (r.reintegres) parts.push(`${r.reintegres} remis dans le dossier du client`);
    if (r.supprimes) parts.push(`${pluriel(r.supprimes, 'retiré')} de la quarantaine`);
    if (r.echecs) parts.push(pluriel(r.echecs, 'échec'));
    toast(parts.join(', ') || 'Rien à faire.', r.echecs ? 'err' : 'ok');
    if (r.details?.length) console.warn('Échecs du tri :', r.details);
  } catch (e) {
    toast(e.message, 'err');
  }
  await chargerQuarantaine(true);
  chargerDocuments();
}

$('#q-appliquer-client')?.addEventListener('click', () =>
  appliquerTri(
    'client',
    'Classer ces documents chez leur client ?\nIls mentionnent bien leur client et ont été mis de côté à tort. Ceux dont la destination est connue y retournent ; les autres seront récupérés et classés au prochain passage.',
  ),
);
$('#q-appliquer-autre')?.addEventListener('click', () =>
  appliquerTri(
    'autre',
    'Supprimer les documents d’autres clients ?\nLe nom et l’identifiant lus dans le PDF désignent un autre client du cabinet. La suppression est définitive ; les documents de chaque client continuent d’être récupérés normalement.',
  ),
);

$('#table-quarantaine')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-q-ok], button[data-q-del]');
  if (!btn) return;
  const id = btn.dataset.qOk || btn.dataset.qDel;
  const doc = quarantaineElements.find((d) => d.id === id);
  btn.disabled = true;
  try {
    if (btn.dataset.qOk) {
      const r = await api('/api/quarantaine/reintegrer', { method: 'POST', body: JSON.stringify({ id }) });
      toast(`Document réintégré dans le dossier de ${doc?.clientNom || 'ce client'}.`, 'ok');
      if (r.destination) console.log('Réintégré :', r.destination);
    } else {
      if (
        !(await confirmer(
          `Supprimer ${doc?.libelle || doc?.fichier || 'ce document'}${doc?.clientNom ? `, attendu pour ${doc.clientNom}` : ''} ?\nIl sera retéléchargé au prochain passage s'il est toujours en ligne.`,
          'Supprimer',
          { danger: true },
        ))
      ) {
        btn.disabled = false;
        return;
      }
      await api('/api/quarantaine', { method: 'DELETE', body: JSON.stringify({ id }) });
      toast('Document supprimé.', 'ok');
    }
    await chargerQuarantaine(true);
    chargerDocuments();
  } catch (err) {
    toast(err.message, 'err');
    btn.disabled = false;
  }
});
let qRechercheTimer = null;
$('#q-recherche')?.addEventListener('input', (e) => {
  quarantaineFiltre = e.target.value.trim();
  clearTimeout(qRechercheTimer);
  qRechercheTimer = setTimeout(() => {
    quarantainePage = 1;
    chargerQuarantaine();
  }, 250);
});
$('#q-filtre-source')?.addEventListener('change', (e) => {
  quarantaineSource = e.target.value;
  quarantainePage = 1;
  chargerQuarantaine();
});
$('#q-filtre-verdict')?.addEventListener('change', (e) => {
  quarantaineVerdict = e.target.value;
  quarantainePage = 1;
  chargerQuarantaine();
});
$('#q-rafraichir')?.addEventListener('click', () => chargerQuarantaine(true));

async function rafraichir() {
  // chargerDashboard : les sondes periodiques se mettent en veille au repos, c'est donc
  // ici que les compteurs prennent leur valeur DEFINITIVE de fin de tournee.
  await Promise.all([
    chargerDashboard(),
    chargerCabinets().then(chargerClients),
    chargerRuns(),
    chargerDocuments(),
    chargerQuarantaine(),
    chargerListeNoire('/api', 'imp'),
  ]);
}
suivreAdresse();
chargerMoi().then(suivreAdresse); // les onglets réservés aux administrateurs viennent d'apparaître
chargerConfig();
rafraichir();
chargerAttentes();
chargerLienClient();
chargerParClient(); // au demarrage aussi : alimente le compteur « Clients » de la sidebar
chargerMessages(); // idem pour le compteur « Messages »
chargerBranding();
suivreEtat();
afficherVersion();
suivreProgression();
// L'historique ne bouge que pendant une tournee. A la fin, suivreProgression()
// appelle rafraichir() (qui inclut chargerRuns) : rien n'est perdu au repos.
sonde(chargerRuns, 5000, { actifSi: () => quelqueChoseTourne });
// Les listes de documents peuvent etre volumineuses (plafond urssaf releve a 50000) :
// on ne les recharge periodiquement que si l'onglet Documents est REELLEMENT affiche.
// Ailleurs, activerOnglet('documents') et le rafraichir() de fin de tournee suffisent.
sonde(chargerDocuments, 30000, { actifSi: () => ongletActif === 'documents' });
// Compteurs : utiles quand le tableau de bord est affiche, et pendant une tournee
// (le compteur « Documents » de la barre laterale progresse en direct).
sonde(chargerDashboard, 10000, { actifSi: () => ongletActif === 'dashboard' || quelqueChoseTourne });
// Avancement : le panneau ne s'affiche que sur le tableau de bord, mais la sonde doit
// aussi tourner pendant une tournee depuis n'importe quel onglet — c'est elle qui
// detecte la FIN et declenche le rafraichissement des tableaux.
sonde(suivreProgression, 2000, { actifSi: () => ongletActif === 'dashboard' || quelqueChoseTourne });

// ---- Anti gestionnaires de mots de passe -----------------------------------
// Les formulaires de comptes (identifiant + mot de passe des sources) sont pris
// pour des formulaires de connexion par les extensions (Dashlane, Bitwarden...) :
// fenetres intempestives, remplissage et SOUMISSION automatiques a l'ouverture
// des Parametres (toasts « Identifiant requis » en serie). On marque ces champs
// comme hors-jeu avec les attributs d'exclusion propres a chaque extension.
for (const f of document.querySelectorAll('form')) {
  if (!f.querySelector('input[type="password"]')) continue;
  f.setAttribute('autocomplete', 'off');
  for (const inp of f.querySelectorAll('input[name="login"], input[type="password"]')) {
    inp.setAttribute('autocomplete', inp.type === 'password' ? 'new-password' : 'off');
    inp.setAttribute('data-lpignore', 'true'); // LastPass
    inp.setAttribute('data-1p-ignore', ''); // 1Password
    inp.setAttribute('data-bwignore', ''); // Bitwarden
    inp.setAttribute('data-protonpass-ignore', 'true'); // Proton Pass
  }
}
