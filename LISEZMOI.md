# Serveur du mode duel — RamBa !

Petit relais WebSocket : il met deux joueurs en relation avec un code de 4 lettres
et leur transmet les messages (positions, tirs, touches) après les avoir vérifiés.

## Tester sur ton PC (même Wi-Fi)
1. Installe Node.js (https://nodejs.org, version LTS).
2. Dans ce dossier : `npm install` puis `npm start`.
3. Dans le jeu, champ « Serveur » : `ws://localhost:8090` sur le PC,
   ou `ws://ADRESSE-IP-DU-PC:8090` sur un téléphone connecté au même Wi-Fi.

## Mettre en ligne (Render, offre gratuite)
1. Mets ce dossier `serveur_duel` dans un dépôt GitHub.
2. Sur render.com : New → Web Service → choisis le dépôt.
   - Runtime : Node · Build : `npm install` · Start : `npm start` · Plan : Free
3. Render donne une adresse du type `https://ramba-duel.onrender.com`.
   Dans le jeu, champ « Serveur » : `wss://ramba-duel.onrender.com`
4. Offre gratuite : le serveur s'endort après 15 min sans joueur ;
   la première connexion peut alors prendre environ une minute.

## Sécurité
Chaque message est vérifié, borné et reconstruit ; rien n'est transmis tel quel. En cas de doute
le serveur borne ou ignore, il n'expulse que les flots de messages.
- Dégâts plafonnés selon l'arme, cadence, vitesse (une téléportation devient une course),
  un mort ne tire pas, une seule mort par vie.
- « Mode dieu » : si même le joueur le mieux protégé serait tombé et que sa mort n'arrive pas,
  elle est comptée d'office (après 4 à 10 s).
- Terrain borné à 45 m du centre et 14 m de haut : personne ne vole ni ne tire du dehors.
- Aucun coup pendant le compte à rebours de l'arrivée en véhicule, ni quand le tireur cache sa position.
- Changements d'arme limités (chacun fait reconstruire un modèle dans le jeu d'en face).
- Codes tirés au hasard cryptographique, essais limités ; un code expire après 15 min d'attente.
- Plafonds : 500 connexions, 60 par adresse IP (large, car les opérateurs mobiles font sortir
  beaucoup de joueurs par la même adresse), 15 parties en attente par adresse. Presque plein (400 connexions),
  un code sans adversaire expire après 3 min au lieu de 15.
- Une page web ne peut pas se connecter : l'en-tête « Origin » est refusé (vérifié : le jeu PC n'en envoie pas ; Android utilise le même moteur, mais fais un duel avec un téléphone juste après la mise en ligne).
- Duel gagné : plus aucun tir ni aucune touche transmis. Un joueur réapparu qui tait sa position 15 s perd la partie.
- Le jeu annonce son départ (« quitter ») ; après une coupure nette, l'autre l'apprend en 30 à 40 s.
- `ws` 8.23.1 au minimum : les versions d'avant 8.23.0 ont des failles qui font tomber le serveur.
  Toujours déposer `package.json` et `package-lock.json` avec `serveur.js`.

Réglages facultatifs (variables d'environnement) : `MAX_CONNEXIONS`, `MAX_PAR_IP`,
`ESSAIS_PAR_IP`, `CREATIONS_PAR_IP`, `ATTENTES_PAR_IP`, `ATTENTE_MS`, `ATTENTE_PLEIN_MS`, `SANS_PARTIE_MS`, `APRES_PARTIE_MS`,
`PARTIE_MUETTE_MS`, `PARTIE_MAX_MS`. `PROXY=1` : lire l'adresse du joueur dans les en-têtes
(automatique sur Render ; à ne pas mettre sans proxy devant).

**À tenir à jour avec le jeu** : dans `serveur.js`, `ARMES` et `MUNITIONS_MAX` (scripts/arsenal.gd),
`PERSOS` (aussi dans scripts/reseau_duel.gd), `TENUES`, `ACCESSOIRES`, `VICTOIRE`, `VITESSE_MAX`,
`BORD` et `HAUT` (un terrain plus grand ou plus haut). Une arme plus forte
ajoutée au jeu mais pas ici verrait ses dégâts rabotés.

Ce qui reste possible pour un tricheur, faute de simulation sur le serveur : viser tout seul,
voir à travers les murs, annoncer une touche sans ligne de vue, prétendre avoir une meilleure arme
ou le meilleur gilet, faire semblant de laguer.
