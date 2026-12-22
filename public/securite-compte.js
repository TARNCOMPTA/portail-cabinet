// Paramètres ▸ Mon compte : double authentification et clés d'accès.
// (api, toast, esc, $, copierTexte, moi, chargerUsers : app.js ; passkey : passkey.js ; qrcode : vendor/qrcode)
{
  const etapes = ['#form-da-preparer', '#form-da-activer', '#da-codes', '#form-da-gerer'];
  let ticket = ''; // activation en cours, à renvoyer avec le premier code

  const date = (d) => (d ? new Date(d.replace(' ', 'T') + 'Z').toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const envoyer = (chemin, corps, method = 'POST') => api(`/api/me/securite/${chemin}`, { method, body: JSON.stringify(corps || {}) });
  const montrer = (etape) => {
    for (const e of etapes) $(e).hidden = e !== etape;
  };
  /** Soumission d'un formulaire : bouton bloqué pendant l'envoi, erreur en notification. */
  const surEnvoi = (selecteur, action) =>
    $(selecteur).addEventListener('submit', async (e) => {
      e.preventDefault();
      const bouton = e.submitter;
      if (bouton) bouton.disabled = true;
      try {
        await action(e.target, bouton);
      } catch (err) {
        toast(passkey.message(err), 'err');
      }
      if (bouton) bouton.disabled = false;
    });

  function afficher(s) {
    if (moi?.role === 'admin' && ongletActif === 'parametres') chargerUsers().catch(() => {}); // colonne « Protection » des collaborateurs
    $('#da-etat').textContent = s.totp ? 'active' : 'inactive';
    $('#da-info').hidden = !s.totp;
    $('#da-info').textContent = s.totp
      ? `Active depuis le ${date(s.totp_depuis)}. Codes de secours restants : ${s.codes_restants}${s.codes_restants < 3 ? ' (pense à en créer de nouveaux)' : ''}.`
      : '';
    montrer(s.totp ? '#form-da-gerer' : '#form-da-preparer');

    const n = s.passkeys.length;
    $('#pk-nombre').textContent = n;
    $('#pk-nombre').hidden = !n;
    $('#pk-sans-da').hidden = !n || s.totp;
    $('#pk-code').hidden = !s.totp;
    $('#pk-code input').required = s.totp;
    $('#pk-ajouter').hidden = !passkey.disponible();
    $('#pk-indisponible').hidden = passkey.disponible();
    $('#mdp-passkeys').hidden = !n;
    $('#table-passkeys').hidden = !n;
    $('#pk-vide').hidden = !!n;
    $('#table-passkeys tbody').innerHTML = s.passkeys
      .map(
        (k) => `<tr><td>${esc(k.nom)}</td><td>${date(k.cree_le)}</td><td>${date(k.derniere_utilisation)}</td>
          <td><div class="row-actions"><button type="button" class="btn small danger" data-pk="${k.id}" data-nom="${esc(k.nom)}">Supprimer</button></div></td></tr>`,
      )
      .join('');
  }
  const charger = async () => afficher(await api('/api/me/securite'));

  // Bibliothèque demandée à la première activation seulement : 57 Ko inutiles à tous les autres.
  const chargerQr = () =>
    new Promise((pret, echec) => {
      if (window.qrcode) return pret();
      const s = document.createElement('script');
      s.src = 'vendor/qrcode/qrcode.js';
      s.onload = pret;
      s.onerror = () => echec(new Error('QR code indisponible, recharge la page.'));
      document.head.append(s);
    });
  async function dessinerQr(texte) {
    await chargerQr();
    const qr = qrcode(0, 'M');
    qr.addData(texte);
    qr.make();
    const n = qr.getModuleCount();
    let trace = '';
    for (let l = 0; l < n; l++) for (let c = 0; c < n; c++) if (qr.isDark(l, c)) trace += `M${c} ${l}h1v1h-1z`;
    $('#da-qr').innerHTML = `<svg viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges"><path d="${trace}" fill="#000"/></svg>`;
  }
  function montrerCodes(codes) {
    $('#da-liste-codes').textContent = codes.join('\n');
    montrer('#da-codes');
  }
  function oublierSecrets() {
    ticket = '';
    $('#da-qr').innerHTML = '';
    $('#da-cle').textContent = '';
    $('#da-liste-codes').textContent = '';
  }

  surEnvoi('#form-da-preparer', async (f) => {
    const r = await envoyer('totp/preparer', { actuel: f.actuel.value });
    f.reset();
    ticket = r.ticket;
    await dessinerQr(r.uri);
    $('#da-cle').textContent = r.secret.match(/.{1,4}/g).join(' ');
    montrer('#form-da-activer');
    $('#form-da-activer').code.focus();
  });
  surEnvoi('#form-da-activer', async (f) => {
    const r = await envoyer('totp/activer', { ticket, code: f.code.value });
    f.reset();
    oublierSecrets();
    toast('Double authentification activée. Tes autres sessions sont fermées.', 'ok');
    await charger();
    montrerCodes(r.codes_secours);
  });
  $('#da-annuler').addEventListener('click', () => {
    oublierSecrets();
    $('#form-da-activer').reset();
    montrer('#form-da-preparer');
  });
  surEnvoi('#form-da-gerer', async (f, bouton) => {
    const action = bouton?.value || 'codes-secours';
    if (
      action === 'totp/desactiver' &&
      !(await confirmer('Désactiver la double authentification ?\nLe mot de passe seul suffira pour entrer.', 'Désactiver', { danger: true }))
    )
      return;
    const r = await envoyer(action, { actuel: f.actuel.value, code: f.code.value });
    f.reset();
    await charger();
    if (r.codes_secours) montrerCodes(r.codes_secours);
    else toast('Double authentification désactivée.', 'ok');
  });

  $('#da-copier').addEventListener('click', () => copierTexte($('#da-liste-codes').textContent));
  $('#da-telecharger').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`Codes de secours — ${document.title}\n\n${$('#da-liste-codes').textContent}\n`], { type: 'text/plain' }));
    a.download = 'codes-de-secours-portail.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('#da-codes-ok').addEventListener('click', () => {
    oublierSecrets();
    montrer('#form-da-gerer');
  });

  surEnvoi('#form-passkey', async (f) => {
    const options = await envoyer('passkeys/options', { actuel: f.actuel.value, code: f.code.value });
    f.code.value = ''; // un code ne sert qu'une fois
    const cle = await passkey.creer(options);
    const etat = await envoyer('passkeys', { ...cle, nom: f.nom.value.trim() });
    $('#pk-ajout').close();
    afficher(etat);
    toast("Clé d'accès ajoutée : elle est proposée sur la page de connexion.", 'ok');
  });
  $('#pk-ajout').addEventListener('close', () => $('#form-passkey').reset());
  $('#mdp-changer').addEventListener('close', () => $('#form-moncompte').reset());
  $('#table-passkeys').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-pk]');
    if (!b || !(await confirmer(`Supprimer la clé d'accès « ${b.dataset.nom} » ?\nPense à la retirer aussi de l'appareil.`, 'Supprimer', { danger: true })))
      return;
    try {
      afficher(await envoyer(`passkeys/${b.dataset.pk}`, null, 'DELETE'));
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // À chaque ouverture de l'onglet, sauf activation en cours ou codes affichés.
  document.querySelector('[data-subtab="moncompte"]').addEventListener('click', () => {
    if (!ticket && $('#da-codes').hidden) charger().catch((err) => toast(err.message, 'err'));
  });
  charger().catch(() => {});
}
