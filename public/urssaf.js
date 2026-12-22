// Logique de la section URSSAF. Charge APRES app.js : reutilise $, api, toast, esc, activerOnglet.
(() => {
  let cabinets = [];
  let clients = [];
  let filtre = '';
  let filtreCab = '';
  let filtreEtat = '';
  let page = 1;
  const PAR_PAGE = 20;

  // ---- Comptes cabinet ----
  async function chargerCabinets() {
    try {
      cabinets = await api('/api/urssaf/cabinets');
    } catch {
      return;
    }
    $('#table-urssaf-cabinets').hidden = cabinets.length === 0;
    $('#u-cab-vide').hidden = cabinets.length !== 0;
    $('#table-urssaf-cabinets tbody').innerHTML = cabinets
      .map(
        (c) => `
      <tr><td class="nom">${esc(c.libelle || c.login)}</td><td>${esc(c.login)}</td><td class="num">${c.nb_clients}</td>
      <td><span class="row-actions">
        <button type="button" class="btn small primary" data-ucab="sync" data-id="${c.id}">Synchroniser</button>
        <span class="reserve-admin">${menuLigne(
          `ucab-${c.id}`,
          c.libelle || c.login,
          `<button type="button" data-ucab="edit" data-id="${c.id}">Modifier</button><button type="button" class="danger" data-ucab="del" data-id="${c.id}">Supprimer</button>`,
        )}</span>
      </span></td></tr>`,
      )
      .join('');
    const opts = '<option value="">Choisir un compte</option>' + cabinets.map((c) => `<option value="${c.id}">${esc(c.libelle || c.login)}</option>`).join('');
    $('#u-client-cabinet').innerHTML = opts;
    $('#u-import-cabinet').innerHTML = opts;
    $('#u-filtre-cabinet').innerHTML =
      '<option value="">Tous les comptes</option>' + cabinets.map((c) => `<option value="${c.id}">${esc(c.libelle || c.login)}</option>`).join('');
  }

  const formCab = $('#form-urssaf-cabinet');
  function resetCab() {
    formCab.reset();
    formCab.id.value = '';
    $('#ucab-ajout-titre').textContent = 'Ajouter un compte URSSAF';
    $('#ucab-submit').textContent = 'Ajouter le compte';
  }
  formCab.closest('dialog').addEventListener('close', resetCab);
  formCab.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.isTrusted) return; // soumission de script/extension (gestionnaire de mdp), pas d'un clic
    const btn = $('#ucab-submit');
    if (btn.disabled) return;
    const id = formCab.id.value;
    const payload = { libelle: formCab.libelle.value.trim(), login: formCab.login.value.trim(), password: formCab.password.value };
    if (!id && !payload.login) return toast('Identifiant (e-mail) requis.', 'err');
    btn.disabled = true;
    try {
      if (id) {
        await api(`/api/urssaf/cabinets/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        toast('Compte mis à jour.', 'ok');
      } else {
        await api('/api/urssaf/cabinets', { method: 'POST', body: JSON.stringify(payload) });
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

  $('#table-urssaf-cabinets').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-ucab]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const cab = cabinets.find((c) => c.id === id);
    if (btn.dataset.ucab === 'sync') {
      btn.disabled = true;
      const t = btn.textContent;
      btn.textContent = 'Synchronisation…';
      try {
        const r = await api(`/api/urssaf/cabinets/${id}/sync`, { method: 'POST' });
        let msg = `${pluriel(r.total, 'client')} : ${pluriel(r.crees, 'ajouté')}, ${r.maj} mis à jour`;
        if (r.liste_noire) msg += `, ${r.liste_noire} en liste noire`;
        if (r.erreurs?.length) msg += `, ${pluriel(r.erreurs.length, 'erreur')}`;
        toast(msg, 'ok');
        chargerCabinets();
        chargerClients();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btn.disabled = false;
        btn.textContent = t;
      }
    } else if (btn.dataset.ucab === 'edit') {
      formCab.id.value = cab.id;
      formCab.libelle.value = cab.libelle || '';
      formCab.login.value = cab.login;
      formCab.password.value = '';
      $('#ucab-ajout-titre').textContent = 'Modifier le compte URSSAF';
      $('#ucab-submit').textContent = 'Enregistrer';
      formCab.closest('dialog').showModal();
    } else if (btn.dataset.ucab === 'del') {
      if (
        !(await confirmer(
          `Supprimer le compte ${cab?.libelle || cab?.login} ?\nSes clients restent dans le portail, mais ne seront plus rattachés à un compte.`,
          'Supprimer',
          { danger: true },
        ))
      )
        return;
      try {
        await api(`/api/urssaf/cabinets/${id}`, { method: 'DELETE' });
        toast('Compte supprimé.', 'ok');
        chargerCabinets();
        chargerClients();
      } catch (err) {
        toast(err.message, 'err');
      }
    }
  });

  // ---- Clients ----
  async function chargerClients() {
    try {
      clients = await api('/api/urssaf/clients');
    } catch {
      return;
    }
    const n = clients.length;
    $('#u-compte').textContent = n ? `${n}` : '';
    const navc = document.getElementById('nav-urssaf-count');
    if (navc) navc.textContent = n || '';
    rendre();
    publierClients('urssaf', clients, { recuperer, editer });
    chargerRuns();
  }
  function rendre() {
    const q = filtre.toLowerCase();
    let liste = clients;
    if (filtreCab) liste = liste.filter((c) => String(c.cabinet_id) === filtreCab);
    if (q) liste = liste.filter((c) => norm(`${c.nom} ${c.siret} ${c.cabinet_libelle || ''}`).includes(norm(q))); // sans accents (norm : app.js)
    majSegments($('#u-filtre-etat'), liste);
    if (filtreEtat) liste = liste.filter((c) => etatClient(c) === filtreEtat);
    const totalPages = Math.max(1, Math.ceil(liste.length / PAR_PAGE));
    if (page > totalPages) page = totalPages;
    if (page < 1) page = 1;
    rendreSiChange(
      $('#table-urssaf-clients tbody'),
      liste
        .slice((page - 1) * PAR_PAGE, page * PAR_PAGE)
        .map(
          (c) => `<tr>
        <td class="nom">${esc(c.nom)}${c.nom_verrouille ? ' <i class="ph ph-lock-simple" role="img" aria-label="Nom personnalisé" title="Nom personnalisé : la synchronisation ne l\'écrase pas"></i>' : ''}</td>
        <td class="siret">${esc(c.siret)}</td>
        <td>${c.cabinet_libelle ? esc(c.cabinet_libelle) : '<span class="badge err">Aucun compte</span>'}</td>
        <td class="num">${lienDocs(c, `data-u-docs="${c.id}"`)}</td>
        <td>${celluleEtat(c)}</td>
        <td><div class="row-actions">
          <button type="button" class="btn small primary" data-u-scrape="${c.id}"${c.cabinet_id ? '' : ' disabled title="Rattache d\'abord ce client à un compte (Modifier)"'}>Récupérer</button>
          ${menuLigne(
            `u-${c.id}`,
            c.nom,
            `<button type="button" data-u-docs="${c.id}">Voir les documents</button>
            <button type="button" data-u-syncun="${c.id}" title="Met à jour le nom et le rattachement, pas les documents">Actualiser la fiche depuis l'URSSAF</button>
            <button type="button" data-u-edit="${c.id}">Modifier</button>
            <button type="button" class="danger" data-u-del="${c.id}">Supprimer</button>`,
          )}
        </div></td>
      </tr>`,
        )
        .join(''),
    );
    majVide($('#u-vide'), {
      total: clients.length,
      affiches: liste.length,
      rien: "Aucun client URSSAF pour l'instant. Synchronise le portefeuille depuis Paramètres, Comptes URSSAF, ou ajoute un client à la main.",
      table: $('#table-urssaf-clients'),
    });
    const pag = document.getElementById('u-pagination');
    if (pag && typeof renderPagination === 'function')
      renderPagination(
        pag,
        page,
        totalPages,
        (p) => {
          page = p;
          rendre();
        },
        liste.length,
      );
  }
  async function chargerRuns() {
    try {
      const runs = await api('/api/urssaf/runs');
      // Rendu partagé « façon récupération en cours » (helper global de app.js).
      renderHistorique(document.getElementById('hist-urssaf'), runs);
    } catch {
      /* ignore */
    }
  }

  const formCli = $('#form-urssaf-client');
  function resetCli() {
    formCli.reset();
    formCli.id.value = '';
    $('#u-form-titre').textContent = 'Ajouter un client URSSAF';
    const suivre = $('#u-suivre-urssaf');
    if (suivre) suivre.hidden = true;
  }
  const fenetre = $('#u-ajout');
  fenetre.addEventListener('close', resetCli);
  // Déverrouillage : la prochaine synchronisation remettra le nom connu de l'URSSAF.
  $('#u-suivre-urssaf')?.addEventListener('click', async () => {
    const id = formCli.id.value;
    if (!id) return;
    try {
      await api(`/api/urssaf/clients/${id}`, { method: 'PUT', body: JSON.stringify({ suivre_urssaf: true }) });
      toast("Nom déverrouillé : la prochaine synchronisation reprendra celui de l'URSSAF.", 'ok');
      fenetre.close();
      chargerClients();
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  formCli.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = formCli.id.value;
    const payload = {
      nom: formCli.nom.value.trim(),
      siret: formCli.siret.value.trim(),
      cabinet_id: formCli.cabinet_id.value ? Number(formCli.cabinet_id.value) : null,
    };
    if (!payload.nom || !payload.siret) return toast('Nom et SIRET requis.', 'err');
    try {
      if (id) {
        const avant = clients.find((x) => x.id === Number(id));
        const renomme = avant && payload.nom !== avant.nom;
        await api(`/api/urssaf/clients/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        toast(renomme ? 'Client renommé. La synchronisation gardera ce nom.' : 'Client mis à jour.', 'ok');
      } else {
        await api('/api/urssaf/clients', { method: 'POST', body: JSON.stringify(payload) });
        toast('Client ajouté.', 'ok');
      }
      fenetre.close();
      chargerClients();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('#table-urssaf-clients').addEventListener('click', async (e) => {
    const a = e.target.closest('[data-u-docs]');
    if (a) {
      e.preventDefault();
      return voirDocs(Number(a.dataset.uDocs));
    }
    // Synchronisation d'UNE fiche depuis le portefeuille URSSAF (pas les documents).
    const sy = e.target.closest('button[data-u-syncun]');
    if (sy) {
      if (sy.disabled) return;
      sy.disabled = true;
      toast('Lecture de la fiche URSSAF…');
      try {
        const r = await api(`/api/urssaf/clients/${sy.dataset.uSyncun}/sync`, { method: 'POST' });
        if (r.ok) {
          toast(
            r.nom_verrouille && r.nom_urssaf !== r.nom
              ? `Fiche actualisée. Nom personnalisé conservé (« ${r.nom} ») ; l'URSSAF indique « ${r.nom_urssaf} ».`
              : `Fiche actualisée : ${r.nom}.`,
            'ok',
          );
        } else if (r.introuvable) {
          toast(`SIRET introuvable dans le portefeuille URSSAF (${pluriel(r.total, 'compte listé', 'comptes listés')}).`, 'err');
        }
        chargerClients();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        sy.disabled = false;
      }
      return;
    }
    const btn = e.target.closest('button[data-u-scrape], button[data-u-edit], button[data-u-del]');
    if (!btn) return;
    if (btn.dataset.uScrape) return recuperer(Number(btn.dataset.uScrape));
    if (btn.dataset.uEdit) return editer(Number(btn.dataset.uEdit));
    if (btn.dataset.uDel) {
      const c = clients.find((x) => x.id === Number(btn.dataset.uDel));
      if (
        !(await confirmer(
          `Supprimer ${c?.nom} de l'URSSAF ?\nLe client passe en liste noire : la synchronisation ne le recréera pas. Tu peux l'en ressortir à tout moment.`,
          'Supprimer',
          { danger: true },
        ))
      )
        return;
      try {
        await api(`/api/urssaf/clients/${btn.dataset.uDel}`, { method: 'DELETE' });
        toast('Client supprimé et placé en liste noire.', 'ok');
        chargerClients();
        chargerListeNoire('/api/urssaf', 'u');
      } catch (err) {
        toast(err.message, 'err');
      }
    }
  });

  function editer(id) {
    const c = clients.find((x) => x.id === id);
    if (!c) return;
    formCli.id.value = c.id;
    formCli.nom.value = c.nom;
    formCli.siret.value = c.siret;
    formCli.cabinet_id.value = c.cabinet_id || '';
    $('#u-form-titre').textContent = `Modifier ${c.nom}`;
    // Fiche au nom personnalisé : proposer de reprendre le nom URSSAF (déverrouille).
    $('#u-suivre-urssaf').hidden = !c.nom_verrouille;
    fenetre.showModal();
  }
  async function recuperer(id) {
    try {
      await api(`/api/urssaf/clients/${id}/scrape`, { method: 'POST', body: JSON.stringify({}) });
      toast("Récupération lancée. L'avancement s'affiche sur le tableau de bord.", 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }
  $('#u-scrape-all').addEventListener('click', async () => {
    if (
      !(await confirmer(
        `Récupérer les documents URSSAF de tous les clients ?\n${pluriel(clients.length, 'client')}, en une connexion par compte du cabinet.`,
        'Tout récupérer',
      ))
    )
      return;
    try {
      const r = await api('/api/urssaf/scrape-all', { method: 'POST', body: JSON.stringify({}) });
      let msg = `Récupération lancée pour ${pluriel(r.total, 'client')}.`;
      if (r.ignores) msg += ` ${r.ignores} déjà à jour, ${r.ignores > 1 ? 'ignorés' : 'ignoré'}.`;
      toast(msg, 'ok');
      $('#u-stop').hidden = false;
      $('#u-scrape-all').disabled = true;
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  $('#u-stop').addEventListener('click', async () => {
    try {
      // Arrêt de la source URSSAF seulement : les autres organismes continuent.
      await api('/api/scrape-all/stop', { method: 'POST', body: JSON.stringify({ source: 'urssaf' }) });
      toast("Arrêt demandé. Le client en cours est terminé d'abord.", 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  async function voirDocs(id) {
    const c = clients.find((x) => x.id === id);
    try {
      const docs = await api(`/api/urssaf/clients/${id}/documents`);
      $('#docs-titre').textContent = `Documents URSSAF de ${c?.nom || ''}`;
      $('#docs-liste').innerHTML = docs.length
        ? docs
            .map(
              (d) => `<li><span class="lib">${esc(d.libelle || d.fichier.split(/[\\/]/).pop())}</span>
            <a class="btn small" href="/api/urssaf/documents/${d.id}/file" target="_blank" rel="noopener">Ouvrir</a></li>`,
            )
            .join('')
        : '<li class="aide">Aucun document récupéré.</li>';
      $('#dialog-docs').showModal();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  // ---- Import ----
  function parseImport(texte) {
    const lignes = texte
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lignes.length) return [];
    const sep = lignes[0].match(/\t/) ? '\t' : lignes[0].includes(';') ? ';' : ',';
    const cut = (l) => l.split(sep).map((x) => x.trim());
    let cols = null;
    const head = cut(lignes[0]).map((h) => h.toLowerCase());
    if (head.some((h) => /nom|siret|compte|identifiant/.test(h))) {
      cols = { nom: -1, siret: -1 };
      head.forEach((h, i) => {
        if (/nom/.test(h)) cols.nom = i;
        else if (/siret|compte|identifiant/.test(h)) cols.siret = i;
      });
      lignes.shift();
    }
    return lignes.map((l) => {
      const v = cut(l);
      return cols ? { nom: v[cols.nom] || '', siret: v[cols.siret] || '' } : { nom: v[0] || '', siret: v[1] || '' };
    });
  }
  $('#u-import-btn').addEventListener('click', async () => {
    const rows = parseImport($('#u-import-texte').value);
    if (!rows.length) return toast('Rien à importer.', 'err');
    const cabinet_id = Number($('#u-import-cabinet').value) || null;
    try {
      const b = await api('/api/urssaf/clients/import', { method: 'POST', body: JSON.stringify({ clients: rows, cabinet_id }) });
      let msg = `${pluriel(b.crees, 'client créé', 'clients créés')}, ${b.maj} mis à jour`;
      if (b.erreurs?.length) msg += `, ${pluriel(b.erreurs.length, 'erreur')}`;
      $('#u-import-bilan').textContent = msg;
      toast(msg, b.erreurs?.length ? 'err' : 'ok');
      $('#u-import-texte').value = '';
      chargerClients();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('#u-recherche').addEventListener('input', (e) => {
    filtre = e.target.value.trim();
    page = 1;
    rendre();
  });
  $('#u-filtre-cabinet').addEventListener('change', (e) => {
    filtreCab = e.target.value;
    page = 1;
    rendre();
  });
  $('#u-filtre-etat')?.addEventListener('change', (e) => {
    filtreEtat = e.target.value;
    page = 1;
    rendre();
  });

  // ---- Init + rafraichissement ----
  chargerCabinets();
  chargerClients();
  chargerListeNoire('/api/urssaf', 'u');
  // Rafraichissement demande depuis app.js (ex : reintegration depuis la liste noire).
  window.addEventListener('urssaf-rafraichir', () => {
    chargerClients();
    chargerListeNoire('/api/urssaf', 'u');
  });
  // Etat des boutons : sans requete, sur l'etat diffuse par la sonde /api/status de
  // app.js (avant : une sonde /api/status dediee toutes les 6 s, pour la meme reponse).
  const majBoutons = () => {
    const actif = sourcesEnCours.some((k) => String(k).startsWith('urssaf'));
    $('#u-scrape-all').disabled = actif;
    $('#u-stop').hidden = !actif;
  };
  addEventListener('etat-sources', majBoutons);
  majBoutons();

  // Liste des clients : seulement si la section est affichee, ou pendant une tournee.
  sonde(chargerClients, 6000, { actifSi: () => ongletActif === 'urssaf' || quelqueChoseTourne });
})();
