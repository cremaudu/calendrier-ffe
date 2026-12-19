// Relais du calendrier (Cloudflare Worker calendrier-ffe) : tournois annoncés (cadences de config.js) sur echecs.asso.fr
// dans les ligues de public/config.js, avec le détail de leur fiche.
// Le site FFE met ~30 s par page : tout est préparé par la tâche planifiée et servi depuis KV, jamais lu à la demande.
// Lecture seule : aucune page authentifiée, aucune écriture vers la FFE.
import { decode, cells, champsForm } from './ffe.js';

const FFE = 'https://www.echecs.asso.fr/';
const UA = 'Mozilla/5.0 (calendrier FFE relais)';
// Annonces de toute la France par cadence (Tournois.aspx, liste « Cadence » et bouton OK) : tournois à venir, 40 par page.
// Codes de config.js (cadences) → numéro de la liste FFE (Level)
export const CADENCES = { Lent: 1, UneHeure: 2, Rapide: 3, Blitz: 4 };
const pListe = (cad) => 'ListeTournois.aspx?Action=ANNONCE&Level=' + CADENCES[cad];
const pFiche = (ref) => 'FicheTournoi.aspx?Ref=' + ref;

// Départements des ligues métropolitaines (régions de 2016), écrits comme dans la liste FFE.
// La FFE ne filtre pas ses annonces par ligue : le tri se fait ici, sur la colonne département.
export const LIGUES = {
  ARA: ['Auvergne-Rhône-Alpes', '01 03 07 15 26 38 42 43 63 69 73 74'],
  BFC: ['Bourgogne-Franche-Comté', '21 25 39 58 70 71 89 90'],
  BRE: ['Bretagne', '22 29 35 56'],
  CRS: ['Corse', '2A 2B'],
  CVL: ['Centre-Val de Loire', '18 28 36 37 41 45'],
  EST: ['Grand Est', '08 10 51 52 54 55 57 67 68 88'],
  HDF: ['Hauts-de-France', '02 59 60 62 80'],
  IDF: ['Île-de-France', '75 77 78 91 92 93 94 95'],
  NAQ: ['Nouvelle-Aquitaine', '16 17 19 23 24 33 40 47 64 79 86 87'],
  NOR: ['Normandie', '14 27 50 61 76'],
  OCC: ['Occitanie', '09 11 12 30 31 32 34 46 48 65 66 81 82'],
  PAC: ["Provence-Alpes-Côte d'Azur", '04 05 06 13 83 84'],
  PDL: ['Pays de la Loire', '44 49 53 72 85'],
};

// Ligue de chaque département métropolitain (tournois hors des ligues de config.js)
const LIGUE_DEP = Object.fromEntries(Object.entries(LIGUES).flatMap(([code, [, deps]]) => deps.split(' ').map((d) => [d, code])));

const MOIS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const sansAccent = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// « 21 », « novembre », « 2026 » → « 2026-11-21 » ('' si illisible)
const dateIso = (j, mois, annee) => {
  const m = MOIS.indexOf(sansAccent(mois ?? '')) + 1;
  return m && +j && annee ? `${annee}-${String(m).padStart(2, '0')}-${String(+j).padStart(2, '0')}` : '';
};
// Texte libre (annonce) : garde les retours à la ligne
const texte = (s) => s.split(/<br\s*\/?>|<\/p>|<\/div>/i).map(decode).join('\n').replace(/\n{3,}/g, '\n\n').trim();

// Une page de la liste des annonces. Les lignes « mois année » (RowRupture) donnent l'année des dates « 21 nov. ».
export function parseListe(html) {
  const tournois = [];
  let mois = [];
  for (const m of html.matchAll(/<tr id="[^"]*RowRupture"[^>]*>([\s\S]*?)<\/tr>|<tr class=liste_(?:clair|fonce)>([\s\S]*?)<\/tr>/g)) {
    if (m[1] != null) { mois = decode(m[1]).split(' '); continue; }
    const raw = cells(m[2]), c = raw.map(decode);
    const ref = +(raw[3]?.match(/FicheTournoi\.aspx\?Ref=(\d+)/)?.[1] ?? 0);
    if (ref) tournois.push({ ref, ville: c[1], dep: c[2], nom: c[3], debut: dateIso(c[4].match(/\d+/)?.[0], mois[0], mois[1]) });
  }
  // Flèche « page suivante » du bas de page : absente sur la dernière page
  return { tournois, suite: /PagerFooter','d'/.test(html) };
}

// Fiche d'un tournoi : dates, puis chaque ligne « libellé : valeur » dans l'ordre de la page (cadence, rondes, prix…)
export function parseFiche(html) {
  const span = (id) => html.match(new RegExp(`<span id="ctl00_ContentPlaceHolderMain_Label${id}"[^>]*>([\\s\\S]*?)</span>`))?.[1] ?? '';
  if (!html.includes('ContentPlaceHolderMain_LabelNom')) throw new Error('fiche illisible');
  const dates = decode(span('Dates'));
  const jours = [...dates.matchAll(/(\d{1,2}) (\p{L}+) (\d{4})/gu)].map((m) => dateIso(m[1], m[2], m[3])).filter(Boolean);
  const infos = [], champ = {};
  let annonce = '', liens = [];
  for (const m of html.matchAll(/<tr id="ctl00_ContentPlaceHolderMain_Row(\w+)"[^>]*>([\s\S]*?)<\/tr>/g)) {
    const c = cells(m[2]);
    if (c.length !== 2) continue; // lignes sur deux colonnes seulement (pas les liens de résultats)
    if (m[1] === 'Annonce') {
      annonce = texte(c[1]);
      // Liens de l'annonce : [texte, adresse], pour les rendre cliquables à leur place dans le texte
      const vus = new Map();
      for (const l of c[1].matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
        const u = new URL(decode(l[1]), FFE).href;
        if (/^https?:/.test(u) && !vus.has(u)) vus.set(u, [decode(l[2]), u]);
      }
      liens = [...vus.values()];
      continue;
    }
    const valeur = decode(c[1]);
    if (!valeur) continue;
    champ[m[1]] = valeur;
    // Certaines lignes sont un lien (règlement, annonce de l'organisateur en PDF) : adresse relative au site FFE
    const lien = c[1].match(/<a\b[^>]*href="([^"]+)"/i)?.[1];
    infos.push([decode(c[0]).replace(/\s*:$/, ''), valeur, ...(lien ? [new URL(decode(lien), FFE).href] : [])]);
  }
  return {
    dates, debut: jours[0] ?? '', fin: jours.at(-1) ?? '',
    cadence: champ.Cadence ?? '', rondes: champ.NbrRondes ?? '',
    infos, annonce, liens,
  };
}

// En-tête d'une fiche, pour un tournoi ajouté à la main (absent des listes lues) : nom, lieu (« 35 - REDON »)
// et cadence, d'après le temps par joueur pour 60 coups (règle FIDE : blitz jusqu'à 10 min, rapide sous 60 min, sinon lente).
// Le classement Elo déclaré par l'organisateur (« Elo Rapide ») n'est pas fiable : il ne sert que si la cadence est illisible.
export function enteteFiche(html, f) {
  const span = (id) => decode(html.match(new RegExp(`<span id="ctl00_ContentPlaceHolderMain_Label${id}"[^>]*>([\\s\\S]*?)</span>`))?.[1] ?? '');
  const [, dep = '', ville = ''] = span('Lieu').match(/^(\w{2,3})\s*-\s*(.*)$/) ?? [];
  const m = f.cadence.match(/^(?:(\d+)h)?\s*(?:(\d+)')?\s*(?:\+\s*\[(\d+)'')?/) ?? [];
  const minutes = 60 * +(m[1] ?? 0) + +(m[2] ?? 0) + +(m[3] ?? 0); // 60 coups : n secondes par coup = n minutes
  const cad = minutes ? (minutes <= 10 ? 'Blitz' : minutes < 60 ? 'Rapide' : '') : span('EloBlitz') ? 'Blitz' : span('EloRapide') ? 'Rapide' : '';
  return { nom: span('Nom'), ville, dep, ...(cad ? { cad } : {}) };
}

/* ---------- Résultats (tournois en cours) ----------
   Pages Papi du site FFE : Resultats.aspx?URL=Tournois/Id/<ref>/<ref>&Action=Cl (classement), 01, 02… (rondes).
   Sans résultats publiés : « Désolé, le fichier n'existe pas... » (pas de ligne papi_titre). */
const pResultats = (ref, action) => `Resultats.aspx?URL=Tournois/Id/${ref}/${ref}&Action=${action}`;
const pClub = (ref) => 'ListeJoueurs.aspx?Action=JOUEURCLUBREF&ClubRef=' + ref;
// Nom de joueur comparable entre pages (« BURESI-LANG Andréa » = « BURESI LANG Andrea »)
export const cle = (s) => sansAccent(String(s ?? '')).replace(/[^a-z]/g, '');

function papi(html) {
  const titre = html.match(/<tr class=papi_titre>([\s\S]*?)<\/tr>/)?.[1];
  if (titre == null) return null;
  return {
    ronde: +(decode(titre).match(/ronde (\d+)/i)?.[1] ?? 0),
    entetes: cells(html.match(/<tr class=papi_liste_t>([\s\S]*?)<\/tr>/)?.[1] ?? '').map(decode),
    lignes: [...html.matchAll(/<tr class=papi_liste_[fc]>([\s\S]*?)<\/tr>/g)].map((m) => cells(m[1]).map(decode)),
  };
}

// Classement : ronde jouée (« Classement après la ronde 2 »), colonnes utiles (sans drapeau, ligue ni club), toutes les lignes
export function parseClassement(html) {
  const p = papi(html);
  if (!p) return null;
  const garde = p.entetes.map((e, i) => (['', 'Fede', 'Ligue', 'Club'].includes(e) ? -1 : i)).filter((i) => i >= 0);
  const iNom = p.entetes.indexOf('Nom'), iClub = p.entetes.indexOf('Club');
  return {
    ronde: p.ronde, entetes: garde.map((i) => p.entetes[i]),
    lignes: p.lignes.map((c) => ({ nom: c[iNom] ?? '', club: c[iClub] ?? '', cols: garde.map((i) => c[i] ?? '') })),
  };
}

// Ronde : échiquier, blancs, Elo, résultat, noirs, Elo. Tableau vide : ronde pas encore appariée.
const joue = (r) => /[\d½FX]/.test(r); // X - X : partie nulle
export function parseRonde(html) {
  const parties = (papi(html)?.lignes ?? []).filter((c) => c.length >= 7)
    .map((c) => ({ e: c[0], b: c[2], eb: c[3], r: c[4], n: c[5], en: c[6] }));
  const n = parties.filter((p) => joue(p.r)).length;
  return { etat: !parties.length ? 'avenir' : n === parties.length ? 'jouee' : n ? 'encours' : 'appariee', parties };
}

// Joueurs du club dans un classement : par la colonne club (contenant clubNom) quand elle est remplie, sinon par
// leur nom (liste du club). Un joueur qui porte le nom d'un membre mais d'un autre club est un homonyme : noté
// dans homonymes, pour ne pas le prendre pour un joueur du club dans les rondes (qui n'ont pas de colonne club).
function classementClub(c, membres, clubNom) {
  const club = cle(clubNom);
  const duClub = (l) => (club && cle(l.club) ? cle(l.club).includes(club) : membres.has(cle(l.nom)));
  const lignes = c.lignes.filter(duClub);
  const noms = lignes.map((l) => cle(l.nom));
  const homonymes = [...new Set(c.lignes.filter((l) => !duClub(l) && membres.has(cle(l.nom))).map((l) => cle(l.nom)))].filter((x) => !noms.includes(x));
  return { ronde: c.ronde, participants: c.lignes.length, noms, homonymes, classement: { entetes: c.entetes, lignes: lignes.map((l) => l.cols) } };
}
// Retire des rondes déjà lues les homonymes repérés par le classement
function sansHomonymes(r) {
  const ex = new Set(r.homonymes ?? []);
  if (!ex.size) return;
  r.noms = r.noms.filter((x) => !ex.has(x));
  for (const ro of r.rondes ?? []) ro.parties = ro.parties
    .map((x) => ({ ...x, db: x.db && !ex.has(cle(x.b)), dn: x.dn && !ex.has(cle(x.n)) })).filter((x) => x.db || x.dn);
}
// Parties d'une ronde où joue un joueur du club (db / dn : blancs / noirs du club). Les noms trouvés s'ajoutent
// à r.noms : avant la 1re ronde, le classement est vide et les joueurs du club se repèrent dans les appariements.
function rondeClub(r, n, lue, membres, lu) {
  const ex = new Set(r.homonymes ?? []), du = (nom) => membres.has(cle(nom)) && !ex.has(cle(nom));
  const parties = lue.parties.map((x) => ({ ...x, db: du(x.b), dn: du(x.n) })).filter((x) => x.db || x.dn);
  r.rondes[n - 1] = { n, etat: lue.etat, parties, lu };
  for (const x of parties) for (const [d, nom] of [[x.db, x.b], [x.dn, x.n]]) if (d && !r.noms.includes(cle(nom))) r.noms.push(cle(nom));
}
const pRonde = (ref, n) => pResultats(ref, String(n).padStart(2, '0'));

// Liste des joueurs d'un club (40 par page ; la flèche « page suivante » manque sur la dernière)
export function parseClub(html) {
  const noms = [...html.matchAll(/<tr class=liste_(?:clair|fonce)>([\s\S]*?)<\/tr>/g)].map((m) => decode(cells(m[1])[1] ?? '')).filter(Boolean);
  return { noms, suite: /PagerHeader','d'/.test(html) };
}

async function lireFFE(path, body) {
  const r = await fetch(FFE + path, {
    method: body ? 'POST' : 'GET', body, signal: AbortSignal.timeout(90000),
    headers: { 'User-Agent': UA, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
  });
  if (!r.ok) throw new Error('FFE ' + r.status);
  const html = await r.text();
  // Pied de page, présent sur toutes les pages (les fiches de tournoi n'ont pas de formulaire aspnetForm)
  if (!html.includes('id="ctl00_divfooter"')) throw new Error('page FFE tronquée');
  return html;
}

// Configuration : valeurs de public/config.js (clés au nom unique, valeurs littérales simples), remplacées par celles
// enregistrées depuis la page /admin (clé KV config). Elles s'appliquent aussi à la page, par /api/config.js.
let baseMemo;
function base(env) {
  return (baseMemo ??= (async () => {
    const js = await (await env.ASSETS.fetch(new Request('https://assets/config.js'))).text();
    const chaine = (k) => js.match(new RegExp('^\\s*' + k + ':\\s*([\'"])(.*?)\\1', 'm'))?.[2];
    const bool = (k, d) => { const v = js.match(new RegExp('^\\s*' + k + ':\\s*(true|false)', 'm'))?.[1]; return v ? v === 'true' : d; };
    const liste = (k) => js.match(new RegExp('^\\s*' + k + ':\\s*\\[([^\\]]*)\\]', 'm'))?.[1].match(/\w+/g) ?? [];
    const couleur = (k, d) => js.match(new RegExp('\\b' + k + ":\\s*'(#[0-9a-fA-F]{6})'"))?.[1] ?? d;
    return {
      appli: chaine('appli') ?? 'Calendrier FFE', ligues: liste('ligues'), cadences: liste('cadences'),
      rapides: bool('rapides', true), jeunes: bool('jeunes', false),
      club: +(js.match(/^\s*club:\s*(\d+)/m)?.[1] ?? 0), clubNom: chaine('clubNom') ?? '', horsLigues: bool('horsLigues', true),
      debutSaison: chaine('debutSaison') ?? '09-01', logo: chaine('logo') ?? '',
      couleurs: { entete: couleur('entete', '#161616'), accent: couleur('accent', '#f6c500'), bouton: couleur('bouton', '#0070c0') },
    };
  })());
}
// Réglages en vigueur (forme de window.CONFIG)
async function reglages(env) {
  const b = await base(env), k = await env.CACHE.get('config', 'json');
  return k ? { ...b, ...k, couleurs: { ...b.couleurs, ...k.couleurs } } : b;
}
async function config(env) {
  const o = await reglages(env);
  const ligues = o.ligues.filter((c) => LIGUES[c]);
  const ligueDe = {};
  for (const c of ligues) for (const d of LIGUES[c][1].split(' ')) ligueDe[d] = c;
  const cadences = o.cadences.filter((c) => CADENCES[c]);
  return {
    appli: o.appli, entete: o.couleurs.entete, ligues, ligueDe, cadences: cadences.length ? cadences : ['Lent'],
    club: o.club, clubNom: o.clubNom, debutSaison: o.debutSaison, horsLigues: o.horsLigues,
  };
}
// Réglages envoyés par la page /admin : vérifiés champ par champ (Refus 400 sinon)
function valider(o) {
  const err = (m) => { throw new Refus(400, m); };
  const texte = (v, max, nom) => (typeof v === 'string' && v.length <= max ? v.trim() : err(nom + ' invalide'));
  const bool = (v, nom) => (typeof v === 'boolean' ? v : err(nom + ' invalide'));
  const parmi = (v, table, nom) => (Array.isArray(v) && v.length && v.every((c) => Object.hasOwn(table, c)) ? [...new Set(v)] : err(nom + ' : au moins un choix'));
  const couleur = (v) => (/^#[0-9a-fA-F]{6}$/.test(v ?? '') ? v : err('couleur invalide'));
  const logo = texte(o.logo, 200, 'logo');
  if (logo && !/^[\w.\/-]+$/.test(logo) && !/^https:\/\/\S+$/.test(logo)) err('logo : nom de fichier ou adresse https');
  if (!/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(o.debutSaison ?? '')) err('début de saison : MM-JJ');
  if (!Number.isInteger(o.club) || o.club < 0) err('numéro de club invalide');
  return {
    appli: texte(o.appli, 60, 'nom') || err("nom de l'appli vide"), ligues: parmi(o.ligues, LIGUES, 'ligues'),
    cadences: parmi(o.cadences, CADENCES, 'cadences'), rapides: bool(o.rapides, 'rapides'), jeunes: bool(o.jeunes, 'jeunes'),
    club: o.club, clubNom: texte(o.clubNom, 60, 'nom du club'), horsLigues: bool(o.horsLigues, 'autres ligues'),
    debutSaison: o.debutSaison, logo,
    couleurs: { entete: couleur(o.couleurs?.entete), accent: couleur(o.couleurs?.accent), bouton: couleur(o.couleurs?.bouton) },
  };
}

/* ---------- Tâche planifiée ----------
   Déclenchée toutes les 5 min, elle ne lance qu'un cycle par nuit (00h00-01h55 UTC), plus un tout premier
   dès le déploiement. Un cycle : les pages de la liste (la 1re en lecture simple, les suivantes par postback
   sur le formulaire de la 1re), puis les fiches nouvelles ou lues il y a plus d'une semaine, et la liste des joueurs
   du club si elle a plus d'une semaine (la nuit, le site FFE répond vite). Un passage lit des pages tant qu'il lui reste
   du temps (DUREE_PASSAGE) : quelques secondes par page la nuit, jusqu'à 30 s en journée.
   Hors des ligues de config.js (horsLigues) : un tournoi de la liste nationale qui commence le jour même ou le
   lendemain est retenu (clé hors), car il quitte la liste FFE dès qu'il a commencé. Une fois commencé, son classement
   est lu chaque nuit tant qu'aucun joueur du club n'y figure ; s'il en compte, il est suivi comme les autres
   (rondes, suivi de 20h, bouton « Actualiser ») et apparaît dans « En cours », puis « Terminés ». */
// Un passage enchaîne les pages pendant 3 min au plus (le cron suivant part 5 min après ; une page commencée peut
// durer jusqu'à 90 s), et 20 pages au plus (temps CPU et requêtes sortantes limités par invocation sur l'offre gratuite).
const DUREE_PASSAGE = 180000;
const PAGES_PASSAGE = 20;
const reste = (debut, duree) => Date.now() - debut < duree;
const FICHE_VALIDE = 7 * 86400000;
const CLUB_VALIDE = 7 * 86400000;

// Une page de la liste des joueurs du club (config.js : club) : la 1re en lecture simple, les suivantes par postback
// sur son formulaire. Liste complète : clé club (noms normalisés par cle(), date de lecture en metadata).
async function pageClub(env, cfg, e, n) {
  let html;
  if (n === 1) { html = await lireFFE(pClub(cfg.club)); e.formClub = champsForm(html); e.lus = []; }
  else {
    const body = new URLSearchParams(e.formClub);
    body.set('__EVENTTARGET', 'ctl00$ContentPlaceHolderMain$PagerHeader');
    body.set('__EVENTARGUMENT', String(n));
    html = await lireFFE(pClub(cfg.club), body);
  }
  const c = parseClub(html);
  if (!c.noms.length) throw new Error('liste du club vide');
  e.lus.push(...c.noms.map(cle));
  if (c.suite && n < 20) e.file.splice(1, 0, 'club:' + (n + 1));
  else { await env.CACHE.put('club', JSON.stringify(e.lus), { metadata: { t: Date.now() } }); delete e.formClub; delete e.lus; }
}
const JOURS_FICHE = 120; // une fiche non relue disparaît de KV au bout de 4 mois (tournoi passé)

export async function recharger(env, maintenant = Date.now(), duree = DUREE_PASSAGE) {
  const t0 = Date.now();
  const cfg = await config(env);
  let e = await env.CACHE.get('cron:etat', 'json');
  const jour = (t) => new Date(t).toISOString().slice(0, 10);
  const nuit = new Date(maintenant).getUTCHours() < 2;
  if (!e || (nuit && jour(e.debut) !== jour(maintenant))) e = { debut: maintenant, file: [`liste:${cfg.cadences[0]}-1`], lignes: [], horsLignes: [], res: {}, rondes: {}, faits: 0, echecs: {} };
  e.horsLignes ??= []; e.res ??= {}; e.rondes ??= {}; // cycle commencé par une version précédente
  const auj = paris(maintenant).jour, demain = plusJours(auj, 1);
  if (!e.file.length) return { reste: 0, faits: e.faits, actif: false }; // rien à faire : pas d'écriture KV
  let change = false;
  for (let i = 0; i < PAGES_PASSAGE && e.file.length && reste(t0, duree); i++) {
    const item = e.file[0];
    const [type, arg] = item.split(':');
    try {
      if (type === 'liste') {
        // liste:<cadence>-<page> (« liste:Rapide-2 ») ; liste:<page> : cycle commencé par une version précédente
        const [cad, page] = arg.includes('-') ? arg.split('-') : ['Lent', arg];
        const n = +page;
        e.forms ??= {};
        let html;
        if (n === 1) {
          html = await lireFFE(pListe(cad));
          e.forms[cad] = champsForm(html);
        } else {
          const body = new URLSearchParams(e.forms[cad] ?? e.form);
          body.set('__EVENTTARGET', 'ctl00$ContentPlaceHolderMain$PagerFooter');
          body.set('__EVENTARGUMENT', String(n));
          html = await lireFFE(pListe(cad), body);
        }
        const { tournois, suite } = parseListe(html);
        if (!tournois.length) throw new Error('liste vide');
        // Cadence notée sur chaque tournoi, sauf la cadence lente
        e.lignes.push(...tournois.filter((t) => cfg.ligueDe[t.dep]).map((t) => (cad === 'Lent' ? t : { ...t, cad })));
        // Autres ligues : cadence lente seulement (les rapides et blitz, nombreux, demanderaient trop de lectures)
        if (cfg.club && cfg.horsLigues && cad === 'Lent') e.horsLignes.push(...tournois.filter((t) => !cfg.ligueDe[t.dep] && t.debut && t.debut <= demain));
        const suivante = cfg.cadences[cfg.cadences.indexOf(cad) + 1];
        if (suite && n < 30) e.file.push(`liste:${cad}-${n + 1}`);
        else if (suivante) e.file.push(`liste:${suivante}-1`); // cadence suivante, sur le même cycle
        else {
          // Listes de toutes les cadences complètes : elles remplacent la précédente (une liste incomplète ne remplace rien)
          const vus = new Set();
          e.lignes = e.lignes.filter((t) => !vus.has(t.ref) && vus.add(t.ref));
          await env.CACHE.put('liste', JSON.stringify(e.lignes), { metadata: { t: maintenant } });
          const ajouts = (await env.CACHE.get('ajouts', 'json')) ?? [];
          for (const t of [...e.lignes, ...ajouts.filter((a) => !vus.has(a.ref))]) {
            const f = await env.CACHE.getWithMetadata('f:' + t.ref);
            if (!f.value || maintenant - (f.metadata?.t ?? 0) > FICHE_VALIDE) e.file.push('fiche:' + t.ref);
          }
          if (cfg.club) {
            const club = await env.CACHE.getWithMetadata('club');
            if (!club.value || maintenant - (club.metadata?.t ?? 0) > CLUB_VALIDE) e.file.push('club:1');
          }
          if (cfg.club && cfg.horsLigues) await retenirHors(env, e, auj, maintenant);
          e.lignes = [];
          e.horsLignes = [];
          delete e.form;
          delete e.forms;
          change = true;
        }
      } else if (type === 'fiche') {
        const f = parseFiche(await lireFFE(pFiche(arg)));
        await env.CACHE.put('f:' + arg, JSON.stringify(f), { metadata: { t: Date.now() }, expirationTtl: JOURS_FICHE * 86400 });
        change = true;
      } else if (type === 'club') {
        await pageClub(env, cfg, e, +arg);
      } else await itemResultats(env, cfg, e, item); // classement et rondes des tournois hors ligues
      e.file.shift();
      e.faits++;
    } catch (err) {
      // Page en échec : remise en fin de file, 3 essais au plus
      e.file.shift();
      e.echecs[item] = (e.echecs[item] ?? 0) + 1;
      if (e.echecs[item] < 3) e.file.push(item);
    }
  }
  // Fin du cycle : résultats des tournois hors ligues qui comptent des joueurs du club (les autres ne sont pas gardés)
  if (!e.file.length && Object.keys(e.res ?? {}).length) {
    for (const [ref, r] of Object.entries(e.res)) if (avecClub(r)) await env.CACHE.put('r:' + ref, JSON.stringify(r), { expirationTtl: JOURS_RESULTATS * 86400 });
    e.res = {};
    change = true;
  }
  if (change) await publier(env, cfg, maintenant);
  e.maj = maintenant;
  await env.CACHE.put('cron:etat', JSON.stringify(e));
  return { reste: e.file.length, faits: e.faits, actif: true };
}

// Tournois hors ligues retenus (clé hors) : ceux de la liste du jour qui commencent aujourd'hui ou demain, plus ceux
// déjà retenus et encore en cours. Fiches à lire, puis classement de ceux qui ont commencé sans joueur du club repéré.
async function retenirHors(env, e, auj, maintenant) {
  const hors = new Map(((await env.CACHE.get('hors', 'json')) ?? []).map((h) => [h.ref, h]));
  for (const t of e.horsLignes) hors.set(t.ref, t);
  const garder = [];
  for (const h of hors.values()) {
    const f = await env.CACHE.getWithMetadata('f:' + h.ref, 'json');
    // Terminé depuis plus de 7 jours (ou fiche introuvable depuis 2 mois) : plus à suivre
    if (h.debut <= auj && (f.value ? !enCours({ ...h, fiche: f.value }, auj) : h.debut < plusJours(auj, -60))) continue;
    garder.push(h);
    if (!f.value || maintenant - (f.metadata?.t ?? 0) > FICHE_VALIDE) e.file.push('fiche:' + h.ref);
    if (h.debut <= auj && !avecClub(await env.CACHE.get('r:' + h.ref, 'json'))) e.file.push('cl:' + h.ref);
  }
  await env.CACHE.put('hors', JSON.stringify(garder));
}
const plusJours = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// Classement (cl:<ref>) ou ronde (ronde:<ref>:<n>) d'un tournoi suivi, pour le suivi du soir et, hors ligues, la nuit.
// Résultats du club gardés dans e.res jusqu'à la fin du cycle. Joueurs du club : clé club, lue au premier besoin.
async function itemResultats(env, cfg, e, item) {
  const [type, ref, n] = item.split(':');
  e.joueurs ??= (await env.CACHE.get('club', 'json')) ?? [];
  const membres = (r) => new Set([...e.joueurs, ...(r?.noms ?? [])]);
  if (type === 'cl') {
    const c = parseClassement(await lireFFE(pResultats(ref, 'Cl')));
    const avant = await env.CACHE.get('r:' + ref, 'json');
    if (!c) { e.res[ref] = { t: Date.now(), absent: true }; return; }
    e.rondes[ref] ??= +((await env.CACHE.get('f:' + ref, 'json'))?.rondes ?? 0);
    const total = Math.max(e.rondes[ref] || 0, c.ronde + 1, avant?.rondes?.length ?? 0);
    const r = {
      t: Date.now(), clLu: Date.now(), total, ...classementClub(c, membres(), cfg.clubNom),
      rondes: Array.from({ length: total }, (_, k) => avant?.rondes?.[k] ?? { n: k + 1, etat: 'avenir', parties: [] }),
    };
    sansHomonymes(r);
    e.res[ref] = r;
    // Rondes à relire : jusqu'à celle qui suit la dernière jouée, sauf celles déjà terminées.
    // Classement publié sans joueur du club : rien à suivre (sauf avant la 1re ronde, où il est encore vide).
    if (r.noms.length || !c.ronde) {
      const aLire = [];
      for (let k = 1; k <= Math.min(c.ronde + 1, total); k++) if (r.rondes[k - 1].etat !== 'jouee') aLire.push(`ronde:${ref}:${k}`);
      e.file.splice(1, 0, ...aLire);
    }
  } else if (type === 'ronde') {
    const r = e.res[ref];
    rondeClub(r, +n, parseRonde(await lireFFE(pRonde(ref, n))), membres(r), Date.now());
  } else throw new Error('tâche inconnue ' + item);
}

// Date et heure à Paris (le suivi du soir suit l'heure légale)
function paris(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { jour: `${p.year}-${p.month}-${p.day}`, heure: +p.hour };
}
const plus7 = (iso) => new Date(Date.parse(iso + 'T12:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
// En cours : du premier jour du tournoi au dernier + 7 jours (même règle que public/app.js)
export const enCours = (t, auj) => !!t.debut && t.debut <= auj && auj <= plus7(t.fiche?.fin || t.debut);

/* ---------- Suivi du soir ----------
   Chaque jour à 20h (Paris), un cycle relit pour chaque tournoi en cours le classement et les rondes pas encore
   terminées ; seules les lignes des joueurs du club sont gardées (clé r:<ref>). Les joueurs du club viennent de la
   clé club, relue chaque semaine par le cycle de nuit ; tant qu'elle n'existe pas, ce cycle la lit d'abord.
   Même rythme que la nuit (DUREE_PASSAGE, PAGES_PASSAGE), 3 essais par page. */
const JOURS_RESULTATS = 60;

export async function suivre(env, maintenant = Date.now(), duree = DUREE_PASSAGE) {
  const t0 = Date.now();
  const cfg = await config(env);
  if (!cfg.club) return { reste: 0, actif: false };
  let e = await env.CACHE.get('cron:soir', 'json');
  const p = paris(maintenant);
  // Tout premier cycle dès le déploiement : jour laissé vide pour que celui de 20h ait lieu quand même
  // (sauf s'il tombe déjà dans la fenêtre du soir)
  const soir = p.heure >= 20 && p.heure < 22;
  if (!e || (soir && e.jour !== p.jour)) {
    const file = (await env.CACHE.get('club')) == null ? ['club:1', 'suivi'] : ['suivi'];
    e = { debut: maintenant, jour: e || soir ? p.jour : '', file, res: {}, rondes: {}, faits: 0, echecs: {} };
  }
  // Tournois ajoutés depuis /admin à suivre tout de suite (clé a-suivre). Ils n'en sortent qu'à la fin du cycle qui
  // les a traités : un passage concurrent qui réécrirait cron:soir sans eux ne les perd pas.
  const aSuivre = (await env.CACHE.get('a-suivre', 'json')) ?? [];
  e.draines ??= [];
  for (const a of aSuivre) {
    if (e.draines.includes(a.ref)) continue;
    e.draines.push(a.ref);
    if (!e.file.includes('cl:' + a.ref)) e.file.push('cl:' + a.ref);
    e.rondes[a.ref] = a.rondes;
  }
  if (!e.file.length) return { reste: 0, faits: e.faits, actif: false };
  for (let i = 0; i < PAGES_PASSAGE && e.file.length && reste(t0, duree); i++) {
    const item = e.file[0];
    const [type, arg] = item.split(':');
    try {
      if (type === 'club') {
        await pageClub(env, cfg, e, +arg); // pas encore de liste du club (premier déploiement)
      } else if (type === 'suivi') {
        const cal = await env.CACHE.get('calendrier', 'json');
        for (const t of cal?.tournois ?? []) if (enCours(t, p.jour) && !e.file.includes('cl:' + t.ref)) { e.file.push('cl:' + t.ref); e.rondes[t.ref] = +(t.fiche?.rondes ?? 0); }
      } else await itemResultats(env, cfg, e, item);
      e.file.shift();
      e.faits++;
    } catch (err) {
      e.file.shift();
      e.echecs[item] = (e.echecs[item] ?? 0) + 1;
      if (e.echecs[item] < 3) e.file.push(item);
    }
  }
  if (!e.file.length) {
    // Cycle terminé : résultats écrits une fois par tournoi, puis calendrier republié
    for (const [ref, r] of Object.entries(e.res)) await env.CACHE.put('r:' + ref, JSON.stringify(r), { expirationTtl: JOURS_RESULTATS * 86400 });
    await publier(env, cfg, maintenant);
    e.res = {};
    if (e.draines.length) {
      const fait = new Set(e.draines);
      const restants = ((await env.CACHE.get('a-suivre', 'json')) ?? []).filter((a) => !fait.has(a.ref));
      await env.CACHE.put('a-suivre', JSON.stringify(restants));
      e.draines = [];
    }
  }
  e.maj = maintenant;
  await env.CACHE.put('cron:soir', JSON.stringify(e));
  return { reste: e.file.length, faits: e.faits, actif: true };
}

/* ---------- Actualisation d'une ronde à la demande ----------
   Bouton « Actualiser » d'un tournoi en cours : relit la page FFE d'une ronde appariée ou en cours, ou de la
   première pas encore appariée (ses appariements peuvent être publiés avant le suivi de 20h). Le classement
   n'est relu que si une ronde terminée est plus récente que lui. Au plus une lecture FFE toutes les 2 minutes
   par page : les autres demandes reçoivent la dernière lecture. */
const DELAI_DIRECT = 120000;
class Refus extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export async function actualiser(env, ref, n, maintenant = Date.now()) {
  const cfg = await config(env);
  const t = (await env.CACHE.get('calendrier', 'json'))?.tournois?.find((x) => x.ref === ref);
  if (!t || !enCours(t, paris(maintenant).jour)) throw new Refus(404, "ce tournoi n'est pas en cours");
  let r = await env.CACHE.get('r:' + ref, 'json');
  // Pas encore de résultats suivis (fichier FFE absent au dernier suivi) : rondes d'après la fiche
  if (!r?.rondes) r = { t: r?.t ?? maintenant, ronde: 0, participants: 0, noms: [], classement: { entetes: [], lignes: [] }, rondes: [] };
  while (r.rondes.length < Math.max(+(t.fiche?.rondes ?? 0), 1)) r.rondes.push({ n: r.rondes.length + 1, etat: 'avenir', parties: [] });
  r.total = r.rondes.length;
  const ro = r.rondes[n - 1];
  const cible = r.rondes.findIndex((x) => x.etat === 'avenir') + 1;
  if (!ro || !(ro.etat === 'encours' || ro.etat === 'appariee' || n === cible)) throw new Refus(400, 'cette ronde ne peut pas être actualisée');
  const membres = new Set([...((await env.CACHE.get('club', 'json')) ?? []), ...r.noms]);
  let change = false;
  if (maintenant - (ro.lu ?? 0) >= DELAI_DIRECT) {
    rondeClub(r, n, parseRonde(await lireFFE(pRonde(ref, n))), membres, maintenant);
    change = true;
  }
  // Classement « après la ronde n-1 » tant que la ronde n n'est pas terminée : relu quand une ronde terminée le dépasse,
  // ou une fois pour des résultats enregistrés avant le repérage des homonymes (pas de r.homonymes)
  const terminee = Math.max(0, ...r.rondes.filter((x) => x.etat === 'jouee').map((x) => x.n));
  if ((terminee > r.ronde || !r.homonymes) && maintenant - (r.clLu ?? 0) >= DELAI_DIRECT) {
    const c = parseClassement(await lireFFE(pResultats(ref, 'Cl')));
    r.clLu = maintenant;
    r.homonymes ??= [];
    if (c) { const k = classementClub(c, membres, cfg.clubNom); Object.assign(r, k, { noms: [...new Set([...r.noms, ...k.noms])] }); sansHomonymes(r); }
    change = true;
  }
  delete r.absent;
  if (change) await env.CACHE.put('r:' + ref, JSON.stringify(r), { expirationTtl: JOURS_RESULTATS * 86400 });
  return r;
}

/* ---------- Page /admin ----------
   Protégée par le mot de passe ADMIN_MDP (secret Cloudflare : npx wrangler secret put ADMIN_MDP ; en local : .dev.vars),
   envoyé dans l'en-tête Authorization: Bearer. Sans secret, l'administration est fermée. */
function autorise(req, env) {
  const mdp = env.ADMIN_MDP, recu = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
  if (!mdp) throw new Refus(503, "mot de passe d'administration non configuré");
  let diff = mdp.length ^ recu.length; // comparaison en temps constant
  for (let i = 0; i < mdp.length; i++) diff |= mdp.charCodeAt(i) ^ recu.charCodeAt(i);
  if (diff) throw new Refus(401, 'mot de passe incorrect');
}

// Ajout d'un tournoi par sa référence FFE (FicheTournoi.aspx?Ref=…) : fiche lue tout de suite, tournoi gardé dans la
// clé ajouts et publié. S'il a commencé, il est noté dans la clé a-suivre : le suivi du soir met son classement et ses
// rondes en file dès le passage lancé par l'ajout (ou, à défaut, celui du cron).
export async function ajouter(env, ref, maintenant = Date.now()) {
  const cfg = await config(env);
  const html = await lireFFE(pFiche(ref));
  let f;
  try { f = parseFiche(html); } catch { throw new Refus(404, 'tournoi ' + ref + ' introuvable sur le site FFE'); }
  const t = { ref, ...enteteFiche(html, f), debut: f.debut };
  if (!t.nom || !t.debut) throw new Refus(404, 'tournoi ' + ref + ' introuvable sur le site FFE');
  await env.CACHE.put('f:' + ref, JSON.stringify(f), { metadata: { t: Date.now() }, expirationTtl: JOURS_FICHE * 86400 });
  const ajouts = ((await env.CACHE.get('ajouts', 'json')) ?? []).filter((a) => a.ref !== ref);
  ajouts.push(t);
  await env.CACHE.put('ajouts', JSON.stringify(ajouts));
  const auj = paris(maintenant).jour, suivi = !!cfg.club && t.debut <= auj && enCours({ ...t, fiche: f }, auj);
  if (suivi) {
    const a = ((await env.CACHE.get('a-suivre', 'json')) ?? []).filter((x) => x.ref !== ref);
    a.push({ ref, rondes: +(f.rondes || 0) });
    await env.CACHE.put('a-suivre', JSON.stringify(a));
  }
  await publier(env, cfg, maintenant);
  return { ...t, fin: f.fin, suivi };
}

async function admin(req, env, ctx, chemin) {
  autorise(req, env);
  const corps = async () => { try { return await req.json(); } catch { throw new Refus(400, 'JSON attendu'); } };
  const ajouts = async () => (await env.CACHE.get('ajouts', 'json')) ?? [];
  if (chemin === 'etat' && req.method === 'GET') {
    const enregistre = await env.CACHE.get('config', 'json');
    return {
      reglages: await reglages(env), defaut: await base(env), modifie: !!enregistre, ajouts: await ajouts(),
      ligues: Object.entries(LIGUES).map(([code, [nom]]) => ({ code, nom })), cadences: Object.keys(CADENCES),
    };
  }
  if (chemin === 'config' && req.method === 'POST') {
    const avant = await reglages(env), o = valider(await corps());
    await env.CACHE.put('config', JSON.stringify(o));
    if (o.club !== avant.club) await env.CACHE.delete('club'); // autre club : liste de ses joueurs à relire
    return { reglages: o };
  }
  if (chemin === 'config' && req.method === 'DELETE') { await env.CACHE.delete('config'); return { reglages: await base(env) }; }
  if (chemin === 'ajout') {
    const ref = +new URL(req.url).searchParams.get('ref');
    if (!Number.isInteger(ref) || ref <= 0) throw new Refus(400, 'référence invalide');
    if (req.method === 'POST') {
      const t = await ajouter(env, ref);
      // Déjà commencé : premier passage tout de suite, sans attendre le cron (25 s au plus, durée permise après la réponse)
      if (t.suivi) ctx.waitUntil(passage(env, Date.now(), 25000).catch(() => {}));
      return t;
    }
    if (req.method === 'DELETE') {
      await env.CACHE.put('ajouts', JSON.stringify((await ajouts()).filter((a) => a.ref !== ref)));
      await publier(env, await config(env));
      return { ok: true };
    }
  }
  // Nouveau cycle de nuit au prochain passage (5 min au plus) : listes, fiches et liste du club relues avec les réglages en vigueur
  if (chemin === 'relire' && req.method === 'POST') { await env.CACHE.delete('cron:etat'); return { ok: true }; }
  throw new Refus(404, 'inconnu');
}

// Saison d'une date ISO (« 2026-2027 »), qui commence le jour debutSaison (« MM-JJ ») de config.js
const saisonDe = (iso, debut) => { const a = +iso.slice(0, 4) - (iso.slice(5) < debut ? 1 : 0); return `${a}-${a + 1}`; };
const avecClub = (r) => !!r && !r.absent && !!(r.classement?.lignes?.length || r.noms?.length);

// Assemble liste, fiches et résultats en une seule réponse, servie telle quelle par /api/tournois.
// Un tournoi commencé peut quitter la liste FFE des annonces : il reste affiché tant qu'il est en cours.
// Quand il sort de « En cours » (fin + 7 jours), il passe dans l'historique de la saison (clé historique)
// avec ses derniers résultats, s'il a compté des joueurs du club. L'historique repart à zéro à chaque saison.
async function publier(env, cfg, maintenant = Date.now()) {
  const l = await env.CACHE.getWithMetadata('liste', 'json');
  if (!l.value) return;
  const auj = paris(maintenant).jour;
  const refs = new Set(l.value.map((t) => t.ref));
  const ancien = (await env.CACHE.get('calendrier', 'json'))?.tournois ?? [];
  const base = ({ ref, ville, dep, nom, debut, cad, ajout }) => ({ ref, ville, dep, nom, debut, ...(cad ? { cad } : {}), ...(ajout ? { ajout } : {}) });
  // Tournois ajoutés depuis /admin : leur version enregistrée (clé ajouts) l'emporte sur celle du calendrier précédent
  const ajoutes = (await env.CACHE.get('ajouts', 'json')) ?? [];
  const refsAjouts = new Set(ajoutes.map((t) => t.ref));
  const restes = ancien.filter((t) => !refs.has(t.ref) && !refsAjouts.has(t.ref) && enCours(t, auj)).map(base);
  // Tournois hors ligues retenus par le cycle de nuit : affichés seulement en cours et avec des joueurs du club
  const vus = new Set([...refs, ...restes.map((t) => t.ref)]);
  const hors = (cfg.horsLigues ? (await env.CACHE.get('hors', 'json')) ?? [] : []).filter((t) => !vus.has(t.ref)).map(base);
  for (const t of hors) vus.add(t.ref);
  // Tournois ajoutés depuis la page /admin : affichés, quelle que soit leur ligue, tant qu'ils sont à venir ou en cours
  const ajouts = ajoutes.filter((t) => !vus.has(t.ref)).map((t) => base({ ...t, ajout: true }));
  const tournois = [];
  for (const t of [...restes, ...hors, ...ajouts, ...l.value]) {
    const fiche = await env.CACHE.get('f:' + t.ref, 'json');
    const dansLigues = !!cfg.ligueDe[t.dep];
    const x = { ...t, ligue: cfg.ligueDe[t.dep] ?? LIGUE_DEP[t.dep] ?? '', ...(dansLigues ? {} : { hors: true }), ...(fiche ? { fiche } : {}) };
    if (t.ajout && !(x.debut > auj || enCours(x, auj))) continue;
    const r = enCours(x, auj) ? await env.CACHE.get('r:' + t.ref, 'json') : null;
    if (r) x.resultats = r;
    if (!dansLigues && !t.ajout && !avecClub(r)) continue;
    tournois.push(x);
  }
  tournois.sort((a, b) => a.debut.localeCompare(b.debut));

  const saison = saisonDe(auj, cfg.debutSaison);
  const lu = await env.CACHE.get('historique', 'json');
  const hist = lu?.saison === saison ? lu : { saison, tournois: [] };
  const archives = new Set(hist.tournois.map((x) => x.ref));
  let ajout = hist !== lu; // nouvelle saison : l'historique vidé est écrit une fois
  for (const x of ancien) {
    if (archives.has(x.ref) || !x.debut || x.debut > auj || enCours(x, auj) || saisonDe(x.debut, cfg.debutSaison) !== saison) continue;
    if (!avecClub(x.resultats)) continue;
    hist.tournois.push(x);
    ajout = true;
  }
  if (ajout) await env.CACHE.put('historique', JSON.stringify(hist));

  const t = l.metadata?.t ?? Date.now();
  await env.CACHE.put('calendrier', JSON.stringify({ t, ligues: liguesDe(cfg), tournois, saison, termines: hist.tournois }), { metadata: { t } });
}

// Un passage de la tâche planifiée : le cycle de nuit d'abord, le suivi du soir s'il n'a rien fait
export async function passage(env, maintenant = Date.now(), duree = DUREE_PASSAGE) {
  const nuit = await recharger(env, maintenant, duree);
  return nuit.actif ? { nuit } : { nuit, soir: await suivre(env, maintenant, duree) };
}
const liguesDe = (cfg) => cfg.ligues.map((code) => ({ code, nom: LIGUES[code][0] }));

const json = (data, status = 200) =>
  new Response(typeof data === 'string' ? data : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export default {
  async scheduled(ev, env, ctx) {
    ctx.waitUntil(passage(env));
  },
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    try {
      if (u.pathname === '/manifest.webmanifest') {
        const cfg = await config(env);
        return new Response(JSON.stringify({
          name: cfg.appli, short_name: 'Calendrier', start_url: '/', display: 'standalone', background_color: '#f4f4f2', theme_color: cfg.entete,
          icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
        }), { headers: { 'Content-Type': 'application/manifest+json; charset=utf-8' } });
      }
      // Calendrier assemblé par la tâche planifiée ; tant qu'il n'existe pas : liste vide, t = 0.
      // Résultats des tournois en cours : ceux de r:<ref>, plus récents si une ronde a été actualisée depuis.
      if (u.pathname === '/api/tournois') {
        const c = await env.CACHE.get('calendrier', 'json');
        if (!c) return json({ t: 0, ligues: liguesDe(await config(env)), tournois: [] });
        for (const t of c.tournois) if (t.resultats) t.resultats = (await env.CACHE.get('r:' + t.ref, 'json')) ?? t.resultats;
        return json(c);
      }
      // Actualisation d'une ronde (POST /api/actualiser?ref=73696&ronde=2) : résultats du tournoi à jour
      if (u.pathname === '/api/actualiser') {
        if (req.method !== 'POST') return json({ erreur: 'POST attendu' }, 405);
        const ref = +u.searchParams.get('ref'), n = +u.searchParams.get('ronde');
        if (!Number.isInteger(ref) || ref <= 0 || !Number.isInteger(n) || n < 1 || n > 99) return json({ erreur: 'paramètres invalides' }, 400);
        try { return json(await actualiser(env, ref, n)); }
        catch (e) { if (e instanceof Refus) return json({ erreur: e.message }, e.status); throw e; }
      }
      // Réglages de la page /admin appliqués à la page (après config.js)
      if (u.pathname === '/api/config.js') {
        return new Response(`window.CONFIG = Object.assign(window.CONFIG || {}, ${JSON.stringify(await reglages(env))});
`, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' } });
      }
      if (u.pathname.startsWith('/api/admin/')) {
        try { return json(await admin(req, env, ctx, u.pathname.slice('/api/admin/'.length))); }
        catch (e) { if (e instanceof Refus) return json({ erreur: e.message }, e.status); throw e; }
      }
      // État des cycles planifiés, nuit (liste et fiches) et soir (résultats des tournois en cours) : diagnostic
      if (u.pathname === '/api/cron') {
        const resume = (e) => (e ? { debut: new Date(e.debut).toISOString(), maj: new Date(e.maj).toISOString(), faits: e.faits, reste: e.file.length, file: e.file.slice(0, 10), echecs: e.echecs } : { etat: 'jamais lancée' });
        return json({ nuit: resume(await env.CACHE.get('cron:etat', 'json')), soir: resume(await env.CACHE.get('cron:soir', 'json')) });
      }
      return json({ erreur: 'inconnu' }, 404);
    } catch (e) {
      return json({ erreur: String(e.message || e) }, 502);
    }
  },
};
