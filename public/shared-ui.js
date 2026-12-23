// Composants d'interface partagés par toutes les pages : dates, états, menus de ligne,
// fenêtres, filtres, onglets. Chargé AVANT app.js ; tout est exposé en global (scripts
// classiques), et rien ici n'appelle le serveur.
/* eslint no-unused-vars: ["warn", { "vars": "local" }] -- fonctions utilisées par les autres scripts */

// ---- Textes ------------------------------------------------------------------
// « 1 client », « 12 clients » ; pluriel irrégulier en troisième argument.
function pluriel(n, mot, plusieurs = mot.replace(/(\S+)/g, '$1s')) {
  return `${n} ${n > 1 ? plusieurs : mot}`;
}
// Horodatage SQLite (UTC, « AAAA-MM-JJ HH:MM:SS ») -> date locale. Un seul format partout :
// JJ/MM/AAAA, avec l'heure quand elle aide à situer un passage.
function dateSqlite(s) {
  const d = new Date(String(s).replace(' ', 'T') + (/Z$|[+-]\d\d:\d\d$/.test(s) ? '' : String(s).length > 10 ? 'Z' : ''));
  return isNaN(d) ? null : d;
}
function fmtJour(s) {
  if (!s) return '—';
  return dateSqlite(s)?.toLocaleDateString('fr-FR') ?? s;
}
// Un passage récent se reconnaît à son heure : après deux essais, on sait lequel est affiché.
// « 14:32 » aujourd'hui, « hier 02:00 », puis la date ; au survol, toujours la date et l'heure.
function fmtPassage(s) {
  const d = s && dateSqlite(s);
  if (!d) return fmtJour(s);
  const jours = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  if (jours !== 0 && jours !== 1) return fmtJour(s);
  return `${jours ? 'hier ' : ''}${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
}
function fmtDate(s) {
  if (!s) return '—';
  const d = dateSqlite(s);
  return d ? `${d.toLocaleDateString('fr-FR')} ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : s;
}

// ---- État d'un client (dernière récupération) ----------------------------------
// Un vocabulaire, une forme : icône + mot, jamais la couleur seule.
const ETATS = {
  succes: { nom: 'À jour', classe: 'ok', icone: 'ph ph-check' },
  echec: { nom: 'En échec', classe: 'ko', icone: 'ph ph-warning' },
  bloque: { nom: 'Mot de passe refusé', classe: 'ko', icone: 'ph ph-lock-simple' },
  corrige: { nom: 'Modifié, à relancer', classe: 'neutre', icone: 'ph ph-arrow-clockwise' },
  jamais: { nom: 'Jamais récupéré', classe: 'neutre', icone: 'ph ph-minus' },
};
function etatClient(c) {
  // Identifiant ou mot de passe changé depuis le refus : le serveur lève le verrou, reste à relancer.
  if (c.dernier_statut === 'echec_mdp') return c.verrouille === false ? 'corrige' : 'bloque';
  if (!c.dernier_statut) return 'jamais';
  return c.dernier_statut === 'echec' ? 'echec' : 'succes';
}
function statut(etat) {
  const e = ETATS[etat];
  return `<span class="statut ${e.classe}"><i class="${e.icone}" aria-hidden="true"></i>${e.nom}</span>`;
}
// La raison d'un échec en trois mots, pour les listes : assez pour savoir quoi faire. Le message
// complet du robot reste au survol et dans la fiche du client. Rien de reconnu : le message tel quel.
const INTROUVABLE = 'Dossier introuvable sur le site';
const MOTIFS = [
  [/compte tiers.*refus/i, 'Compte tiers refusé'],
  [/habilitation/i, 'Habilitation manquante'],
  [/aucun r[ée]sultat|dossier.*introuvable/i, INTROUVABLE],
  [/code de sécurité|double authentification/i, 'Code de sécurité non reçu'],
  [/session.*(expir|introuvable)|captcha/i, 'Session expirée'],
  [/compte.*bloqué/i, 'Compte bloqué par la caisse'],
  [/non configuré?/i, 'Compte non configuré'],
  [/indisponible|erreur technique|maintenance|HTTP 5\d\d/i, 'Site indisponible'],
  [/timeout|exceeded|délai|\b\d+ ?s\b/i, 'Pas de réponse du site'],
  [/net::|ECONN|ENOTFOUND|fetch failed/i, 'Connexion au site perdue'],
  [/t[ée]l[ée]chargement|non-PDF/i, 'Téléchargement impossible'],
];
const motifCourt = (message) => MOTIFS.find(([forme]) => forme.test(message))?.[1] || message;
// Relancer n'y changera rien : c'est la fiche, le compte ou la caisse qu'il faut voir d'abord.
const modifieDepuis = (c) => String(c.updated_at || '') > String(c.dernier_run || '');
const SANS_ISSUE = ['Habilitation manquante', INTROUVABLE, 'Compte bloqué par la caisse', 'Compte non configuré', 'Compte tiers refusé'];
const attendAction = (c) => {
  const etat = etatClient(c);
  return etat !== 'succes' && !(etat === 'echec' && SANS_ISSUE.includes(motifCourt(c.dernier_message || '')) && !modifieDepuis(c));
};
// Cellule « Dernière récupération » : état, date, et la raison quand il y a un problème.
function celluleEtat(c, { complet = false } = {}) {
  const etat = etatClient(c);
  const message = etat === 'echec' && c.dernier_message;
  const motif = message ? `<span class="motif" title="${esc(message)}">${esc(complet ? message : motifCourt(message))}</span>` : '';
  return `<div class="etat-client">${statut(etat)}${c.dernier_run ? `<span class="date" title="${fmtDate(c.dernier_run)}">${fmtPassage(c.dernier_run)}</span>` : ''}${motif}</div>`;
}

// Le nom d'un client ouvre sa fiche, dans toutes les listes (ouvrirFicheDe, app.js).
const lienClient = (source, c) => `<button type="button" class="lien-ligne" data-fiche="${source}:${c.id}">${esc(c.nom)}</button>`;
// Ailleurs (documents, messages, quarantaine) : le lien, si le client est toujours suivi.
const nomClient = (source, id, nom) => (PORTEFEUILLE[source]?.clients.some((c) => c.id === id) ? lienClient(source, { id, nom }) : esc(nom || '—'));
document.addEventListener('click', (e) => {
  const [source, id] = e.target.closest?.('[data-fiche]')?.dataset.fiche.split(':') || [];
  if (source) ouvrirFicheDe(source, Number(id));
});

// Nombre de documents, cliquable. Sur téléphone la colonne n'a plus d'en-tête : le mot suit.
function lienDocs(c, attributs) {
  const mot = `<span class="sur-tel">&nbsp;${c.nb_docs > 1 ? 'documents' : 'document'}</span>`;
  return c.nb_docs
    ? `<button type="button" class="lien" ${attributs} aria-label="${pluriel(c.nb_docs, 'document')} de ${esc(c.nom)}">${c.nb_docs}${mot}</button>`
    : `0${mot}`;
}

// ---- Menu « … » d'une ligne ----------------------------------------------------
// Popover natif : au premier plan (jamais rogné par une table qui défile), fermé par Échap ou
// un clic ailleurs. Les boutons restent DANS la ligne : les écouteurs des tables les voient.
function menuLigne(id, nom, boutons) {
  return `<button type="button" class="btn small icone" popovertarget="menu-${id}" aria-label="Autres actions pour ${esc(nom)}"><i class="ph ph-dots-three" aria-hidden="true"></i></button>
    <div class="menu-actions" id="menu-${id}" popover>${boutons}</div>`;
}
document.addEventListener(
  'beforetoggle',
  (e) => {
    const menu = e.target;
    if (e.newState !== 'open' || !menu.classList?.contains('menu-actions')) return;
    const b = document.querySelector(`[popovertarget="${menu.id}"]`).getBoundingClientRect();
    const basLibre = innerHeight - b.bottom > 220;
    menu.style.top = basLibre ? `${b.bottom + 4}px` : 'auto';
    menu.style.bottom = basLibre ? 'auto' : `${innerHeight - b.top + 4}px`;
    menu.style.right = `${Math.max(8, document.documentElement.clientWidth - b.right)}px`;
  },
  true,
);
const fermerMenus = () => document.querySelectorAll('.menu-actions:popover-open').forEach((m) => m.hidePopover());
document.addEventListener('click', (e) => e.target.closest?.('.menu-actions button, .menu-actions a') && fermerMenus(), true);
addEventListener('scroll', fermerMenus, { passive: true });

// ---- Portefeuille ----------------------------------------------------------------
// Les listes de clients déjà chargées par chaque page, réunies : le tableau de bord, la page
// Clients et la recherche s'en servent sans rien redemander au serveur. Chaque organisme y dépose
// aussi ses actions ({ recuperer(id), editer(id) }), avant d'afficher sa liste qui s'en sert.
const PORTEFEUILLE = {};
let annoncePrevue = false;
function publierClients(source, clients, actions) {
  PORTEFEUILLE[source] = { clients, ...actions };
  if (annoncePrevue) return;
  annoncePrevue = true;
  requestAnimationFrame(() => {
    annoncePrevue = false;
    dispatchEvent(new Event('portefeuille'));
  });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-pf]');
  if (!b) return;
  const [action, source, id] = b.dataset.pf.split(':');
  PORTEFEUILLE[source]?.[action](Number(id));
});
// Dossier introuvable : vérifier l'identifiant d'abord ; fiche modifiée depuis, on peut réessayer.
const ficheAVerifier = (c) => etatClient(c) === 'echec' && motifCourt(c.dernier_message || '') === INTROUVABLE && !modifieDepuis(c);
const aCorriger = (c) => etatClient(c) === 'bloque' || ficheAVerifier(c);
const sansCompte = (source, c) => source === 'urssaf' && !c.cabinet_id;
// Le bouton principal d'un client, le même partout : corriger si le mot de passe est refusé.
function boutonClient(source, c) {
  if (sansCompte(source, c))
    return `<button type="button" class="btn small primary" data-pf="editer:${source}:${c.id}" aria-label="Rattacher à un compte : ${esc(c.nom)}">Rattacher</button>`;
  if (ficheAVerifier(c))
    return `<button type="button" class="btn small primary" data-pf="editer:${source}:${c.id}" aria-label="Modifier : ${esc(c.nom)}">Modifier</button>`;
  // Impôts et URSSAF : le mot de passe est celui du compte du cabinet, pas du client (corriger).
  const [action, nom] =
    etatClient(c) === 'bloque'
      ? [PORTEFEUILLE[source].corriger ? 'corriger' : 'editer', 'Corriger']
      : ['recuperer', etatClient(c) === 'echec' ? 'Réessayer' : 'Récupérer'];
  return `<button type="button" class="btn small${attendAction(c) ? ' primary' : ''}" data-pf="${action}:${source}:${c.id}" aria-label="${nom} : ${esc(c.nom)}">${nom}</button>`;
}
// Le même, dans la liste d'un organisme. La couleur est réservée aux clients qui attendent quelque chose.
function boutonRecuperer(source, c, attributs) {
  if (aCorriger(c) || sansCompte(source, c)) return boutonClient(source, c);
  const nom = etatClient(c) === 'echec' ? 'Réessayer' : 'Récupérer';
  return `<button type="button" class="btn small${attendAction(c) ? ' primary' : ''}" ${attributs} aria-label="${nom} : ${esc(c.nom)}">${nom}</button>`;
}

// Quand le bouton principal corrige, relancer tel quel reste possible, dans le menu.
const relancerQuandMeme = (c, attributs) => (aCorriger(c) ? `<button type="button" ${attributs}>Réessayer quand même</button>` : '');

// ---- Rendu -----------------------------------------------------------------------
// Les listes sont relues toutes les quelques secondes pendant une tournée : on ne réécrit que
// si quelque chose a changé, et jamais sous un menu ouvert (sinon focus et menu disparaissent).
const dernierRendu = new WeakMap();
const renduEnAttente = new Map();
function rendreAttente(el) {
  const html = renduEnAttente.get(el);
  renduEnAttente.delete(el);
  rendreSiChange(el, html);
}
function rendreSiChange(el, html) {
  if (dernierRendu.get(el) === html) return false;
  const menu = el.querySelector('.menu-actions:popover-open');
  if (menu) {
    if (!renduEnAttente.has(el)) menu.addEventListener('toggle', () => rendreAttente(el), { once: true });
    renduEnAttente.set(el, html);
    return false;
  }
  dernierRendu.set(el, html);
  el.innerHTML = html;
  return true;
}

// Une case cochée à la main change la ligne sans passer par ici : le dernier rendu ne vaut plus.
document.addEventListener('change', (e) => dernierRendu.delete(e.target.closest?.('tbody')), true);

// ---- Tri d'un tableau de clients ---------------------------------------------------
// Les en-têtes portent data-sort="champ". Sur téléphone (sans en-têtes), une liste « Trier par »
// les remplace, à côté de la recherche. Renvoie la fonction qui trie une liste.
function triable(table, rendre) {
  const ths = [...table.querySelectorAll('th.triable')];
  const tri = { col: 'nom', dir: 1 };
  const choix = document.createElement('select');
  choix.className = 'choix-tri';
  choix.setAttribute('aria-label', 'Trier par');
  choix.innerHTML = ths.map((th) => `<option value="${th.dataset.sort}">Tri : ${esc(th.textContent.trim().toLowerCase())}</option>`).join('');
  const barre = table.closest('.panel').querySelector('.toolbar');
  (barre.querySelector('.filtres') || barre.querySelector('input[type="search"]')).after(choix);
  const marquer = () => {
    for (const th of ths) {
      if (th.dataset.sort === tri.col) th.setAttribute('aria-sort', tri.dir === 1 ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    }
    choix.value = tri.col;
  };
  // Le plus récent, le plus fourni d'abord : c'est ce qu'on cherche en triant ces colonnes.
  const sensInitial = (col) => (['nb_docs', 'dernier_run'].includes(col) ? -1 : 1);
  const trierPar = (col) => {
    tri.dir = tri.col === col ? -tri.dir : sensInitial(col);
    tri.col = col;
    marquer();
    rendre();
  };
  for (const th of ths) th.querySelector('button').addEventListener('click', () => trierPar(th.dataset.sort));
  choix.addEventListener('change', () => trierPar(choix.value));
  marquer();
  const cle = (c) => (tri.col === 'nb_docs' ? c.nb_docs || 0 : norm(String(c[tri.col] || '')));
  return (liste) =>
    [...liste].sort((a, b) => {
      const x = cle(a);
      const y = cle(b);
      if (x === y) return norm(a.nom).localeCompare(norm(b.nom));
      return (x < y ? -1 : 1) * tri.dir;
    });
}

// ---- Filtres sur téléphone -------------------------------------------------------
// Les listes d'une barre d'outils s'y replient derrière « Filtres », qui dit combien sont actifs.
document.querySelectorAll('.toolbar').forEach((barre) => {
  const listes = () => [...barre.querySelectorAll('select:not(.choix-tri)')].filter((s) => !s.nextElementSibling?.classList.contains('segments'));
  const recherche = barre.querySelector('input[type="search"]');
  if (!recherche || barre.querySelectorAll('select').length < 2) return;
  const bouton = document.createElement('button');
  bouton.type = 'button';
  bouton.className = 'btn filtres';
  const maj = () => {
    const n = listes().filter((s) => s.value).length;
    bouton.textContent = n ? `Filtres (${n})` : 'Filtres';
  };
  bouton.setAttribute('aria-expanded', 'false');
  bouton.addEventListener('click', () => bouton.setAttribute('aria-expanded', barre.classList.toggle('ouverte')));
  barre.addEventListener('change', maj);
  maj();
  recherche.after(bouton);
  barre.classList.add('repliable');
});

// ---- Fenêtres --------------------------------------------------------------------
// Écrites dans index.html à côté de leur page, mais rattachées au <body> : une page masquée
// cacherait sa fenêtre, or on corrige aussi un client depuis le tableau de bord ou sa fiche.
document.querySelectorAll('.tab-pane dialog:not(.volet)').forEach((d) => document.body.append(d));
// data-ouvrir="id" ouvre un <dialog>, data-fermer ferme celui qui le contient.
document.addEventListener('click', (e) => {
  const ouvrir = e.target.closest?.('[data-ouvrir]');
  if (ouvrir) {
    ouvrir.closest('dialog')?.close(); // d'une fenêtre à l'autre, jamais empilées
    document.getElementById(ouvrir.dataset.ouvrir).showModal();
  }
  e.target.closest?.('[data-fermer]')?.closest('dialog').close();
  const copier = e.target.closest?.('[data-copier-valeur]');
  if (copier) copierTexte(document.getElementById(copier.dataset.copierValeur).value);
});

// « Afficher » dans un champ mot de passe : on relit ce qu'on tape avant de risquer un blocage.
function revelable(champ) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'lien reveler';
  b.textContent = 'Afficher';
  const montrer = (oui) => {
    champ.type = oui ? 'text' : 'password';
    b.textContent = oui ? 'Masquer' : 'Afficher';
    b.setAttribute('aria-label', oui ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
  };
  montrer(false);
  b.addEventListener('click', () => {
    montrer(champ.type === 'password');
    champ.focus();
  });
  champ.form.addEventListener('reset', () => montrer(false));
  champ.autocomplete = 'new-password';
  champ.placeholder = ''; // il passerait sous le bouton, et le libellé suffit
  champ.closest('label').after(b);
  const boite = document.createElement('div');
  boite.className = 'avec-reveler';
  b.before(boite);
  boite.append(champ.closest('label'), b);
}

// Remplacent confirm() et prompt(). La première ligne de la question devient le titre ; le bouton
// porte le nom de l'action, pas « OK ».
function boiteDialogue({ question, action, danger, champ }) {
  const d = document.createElement('dialog');
  const [titre, ...suite] = question.split('\n').filter((l) => l.trim());
  d.className = 'fenetre fenetre-question';
  d.setAttribute('aria-labelledby', 'question-titre');
  d.innerHTML = `<form method="dialog">
      <h2 id="question-titre">${esc(titre)}</h2>
      ${suite.map((l) => `<p>${esc(l)}</p>`).join('')}
      ${champ ? `<input name="valeur" aria-labelledby="question-titre" autocomplete="off" value="${esc(champ.valeur || '')}" />` : ''}
      <div class="form-actions">
        <button type="button" class="btn" data-fermer>Annuler</button>
        <button type="submit" class="btn ${danger ? 'danger plein' : 'primary'}" value="oui">${esc(action)}</button>
      </div>
    </form>`;
  document.body.append(d);
  d.showModal();
  (champ ? d.querySelector('input') : d.querySelector('[type=submit]')).focus();
  if (champ) d.querySelector('input').select();
  return new Promise((ok) =>
    d.addEventListener('close', () => {
      const oui = d.returnValue === 'oui';
      ok(champ ? (oui ? d.querySelector('input').value : null) : oui);
      d.remove();
    }),
  );
}
const confirmer = (question, action = 'Continuer', { danger = false } = {}) => boiteDialogue({ question, action, danger });
const demander = (question, valeur = '', action = 'Enregistrer') => boiteDialogue({ question, action, champ: { valeur } });

// ---- Filtre d'état en segments ----------------------------------------------------
// Le <select> d'origine garde la valeur et ses écouteurs ; on l'habille de boutons qui montrent
// combien de clients sont dans chaque état. Les états vides ne sont pas proposés.
function majSegments(select, clients) {
  let barre = select.nextElementSibling;
  if (!barre?.classList.contains('segments')) {
    barre = document.createElement('div');
    barre.className = 'segments';
    barre.setAttribute('role', 'group');
    barre.setAttribute('aria-label', select.getAttribute('aria-label'));
    select.after(barre);
    select.hidden = true;
    barre.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      select.value = b.dataset.valeur;
      select.dispatchEvent(new Event('change'));
      barre.querySelector(`[data-valeur="${b.dataset.valeur}"]`)?.focus();
    });
  }
  const compte = { '': clients.length };
  for (const c of clients) compte[etatClient(c)] = (compte[etatClient(c)] || 0) + 1;
  rendreSiChange(
    barre,
    [...select.options]
      .filter((o) => !o.value || compte[o.value] || o.value === select.value)
      .map(
        (o) =>
          `<button type="button" data-valeur="${o.value}" aria-pressed="${o.value === select.value}">${esc(o.textContent)} <span class="compteur">${compte[o.value] || 0}</span></button>`,
      )
      .join(''),
  );
}

// ---- Liste vide ------------------------------------------------------------------
// Distingue « rien encore » (que faire ?) de « rien ne correspond aux filtres » (les effacer).
function majVide(el, { total, affiches, rien, table }) {
  el.hidden = affiches > 0;
  if (table) table.hidden = affiches === 0;
  if (affiches) return;
  rendreSiChange(
    el,
    total ? `Aucun résultat avec ces filtres. <button type="button" class="btn small" data-effacer-filtres>Effacer les filtres</button>` : esc(rien),
  );
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-effacer-filtres]');
  if (!b) return;
  for (const champ of b.closest('.panel').querySelectorAll('.toolbar input[type=search], .toolbar select:not(.choix-tri)')) {
    if (!champ.value) continue;
    champ.value = '';
    champ.dispatchEvent(new Event(champ.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  }
});

// ---- Pagination ------------------------------------------------------------------
// data-nom sur l'élément : ce qu'on compte (« client », « document »…).
function renderPagination(el, page, totalPages, onGo, total) {
  el.hidden = totalPages <= 1;
  el.innerHTML = '';
  if (el.hidden) return;
  el.setAttribute('role', 'navigation');
  el.setAttribute('aria-label', 'Pages');
  const bouton = (icone, nom, p) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `<i class="${icone}" aria-hidden="true"></i>`;
    b.title = nom;
    b.setAttribute('aria-label', nom);
    b.disabled = p < 1 || p > totalPages || p === page;
    b.onclick = () => {
      onGo(p);
      const suite = el.querySelector(`[aria-label="${nom}"]`);
      (suite?.disabled ? el.querySelector('button:not(:disabled)') : suite)?.focus({ preventScroll: true });
    };
    return b;
  };
  const info = document.createElement('span');
  info.className = 'info';
  info.textContent = `Page ${page} sur ${totalPages}, ${pluriel(total, el.dataset.nom || 'élément')}`;
  el.append(
    bouton('ph ph-caret-double-left', 'Première page', page === 1 ? 0 : 1),
    bouton('ph ph-caret-left', 'Page précédente', page - 1),
    info,
    bouton('ph ph-caret-right', 'Page suivante', page + 1),
    bouton('ph ph-caret-double-right', 'Dernière page', page === totalPages ? 0 : totalPages),
  );
}

// ---- Onglets dans une page ---------------------------------------------------------
// <div role="tablist"> de boutons role="tab" dont aria-controls désigne la section. Flèches du
// clavier comprises ; activation = clic, pour que les écouteurs existants suivent.
function activerVue(bouton) {
  for (const b of bouton.closest('[role=tablist]').querySelectorAll('[role=tab]')) {
    const actif = b === bouton;
    b.setAttribute('aria-selected', actif);
    b.tabIndex = actif ? 0 : -1;
    document.getElementById(b.getAttribute('aria-controls')).hidden = !actif;
  }
  const barre = bouton.parentElement;
  if (barre.scrollWidth > barre.clientWidth) barre.scrollLeft = bouton.offsetLeft - (barre.clientWidth - bouton.offsetWidth) / 2;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[role=tab]');
  if (b) activerVue(b);
});
document.addEventListener('keydown', (e) => {
  const b = e.target.closest?.('[role=tab]');
  const pas = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!b || !pas) return;
  const tous = [...b.closest('[role=tablist]').querySelectorAll('[role=tab]')].filter((x) => !x.hidden);
  const suivant = tous[(tous.indexOf(b) + pas + tous.length) % tous.length];
  suivant.focus();
  suivant.click();
});

// Historique d'un organisme : demandé seulement quand son onglet est à l'écran, pas au démarrage
// du portail ni pendant qu'on travaille ailleurs. Renvoie la fonction à appeler pour l'actualiser.
function historique(prefixe, charger) {
  const vue = document.getElementById(`${prefixe}-vue-historique`);
  document.getElementById(`${prefixe}-onglet-historique`).addEventListener('click', charger);
  return () => vue.checkVisibility() && charger();
}

// Tableaux en CARTES sur téléphone : chaque cellule reçoit le libellé de sa colonne
// (data-label) et son rôle (titre de la carte, case à cocher, actions, masquée) ; la mise en
// page est dans style.css (@media max-width 640px) — rien ne change sur grand écran.
// Rôle forcé par colonne : <th data-carte="titre|masquer|large">. Sinon : titre = première
// colonne libellée, actions = colonne sans libellé (ou « Actions »).
// Les lignes sont produites par innerHTML à chaque rendu : un observateur étiquette les
// nouvelles lignes (une fois par image, toutes tables confondues).
(function cartesMobiles() {
  const nettoyer = (t) => t.replace(/[↑↓]/g, '').replace(/\s+/g, ' ').trim();
  function etiqueter(table) {
    const ths = table.tHead?.rows[0]?.cells;
    if (!ths) return;
    table.classList.add('cartes');
    const cols = [...ths].map((th) => {
      const check = th.classList.contains('col-check') || !!th.querySelector('input[type="checkbox"]');
      const label = check ? '' : nettoyer(th.textContent);
      const role = th.dataset.carte || (!check && (!label || /^actions?$/i.test(label)) ? 'actions' : '');
      return { label: role === 'actions' ? '' : label, check, role };
    });
    let titre = cols.findIndex((c) => c.role === 'titre');
    if (titre < 0) titre = cols.findIndex((c) => !c.check && c.label && !c.role);
    for (const tb of table.tBodies)
      for (const tr of tb.rows) {
        let i = 0;
        for (const td of tr.cells) {
          if (td.colSpan > 1) {
            td.classList.add('carte-plein');
            i += td.colSpan;
            continue;
          }
          const c = cols[i] || { label: '', check: false, role: '' };
          td.dataset.label = i === titre ? '' : c.label;
          td.classList.toggle('carte-titre', i === titre);
          td.classList.toggle('carte-check', c.check);
          td.classList.toggle('carte-actions', c.role === 'actions');
          td.classList.toggle('carte-masquer', c.role === 'masquer');
          td.classList.toggle('carte-large', c.role === 'large');
          i++;
        }
      }
  }
  // Dès l'écriture, avant l'affichage : sinon les fiches changent de hauteur sous les yeux.
  new MutationObserver((mutations) => {
    for (const t of new Set(mutations.map((m) => m.target.closest?.('table')))) if (t) etiqueter(t);
  }).observe(document.body, { childList: true, subtree: true });
  document.querySelectorAll('table').forEach(etiqueter);
})();
