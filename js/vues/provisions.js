import * as db from '../db.js';
import { message, euros, lireMontant, montantPourSaisie } from '../outils.js';
import { TYPES_PROVISION, moisCourant, calculerProvisions, calculerResteAVivre } from '../provisions-calcul.js';

const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
              'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const libelleType = v => TYPES_PROVISION.find(t => t.valeur === v)?.libelle ?? v;

// Mois analysé (AAAA-MM), conservé quand on quitte l'écran
const etat = { mois: '' };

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

export function afficherProvisions(conteneur) {
  const now = moisCourant();
  const moisActuel = `${now.annee}-${String(now.mois + 1).padStart(2, '0')}`;
  if (!/^\d{4}-\d{2}$/.test(etat.mois)) etat.mois = moisActuel;
  const annee = Number(etat.mois.slice(0, 4));
  const moisIdx = Number(etat.mois.slice(5, 7)) - 1;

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
  const chemin = id => {
    const noms = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) noms.unshift(r.nom);
    return noms.join(' › ');
  };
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
    'SELECT id, compte_id, rubrique_id, type, montant, annee_debut, annee_fin, actif FROM provisions');
  provisions.sort((a, b) => b.actif - a.actif
    || nomCompte(a.compte_id).localeCompare(nomCompte(b.compte_id), 'fr')
    || chemin(a.rubrique_id).localeCompare(chemin(b.rubrique_id), 'fr', { sensitivity: 'base' }));
  const calculs = new Map(calculerProvisions(annee, moisIdx).map(p => [p.id, p]));

  let enEdition = null;  // provision en cours de modification
  let rubriqueIds = [];  // [N1, N2, N3]

  conteneur.innerHTML = `
    <p><a href="#/" class="retour">← Retour à l'accueil</a></p>
    <section>
      <h2>Reste à vivre — ${MOIS[now.mois]} ${now.annee}</h2>
      <p class="discret aide">
        Solde actuel + opérations prévues pas encore passées (jusqu'à ce mois) − provisions restantes du mois.
      </p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Compte</th><th class="num">Solde actuel</th><th class="num">Prévues non passées</th>
            <th class="num">Provisions restantes</th><th class="num">Reste à vivre</th>
          </tr></thead>
          <tbody data-ref="rav"></tbody>
        </table>
      </div>
    </section>

    <section>
      <h2 data-ref="titre-form">Ajouter une provision</h2>
      <form data-ref="form" class="form-operation" novalidate>
        <div class="grille">
          <label>Compte courant <select data-ref="compte"></select></label>
          <label>Type <select data-ref="type"></select></label>
          <label><span data-ref="libelle-montant">Montant mensuel (€)</span>
            <input data-ref="montant" type="text" inputmode="decimal" placeholder="1000,00">
          </label>
          <label>Année de début <input data-ref="debut" type="number" min="2000" max="2100"></label>
          <label>Année de fin (facultatif) <input data-ref="fin" type="number" min="2000" max="2100"></label>
        </div>
        <div class="grille">
          <label>Rubrique — niveau 1 <select data-ref="n1"></select></label>
          <label>Niveau 2 (facultatif) <select data-ref="n2"></select></label>
          <label>Niveau 3 (facultatif) <select data-ref="n3"></select></label>
        </div>
        <p class="discret aide">
          La provision couvre la rubrique choisie et toutes ses sous-rubriques. Pour changer un montant
          à partir d'une année, mets une année de fin sur l'ancienne provision et crée-en une nouvelle.
        </p>
        <div class="boutons-form">
          <button type="submit" data-ref="valider">Ajouter</button>
          <button type="button" class="secondaire" data-ref="annuler" hidden>Annuler</button>
        </div>
      </form>
    </section>

    <section>
      <div class="entete-section">
        <h2>Provisions</h2>
        <label class="ligne-label">Mois analysé <input data-ref="mois" type="month"></label>
      </div>
      <p class="message" data-ref="vide" hidden>Aucune provision pour l'instant.</p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Compte</th><th>Rubrique</th><th>Type</th><th class="num">Montant</th><th>Période</th>
            <th class="num" data-ref="th-mois">Provision du mois</th><th class="num">Dépensé (mois)</th>
            <th class="num">Restant (mois)</th><th class="num">Dépensé / prévu (année)</th>
            <th>Statut</th><th class="col-actions">Actions</th>
          </tr></thead>
          <tbody data-ref="liste"></tbody>
        </table>
      </div>
    </section>

    <section data-ref="bloc-detail" hidden>
      <div class="entete-section">
        <h2 data-ref="titre-detail"></h2>
        <button type="button" class="petit secondaire" data-ref="fermer-detail">Fermer</button>
      </div>
      <p class="aide" data-ref="resume-detail"></p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Mois</th><th class="num">Provision</th><th class="num">Dépensé</th>
            <th class="num">Charge retenue</th><th class="num">Restant</th>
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

  // ---------- Reste à vivre ----------
  for (const c of calculerResteAVivre()) {
    const tr = document.createElement('tr');
    tr.append(
      creer('td', null, c.nom),
      creer('td', c.solde < 0 ? 'num negatif' : 'num', euros(c.solde)),
      creer('td', c.prevues < 0 ? 'num negatif' : 'num', euros(c.prevues)),
      creer('td', 'num', euros(-c.provisions)),
      creer('td', c.reste < 0 ? 'num negatif fort' : 'num fort', euros(c.reste)));
    $('rav').append(tr);
  }

  // ---------- Formulaire ----------
  $('compte').append(option('', '— Choisir —'),
    ...courants.filter(c => c.actif).map(c => option(String(c.id), c.nom)));
  $('type').append(...TYPES_PROVISION.map(t => option(t.valeur, t.libelle)));

  function majLibelleMontant() {
    $('libelle-montant').textContent = $('type').value === 'annuelle' ? 'Montant annuel (€)' : 'Montant mensuel (€)';
  }
  $('type').addEventListener('change', majLibelleMontant);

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
    $('debut').value = String(now.annee);
    rubriqueIds = [];
    majCascade();
    majLibelleMontant();
    $('titre-form').textContent = 'Ajouter une provision';
    $('valider').textContent = 'Ajouter';
    $('annuler').hidden = true;
  }

  function modeModification(p) {
    enEdition = p;
    $('compte').value = String(p.compte_id);
    $('type').value = p.type;
    $('montant').value = montantPourSaisie(p.montant);
    $('debut').value = String(p.annee_debut);
    $('fin').value = p.annee_fin ? String(p.annee_fin) : '';
    rubriqueIds = ancetres(p.rubrique_id).filter(id => parId.get(id)?.actif);
    majCascade();
    majLibelleMontant();
    $('titre-form').textContent = `Modifier la provision « ${chemin(p.rubrique_id)} »`;
    $('valider').textContent = 'Enregistrer';
    $('annuler').hidden = false;
    $('titre-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('annuler').addEventListener('click', modeAjout);

  $('form').addEventListener('submit', async evenement => {
    evenement.preventDefault();
    const compteId = Number($('compte').value);
    const type = $('type').value;
    const montant = lireMontant($('montant').value);
    const rubrique = rubriqueIds[rubriqueIds.length - 1] ?? null;
    const debut = Number($('debut').value);
    const fin = $('fin').value.trim() === '' ? null : Number($('fin').value);

    if (!compteId) return message('Choisis le compte courant.', 'erreur');
    if (!rubrique) return message('Choisis au moins la rubrique de niveau 1.', 'erreur');
    if (!montant || montant < 0) return message('Saisis un montant positif (exemple : 1000,00).', 'erreur');
    if (!Number.isInteger(debut) || debut < 2000 || debut > 2100) return message('Année de début invalide.', 'erreur');
    if (fin !== null && (!Number.isInteger(fin) || fin < debut || fin > 2100)) {
      return message("L'année de fin doit être postérieure ou égale à l'année de début.", 'erreur');
    }

    // Pas deux provisions actives sur le même compte et la même rubrique pour une même année
    const conflit = provisions.find(q => q.id !== enEdition?.id && q.actif
      && q.compte_id === compteId && q.rubrique_id === rubrique
      && q.annee_debut <= (fin ?? 9999) && (q.annee_fin ?? 9999) >= debut);
    if (conflit) {
      return message(`Une provision existe déjà sur « ${chemin(rubrique)} » pour ${nomCompte(compteId)} ` +
                     `sur cette période (${conflit.annee_debut} → ${conflit.annee_fin ?? '…'}).`, 'erreur');
    }

    try {
      if (enEdition === null) {
        db.executer(
          `INSERT INTO provisions (compte_id, rubrique_id, type, montant, annee_debut, annee_fin)
           VALUES (?, ?, ?, ?, ?, ?)`, [compteId, rubrique, type, montant, debut, fin]);
      } else {
        db.executer(
          `UPDATE provisions SET compte_id = ?, rubrique_id = ?, type = ?, montant = ?, annee_debut = ?, annee_fin = ?
           WHERE id = ?`, [compteId, rubrique, type, montant, debut, fin, enEdition.id]);
      }
    } catch (e) {
      return message(`Enregistrement impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder(`Provision « ${chemin(rubrique)} » ${enEdition === null ? 'ajoutée' : 'modifiée'}.`);
  });

  // ---------- Liste ----------
  $('mois').value = etat.mois;
  $('mois').addEventListener('change', () => {
    if (!$('mois').value) return;
    etat.mois = $('mois').value;
    afficherProvisions(conteneur);
  });
  $('th-mois').textContent = `Provision ${MOIS[moisIdx].toLowerCase()}`;
  $('vide').hidden = provisions.length > 0;

  for (const p of provisions) {
    const c = calculs.get(p.id); // absent si inactive ou hors période pour l'année analysée
    const tr = document.createElement('tr');
    if (!p.actif) tr.className = 'inactif';
    const suffixe = p.type === 'annuelle' ? ' / an' : ' / mois';
    const depMois = c ? c.depenses[moisIdx] : null;

    tr.append(
      creer('td', null, nomCompte(p.compte_id)),
      creer('td', null, chemin(p.rubrique_id)),
      creer('td', null, libelleType(p.type)),
      creer('td', 'num', `${euros(p.montant)}${suffixe}`),
      creer('td', null, `${p.annee_debut} → ${p.annee_fin ?? '…'}`),
      creer('td', 'num', c ? euros(c.prevu[moisIdx]) : '—'),
      creer('td', c && depMois > c.charge[moisIdx] - c.restant[moisIdx] && depMois > c.prevu[moisIdx] ? 'num negatif' : 'num',
            c ? euros(depMois) : '—'),
      creer('td', c ? (c.restantMois === 0 ? 'num discret' : 'num fort') : 'num', c ? euros(c.restantMois) : '—'),
      creer('td', c && c.depenseAn > c.prevuAn ? 'num negatif' : 'num',
            c ? `${euros(c.depenseAn)} / ${euros(c.prevuAn)}` : '—'),
      creer('td', null, p.actif ? 'Active' : 'Inactive'));

    const tdActions = creer('td', 'col-actions');
    const actions = creer('div', 'actions-ligne');
    const btnDetail = bouton('Détail', 'petit secondaire', () => afficherDetail(p));
    btnDetail.disabled = !c;
    actions.append(
      btnDetail,
      bouton('Modifier', 'petit secondaire', () => modeModification(p)),
      bouton(p.actif ? 'Désactiver' : 'Réactiver', 'petit secondaire', () => basculerActif(p)),
      bouton('Supprimer', 'petit danger', () => supprimer(p)));
    tdActions.append(actions);
    tr.append(tdActions);
    $('liste').append(tr);
  }

  // ---------- Détail mois par mois ----------
  function afficherDetail(p) {
    const c = calculs.get(p.id);
    if (!c) return;
    $('bloc-detail').hidden = false;
    $('titre-detail').textContent = `${chemin(p.rubrique_id)} — ${nomCompte(p.compte_id)} — ${annee}`;
    $('resume-detail').textContent = p.type === 'annuelle'
      ? `Provision annuelle de ${euros(p.montant)} : ${euros(c.depenseAn)} dépensés, ` +
        (c.depenseAn > c.prevuAn
          ? `dépassement de ${euros(c.depenseAn - c.prevuAn)} réparti sur les mois restants.`
          : `reste ${euros(c.restantAn)} sur l'année.`)
      : `Provision mensuelle de ${euros(p.montant)} : ce qui n'est pas dépensé dans le mois est libéré à la fin du mois.`;

    const lignes = MOIS.map((nom, m) => {
      const tr = document.createElement('tr');
      if (m === moisIdx) tr.className = 'selection';
      tr.append(
        creer('td', null, nom),
        creer('td', 'num', euros(c.prevu[m])),
        creer('td', c.depenses[m] > c.charge[m] ? 'num negatif' : 'num', euros(c.depenses[m])),
        creer('td', 'num', euros(c.charge[m])),
        creer('td', 'num', euros(c.restant[m])));
      return tr;
    });
    const total = document.createElement('tr');
    total.className = 'ligne-total';
    const somme = t => t.reduce((s, x) => s + x, 0);
    total.append(
      creer('td', null, 'Total'),
      creer('td', 'num', euros(somme(c.prevu))),
      creer('td', 'num', euros(c.depenseAn)),
      creer('td', 'num', euros(somme(c.charge))),
      creer('td', 'num', c.restantAn !== null ? euros(c.restantAn) : '—'));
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
    if (!confirm(`Supprimer la provision « ${chemin(p.rubrique_id)} » (${nomCompte(p.compte_id)}) ?\n\n` +
                 'Les opérations ne sont pas touchées. Cette action est irréversible.')) return;
    try {
      db.executer('DELETE FROM provisions WHERE id = ?', [p.id]);
    } catch (e) {
      return message(`Suppression impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder('Provision supprimée.');
  }

  modeAjout();
}