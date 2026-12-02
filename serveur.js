// Relais du mode duel de Babi Lockdown.
// Un joueur crée une partie (il reçoit un code de 4 lettres), l'autre la rejoint avec ce code.
// Le serveur ne calcule rien : il transmet les messages d'un joueur à l'autre.
const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8090;
const parties = new Map(); // code -> { hote, invite }

const serveurHttp = http.createServer((req, res) => {
  // Page de contrôle (et réveil du serveur gratuit)
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(`Babi Lockdown · relais duel · ${parties.size} partie(s) en cours\n`);
});
const wss = new WebSocketServer({ server: serveurHttp });

function nouveauCode() {
  const lettres = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // sans I ni O (confusion avec 1 et 0)
  let code;
  do {
    code = Array.from({ length: 4 }, () => lettres[Math.floor(Math.random() * lettres.length)]).join("");
  } while (parties.has(code));
  return code;
}

function envoyer(ws, objet) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(objet));
}

wss.on("connection", (ws) => {
  ws.vivant = true;
  ws.on("pong", () => (ws.vivant = true));

  ws.on("message", (donnees) => {
    let m;
    try {
      m = JSON.parse(donnees.toString());
    } catch {
      return;
    }
    if (m.t === "creer") {
      const code = nouveauCode();
      parties.set(code, { hote: ws, invite: null });
      ws.code = code;
      ws.profil = { nom: m.nom || "Joueur", perso: m.perso || "lockerman" };
      envoyer(ws, { t: "code", code });
    } else if (m.t === "rejoindre") {
      const code = String(m.code || "").toUpperCase().trim();
      const partie = parties.get(code);
      if (!partie) return envoyer(ws, { t: "erreur", msg: "Aucune partie avec ce code." });
      if (partie.invite) return envoyer(ws, { t: "erreur", msg: "Cette partie est déjà complète." });
      partie.invite = ws;
      ws.code = code;
      ws.profil = { nom: m.nom || "Joueur", perso: m.perso || "koadra" };
      // Chacun reçoit le profil de l'autre ; l'hôte apparaît au point 0, l'invité au point 1
      envoyer(partie.hote, { t: "adversaire", ...ws.profil, place: 0 });
      envoyer(ws, { t: "adversaire", ...partie.hote.profil, place: 1 });
    } else if (ws.code) {
      // Tout le reste (position, tirs, touches, morts...) part chez l'adversaire
      const partie = parties.get(ws.code);
      if (!partie) return;
      const autre = partie.hote === ws ? partie.invite : partie.hote;
      if (autre && autre.readyState === autre.OPEN) autre.send(donnees.toString());
    }
  });

  ws.on("close", () => {
    const partie = ws.code && parties.get(ws.code);
    if (!partie) return;
    const autre = partie.hote === ws ? partie.invite : partie.hote;
    envoyer(autre, { t: "parti" });
    parties.delete(ws.code);
    if (autre) autre.code = null;
  });
});

// Connexions mortes (téléphone sorti du réseau) : on les ferme
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.vivant) return ws.terminate();
    ws.vivant = false;
    ws.ping();
  });
}, 20000);

serveurHttp.listen(PORT, () => console.log(`Relais duel prêt sur le port ${PORT}`));
