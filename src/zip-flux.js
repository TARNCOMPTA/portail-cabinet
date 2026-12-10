// Archive ZIP produite EN FLUX pour le telechargement groupe des documents.
//
// Pourquoi pas JSZip (utilise ailleurs) : JSZip garde en memoire le contenu de TOUS les
// fichiers avant d'ecrire l'archive. Pour quelques milliers de PDF (« Telecharger tout »),
// le serveur chargeait des centaines de Mo, voire plus. Ici chaque fichier est lu a son tour
// sur le disque et envoye au fur et a mesure : memoire bornee, un seul fichier ouvert a la
// fois. Archive « stockee » (sans compression : les PDF sont deja compresses), avec
// descripteurs de donnees et extensions ZIP64 quand l'archive depasse 4 Go ou 65 535 fichiers.
// Sans dependance nouvelle : le lanceur Windows ne reinstalle pas les modules a la mise a jour.
import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';

// CRC-32 (zlib.crc32 depuis Node 22.2 ; table JS sinon).
const TABLE_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 =
  typeof zlib.crc32 === 'function'
    ? (buf, crc = 0) => zlib.crc32(buf, crc)
    : (buf, crc = 0) => {
        let c = ~crc >>> 0;
        for (let i = 0; i < buf.length; i++) c = TABLE_CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
        return ~c >>> 0;
      };

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

// Date/heure au format MS-DOS (heure locale, 2 s de resolution, 1980 minimum).
function dateDos(d) {
  const an = Math.max(1980, d.getFullYear());
  return {
    heure: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    jour: ((an - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * Archive ZIP en flux.
 * @param {{nom:string, fichier?:string, lire?:() => Buffer, date?:Date}[]} entrees  nom dans l'archive
 *   (chemin « Client/fichier.pdf ») + fichier sur disque, OU `lire` qui fournit le contenu en
 *   mémoire (pièces chiffrées, déchiffrées une à une au moment de les écrire)
 * @param {{forcerZip64?:boolean}} [opts]  forcerZip64 : ecrit les structures ZIP64 meme si inutiles (tests)
 * @returns {Readable}
 * Un fichier disparu entre-temps est saute ; une erreur de lecture en cours de fichier
 * interrompt le flux (archive tronquee : le navigateur signale l'echec).
 */
export function fluxZip(entrees, { forcerZip64 = false } = {}) {
  async function* generer() {
    let position = 0; // octets deja emis (Number : exact jusqu'a 9 Po)
    const central = [];
    for (const e of entrees) {
      let st = null;
      let memoire = null;
      if (e.lire) {
        try {
          memoire = e.lire();
        } catch {
          continue; // supprime ou illisible depuis la preparation
        }
      } else {
        try {
          st = statSync(e.fichier);
        } catch {
          continue; // supprime depuis la preparation
        }
        if (!st.isFile()) continue;
      }
      const nom = Buffer.from(String(e.nom), 'utf8');
      const { heure, jour } = dateDos(e.date || st?.mtime || new Date());
      const debut = position;
      // En-tete local : CRC et tailles a 0, donnes par le descripteur qui suit les donnees
      // (bit 3) ; noms en UTF-8 (bit 11).
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0808, 6);
      local.writeUInt16LE(0, 8); // stocke
      local.writeUInt16LE(heure, 10);
      local.writeUInt16LE(jour, 12);
      local.writeUInt16LE(nom.length, 26);
      yield local;
      yield nom;
      position += 30 + nom.length;
      let crc = 0;
      let taille = 0;
      for await (const morceau of memoire ? [memoire] : createReadStream(e.fichier)) {
        crc = crc32(morceau, crc);
        taille += morceau.length;
        yield morceau;
      }
      position += taille;
      const descripteur = Buffer.alloc(16);
      descripteur.writeUInt32LE(0x08074b50, 0);
      descripteur.writeUInt32LE(crc, 4);
      descripteur.writeUInt32LE(taille, 8);
      descripteur.writeUInt32LE(taille, 12);
      yield descripteur;
      position += 16;
      central.push({ nom, heure, jour, crc, taille, debut });
    }

    // Repertoire central. Seule la position d'un en-tete peut depasser 4 Go (fichiers
    // individuels < 4 Go) : champ ZIP64 « position » dans ce cas.
    const debutCentral = position;
    for (const c of central) {
      const z64 = forcerZip64 || c.debut >= MAX32;
      const extra = z64 ? Buffer.alloc(12) : Buffer.alloc(0);
      if (z64) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(8, 2);
        extra.writeBigUInt64LE(BigInt(c.debut), 4);
      }
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      // Auteur : Unix (octet haut 3) et droits rw-r--r-- dans les attributs externes. Declarer
      // MS-DOS faisait relire a certains outils (Info-ZIP) les noms UTF-8 en page de code DOS.
      h.writeUInt16LE(0x0300 | (z64 ? 45 : 20), 4);
      h.writeUInt16LE(z64 ? 45 : 20, 6); // version requise
      h.writeUInt16LE(0x0808, 8);
      h.writeUInt16LE(0, 10);
      h.writeUInt16LE(c.heure, 12);
      h.writeUInt16LE(c.jour, 14);
      h.writeUInt32LE(c.crc, 16);
      h.writeUInt32LE(c.taille, 20);
      h.writeUInt32LE(c.taille, 24);
      h.writeUInt16LE(c.nom.length, 28);
      h.writeUInt16LE(extra.length, 30);
      h.writeUInt32LE((0o100644 << 16) >>> 0, 38); // fichier ordinaire, rw-r--r--
      h.writeUInt32LE(z64 ? MAX32 : c.debut, 42);
      yield h;
      yield c.nom;
      if (extra.length) yield extra;
      position += 46 + c.nom.length + extra.length;
    }
    const tailleCentral = position - debutCentral;
    const z64 = forcerZip64 || central.length >= MAX16 || debutCentral >= MAX32 || tailleCentral >= MAX32;
    if (z64) {
      // Enregistrement de fin ZIP64 + localisateur.
      const fin64 = Buffer.alloc(56);
      fin64.writeUInt32LE(0x06064b50, 0);
      fin64.writeBigUInt64LE(44n, 4); // taille de la suite de l'enregistrement
      fin64.writeUInt16LE(0x0300 | 45, 12);
      fin64.writeUInt16LE(45, 14);
      fin64.writeBigUInt64LE(BigInt(central.length), 24);
      fin64.writeBigUInt64LE(BigInt(central.length), 32);
      fin64.writeBigUInt64LE(BigInt(tailleCentral), 40);
      fin64.writeBigUInt64LE(BigInt(debutCentral), 48);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(0x07064b50, 0);
      loc.writeBigUInt64LE(BigInt(position), 8); // position de l'enregistrement ZIP64
      loc.writeUInt32LE(1, 16);
      yield fin64;
      yield loc;
    }
    const fin = Buffer.alloc(22);
    fin.writeUInt32LE(0x06054b50, 0);
    fin.writeUInt16LE(z64 ? MAX16 : central.length, 8);
    fin.writeUInt16LE(z64 ? MAX16 : central.length, 10);
    fin.writeUInt32LE(z64 ? MAX32 : tailleCentral, 12);
    fin.writeUInt32LE(z64 ? MAX32 : debutCentral, 16);
    yield fin;
  }
  return Readable.from(generer(), { objectMode: false });
}

// Nom d'entree d'archive sans caracteres interdits (Windows) ni controles.
const propre = (s) =>
  String(s || '')
    // eslint-disable-next-line no-control-regex -- sanitisation volontaire des noms des entrees du zip
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim()
    // « . » / « .. » : l'entree du zip remonterait d'un dossier a l'extraction (zip-slip).
    .replace(/^\.+$/, '_') || '_';

export const ZIP_MAX_DOCUMENTS = 20000;

/**
 * Documents demandes ({source,id}) -> entrees de l'archive, rangees par client, noms uniques.
 * Resolution par id uniquement (aucun chemin fourni par le navigateur).
 * @returns {{erreur?:string, entrees:{nom,fichier}[], manquants:number}}
 */
export function entreesZip(items, docParSource) {
  const liste = Array.isArray(items) ? items : [];
  if (!liste.length) return { erreur: 'Aucun document sélectionné.', entrees: [], manquants: 0 };
  if (liste.length > ZIP_MAX_DOCUMENTS)
    return {
      erreur: `Trop de documents (${liste.length}, maximum ${ZIP_MAX_DOCUMENTS} par archive) : filtrez par année ou par client.`,
      entrees: [],
      manquants: 0,
    };
  const vus = new Set();
  const nomsPris = new Set();
  const entrees = [];
  let manquants = 0;
  for (const it of liste) {
    const src = String(it?.source || '');
    if (!docParSource[src]) return { erreur: `Source inconnue : ${src}`, entrees: [], manquants: 0 };
    const cle = `${src}:${Number(it.id)}`;
    if (vus.has(cle)) continue;
    vus.add(cle);
    const doc = docParSource[src](Number(it.id));
    let present = false;
    try {
      present = !!(doc?.fichier && statSync(doc.fichier).isFile());
    } catch {
      present = false;
    }
    if (!present) {
      manquants++;
      continue;
    }
    const base = doc.fichier.split(/[\\/]/).pop();
    let nom = `${propre(doc.client_nom || 'Sans client')}/${propre(base)}`;
    for (let k = 2; nomsPris.has(nom.toLowerCase()); k++)
      nom = `${propre(doc.client_nom || 'Sans client')}/${propre(base).replace(/(\.[^./]*)?$/, ` (${k})$1`)}`;
    nomsPris.add(nom.toLowerCase());
    entrees.push({ nom, fichier: doc.fichier });
  }
  return { entrees, manquants };
}
