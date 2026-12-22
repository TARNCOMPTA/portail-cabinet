// « Mon compte ▸ Sécurité de la connexion » : double authentification et clés d'accès du
// collaborateur connecté. Tout ce qui ouvre ou affaiblit un accès redemande le mot de passe (et
// un code si la double authentification est active) : une session détournée — poste laissé
// ouvert, cookie volé — ne suffit pas à se fabriquer un accès durable.
import { doubleAuth, deleteOtherSessions } from '../db.js';
import { verifierMotDePasse, verifierCode, requireSessionHumaine, jetonSession, adressePortail } from '../auth.js';
import { emettreTicket, lireTicket, consommerTicket } from '../jetons.js';
import { genererSecret, pasDuCode, uriOtpauth } from '../totp.js';
import { ALGORITHMES, defiDe, verifierCreation } from '../webauthn.js';
import { nomCabinet } from '../marque.js';

const DUREE = 10 * 60 * 1000; // le temps d'installer l'application et de scanner
const TROP = 'Trop de tentatives. Réessaie dans 15 minutes.';
const MAX_PASSKEYS = 20;

/** Redemande mot de passe (+ code). En cas de refus, répond elle-même et renvoie false. */
function confirmer(req, res) {
  const refus = (status, error) => {
    res.status(status).json({ error });
    return false;
  };
  const v = verifierMotDePasse(req, req.user.email, String(req.body?.actuel || ''));
  if (v.bloque) return refus(429, TROP);
  if (!v.user || v.user.id !== req.user.id) return refus(403, 'Mot de passe actuel incorrect.');
  if (!doubleAuth.totpActif(req.user.id)) return true;
  const c = verifierCode(req, req.user.id, req.body?.code);
  if (c.bloque) return refus(429, TROP);
  return c.ok || refus(403, 'Code incorrect ou déjà utilisé : attends le suivant.');
}

export function installerSecuriteCompte(app) {
  app.use('/api/me/securite', requireSessionHumaine);
  app.get('/api/me/securite', (req, res) => res.json(doubleAuth.etat(req.user.id)));

  // ---- Double authentification ----
  // Le secret n'est enregistré qu'une fois confirmé par un premier code : un QR code mal
  // scanné ne peut pas enfermer quelqu'un dehors.
  app.post('/api/me/securite/totp/preparer', (req, res) => {
    if (doubleAuth.totpActif(req.user.id)) return res.status(409).json({ error: 'La double authentification est déjà active.' });
    if (!confirmer(req, res)) return;
    const secret = genererSecret();
    res.json({
      secret,
      uri: uriOtpauth({ secret, compte: req.user.email, emetteur: nomCabinet() }),
      ticket: emettreTicket('totp-activation', { id: req.user.id, secret }, DUREE),
    });
  });
  app.post('/api/me/securite/totp/activer', (req, res) => {
    const t = lireTicket('totp-activation', req.body?.ticket);
    if (!t || t.id !== req.user.id) return res.status(400).json({ error: 'Délai dépassé : recommence l’activation.' });
    if (doubleAuth.totpActif(req.user.id)) return res.status(409).json({ error: 'La double authentification est déjà active.' });
    const pas = pasDuCode(t.secret, String(req.body?.code || '').replace(/\s/g, ''));
    if (pas === null) return res.status(400).json({ error: 'Code incorrect. Vérifie que l’heure du téléphone est réglée automatiquement.' });
    consommerTicket(req.body.ticket);
    const codes = doubleAuth.activerTotp(req.user.id, t.secret, pas);
    // Les autres sessions ont été ouvertes sans code : elles sont fermées.
    deleteOtherSessions(req.user.id, jetonSession(req));
    res.json({ ok: true, codes_secours: codes });
  });
  app.post('/api/me/securite/totp/desactiver', (req, res) => {
    if (!confirmer(req, res)) return;
    doubleAuth.desactiverTotp(req.user.id);
    res.json({ ok: true });
  });
  app.post('/api/me/securite/codes-secours', (req, res) => {
    if (!doubleAuth.totpActif(req.user.id)) return res.status(409).json({ error: 'Active d’abord la double authentification.' });
    if (!confirmer(req, res)) return;
    res.json({ ok: true, codes_secours: doubleAuth.renouvelerCodesSecours(req.user.id) });
  });

  // ---- Clés d'accès (passkeys) ----
  app.post('/api/me/securite/passkeys/options', (req, res) => {
    if (doubleAuth.etat(req.user.id).passkeys.length >= MAX_PASSKEYS) return res.status(400).json({ error: `${MAX_PASSKEYS} clés d’accès au maximum.` });
    if (!confirmer(req, res)) return;
    const { rpId } = adressePortail(req);
    res.json({
      challenge: Buffer.from(emettreTicket('passkey-creation', { id: req.user.id }, DUREE)).toString('base64url'),
      rp: { id: rpId, name: nomCabinet() },
      user: { id: Buffer.from(`portail-${req.user.id}`).toString('base64url'), name: req.user.email, displayName: req.user.nom || req.user.email },
      pubKeyCredParams: ALGORITHMES.map((alg) => ({ type: 'public-key', alg })),
      // Clé retrouvable sans saisir l'e-mail, et empreinte / visage / code PIN obligatoires.
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      excludeCredentials: doubleAuth.identifiantsPasskeys(req.user.id, rpId).map((id) => ({ type: 'public-key', id })),
      attestation: 'none',
      timeout: DUREE,
    });
  });
  app.post('/api/me/securite/passkeys', (req, res) => {
    const { hote, rpId } = adressePortail(req);
    const defi = defiDe(req.body);
    if (lireTicket('passkey-creation', defi)?.id !== req.user.id) return res.status(400).json({ error: 'Délai dépassé : recommence l’ajout.' });
    let cle;
    try {
      cle = verifierCreation(req.body, { defi, hote, rpId });
    } catch (e) {
      return res.status(400).json({ error: `Clé d’accès refusée : ${e.message}.` });
    }
    if (doubleAuth.trouverPasskey(cle.credential_id)) return res.status(409).json({ error: 'Cette clé d’accès est déjà enregistrée.' });
    consommerTicket(defi);
    const nom = String(req.body?.nom || '')
      .trim()
      .slice(0, 60);
    doubleAuth.ajouterPasskey(req.user.id, { ...cle, adresse: rpId, nom: nom || 'Clé d’accès' });
    res.status(201).json(doubleAuth.etat(req.user.id));
  });
  app.delete('/api/me/securite/passkeys/:id', (req, res) => {
    if (!doubleAuth.supprimerPasskey(req.user.id, req.params.id)) return res.status(404).json({ error: 'Clé d’accès introuvable.' });
    res.json(doubleAuth.etat(req.user.id));
  });
}
