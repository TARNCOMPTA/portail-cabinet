// Retire la double authentification et les cles d'acces d'un compte (telephone perdu, codes de
// secours perdus). Depannage, a lancer sur le serveur :
//   node reinitialiser-2fa.js <email>
// (Docker : docker compose exec app node reinitialiser-2fa.js <email>)
// Le compte se reconnecte ensuite avec son seul mot de passe.
import { getUserByEmail, deleteUserSessions, doubleAuth } from './src/db.js';
import { revoquerJetonsUtilisateur } from './src/oauth-db.js';

const email = process.argv[2];
if (!email) {
  console.error('Usage : node reinitialiser-2fa.js <email>');
  process.exit(1);
}
const u = getUserByEmail(email);
if (!u) {
  console.error(`Aucun utilisateur avec l'e-mail ${email}.`);
  process.exit(1);
}
doubleAuth.desactiverTotp(u.id);
doubleAuth.supprimerPasskeys(u.id);
deleteUserSessions(u.id);
revoquerJetonsUtilisateur(u.id);
console.log(`Double authentification et cles d'acces retirees pour ${u.email}. (sessions et connecteurs deconnectes)`);
process.exit(0);
