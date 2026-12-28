import * as db from '../db.js';
import { message, euros, lireMontant, montantPourSaisie } from '../outils.js';
import { TYPES_PROVISION, moisCourant, calculerProvisions } from '../provisions-calcul.js';

const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
              'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const libelleType = v => TYPES_PROVISION.find(t => t.valeur === v)?.libelle ?? v;
const somme = t => t.reduce((s, x) => s + x, 0);

// Période analysée, conservée quand on quitte l'écran
const etat = { mode: 'mois', mois: '', annee: null };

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
  if (!/^\d{4}-\d{2}$/.test(etat.mois)) etat.mois = `${now.annee}-${String(now.mois + 1).padStart(2, '0')}`;
  if (!Number.isInteger(etat.annee)) etat.annee = now.annee;
  const parAnnee = etat.mode === 'annee';
  const annee = parAnnee ? etat.annee : Number(etat.mois.slice(0, 4));
  const moisIdx = parAnnee ? (annee === now.annee ? now.mois : 0) : Number(etat.mois.slice(5, 7)) - 1;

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
        <div class="actions-ligne">
          <a href="#/provisions/import" class="bouton-lien">📥 Importer depuis Excel</a>
          <button type="button" class="bouton-lien" data-ref="exporter">📤 Exporter vers Excel</button>
        </div>
      </div>
      <div class="actions-ligne" style="flex-wrap: wrap; gap: 16px; margin-bottom: 10px;">
        <label class="ligne-label">Analyser
          <select data-ref="mode">
            <option value="mois">un mois</option>
            <option value="annee">une année</option>
          </select>
        </label>
        <label class="ligne-label" data-ref="bloc-mois">Mois <input data-ref="mois" type="month"></label>
        <label class="ligne-label" data-ref="bloc-annee">Année
          <input data-ref="annee" type="number" min="2000" max="2100" style="width: 7em;">
        </label>
      </div>
      <p class="discret aide" data-ref="aide-analyse"></p>
      <p class="message" data-ref="vide" hidden>Aucune provision pour l'instant.</p>
      <div class="defilement">
        <table>
          <thead><tr data-ref="entetes"></tr></thead>
          <tbody data-ref="liste"></tbody>
          <tfoot data-ref="total"></tfoot>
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

  // ---------- Période analysée ----------
  $('mode').value = etat.mode;
  $('mois').value = etat.mois;
  $('annee').value = String(etat.annee);
  $('bloc-mois').hidden = parAnnee;
  $('bloc-annee').hidden = !parAnnee;
  $('mode').addEventListener('change', () => { etat.mode = $('mode').value; afficherProvisions(conteneur); });
  $('mois').addEventListener('change', () => {
    if (!$('mois').value) return;
    etat.mois = $('mois').value;
    afficherProvisions(conteneur);
  });
  $('annee').addEventListener('change', () => {
    const a = Number($('annee').value);
    if (!Number.isInteger(a) || a < 2000 || a > 2100) return message('Année invalide (2000 à 2100).', 'erreur');
    etat.annee = a;
    afficherProvisions(conteneur);
  });
  $('aide-analyse').textContent = parAnnee
    ? `Restant ${annee} : pour une provision annuelle, provision de l'année − dépensé ; pour une provision ` +
      "mensuelle, ce qui reste sur le mois en cours et les mois à venir (les reliquats des mois passés sont libérés). " +
      'Dépassement : dépenses au-delà de la provision.'
    : "Restant (mois) : ce qu'il reste à dépenser sur le mois. Pour une provision annuelle, c'est la part du mois, " +
      "plafonnée par ce qui reste sur l'année.";

  // ---------- Liste ----------
  const entetes = parAnnee
    ? [['Compte'], ['Rubrique'], ['Type'], ['Montant', 'num'], ['Période'],
       [`Provision ${annee}`, 'num'], [`Dépensé ${annee}`, 'num'], [`Restant ${annee}`, 'num'],
       ['Dépassement', 'num'], ['Statut'], ['Actions', 'col-actions']]
    : [['Compte'], ['Rubrique'], ['Type'], ['Montant', 'num'], ['Période'],
       [`Provision ${MOIS[moisIdx].toLowerCase()} ${annee}`, 'num'], ['Dépensé (mois)', 'num'],
       ['Restant (mois)', 'num'], [`Dépensé / prévu ${annee}`, 'num'], ['Statut'], ['Actions', 'col-actions']];
  $('entetes').replaceChildren(...entetes.map(([texte, classe]) => creer('th', classe, texte)));
  $('vide').hidden = provisions.length > 0;

  // Les 3 ou 4 colonnes chiffrées de la période analysée
  const valeurs = c => (parAnnee
    ? [c.prevuAn, c.depenseAn, c.restantAnnee, c.depassementAn]
    : [c.prevu[moisIdx], c.depenses[moisIdx], c.restantMois]);
  const totaux = parAnnee ? [0, 0, 0, 0] : [0, 0, 0];
  const totauxAn = { depense: 0, prevu: 0 };
  let nbCalculees = 0;

  for (const p of provisions) {
    const c = calculs.get(p.id); // absent si inactive ou hors période pour l'année analysée
    const tr = document.createElement('tr');
    if (!p.actif) tr.className = 'inactif';
    const suffixe = p.type === 'annuelle' ? ' / an' : ' / mois';

    tr.append(
      creer('td', null, nomCompte(p.compte_id)),
      creer('td', null, chemin(p.rubrique_id)),
      creer('td', null, libelleType(p.type)),
      creer('td', 'num', `${euros(p.montant)}${suffixe}`),
      creer('td', null, `${p.annee_debut} → ${p.annee_fin ?? '…'}`));

    if (c) {
      nbCalculees++;
      const v = valeurs(c);
      v.forEach((x, k) => { totaux[k] += x; });
      if (parAnnee) {
        tr.append(
          creer('td', 'num', euros(v[0])),
          creer('td', v[1] > v[0] ? 'num negatif' : 'num', euros(v[1])),
          creer('td', v[2] === 0 ? 'num discret' : 'num fort', euros(v[2])),
          creer('td', v[3] > 0 ? 'num negatif' : 'num discret', euros(v[3])));
      } else {
        totauxAn.depense += c.depenseAn;
        totauxAn.prevu += c.prevuAn;
        tr.append(
          creer('td', 'num', euros(v[0])),
          creer('td', v[1] > c.charge[moisIdx] ? 'num negatif' : 'num', euros(v[1])),
          creer('td', v[2] === 0 ? 'num discret' : 'num fort', euros(v[2])),
          creer('td', c.depenseAn > c.prevuAn ? 'num negatif' : 'num',
                `${euros(c.depenseAn)} / ${euros(c.prevuAn)}`));
      }
    } else {
      for (let k = 0; k < 4; k++) tr.append(creer('td', 'num discret', '—'));
    }
    tr.append(creer('td', null, p.actif ? 'Active' : 'Inactive'));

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

  // Ligne de total (provisions calculées sur la période)
  if (nbCalculees > 0) {
    const tr = document.createElement('tr');
    tr.className = 'ligne-total';
    const libelle = creer('td', null, 'Total');
    libelle.colSpan = 5;
    tr.append(libelle, ...totaux.map(x => creer('td', 'num', euros(x))));
    if (!parAnnee) tr.append(creer('td', 'num', `${euros(totauxAn.depense)} / ${euros(totauxAn.prevu)}`));
    tr.append(creer('td'), creer('td'));
    $('total').append(tr);
  }

  // ---------- Export Excel (mêmes colonnes que l'import) ----------
  function exporter() {
    if (provisions.length === 0) return message('Aucune provision à exporter.', 'erreur');
    if (!window.XLSX) {
      return message("Export impossible : la bibliothèque lib/xlsx.full.min.js n'est pas chargée.", 'erreur');
    }
    const lignes = provisions.map(p => {
      const n = noms(p.rubrique_id);
      return [
        nomCompte(p.compte_id), n[0] ?? '', n[1] ?? '', n[2] ?? '',
        libelleType(p.type), p.montant / 100,
        p.annee_debut, p.annee_fin ?? '',
        p.actif ? 'Active' : 'Inactive',
      ];
    });
    const XLSX = window.XLSX;
    const feuille = XLSX.utils.aoa_to_sheet([
      ['Compte', 'Niveau 1', 'Niveau 2', 'Niveau 3', 'Type', 'Montant', 'Année début', 'Année fin', 'Statut'],
      ...lignes]);
    const classeur = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(classeur, feuille, 'Provisions');
    const date = new Date().toLocaleDateString('sv'); // AAAA-MM-JJ
    XLSX.writeFile(classeur, `provisions_${date}.xlsx`);
    message(`${provisions.length} provision(s) exportée(s).`, 'succes');
  }
  $('exporter').addEventListener('click', exporter);

  // ---------- Détail mois par mois ----------
  function afficherDetail(p) {
    const c = calculs.get(p.id);
    if (!c) return;
    $('bloc-detail').hidden = false;
    $('titre-detail').textContent = `${chemin(p.rubrique_id)} — ${nomCompte(p.compte_id)} — ${annee}`;
    $('resume-detail').textContent = p.type === 'annuelle'
      ? `Provision annuelle de ${euros(p.montant)} : ${euros(c.depenseAn)} dépensés, ` +
        (c.depassementAn > 0
          ? `dépassement de ${euros(c.depassementAn)} réparti sur les mois restants.`
          : `reste ${euros(c.restantAnnee)} sur l'année.`)
      : `Provision mensuelle de ${euros(p.montant)} : ${euros(c.depenseAn)} dépensés sur l'année, ` +
        `reste ${euros(c.restantAnnee)} sur le mois en cours et les mois à venir.`;

    const surligne = !parAnnee || annee === now.annee;
    const lignes = MOIS.map((nom, m) => {
      const tr = document.createElement('tr');
      if (surligne && m === moisIdx) tr.className = 'selection';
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
    total.append(
      creer('td', null, 'Total'),
      creer('td', 'num', euros(somme(c.prevu))),
      creer('td', 'num', euros(c.depenseAn)),
      creer('td', 'num', euros(somme(c.charge))),
      creer('td', 'num', euros(c.restantAnnee)));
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