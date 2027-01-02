// Relais du mode duel de RamBa.
// Un joueur crée une partie (il reçoit un code de 4 lettres), l'autre la rejoint avec ce code.
// Le serveur ne fait confiance à personne : chaque message est vérifié, borné et reconstruit
// avant de partir chez l'adversaire. En cas de doute on borne ou on ignore, on n'expulse pas
// (un téléphone sur un mauvais réseau envoie ses messages par paquets : ce n'est pas un tricheur).
const http = require("http");
const { randomInt } = require("crypto");
const { WebSocketServer } = require("ws");

const reglage = (nom, defaut) => {
  const n = Number(process.env[nom]);
  return Number.isFinite(n) && n > 0 ? n : defaut;
};
const PORT = process.env.PORT || 8090;
const MAX_CONNEXIONS = reglage("MAX_CONNEXIONS", 500);
// Large exprès : en Côte d'Ivoire, beaucoup de joueurs sortent par la même adresse (opérateurs mobiles)
const MAX_PAR_IP = reglage("MAX_PAR_IP", 60);
const ESSAIS_PAR_IP = reglage("ESSAIS_PAR_IP", 60); // codes faux d'affilée, puis un par seconde
const CREATIONS_PAR_IP = reglage("CREATIONS_PAR_IP", 40); // puis une toutes les 2 s
const SANS_PARTIE_MS = reglage("SANS_PARTIE_MS", 60_000); // connecté sans rien demander
const APRES_PARTIE_MS = reglage("APRES_PARTIE_MS", 300_000); // resté sur l'écran de fin
const ATTENTES_PAR_IP = reglage("ATTENTES_PAR_IP", 15); // parties créées qui attendent encore quelqu'un
const ATTENTE_MS = reglage("ATTENTE_MS", 15 * 60_000); // code créé, personne ne vient
const ATTENTE_PLEIN_MS = reglage("ATTENTE_PLEIN_MS", 3 * 60_000); // la même, quand le serveur est presque plein
const PARTIE_MUETTE_MS = reglage("PARTIE_MUETTE_MS", 180_000); // plus aucune position reçue
const PARTIE_MAX_MS = reglage("PARTIE_MAX_MS", 2 * 3600_000);
// Derrière un proxy (Render définit RENDER), l'adresse du joueur est dans un en-tête ; sinon on ne le lit pas
const DERRIERE_PROXY = !!(process.env.RENDER || process.env.PROXY);

const VICTOIRE = 5; // comme duel_arene.gd
const TAILLE_MAX = 2048; // le plus long message du jeu fait environ 200 octets

// ---------- Armes (recopiées de scripts/arsenal.gd : à tenir à jour ensemble) ----------
// [degats, plombs, cadence]
const ARMES = {
  ak: [26, 1, 0.1], pm: [18, 1, 0.067], pompe: [13, 8, 0.42], dmr: [58, 1, 0.36], carabine: [22, 1, 0.08],
  pmc: [23, 1, 0.085], bullpup: [21, 1, 0.075], pms: [18, 1, 0.075], assaut762: [36, 1, 0.125], mitr: [21, 1, 0.07],
  auto12: [10, 8, 0.2], verrou: [92, 1, 1.15], mitl: [32, 1, 0.095], anti: [150, 1, 0.9],
};
const MUNITIONS_MAX = 1.35; // balles perforantes
const POING = { corps: 70 * MUNITIONS_MAX, tete: 100, cadence: 0.055 }; // revolver / automatique 9
const CHANGEMENT_ARME = 0.22; // changer d'arme ramène l'attente entre deux tirs à 0,22 s (joueur.gd)
const PLAFONDS = Object.fromEntries(
  Object.entries(ARMES).map(([id, [degats, plombs, cadence]]) => {
    const corps = degats * plombs * MUNITIONS_MAX;
    const tete = Math.max(corps * 2.5, id === "ak" || id === "dmr" ? 100 : 60); // comme adversaire.gd
    return [id, { corps, tete, cadence }];
  })
);

// Personnages connus de toutes les versions du jeu (à compléter quand on en ajoute un)
const PERSOS = new Set(["lockerman_hd", "lockerman_combat_hd", "koadra", "garde",
  "zito", "awa", "seka", "adjoua", "koffi", "fofana",
  "lockerman", "lockerman_combat", "lockerman_mh_chauffeur", "lockerman_mh_combat"]);

// Les jeux d'avant le 25/12/2026 n'annoncent pas de version ("v"). Les plus vieux (0.6.1, 0.6.2) chargent
// le personnage reçu sans le vérifier : on ne leur parle que de ceux qu'ils connaissent, sans tenue.
const VERSION_TENUES = 2;
const PERSOS_RECENTS = new Set(["zito", "awa", "seka", "adjoua", "koffi", "fofana"]);
// Ce que LockerMan porte (scripts/arsenal.gd, TENUES et ACCESSOIRES) : seulement pour l'apparence
const TENUES = new Set(["costume", "jean", "rue", "guerrier_korhogo", "guerrier_baoule"]);
const ACCESSOIRES = new Set(["aucun", "sacoche", "etole", "bonnet", "cartouchiere", "etuis", "chasseur"]);

const VITESSE_MAX = 14; // m/s ; le jeu ne dépasse pas 11,7 m/s à pied
const AVANCE_MAX = 16; // m rattrapés d'un coup
// Tous les terrains tiennent dans 36 m autour du centre, de -1,5 à 8 m de haut : personne ne vole ni ne tire du dehors.
// Un terrain plus grand ou plus haut dans duel_cartes.gd : agrandir ici aussi
const BORD = 45;
const BAS = -6;
const HAUT = 14;
// Le compte à rebours après l'arrivée en véhicule (duel_arene.gd, 3 x 0,9 s) : aucun coup n'y compte
const VERSION_VEHICULES = 3;
const REBOURS_MS = 2500;
const RETOUR_MUET_MS = 15_000; // réapparu sans jamais redonner sa position : personne ne pourrait plus le toucher
const SILENCE_MAX_MS = 1500; // le jeu envoie sa position 15 fois par seconde, toujours avant ses tirs

// ---------- Outils ----------

const maintenant = () => performance.now();

// Seau de jetons : `taille` d'avance, rempli de `debit` par seconde
class Seau {
  constructor(taille, debit) {
    Object.assign(this, { taille, debit, reste: taille, t: maintenant() });
  }
  remplir() {
    const t = maintenant();
    this.reste = Math.min(this.taille, this.reste + ((t - this.t) / 1000) * this.debit);
    this.t = t;
    return this.reste;
  }
  prendre(n = 1) {
    if (this.remplir() < n) return false;
    this.reste -= n;
    return true;
  }
}

const estObjet = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
const borner = (x, min, max) => Math.min(max, Math.max(min, x));
const arrondi = (x) => Math.round(x * 100) / 100;
const nombre = (x, defaut = 0) => (typeof x === "number" && Number.isFinite(x) ? x : defaut);
const vecteur = (x) => (Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === "number" && Number.isFinite(n)) ? x : null);

function nomPropre(x) {
  if (typeof x !== "string") return "Joueur";
  const n = x
    .slice(0, 200)
    .normalize("NFC")
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "") // caractères de contrôle, invisibles, sens d'écriture inversé
    .replace(/(\p{M})\p{M}+/gu, "$1") // accents empilés
    .replace(/\s+/gu, " ")
    .trim();
  return Array.from(n).slice(0, 16).join("").trim() || "Joueur";
}

const persoPropre = (x, defaut) => (typeof x === "string" && PERSOS.has(x) ? x : defaut);
const parmi = (liste, x, defaut) => (typeof x === "string" && liste.has(x) ? x : defaut);

function profilPropre(m, defaut) {
  return {
    nom: nomPropre(m.nom),
    perso: persoPropre(m.perso, defaut),
    defaut, // montré aux anciens jeux à la place d'un personnage qu'ils n'ont pas
    version: Number.isInteger(m.v) ? borner(m.v, 1, 99) : 1,
    tenue: parmi(TENUES, m.tenue, "costume"),
    accessoire: parmi(ACCESSOIRES, m.accessoire, "aucun"),
    plaques: m.plaques === true, // gilet à plaques visible par-dessus la tenue
    lunettes: m.lunettes === true, // ses lunettes noires, avec ou sans autre accessoire
    // Le véhicule de son arrivée. Le jeu qui le reçoit le compare à sa propre liste (vehicules.gd). Vide : ancien jeu
    vehicule: typeof m.vehicule === "string" && /^[a-z0-9_]{1,24}$/.test(m.vehicule) ? m.vehicule : "",
  };
}

function profilPour(lecteur, p) {
  if (lecteur.version < VERSION_TENUES) return { nom: p.nom, perso: PERSOS_RECENTS.has(p.perso) ? p.defaut : p.perso };
  // v : la version de son jeu. Les deux jeux prennent les nouveaux terrains seulement si chacun les a.
  const vu = { nom: p.nom, perso: p.perso, v: p.version };
  if (p.perso === "lockerman_hd") Object.assign(vu, { tenue: p.tenue, accessoire: p.accessoire, plaques: p.plaques });
  if (p.lunettes && p.perso.startsWith("lockerman")) vu.lunettes = true;
  if (p.vehicule) vu.vehicule = p.vehicule;
  return vu;
}

function adresseDe(req) {
  let ip = req.socket.remoteAddress || "?";
  if (DERRIERE_PROXY) {
    // cf-connecting-ip est réécrit par le proxy. À défaut, le premier maillon de x-forwarded-for : un
    // tricheur peut le falsifier (il n'échappe alors qu'aux limites par adresse, pas aux globales),
    // alors que prendre le dernier mettrait tous les joueurs dans le même sac.
    const annonce = req.headers["cf-connecting-ip"] || String(req.headers["x-forwarded-for"] || "").split(",")[0];
    if (annonce) ip = String(annonce).trim().slice(0, 45);
  }
  ip = ip.replace(/^::ffff:/i, "").toLowerCase();
  return ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip; // IPv6 : un abonné a tout un /64
}

// ---------- État ----------

const parties = new Map(); // code -> { hote, invite, debut, carteDite, finie }
const adresses = new Map(); // ip -> { connexions, essais, creations }

function fichePour(ip) {
  let f = adresses.get(ip);
  if (!f) adresses.set(ip, (f = { connexions: 0, essais: new Seau(ESSAIS_PAR_IP, 1), creations: new Seau(CREATIONS_PAR_IP, 1 / 2) }));
  return f;
}

const serveurHttp = http.createServer({ headersTimeout: 10_000, requestTimeout: 15_000, maxHeaderSize: 8192 }, (req, res) => {
  // Page de contrôle (et réveil du serveur gratuit)
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Connection: "close" });
    return res.end();
  }
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
  res.end(`RamBa ! · relais duel · ${parties.size} partie(s) en cours\n`);
});
serveurHttp.maxConnections = MAX_CONNEXIONS * 2;
serveurHttp.on("clientError", (_e, prise) => prise.destroy());

const wss = new WebSocketServer({
  server: serveurHttp,
  maxPayload: TAILLE_MAX,
  maxFragments: 16,
  maxBufferedChunks: 1024,
  perMessageDeflate: false,
  verifyClient: ({ req }, repondre) => {
    // Seuls les navigateurs envoient « Origin » : une page web ne doit pas se servir du relais avec ses visiteurs
    // (une version du jeu dans le navigateur devrait être autorisée ici)
    if (req.headers.origin) return repondre(false, 403, "Refusé");
    if (wss.clients.size >= MAX_CONNEXIONS) return repondre(false, 503, "Serveur plein");
    if ((adresses.get(adresseDe(req))?.connexions || 0) >= MAX_PAR_IP) return repondre(false, 429, "Trop de connexions");
    repondre(true);
  },
});
wss.on("error", (e) => console.error("Serveur WebSocket :", e.message));

function nouveauCode() {
  const lettres = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // sans I ni O (confusion avec 1 et 0)
  let code;
  do {
    code = Array.from({ length: 4 }, () => lettres[randomInt(lettres.length)]).join("");
  } while (parties.has(code));
  return code;
}

function envoyer(ws, objet, important = true) {
  if (!ws || ws.readyState !== ws.OPEN) return;
  // Un joueur qui ne lit plus ne doit pas remplir la mémoire : positions et tirs sautés, puis coupure
  if (ws.bufferedAmount > 1_000_000) return ws.terminate();
  if (!important && ws.bufferedAmount > 64_000) return;
  ws.send(JSON.stringify(objet));
}

const erreur = (ws, msg) => envoyer(ws, { t: "erreur", msg });
const autreDe = (partie, ws) => (partie.hote === ws ? partie.invite : partie.hote);

function joueurNeuf() {
  return {
    score: 0,
    etat: "vivant", // "vivant", "mort", "retour" (réapparition reçue trop tôt, retardée)
    mortA: 0,
    position: null, // dernière position transmise
    revenuA: 0, // date de la dernière réapparition
    entre: false, // a envoyé sa première position de la partie
    armes: new Seau(3, 0.5), // changements d'arme principale (l'autre jeu reconstruit le modèle à chaque fois)
    etatA: 0, // date de la dernière position reçue
    arme: "ak", // 0.6.1 n'envoie pas "w" : elle n'a que l'AK
    poingVu: 30, // positions reçues depuis la dernière fois avec l'arme de poing en main
    metres: { reste: AVANCE_MAX, t: maintenant() },
    credit: new Seau(3, 1), // secondes de tir : trois d'avance pour les réseaux qui hoquettent
    tirs: new Seau(60, 22),
    etats: new Seau(200, 30),
    coupA: -1e9, // dernier coup reçu
    du: null, // aurait dû tomber : { t, etats }
    absorbe: 0, // une mort en retard, déjà comptée d'office, sera ignorée jusqu'à cette date
    ...vieNeuve(),
  };
}

// Vie du joueur le mieux protégé possible (tenue de démineur + plaques, casque intégral, trousse)
const vieNeuve = () => ({ vie: 100, armure: 145 });

function quitterPartie(ws) {
  const partie = ws.code && parties.get(ws.code);
  ws.code = null;
  ws.libreDepuis = maintenant();
  if (!partie || (partie.hote !== ws && partie.invite !== ws)) return;
  const autre = autreDe(partie, ws);
  parties.delete(partie.code);
  if (autre) {
    envoyer(autre, { t: "parti" });
    autre.code = null;
    autre.aJoue = true;
    autre.libreDepuis = maintenant();
  }
}

// ---------- Avant la partie ----------

function creer(ws, m) {
  const ancienne = ws.code && parties.get(ws.code);
  if (ancienne && ancienne.invite) return; // déjà en plein duel
  if (!ws.fiche.creations.prendre()) return erreur(ws, "Trop de parties créées. Attends un instant.");
  quitterPartie(ws); // une seule partie en attente par joueur
  let attentes = 0;
  for (const p of parties.values()) if (!p.invite && p.hote.fiche === ws.fiche) attentes++;
  if (attentes >= ATTENTES_PAR_IP) return erreur(ws, "Trop de parties en attente. Réessaie dans quelques minutes.");
  const code = nouveauCode();
  parties.set(code, { code, hote: ws, invite: null, debut: maintenant(), carteDite: false, finie: false, ouvre: Infinity });
  ws.code = code;
  ws.profil = profilPropre(m, "lockerman_hd");
  envoyer(ws, { t: "code", code });
}

function codeRate(ws, msg) {
  ws.fiche.essais.prendre();
  erreur(ws, msg);
  if (++ws.rates > 10) expulser(ws, "Trop d'essais"); // le jeu rouvre une connexion à chaque essai
}

function rejoindre(ws, m) {
  const mienne = ws.code && parties.get(ws.code);
  if (mienne && mienne.invite) return;
  if (ws.fiche.essais.remplir() < 1) return erreur(ws, "Trop d'essais. Attends un instant.");
  const code = typeof m.code === "string" ? m.code.slice(0, 16).toUpperCase().trim() : "";
  const partie = parties.get(code);
  if (!partie || partie === mienne || partie.hote.readyState !== ws.OPEN) {
    return codeRate(ws, "Aucune partie avec ce code.");
  }
  if (partie.invite) {
    return codeRate(ws, "Cette partie est déjà complète.");
  }
  quitterPartie(ws);
  partie.invite = ws;
  partie.debut = maintenant();
  ws.code = code;
  ws.profil = profilPropre(m, "koadra");
  partie.hote.joueur = joueurNeuf();
  ws.joueur = joueurNeuf();
  // Chacun reçoit le profil de l'autre ; l'hôte apparaît au point 0, l'invité au point 1
  envoyer(partie.hote, { t: "adversaire", ...profilPour(partie.hote.profil, ws.profil), place: 0 });
  envoyer(ws, { t: "adversaire", ...profilPour(ws.profil, partie.hote.profil), place: 1 });
}

// ---------- Pendant la partie ----------

function deplacer(j, p) {
  // La position transmise suit la position annoncée sans dépasser la vitesse maximale : une
  // téléportation devient une course. Après un silence du réseau, l'avance gagnée s'use en 2 s,
  // le temps de rejouer les positions arrivées en paquet.
  const t = maintenant();
  const dt = (t - j.metres.t) / 1000;
  const m = j.metres;
  m.t = t;
  if (m.reste > AVANCE_MAX) m.reste = AVANCE_MAX + (m.reste - AVANCE_MAX) * Math.exp(-dt * 1.5);
  if (m.reste < AVANCE_MAX || dt > 1) m.reste += dt * VITESSE_MAX;
  const cible = [borner(p[0], -BORD, BORD), borner(p[1], BAS, HAUT), borner(p[2], -BORD, BORD)];
  if (j.position) {
    const ecart = cible.map((c, i) => c - j.position[i]);
    const d = Math.hypot(...ecart);
    const permis = Math.max(0, Math.min(d, m.reste));
    m.reste -= permis;
    if (d > permis) for (let i = 0; i < 3; i++) cible[i] = j.position[i] + (ecart[i] * permis) / d;
  }
  j.position = cible;
  return cible.map(arrondi);
}

function recevoirEtat(partie, ws, autre, m) {
  const j = ws.joueur;
  const p = vecteur(m.p);
  if (!p) return faute(ws);
  if (!j.etats.prendre()) return;
  j.etatA = maintenant();
  if (!j.entre) {
    j.entre = true;
    if (autre.joueur.entre) {
      const arrivee = [ws, autre].every((x) => x.profil.vehicule && x.profil.version >= VERSION_VEHICULES);
      partie.ouvre = j.etatA + (arrivee ? REBOURS_MS : 0);
    }
  }
  if (j.du) j.du.etats++;
  if (typeof m.w === "string" && m.w !== j.arme && Object.hasOwn(ARMES, m.w) && j.armes.prendre()) j.arme = m.w;
  j.poingVu = m.f === true ? j.poingVu + 1 : 0;
  const v = vecteur(m.v) || [0, 0, 0];
  const sol = Math.hypot(v[0], v[2]);
  const k = sol > VITESSE_MAX ? VITESSE_MAX / sol : 1;
  const propre = {
    t: "etat",
    p: deplacer(j, p),
    r: arrondi(nombre(m.r) % (2 * Math.PI)),
    v: [arrondi(v[0] * k), arrondi(borner(v[1], -40, 15)), arrondi(v[2] * k)],
    a: m.a === true,
    f: m.f === true,
    c: m.c === true,
    s: m.s !== false,
  };
  if (m.w !== undefined) propre.w = j.arme;
  envoyer(autre, propre, false);
}

function recevoirTouche(partie, ws, autre, m) {
  const j = ws.joueur;
  const lui = autre.joueur;
  let degats = nombre(m.degats, -1);
  if (degats <= 0) return faute(ws);
  // Un mort ne tire pas, on ne touche ni un mort ni quelqu'un qui n'est pas encore dans l'arène
  if (j.etat !== "vivant" || lui.etat !== "vivant" || !j.position || !lui.position) return;
  // Ni pendant le compte à rebours, ni en cachant sa position
  const t = maintenant();
  if (t < partie.ouvre || t - j.etatA > SILENCE_MAX_MS) return;
  const tete = m.tete === true;
  const arme = PLAFONDS[j.arme];
  const zone = tete ? "tete" : "corps";
  // L'arme de poing compte si elle était en main dans les deux dernières secondes
  const poing = j.poingVu < 30;
  const cadence = Math.min(arme.cadence, poing ? POING.cadence : 9, CHANGEMENT_ARME);
  if (!j.credit.prendre(cadence * 0.85)) return;
  degats = Math.min(degats, Math.max(arme[zone], poing ? POING[zone] : 0));
  encaisser(lui, degats);
  envoyer(autre, { t: "touche", degats, tete });
}

function encaisser(j, degats) {
  // On suit la vie du joueur le mieux protégé possible : si même lui serait tombé, il doit annoncer sa mort
  const t = maintenant();
  const repos = (t - j.coupA) / 1000 - 2;
  if (repos > 0) j.vie = Math.min(100, j.vie + repos * 24);
  j.coupA = t;
  degats *= 0.82;
  const pris = Math.min(j.armure, degats * 0.75);
  j.armure -= pris;
  j.vie -= degats - pris;
  if (j.vie <= -50 && !j.du) j.du = { t, etats: 0 };
}

function recevoirMort(partie, ws, autre) {
  const j = ws.joueur;
  const t = maintenant();
  if (t < j.absorbe) {
    j.absorbe = 0; // sa mort avait déjà été comptée d'office
    return;
  }
  // On ne meurt que des balles de l'autre, et une seule fois par vie
  if (j.etat !== "vivant" || t - j.coupA > 60_000) return;
  tuer(partie, ws, autre);
}

function tuer(partie, ws, autre) {
  const j = ws.joueur;
  Object.assign(j, { etat: "mort", mortA: maintenant(), du: null });
  autre.joueur.score++;
  if (autre.joueur.score >= VICTOIRE) partie.finie = true;
  envoyer(autre, { t: "mort" });
}

function recevoirReapparu(partie, ws) {
  const j = ws.joueur;
  if (j.etat !== "mort") return;
  // Le jeu attend 3 s ; si le réseau a tassé les messages (ou s'il triche), on retient un peu l'annonce
  const reste = 2000 - (maintenant() - j.mortA);
  if (reste <= 0) return revivre(partie, ws);
  j.etat = "retour";
  setTimeout(() => {
    if (parties.get(partie.code) === partie && j.etat === "retour") revivre(partie, ws);
  }, reste);
}

function revivre(partie, ws) {
  const j = ws.joueur;
  Object.assign(j, vieNeuve(), { etat: "vivant", du: null, position: null, revenuA: maintenant() });
  envoyer(autreDe(partie, ws), { t: "reapparu" });
}

function recevoirCarte(partie, ws, autre, m) {
  // Seul l'hôte choisit le terrain, une seule fois ; un nom inconnu donne le chantier dans tous les jeux
  if (ws !== partie.hote || partie.carteDite) return;
  partie.carteDite = true;
  const id = typeof m.id === "string" && /^[a-z0-9_]{1,24}$/.test(m.id) ? m.id : "chantier";
  envoyer(autre, { t: "carte", id, nuit: m.nuit === true });
}

function faute(ws) {
  // Messages que le jeu n'envoie jamais : au bout de 100, ce n'est pas le jeu
  if (++ws.fautes > 100) expulser(ws, "Messages invalides");
}

function expulser(ws, raison) {
  ws.close(1008, raison);
  setTimeout(() => ws.terminate(), 1000); // sans attendre qu'il veuille bien raccrocher
}

function recevoir(ws, donnees, binaire) {
  if (ws.readyState !== ws.OPEN) return;
  // Le jeu envoie au plus 55 messages par seconde ; 1500 d'avance couvrent une longue coupure
  if (!ws.debit.prendre()) return expulser(ws, "Trop de messages");
  let m;
  try {
    m = binaire ? null : JSON.parse(donnees.toString());
  } catch {
    m = null;
  }
  if (!estObjet(m)) return faute(ws);
  if (m.t === "creer") return creer(ws, m);
  if (m.t === "rejoindre") return rejoindre(ws, m);
  if (m.t === "quitter") return quitterPartie(ws); // l'autre le sait tout de suite, sans attendre la fin de la connexion
  const partie = ws.code && parties.get(ws.code);
  if (!partie || !partie.invite) return; // l'autre vient de partir : les derniers messages se perdent
  if (partie.finie && m.t !== "etat") return; // le duel est gagné : plus de tirs, de touches ni de morts
  const autre = autreDe(partie, ws);
  switch (m.t) {
    case "etat":
      return recevoirEtat(partie, ws, autre, m);
    case "tir":
      if (ws.joueur.etat === "vivant" && ws.joueur.tirs.prendre()) envoyer(autre, { t: "tir" }, false);
      return;
    case "touche":
      return recevoirTouche(partie, ws, autre, m);
    case "mort":
      return recevoirMort(partie, ws, autre);
    case "reapparu":
      return recevoirReapparu(partie, ws);
    case "carte":
      return recevoirCarte(partie, ws, autre, m);
    default:
      faute(ws); // dont les faux messages du serveur : "code", "adversaire", "parti", "erreur"
  }
}

wss.on("connection", (ws, req) => {
  ws.ip = adresseDe(req);
  ws.fiche = fichePour(ws.ip);
  ws.fiche.connexions++;
  ws.manques = 0;
  ws.fautes = 0;
  ws.rates = 0;
  ws.code = null;
  ws.aJoue = false;
  ws.libreDepuis = maintenant();
  ws.debit = new Seau(1500, 120);
  ws.on("pong", () => (ws.manques = 0));
  ws.on("error", () => ws.terminate()); // trame invalide ou trop grosse : sans ceci, tout le serveur tombe
  ws.on("message", (donnees, binaire) => {
    ws.manques = 0;
    try {
      recevoir(ws, donnees, binaire);
    } catch (e) {
      console.error("Message ignoré :", e);
    }
  });
  ws.on("close", () => {
    ws.fiche.connexions--;
    quitterPartie(ws);
  });
});

// ---------- Surveillance ----------

function surveillerJoueur(partie, ws) {
  const j = ws.joueur;
  const t = maintenant();
  if (j.etat === "vivant" && !j.position && j.revenuA && t - j.revenuA > RETOUR_MUET_MS) {
    quitterPartie(ws); // il perd la partie : l'autre n'a plus à l'attendre
    return ws.close(1000, "Absent");
  }
  if (j.du) {
    // Il aurait dû tomber et continue de jouer (ou se tait) : sa mort est comptée d'office.
    // Si elle n'était qu'en retard, elle sera absorbée à son arrivée.
    const attente = t - j.du.t;
    if ((attente > 4000 && j.du.etats >= 60) || attente > 10_000) {
      j.absorbe = t + 20_000;
      tuer(partie, ws, autreDe(partie, ws));
    }
  } else if (j.etat === "mort" && t - j.mortA > (j.absorbe > t ? 3000 : 8000) && t - j.etatA < 1000) {
    revivre(partie, ws); // il joue sans avoir annoncé son retour : il redevient une cible
  }
}

setInterval(() => {
  const t = maintenant();
  const attenteMax = wss.clients.size > MAX_CONNEXIONS * 0.8 ? Math.min(ATTENTE_MS, ATTENTE_PLEIN_MS) : ATTENTE_MS;
  for (const partie of [...parties.values()]) {
    const { hote, invite } = partie;
    if (!invite) {
      if (t - partie.debut > attenteMax) {
        erreur(hote, "Personne n'est venu : le code a expiré. Crée une nouvelle partie.");
        quitterPartie(hote);
      }
      continue;
    }
    if (!partie.finie) {
      surveillerJoueur(partie, hote);
      if (!partie.finie && parties.get(partie.code) === partie) surveillerJoueur(partie, invite);
    }
    if (parties.get(partie.code) !== partie) continue; // elle vient de s'arrêter
    const dernier = Math.max(partie.debut, hote.joueur.etatA, invite.joueur.etatA);
    if (t - dernier > PARTIE_MUETTE_MS || t - partie.debut > PARTIE_MAX_MS) {
      hote.close(1000, "Partie terminée");
      invite.close(1000, "Partie terminée");
    }
  }
  for (const ws of wss.clients) {
    if (!ws.code && t - ws.libreDepuis > (ws.aJoue ? APRES_PARTIE_MS : SANS_PARTIE_MS)) ws.close(1000, "Inactif");
  }
}, 500);

// Connexions mortes (téléphone sorti du réseau) : on les ferme ; adresses oubliées une fois leurs seaux pleins
setInterval(() => {
  for (const ws of wss.clients) {
    // En duel, 30 à 40 s sans réponse. En attente, plus d'une minute : il est peut-être en train d'envoyer son code
    if (++ws.manques > (parties.get(ws.code)?.invite ? 3 : 7)) ws.terminate();
    else if (ws.readyState === ws.OPEN) ws.ping();
  }
  for (const [ip, f] of adresses) {
    if (f.connexions <= 0 && f.essais.remplir() >= f.essais.taille && f.creations.remplir() >= f.creations.taille) adresses.delete(ip);
  }
}, 10_000);

process.on("SIGTERM", () => {
  // Redémarrage de l'hébergeur : on prévient les joueurs
  for (const ws of wss.clients) ws.close(1001, "Redémarrage");
  serveurHttp.close();
  setTimeout(() => process.exit(0), 1000);
});

serveurHttp.listen(PORT, () => console.log(`Relais duel prêt sur le port ${PORT}`));
