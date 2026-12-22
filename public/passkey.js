// Clés d'accès (passkeys) côté navigateur : page de connexion, page d'autorisation d'un
// connecteur (Claude…) et « Mon compte ». La vérification est faite par le serveur
// (src/webauthn.js). Fichier servi SANS connexion : rien de confidentiel ici.
const passkey = {
  // Exige une adresse en https (ou localhost) et un nom de domaine : pas une adresse IP.
  disponible: () => window.isSecureContext && !!window.PublicKeyCredential && !/^[\d.]+$|^\[/.test(location.hostname),

  versOctets: (b64url) => Uint8Array.from(atob(b64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
  versTexte: (tampon) =>
    btoa(Array.from(new Uint8Array(tampon), (o) => String.fromCharCode(o)).join(''))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, ''),

  /** Demande sa clé d'accès à la personne ; renvoie la réponse signée à transmettre au serveur. */
  async seConnecter() {
    const r = await fetch('/api/auth/passkey/options', { method: 'POST', credentials: 'same-origin' });
    if (!r.ok) throw new Error('Connexion impossible.');
    const options = await r.json();
    const c = await navigator.credentials.get({ publicKey: { ...options, challenge: this.versOctets(options.challenge) } });
    return {
      id: this.versTexte(c.rawId),
      clientDataJSON: this.versTexte(c.response.clientDataJSON),
      authenticatorData: this.versTexte(c.response.authenticatorData),
      signature: this.versTexte(c.response.signature),
    };
  },

  /** Crée une clé d'accès sur cet appareil à partir des options du serveur. */
  async creer(options) {
    const c = await navigator.credentials.create({
      publicKey: {
        ...options,
        challenge: this.versOctets(options.challenge),
        user: { ...options.user, id: this.versOctets(options.user.id) },
        excludeCredentials: options.excludeCredentials.map((k) => ({ ...k, id: this.versOctets(k.id) })),
      },
    });
    const cle = c.response.getPublicKey?.();
    if (!cle) throw new Error('Ce navigateur est trop ancien pour les clés d’accès.');
    return {
      clientDataJSON: this.versTexte(c.response.clientDataJSON),
      authenticatorData: this.versTexte(c.response.getAuthenticatorData()),
      clePublique: this.versTexte(cle),
      algorithme: c.response.getPublicKeyAlgorithm(),
    };
  },

  /** Message lisible pour une erreur du navigateur. */
  message(e) {
    if (e.name === 'NotAllowedError' || e.name === 'AbortError') return 'Demande annulée, délai dépassé ou aucune clé d’accès sur cet appareil.';
    if (e.name === 'InvalidStateError') return 'Cet appareil a déjà une clé d’accès pour ton compte.';
    if (e.name === 'SecurityError') return 'Clés d’accès indisponibles à cette adresse.';
    return e.message;
  },
};

// Page d'autorisation d'un connecteur (src/oauth.js) : la réponse part avec le formulaire.
{
  const bouton = document.getElementById('oauth-passkey');
  if (bouton) {
    const erreur = document.getElementById('oauth-err');
    bouton.hidden = !passkey.disponible();
    bouton.addEventListener('click', async () => {
      erreur.hidden = true;
      try {
        const reponse = await passkey.seConnecter();
        bouton.form.elements.passkey.value = JSON.stringify(reponse);
        bouton.form.submit(); // sans contrôle des champs e-mail / mot de passe, laissés vides
      } catch (e) {
        erreur.textContent = passkey.message(e);
        erreur.hidden = false;
      }
    });
  }
}
