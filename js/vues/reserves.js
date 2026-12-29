import * as db from '../db.js';
import { message, euros, lireMontant, montantPourSaisie, dateFr } from '../outils.js';
import { moisCourant, periodeTexte, disponiblePourReport } from '../provisions-calcul.js';

const MODE_SAISIE = 'formulaire';
const TYPES_MOUVEMENT = [
  { valeur: 'dotation',    libelle: 'Dotation (mise de côté)' },
  { valeur: 'report',      libelle: "Report d'une provision annuelle" },
  { valeur: 'utilisation', libelle: 'Utilisation (dépense financée)' },
  { valeur: 'transfert',   libelle: 'Transfert vers un autre compte' },
];
const LIBELLES_COURTS = {
  dotation: 'Dotation', report: 'Report de provision', utilisation: 'Utilisation', transfert: 'Transfert',
};
const LIBELLES_COMPTE = {
  dotation: "Compte où l'argent est mis de côté",
  report: "Compte où l'argent reste",
  utilisation: 'Compte qui finance',
  transfert: 'Depuis le compte',
};

// Conservés entre deux affichages
const etat = {
  reserveId: null, defiler: false,
  virCreer: true, virStatut: 'realisee', rubDeb: '', rubCred: '',
};

const aujourdhui = () => new Date().toLocaleDateString('sv'); // AAAA-MM-JJ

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

export function afficherReserves(conteneur) {
  const now = moisCourant();

  // ---------- Rubriques ----------
  const toutes = db.lire('SELECT id, nom, parent_id, actif FROM rubriques');
  const parId = new Map(toutes.map(r => [r.id, { ...r, enfants: [] }]));
  const racines = [];
  for (const r of parId.values()) {
    if (r.parent_id === null) racines.push(r);
    else parId.get(r.parent_id)?.enfants.push(r);
  }
  const tri = (a, b) => a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' });
  racines.sort(tri);
  for (const r of parId.values()) r.enfants.sort(tri);
  const chemin = id => {
    const n = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) n.unshift(r.nom);
    return n.join(' › ');
  };
  const nomRubrique = id => parId.get(id)?.nom ?? '—';
  const ancetres = id => {
    const ids = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) ids.unshift(r.id);
    return ids;
  };
  const descendants = id => [id, ...(parId.get(id)?.enfants ?? []).flatMap(e => descendants(e.id))];
  // Rubriques utilisables pour une opération (actives, sans sous-rubrique active)
  const feuilles = [...parId.values()]
    .filter(r => r.actif && !r.enfants.some(e => e.actif))
    .map(r => ({ id: r.id, chemin: chemin(r.id) }))
    .sort((a, b) => a.chemin.localeCompare(b.chemin, 'fr', { sensitivity: 'base' }));

  // ---------- Comptes et soldes ----------
  const comptes = db.lire(`
    SELECT c.id, c.nom, c.type, c.actif,
           c.solde_initial + COALESCE(SUM(o.montant_total), 0) AS solde
    FROM comptes c
    LEFT JOIN operations o
           ON o.compte_id = c.id
          AND o.statut = 'realisee'
          AND (c.date_solde_initial IS NULL OR o.date_banque > c.date_solde_initial)
    WHERE c.type <> 'Externe'
    GROUP BY c.id
    ORDER BY c.ordre_affichage, c.nom`);
  const compteParId = new Map(comptes.map(c => [c.id, c]));
  const nomCompte = id => compteParId.get(id)?.nom ?? '?';
  const comptesActifs = comptes.filter(c => c.actif);

  // ---------- Réserves et mouvements ----------
  const reserves = db.lire('SELECT id, nom, rubrique_id, actif FROM reserves');
  const reserveParId = new Map(reserves.map(r => [r.id, r]));
  for (const r of reserves) { r.mouvements = []; r.solde = 0; r.parCompte = new Map(); }
  const reserveParCompte = new Map();
  const mouvements = db.lire(`
    SELECT id, reserve_id, compte_id, date, type, montant, libelle,
           provision_id, annee_provision, operation_id, transfert_id
    FROM mouvements_reserve
    ORDER BY date DESC, id DESC`);
  for (const m of mouvements) {
    const r = reserveParId.get(m.reserve_id);
    if (!r) continue;
    r.mouvements.push(m);
    r.solde += m.montant;
    r.parCompte.set(m.compte_id, (r.parCompte.get(m.compte_id) ?? 0) + m.montant);
    reserveParCompte.set(m.compte_id, (reserveParCompte.get(m.compte_id) ?? 0) + m.montant);
  }
  reserves.sort((a, b) => b.actif - a.actif || a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' }));
  const ouverte = reserveParId.get(etat.reserveId) ?? null;
  if (!ouverte) etat.reserveId = null;

  const provisionsAnnuelles = db.lire(`
    SELECT id, compte_id, rubrique_id, type, montant, mois_debut, mois_fin
    FROM provisions WHERE type = 'annuelle' AND actif = 1`);

  const repartition = r => [...r.parCompte]
    .filter(([, v]) => v !== 0)
    .map(([id, v]) => `${nomCompte(id)} : ${euros(v)}`)
    .join(' · ') || '—';

  let enEdition = null;  // réserve en cours de modification
  let rubriqueIds = [];  // [N1, N2, N3]

  conteneur.innerHTML = `
    <p><a href="#/" class="retour">← Retour à l'accueil</a></p>

    <section>
      <h2>Argent réservé par compte</h2>
      <p class="message" data-ref="vide-comptes" hidden>Aucun argent réservé pour l'instant.</p>
      <div class="defilement" data-ref="bloc-comptes">
        <table>
          <thead><tr>
            <th>Compte</th><th class="num">Solde actuel</th><th class="num">Dont réservé</th>
            <th class="num">Disponible hors réserves</th>
          </tr></thead>
          <tbody data-ref="comptes"></tbody>
          <tfoot data-ref="total-comptes"></tfoot>
        </table>
      </div>
    </section>

    <section>
      <h2 data-ref="titre-form">Créer une réserve</h2>
      <form data-ref="form" class="form-operation" novalidate>
        <div class="grille">
          <label>Nom <input data-ref="nom" type="text" maxlength="60" placeholder="Gros travaux copropriété"></label>
          <label>Rubrique liée — niveau 1 (facultatif) <select data-ref="n1"></select></label>
          <label>Niveau 2 (facultatif) <select data-ref="n2"></select></label>
          <label>Niveau 3 (facultatif) <select data-ref="n3"></select></label>
        </div>
        <div class="boutons-form">
          <button type="submit" data-ref="valider">Créer</button>
          <button type="button" class="secondaire" data-ref="annuler" hidden>Annuler</button>
        </div>
      </form>
    </section>

    <section>
      <h2>Réserves</h2>
      <p class="message" data-ref="vide" hidden>Aucune réserve pour l'instant.</p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Réserve</th><th>Rubrique</th><th class="num">Solde</th><th>Répartition</th>
            <th>Statut</th><th class="col-actions">Actions</th>
          </tr></thead>
          <tbody data-ref="liste"></tbody>
          <tfoot data-ref="total"></tfoot>
        </table>
      </div>
    </section>

    <section data-ref="bloc-reserve" hidden>
      <div class="entete-section">
        <h2 data-ref="titre-reserve"></h2>
        <button type="button" class="petit secondaire" data-ref="fermer">Fermer</button>
      </div>
      <p class="aide" data-ref="resume-reserve"></p>
      <h3>Nouveau mouvement</h3>
      <form data-ref="form-mvt" class="form-operation" novalidate>
        <div class="grille">
          <label>Type <select data-ref="mvt-type"></select></label>
          <label data-ref="bloc-provision">Provision annuelle <select data-ref="mvt-provision"></select></label>
          <label data-ref="bloc-annee">Année de la provision
            <input data-ref="mvt-annee" type="number" min="2000" max="2100">
          </label>
          <label data-ref="bloc-operation" class="pleine">Dépense financée (facultatif)
            <select data-ref="mvt-operation"></select>
          </label>
          <label><span data-ref="libelle-compte">Compte</span> <select data-ref="mvt-compte"></select></label>
          <label data-ref="bloc-destination">Vers le compte <select data-ref="mvt-destination"></select></label>
          <label>Montant (€) <input data-ref="mvt-montant" type="text" inputmode="decimal" placeholder="1200,00"></label>
          <label>Date <input data-ref="mvt-date" type="date"></label>
          <label class="pleine">Libellé (facultatif) <input data-ref="mvt-libelle" type="text" maxlength="200"></label>
        </div>
        <div class="grille" data-ref="bloc-virement">
          <label class="case pleine">
            <input type="checkbox" data-ref="vir-creer"> Créer aussi le virement bancaire entre les deux comptes
          </label>
          <label data-ref="bloc-vir-statut">Statut du virement
            <select data-ref="vir-statut">
              <option value="realisee">Réalisé (date banque = date ci-dessus)</option>
              <option value="prevue">Prévu (à régler dans « Remboursements entre comptes »)</option>
            </select>
          </label>
          <label data-ref="bloc-vir-deb">Rubrique côté départ <select data-ref="vir-rub-deb"></select></label>
          <label data-ref="bloc-vir-cred">Rubrique côté arrivée <select data-ref="vir-rub-cred"></select></label>
        </div>
        <p class="discret aide" data-ref="aide-mvt"></p>
        <div class="boutons-form">
          <button type="submit">Enregistrer le mouvement</button>
        </div>
      </form>
      <h3>Historique</h3>
      <p class="message" data-ref="vide-mvt" hidden>Aucun mouvement pour l'instant.</p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Date</th><th>Type</th><th>Compte</th><th>Libellé</th><th class="num">Montant</th>
            <th class="col-actions">Actions</th>
          </tr></thead>
          <tbody data-ref="mouvements"></tbody>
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
    afficherReserves(conteneur);
  }

  // ---------- Argent réservé par compte (uniquement les comptes concernés) ----------
  const comptesAffiches = comptes.filter(c => (reserveParCompte.get(c.id) ?? 0) !== 0);
  $('vide-comptes').hidden = comptesAffiches.length > 0;
  $('bloc-comptes').hidden = comptesAffiches.length === 0;
  let totalSolde = 0;
  let totalReserve = 0;
  for (const c of comptesAffiches) {
    const reserve = reserveParCompte.get(c.id);
    const dispo = c.solde - reserve;
    totalSolde += c.solde;
    totalReserve += reserve;
    const tr = document.createElement('tr');
    if (!c.actif) tr.className = 'inactif';
    tr.append(
      creer('td', null, c.nom),
      creer('td', c.solde < 0 ? 'num negatif' : 'num', euros(c.solde)),
      creer('td', 'num', euros(reserve)),
      creer('td', dispo < 0 ? 'num negatif fort' : 'num fort', euros(dispo)));
    $('comptes').append(tr);
  }
  if (comptesAffiches.length > 1) {
    const tr = document.createElement('tr');
    tr.className = 'ligne-total';
    tr.append(
      creer('td', null, 'Total'),
      creer('td', 'num', euros(totalSolde)),
      creer('td', 'num', euros(totalReserve)),
      creer('td', 'num', euros(totalSolde - totalReserve)));
    $('total-comptes').append(tr);
  }

  // ---------- Formulaire de réserve ----------
  const selects = [$('n1'), $('n2'), $('n3')];
  function majCascade() {
    let liste = racines.filter(r => r.actif);
    selects.forEach((s, k) => {
      s.replaceChildren();
      if (!liste || liste.length === 0) {
        s.append(option('', '—'));
        s.disabled = true;
        liste = null;
        return;
      }
      s.disabled = false;
      s.append(option('', k === 0 ? '— Aucune —' : '— Toute la rubrique —'),
               ...liste.map(r => option(String(r.id), r.nom)));
      const choisi = liste.find(r => r.id === rubriqueIds[k]);
      s.value = choisi ? String(choisi.id) : '';
      liste = choisi ? choisi.enfants.filter(r => r.actif) : null;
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
    rubriqueIds = [];
    majCascade();
    $('titre-form').textContent = 'Créer une réserve';
    $('valider').textContent = 'Créer';
    $('annuler').hidden = true;
  }

  function modeModification(r) {
    enEdition = r;
    $('nom').value = r.nom;
    rubriqueIds = r.rubrique_id ? ancetres(r.rubrique_id).filter(id => parId.get(id)?.actif) : [];
    majCascade();
    $('titre-form').textContent = `Modifier la réserve « ${r.nom} »`;
    $('valider').textContent = 'Enregistrer';
    $('annuler').hidden = false;
    $('titre-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('nom').focus({ preventScroll: true });
  }
  $('annuler').addEventListener('click', modeAjout);

  $('form').addEventListener('submit', async evenement => {
    evenement.preventDefault();
    const nom = $('nom').value.trim().replace(/\s+/g, ' ');
    const rubrique = rubriqueIds[rubriqueIds.length - 1] ?? null;
    if (!nom) return message('Le nom de la réserve est obligatoire.', 'erreur');
    try {
      if (enEdition === null) {
        db.executer('INSERT INTO reserves (nom, rubrique_id) VALUES (?, ?)', [nom, rubrique]);
      } else {
        db.executer('UPDATE reserves SET nom = ?, rubrique_id = ? WHERE id = ?', [nom, rubrique, enEdition.id]);
      }
    } catch (e) {
      return message(e.message.includes('UNIQUE') ? `Une réserve « ${nom} » existe déjà.` : `Erreur : ${e.message}`, 'erreur');
    }
    await sauvegarder(`Réserve « ${nom} » ${enEdition === null ? 'créée' : 'modifiée'}.`);
  });

  // ---------- Liste des réserves ----------
  $('vide').hidden = reserves.length > 0;
  let totalReserves = 0;
  for (const r of reserves) {
    totalReserves += r.solde;
    const tr = document.createElement('tr');
    if (!r.actif) tr.className = 'inactif';
    if (r.id === etat.reserveId) tr.classList.add('selection');

    const tdRubrique = creer('td', null, r.rubrique_id ? nomRubrique(r.rubrique_id) : '—');
    if (r.rubrique_id) tdRubrique.title = chemin(r.rubrique_id);
    tr.append(
      creer('td', 'fort', r.nom),
      tdRubrique,
      creer('td', r.solde < 0 ? 'num negatif fort' : 'num fort', euros(r.solde)),
      creer('td', null, repartition(r)),
      creer('td', null, r.actif ? 'Active' : 'Inactive'));

    const tdActions = creer('td', 'col-actions');
    const actions = creer('div', 'actions-ligne');
    actions.append(
      bouton('Mouvements', 'petit secondaire', () => {
        etat.reserveId = r.id;
        etat.defiler = true;
        afficherReserves(conteneur);
      }),
      bouton('Modifier', 'petit secondaire', () => modeModification(r)),
      bouton(r.actif ? 'Désactiver' : 'Réactiver', 'petit secondaire', () => basculerActif(r)),
      bouton('Supprimer', 'petit danger', () => supprimerReserve(r)));
    tdActions.append(actions);
    tr.append(tdActions);
    $('liste').append(tr);
  }
  if (reserves.length > 1) {
    const tr = document.createElement('tr');
    tr.className = 'ligne-total';
    const libelle = creer('td', null, 'Total');
    libelle.colSpan = 2;
    tr.append(libelle, creer('td', 'num', euros(totalReserves)), creer('td'), creer('td'), creer('td'));
    $('total').append(tr);
  }

  async function basculerActif(r) {
    if (r.actif && r.solde !== 0 &&
        !confirm(`La réserve « ${r.nom} » contient encore ${euros(r.solde)}. La désactiver quand même ?`)) return;
    db.executer('UPDATE reserves SET actif = 1 - actif WHERE id = ?', [r.id]);
    await sauvegarder(`Réserve « ${r.nom} » ${r.actif ? 'désactivée' : 'réactivée'}.`);
  }

  async function supprimerReserve(r) {
    let question = `Supprimer définitivement la réserve « ${r.nom} » ?`;
    if (r.mouvements.length > 0) {
      question += `\n\nSes ${r.mouvements.length} mouvement(s) seront aussi supprimés ` +
                  '(les opérations bancaires, elles, sont conservées).';
    }
    if (!confirm(`${question}\n\nCette action est irréversible.`)) return;
    try {
      db.executer('DELETE FROM reserves WHERE id = ?', [r.id]); // mouvements supprimés en cascade
    } catch (e) {
      return message(`Suppression impossible : ${e.message}`, 'erreur');
    }
    if (etat.reserveId === r.id) etat.reserveId = null;
    await sauvegarder(`Réserve « ${r.nom} » supprimée.`);
  }

  // ---------- Réserve ouverte : mouvements ----------
  $('fermer').addEventListener('click', () => { etat.reserveId = null; afficherReserves(conteneur); });

  if (ouverte) {
    $('bloc-reserve').hidden = false;
    $('titre-reserve').textContent = `Réserve « ${ouverte.nom} »`;
    $('resume-reserve').textContent =
      `Solde : ${euros(ouverte.solde)}. Répartition : ${repartition(ouverte)}.` +
      (ouverte.rubrique_id ? ` Rubrique liée : ${chemin(ouverte.rubrique_id)}.` : '');

    const soldeSur = compteId => ouverte.parCompte.get(compteId) ?? 0;

    function remplirComptes(select, liste, avecSolde) {
      const valeur = select.value;
      select.replaceChildren(option('', '— Choisir —'), ...liste.map(c => option(String(c.id),
        avecSolde ? `${c.nom} (réserve : ${euros(soldeSur(c.id))})` : c.nom)));
      if (liste.some(c => String(c.id) === valeur)) select.value = valeur;
    }

    // Types de mouvement
    $('mvt-type').append(...TYPES_MOUVEMENT.map(t => option(t.valeur, t.libelle)));

    // Provisions annuelles (pour un report)
    provisionsAnnuelles.sort((a, b) =>
      (b.rubrique_id === ouverte.rubrique_id) - (a.rubrique_id === ouverte.rubrique_id)
      || chemin(a.rubrique_id).localeCompare(chemin(b.rubrique_id), 'fr', { sensitivity: 'base' }));
    $('mvt-provision').append(option('', '— Choisir —'), ...provisionsAnnuelles.map(p => option(String(p.id),
      `${nomRubrique(p.rubrique_id)} — ${nomCompte(p.compte_id)} (${euros(p.montant)} / an, ${periodeTexte(p)})`)));
    const provisionLiee = provisionsAnnuelles.find(p => p.rubrique_id === ouverte.rubrique_id);
    if (provisionLiee) $('mvt-provision').value = String(provisionLiee.id);
    $('mvt-annee').value = String(now.mois === 11 ? now.annee : now.annee - 1);

    // Dépenses de la rubrique liée, pas encore reliées à une réserve
    const ids = ouverte.rubrique_id ? descendants(ouverte.rubrique_id) : null;
    const operations = db.lire(`
      SELECT o.id, o.compte_id, o.date_banque, o.libelle_bancaire, o.montant_total, o.statut
      FROM operations o
      WHERE o.montant_total < 0
        AND o.compte_id IN (SELECT id FROM comptes WHERE type <> 'Externe')
        ${ids ? `AND o.id IN (SELECT operation_id FROM lignes_operation WHERE rubrique_id IN (${ids.map(() => '?').join(',')}))` : ''}
        AND o.id NOT IN (SELECT operation_id FROM mouvements_reserve WHERE operation_id IS NOT NULL)
      ORDER BY COALESCE(o.date_banque, '9999-12-31') DESC, o.id DESC
      LIMIT 100`, ids ?? []);
    $('mvt-operation').append(option('', '— Aucune —'), ...operations.map(o => option(String(o.id),
      `${o.date_banque ? dateFr(o.date_banque) : 'prévue'} — ${o.libelle_bancaire ?? 'Sans libellé'} — ` +
      `${euros(-o.montant_total)} (${nomCompte(o.compte_id)})`)));

    // Virement bancaire associé à un transfert
    for (const ref of ['vir-rub-deb', 'vir-rub-cred']) {
      $(ref).append(option('', 'Choisir…'), ...feuilles.map(f => option(String(f.id), f.chemin)));
    }
    $('vir-creer').checked = etat.virCreer;
    $('vir-statut').value = etat.virStatut;
    $('vir-rub-deb').value = etat.rubDeb;
    $('vir-rub-cred').value = etat.rubCred;
    function majVirement() {
      const avec = $('vir-creer').checked;
      $('bloc-vir-statut').hidden = !avec;
      $('bloc-vir-deb').hidden = !avec;
      $('bloc-vir-cred').hidden = !avec;
    }
    $('vir-creer').addEventListener('change', () => { etat.virCreer = $('vir-creer').checked; majVirement(); });
    $('vir-statut').addEventListener('change', () => { etat.virStatut = $('vir-statut').value; });
    $('vir-rub-deb').addEventListener('change', () => { etat.rubDeb = $('vir-rub-deb').value; });
    $('vir-rub-cred').addEventListener('change', () => { etat.rubCred = $('vir-rub-cred').value; });

    function majReport() {
      const p = provisionsAnnuelles.find(q => q.id === Number($('mvt-provision').value));
      const a = Number($('mvt-annee').value);
      if (!p || !Number.isInteger(a) || a < 2000 || a > 2100) {
        $('aide-mvt').textContent = 'Choisis une provision annuelle et une année.';
        return;
      }
      const dispo = disponiblePourReport(p.id, a);
      $('mvt-montant').value = dispo > 0 ? montantPourSaisie(dispo) : '';
      if (comptesActifs.some(c => c.id === p.compte_id)) $('mvt-compte').value = String(p.compte_id);
      $('mvt-libelle').value = `Report provision ${nomRubrique(p.rubrique_id)} ${a}`;
      $('mvt-date').value = a < now.annee ? `${a}-12-31` : aujourdhui();
      $('aide-mvt').textContent = `Non consommé disponible sur ${a} : ${euros(dispo)}.` +
        (a >= now.annee ? " L'année n'est pas terminée : le report diminue d'autant le restant de la provision." : '');
    }

    function majMvt() {
      const type = $('mvt-type').value;
      $('bloc-provision').hidden = type !== 'report';
      $('bloc-annee').hidden = type !== 'report';
      $('bloc-operation').hidden = type !== 'utilisation';
      $('bloc-destination').hidden = type !== 'transfert';
      $('bloc-virement').hidden = type !== 'transfert';
      $('libelle-compte').textContent = LIBELLES_COMPTE[type];
      const depuisReserve = type === 'utilisation' || type === 'transfert';
      remplirComptes($('mvt-compte'),
        depuisReserve ? comptesActifs.filter(c => soldeSur(c.id) > 0) : comptesActifs, depuisReserve);
      if (type === 'transfert') remplirComptes($('mvt-destination'), comptesActifs, true);
      $('mvt-montant').value = '';
      $('mvt-libelle').value = '';
      $('mvt-date').value = aujourdhui();
      $('mvt-operation').value = '';
      $('aide-mvt').textContent = {
        dotation: "Tu marques une partie de l'argent de ce compte comme appartenant à la réserve.",
        report: '',
        utilisation: 'Relie la dépense si elle existe : elle ne consommera plus la provision de sa rubrique.',
        transfert: 'La réserve change de compte. Le virement bancaire peut être créé en même temps.',
      }[type];
      majVirement();
      if (type === 'report') majReport();
    }
    $('mvt-type').addEventListener('change', majMvt);
    $('mvt-provision').addEventListener('change', majReport);
    $('mvt-annee').addEventListener('change', majReport);

    $('mvt-operation').addEventListener('change', () => {
      const o = operations.find(x => x.id === Number($('mvt-operation').value));
      if (!o) return;
      $('mvt-montant').value = montantPourSaisie(-o.montant_total);
      $('mvt-date').value = o.date_banque ?? aujourdhui();
      $('mvt-libelle').value = o.libelle_bancaire ?? '';
      if (soldeSur(o.compte_id) > 0) $('mvt-compte').value = String(o.compte_id);
    });

    // Une opération bancaire (et sa ligne) d'un côté du virement ; renvoie son id
    function insererCote(compteId, montant, libelle, rubrique, statut, date) {
      db.executer(
        `INSERT INTO operations (compte_id, statut, montant_total, montant_estime, date_banque, libelle_bancaire, mode_saisie)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [compteId, statut, montant, statut === 'prevue' ? montant : null,
         statut === 'prevue' ? null : date, libelle, MODE_SAISIE]);
      const id = db.lire('SELECT last_insert_rowid() AS id')[0].id;
      db.executer(
        `INSERT INTO lignes_operation (operation_id, rubrique_id, montant, libelle_detail, mois_imputation, ordre)
         VALUES (?, ?, ?, ?, ?, 1)`,
        [id, rubrique, montant, `Réserve « ${ouverte.nom} »`, `${date.slice(0, 7)}-01`]);
      return id;
    }

    $('form-mvt').addEventListener('submit', async evenement => {
      evenement.preventDefault();
      const type = $('mvt-type').value;
      const compteId = Number($('mvt-compte').value);
      const montant = lireMontant($('mvt-montant').value);
      const date = $('mvt-date').value;
      const libelle = $('mvt-libelle').value.trim() || null;

      if (!compteId) return message('Choisis le compte.', 'erreur');
      if (!montant || montant < 0) return message('Saisis un montant positif (exemple : 1200,00).', 'erreur');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return message('Choisis la date.', 'erreur');

      let texteSucces = `Mouvement enregistré sur la réserve « ${ouverte.nom} ».`;
      try {
        if (type === 'dotation') {
          db.executer(
            `INSERT INTO mouvements_reserve (reserve_id, compte_id, date, type, montant, libelle)
             VALUES (?, ?, ?, 'dotation', ?, ?)`, [ouverte.id, compteId, date, montant, libelle]);
        } else if (type === 'report') {
          const p = provisionsAnnuelles.find(q => q.id === Number($('mvt-provision').value));
          const a = Number($('mvt-annee').value);
          if (!p) return message('Choisis la provision annuelle à reporter.', 'erreur');
          if (!Number.isInteger(a) || a < 2000 || a > 2100) return message('Année invalide.', 'erreur');
          const dispo = disponiblePourReport(p.id, a);
          if (montant > dispo) {
            return message(`Tu ne peux reporter que ${euros(dispo)} au maximum pour ${a}.`, 'erreur');
          }
          db.executer(
            `INSERT INTO mouvements_reserve (reserve_id, compte_id, date, type, montant, libelle, provision_id, annee_provision)
             VALUES (?, ?, ?, 'report', ?, ?, ?, ?)`,
            [ouverte.id, compteId, date, montant, libelle, p.id, a]);
        } else if (type === 'utilisation') {
          if (montant > soldeSur(compteId)) {
            return message(`La réserve ne contient que ${euros(soldeSur(compteId))} sur ${nomCompte(compteId)}.`, 'erreur');
          }
          const operationId = Number($('mvt-operation').value) || null;
          db.executer(
            `INSERT INTO mouvements_reserve (reserve_id, compte_id, date, type, montant, libelle, operation_id)
             VALUES (?, ?, ?, 'utilisation', ?, ?, ?)`,
            [ouverte.id, compteId, date, -montant, libelle, operationId]);
        } else {
          // Transfert : mouvements de réserve + (si demandé) virement bancaire entre les deux comptes
          const destination = Number($('mvt-destination').value);
          if (!destination) return message('Choisis le compte de destination.', 'erreur');
          if (destination === compteId) return message('Choisis deux comptes différents.', 'erreur');
          if (montant > soldeSur(compteId)) {
            return message(`La réserve ne contient que ${euros(soldeSur(compteId))} sur ${nomCompte(compteId)}.`, 'erreur');
          }
          const avecVirement = $('vir-creer').checked;
          const statut = $('vir-statut').value;
          const rubDeb = Number($('vir-rub-deb').value) || null;
          const rubCred = Number($('vir-rub-cred').value) || null;
          if (avecVirement && (!rubDeb || !rubCred)) {
            return message('Choisis la rubrique du virement côté départ et côté arrivée.', 'erreur');
          }
          const texte = libelle ?? `Transfert réserve « ${ouverte.nom} »`;

          db.executer('BEGIN');
          let idDeb = null;
          let idCred = null;
          if (avecVirement) {
            idDeb = insererCote(compteId, -montant, `${texte} → ${nomCompte(destination)}`, rubDeb, statut, date);
            idCred = insererCote(destination, montant, `${texte} ← ${nomCompte(compteId)}`, rubCred, statut, date);
            db.executer('UPDATE operations SET contrepartie_id = ? WHERE id = ?', [idCred, idDeb]);
            db.executer('UPDATE operations SET contrepartie_id = ? WHERE id = ?', [idDeb, idCred]);
          }
          db.executer(
            `INSERT INTO mouvements_reserve (reserve_id, compte_id, date, type, montant, libelle, operation_id)
             VALUES (?, ?, ?, 'transfert', ?, ?, ?)`, [ouverte.id, compteId, date, -montant, texte, idDeb]);
          const id = db.lire('SELECT last_insert_rowid() AS id')[0].id;
          db.executer('UPDATE mouvements_reserve SET transfert_id = ? WHERE id = ?', [id, id]);
          db.executer(
            `INSERT INTO mouvements_reserve (reserve_id, compte_id, date, type, montant, libelle, operation_id, transfert_id)
             VALUES (?, ?, ?, 'transfert', ?, ?, ?, ?)`, [ouverte.id, destination, date, montant, texte, idCred, id]);
          db.executer('COMMIT');

          if (avecVirement) {
            texteSucces = `Transfert de réserve et virement de ${euros(montant)} enregistrés : ` +
              `${nomCompte(compteId)} → ${nomCompte(destination)}` +
              (statut === 'prevue' ? ' (virement à régler dans « Remboursements entre comptes »).' : '.');
          }
        }
      } catch (e) {
        try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
        return message(`Enregistrement impossible : ${e.message}`, 'erreur');
      }
      await sauvegarder(texteSucces);
    });

    // Historique
    $('vide-mvt').hidden = ouverte.mouvements.length > 0;
    for (const m of ouverte.mouvements) {
      const tr = document.createElement('tr');
      let type = m.type === 'report' && m.annee_provision
        ? `${LIBELLES_COURTS.report} ${m.annee_provision}` : LIBELLES_COURTS[m.type];
      if (m.type === 'transfert' && m.operation_id) type += ' + virement';
      tr.append(
        creer('td', null, dateFr(m.date)),
        creer('td', null, type),
        creer('td', null, nomCompte(m.compte_id)),
        creer('td', null, m.libelle ?? ''),
        creer('td', m.montant < 0 ? 'num negatif' : 'num', euros(m.montant)));
      const tdActions = creer('td', 'col-actions');
      tdActions.append(bouton('Supprimer', 'petit danger', () => supprimerMouvement(m)));
      tr.append(tdActions);
      $('mouvements').append(tr);
    }

    majMvt();
    if (etat.defiler) {
      etat.defiler = false;
      $('titre-reserve').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  async function supprimerMouvement(m) {
    if (!m.transfert_id) {
      if (!confirm("Supprimer ce mouvement ?\n\nAucune opération bancaire n'est touchée.")) return;
      try {
        db.executer('DELETE FROM mouvements_reserve WHERE id = ?', [m.id]);
      } catch (e) {
        return message(`Suppression impossible : ${e.message}`, 'erreur');
      }
      return sauvegarder('Mouvement supprimé.');
    }

    // Transfert : les deux mouvements, et éventuellement le virement bancaire associé
    const lies = db.lire(
      'SELECT operation_id FROM mouvements_reserve WHERE transfert_id = ? AND operation_id IS NOT NULL',
      [m.transfert_id]).map(x => x.operation_id);
    const ops = lies.length > 0
      ? db.lire(`SELECT id, virement_id FROM operations WHERE id IN (${lies.map(() => '?').join(',')})`, lies)
      : [];
    let supprimerOps = false;
    if (ops.length === 0) {
      if (!confirm("Supprimer ce transfert (départ et arrivée) ?\n\nAucune opération bancaire n'est touchée.")) return;
    } else if (ops.some(o => o.virement_id !== null)) {
      if (!confirm('Supprimer ce transfert de réserve (départ et arrivée) ?\n\n' +
                   'Le virement bancaire associé a déjà été réglé dans « Remboursements entre comptes » : ' +
                   'il est conservé.')) return;
    } else {
      if (!confirm('Supprimer ce transfert de réserve (départ et arrivée) ?')) return;
      supprimerOps = confirm('Supprimer aussi le virement bancaire associé (les deux opérations) ?\n\n' +
                             'OK = supprimer le virement · Annuler = le conserver');
    }

    try {
      db.executer('BEGIN');
      db.executer('DELETE FROM mouvements_reserve WHERE transfert_id = ?', [m.transfert_id]);
      if (supprimerOps) {
        const marques = ops.map(() => '?').join(',');
        const idsOps = ops.map(o => o.id);
        db.executer(`UPDATE operations SET contrepartie_id = NULL WHERE id IN (${marques})`, idsOps);
        db.executer(`DELETE FROM operations WHERE id IN (${marques})`, idsOps); // lignes en cascade
      }
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Suppression impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder(supprimerOps ? 'Transfert et virement bancaire supprimés.' : 'Transfert supprimé.');
  }

  modeAjout();
}