import * as db from '../db.js';
import { message, euros, dateFr } from '../outils.js';
import { calculerArgentDisponible, moisCourant, moisTexte, moisDecale, formatMois } from '../provisions-calcul.js';

// Rubrique spéciale (niveau 1) qui porte les reports d'argent d'un mois sur l'autre
const RUBRIQUE_REPORT = 'Report entre mois';
const LIBELLE_REPORT = 'Report entre mois';
const MODE_SAISIE = 'formulaire';
// Cible conservée quand on quitte l'écran
const etat = { compte: '', cible: 'courant' };
const aujourdhui = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-JJ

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
// Id de la rubrique de report (créée si elle n'existe pas encore)
function rubriqueReport() {
  const existante = db.lire('SELECT id FROM rubriques WHERE parent_id IS NULL AND nom = ?', [RUBRIQUE_REPORT])[0];
  if (existante) return existante.id;
  db.executer("INSERT INTO rubriques (nom, niveau, parent_id, nature, actif) VALUES (?, 1, NULL, 'virement', 1)",
              [RUBRIQUE_REPORT]);
  return db.lire('SELECT last_insert_rowid() AS id')[0].id;
}
// Liste des mois de debut à fin inclus ('AAAA-MM')
function moisEntre(debut, fin) {
  const liste = [];
  for (let m = debut; m <= fin; m = moisDecale(m, 1)) liste.push(m);
  return liste;
}

export function afficherReport(conteneur) {
  const courants = db.lire(
    "SELECT id, nom FROM comptes WHERE actif = 1 AND type = 'Courant' ORDER BY ordre_affichage, nom");
  const now = moisCourant();
  const moisEnCours = moisTexte(now.annee, now.mois);
  const moisPrecedent = moisDecale(moisEnCours, -1);
  let apercu = null; // { compteId, cible, relicats: [{ mois, dispo }], total }

  conteneur.innerHTML = `
    <p><a href="#/" class="retour">← Retour à l'accueil</a></p>
    <section>
      <h2>Reporter l'argent des mois passés</h2>
      <p class="discret aide">
        Le reste (ou le déficit) de l'argent disponible de chaque mois passé est récupéré : ces mois reviennent à 0
        et la somme est ajoutée au mois choisi. Le report est une opération à 0 € (le solde bancaire ne change pas),
        dans la rubrique « ${RUBRIQUE_REPORT} ». Tu peux le relancer autant de fois que tu veux.
      </p>
      <form data-ref="form" novalidate>
        <label>Compte <select data-ref="compte"></select></label>
        <label>Reporter sur
          <select data-ref="cible">
            <option value="courant">le mois en cours (${formatMois(moisEnCours)})</option>
            <option value="precedent">le mois précédent (${formatMois(moisPrecedent)})</option>
          </select>
        </label>
      </form>
      <p class="message" data-ref="rien" hidden></p>
      <div data-ref="bloc-apercu" hidden>
        <div class="defilement">
          <table>
            <thead><tr><th>Mois</th><th class="num">Argent disponible restant</th></tr></thead>
            <tbody data-ref="liste"></tbody>
            <tfoot data-ref="total"></tfoot>
          </table>
        </div>
        <div class="boutons-form">
          <button type="button" data-ref="valider">Transférer</button>
        </div>
      </div>
    </section>
    <section>
      <h2>Reports déjà faits</h2>
      <p class="message" data-ref="aucun-report" hidden>Aucun report pour ce compte.</p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Date</th><th>Reporté sur</th><th class="num">Montant reporté</th><th class="num">Mois remis à 0</th>
            <th class="col-actions">Actions</th>
          </tr></thead>
          <tbody data-ref="reports"></tbody>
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
    afficherReport(conteneur);
  }

  if (courants.length === 0) {
    $('form').hidden = true;
    $('rien').hidden = false;
    $('rien').textContent = 'Aucun compte courant actif.';
    return;
  }
  $('compte').append(...courants.map(c => option(String(c.id), c.nom)));
  $('compte').value = etat.compte;
  if (!$('compte').value) $('compte').value = String(courants[0].id);
  etat.compte = $('compte').value;
  $('cible').value = etat.cible;
  $('compte').addEventListener('change', () => { etat.compte = $('compte').value; calculer(); });
  $('cible').addEventListener('change', () => { etat.cible = $('cible').value; calculer(); });

  // Premier mois du compte : première ligne imputée ou début de la première provision
  function premierMois(compteId) {
    const r = db.lire(`
      SELECT MIN(m) AS debut FROM (
        SELECT MIN(substr(l.mois_imputation, 1, 7)) AS m
        FROM lignes_operation l JOIN operations o ON o.id = l.operation_id
        WHERE o.compte_id = ? AND l.reserve_id IS NULL
        UNION ALL
        SELECT MIN(substr(mois_debut, 1, 7)) FROM provisions WHERE compte_id = ? AND actif = 1)`,
      [compteId, compteId])[0];
    return r?.debut ?? null;
  }

  function calculer() {
    const compteId = Number(etat.compte);
    const cible = etat.cible === 'precedent' ? moisPrecedent : moisEnCours;
    const debut = premierMois(compteId);
    apercu = null;
    $('bloc-apercu').hidden = true;
    $('rien').hidden = true;
    if (!debut || debut >= cible) {
      $('rien').hidden = false;
      $('rien').textContent = `Aucun mois avant ${formatMois(cible)} pour ce compte : rien à reporter.`;
    } else {
      // Mois passés : du premier mois du compte jusqu'au mois avant la cible
      const mois = moisEntre(debut, moisDecale(cible, -1));
      const compte = calculerArgentDisponible(mois).find(c => c.id === compteId);
      const relicats = (compte?.mois ?? []).filter(x => x.dispo !== 0).map(x => ({ mois: x.mois, dispo: x.dispo }));
      const total = relicats.reduce((s, x) => s + x.dispo, 0);
      if (relicats.length === 0) {
        $('rien').hidden = false;
        $('rien').textContent = `Tous les mois avant ${formatMois(cible)} sont déjà à 0 : rien à reporter. ✓`;
      } else {
        apercu = { compteId, cible, relicats, total };
        $('liste').replaceChildren(...relicats.map(x => {
          const tr = document.createElement('tr');
          tr.append(creer('td', null, formatMois(x.mois)),
                    creer('td', x.dispo < 0 ? 'num negatif' : 'num', euros(x.dispo)));
          return tr;
        }));
        const tr = document.createElement('tr');
        tr.className = 'ligne-total';
        tr.append(creer('td', null, `Total reporté sur ${formatMois(cible)}`),
                  creer('td', total < 0 ? 'num negatif' : 'num', euros(total)));
        $('total').replaceChildren(tr);
        $('valider').textContent = `Transférer ${euros(total)} sur ${formatMois(cible)}`;
        $('bloc-apercu').hidden = false;
      }
    }
    dessinerReports(compteId);
  }

  $('valider').addEventListener('click', async () => {
    if (!apercu) return;
    const { compteId, cible, relicats, total } = apercu;
    const nom = courants.find(c => c.id === compteId)?.nom ?? '?';
    if (!confirm(`${relicats.length} mois passé(s) de ${nom} seront remis à 0 et ${euros(total)} ` +
                 `seront ajoutés à ${formatMois(cible)}.\n\nContinuer ?`)) return;
    try {
      db.executer('BEGIN');
      const rubrique = rubriqueReport();
      // Opération à 0 € : elle ne change pas le solde bancaire, seulement la répartition entre les mois
      db.executer(
        `INSERT INTO operations (compte_id, statut, montant_total, montant_estime, date_banque, libelle_bancaire, mode_saisie)
         VALUES (?, 'realisee', 0, NULL, ?, ?, ?)`,
        [compteId, aujourdhui(), LIBELLE_REPORT, MODE_SAISIE]);
      const id = db.lire('SELECT last_insert_rowid() AS id')[0].id;
      const inserer = (montant, mois, detail, ordre) => db.executer(
        `INSERT INTO lignes_operation (operation_id, rubrique_id, montant, libelle_detail, mois_imputation, ordre)
         VALUES (?, ?, ?, ?, ?, ?)`, [id, rubrique, montant, detail, `${mois}-01`, ordre]);
      relicats.forEach((x, k) => inserer(-x.dispo, x.mois, `Report vers ${formatMois(cible)}`, k + 1));
      inserer(total, cible, `Report de ${relicats.length} mois passé(s)`, relicats.length + 1);
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Report impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder(`${euros(total)} reportés sur ${formatMois(cible)} (${relicats.length} mois remis à 0).`);
  });

  // ---------- Historique des reports du compte ----------
  function dessinerReports(compteId) {
    const rubrique = db.lire('SELECT id FROM rubriques WHERE parent_id IS NULL AND nom = ?', [RUBRIQUE_REPORT])[0];
    const reports = !rubrique ? [] : db.lire(`
      SELECT o.id, o.date_banque,
             (SELECT l.mois_imputation FROM lignes_operation l WHERE l.operation_id = o.id ORDER BY l.ordre DESC LIMIT 1) AS cible,
             (SELECT l.montant FROM lignes_operation l WHERE l.operation_id = o.id ORDER BY l.ordre DESC LIMIT 1) AS montant,
             (SELECT COUNT(*) - 1 FROM lignes_operation l WHERE l.operation_id = o.id) AS nb_mois
      FROM operations o
      WHERE o.compte_id = ? AND o.montant_total = 0
        AND EXISTS (SELECT 1 FROM lignes_operation l WHERE l.operation_id = o.id AND l.rubrique_id = ?)
      ORDER BY o.id DESC
      LIMIT 20`, [compteId, rubrique.id]);
    $('aucun-report').hidden = reports.length > 0;
    $('reports').replaceChildren(...reports.map(r => {
      const tr = document.createElement('tr');
      const tdActions = creer('td', 'col-actions');
      tdActions.append(bouton('Annuler', 'petit danger', () => annuler(r)));
      tr.append(
        creer('td', null, dateFr(r.date_banque)),
        creer('td', null, formatMois(r.cible?.slice(0, 7))),
        creer('td', r.montant < 0 ? 'num negatif' : 'num', euros(r.montant ?? 0)),
        creer('td', 'num', String(r.nb_mois)),
        tdActions);
      return tr;
    }));
  }
  async function annuler(r) {
    if (!confirm(`Annuler ce report de ${euros(r.montant ?? 0)} ?\n\nLes mois concernés retrouveront leur reste d'avant.`)) return;
    try {
      db.executer('DELETE FROM operations WHERE id = ?', [r.id]); // les lignes suivent (ON DELETE CASCADE)
    } catch (e) {
      return message(`Annulation impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder('Report annulé.');
  }

  calculer();
}
