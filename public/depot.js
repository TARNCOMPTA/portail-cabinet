// Page publique du lien de dépôt (/depot/<jeton>) : le client y envoie ses documents au cabinet.
// Aucune session : le jeton de l'adresse est la seule autorisation (src/routes/depot.js).
// Tout le texte venant du serveur est posé avec textContent (jamais innerHTML).

const jeton = location.pathname.split('/')[2] || '';
const base = `/depot/${encodeURIComponent(jeton)}`;
const $ = (id) => document.getElementById(id);

let infos = null;

const el = (tag, classe, texte) => {
  const n = document.createElement(tag);
  if (classe) n.className = classe;
  if (texte != null) n.textContent = texte;
  return n;
};
// Icônes : classes écrites en clair (scripts/subset-phosphor.mjs ne garde que celles-là).
const ICONES = {
  recu: '<i class="ph ph-check-circle"></i>',
  manque: '<i class="ph ph-circle"></i>',
  attente: '<i class="ph ph-hourglass"></i>',
  envoi: '<i class="ph ph-upload-simple"></i>',
  refus: '<i class="ph ph-x-circle"></i>',
};
const icone = (cle) => {
  const t = document.createElement('template');
  t.innerHTML = ICONES[cle];
  return t.content.firstChild;
};

const taille = (o) => (o >= 1048576 ? `${(o / 1048576).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(o / 1024))} Ko`);
const libelleType = (cle) => (infos?.types || []).find((t) => t.cle === cle)?.libelle || 'Document';

function afficherErreur(message) {
  $('chargement').hidden = true;
  $('contenu').hidden = true;
  $('erreur-texte').textContent = message;
  $('erreur').hidden = false;
}

// Nom du cabinet (route publique) : affiché même si le lien est expiré ou inconnu.
fetch('/api/branding')
  .then((r) => r.json())
  .then((b) => {
    if (!b?.nom || infos) return;
    $('brand-nom').textContent = b.nom;
    $('brand-initiales').textContent = b.initiales || 'PC';
  })
  .catch(() => {});

async function charger() {
  let r;
  try {
    r = await fetch(`${base}/infos`, { cache: 'no-store' });
  } catch {
    return afficherErreur('Connexion impossible. Vérifiez votre accès à Internet puis rechargez la page.');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) return afficherErreur(data.error || 'Ce lien de dépôt est introuvable.');
  infos = data;
  remplir();
}

function remplir() {
  const i = infos;
  if (i.cabinet?.nom) {
    $('brand-nom').textContent = i.cabinet.nom;
    $('brand-initiales').textContent = i.cabinet.initiales || 'PC';
    document.title = `Dépôt de documents — ${i.cabinet.nom}`;
  }
  $('client').textContent = i.client || '';
  const fin = new Date(i.expire_le);
  $('expire').textContent = `Lien valable jusqu'au ${fin.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}`;

  // Types proposés : ceux demandés par le cabinet en premier, puis les autres.
  const select = $('type');
  const choisi = select.value;
  select.textContent = '';
  const demandes = i.demandes || [];
  const ordre = [...i.types.filter((t) => demandes.includes(t.cle)), ...i.types.filter((t) => !demandes.includes(t.cle))];
  for (const t of ordre) {
    const o = el('option', null, t.libelle);
    o.value = t.cle;
    select.append(o);
  }
  const recuTypes = new Set(i.deposes.map((d) => d.type));
  const premierManquant = demandes.find((c) => !recuTypes.has(c));
  select.value = choisi && ordre.some((t) => t.cle === choisi) ? choisi : premierManquant || ordre[0]?.cle || 'autre';

  // Liste des documents demandés, cochée au fur et à mesure.
  $('bloc-demandes').hidden = demandes.length === 0;
  const ul = $('demandes');
  ul.textContent = '';
  for (const cle of demandes) {
    const recu = recuTypes.has(cle);
    const li = el('li', recu ? 'recu' : '');
    li.append(icone(recu ? 'recu' : 'manque'), el('span', null, libelleType(cle)), el('span', 'etat', recu ? 'Reçu' : 'À envoyer'));
    ul.append(li);
  }

  // Ce que le cabinet a déjà reçu par ce lien.
  $('bloc-recus').hidden = i.deposes.length === 0;
  const recus = $('recus');
  recus.textContent = '';
  for (const d of i.deposes) {
    const li = el('li');
    const nom = el('span', 'nom', d.nom);
    nom.title = d.nom;
    li.append(icone('recu'), nom, el('span', 'type', libelleType(d.type)));
    recus.append(li);
  }

  const max = taille(i.taille_max);
  $('note').textContent =
    `Vos fichiers sont chiffrés dès leur réception et ne sont visibles que par le cabinet. Formats acceptés : PDF, JPEG, PNG, WebP — ${max} maximum par fichier.`;
  const plein = i.restants <= 0;
  $('fichiers').disabled = plein;
  $('zone').querySelector('strong').textContent = plein ? 'Nombre maximum de documents atteint' : 'Choisir des fichiers';

  $('chargement').hidden = true;
  $('erreur').hidden = true;
  $('contenu').hidden = false;
}

// Envoi d'un fichier : XMLHttpRequest pour suivre la progression (fetch ne la donne pas).
function envoyer(fichier, type, ligne) {
  return new Promise((resoudre) => {
    const xhr = new XMLHttpRequest();
    const q = new URLSearchParams({ type, nom: fichier.name });
    xhr.open('POST', `${base}/fichiers?${q}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    const barre = ligne.querySelector('.barre > div');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) barre.style.width = `${Math.round((e.loaded / e.total) * 100)}%`;
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resoudre({ ok: true, doublon: data.doublon });
      else resoudre({ ok: false, message: data.error || `Envoi refusé (erreur ${xhr.status}).`, fin: xhr.status === 410 || xhr.status === 404 });
    };
    xhr.onerror = () => resoudre({ ok: false, message: 'Connexion interrompue. Réessayez.' });
    xhr.send(fichier);
  });
}

function etat(ligne, classe, icon, texte, detail) {
  ligne.className = classe;
  ligne.querySelector('i').replaceWith(icone(icon));
  ligne.querySelector('.etat').textContent = texte;
  const d = ligne.querySelector('.detail');
  d.textContent = detail || '';
  d.hidden = !detail;
  ligne.querySelector('.barre').hidden = classe !== 'encours';
}

let enCours = false;
async function deposer(fichiers) {
  if (enCours || !fichiers.length || !infos) return;
  enCours = true;
  const type = $('type').value;
  const liste = $('envois');
  const lignes = fichiers.map((f) => {
    const li = el('li', 'attente');
    const nom = el('span', 'nom', f.name);
    nom.title = f.name;
    const barre = el('div', 'barre');
    barre.append(el('div'));
    li.append(icone('attente'), nom, el('span', 'etat', 'En attente'), barre, el('span', 'detail'));
    liste.prepend(li);
    return li;
  });
  let arret = false;
  for (let k = 0; k < fichiers.length; k++) {
    const f = fichiers[k];
    const ligne = lignes[k];
    if (arret) {
      etat(ligne, 'err', 'refus', 'Non envoyé');
      continue;
    }
    if (f.size > infos.taille_max) {
      etat(ligne, 'err', 'refus', 'Trop lourd', `${taille(f.size)} : le maximum est ${taille(infos.taille_max)}. Envoyez une version plus légère.`);
      continue;
    }
    if (f.size === 0) {
      etat(ligne, 'err', 'refus', 'Vide', 'Ce fichier est vide.');
      continue;
    }
    etat(ligne, 'encours', 'envoi', 'Envoi…');
    const r = await envoyer(f, type, ligne);
    if (r.ok) etat(ligne, 'ok', 'recu', r.doublon ? 'Déjà reçu' : 'Envoyé', `${libelleType(type)} · ${taille(f.size)}`);
    else {
      etat(ligne, 'err', 'refus', 'Refusé', r.message);
      if (r.fin) arret = true;
    }
  }
  enCours = false;
  $('fichiers').value = '';
  // Rafraîchit la liste des documents reçus et la liste des demandes.
  try {
    const r = await fetch(`${base}/infos`, { cache: 'no-store' });
    if (r.ok) {
      infos = await r.json();
      remplir();
    }
  } catch {}
}

$('fichiers').addEventListener('change', (e) => deposer([...e.target.files]));
const zone = $('zone');
zone.addEventListener('dragover', (e) => {
  e.preventDefault();
  zone.classList.add('survol');
});
zone.addEventListener('dragleave', () => zone.classList.remove('survol'));
zone.addEventListener('drop', (e) => {
  e.preventDefault();
  zone.classList.remove('survol');
  if (!$('fichiers').disabled) deposer([...(e.dataTransfer?.files || [])]);
});
$('form-depot').addEventListener('submit', (e) => e.preventDefault());

charger();
