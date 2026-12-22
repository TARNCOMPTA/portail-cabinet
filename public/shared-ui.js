// Helpers d'affichage partagés par les sections « sources » (URSSAF via urssaf.js,
// caisses via source-ui.js). Chargé APRÈS app.js et AVANT source-ui.js / urssaf.js :
// expose fmtDate() et statutBadge() en globales (comme app.js pour $, api, toast...).

// Horodatage SQLite (UTC, « AAAA-MM-JJ HH:MM:SS ») -> date+heure locales fr-FR.
// eslint-disable-next-line no-unused-vars -- utilisée par urssaf.js et source-ui.js
function fmtDate(s) {
  if (!s) return '—';
  const d = new Date(String(s).replace(' ', 'T') + 'Z');
  return isNaN(d)
    ? s
    : d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' }) +
        ' ' +
        d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

// Badge HTML de l'état de la dernière récupération. Superset : inclut le cas 'info'
// (utilisé par les caisses) — inoffensif pour URSSAF qui ne le produit pas.
// eslint-disable-next-line no-unused-vars -- utilisée par urssaf.js et source-ui.js
function statutBadge(st) {
  if (st === 'succes') return '<span class="badge ok">OK</span>';
  if (st === 'echec_mdp') return '<span class="badge err">Mot de passe refusé</span>';
  if (st === 'echec') return '<span class="badge err">Échec</span>';
  if (st === 'info') return '<span class="badge">Connexion OK</span>';
  return ''; // jamais récupéré : la date affiche déjà « — »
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
  const aFaire = new Set();
  let prevu = false;
  const planifier = (table) => {
    aFaire.add(table);
    if (prevu) return;
    prevu = true;
    requestAnimationFrame(() => {
      prevu = false;
      for (const t of aFaire) etiqueter(t);
      aFaire.clear();
    });
  };
  new MutationObserver((mutations) => {
    for (const m of mutations) {
      const t = m.target.closest?.('table');
      if (t) planifier(t);
    }
  }).observe(document.body, { childList: true, subtree: true });
  document.querySelectorAll('table').forEach(planifier);

  // Sous-onglets en bandeau défilant (téléphone) : garder l'onglet choisi à l'écran.
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('.subtab-btn');
    if (b && b.parentElement.scrollWidth > b.parentElement.clientWidth) b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  });
})();
