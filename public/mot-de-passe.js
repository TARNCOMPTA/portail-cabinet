// Page publique : le client saisit son mot de passe grâce au lien envoyé par son cabinet. Le jeton
// est après le « # » de l'adresse ; il est retiré de la barre et de l'historique dès la lecture, et
// gardé pour cet onglet seulement : un téléphone recharge la page quand on va chercher ailleurs.
(async () => {
  const el = (id) => document.getElementById(id);
  const forme = el('forme');
  const champ = forme.elements.password;
  const memoire = (action, ...valeur) => {
    try {
      return sessionStorage[action]('jeton', ...valeur);
    } catch {
      return null; // stockage refusé par le navigateur
    }
  };
  const jeton = location.hash.slice(1) || memoire('getItem') || '';
  memoire('setItem', jeton);
  history.replaceState(null, '', location.pathname);

  async function envoyer(url, corps) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || 'Une erreur est survenue. Réessayez dans un instant.'), { statut: r.status });
    return data;
  }
  function finir(titre, texte) {
    memoire('removeItem');
    forme.hidden = true;
    el('fin').hidden = false;
    el('fin-titre').textContent = titre;
    el('fin-texte').textContent = texte;
    document.title = titre;
  }

  try {
    const b = await fetch('/api/branding').then((r) => r.json());
    el('cabinet').textContent = b.nom;
    const { organisme } = await envoyer('/api/lien-client/voir', { jeton });
    el('organisme').textContent = organisme;
    forme.hidden = false;
    champ.focus();
  } catch (e) {
    if (e.statut !== 404) {
      finir('Page indisponible', e.message);
      return void memoire('setItem', jeton); // panne passagère : recharger suffira
    }
    return finir('Lien inutilisable', e.message);
  }

  el('montrer').addEventListener('click', () => {
    const visible = champ.type === 'password';
    champ.type = visible ? 'text' : 'password';
    el('montrer').setAttribute('aria-pressed', visible);
    el('montrer').textContent = visible ? 'Masquer ce que je tape' : 'Afficher ce que je tape';
    champ.focus();
  });
  forme.addEventListener('submit', async (e) => {
    e.preventDefault();
    const bouton = forme.querySelector('[type=submit]');
    bouton.disabled = true;
    el('erreur').textContent = '';
    try {
      await envoyer('/api/lien-client', { jeton, password: champ.value });
      champ.value = '';
      finir('C’est transmis, merci', 'Votre cabinet peut reprendre la récupération de vos documents. Vous pouvez fermer cette page.');
    } catch (err) {
      if (err.statut === 404) return finir('Lien inutilisable', err.message);
      el('erreur').textContent = err.message;
      bouton.disabled = false;
    }
  });
})();
