// Factory UI commune aux sources "par login/mot de passe" (CARPIMKO, CARMF, CARPV, CARCDSF).
// Chaque public/<source>.js appelle initSourceUI({...}). Charge APRES app.js (reutilise
// $, api, toast, esc, renderPagination). Options : profession (colonne cd/sf) et
// tousDocuments (case "tous les documents" -> CARPIMKO).
function initSourceUI({ prefix: P, source, label, profession = false, tousDocuments = false }) {
  let clients = [];
  let filtre = '';
  let filtreEtat = '';
  let page = 1;
  const PAR_PAGE = 20;
  const PRO = { cd: 'Chirurgien-dentiste', sf: 'Sage-femme' };
  const ep = (s) => `/api/${source}${s}`;
  const el = (s) => $(`#${P}-${s}`);

  if (tousDocuments)
    el('tous-docs').addEventListener('change', (e) => (el('types-resume').textContent = e.target.checked ? 'tous les documents' : 'appels de cotisations'));
  const tousDocsCoche = () => (tousDocuments ? !!el('tous-docs')?.checked : false);

  async function charger() {
    try {
      clients = await api(ep('/clients'));
    } catch {
      return;
    }
    const n = clients.length;
    if (el('compte')) el('compte').textContent = n ? `${n}` : '';
    const navc = document.getElementById(`nav-${source}-count`);
    if (navc) navc.textContent = n || '';
    publierClients(source, clients, { recuperer, editer, recharger: charger });
    rendre();
    chargerRuns();
  }
  const trier = triable($(`#table-${source}-clients`), () => {
    page = 1;
    rendre();
  });
  function rendre() {
    const q = filtre.toLowerCase();
    let liste = q
      ? clients.filter((c) => norm(`${c.nom} ${c.login} ${profession ? PRO[c.profession] || '' : ''} ${c.notes || ''}`).includes(norm(q))) // sans accents (norm : app.js)
      : clients;
    majSegments(el('filtre-etat'), liste);
    if (filtreEtat) liste = liste.filter((c) => etatClient(c) === filtreEtat);
    liste = trier(liste);
    majVerrous();
    const totalPages = Math.max(1, Math.ceil(liste.length / PAR_PAGE));
    if (page > totalPages) page = totalPages;
    if (page < 1) page = 1;
    const tb = $(`#table-${source}-clients tbody`);
    rendreSiChange(
      tb,
      liste
        .slice((page - 1) * PAR_PAGE, page * PAR_PAGE)
        .map(
          (c) => `<tr>
        <td class="nom">${lienClient(source, c)}</td>
        ${profession ? `<td>${PRO[c.profession] || PRO.cd}</td>` : ''}
        <td class="siret">${esc(c.login)}</td>
        <td>${esc(c.notes || '')}</td>
        <td class="num">${lienDocs(c, `data-${P}-docs="${c.id}"`)}</td>
        <td>${celluleEtat(c)}</td>
        <td><div class="row-actions">
          ${boutonRecuperer(source, c, `data-${P}-scrape="${c.id}"`)}
          ${menuLigne(
            `${P}-${c.id}`,
            c.nom,
            `${relancerQuandMeme(c, `data-${P}-scrape="${c.id}"`)}
            <button type="button" data-${P}-docs="${c.id}">Voir les documents</button>
            <button type="button" data-${P}-edit="${c.id}">Modifier</button>
            <button type="button" class="danger" data-${P}-del="${c.id}">Supprimer</button>`,
          )}
        </div></td>
      </tr>`,
        )
        .join(''),
    );
    majVide(el('vide'), {
      total: clients.length,
      affiches: liste.length,
      rien: `Aucun client ${label} pour l'instant. Ajoute le premier, ou colle une liste, avec « Ajouter un client ».`,
      table: $(`#table-${source}-clients`),
    });
    const pag = document.getElementById(`${P}-pagination`);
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
  // Comptes au mot de passe refusé : le dire en tête de liste, avec le moyen de les voir.
  function majVerrous() {
    const n = clients.filter((c) => etatClient(c) === 'bloque').length;
    el('verrous').hidden = !n || filtreEtat === 'bloque';
    rendreSiChange(
      el('verrous'),
      `<span>${n > 1 ? `${n} mots de passe refusés` : '1 mot de passe refusé'} par le site. « Tout récupérer » ignore ${n > 1 ? 'ces clients' : 'ce client'} ${n > 1 ? "tant qu'ils ne sont pas corrigés" : "tant qu'il n'est pas corrigé"}.</span>
      <button type="button" class="btn small">Afficher</button>`,
    );
  }
  el('verrous').addEventListener('click', (e) => {
    if (!e.target.closest('button')) return;
    el('filtre-etat').value = 'bloque';
    el('filtre-etat').dispatchEvent(new Event('change'));
  });
  const chargerRuns = historique(P, async () => renderHistorique(document.getElementById(`hist-${source}`), await api(ep('/runs')).catch(() => [])));

  const form = $(`#form-${source}`);
  function resetForm() {
    form.reset();
    form.id.value = '';
    if (el('form-titre')) el('form-titre').textContent = `Ajouter un client ${label}`;
    form.password.required = true;
    proposerRelance(false);
  }
  // Mot de passe refusé : une fois corrigé, la suite logique est de relancer ce client.
  const relancer = document.createElement('button');
  relancer.type = 'submit';
  relancer.className = 'btn primary';
  relancer.textContent = 'Enregistrer et récupérer';
  el('submit').after(relancer);
  // Correction en série (corrigerALaSuite, app.js) : passer au client suivant sans enregistrer.
  const passer = document.createElement('button');
  passer.type = 'button';
  passer.className = 'btn';
  passer.textContent = 'Passer';
  passer.addEventListener('click', () => fenetre.close('passer'));
  el('submit').before(passer);
  const refusEcrit = document.createElement('p');
  refusEcrit.className = 'note';
  form.querySelector('.form-grid').before(refusEcrit);
  form.password.addEventListener('input', () => form.password.setCustomValidity(''));
  form.login.addEventListener('input', () => form.password.setCustomValidity(''));
  revelable(form.password);
  function proposerRelance(oui, c) {
    refusEcrit.hidden = !oui;
    if (oui) refusEcrit.textContent = `Mot de passe refusé par le site le ${fmtDate(c.dernier_run)}. Saisis le nouveau.`;
    form.password.setCustomValidity('');
    relancer.hidden = !oui;
    relancer.textContent = 'Enregistrer et récupérer';
    passer.hidden = true;
    el('submit').hidden = false;
    el('submit').classList.toggle('primary', !oui);
  }
  el('submit').addEventListener('click', () => form.password.setCustomValidity(''));
  proposerRelance(false);
  const fenetre = el('ajout');
  let serie = null;
  fenetre.addEventListener('close', () => {
    resetForm();
    const fin = serie;
    serie = null;
    fin?.(fenetre.returnValue);
    fenetre.returnValue = '';
  });
  // Entrée = le bouton principal, pas « Enregistrer » (le premier du formulaire).
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || relancer.hidden || e.target.tagName !== 'INPUT') return;
    e.preventDefault();
    form.requestSubmit(relancer);
  });
  form.password.required = true;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.isTrusted) return; // soumission de script/extension (gestionnaire de mdp), pas d'un clic
    const btn = el('submit');
    if (btn.disabled) return;
    const id = form.id.value;
    const payload = {
      nom: form.nom.value.trim(),
      login: form.login.value.trim(),
      password: form.password.value,
      notes: form.notes.value.trim(),
    };
    if (profession) payload.profession = form.profession.value;
    if (!payload.nom || !payload.login) return toast('Nom et identifiant requis.', 'err');
    if (!id && !payload.password) return toast('Mot de passe requis pour un nouveau client.', 'err');
    const relance = e.submitter === relancer && !relancer.hidden;
    // Relancer avec le mot de passe déjà refusé peut faire bloquer le compte par la caisse.
    const inchange = !relancer.hidden && !payload.password && payload.login === clients.find((c) => c.id === Number(id))?.login;
    if (relance && inchange) {
      form.password.setCustomValidity("Saisis le nouveau mot de passe, ou corrige l'identifiant.");
      return form.password.reportValidity();
    }
    btn.disabled = relancer.disabled = true;
    try {
      if (id) {
        if (!payload.password) delete payload.password;
        await api(ep(`/clients/${id}`), { method: 'PUT', body: JSON.stringify(payload) });
        if (relance && serie) fenetre.close('corrige');
        else if (relance) await recuperer(Number(id));
        else toast(inchange ? 'Client mis à jour. Le mot de passe refusé reste à corriger.' : 'Client mis à jour.', 'ok');
      } else {
        await api(ep('/clients'), { method: 'POST', body: JSON.stringify(payload) });
        toast('Client ajouté.', 'ok');
      }
      fenetre.close();
      charger();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = relancer.disabled = false;
    }
  });

  $(`#table-${source}-clients`).addEventListener('click', async (e) => {
    const a = e.target.closest(`[data-${P}-docs]`);
    if (a) {
      e.preventDefault();
      return ouvrirFicheDe(source, Number(a.dataset[`${P}Docs`]));
    }
    const btn = e.target.closest(`button[data-${P}-scrape], button[data-${P}-edit], button[data-${P}-del]`);
    if (!btn) return;
    if (btn.dataset[`${P}Scrape`]) return recuperer(Number(btn.dataset[`${P}Scrape`]));
    if (btn.dataset[`${P}Edit`]) return editer(Number(btn.dataset[`${P}Edit`]));
    if (btn.dataset[`${P}Del`]) return supprimer(Number(btn.dataset[`${P}Del`]));
  });

  // `etape` { rang, total } : un client d'une série ; la promesse dit comment la fenêtre s'est fermée.
  function editer(id, etape) {
    const c = clients.find((x) => x.id === id);
    if (!c) return;
    form.id.value = c.id;
    form.nom.value = c.nom;
    form.login.value = c.login;
    if (profession) form.profession.value = c.profession || 'cd';
    form.notes.value = c.notes || '';
    form.password.value = '';
    form.password.required = false;
    if (el('form-titre')) el('form-titre').textContent = `Modifier ${c.nom}`;
    fenetre.showModal();
    const refuse = etatClient(c) === 'bloque';
    proposerRelance(refuse, c);
    if (refuse) form.password.focus();
    if (!etape) return;
    el('form-titre').textContent = `${c.nom}, ${label} (${etape.rang} sur ${etape.total})`;
    relancer.textContent = etape.rang < etape.total ? 'Enregistrer, client suivant' : 'Enregistrer et récupérer';
    passer.hidden = false;
    el('submit').hidden = true;
    return new Promise((ok) => (serie = ok));
  }
  async function supprimer(id) {
    const c = clients.find((x) => x.id === id);
    if (
      !(await confirmer(`Supprimer ${c?.nom || 'ce client'} de ${label} ?\nLes documents déjà téléchargés restent sur le serveur.`, 'Supprimer', {
        danger: true,
      }))
    )
      return;
    try {
      await api(ep(`/clients/${id}`), { method: 'DELETE' });
      toast('Client supprimé.', 'ok');
      charger();
    } catch (err) {
      toast(err.message, 'err');
    }
  }
  async function recuperer(id, force = false) {
    try {
      const body = { force };
      if (tousDocuments) body.tousDocuments = tousDocsCoche();
      await api(ep(`/clients/${id}/scrape`), { method: 'POST', body: JSON.stringify(body) });
      toast('Récupération lancée.', 'ok');
      suivreEtat();
    } catch (err) {
      if (err.message === 'verrou_mdp') {
        if (
          await confirmer('Réessayer malgré le mot de passe refusé ?\nUne nouvelle erreur peut faire bloquer le compte par le site.', 'Réessayer', {
            danger: true,
          })
        )
          return recuperer(id, true);
        return;
      }
      toast(err.message, 'err');
    }
  }
  el('scrape-all')?.addEventListener('click', async () => {
    if (!clients.length) return toast(`Aucun client ${label}.`, 'err');
    if (
      !(await confirmer(
        `Récupérer les documents ${label} de tous les clients ?\n${pluriel(clients.length, 'client')}, l'un après l'autre. Sont ignorés : les mots de passe refusés, et les clients récupérés depuis moins de 12 h.`,
        'Tout récupérer',
      ))
    )
      return;
    try {
      const r = await api(ep('/scrape-all'), { method: 'POST', body: JSON.stringify(tousDocuments ? { tousDocuments: tousDocsCoche() } : {}) });
      let msg = `Récupération lancée pour ${pluriel(r.total, 'client')}.`;
      if (r.ignores?.length) msg += ` ${pluriel(r.ignores.length, 'compte verrouillé ignoré', 'comptes verrouillés ignorés')}.`;
      if (r.deja) msg += ` ${r.deja} déjà à jour, ${r.deja > 1 ? 'ignorés' : 'ignoré'}.`;
      toast(msg, 'ok');
      if (el('stop')) el('stop').hidden = false;
      el('scrape-all').disabled = true;
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  el('stop')?.addEventListener('click', async () => {
    try {
      // Arrêt de CETTE caisse seulement : les autres organismes continuent.
      await api('/api/scrape-all/stop', { method: 'POST', body: JSON.stringify({ source }) });
      toast("Arrêt demandé. Le client en cours est terminé d'abord.", 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  function parseImport(texte) {
    const lignes = texte
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lignes.length) return [];
    const sep = lignes[0].match(/\t/) ? '\t' : lignes[0].includes(';') ? ';' : ',';
    const cut = (l) => l.split(sep).map((x) => x.trim());
    const normPro = (v) => (/sf|sage|femme/i.test(v || '') ? 'sf' : 'cd');
    let cols = null;
    const head = cut(lignes[0]).map((h) => h.toLowerCase());
    const re = profession ? /nom|identif|login|dossier|mot|pass|note|profess|metier|métier/ : /nom|identif|login|dossier|fiscal|mot|pass|note/;
    if (head.some((h) => re.test(h))) {
      cols = profession ? { nom: -1, profession: -1, login: -1, password: -1, notes: -1 } : { nom: -1, login: -1, password: -1, notes: -1 };
      head.forEach((h, i) => {
        if (/nom/.test(h)) cols.nom = i;
        else if (profession && /profess|metier|métier/.test(h)) cols.profession = i;
        else if (/identif|login|dossier|fiscal/.test(h)) cols.login = i;
        else if (/mot|pass/.test(h)) cols.password = i;
        else if (/note/.test(h)) cols.notes = i;
      });
      lignes.shift();
    }
    return lignes.map((l) => {
      const v = cut(l);
      if (cols) {
        const o = { nom: v[cols.nom] || '', login: v[cols.login] || '', password: v[cols.password] || '', notes: cols.notes >= 0 ? v[cols.notes] || '' : '' };
        if (profession) o.profession = normPro(cols.profession >= 0 ? v[cols.profession] : '');
        return o;
      }
      if (profession) return { nom: v[0] || '', profession: normPro(v[1]), login: v[2] || '', password: v[3] || '', notes: v[4] || '' };
      return { nom: v[0] || '', login: v[1] || '', password: v[2] || '', notes: v[3] || '' };
    });
  }
  el('import-btn')?.addEventListener('click', async () => {
    const rows = parseImport(el('import-texte').value);
    if (!rows.length) return toast('Rien à importer.', 'err');
    try {
      const b = await api(ep('/clients/import'), { method: 'POST', body: JSON.stringify({ clients: rows }) });
      let msg = `${pluriel(b.crees, 'client créé', 'clients créés')}, ${b.maj} mis à jour`;
      if (b.erreurs?.length) msg += `, ${pluriel(b.erreurs.length, 'erreur')}`;
      if (el('import-bilan')) el('import-bilan').textContent = msg;
      toast(msg, b.erreurs?.length ? 'err' : 'ok');
      el('import-texte').value = '';
      charger();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  el('recherche')?.addEventListener('input', (e) => {
    filtre = e.target.value.trim();
    page = 1;
    rendre();
  });
  el('filtre-etat')?.addEventListener('change', (e) => {
    filtreEtat = e.target.value;
    page = 1;
    rendre();
  });

  charger();

  // Etat des boutons : plus aucune requete. On lit l'etat deja recupere par la sonde
  // /api/status de app.js, qui nous previent a chaque changement. Avant, chacune des
  // QUATRE instances de cette fonction (CARPIMKO, CARMF, CARCDSF, CARPV) avait sa
  // propre sonde /api/status toutes les 6 s pour la meme reponse.
  let enCours = false;
  const majBoutons = () => {
    const actif = sourcesEnCours.some((k) => String(k).startsWith(source));
    if (enCours && !actif) charger(); // fini : états définitifs, quelle que soit la page
    enCours = actif;
    if (el('scrape-all')) el('scrape-all').disabled = actif;
    if (el('stop')) el('stop').hidden = !actif;
  };
  addEventListener('etat-sources', majBoutons);
  majBoutons();

  // Liste des clients : rechargee seulement si la section est AFFICHEE, ou pendant une
  // tournee (l'avancement se voit alors en direct). Au repos, rien ne change entre deux
  // tournees, et le rafraichissement de fin de tournee remet tout a jour.
  sonde(charger, 6000, { actifSi: () => ongletActif === source || quelqueChoseTourne });
}
