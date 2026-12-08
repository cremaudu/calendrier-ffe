/* Page /admin : réglages (remplacent ceux de config.js) et tournois ajoutés à la main.
   Mot de passe vérifié par le relais à chaque appel ; gardé le temps de la session de l'onglet (sessionStorage). */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CADENCES = { Lent: 'Cadence lente', UneHeure: '61 min', Rapide: 'Rapide', Blitz: 'Blitz' };
let mdp = sessionStorage.getItem('mdp') ?? '';

async function api(chemin, { method = 'GET', body } = {}) {
  const r = await fetch('/api/admin/' + chemin, {
    method, headers: { Authorization: 'Bearer ' + mdp, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({ erreur: 'réponse illisible (' + r.status + ')' }));
  if (r.status === 401) { deconnecter(d.erreur); throw new Error(d.erreur); }
  if (!r.ok) throw new Error(d.erreur || 'erreur ' + r.status);
  return d;
}

function deconnecter(msg = '') {
  mdp = '';
  sessionStorage.removeItem('mdp');
  $('admin').hidden = true;
  $('connexion').hidden = false;
  $('connexion-err').textContent = msg;
  $('mdp').focus();
}

const jour = (iso) => (iso ? new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
function ajouts(liste) {
  $('ajouts').innerHTML = liste.length ? liste.map((t) => `<li><span>${esc(t.nom)}<br><small>${esc(t.ville)} (${esc(t.dep)}) · ${esc(jour(t.debut))}${t.cad ? ' · ' + esc(CADENCES[t.cad] ?? t.cad) : ''} · Ref ${t.ref}</small></span>
    <button type="button" class="secondaire" data-ref="${t.ref}">Retirer</button></li>`).join('')
    : '<li><small>Aucun tournoi ajouté.</small></li>';
}

function remplir(o, modifie) {
  $('appli').value = o.appli;
  for (const c of document.querySelectorAll('#ligues input')) c.checked = o.ligues.includes(c.value);
  for (const c of document.querySelectorAll('#cadences input')) c.checked = o.cadences.includes(c.value);
  for (const k of ['rapides', 'jeunes', 'horsLigues']) $(k).checked = !!o[k];
  $('club').value = o.club;
  $('clubNom').value = o.clubNom;
  $('debutSaison').value = o.debutSaison;
  $('logo').value = o.logo;
  for (const k of ['entete', 'accent', 'bouton']) $(k).value = o.couleurs[k];
  $('reglages-origine').textContent = modifie ? 'Réglages enregistrés ici (ils remplacent ceux de config.js).' : 'Réglages de config.js (rien d\'enregistré ici).';
}

async function charger() {
  const d = await api('etat');
  $('connexion').hidden = true;
  $('admin').hidden = false;
  $('ligues').innerHTML = d.ligues.map((l) => `<label class="case"><input type="checkbox" value="${l.code}"> ${esc(l.nom)}</label>`).join('');
  $('cadences').innerHTML = d.cadences.map((c) => `<label class="case"><input type="checkbox" value="${c}"> ${esc(CADENCES[c] ?? c)}</label>`).join('');
  remplir(d.reglages, d.modifie);
  ajouts(d.ajouts);
  cron();
}

async function cron() {
  try {
    const c = await (await fetch('/api/cron')).json();
    const h = (iso) => new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const l = (nom, e) => (e.debut ? `${nom} : commencé ${h(e.debut)}, ${e.faits} pages lues, ${e.reste ? e.reste + ' à lire' : 'terminé'}` : `${nom} : jamais lancé`);
    $('cron').textContent = l('Cycle de nuit', c.nuit) + ' · ' + l('Suivi du soir', c.soir) + '.';
  } catch { $('cron').textContent = ''; }
}

// Bouton occupé le temps d'un appel, message de résultat ou d'erreur dans `etat`
async function action(bouton, etat, attente, f) {
  bouton.disabled = true;
  $(etat).className = 'note';
  $(etat).textContent = attente;
  try { $(etat).textContent = await f(); } catch (e) { $(etat).className = 'note err'; $(etat).textContent = e.message; }
  bouton.disabled = false;
}

$('connexion').onsubmit = (e) => {
  e.preventDefault();
  mdp = $('mdp').value;
  sessionStorage.setItem('mdp', mdp);
  charger().catch((err) => ($('connexion-err').textContent = err.message));
};
$('deconnexion').onclick = () => deconnecter();

$('ajout').onsubmit = (e) => {
  e.preventDefault();
  const v = $('ref').value.trim(), ref = +(v.match(/Ref=(\d+)/i)?.[1] ?? v);
  if (!Number.isInteger(ref) || ref <= 0) { $('ajout-etat').className = 'note err'; $('ajout-etat').textContent = 'Référence invalide.'; return; }
  action(e.submitter ?? $('ajout').querySelector('button'), 'ajout-etat', 'Lecture de la fiche sur le site FFE (jusqu\'à une minute)…', async () => {
    const t = await api('ajout?ref=' + ref, { method: 'POST' });
    $('ref').value = '';
    ajouts((await api('etat')).ajouts);
    cron();
    return `« ${t.nom} » ajouté.` + (t.suivi ? ' Résultats des joueurs du club lus au prochain passage (5 min au plus).' : '');
  });
};
$('ajouts').onclick = (e) => {
  const b = e.target.closest('button[data-ref]');
  if (!b) return;
  action(b, 'ajout-etat', 'Retrait…', async () => {
    await api('ajout?ref=' + b.dataset.ref, { method: 'DELETE' });
    ajouts((await api('etat')).ajouts);
    return 'Tournoi retiré.';
  });
};

$('reglages').onsubmit = (e) => {
  e.preventDefault();
  const coches = (id) => [...document.querySelectorAll(`#${id} input:checked`)].map((c) => c.value);
  const o = {
    appli: $('appli').value, ligues: coches('ligues'), cadences: coches('cadences'),
    rapides: $('rapides').checked, jeunes: $('jeunes').checked, horsLigues: $('horsLigues').checked,
    club: +$('club').value, clubNom: $('clubNom').value, debutSaison: $('debutSaison').value, logo: $('logo').value,
    couleurs: { entete: $('entete').value, accent: $('accent').value, bouton: $('bouton').value },
  };
  action(e.submitter, 'reglages-etat', 'Enregistrement…', async () => {
    remplir((await api('config', { method: 'POST', body: o })).reglages, true);
    return 'Réglages enregistrés. Ligues, cadences et club : pris en compte à la prochaine relecture du site FFE.';
  });
};
$('defaut').onclick = (e) => action(e.target, 'reglages-etat', 'Retour aux valeurs de config.js…', async () => {
  remplir((await api('config', { method: 'DELETE' })).reglages, false);
  return 'Réglages de config.js rétablis.';
});
$('relire').onclick = (e) => action(e.target, 'cron', 'Demande…', async () => {
  await api('relire', { method: 'POST' });
  return 'Relecture demandée : elle commence au prochain passage (5 min au plus).';
});

if (mdp) charger().catch((err) => deconnecter(err.message));
else deconnecter();
