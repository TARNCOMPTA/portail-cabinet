// Apparence enregistrée avec le compte (src/apparence.js, src/db.js, src/routes/utilisateurs.js) :
// valeurs acceptées, enregistrement, lecture par /api/me, refus d'une clé API — et
// concordance des palettes entre le serveur, le panneau (index.html) et la feuille de style.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { MODES, PALETTES, validerApparence } from '../src/apparence.js';
import { createUser, deleteUser, getUserApparence, setUserApparence } from '../src/db.js';
import { installerUtilisateurs } from '../src/routes/utilisateurs.js';

const PUBLIC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public');
let srv, base, userId;
let utilisateur = null; // req.user simulé (session ou clé API)

before(async () => {
  userId = createUser({ email: `zztest-apparence-${Date.now()}@test.local`, nom: 'ZZTest', password_hash: 'x', role: 'membre' }).id;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = utilisateur;
    next();
  });
  installerUtilisateurs(app);
  srv = app.listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => {
  srv?.close();
  if (userId) deleteUser(userId);
});

const session = () => ({ id: userId, email: 'zztest@test.local', nom: 'ZZTest', role: 'membre' });
const put = (body) => fetch(`${base}/api/me/apparence`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('validerApparence : seules les valeurs connues passent', () => {
  assert.deepEqual(validerApparence({ theme: 'auto', palette: 'ocean' }), { apparence: { theme: 'auto', palette: 'ocean' } });
  for (const v of [
    null,
    {},
    { theme: 'dark' },
    { palette: 'ocean' },
    { theme: 'noir', palette: 'ocean' },
    { theme: 'dark', palette: 'rouge' },
    { theme: 'dark', palette: '__proto__' },
  ])
    assert.ok(validerApparence(v).error, JSON.stringify(v));
});

test('les palettes du serveur sont celles du panneau et de la feuille de style', () => {
  const html = readFileSync(resolve(PUBLIC, 'index.html'), 'utf8');
  const css = readFileSync(resolve(PUBLIC, 'style.css'), 'utf8');
  const proposees = [...html.matchAll(/name="palette" value="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(proposees, PALETTES, 'index.html propose exactement les palettes du serveur');
  const modes = [...html.matchAll(/name="mode" value="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(modes, MODES);
  for (const p of PALETTES) {
    assert.ok(css.includes(`[data-palette='${p}'] {`), `style.css : bloc clair de ${p}`);
    assert.ok(css.includes(`[data-theme='dark'][data-palette='${p}'],`), `style.css : bloc sombre de ${p}`);
  }
});

// Seuils annonces en tete des palettes de style.css : texte blanc sur l'accent >= 5,8:1 en
// clair et >= 3,2:1 en sombre ; accent sur le fond >= 4,9:1 dans les deux modes.
test('contraste : chaque palette respecte les seuils annonces dans style.css', () => {
  const css = readFileSync(resolve(PUBLIC, 'style.css'), 'utf8');
  const lum = (h) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const rapport = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const jetons = (debut) => {
    const i = css.indexOf(debut);
    assert.ok(i >= 0, debut);
    const bloc = css.slice(i, css.indexOf('}', i));
    return { accent: bloc.match(/--accent: (#[0-9a-f]{6})/)[1], bg: bloc.match(/--bg: (#[0-9a-f]{6})/)[1] };
  };
  for (const p of PALETTES) {
    const clair = jetons(`[data-palette='${p}'] {`);
    const sombre = jetons(`[data-theme='dark'] [data-palette='${p}'] {`);
    assert.ok(rapport('#ffffff', clair.accent) >= 5.8, `${p} clair : blanc sur accent`);
    assert.ok(rapport(clair.accent, clair.bg) >= 4.9, `${p} clair : accent sur fond`);
    assert.ok(rapport('#ffffff', sombre.accent) >= 3.2, `${p} sombre : blanc sur accent`);
    assert.ok(rapport(sombre.accent, sombre.bg) >= 4.9, `${p} sombre : accent sur fond`);
  }
});

test('enregistrée avec le compte et relue par /api/me', async () => {
  utilisateur = session();
  let r = await (await fetch(`${base}/api/me`)).json();
  assert.equal(r.apparence, null, 'jamais choisie : null (le navigateur garde son réglage)');
  const rep = await put({ theme: 'dark', palette: 'lavande' });
  assert.equal(rep.status, 200);
  assert.deepEqual(getUserApparence(userId), { theme: 'dark', palette: 'lavande' });
  r = await (await fetch(`${base}/api/me`)).json();
  assert.deepEqual(r.apparence, { theme: 'dark', palette: 'lavande' });
  assert.equal(r.user.id, userId);
});

test('valeur refusée : 400 et rien ne change', async () => {
  utilisateur = session();
  setUserApparence(userId, { theme: 'light', palette: 'sapin' });
  for (const body of [{ theme: 'dark', palette: 'rouge' }, { theme: 'x', palette: 'ocean' }, {}]) {
    const rep = await put(body);
    assert.equal(rep.status, 400, JSON.stringify(body));
  }
  assert.deepEqual(getUserApparence(userId), { theme: 'light', palette: 'sapin' });
});

test('valeur stockée devenue inconnue (palette retirée) : /api/me renvoie null', async () => {
  utilisateur = session();
  setUserApparence(userId, { theme: 'dark', palette: 'ancienne' });
  const r = await (await fetch(`${base}/api/me`)).json();
  assert.equal(r.apparence, null);
});

test('clé API : ni lecture ni enregistrement', async () => {
  utilisateur = { id: 0, email: 'api', nom: 'Accès API', role: 'admin', viaApiKey: true };
  const r = await (await fetch(`${base}/api/me`)).json();
  assert.equal(r.apparence, null);
  const rep = await put({ theme: 'dark', palette: 'ocean' });
  assert.equal(rep.status, 403);
});
