import * as db from '../db.js';
import { message, euros, lireMontant, montantPourSaisie, dateFr } from '../outils.js';

// Volet de modification d'une opération (dépense ou revenu), réutilisable sur plusieurs pages.
// Même fonctionnement que le volet du « Suivi des opérations » :
// montant, date banque (vide = prévue), rubrique, détail et répartition par mois ;
// la part prise dans une réserve ne change pas ; les remboursements suivent la rubrique,
// le détail et la répartition (au prorata).

const aujourdhui = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-JJ
const moisFr = iso => (iso ? `${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—');
function decalerMois(mois, n) {
  const [a, m] = mois.split('-').map(Number);
  const d = new Date(a, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
// Répartit un montant (centimes, éventuellement négatif) au prorata ; le reste va sur le dernier
function repartir(montant, poids) {
  if (poids.every(p => p === 0)) poids = poids.map(() => 1);
  const totalPoids = poids.reduce((s, p) => s + p, 0);
  const parts = poids.map(p => Math.trunc(montant * p / totalPoids));
  parts[parts.length - 1] += montant - parts.reduce((s, p) => s + p, 0);
  return parts;
}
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
function champ(libelle, element) {
  const label = creer('label');
  label.append(document.createTextNode(libelle), element);
  return label;
}
// Toutes les rubriques (actives ou non) avec leurs enfants
function chargerRubriques() {
  const toutes = db.lire('SELECT id, nom, parent_id, actif FROM rubriques');
  const parId = new Map(toutes.map(r => [r.id, { ...r, enfants: [] }]));
  for (const r of parId.values()) parId.get(r.parent_id)?.enfants.push(r);
  const tri = (a, b) => a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' });
  for (const r of parId.values()) r.enfants.sort(tri);
  const racines = [...parId.values()].filter(r => r.parent_id === null).sort(tri);
  const ancetres = id => {
    const ids = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) ids.unshift(r.id);
    return ids;
  };
  return { racines, parId, ancetres };
}

/**
 * Ouvre le volet de modification de l'opération operationId dans la zone donnée.
 * options : { onEnregistre: async texte => …, onFermer: () => … }
 */
export function ouvrirEditionOperation(zone, operationId, options = {}) {
  const o = db.lire(`
    SELECT o.id, o.statut, o.montant_total, o.montant_estime, o.date_banque, o.libelle_bancaire,
           o.operation_liee_id, o.contrepartie_id, c.nom AS compte,
           (SELECT MIN(l.mois_imputation) FROM lignes_operation l WHERE l.operation_id = o.id) AS mois_debut,
           (SELECT l.rubrique_id FROM lignes_operation l WHERE l.operation_id = o.id ORDER BY l.ordre LIMIT 1) AS rubrique_id,
           (SELECT l.libelle_detail FROM lignes_operation l WHERE l.operation_id = o.id ORDER BY l.ordre LIMIT 1) AS detail,
           (SELECT COUNT(*) FROM operations r WHERE r.operation_liee_id = o.id) AS nb_liees
    FROM operations o
    JOIN comptes c ON c.id = o.compte_id
    WHERE o.id = ?`, [operationId])[0];
  if (!o) return message('Opération introuvable.', 'erreur');
  if (o.contrepartie_id !== null) {
    return message('Les mouvements entre comptes se modifient dans « Suivi des opérations ».', 'erreur');
  }
  const { racines, parId, ancetres } = chargerRubriques();
  const signe = o.montant_total < 0 ? -1 : 1;
  let rubriqueIds = o.rubrique_id ? ancetres(o.rubrique_id) : [];
  let compteur = 0;
  let lignesAuto = true;

  zone.hidden = false;
  zone.innerHTML = `
    <div class="entete-section">
      <h2 data-ref="e-titre"></h2>
      <button type="button" class="petit secondaire" data-ref="e-fermer">Fermer</button>
    </div>
    <p class="discret aide" data-ref="e-infos"></p>
    <form data-ref="e-form" class="form-operation" novalidate>
      <div class="grille">
        <label>Montant (€) <input data-ref="e-montant" type="text" inputmode="decimal"></label>
        <label>Date banque (vide = prévue) <input data-ref="e-date" type="date"></label>
      </div>
      <div class="grille grille-rubrique" data-ref="e-bloc-rubrique">
        <label>Niveau 1 <select data-ref="e-n1"></select></label>
        <label>Niveau 2 <select data-ref="e-n2"></select></label>
        <label>Niveau 3 <select data-ref="e-n3"></select></label>
        <label>Détail <input data-ref="e-detail" type="text" maxlength="200"></label>
      </div>
      <div data-ref="e-bloc-lignes" style="margin-top: 14px">
        <p class="discret aide" data-ref="e-aide-reserve" hidden></p>
        <div data-ref="e-lignes"></div>
        <div class="pied-lignes a-droite">
          <span data-ref="e-reste" class="reste" aria-live="polite"></span>
        </div>
        <p class="discret aide" data-ref="e-aide-remb" hidden></p>
      </div>
      <div class="boutons-form">
        <button type="submit">Enregistrer</button>
        <button type="button" class="secondaire" data-ref="e-aujourdhui">Passée aujourd'hui</button>
        <button type="button" class="secondaire" data-ref="e-annuler">Annuler</button>
      </div>
    </form>`;
  const $ = ref => zone.querySelector(`[data-ref="${ref}"]`);
  const fermer = () => {
    zone.hidden = true;
    zone.replaceChildren();
    options.onFermer?.();
  };
  $('e-fermer').addEventListener('click', fermer);
  $('e-annuler').addEventListener('click', fermer);
  $('e-aujourdhui').addEventListener('click', () => { $('e-date').value = aujourdhui(); });

  $('e-titre').textContent = o.statut === 'prevue' ? 'Modifier ou pointer une opération prévue' : 'Modifier une opération';
  $('e-infos').textContent = [
    o.compte,
    o.libelle_bancaire,
    o.montant_total < 0 ? 'dépense' : 'revenu',
  ].filter(Boolean).join(' · ');
  $('e-montant').value = montantPourSaisie(Math.abs(o.montant_total));
  $('e-date').value = o.date_banque ?? '';
  $('e-detail').value = o.detail ?? '';

  const enBase = db.lire(
    `SELECT id, montant, mois_imputation, reserve_id FROM lignes_operation
     WHERE operation_id = ? ORDER BY mois_imputation, ordre`, [o.id]);
  const lignesOrigine = enBase.filter(l => l.reserve_id === null);
  const partReserve = enBase.filter(l => l.reserve_id !== null).reduce((s, l) => s + l.montant, 0);
  const avecLignes = enBase.length > 0;
  $('e-bloc-rubrique').hidden = !avecLignes;
  $('e-bloc-lignes').hidden = !avecLignes;
  $('e-aide-reserve').hidden = partReserve === 0;
  if (partReserve !== 0) {
    const moisRes = enBase.find(l => l.reserve_id !== null)?.mois_imputation;
    $('e-aide-reserve').textContent = `Dont ${euros(Math.abs(partReserve))} pris dans une réserve (${moisFr(moisRes)}) : ` +
      'cette part ne change pas ici. Les mois ci-dessous répartissent le reste.';
  }
  $('e-aide-remb').hidden = !(o.operation_liee_id === null && o.nb_liees > 0);
  $('e-aide-remb').textContent = `Ses ${o.nb_liees} remboursement(s) suivront la nouvelle rubrique, le détail ` +
    'et la répartition par mois (au prorata).';
  let lignes = lignesOrigine.map(l => ({
    cle: ++compteur, mois: l.mois_imputation.slice(0, 7), texte: montantPourSaisie(Math.abs(l.montant)),
  }));
  if (avecLignes && lignes.length === 0) {
    lignes = [{ cle: ++compteur, mois: (o.mois_debut ?? `${aujourdhui().slice(0, 7)}-01`).slice(0, 7), texte: '' }];
  }

  // ---------- Rubriques en cascade ----------
  const selects = [$('e-n1'), $('e-n2'), $('e-n3')];
  const visibles = liste => liste.filter(r => r.actif || rubriqueIds.includes(r.id));
  function majCascade() {
    let liste = visibles(racines);
    selects.forEach((s, k) => {
      s.replaceChildren();
      if (!liste || liste.length === 0) {
        s.append(option('', '—'));
        s.disabled = true;
        liste = null;
        return;
      }
      s.disabled = false;
      s.append(option('', 'Choisir…'),
               ...liste.map(r => option(String(r.id), r.actif ? r.nom : `${r.nom} (inactive)`)));
      const choisi = liste.find(r => r.id === rubriqueIds[k]);
      s.value = choisi ? String(choisi.id) : '';
      liste = choisi ? visibles(choisi.enfants) : null;
    });
  }
  selects.forEach((s, k) => s.addEventListener('change', () => {
    rubriqueIds = rubriqueIds.slice(0, k);
    if (s.value) rubriqueIds.push(Number(s.value));
    majCascade();
  }));
  function rubriqueFeuille() {
    const r = parId.get(rubriqueIds[rubriqueIds.length - 1]);
    return r && !r.enfants.some(e => e.actif) ? r.id : null;
  }

  // ---------- Répartition par mois ----------
  const aRepartir = () => {
    const total = lireMontant($('e-montant').value);
    return total === null ? null : total - Math.abs(partReserve);
  };
  // Quand le montant change : les mois passés ne bougent pas, l'écart va sur le mois en cours et les suivants
  function lignesSelonMontant() {
    const cible = aRepartir();
    if (cible === null || lignesOrigine.length === 0) return null;
    const origine = lignesOrigine.map(l => ({ mois: l.mois_imputation.slice(0, 7), montant: Math.abs(l.montant) }));
    const ecart = cible - origine.reduce((s, l) => s + l.montant, 0);
    if (ecart !== 0) {
      let indices = origine.map((_, k) => k);
      if (origine.length > 1) {
        const moisEnCours = aujourdhui().slice(0, 7);
        const futurs = indices.filter(k => origine[k].mois >= moisEnCours);
        indices = futurs.length > 0 ? futurs : [origine.length - 1];
      }
      const parts = repartir(ecart, indices.map(k => origine[k].montant));
      indices.forEach((k, i) => { origine[k].montant += parts[i]; });
      if (origine.some(l => l.montant < 0)) return null;
    }
    return origine.map(l => ({ cle: ++compteur, mois: l.mois, texte: montantPourSaisie(l.montant) }));
  }
  function blocLigne(l, i) {
    const bloc = creer('div', 'ligne');
    const mois = document.createElement('input');
    mois.type = 'month';
    mois.value = l.mois;
    mois.addEventListener('change', () => { l.mois = mois.value; });
    const montant = document.createElement('input');
    montant.type = 'text';
    montant.inputMode = 'decimal';
    montant.placeholder = '0,00';
    montant.value = l.texte;
    montant.addEventListener('input', () => { l.texte = montant.value; lignesAuto = false; majReste(); });
    const actions = creer('div', 'actions-ligne');
    actions.append(
      bouton('Échelonner…', 'petit secondaire', () => echelonner(i)),
      bouton('Retirer', 'petit danger', () => retirer(i)));
    bloc.append(champ("Mois d'imputation", mois), champ('Montant (€)', montant), actions);
    return bloc;
  }
  function dessinerLignes() {
    $('e-lignes').replaceChildren(...lignes.map((l, i) => blocLigne(l, i)));
    majReste();
  }
  function majReste() {
    const zoneReste = $('e-reste');
    const afficher = (texte, classe) => { zoneReste.textContent = texte; zoneReste.className = `reste ${classe}`; };
    const cible = aRepartir();
    if (cible === null) return afficher('Montant invalide.', 'erreur');
    if (cible < 0) return afficher('Le montant est inférieur à la part prise dans la réserve.', 'erreur');
    let somme = 0;
    for (const l of lignes) {
      const m = lireMontant(l.texte);
      if (m === null) return afficher('Un montant mensuel est invalide.', 'erreur');
      somme += m;
    }
    const ecart = cible - somme;
    if (ecart === 0) afficher(cible === 0 ? '' : '✓ Répartition complète', 'succes');
    else if (ecart > 0) afficher(`Reste à répartir : ${euros(ecart)}`, 'erreur');
    else afficher(`Répartition supérieure au montant de ${euros(-ecart)}`, 'erreur');
  }
  function echelonner(i) {
    const l = lignes[i];
    const total = lireMontant(l.texte);
    if (!total) return message(`Mois ${i + 1} : saisis d'abord le montant à échelonner.`, 'erreur');
    if (!/^\d{4}-\d{2}$/.test(l.mois)) return message(`Mois ${i + 1} : choisis le premier mois.`, 'erreur');
    const reponse = prompt(`Répartir ${euros(total)} sur combien de mois, à partir de ${moisFr(`${l.mois}-01`)} ?`, '12');
    if (reponse === null) return;
    const n = Number(reponse);
    if (!Number.isInteger(n) || n < 2 || n > 120) return message('Indique un nombre de mois entre 2 et 120.', 'erreur');
    const part = Math.trunc(total / n);
    const mensualites = Array.from({ length: n }, (_, k) => ({
      cle: ++compteur,
      mois: decalerMois(l.mois, k),
      texte: montantPourSaisie(k === n - 1 ? total - part * (n - 1) : part),
    }));
    lignes.splice(i, 1, ...mensualites);
    lignesAuto = false;
    dessinerLignes();
  }
  function retirer(i) {
    if (lignes.length === 1) lignes = [{ cle: ++compteur, mois: lignes[0].mois, texte: '' }];
    else lignes.splice(i, 1);
    lignesAuto = false;
    dessinerLignes();
  }
  $('e-montant').addEventListener('input', () => {
    if (lignesAuto) {
      const proposees = lignesSelonMontant();
      if (proposees) {
        lignes = proposees;
        dessinerLignes();
        return;
      }
    }
    majReste();
  });

  // ---------- Enregistrement ----------
  $('e-form').addEventListener('submit', async evenement => {
    evenement.preventDefault();
    const valeur = lireMontant($('e-montant').value);
    if (!valeur || valeur < 0) {
      return message('Saisis un montant positif : le sens (dépense ou revenu) est conservé.', 'erreur');
    }
    const date = $('e-date').value || null;
    const rubrique = avecLignes ? rubriqueFeuille() : null;
    const detail = $('e-detail').value.trim() || null;
    if (avecLignes && !rubrique) return message("Choisis la rubrique jusqu'au dernier niveau.", 'erreur');
    const nouveau = signe * valeur;
    const mensuel = [];
    if (avecLignes) {
      const cible = valeur - Math.abs(partReserve);
      if (cible < 0) return message('Le montant est inférieur à la part prise dans la réserve.', 'erreur');
      let somme = 0;
      for (const [i, l] of lignes.entries()) {
        const m = lireMontant(l.texte);
        if (m === null || m < 0) return message(`Mois ${i + 1} : montant invalide.`, 'erreur');
        if (m === 0) continue;
        if (!/^\d{4}-\d{2}$/.test(l.mois)) return message(`Mois ${i + 1} : mois d'imputation manquant.`, 'erreur');
        somme += m;
        mensuel.push({ montant: m, mois: `${l.mois}-01` });
      }
      if (somme !== cible) {
        return message(`La répartition (${euros(somme)}) ne correspond pas au montant à répartir (${euros(cible)}).`, 'erreur');
      }
    }
    const repartitionModifiee = avecLignes && (
      mensuel.length !== lignesOrigine.length ||
      mensuel.some((l, k) => l.mois !== lignesOrigine[k].mois_imputation || signe * l.montant !== lignesOrigine[k].montant));
    try {
      db.executer('BEGIN');
      db.executer('UPDATE operations SET montant_total = ?, date_banque = ?, statut = ? WHERE id = ?',
                  [nouveau, date, date ? 'realisee' : 'prevue', o.id]);
      if (avecLignes) {
        // Lignes mensuelles (hors réserve) recréées ; la part réserve garde son mois et son montant
        db.executer('DELETE FROM lignes_operation WHERE operation_id = ? AND reserve_id IS NULL', [o.id]);
        mensuel.forEach((l, k) => db.executer(
          `INSERT INTO lignes_operation (operation_id, rubrique_id, montant, libelle_detail, mois_imputation, ordre)
           VALUES (?, ?, ?, ?, ?, ?)`, [o.id, rubrique, signe * l.montant, detail, l.mois, k + 1]));
        db.executer('UPDATE lignes_operation SET rubrique_id = ?, libelle_detail = ? WHERE operation_id = ?',
                    [rubrique, detail, o.id]);
        // Les remboursements d'une dépense suivent sa rubrique, son détail et sa répartition
        if (o.operation_liee_id === null) {
          db.executer(
            `UPDATE lignes_operation SET rubrique_id = ?, libelle_detail = ?
             WHERE operation_id IN (SELECT id FROM operations WHERE operation_liee_id = ?)`,
            [rubrique, detail, o.id]);
          if (repartitionModifiee && mensuel.length > 0) {
            const poids = mensuel.map(l => l.montant);
            for (const r of db.lire('SELECT id, montant_total FROM operations WHERE operation_liee_id = ?', [o.id])) {
              db.executer('DELETE FROM lignes_operation WHERE operation_id = ? AND reserve_id IS NULL', [r.id]);
              repartir(r.montant_total, poids).forEach((m, k) => {
                if (m === 0) return;
                db.executer(
                  `INSERT INTO lignes_operation (operation_id, rubrique_id, montant, libelle_detail, mois_imputation, ordre)
                   VALUES (?, ?, ?, ?, ?, ?)`, [r.id, rubrique, m, detail, mensuel[k].mois, k + 1]);
              });
            }
          }
        }
      }
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Modification impossible : ${e.message}`, 'erreur');
    }
    const surMois = mensuel.length > 1 ? `, sur ${mensuel.length} mois` : '';
    const texte = date
      ? `Opération de ${euros(nouveau)} enregistrée, passée le ${dateFr(date)}${surMois}.`
      : `Opération mise à jour (${euros(nouveau)}, toujours prévue${surMois}).`;
    await options.onEnregistre?.(texte);
  });

  // ---------- Démarrage ----------
  majCascade();
  dessinerLignes();
  zone.scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('e-montant').focus({ preventScroll: true });
}
