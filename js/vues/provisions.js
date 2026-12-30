import * as db from '../db.js';
import { message, euros, lireMontant, montantPourSaisie } from '../outils.js';
import {
  TYPES_PROVISION, moisCourant, moisTexte, moisDecale, formatMois, periodeTexte, chevauche, calculerProvisions,
} from '../provisions-calcul.js';

const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
              'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const libelleType = v => TYPES_PROVISION.find(t => t.valeur === v)?.libelle ?? v;
const suffixe = p => (p.type === 'annuelle' ? ' / an' : ' / mois');
const anneeDe = texte => (texte ? Number(texte.slice(0, 4)) : null);
const somme = t => t.reduce((s, x) => s + x, 0);
const DELAI_SAISIE = 600; // ms d'attente avant de recalculer quand on change le mois

// Mois analysé et compte affiché, conservés quand on quitte l'écran
// compte : compte courant affiché ('' = tous) ; focus : champ à remettre au premier plan ; defilement : position
const etat = { mois: '', compte: '', focus: null, defilement: null };

function creer(balise, classe, texte) {
  const e = document.createElement(balise);
  if (classe) e.className = classe;
  if (texte !== undefined) e.textContent = texte;
  return e;
}

function option(valeur, texte) {
  const o = document.createElement('option');
  o.value = valeur;
  o.textContent = texte;
  return o;
}

function bouton(texte, classes, action) {
  const b = creer('button', classes, texte);
  b.type = 'button';
  b.addEventListener('click', action);
  return b;
}

// Effet sur le mois : positif = mis de côté ; négatif = compensation d'une dépense (provision annuelle)
function celluleEffet(effet) {
  if (effet < 0) {
    const td = creer('td', 'num statut-nouvelle', `+${euros(-effet)}`);
    td.title = 'Compensation : la dépense du mois est couverte par la provision';
    return td;
  }
  return creer('td', effet === 0 ? 'num discret' : 'num fort', euros(effet));
}

export function afficherProvisions(conteneur) {
  const now = moisCourant();
  const moisActuel = moisTexte(now.annee, now.mois);
  if (!/^\d{4}-\d{2}$/.test(etat.mois)) etat.mois = moisActuel;
  const annee = Number(etat.mois.slice(0, 4));
  const moisIdx = Number(etat.mois.slice(5, 7)) - 1;
  const libelleMois = `${MOIS[moisIdx].toLowerCase()} ${annee}`;

  // ---------- Rubriques ----------
  const toutes = db.lire('SELECT id, nom, parent_id, actif FROM rubriques');
  const parId = new Map(toutes.map(r => [r.id, { ...r, enfants: [] }]));
  const racines = [];
  for (const r of parId.values()) {
    if (!r.actif) continue;
    if (r.parent_id === null) racines.push(r);
    else parId.get(r.parent_id)?.enfants.push(r);
  }
  const tri = (a, b) => a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' });
  racines.sort(tri);
  for (const r of parId.values()) r.enfants.sort(tri);
  const noms = id => {
    const n = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) n.unshift(r.nom);
    return n;
  };
  const chemin = id => noms(id).join(' › ');
  const nomRubrique = id => parId.get(id)?.nom ?? '?'; // dernier niveau renseigné
  const ancetres = id => {
    const ids = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) ids.unshift(r.id);
    return ids;
  };

  // ---------- Données ----------
  const courants = db.lire(
    "SELECT id, nom, actif FROM comptes WHERE type = 'Courant' ORDER BY ordre_affichage, nom");
  const nomCompte = id => courants.find(c => c.id === id)?.nom ?? '?';
  const provisions = db.lire(
    'SELECT id, compte_id, rubrique_id, type, montant, mois_debut, mois_fin, actif FROM provisions');
  provisions.sort((a, b) => b.actif - a.actif
    || nomCompte(a.compte_id).localeCompare(nomCompte(b.compte_id), 'fr')
    || chemin(a.rubrique_id).localeCompare(chemin(b.rubrique_id), 'fr', { sensitivity: 'base' })
    || a.mois_debut.localeCompare(b.mois_debut));
  // Provisions affichées : toutes, ou celles du compte choisi
  if (etat.compte && !courants.some(c => String(c.id) === etat.compte)) etat.compte = '';
  const affichees = etat.compte ? provisions.filter(p => String(p.compte_id) === etat.compte) : provisions;
  const calculs = new Map(calculerProvisions(annee, moisIdx).map(p => [p.id, p]));
  const statut = p => {
    if (!p.actif) return 'Inactive';
    if (p.mois_fin && p.mois_fin < moisActuel) return 'Terminée';
    if (p.mois_debut > moisActuel) return 'À venir';
    return 'Active';
  };
  const libelleDate = (p, texte) => (p.type === 'annuelle' ? texte.slice(0, 4) : formatMois(texte));

  let enEdition = null;     // provision en cours de modification
  let rubriqueIds = [];     // [N1, N2, N3]
  let cibleNouveau = null;  // provision dont on change le montant pour le futur

  const tableau = (titre, ref) => `
      <h3>${titre}</h3>
      <p class="message" data-ref="vide-${ref}" hidden></p>
      <div class="defilement">
        <table>
          <thead><tr data-ref="entetes-${ref}"></tr></thead>
          <tbody data-ref="liste-${ref}"></tbody>
          <tfoot data-ref="total-${ref}"></tfoot>
        </table>
      </div>`;

  conteneur.innerHTML = `
    <p><a href="#/" class="retour">← Retour à l'accueil</a></p>
    <section>
      <h2 data-ref="titre-form">Ajouter une provision</h2>
      <form data-ref="form" class="form-operation" novalidate>
        <div class="grille">
          <label>Compte courant <select data-ref="compte"></select></label>
          <label>Type <select data-ref="type"></select></label>
          <label><span data-ref="libelle-montant">Montant mensuel (€)</span>
            <input data-ref="montant" type="text" inputmode="decimal" placeholder="1000,00">
          </label>
          <label data-ref="bloc-debut-mois">Mois de début <input data-ref="debut-mois" type="month"></label>
          <label data-ref="bloc-fin-mois">Mois de fin (facultatif) <input data-ref="fin-mois" type="month"></label>
          <label data-ref="bloc-debut-an">Année de début <input data-ref="debut-an" type="number" min="2000" max="2100"></label>
          <label data-ref="bloc-fin-an">Année de fin (facultatif) <input data-ref="fin-an" type="number" min="2000" max="2100"></label>
        </div>
        <div class="grille">
          <label>Rubrique — niveau 1 <select data-ref="n1"></select></label>
          <label>Niveau 2 (facultatif) <select data-ref="n2"></select></label>
          <label>Niveau 3 (facultatif) <select data-ref="n3"></select></label>
        </div>
        <p class="discret aide">
          La provision couvre la rubrique choisie et toutes ses sous-rubriques. Si une sous-rubrique a sa propre
          provision, elle passe en premier et son dépassement remonte sur celle-ci. Pour changer le montant pour
          la suite, utilise « Nouveau montant » dans la liste : la période passée garde son ancien montant.
          « Modifier » corrige la provision sur toute sa période.
        </p>
        <div class="boutons-form">
          <button type="submit" data-ref="valider">Ajouter</button>
          <button type="button" class="secondaire" data-ref="annuler" hidden>Annuler</button>
        </div>
      </form>
    </section>
    <section data-ref="bloc-nouveau" hidden>
      <h2 data-ref="titre-nouveau"></h2>
      <p class="discret aide" data-ref="aide-nouveau"></p>
      <form data-ref="form-nouveau" class="form-operation" novalidate>
        <div class="grille">
          <label>Nouveau montant (€) <input data-ref="nv-montant" type="text" inputmode="decimal"></label>
          <label data-ref="bloc-nv-mois">À partir du mois <input data-ref="nv-mois" type="month"></label>
          <label data-ref="bloc-nv-an">À partir de l'année <input data-ref="nv-an" type="number" min="2000" max="2100"></label>
        </div>
        <div class="boutons-form">
          <button type="submit">Valider le nouveau montant</button>
          <button type="button" class="secondaire" data-ref="nv-annuler">Annuler</button>
        </div>
      </form>
    </section>
    <section>
      <div class="entete-section">
        <h2>Provisions</h2>
        <div class="actions-ligne">
          <a href="#/provisions/import" class="bouton-lien">📥 Importer depuis Excel</a>
          <button type="button" class="bouton-lien" data-ref="exporter">📤 Exporter vers Excel</button>
        </div>
      </div>
      <div class="actions-ligne" style="flex-wrap: wrap; gap: 16px; margin-bottom: 10px;">
        <label class="ligne-label">Compte <select data-ref="filtre-compte"></select></label>
        <label class="ligne-label">Mois <input data-ref="mois" type="month"></label>
      </div>
      <p class="discret aide" data-ref="aide-analyse"></p>
      <p class="message" data-ref="vide" hidden></p>
      ${tableau('Provisions mensuelles', 'mensuelle')}
      ${tableau('Provisions annuelles', 'annuelle')}
    </section>
    <section data-ref="bloc-detail" hidden>
      <div class="entete-section">
        <h2 data-ref="titre-detail"></h2>
        <button type="button" class="petit secondaire" data-ref="fermer-detail">Fermer</button>
      </div>
      <p class="aide" data-ref="resume-detail"></p>
      <h3>Historique des montants</h3>
      <ul class="aide" data-ref="historique"></ul>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Mois</th><th class="num">Provision</th><th class="num">Dépensé</th>
            <th class="num">Remonté au parent</th><th class="num">Charge retenue</th><th class="num">Effet sur le mois</th>
          </tr></thead>
          <tbody data-ref="detail"></tbody>
        </table>
      </div>
    </section>`;

  const $ = ref => conteneur.querySelector(`[data-ref="${ref}"]`);

  async function sauvegarder(texte) {
    try {
      await db.enregistrer();
      message(texte, 'succes');
    } catch (e) {
      message(`Modification faite, mais l'enregistrement du fichier a échoué : ${e.message}`, 'erreur');
    }
    afficherProvisions(conteneur);
  }

  // ---------- Formulaire ----------
  $('compte').append(option('', '— Choisir —'),
    ...courants.filter(c => c.actif).map(c => option(String(c.id), c.nom)));
  $('type').append(...TYPES_PROVISION.map(t => option(t.valeur, t.libelle)));

  function majType() {
    const annuelle = $('type').value === 'annuelle';
    $('libelle-montant').textContent = annuelle ? 'Montant annuel (€)' : 'Montant mensuel (€)';
    $('bloc-debut-mois').hidden = annuelle;
    $('bloc-fin-mois').hidden = annuelle;
    $('bloc-debut-an').hidden = !annuelle;
    $('bloc-fin-an').hidden = !annuelle;
  }
  $('type').addEventListener('change', majType);

  // Cascade : le niveau 1 est obligatoire, les niveaux 2 et 3 sont facultatifs
  const selects = [$('n1'), $('n2'), $('n3')];
  function majCascade() {
    let liste = racines;
    selects.forEach((s, k) => {
      s.replaceChildren();
      if (!liste || liste.length === 0) {
        s.append(option('', '—'));
        s.disabled = true;
        liste = null;
        return;
      }
      s.disabled = false;
      s.append(option('', k === 0 ? 'Choisir…' : '— Toute la rubrique —'),
               ...liste.map(r => option(String(r.id), r.nom)));
      const choisi = liste.find(r => r.id === rubriqueIds[k]);
      s.value = choisi ? String(choisi.id) : '';
      liste = choisi ? choisi.enfants : null;
    });
  }
  selects.forEach((s, k) => s.addEventListener('change', () => {
    rubriqueIds = rubriqueIds.slice(0, k);
    if (s.value) rubriqueIds.push(Number(s.value));
    majCascade();
  }));

  function modeAjout() {
    enEdition = null;
    $('form').reset();
    $('debut-mois').value = moisActuel;
    $('debut-an').value = String(now.annee);
    if (courants.some(c => c.actif && String(c.id) === etat.compte)) $('compte').value = etat.compte;
    rubriqueIds = [];
    majCascade();
    majType();
    $('titre-form').textContent = 'Ajouter une provision';
    $('valider').textContent = 'Ajouter';
    $('annuler').hidden = true;
  }

  function modeModification(p) {
    enEdition = p;
    $('compte').value = String(p.compte_id);
    $('type').value = p.type;
    $('montant').value = montantPourSaisie(p.montant);
    $('debut-mois').value = p.mois_debut;
    $('fin-mois').value = p.mois_fin ?? '';
    $('debut-an').value = String(anneeDe(p.mois_debut));
    $('fin-an').value = p.mois_fin ? String(anneeDe(p.mois_fin)) : '';
    rubriqueIds = ancetres(p.rubrique_id).filter(id => parId.get(id)?.actif);
    majCascade();
    majType();
    $('titre-form').textContent = `Modifier la provision « ${chemin(p.rubrique_id)} » (${periodeTexte(p)})`;
    $('valider').textContent = 'Enregistrer';
    $('annuler').hidden = false;
    $('titre-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('annuler').addEventListener('click', modeAjout);

  // Période saisie → { debut, fin } au format AAAA-MM
  function lirePeriodeForm(type) {
    if (type === 'mensuelle') {
      const debut = $('debut-mois').value;
      const fin = $('fin-mois').value || null;
      if (!/^\d{4}-\d{2}$/.test(debut)) return { erreur: 'Choisis le mois de début.' };
      if (fin && fin < debut) return { erreur: 'Le mois de fin doit être postérieur ou égal au mois de début.' };
      return { debut, fin };
    }
    const a = Number($('debut-an').value);
    const texteFin = $('fin-an').value.trim();
    const f = texteFin === '' ? null : Number(texteFin);
    if (!Number.isInteger(a) || a < 2000 || a > 2100) return { erreur: 'Année de début invalide.' };
    if (f !== null && (!Number.isInteger(f) || f < a || f > 2100)) {
      return { erreur: "L'année de fin doit être postérieure ou égale à l'année de début." };
    }
    return { debut: `${a}-01`, fin: f === null ? null : `${f}-12` };
  }

  $('form').addEventListener('submit', async evenement => {
    evenement.preventDefault();
    const compteId = Number($('compte').value);
    const type = $('type').value;
    const montant = lireMontant($('montant').value);
    const rubrique = rubriqueIds[rubriqueIds.length - 1] ?? null;

    if (!compteId) return message('Choisis le compte courant.', 'erreur');
    if (!rubrique) return message('Choisis au moins la rubrique de niveau 1.', 'erreur');
    if (!montant || montant < 0) return message('Saisis un montant positif (exemple : 1000,00).', 'erreur');
    const periode = lirePeriodeForm(type);
    if (periode.erreur) return message(periode.erreur, 'erreur');

    const cible = { mois_debut: periode.debut, mois_fin: periode.fin };
    // Pas deux provisions actives (mensuelle ou annuelle) sur le même compte et la même rubrique
    // sur des périodes qui se chevauchent
    const conflit = provisions.find(q => q.id !== enEdition?.id && q.actif
      && q.compte_id === compteId && q.rubrique_id === rubrique && chevauche(q, cible));
    if (conflit) {
      return message(`Une provision existe déjà sur « ${chemin(rubrique)} » pour ${nomCompte(compteId)} ` +
                     `sur une période qui se chevauche (${periodeTexte(conflit)}).`, 'erreur');
    }

    const valeurs = [compteId, rubrique, type, montant, periode.debut, periode.fin,
                     anneeDe(periode.debut), anneeDe(periode.fin)];
    try {
      if (enEdition === null) {
        db.executer(
          `INSERT INTO provisions (compte_id, rubrique_id, type, montant, mois_debut, mois_fin, annee_debut, annee_fin)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, valeurs);
      } else {
        db.executer(
          `UPDATE provisions SET compte_id = ?, rubrique_id = ?, type = ?, montant = ?,
                  mois_debut = ?, mois_fin = ?, annee_debut = ?, annee_fin = ?
           WHERE id = ?`, [...valeurs, enEdition.id]);
      }
    } catch (e) {
      return message(`Enregistrement impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder(`Provision « ${chemin(rubrique)} » ${enEdition === null ? 'ajoutée' : 'modifiée'}.`);
  });

  // ---------- Nouveau montant à partir de… ----------
  function ouvrirNouveau(p) {
    cibleNouveau = p;
    const mensuelle = p.type === 'mensuelle';
    $('bloc-nouveau').hidden = false;
    $('titre-nouveau').textContent = `Nouveau montant — ${chemin(p.rubrique_id)} (${nomCompte(p.compte_id)})`;
    $('aide-nouveau').textContent =
      `Montant actuel : ${euros(p.montant)}${suffixe(p)}, période ${periodeTexte(p)}. ` +
      `L'ancien montant s'arrête ${mensuelle ? 'le mois' : "l'année"} précédent${mensuelle ? '' : 'e'} ` +
      'la date choisie ; le nouveau démarre à cette date.';
    $('nv-montant').value = montantPourSaisie(p.montant);
    $('bloc-nv-mois').hidden = !mensuelle;
    $('bloc-nv-an').hidden = mensuelle;
    $('nv-mois').value = moisActuel > p.mois_debut ? moisActuel : moisDecale(p.mois_debut, 1);
    $('nv-an').value = String(Math.max(now.annee + 1, anneeDe(p.mois_debut) + 1));
    $('titre-nouveau').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('nv-montant').focus({ preventScroll: true });
  }
  $('nv-annuler').addEventListener('click', () => { cibleNouveau = null; $('bloc-nouveau').hidden = true; });

  $('form-nouveau').addEventListener('submit', async evenement => {
    evenement.preventDefault();
    const p = cibleNouveau;
    if (!p) return;
    const montant = lireMontant($('nv-montant').value);
    if (!montant || montant < 0) return message('Saisis un montant positif (exemple : 1100,00).', 'erreur');
    if (montant === p.montant) return message("Le montant est identique à l'actuel.", 'erreur');
    let debut;
    if (p.type === 'mensuelle') {
      debut = $('nv-mois').value;
      if (!/^\d{4}-\d{2}$/.test(debut)) return message('Choisis le mois de départ.', 'erreur');
    } else {
      const a = Number($('nv-an').value);
      if (!Number.isInteger(a) || a < 2000 || a > 2100) return message('Année invalide.', 'erreur');
      debut = `${a}-01`;
    }
    if (debut <= p.mois_debut) {
      return message(`La date doit être postérieure au début de la provision (${libelleDate(p, p.mois_debut)}). ` +
                     'Pour corriger le montant depuis le début, utilise « Modifier ».', 'erreur');
    }
    if (p.mois_fin && debut > p.mois_fin) {
      return message(`Cette provision se termine en ${libelleDate(p, p.mois_fin)} : ` +
                     'change plutôt le montant de la provision suivante.', 'erreur');
    }
    const finAncienne = moisDecale(debut, -1);
    try {
      db.executer('BEGIN');
      db.executer('UPDATE provisions SET mois_fin = ?, annee_fin = ? WHERE id = ?',
                  [finAncienne, anneeDe(finAncienne), p.id]);
      db.executer(
        `INSERT INTO provisions (compte_id, rubrique_id, type, montant, mois_debut, mois_fin, annee_debut, annee_fin, actif)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [p.compte_id, p.rubrique_id, p.type, montant, debut, p.mois_fin, anneeDe(debut), anneeDe(p.mois_fin), p.actif]);
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Changement impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder(`« ${chemin(p.rubrique_id)} » : ${euros(montant)}${suffixe(p)} à partir de ${libelleDate(p, debut)}.`);
  });

  // ---------- Compte affiché et mois analysé ----------
  // Le champ mois envoie un « change » à chaque chiffre tapé ou à chaque flèche : on attend que la saisie
  // soit stable avant de recalculer, puis on remet le curseur dans le champ et la page à sa position.
  $('filtre-compte').append(option('', 'Tous les comptes'),
    ...courants.map(c => option(String(c.id), c.actif ? c.nom : `${c.nom} (inactif)`)));
  $('filtre-compte').value = etat.compte;
  $('mois').value = etat.mois;

  function recalculer(champ) {
    etat.focus = champ;
    etat.defilement = window.scrollY;
    afficherProvisions(conteneur);
  }
  let minuteur = null;
  const plusTard = action => { clearTimeout(minuteur); minuteur = setTimeout(action, DELAI_SAISIE); };

  $('filtre-compte').addEventListener('change', () => { etat.compte = $('filtre-compte').value; recalculer('filtre-compte'); });
  $('mois').addEventListener('change', () => plusTard(() => {
    const v = $('mois').value;
    if (!/^\d{4}-\d{2}$/.test(v) || v === etat.mois) return;
    etat.mois = v;
    recalculer('mois');
  }));

  $('aide-analyse').textContent =
    "Effet sur le mois : l'argent mis de côté ce mois-ci. Mensuelle : ce qu'il reste à dépenser sur le mois " +
    '(0 pour un mois terminé). Annuelle : 1/12 du montant chaque mois ; le mois d\'une dépense, la provision la ' +
    'compense (montant en vert, « + »). Le dépassement d\'une sous-rubrique remonte sur la provision de sa rubrique parente.';
  $('vide').hidden = affichees.length > 0;
  $('vide').textContent = provisions.length === 0
    ? "Aucune provision pour l'instant."
    : 'Aucune provision pour ce compte.';

  // ---------- Tableaux : mensuelles puis annuelles ----------
  function remplirTableau(type) {
    const mensuelle = type === 'mensuelle';
    const liste = affichees.filter(p => p.type === type);
    const entetes = [['Compte'], ['Rubrique'], ['Montant', 'num'], ['Période'],
      [mensuelle ? `Dépensé (${libelleMois})` : `Dépensé (${annee})`, 'num'],
      [mensuelle ? `Provision (${libelleMois})` : `Provision (${annee})`, 'num'],
      [`Effet sur ${libelleMois}`, 'num'], ['Statut'], ['Actions', 'col-actions']];
    $(`entetes-${type}`).replaceChildren(...entetes.map(([texte, classe]) => creer('th', classe, texte)));
    $(`vide-${type}`).hidden = liste.length > 0 || affichees.length === 0;
    $(`vide-${type}`).textContent = mensuelle ? 'Aucune provision mensuelle.' : 'Aucune provision annuelle.';

    const totaux = { depense: 0, prevu: 0, effet: 0 };
    let nbCalculees = 0;
    for (const p of liste) {
      const calcul = calculs.get(p.id); // absent si inactive ou hors période pour l'année analysée
      const c = calcul && calcul.couvert[moisIdx] ? calcul : (calcul && !mensuelle ? calcul : null);
      const tr = document.createElement('tr');
      if (!p.actif || statut(p) === 'Terminée') tr.className = 'inactif';
      const tdRubrique = creer('td', null, nomRubrique(p.rubrique_id));
      tdRubrique.title = chemin(p.rubrique_id); // chemin complet au survol
      tr.append(
        creer('td', null, nomCompte(p.compte_id)),
        tdRubrique,
        creer('td', 'num', `${euros(p.montant)}${suffixe(p)}`),
        creer('td', null, periodeTexte(p)));
      if (c) {
        nbCalculees++;
        const depense = mensuelle ? c.depenses[moisIdx] : c.depenseAn;
        const prevu = mensuelle ? c.prevu[moisIdx] : c.prevuAn;
        const effet = c.effet[moisIdx];
        totaux.depense += depense;
        totaux.prevu += prevu;
        totaux.effet += effet;
        const remonte = mensuelle ? c.remonte[moisIdx] : c.remonteAn;
        const garde = mensuelle ? c.garde[moisIdx] : c.depenseAn;
        const tdDepense = creer('td', garde > (mensuelle ? c.charge[moisIdx] : c.prevuAn) ? 'num negatif' : 'num',
                                euros(depense));
        if (remonte > 0) tdDepense.title = `Dont ${euros(remonte)} remontés à la provision parente`;
        tr.append(tdDepense, creer('td', 'num', euros(prevu)), celluleEffet(effet));
      } else {
        for (let k = 0; k < 3; k++) tr.append(creer('td', 'num discret', '—'));
      }
      tr.append(creer('td', null, statut(p)));
      const tdActions = creer('td', 'col-actions');
      const actions = creer('div', 'actions-ligne');
      const btnDetail = bouton('Détail', 'petit secondaire', () => afficherDetail(p));
      btnDetail.disabled = !calcul;
      const btnNouveau = bouton('Nouveau montant', 'petit secondaire', () => ouvrirNouveau(p));
      btnNouveau.disabled = !p.actif;
      actions.append(
        btnDetail,
        btnNouveau,
        bouton('Modifier', 'petit secondaire', () => modeModification(p)),
        bouton(p.actif ? 'Désactiver' : 'Réactiver', 'petit secondaire', () => basculerActif(p)),
        bouton('Supprimer', 'petit danger', () => supprimer(p)));
      tdActions.append(actions);
      tr.append(tdActions);
      $(`liste-${type}`).append(tr);
    }
    if (nbCalculees > 0) {
      const tr = document.createElement('tr');
      tr.className = 'ligne-total';
      const libelle = creer('td', null, 'Total');
      libelle.colSpan = 4;
      tr.append(libelle, creer('td', 'num', euros(totaux.depense)), creer('td', 'num', euros(totaux.prevu)),
                celluleEffet(totaux.effet), creer('td'), creer('td'));
      $(`total-${type}`).append(tr);
    }
  }
  remplirTableau('mensuelle');
  remplirTableau('annuelle');

  // ---------- Export Excel (mêmes colonnes que l'import) ----------
  function exporter() {
    if (affichees.length === 0) return message('Aucune provision à exporter.', 'erreur');
    if (!window.XLSX) {
      return message("Export impossible : la bibliothèque lib/xlsx.full.min.js n'est pas chargée.", 'erreur');
    }
    const lignes = affichees.map(p => {
      const n = noms(p.rubrique_id);
      const annuelle = p.type === 'annuelle';
      return [
        nomCompte(p.compte_id), n[0] ?? '', n[1] ?? '', n[2] ?? '',
        libelleType(p.type), p.montant / 100,
        annuelle ? anneeDe(p.mois_debut) : p.mois_debut,
        p.mois_fin ? (annuelle ? anneeDe(p.mois_fin) : p.mois_fin) : '',
        p.actif ? 'Active' : 'Inactive',
      ];
    });
    const XLSX = window.XLSX;
    const feuille = XLSX.utils.aoa_to_sheet([
      ['Compte', 'Niveau 1', 'Niveau 2', 'Niveau 3', 'Type', 'Montant', 'Début', 'Fin', 'Statut'],
      ...lignes]);
    const classeur = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(classeur, feuille, 'Provisions');
    const date = new Date().toLocaleDateString('sv'); // AAAA-MM-JJ
    XLSX.writeFile(classeur, `provisions_${date}.xlsx`);
    message(`${affichees.length} provision(s) exportée(s).`, 'succes');
  }
  $('exporter').addEventListener('click', exporter);

  // ---------- Détail mois par mois ----------
  function afficherDetail(p) {
    const c = calculs.get(p.id);
    if (!c) return;
    $('bloc-detail').hidden = false;
    $('titre-detail').textContent = `${chemin(p.rubrique_id)} — ${nomCompte(p.compte_id)} — ${annee}`;
    const remontee = c.remonteAn > 0 ? ` ${euros(c.remonteAn)} de dépassement remontés à la provision parente.` : '';
    if (p.type === 'annuelle') {
      $('resume-detail').textContent = (annee < now.annee
        ? `Année terminée : ${euros(c.depenseAn)} dépensés sur ${euros(p.montant)}. ` +
          `${euros(c.libereAn)} libérés en décembre${c.reporteAn > 0 ? `, ${euros(c.reporteAn)} reportés en réserve` : ''}.`
        : `Provision annuelle de ${euros(p.montant)}, lissée à ${euros(c.prevu[0])} par mois : ` +
          `${euros(c.depenseAn)} dépensés, compensés le mois de la dépense ; ` +
          (c.depassementAn > 0
            ? `dépassement de ${euros(c.depassementAn)} réparti sur les mois restants.`
            : `reste ${euros(c.restantAnnee)} sur l'année.`)) + remontee;
    } else {
      $('resume-detail').textContent =
        `Provision mensuelle de ${euros(p.montant)} : ${euros(c.depenseAn)} dépensés sur ${annee}, ` +
        `reste ${euros(c.restantAnnee)} sur le mois en cours et les mois à venir.${remontee}`;
    }
    const historique = provisions
      .filter(q => q.compte_id === p.compte_id && q.rubrique_id === p.rubrique_id)
      .sort((a, b) => a.mois_debut.localeCompare(b.mois_debut));
    $('historique').replaceChildren(...historique.map(q => creer('li', q.id === p.id ? 'fort' : null,
      `${periodeTexte(q)} : ${euros(q.montant)}${suffixe(q)} (${libelleType(q.type)}, ${statut(q).toLowerCase()})`)));
    const lignes = MOIS.map((nom, m) => {
      const tr = document.createElement('tr');
      if (m === moisIdx) tr.className = 'selection';
      if (!c.couvert[m]) {
        tr.append(creer('td', 'discret', nom), ...Array.from({ length: 5 }, () => creer('td', 'num discret', '—')));
        return tr;
      }
      tr.append(
        creer('td', null, nom),
        creer('td', 'num', euros(c.prevu[m])),
        creer('td', c.garde[m] > c.charge[m] ? 'num negatif' : 'num', euros(c.depenses[m])),
        creer('td', c.remonte[m] > 0 ? 'num' : 'num discret', euros(c.remonte[m])),
        creer('td', 'num', euros(c.charge[m])),
        celluleEffet(c.effet[m]));
      return tr;
    });
    const total = document.createElement('tr');
    total.className = 'ligne-total';
    total.append(
      creer('td', null, 'Total'),
      creer('td', 'num', euros(c.prevuAn)),
      creer('td', 'num', euros(somme(c.depenses))),
      creer('td', 'num', euros(c.remonteAn)),
      creer('td', 'num', euros(somme(c.charge))),
      celluleEffet(somme(c.effet)));
    $('detail').replaceChildren(...lignes, total);
    $('titre-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('fermer-detail').addEventListener('click', () => { $('bloc-detail').hidden = true; });

  // ---------- Activer / supprimer ----------
  async function basculerActif(p) {
    db.executer('UPDATE provisions SET actif = 1 - actif WHERE id = ?', [p.id]);
    await sauvegarder(`Provision « ${chemin(p.rubrique_id)} » ${p.actif ? 'désactivée' : 'réactivée'}.`);
  }

  async function supprimer(p) {
    if (!confirm(`Supprimer la provision « ${chemin(p.rubrique_id)} » (${nomCompte(p.compte_id)}, ${periodeTexte(p)}) ?\n\n` +
                 'Les opérations ne sont pas touchées. Cette action est irréversible.')) return;
    try {
      db.executer('DELETE FROM provisions WHERE id = ?', [p.id]);
    } catch (e) {
      return message(`Suppression impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder('Provision supprimée.');
  }

  modeAjout();

  // Après un changement de mois ou de compte : même position dans la page, curseur dans le champ modifié
  if (etat.defilement !== null) {
    window.scrollTo(0, etat.defilement);
    etat.defilement = null;
  }
  if (etat.focus) {
    $(etat.focus)?.focus({ preventScroll: true });
    etat.focus = null;
  }
}
