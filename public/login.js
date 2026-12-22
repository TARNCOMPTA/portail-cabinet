// Page de connexion : si deja authentifie -> redirige vers l'app ; sinon login.
(async () => {
  try {
    const r = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (r.ok) {
      location.replace('/');
      return;
    }
  } catch {}
})();

// Marque blanche : nom du cabinet (endpoint public).
(async () => {
  try {
    const b = await fetch('/api/branding').then((r) => r.json());
    if (b.nom) {
      document.title = `Connexion — ${b.nom}`;
      document.getElementById('brand-nom').textContent = b.nom;
      document.getElementById('brand-initiales').textContent = b.initiales || 'PC';
    }
  } catch {}
})();

const form = document.getElementById('form-login');
const err = document.getElementById('login-err');
const btn = document.getElementById('login-submit');
const formCode = document.getElementById('form-code');
const errCode = document.getElementById('code-err');
let ticket = ''; // mot de passe accepté : autorise l'étape du code (5 minutes)

async function envoyer(url, corps) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(corps),
  });
  return { ok: res.ok, data: await res.json().catch(() => ({})) };
}
function montrer(etape) {
  form.hidden = etape !== 'mdp';
  formCode.hidden = etape !== 'code';
  formCode.code.value = '';
  errCode.textContent = '';
  if (etape === 'code') formCode.code.focus();
  else {
    ticket = '';
    form.password.value = '';
    form.password.focus();
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  err.textContent = '';
  btn.disabled = true;
  try {
    const { ok, data } = await envoyer('/api/auth/login', { email: form.email.value.trim(), password: form.password.value });
    if (data.code_requis) {
      ticket = data.ticket;
      btn.disabled = false;
      return montrer('code');
    }
    if (!ok) throw new Error(data.error || 'Connexion impossible.');
    location.replace('/');
  } catch (e2) {
    err.textContent = e2.message;
    btn.disabled = false;
  }
});

formCode.addEventListener('submit', async (e) => {
  e.preventDefault();
  const valider = formCode.querySelector('[type="submit"]');
  errCode.textContent = '';
  valider.disabled = true;
  try {
    const { ok, data } = await envoyer('/api/auth/code', { ticket, code: formCode.code.value });
    if (ok) return location.replace('/');
    if (data.expire) {
      montrer('mdp');
      err.textContent = data.error;
    } else {
      errCode.textContent = data.error || 'Connexion impossible.';
      formCode.code.select();
    }
  } catch {
    errCode.textContent = 'Connexion impossible.';
  }
  valider.disabled = false;
});
document.getElementById('code-retour').addEventListener('click', () => montrer('mdp'));

const btnPasskey = document.getElementById('login-passkey');
btnPasskey.hidden = !passkey.disponible();
btnPasskey.addEventListener('click', async () => {
  err.textContent = '';
  btnPasskey.disabled = true;
  try {
    const { ok, data } = await envoyer('/api/auth/passkey', await passkey.seConnecter());
    if (!ok) throw new Error(data.error || 'Connexion impossible.');
    location.replace('/');
  } catch (e2) {
    err.textContent = passkey.message(e2);
    btnPasskey.disabled = false;
  }
});
