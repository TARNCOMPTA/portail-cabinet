// Boucle d'un lot impots (src/scraper-impots.js, traiterLot), sans navigateur : faux
// espace professionnel dont la session EXPIRE (constate le 30/11/2026 : environ 1 h apres
// la connexion, plus aucun dossier ne s'ouvre et le lot s'arretait a ~160 dossiers sur 639).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { traiterLot } from '../src/scraper-impots.js';

// Faux site : la session expire apres `expireApres` dossiers ouverts ; un dossier sans
// acces (acces:false) est « introuvable » meme quand la session va bien.
function monde({ clients, expireApres = Infinity, reconnexionOk = true, reparable = false, sessionMorte = false }) {
  const etat = { session: !sessionMorte, ouverts: 0, adelieBloquee: false, journal: [] };
  const appels = { lancer: [], verifier: 0, reconnecter: 0, reinitialiser: 0, marques: [], resultats: [] };
  const deps = {
    log: (m) => etat.journal.push(m),
    onLog: (m) => etat.journal.push(m),
    lancer: async (c) => {
      appels.lancer.push(c.nom);
      if (etat.session && etat.ouverts >= expireApres) {
        if (reparable) etat.adelieBloquee = true;
        else etat.session = false;
      }
      if (!etat.session || etat.adelieBloquee || !c.acces) return { ok: true, info: 'avis : dossier introuvable', docs: [] };
      etat.ouverts++;
      return { ok: true, docs: [{ fichier: `${c.nom}.pdf` }] };
    },
    verifierSession: async () => {
      appels.verifier++;
      if (etat.adelieBloquee) {
        etat.adelieBloquee = false; // ADELIE reinitialisee : le temoin s'ouvre de nouveau
        expireApres = Infinity;
        return 'repare';
      }
      return etat.session ? 'ok' : 'hs';
    },
    reconnecter: async () => {
      appels.reconnecter++;
      if (reconnexionOk) {
        etat.session = true;
        etat.ouverts = 0;
        expireApres = Infinity;
      }
      return reconnexionOk;
    },
    reinitialiser: async () => {
      appels.reinitialiser++;
    },
    marquerEchec: (c, raison) => appels.marques.push(`${c.nom}: ${raison}`),
    onResult: (r) => appels.resultats.push(r),
  };
  return { deps, appels, etat, clients };
}
const clients = (n, sansAcces = []) =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, nom: `C${i + 1}`, siret: '123456789', acces: !sansAcces.includes(i + 1) }));
const progression = (resultats) => resultats.filter((r) => !r.repris).length;

test('session expirée en cours de lot : nouvelle connexion, dossiers ratés refaits, lot complet', async () => {
  const m = monde({ clients: clients(10), expireApres: 4 });
  const resume = await traiterLot(m.clients, m.deps);
  assert.equal(m.appels.reconnecter, 1);
  assert.equal(m.appels.marques.length, 0, 'rien marqué en échec');
  assert.equal(resume.traites, 10);
  assert.equal(resume.echecs, 0);
  assert.equal(resume.docs, 10, 'tous les dossiers récupérés');
  assert.equal(resume.reconnexions, 1);
  assert.equal(progression(m.appels.resultats), 10, 'progression non comptée deux fois');
  assert.deepEqual(m.appels.lancer.slice(4, 10), ['C5', 'C6', 'C7', 'C5', 'C6', 'C7'], 'les 3 dossiers ratés sont refaits');
});

test('série de dossiers réellement hors portefeuille : aucun arrêt, rien marqué « à refaire »', async () => {
  const m = monde({ clients: clients(14, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]) });
  const resume = await traiterLot(m.clients, m.deps);
  assert.equal(m.appels.reconnecter, 0);
  assert.equal(m.appels.marques.length, 0);
  assert.equal(resume.traites, 14);
  assert.equal(resume.echecs, 0);
  assert.ok(m.appels.verifier >= 3, 'session vérifiée par le dossier témoin');
});

test('session expirée sans nouvelle connexion : série marquée « à refaire », lot arrêté', async () => {
  const m = monde({ clients: clients(10), expireApres: 4, reconnexionOk: false });
  const resume = await traiterLot(m.clients, m.deps);
  assert.equal(m.appels.reconnecter, 1);
  assert.deepEqual(
    m.appels.marques.map((x) => x.split(':')[0]),
    ['C5', 'C6', 'C7'],
  );
  assert.match(m.appels.marques[0], /Session impôts expirée/);
  assert.match(resume.arret, /Session impôts expirée/);
  assert.equal(resume.traites, 7, 'arrêt après la série');
});

test('ADELIE bloquée puis réparée : série refaite sans nouvelle connexion', async () => {
  const m = monde({ clients: clients(8), expireApres: 3, reparable: true });
  const resume = await traiterLot(m.clients, m.deps);
  assert.equal(m.appels.reconnecter, 0);
  assert.equal(resume.docs, 8);
  assert.equal(progression(m.appels.resultats), 8);
});

test('pas de reconnexion en boucle : session toujours morte après reconnexion -> arrêt', async () => {
  const m = monde({ clients: clients(10), expireApres: 4 });
  m.deps.reconnecter = async () => {
    m.appels.reconnecter++;
    return true; // « connecté », mais les dossiers ne s'ouvrent toujours pas
  };
  const resume = await traiterLot(m.clients, m.deps);
  assert.equal(m.appels.reconnecter, 1, 'une seule tentative');
  assert.ok(resume.arret);
  assert.equal(m.appels.marques.length, 3);
});

test('sans dossier témoin (session cassée dès le départ) : garde-fou historique de série', async () => {
  const m = monde({ clients: clients(12), sessionMorte: true });
  const resume = await traiterLot(m.clients, m.deps);
  assert.equal(m.appels.verifier, 0, 'pas de témoin à rouvrir');
  assert.equal(m.appels.reinitialiser, 1, 'ADELIE réinitialisée au 10e dossier');
  assert.equal(m.appels.marques.filter((x) => /Série de 10\+/.test(x)).length, 12, '10 dossiers de la série, puis chaque suivant');
  assert.equal(resume.echecs, 3, 'échecs comptés pour le disjoncteur à partir du 10e');
});

test('messagerie seule : un dossier sans habilitation ne sert pas de témoin et ne rend pas la session suspecte', async () => {
  const m = monde({ clients: clients(15) });
  const lancer = m.deps.lancer;
  m.deps.lancer = async (c, log) => (c.id <= 12 ? { ok: true, neutre: true, docs: [] } : lancer(c, log));
  const resume = await traiterLot(m.clients, m.deps);
  assert.equal(m.appels.verifier + m.appels.reinitialiser + m.appels.reconnecter, 0);
  assert.equal(m.appels.marques.length, 0);
  assert.equal(resume.traites, 15);
  assert.equal(resume.docs, 3);
});

// Session qui expire PENDANT un client : avis lus, messagerie introuvable (« succès » trompeur).
function expirePendant(m, id) {
  const lancer = m.deps.lancer;
  let fait = false;
  m.deps.lancer = async (c, log) => {
    const r = await lancer(c, log);
    if (c.id !== id || fait) return r;
    fait = true;
    m.etat.session = false;
    return { ...r, sessionSuspecte: true };
  };
}

test('session expirée pendant un client : reconnexion et ce client est refait', async () => {
  const m = monde({ clients: clients(3) });
  expirePendant(m, 3); // le DERNIER client : aucune série ne suit pour reveler l'expiration
  const resume = await traiterLot(m.clients, m.deps);
  assert.deepEqual(m.appels.lancer, ['C1', 'C2', 'C3', 'C3']);
  assert.equal(m.appels.reconnecter, 1);
  assert.equal(resume.traites, 3);
  assert.equal(resume.docs, 4, 'documents des deux essais comptés');
  assert.equal(resume.echecs, 0);
  assert.equal(progression(m.appels.resultats), 3);
});

test('session expirée pendant un client, sans reconnexion : client marqué « à refaire », lot arrêté', async () => {
  const m = monde({ clients: clients(5), reconnexionOk: false });
  expirePendant(m, 2);
  const resume = await traiterLot(m.clients, m.deps);
  assert.equal(m.appels.marques.length, 1);
  assert.match(m.appels.marques[0], /^C2: Session impôts expirée/);
  assert.equal(resume.traites, 2);
  assert.equal(resume.echecs, 1);
  assert.ok(resume.arret);
});

test('messagerie introuvable mais session valide : résultat gardé, ni reconnexion ni nouvel essai', async () => {
  const m = monde({ clients: clients(3) });
  const lancer = m.deps.lancer;
  m.deps.lancer = async (c, log) => ({ ...(await lancer(c, log)), sessionSuspecte: c.id === 2 });
  const resume = await traiterLot(m.clients, m.deps);
  assert.deepEqual(m.appels.lancer, ['C1', 'C2', 'C3']);
  assert.equal(m.appels.reconnecter, 0);
  assert.equal(resume.echecs, 0);
});

test('arrêt demandé : la boucle s’interrompt', async () => {
  const m = monde({ clients: clients(5) });
  let n = 0;
  m.deps.shouldStop = () => ++n > 2;
  const resume = await traiterLot(m.clients, m.deps);
  assert.equal(resume.traites, 2);
});
