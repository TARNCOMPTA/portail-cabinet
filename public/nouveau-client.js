// « Nouveau client » : une seule fenêtre pour tous les organismes. Le nom et le SIREN se saisissent
// une fois ; le SIREN coche les Impôts, le SIRET coche aussi l'URSSAF, une caisse demande ses
// identifiants quand on la coche. Aussi ouverte depuis une fiche, pour y ajouter un organisme.
// Chargé après app.js et les pages des organismes ; passe par les mêmes routes qu'elles.
/* global $, api, toast, esc, norm, SOURCES, PORTEFEUILLE, pcClients, ficheOuverte, ouvrirFiche, recupererEnsemble, chargerParClient */
(function () {
  const fenetre = $('#nouveau-client');
  const form = fenetre.querySelector('form');
  const zone = $('#nc-organismes');
  const COMPTES = { impots: '/api/cabinets', urssaf: '/api/urssaf/cabinets' }; // organismes ouverts par un compte du cabinet
  const IDENTIFIANT = {
    urssaf: 'SIRET ou n° de compte URSSAF',
    carpimko: 'Numéro de dossier (7 chiffres)',
    carmf: 'Identifiant CARMF',
    carcdsf: 'Identifiant adhérent',
    carpv: 'Identifiant CARPV',
    ir: 'Numéro fiscal (13 chiffres)',
  };
  const touches = new Set(); // organismes cochés ou décochés à la main : le SIREN n'y touche plus
  let comptes = {};
  let siretAuto = '';
  let fusion = null; // { nom, membres } de la fiche fusionnée d'où l'on vient

  const ligne = (cle) => zone.querySelector(`[data-org="${cle}"]`);
  const champ = (cle, nom) => ligne(cle).querySelector(`[name="${cle}-${nom}"]`);
  const coche = (cle) => ligne(cle).querySelector('.nc-coche');
  const chiffres = (s) => String(s || '').replace(/\D/g, '');
  const SOCIETE = /^(sarl|sas|sasu|eurl|sci|scm|scp|snc|selarl|selas|sa|earl|gaec|association|ste|societe)\b/;

  function rendre() {
    zone.innerHTML = SOURCES.map((o) => {
      const cabinet = o.key in COMPTES;
      const id = (t) => `${o.key}-${t}`;
      return `<div class="nc-organisme" data-org="${o.key}">
        <label class="nc-choix"><input type="checkbox" class="nc-coche" /> <b>${esc(o.label)}</b> <span class="aide" data-etat></span></label>
        <div class="form-grid" hidden>
          ${o.key === 'carcdsf' ? `<label>Profession<select name="${id('profession')}"><option value="cd">Chirurgien-dentiste</option><option value="sf">Sage-femme</option></select></label>` : ''}
          ${IDENTIFIANT[o.key] ? `<label>${IDENTIFIANT[o.key]}<input name="${id('login')}" autocomplete="off" /></label>` : ''}
          ${cabinet ? `<label data-compte>Compte du cabinet<select name="${id('cabinet')}"></select></label>` : `<label>Mot de passe<input name="${id('password')}" type="password" autocomplete="new-password" /></label>`}
        </div>
      </div>`;
    }).join('');
  }

  // Un organisme où le client est déjà suivi, ou sans compte au cabinet, ne se coche pas.
  function majLignes() {
    const siren = chiffres(form.siren.value).slice(0, 9);
    const nom = norm(form.nom.value.trim());
    for (const o of SOURCES) {
      const liste = PORTEFEUILLE[o.key]?.clients || [];
      // Même SIREN : c'est lui. Même nom seulement : peut-être un homonyme, on le signale sans bloquer.
      const memeSiren = siren.length === 9 && liste.some((c) => chiffres(c.siret).slice(0, 9) === siren);
      const memeNom = nom.length > 3 && liste.some((c) => norm(c.nom) === nom);
      const sansCompte = o.key in COMPTES && !comptes[o.key]?.length;
      const bloque = memeSiren || sansCompte;
      ligne(o.key).querySelector('[data-etat]').textContent =
        memeSiren || (memeNom && form.nom.readOnly)
          ? 'déjà suivi'
          : sansCompte
            ? 'ajoute d’abord le compte du cabinet (Paramètres)'
            : memeNom
              ? 'ce nom y est déjà suivi'
              : '';
      const c = coche(o.key);
      c.disabled = !!bloque;
      if (bloque) c.checked = false;
      else if (o.key === 'impots' && !touches.has('impots')) c.checked = siren.length === 9;
      else if (o.key === 'urssaf' && !touches.has('urssaf')) c.checked = chiffres(form.siren.value).length === 14;
      ligne(o.key).querySelector('.form-grid').hidden = !c.checked || !ligne(o.key).querySelector('.form-grid').querySelector('label:not([hidden])');
      for (const x of ligne(o.key).querySelectorAll('input:not(.nc-coche)')) x.required = c.checked;
    }
    // Le SIRET du haut remplit celui de l'URSSAF, tant qu'il n'a pas été changé à la main.
    const siret = champ('urssaf', 'login');
    if (siret.value === siretAuto) siret.value = siretAuto = chiffres(form.siren.value).length === 14 ? chiffres(form.siren.value) : '';
    const n = SOURCES.filter((o) => coche(o.key).checked).length;
    for (const b of form.querySelectorAll('[type=submit]')) b.disabled = !n;
    const existant = nom.length > 3 && pcClients.find((c) => norm(c.nom) === nom);
    $('#nc-existe').hidden = !existant || form.nom.readOnly;
    $('#nc-existe').dataset.fiche = existant ? existant.key : '';
    $('#nc-siren-aide').textContent =
      siren.length === 9 && !form.nom.readOnly && !cleValide(siren) ? 'Ce SIREN semble comporter une faute de frappe : vérifie-le.' : '';
  }
  // Clé de Luhn d'un SIREN : une faute de frappe donnerait un « dossier introuvable » demain matin.
  function cleValide(siren) {
    const total = [...siren].reverse().reduce((t, x, i) => {
      const n = Number(x) * (i % 2 ? 2 : 1);
      return t + (n > 9 ? n - 9 : n);
    }, 0);
    return total % 10 === 0;
  }
  // Plusieurs comptes : celui où sont déjà la plupart des clients du même genre (société ou personne).
  function proposerCompte(cle) {
    const select = champ(cle, 'cabinet');
    if (select.dataset.choisi) return;
    const genre = SOCIETE.test(norm(form.nom.value));
    const votes = {};
    for (const c of PORTEFEUILLE[cle]?.clients || [])
      if (c.cabinet_id && SOCIETE.test(norm(c.nom)) === genre) votes[c.cabinet_id] = (votes[c.cabinet_id] || 0) + 1;
    const [mieux] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0] || [];
    if (mieux) select.value = mieux;
  }

  async function ouvrir({ nom = '', siren = '', depuisFiche = false, fusionnee = null } = {}) {
    fusion = fusionnee;
    form.reset();
    touches.clear();
    siretAuto = '';
    rendre();
    for (const cle of Object.keys(COMPTES)) {
      comptes[cle] = await api(COMPTES[cle]).catch(() => []);
      const select = champ(cle, 'cabinet');
      select.innerHTML = comptes[cle].map((c) => `<option value="${c.id}">${esc(c.libelle || c.login)}</option>`).join('');
      select.closest('label').hidden = comptes[cle].length < 2;
    }
    form.nom.value = nom;
    form.nom.readOnly = depuisFiche;
    form.siren.value = siren;
    $('#nc-titre').textContent = depuisFiche ? `Suivre ${nom} chez un autre organisme` : 'Nouveau client';
    Object.keys(COMPTES).forEach(proposerCompte);
    majLignes();
    fenetre.showModal();
    if (!depuisFiche) form.nom.focus();
  }

  form.addEventListener('input', (e) => {
    if (e.target === form.nom) Object.keys(COMPTES).forEach(proposerCompte);
    if (e.target === form.nom || e.target === form.siren) majLignes();
  });
  zone.addEventListener('change', (e) => {
    const cle = e.target.closest('[data-org]').dataset.org;
    if (e.target.name === `${cle}-cabinet`) e.target.dataset.choisi = '1';
    if (!e.target.classList.contains('nc-coche')) return;
    touches.add(cle);
    majLignes();
    if (e.target.checked) ligne(cle).querySelector('.form-grid input')?.focus();
  });
  $('#nc-existe').addEventListener('click', (e) => {
    if (!e.target.closest('button')) return;
    fenetre.close();
    ouvrirFiche(e.currentTarget.dataset.fiche);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nom = form.nom.value.trim();
    const siren = chiffres(form.siren.value);
    if (coche('impots').checked && ![9, 14].includes(siren.length)) {
      toast('SIREN (9 chiffres) ou SIRET (14 chiffres) attendu.', 'err');
      return form.siren.focus();
    }
    const boutons = [...form.querySelectorAll('[type=submit]')];
    boutons.forEach((b) => (b.disabled = true));
    const crees = [];
    const refus = [];
    for (const o of SOURCES.filter((x) => coche(x.key).checked)) {
      const val = (t) => champ(o.key, t)?.value.trim();
      const corps =
        o.key === 'impots'
          ? { nom, siret: siren.slice(0, 9), cabinet_id: Number(val('cabinet')) }
          : o.key === 'urssaf'
            ? { nom, siret: val('login').replace(/\s/g, ''), cabinet_id: Number(val('cabinet')) }
            : { nom, login: val('login'), password: champ(o.key, 'password').value, ...(o.key === 'carcdsf' ? { profession: val('profession') } : {}) };
      try {
        crees.push({ o, c: await api(o.clients, { method: 'POST', body: JSON.stringify(corps) }) });
        coche(o.key).checked = false; // en cas d'erreur ailleurs, on ne le recrée pas
      } catch (err) {
        refus.push(`${o.label} : ${err.message}`);
      }
    }
    // Ajouté depuis une fiche fusionnée : il rejoint cette fiche, au lieu d'en ouvrir une seconde.
    if (fusion && crees.length) {
      fusion.membres.push(...crees.map(({ o, c }) => ({ source: o.label, id: c.id })));
      await api('/api/fusions', { method: 'POST', body: JSON.stringify(fusion) }).catch((err) => refus.push(`Fiche fusionnée : ${err.message}`));
      await chargerParClient();
    }
    await Promise.all(crees.map(({ o }) => PORTEFEUILLE[o.key].recharger()));
    if (refus.length) {
      toast(refus.join('\n'), 'err');
      majLignes();
    } else fenetre.close();
    if (!crees.length) return;
    if (e.submitter?.value === 'recuperer') await recupererEnsemble(crees, { demander: false });
    else if (!refus.length) toast(`${nom} est suivi chez ${crees.map(({ o }) => o.label).join(', ')}.`, 'ok');
  });

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-nouveau-client]')) ouvrir();
  });
  $('#fiche-ajouter').addEventListener('click', () => {
    const c = pcClients.find((x) => x.key === ficheOuverte);
    const siret = c.refs.map((r) => chiffres(r.client.siret)).sort((a, b) => b.length - a.length)[0] || '';
    $('#fiche-client').close();
    const fusionnee = c.fusionId && { nom: c.nom, membres: c.refs.map((r) => ({ source: r.source, id: r.id })) };
    ouvrir({ nom: c.nom, siren: siret, depuisFiche: true, fusionnee });
  });
})();
