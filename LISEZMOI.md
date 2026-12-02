# Serveur du mode duel — Babi Lockdown

Petit relais WebSocket : il met deux joueurs en relation avec un code de 4 lettres
et leur transmet les messages (positions, tirs, touches). Il ne calcule rien.

## Tester sur ton PC (même Wi-Fi)
1. Installe Node.js (https://nodejs.org, version LTS).
2. Dans ce dossier : `npm install` puis `npm start`.
3. Dans le jeu, champ « Serveur » : `ws://localhost:8090` sur le PC,
   ou `ws://ADRESSE-IP-DU-PC:8090` sur un téléphone connecté au même Wi-Fi.

## Mettre en ligne (Render, offre gratuite)
1. Mets ce dossier `serveur_duel` dans un dépôt GitHub.
2. Sur render.com : New → Web Service → choisis le dépôt.
   - Runtime : Node · Build : `npm install` · Start : `npm start` · Plan : Free
3. Render donne une adresse du type `https://babi-duel.onrender.com`.
   Dans le jeu, champ « Serveur » : `wss://babi-duel.onrender.com`
4. Offre gratuite : le serveur s'endort après 15 min sans joueur ;
   la première connexion peut alors prendre environ une minute.
