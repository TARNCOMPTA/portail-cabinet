// Webhook sortant : bilans de récupération, tournée manquée, battement de cœur (n8n & co).
import { getSetting } from './db.js';
import { nomCabinet } from './marque.js';

// ---- Webhook sortant (integration n8n & co) ---------------------------------
// Notifie une URL externe a chaque fin de recuperation (bilan JSON). URL + secret
// optionnel configures dans Parametres ▸ Collaborateurs ▸ Integration n8n.
export async function envoyerWebhook(evenement, data) {
  const url = (getSetting('webhook_url', '') || '').trim();
  if (!url) return { ok: false, error: 'Aucune URL de webhook configurée.' };
  const secret = getSetting('webhook_secret', '') || '';
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(secret ? { 'X-Webhook-Secret': secret } : {}) },
      body: JSON.stringify({ evenement, date: new Date().toISOString(), cabinet: nomCabinet(), portail: process.env.PUBLIC_URL || '', ...data }),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    return { ok: r.ok, statut: r.status };
  } catch (e) {
    console.warn('[webhook] ' + e.message);
    return { ok: false, error: e.message };
  }
}
