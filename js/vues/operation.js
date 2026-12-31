import * as db from '../db.js';
import { message, euros, lireMontant, montantPourSaisie, dateFr, normaliser } from '../outils.js';
import { afficherFormTransfert } from './transfert.js';
import { ouvrirEditionOperation } from './edition-operation.js';
// ⚠️ Valeurs identiques aux CHECK de schema.sql
const STATUTS = [
  { valeur: 'realisee', libelle: 'Réalisée' },
  { valeur: 'prevue',   libelle: 'Prévue (estimation)' },
];
const MODE_SAISIE = 'formulaire';
const TYPE_EXTERNE = 'Externe';
const ORGANISMES = ['Sécurité sociale', 'Mutuelle', 'Employeur (note de frais)'];
const PREFIXE_PERSONNE = 'Remboursement par ';
const MAX_RESULTATS_RAPIDES = 30;
// Conservés d'une saisie à l'autre
const memo = { compte: '', sens: '-1', statut: 'realisee', date: '', mode: 'operation' };
const aujourdhui = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-JJ, heure locale
const moisDe = iso => (iso || aujourdhui()).slice(0, 7);         // '2026-11-06' → '2026-11'
const moisFr = m => `${m.slice(5, 7)}/${m.slice(0, 4)}`;          // '2026-11' → '11/2026'
function decalerMois(mois, n) {
  const [a, m] = mois.split('-').map(Number);
  const d = new Date(a, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
// Répartit un montant (centimes) au prorata de poids ; les centimes restants vont sur le dernier
function repartir(montant, poids) {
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
function champ(libelle, element) {
  const label = creer('label');
  label.append(document.createTextNode(libelle), element);
  return label;
}
function bouton(texte, classes, action) {
  const b = creer('button', classes, texte);
  b.type = 'button';
  b.addEventListener('click', action);
  return b;
}
// Arbre des rubriques actives + chemin et ancêtres de n'importe quelle rubrique
function chargerRubriques() {
  const toutes = db.lire('SELECT id, nom, parent_id, actif FROM rubriques');
  const parId = new Map(toutes.map(r => [r.id, { ...r, enfants: [] }]));
  const racines = [];
  for (const r of parId.values()) {
    if (!r.actif) continue;
    if (r.parent_id === null) racines.push(r);
    else parId.get(r.parent_id)?.enfants.push(r);
  }
  const trier = liste => {
    liste.sort((a, b) => a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' }));
    liste.forEach(r => trier(r.enfants));
  };
  trier(racines);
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
  return { racines, parId, chemin, ancetres };
}
// integration (facultatif) : saisie détaillée d'une ligne de relevé bancaire
//   { compteId, sens, montant, date, mois, rubriqueId, detail, libelleBancaire,
//     onEnregistre: async texte => …, onAnnuler: () => … }
// Compte, sens, montant, statut et date banque viennent de la banque et sont verrouillés.
// Le libellé de la banque est gardé en note ; le détail de l'opération est celui saisi.
export function afficherOperation(conteneur, integration = null) {
  const modeSaisie = integration ? 'import' : MODE_SAISIE;
  const { racines, parId, chemin, ancetres } = chargerRubriques();
  const tousComptes = db.lire(
    'SELECT id, nom, type, compte_rattachement_id FROM comptes WHERE actif = 1 ORDER BY ordre_affichage, nom');
  const compteParId = new Map(tousComptes.map(c => [c.id, c]));
  const nomCompte = id => compteParId.get(id)?.nom ?? '?';
  const estExterne = id => compteParId.get(id)?.type === TYPE_EXTERNE;
  const libelleCompte = c => (c.type === TYPE_EXTERNE ? `${c.nom} (externe)` : c.nom);
  // Comptes qui peuvent payer : les tiens d'abord, puis les comptes externes (avances)
  const payeurs = [...tousComptes.filter(c => c.type !== TYPE_EXTERNE),
                   ...tousComptes.filter(c => c.type === TYPE_EXTERNE)];
  // Personnes déjà saisies (libellés « Remboursement par … » hors mouvements entre comptes)
  const personnes = db.lire(
    `SELECT DISTINCT substr(libelle_bancaire, ?) AS nom FROM operations
     WHERE libelle_bancaire LIKE ? AND contrepartie_id IS NULL AND operation_liee_id IS NOT NULL
     ORDER BY nom`, [PREFIXE_PERSONNE.length + 1, `${PREFIXE_PERSONNE}%`]).map(p => p.nom);
  // Dépenses rapides actives
  const rapides = db.lire('SELECT id, compte_id, rubrique_id, detail, montant FROM depenses_rapides WHERE actif = 1');
  const rembsRapides = db.lire(
    'SELECT depense_rapide_id, type, organisme, compte_id, montant FROM depenses_rapides_remb ORDER BY ordre, id');
  for (const r of rapides) {
    r.rembs = rembsRapides.filter(x => x.depense_rapide_id === r.id);
    r.libelle = r.detail || chemin(r.rubrique_id);
    r.recherche = normaliser([
      r.libelle, chemin(r.rubrique_id), nomCompte(r.compte_id),
      ...r.rembs.map(x => x.organisme ?? nomCompte(x.compte_id)),
    ].join(' '));
  }
  rapides.sort((a, b) => a.libelle.localeCompare(b.libelle, 'fr', { sensitivity: 'base' }));
  // Réserves actives reliées à une rubrique, avec leur argent disponible par compte
  const reserves = new Map();
  for (const x of db.lire(`
    SELECT r.id, r.nom, r.rubrique_id, m.compte_id, SUM(m.montant) AS solde
    FROM reserves r
    JOIN mouvements_reserve m ON m.reserve_id = r.id
    WHERE r.actif = 1 AND r.rubrique_id IS NOT NULL
    GROUP BY r.id, m.compte_id
    HAVING SUM(m.montant) > 0`)) {
    if (!reserves.has(x.id)) {
      reserves.set(x.id, { id: x.id, nom: x.nom, rubrique_id: x.rubrique_id, parCompte: new Map(), solde: 0 });
    }
    const r = reserves.get(x.id);
    r.parCompte.set(x.compte_id, x.solde);
    r.solde += x.solde;
  }
  // Étapes d'une dette : un compte externe passe toujours par son compte pivot
  // Renvoie [[débiteur, créancier], …] ou null si le compte externe n'a pas de pivot
  function etapesDette(debiteur, crediteur) {
    for (const id of [debiteur, crediteur]) {
      if (!estExterne(id)) continue;
      const pivot = compteParId.get(id).compte_rattachement_id;
      if (!pivot) return null;
      const autre = id === debiteur ? crediteur : debiteur;
      if (pivot !== autre) return [[debiteur, pivot], [pivot, crediteur]];
    }
    return [[debiteur, crediteur]];
  }
  let rubriqueIds = []; // rubriques choisies : [N1, N2, N3]
  let lignes = [];      // répartition : { mois, texte }
  let rembs = [];       // remboursements : { type, source, compteId, texte, date, auto }
  let compteur = 0;
  let resAuto = true;   // le montant pris dans la réserve suit automatiquement la dépense
  let enEdition = null; // id de l'opération récente en cours de modification
  conteneur.innerHTML = `
    <style>
      .form-operation .grille-rubrique { grid-template-columns: repeat(3, minmax(150px, 1fr)) minmax(200px, 2fr); }
      @media (max-width: 900px) {
        .form-operation .grille-rubrique { grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
      }
      .form-operation .pied-lignes.a-droite { justify-content: flex-end; }
      .form-operation [data-ref="lignes"], .form-operation [data-ref="bloc-remb"] { margin-top: 14px; }
    </style>
    <p data-ref="retour"><a href="#/" class="retour">← Retour à l'accueil</a></p>
    <section>
      <h2 data-ref="titre">Nouvelle opération</h2>
      <div class="choix-mode" role="group" aria-label="Type d'opération" data-ref="choix-mode">
        <button type="button" data-ref="mode-operation">Entrée / dépense</button>
        <button type="button" data-ref="mode-transfert">Virement entre comptes</button>
      </div>
      <div data-ref="bloc-transfert" hidden></div>
      <form data-ref="form" class="form-operation" novalidate>
        <div class="bloc-rapide" data-ref="bloc-rapide">
          <label>⚡ Dépense rapide
            <input data-ref="recherche-rapide" type="search" autocomplete="off"
                   placeholder="Tape un mot-clé : biocoop, piano, dentiste…">
          </label>
          <ul class="resultats-rapides" data-ref="resultats-rapides" aria-live="polite" hidden></ul>
        </div>
        <div class="grille">
          <label>Compte (payé par) <select data-ref="compte"></select></label>
          <label>Sens
            <select data-ref="sens">
              <option value="-1">Dépense</option>
              <option value="1">Revenu</option>
            </select>
          </label>
          <label>Montant (€) <input data-ref="montant" type="text" inputmode="decimal" placeholder="45,90"></label>
          <label>Statut <select data-ref="statut"></select></label>
          <label>Date banque <input data-ref="date" type="date"></label>
        </div>
        <div class="grille grille-rubrique">
          <label>Niveau 1 <select data-ref="n1"></select></label>
          <label>Niveau 2 <select data-ref="n2"></select></label>
          <label>Niveau 3 <select data-ref="n3"></select></label>
          <label>Détail
            <input data-ref="detail" type="text" maxlength="200" placeholder="Glace canal Saint-Martin">
          </label>
        </div>
        <div data-ref="bloc-reserve" hidden>
          <h3>Utiliser une réserve</h3>
          <p class="discret aide" data-ref="aide-reserve"></p>
          <div class="grille">
            <label class="case"><input type="checkbox" data-ref="res-utiliser"> Prendre l'argent dans une réserve</label>
            <label>Réserve <select data-ref="res-reserve"></select></label>
            <label>Argent réservé sur le compte <select data-ref="res-compte"></select></label>
            <label>Montant pris dans la réserve (€)
              <input data-ref="res-montant" type="text" inputmode="decimal" placeholder="0,00">
            </label>
          </div>
          <p class="reste erreur" data-ref="alerte-reserve" hidden></p>
        </div>
        <div data-ref="lignes"></div>
        <div class="pied-lignes a-droite">
          <span data-ref="reste" class="reste" aria-live="polite"></span>
        </div>
        <div data-ref="bloc-remb">
          <p class="reste succes" data-ref="aide-externe" hidden></p>
          <div data-ref="rembs"></div>
          <div class="pied-lignes">
            <button type="button" class="petit secondaire" data-ref="ajout-remb">+ Ajouter un remboursement</button>
            <span data-ref="net" class="reste" aria-live="polite"></span>
          </div>
          <datalist id="liste-organismes"></datalist>
          <datalist id="liste-personnes"></datalist>
        </div>
        <div class="boutons-form">
          <button type="submit" data-ref="enregistrer">Enregistrer</button>
          <button type="button" class="secondaire" data-ref="vider">Vider le formulaire</button>
        </div>
      </form>
    </section>
    <section class="panneau" data-ref="bloc-edition" hidden></section>
    <section data-ref="section-recentes">
      <h2>Dernières opérations saisies</h2>
      <p class="message" data-ref="vide" hidden>Aucune opération pour l'instant.</p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Date banque</th><th>Compte</th><th>Type</th><th>Rubrique</th><th>Détail</th>
            <th class="num">Montant</th><th class="num">Remboursé</th><th>Statut</th><th class="col-actions">Actions</th>
          </tr></thead>
          <tbody data-ref="recentes"></tbody>
        </table>
      </div>
    </section>`;
  const $ = ref => conteneur.querySelector(`[data-ref="${ref}"]`);
  // Mode intégration d'un relevé : on masque ce qui ne sert pas
  if (integration) {
    $('retour').hidden = true;
    $('choix-mode').hidden = true;
    $('bloc-rapide').hidden = true;
    $('section-recentes').hidden = true;
    $('titre').textContent = 'Saisie détaillée de la ligne du relevé';
    $('enregistrer').textContent = 'Intégrer cette opération';
    $('vider').textContent = 'Annuler';
  }
  // ---------- En-tête de l'opération ----------
  $('compte').append(option('', '— Choisir un compte —'),
                     ...payeurs.map(c => option(String(c.id), libelleCompte(c))));
  for (const s of STATUTS) $('statut').append(option(s.valeur, s.libelle));
  conteneur.querySelector('#liste-organismes').append(...ORGANISMES.map(o => option(o, o)));
  conteneur.querySelector('#liste-personnes').append(...personnes.map(p => option(p, p)));
  if (integration) {
    $('compte').value = String(integration.compteId);
    $('sens').value = String(integration.sens);
    $('statut').value = 'realisee';
    $('date').value = integration.date;
    $('montant').value = montantPourSaisie(integration.montant);
    $('detail').value = integration.detail ?? '';
    for (const ref of ['compte', 'sens', 'statut', 'date', 'montant']) $(ref).disabled = true;
    if (integration.rubriqueId) {
      rubriqueIds = ancetres(integration.rubriqueId);
      if (!rubriqueIds.every(x => parId.get(x)?.actif)) rubriqueIds = [];
    }
  } else {
    $('compte').value = payeurs.some(c => String(c.id) === memo.compte) ? memo.compte : '';
    $('sens').value = memo.sens;
    $('statut').value = memo.statut;
    $('date').value = memo.date || aujourdhui();
  }
  if (!payeurs.some(c => c.type !== TYPE_EXTERNE)) {
    message("Aucun compte actif : crée d'abord un compte dans « Gérer les comptes ».", 'erreur');
  }
  // Le mois d'imputation suit la date banque tant qu'on ne l'a pas modifié
  $('date').addEventListener('change', () => {
    for (const l of lignes) {
      if (!l.moisAuto) continue;
      l.mois = moisDe($('date').value);
      if (l.champMois) l.champMois.value = l.mois;
    }
  });
  // Une dépense prévue n'a pas encore de date banque : on vide et on grise le champ
  function majStatut() {
    const prevue = $('statut').value === 'prevue';
    $('date').disabled = prevue || !!integration;
    if (prevue) {
      $('date').value = '';
    } else if (!$('date').value) {
      $('date').value = memo.date || aujourdhui();
      $('date').dispatchEvent(new Event('change')); // le mois d'imputation suit la date
    }
  }
  $('statut').addEventListener('change', majStatut);
  // La part réserve et la ligne unique suivent le montant total
  $('montant').addEventListener('input', () => {
    majChampsReserve(); // met aussi à jour la ligne unique et le reste à répartir
    majRembAuto();
    majNet();
  });
  // Remboursements : uniquement pour une dépense. Un compte externe ne saisit que des avances.
  function majSens() {
    const payeur = Number($('compte').value);
    const externe = estExterne(payeur);
    if (externe) $('sens').value = '-1';
    $('sens').disabled = externe || !!integration;
    $('bloc-remb').hidden = $('sens').value !== '-1';
    $('aide-externe').hidden = !externe;
    if (externe) {
      $('aide-externe').textContent = `Dépense avancée par ${nomCompte(payeur)} : indique ci-dessous ` +
        'le ou les comptes qui la prennent en charge, pour la totalité du montant.';
    }
    majReserve();
  }
  $('sens').addEventListener('change', majSens);
  $('compte').addEventListener('change', () => { majSens(); dessinerRembs(); });
  // ---------- Rubriques en cascade ----------
  const selectsRubrique = [$('n1'), $('n2'), $('n3')];
  function majCascade() {
    let liste = racines;
    selectsRubrique.forEach((s, k) => {
      s.replaceChildren();
      if (!liste || liste.length === 0) {
        s.append(option('', '—'));
        s.disabled = true;
        liste = null;
        return;
      }
      s.disabled = false;
      s.append(option('', 'Choisir…'), ...liste.map(r => option(String(r.id), r.nom)));
      const choisi = liste.find(r => r.id === rubriqueIds[k]);
      s.value = choisi ? String(choisi.id) : '';
      liste = choisi ? choisi.enfants : null;
    });
  }
  selectsRubrique.forEach((s, k) => s.addEventListener('change', () => {
    rubriqueIds = rubriqueIds.slice(0, k);
    if (s.value) rubriqueIds.push(Number(s.value));
    majCascade();
    majReserve();
  }));
  // Rubrique utilisable = la dernière choisie, si elle n'a pas de sous-rubrique
  function rubriqueFeuille() {
    const r = parId.get(rubriqueIds[rubriqueIds.length - 1]);
    return r && r.actif && r.enfants.length === 0 ? r.id : null;
  }
  // ---------- Réserve ----------
  // Réserves dont la rubrique est la rubrique choisie ou l'une de ses rubriques parentes
  function reservesEligibles() {
    const feuille = rubriqueFeuille();
    const payeur = Number($('compte').value);
    if (!feuille || $('sens').value !== '-1' || estExterne(payeur)) return [];
    const chaine = ancetres(feuille);
    return [...reserves.values()].filter(r => chaine.includes(r.rubrique_id));
  }
  const reserveChoisie = () => reserves.get(Number($('res-reserve').value)) ?? null;
  const utiliseReserve = () => !$('bloc-reserve').hidden && $('res-utiliser').checked;
  const montantReserve = () => (utiliseReserve() ? (lireMontant($('res-montant').value) ?? 0) : 0);
  function majReserve() {
    const eligibles = reservesEligibles();
    $('bloc-reserve').hidden = eligibles.length === 0;
    if (eligibles.length === 0) {
      $('res-utiliser').checked = false;
    } else {
      const avant = $('res-reserve').value;
      $('res-reserve').replaceChildren(...eligibles.map(r => option(String(r.id), `${r.nom} (${euros(r.solde)})`)));
      if (eligibles.some(r => String(r.id) === avant)) $('res-reserve').value = avant;
      $('aide-reserve').textContent = (eligibles.length === 1
        ? `Cette rubrique a de l'argent en réserve : « ${eligibles[0].nom} » (${euros(eligibles[0].solde)}). `
        : `Cette rubrique a de l'argent dans ${eligibles.length} réserves. `) +
        'La part prise dans la réserve ne compte pas sur le budget du mois ; le reste se répartit ci-dessous.';
      majComptesReserve();
    }
    majChampsReserve();
  }
  function majComptesReserve() {
    const r = reserveChoisie();
    const avant = $('res-compte').value;
    const comptesR = r ? [...r.parCompte] : [];
    $('res-compte').replaceChildren(...comptesR.map(([id, solde]) =>
      option(String(id), `${nomCompte(id)} (${euros(solde)})`)));
    const payeur = $('compte').value;
    if (comptesR.some(([id]) => String(id) === avant)) $('res-compte').value = avant;
    else if (comptesR.some(([id]) => String(id) === payeur)) $('res-compte').value = payeur;
  }
  function majChampsReserve() {
    const actif = utiliseReserve();
    for (const ref of ['res-reserve', 'res-compte', 'res-montant']) $(ref).disabled = !actif;
    if (!actif) {
      $('res-montant').value = '';
      resAuto = true;
    } else if (resAuto) {
      const r = reserveChoisie();
      const dispo = r?.parCompte.get(Number($('res-compte').value)) ?? 0;
      const total = lireMontant($('montant').value) ?? 0;
      const part = Math.min(total, dispo);
      $('res-montant').value = part > 0 ? montantPourSaisie(part) : '';
    }
    // Avertissement si la réserve est placée sur un autre compte que le compte payeur
    const compteRes = Number($('res-compte').value);
    const payeur = Number($('compte').value);
    const autreCompte = actif && compteRes && payeur && compteRes !== payeur;
    $('alerte-reserve').hidden = !autreCompte;
    if (autreCompte) {
      $('alerte-reserve').textContent = `La réserve est placée sur ${nomCompte(compteRes)} alors que la dépense ` +
        `est payée par ${nomCompte(payeur)} : pense à faire un transfert de réserve avec virement ` +
        '(page Réserves) pour que l\'argent suive.';
    }
    majLigneAuto();
    majReste();
  }
  $('res-utiliser').addEventListener('change', () => { resAuto = true; majChampsReserve(); });
  $('res-reserve').addEventListener('change', () => { resAuto = true; majComptesReserve(); majChampsReserve(); });
  $('res-compte').addEventListener('change', () => { resAuto = true; majChampsReserve(); });
  $('res-montant').addEventListener('input', () => { resAuto = false; majLigneAuto(); majReste(); });
  // ---------- Répartition par mois ----------
  const nouvelleLigne = () => ({
    cle: ++compteur, texte: '', mois: moisDe($('date').value), auto: true, moisAuto: true,
  });
  // Avec un seul mois, la ligne reprend automatiquement le montant restant (hors part réserve)
  function majLigneAuto() {
    if (lignes.length !== 1 || !lignes[0].auto) return;
    const total = lireMontant($('montant').value);
    if (total === null) {
      lignes[0].texte = $('montant').value;
    } else {
      const reste = total - montantReserve();
      lignes[0].texte = reste > 0 ? montantPourSaisie(reste) : '';
    }
    if (lignes[0].champMontant) lignes[0].champMontant.value = lignes[0].texte;
  }
  function blocLigne(l, i) {
    const bloc = creer('div', 'ligne');
    const mois = document.createElement('input');
    mois.type = 'month';
    mois.value = l.mois;
    mois.addEventListener('change', () => { l.mois = mois.value; l.moisAuto = false; });
    l.champMois = mois;
    const montant = document.createElement('input');
    montant.type = 'text';
    montant.inputMode = 'decimal';
    montant.placeholder = '0,00';
    montant.value = l.texte;
    montant.addEventListener('input', () => { l.texte = montant.value; l.auto = false; majReste(); });
    l.champMontant = montant;
    const actions = creer('div', 'actions-ligne');
    actions.append(
      bouton('Échelonner…', 'petit secondaire', () => echelonner(i)),
      bouton('Retirer', 'petit danger', () => retirer(i)));
    bloc.append(champ("Mois d'imputation", mois), champ('Montant (€)', montant), actions);
    return bloc;
  }
  function dessinerLignes() {
    $('lignes').replaceChildren(...lignes.map((l, i) => blocLigne(l, i)));
    majReste();
  }
  function majReste() {
    const zone = $('reste');
    const afficher = (texte, classe) => { zone.textContent = texte; zone.className = `reste ${classe}`; };
    const total = lireMontant($('montant').value);
    if (total === null) return afficher('Montant total invalide.', 'erreur');
    if (total < 0) return afficher('Saisis un montant positif : le sens est donné par « Dépense / Revenu ».', 'erreur');
    const part = montantReserve();
    const aRepartir = total - part;
    if (aRepartir < 0) return afficher('La part prise dans la réserve dépasse le montant.', 'erreur');
    let somme = 0;
    for (const l of lignes) {
      const m = lireMontant(l.texte);
      if (m === null) return afficher('Un montant mensuel est invalide.', 'erreur');
      somme += m;
    }
    const ecart = aRepartir - somme;
    if (ecart === 0) {
      let texte = '';
      if (total !== 0) {
        if (part > 0 && aRepartir === 0) texte = '✓ Entièrement financée par la réserve';
        else if (part > 0) texte = `✓ Répartition complète (${euros(part)} pris dans la réserve)`;
        else texte = '✓ Répartition complète';
      }
      afficher(texte, 'succes');
    } else if (ecart > 0) {
      afficher(`Reste à répartir : ${euros(ecart)}`, 'erreur');
    } else {
      afficher(`Répartition supérieure au montant à répartir de ${euros(-ecart)}`, 'erreur');
    }
  }
  function echelonner(i) {
    const l = lignes[i];
    const total = lireMontant(l.texte);
    if (!total) return message(`Mois ${i + 1} : saisis d'abord le montant à échelonner.`, 'erreur');
    if (!/^\d{4}-\d{2}$/.test(l.mois)) return message(`Mois ${i + 1} : choisis le premier mois.`, 'erreur');
    const reponse = prompt(`Répartir ${euros(total)} sur combien de mois, à partir de ${moisFr(l.mois)} ?`, '12');
    if (reponse === null) return;
    const n = Number(reponse);
    if (!Number.isInteger(n) || n < 2 || n > 120) return message('Indique un nombre de mois entre 2 et 120.', 'erreur');
    const part = Math.trunc(total / n);
    const mensualites = Array.from({ length: n }, (_, k) => ({
      cle: ++compteur,
      auto: false,
      moisAuto: false,
      mois: decalerMois(l.mois, k),
      texte: montantPourSaisie(k === n - 1 ? total - part * (n - 1) : part), // les centimes sur le dernier mois
    }));
    lignes.splice(i, 1, ...mensualites);
    dessinerLignes();
    message(`Montant réparti sur ${n} mois.`, 'succes');
  }
  function retirer(i) {
    if (lignes.length === 1) lignes = [nouvelleLigne()];
    else lignes.splice(i, 1);
    dessinerLignes();
  }
  // ---------- Remboursements ----------
  const LIBELLES_SOURCE = { organisme: 'Organisme', personne: 'Personne', compte: 'Compte' };
  function blocRemb(r, i) {
    const bloc = creer('div', 'ligne ligne-remb');
    const type = document.createElement('select');
    type.append(option('organisme', 'Organisme / employeur'),
                option('personne', 'Une personne'),
                option('compte', 'Un autre compte'));
    type.value = r.type;
    type.addEventListener('change', () => { r.type = type.value; dessinerRembs(); });
    let source;
    if (r.type === 'organisme' || r.type === 'personne') {
      source = document.createElement('input');
      source.type = 'text';
      source.maxLength = 60;
      source.placeholder = r.type === 'organisme' ? 'Mutuelle' : 'Maman, Julien…';
      source.setAttribute('list', r.type === 'organisme' ? 'liste-organismes' : 'liste-personnes');
      source.value = r.source;
      source.addEventListener('input', () => { r.source = source.value; });
    } else {
      source = document.createElement('select');
      source.append(option('', '— Choisir —'));
      const payeur = Number($('compte').value);
      for (const c of payeurs) {
        if (c.id !== payeur) source.append(option(String(c.id), libelleCompte(c)));
      }
      source.value = r.compteId;
      source.addEventListener('change', () => { r.compteId = source.value; });
    }
    const montant = document.createElement('input');
    montant.type = 'text';
    montant.inputMode = 'decimal';
    montant.placeholder = '0,00';
    montant.value = r.texte;
    montant.addEventListener('input', () => { r.texte = montant.value; r.auto = false; majRembAuto(); majNet(); });
    r.champMontant = montant;
    const date = document.createElement('input');
    date.type = 'date';
    date.value = r.date;
    date.addEventListener('change', () => { r.date = date.value; });
    bloc.append(
      champ('Remboursé par', type),
      champ(LIBELLES_SOURCE[r.type], source),
      champ('Montant (€)', montant),
      champ('Date banque (facultatif)', date),
      bouton('Retirer', 'petit danger', () => { rembs.splice(i, 1); dessinerRembs(); }));
    return bloc;
  }
  function dessinerRembs() {
    $('rembs').replaceChildren(...rembs.map((r, i) => blocRemb(r, i)));
    majNet();
  }
  // Un remboursement « le reste » (venu d'une dépense rapide) suit le montant de la dépense
  function majRembAuto() {
    const auto = rembs.find(r => r.auto);
    if (!auto) return;
    const total = lireMontant($('montant').value) ?? 0;
    const fixe = rembs.filter(r => !r.auto).reduce((s, r) => s + (lireMontant(r.texte) ?? 0), 0);
    auto.texte = total - fixe > 0 ? montantPourSaisie(total - fixe) : '';
    if (auto.champMontant) auto.champMontant.value = auto.texte;
  }
  function majNet() {
    const zone = $('net');
    const afficher = (texte, classe) => { zone.textContent = texte; zone.className = `reste ${classe}`; };
    if (rembs.length === 0) return afficher('', '');
    const total = lireMontant($('montant').value) ?? 0;
    let somme = 0;
    for (const r of rembs) {
      const m = lireMontant(r.texte);
      if (m === null) return afficher('Un montant de remboursement est invalide.', 'erreur');
      somme += m;
    }
    if (somme > total) afficher(`Remboursements supérieurs à la dépense de ${euros(somme - total)}`, 'erreur');
    else afficher(`Reste à ta charge : ${euros(total - somme)}`, 'succes');
  }
  $('ajout-remb').addEventListener('click', () => {
    const total = lireMontant($('montant').value) ?? 0;
    const deja = rembs.reduce((s, r) => s + (lireMontant(r.texte) ?? 0), 0);
    const externe = estExterne(Number($('compte').value));
    rembs.push({
      cle: ++compteur, type: externe ? 'compte' : 'organisme', source: '', compteId: '', date: '', auto: false,
      texte: total - deja > 0 ? montantPourSaisie(total - deja) : '',
    });
    dessinerRembs();
  });
  $('vider').addEventListener('click', () => {
    if (integration) integration.onAnnuler();
    else afficherOperation(conteneur);
  });
  // ---------- Dépense rapide : pré-remplissage ----------
  function appliquerRapide(id) {
    const r = rapides.find(x => x.id === id);
    if (!r) return;
    const avertissements = [];
    if (compteParId.has(r.compte_id)) $('compte').value = String(r.compte_id);
    else avertissements.push('son compte est inactif');
    $('sens').value = '-1';
    majSens();
    rubriqueIds = ancetres(r.rubrique_id);
    if (!rubriqueIds.every(x => parId.get(x)?.actif)) rubriqueIds = [];
    majCascade();
    if (!rubriqueFeuille()) avertissements.push("sa rubrique n'est plus utilisable, choisis-la à nouveau");
    $('detail').value = r.detail ?? '';
    $('montant').value = r.montant !== null ? montantPourSaisie(r.montant) : '';
    lignes = [nouvelleLigne()];
    lignes[0].texte = $('montant').value;
    dessinerLignes();
    resAuto = true;
    majReserve();
    rembs = r.rembs.map(x => ({
      cle: ++compteur,
      type: x.type,
      source: x.organisme ?? '',
      compteId: x.compte_id && compteParId.has(x.compte_id) ? String(x.compte_id) : '',
      date: '',
      auto: x.montant === null,
      texte: x.montant !== null ? montantPourSaisie(x.montant) : '',
    }));
    majRembAuto();
    dessinerRembs();
    if (avertissements.length > 0) {
      message(`Dépense rapide « ${r.libelle} » : ${avertissements.join(' ; ')}.`, 'erreur');
    } else {
      message(`Dépense rapide « ${r.libelle} » appliquée : vérifie le montant et la date, puis enregistre.`, 'succes');
    }
    $('montant').focus();
    $('montant').select();
  }
  // ---------- Dépense rapide : barre de recherche ----------
  function dessinerResultats() {
    const liste = $('resultats-rapides');
    const mots = normaliser($('recherche-rapide').value).split(/\s+/).filter(Boolean);
    if (mots.length === 0) { // rien de tapé : pas de liste
      liste.hidden = true;
      liste.replaceChildren();
      return;
    }
    liste.hidden = false;
    if (rapides.length === 0) {
      liste.replaceChildren(creer('li', 'discret',
        'Aucune dépense rapide active : crée-en dans « Gérer les dépenses rapides ».'));
      return;
    }
    const trouves = rapides.filter(r => mots.every(m => r.recherche.includes(m)));
    if (trouves.length === 0) {
      liste.replaceChildren(creer('li', 'discret', 'Aucune dépense rapide ne correspond.'));
      return;
    }
    const elements = trouves.slice(0, MAX_RESULTATS_RAPIDES).map(r => {
      const compte = compteParId.has(r.compte_id) ? nomCompte(r.compte_id) : 'compte inactif';
      const montant = r.montant !== null ? ` · ${euros(r.montant)}` : '';
      const b = bouton('', 'resultat-rapide', () => choisirRapide(r));
      b.append(creer('strong', null, r.libelle),
               creer('span', 'discret', ` · ${chemin(r.rubrique_id)} · ${compte}${montant}`));
      const li = document.createElement('li');
      li.append(b);
      return li;
    });
    if (trouves.length > MAX_RESULTATS_RAPIDES) {
      elements.push(creer('li', 'discret',
        `… et ${trouves.length - MAX_RESULTATS_RAPIDES} autre(s) : précise ta recherche.`));
    }
    liste.replaceChildren(...elements);
  }
  function choisirRapide(r) {
    $('recherche-rapide').value = '';
    dessinerResultats();
    appliquerRapide(r.id);
  }
  $('recherche-rapide').addEventListener('input', dessinerResultats);
  $('recherche-rapide').addEventListener('keydown', e => {
    if (e.key === 'Enter') { // prend le premier résultat (sans envoyer le formulaire)
      e.preventDefault();
      $('resultats-rapides').querySelector('button')?.click();
    } else if (e.key === 'Escape') {
      $('recherche-rapide').value = '';
      dessinerResultats();
    }
  });
  // ---------- Enregistrement ----------
  async function sauvegarder(texteSucces) {
    try {
      await db.enregistrer();
      message(texteSucces, 'succes');
    } catch (e) {
      message(`Modification faite, mais l'enregistrement du fichier a échoué : ${e.message}`, 'erreur');
    }
    afficherOperation(conteneur);
  }
  // Crée une opération et ses lignes ; renvoie son id
  function inserer({ compteId, statut, montant, date, libelle, lieeA, rubrique, detail, lignesMois }) {
    db.executer(
      `INSERT INTO operations (compte_id, statut, montant_total, montant_estime, date_banque,
                               libelle_bancaire, mode_saisie, operation_liee_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [compteId, statut, montant, statut === 'prevue' ? montant : null, date, libelle, modeSaisie, lieeA]);
    const id = db.lire('SELECT last_insert_rowid() AS id')[0].id;
    lignesMois.forEach((l, i) => db.executer(
      `INSERT INTO lignes_operation (operation_id, rubrique_id, montant, libelle_detail, mois_imputation, ordre, reserve_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, rubrique, l.montant, detail, l.mois, i + 1, l.reserveId ?? null]));
    return id;
  }
  $('form').addEventListener('submit', async evenement => {
    evenement.preventDefault();
    const compteId = Number($('compte').value);
    const sens = Number($('sens').value);
    const statut = $('statut').value;
    const date = statut === 'prevue' ? null : ($('date').value || null);
    const total = lireMontant($('montant').value);
    const rubrique = rubriqueFeuille();
    const detail = $('detail').value.trim() || null;
    const payeurExterne = estExterne(compteId);
    if (!compteId) return message('Choisis un compte.', 'erreur');
    if (payeurExterne && sens !== -1) return message('Un compte externe ne peut saisir que des dépenses avancées.', 'erreur');
    if (!total || total < 0) {
      return message('Saisis un montant positif (exemple : 45,90). Le sens est donné par « Dépense / Revenu ».', 'erreur');
    }
    if (statut === 'realisee' && !date) return message('La date banque est obligatoire pour une opération réalisée.', 'erreur');
    if (!rubrique) return message("Choisis la rubrique jusqu'au dernier niveau.", 'erreur');
    // Part de la dépense prise dans une réserve
    let reserve = null;
    if (sens === -1 && utiliseReserve()) {
      const r = reserveChoisie();
      const compteRes = Number($('res-compte').value);
      const part = lireMontant($('res-montant').value);
      if (!r || !compteRes) return message('Choisis la réserve et le compte où elle est placée.', 'erreur');
      if (!part || part < 0) return message('Montant pris dans la réserve invalide.', 'erreur');
      if (part > total) return message('La part prise dans la réserve dépasse le montant de la dépense.', 'erreur');
      const dispo = r.parCompte.get(compteRes) ?? 0;
      if (part > dispo) {
        return message(`La réserve « ${r.nom} » ne contient que ${euros(dispo)} sur ${nomCompte(compteRes)}.`, 'erreur');
      }
      reserve = { id: r.id, nom: r.nom, compteId: compteRes, montant: part };
    }
    const aRepartir = total - (reserve?.montant ?? 0);
    const moisReserve = `${moisDe(date)}-01`;
    // Répartition par mois (hors part prise dans la réserve)
    const mensuel = [];
    if (aRepartir > 0) {
      let somme = 0;
      for (const [i, l] of lignes.entries()) {
        const montant = lireMontant(l.texte);
        if (!montant) return message(`Mois ${i + 1} : montant invalide.`, 'erreur');
        if (!/^\d{4}-\d{2}$/.test(l.mois)) return message(`Mois ${i + 1} : mois d'imputation manquant.`, 'erreur');
        somme += montant;
        mensuel.push({ montant, mois: `${l.mois}-01` });
      }
      if (somme !== aRepartir) {
        return message(`La répartition (${euros(somme)}) ne correspond pas au montant à répartir (${euros(aRepartir)}).`, 'erreur');
      }
    }
    // Remboursements (dépense uniquement)
    const aRembourser = [];
    let totalRemb = 0;
    if (sens === -1) {
      for (const [i, r] of rembs.entries()) {
        const montant = lireMontant(r.texte);
        if (!montant || montant < 0) return message(`Remboursement ${i + 1} : montant invalide.`, 'erreur');
        let etapes = null;
        if (r.type === 'organisme' || r.type === 'personne') {
          if (!r.source.trim()) {
            return message(`Remboursement ${i + 1} : indique ${r.type === 'organisme' ? "l'organisme" : 'la personne'}.`, 'erreur');
          }
        } else {
          const source = Number(r.compteId);
          if (!source || source === compteId) {
            return message(`Remboursement ${i + 1} : choisis un autre compte que le compte payeur.`, 'erreur');
          }
          etapes = etapesDette(source, compteId);
          if (!etapes) {
            const externe = estExterne(source) ? source : compteId;
            return message(`Remboursement ${i + 1} : rattache d'abord « ${nomCompte(externe)} » ` +
                           'à son compte pivot (le Compte Commun) dans « Gérer les comptes ».', 'erreur');
          }
        }
        totalRemb += montant;
        aRembourser.push({ ...r, montant, etapes, statut: r.date ? 'realisee' : 'prevue', date: r.date || null });
      }
      if (totalRemb > total) return message('Les remboursements dépassent le montant de la dépense.', 'erreur');
    }
    if (payeurExterne && (aRembourser.some(r => r.type !== 'compte') || totalRemb !== total)) {
      return message(`Une dépense avancée par ${nomCompte(compteId)} doit être entièrement prise en charge ` +
                     `par tes comptes (« Un autre compte », pour ${euros(total)}).`, 'erreur');
    }
    // Les remboursements sont imputés sur les mêmes mois que la dépense, au prorata
    // (sur le mois de la dépense si elle est entièrement financée par la réserve)
    const basesRemb = mensuel.length > 0 ? mensuel : [{ montant: total, mois: moisReserve }];
    const poids = basesRemb.map(l => l.montant);
    const lignesRemb = (montant, signe) =>
      repartir(montant, poids)
        .map((p, k) => ({ montant: signe * p, mois: basesRemb[k].mois }))
        .filter(l => l.montant !== 0);
    // Une dette = deux opérations reliées : −X chez le débiteur, +X chez le créancier
    const creerDette = (debiteur, crediteur, montant, commun) => {
      const idDeb = inserer({ ...commun, compteId: debiteur, montant: -montant,
                              libelle: `Remboursement à ${nomCompte(crediteur)}`, lignesMois: lignesRemb(montant, -1) });
      const idCred = inserer({ ...commun, compteId: crediteur, montant,
                               libelle: `Remboursement par ${nomCompte(debiteur)}`, lignesMois: lignesRemb(montant, 1) });
      db.executer('UPDATE operations SET contrepartie_id = ? WHERE id = ?', [idCred, idDeb]);
      db.executer('UPDATE operations SET contrepartie_id = ? WHERE id = ?', [idDeb, idCred]);
    };
    try {
      db.executer('BEGIN');
      const lignesDepense = mensuel.map(l => ({ montant: sens * l.montant, mois: l.mois }));
      if (reserve) lignesDepense.push({ montant: -reserve.montant, mois: moisReserve, reserveId: reserve.id });
      const id = inserer({
        compteId, statut, montant: sens * total, date, libelle: null,
        lieeA: null, rubrique, detail, lignesMois: lignesDepense,
      });
      // Import bancaire : le libellé de la banque est gardé en note, le détail reste celui saisi
      if (integration?.libelleBancaire) {
        db.executer('UPDATE operations SET note = ? WHERE id = ?', [integration.libelleBancaire, id]);
      }
      if (reserve) {
        db.executer(
          `INSERT INTO mouvements_reserve (reserve_id, compte_id, date, type, montant, libelle, operation_id)
           VALUES (?, ?, ?, 'utilisation', ?, ?, ?)`,
          [reserve.id, reserve.compteId, date ?? aujourdhui(), -reserve.montant, detail ?? chemin(rubrique), id]);
      }
      for (const r of aRembourser) {
        const commun = { statut: r.statut, date: r.date, lieeA: id, rubrique, detail };
        if (r.type === 'organisme' || r.type === 'personne') {
          // L'organisme ou la personne rembourse directement le compte payeur
          const libelle = r.type === 'personne'
            ? `${PREFIXE_PERSONNE}${r.source.trim()}`
            : `Remboursement ${r.source.trim()}`;
          inserer({ ...commun, compteId, montant: r.montant, libelle, lignesMois: lignesRemb(r.montant, 1) });
        } else {
          for (const [debiteur, crediteur] of r.etapes) creerDette(debiteur, crediteur, r.montant, commun);
        }
      }
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Enregistrement impossible : ${e.message}`, 'erreur');
    }
    const surMois = mensuel.length > 1 ? `, sur ${mensuel.length} mois` : '';
    const avecReserve = reserve ? `, dont ${euros(reserve.montant)} pris dans la réserve « ${reserve.nom} »` : '';
    const avecRemb = aRembourser.length > 0 ? `, avec ${aRembourser.length} remboursement(s)` : '';
    const texte = `Opération de ${euros(sens * total)} enregistrée${surMois}${avecReserve}${avecRemb}.`;
    if (integration) {
      await integration.onEnregistre(texte);
      return;
    }
    Object.assign(memo, { compte: String(compteId), sens: String(sens), statut, date: date ?? memo.date });
    await sauvegarder(texte);
  });
  // ---------- Dernières opérations (hors remboursements et virements entre comptes) ----------
  const recentes = integration ? [] : db.lire(`
    SELECT o.id, o.date_banque, o.statut, o.montant_total, o.compte_id, c.nom AS compte,
           (SELECT COUNT(*) FROM lignes_operation l
             WHERE l.operation_id = o.id AND l.reserve_id IS NULL) AS nb_mois,
           (SELECT -SUM(l.montant) FROM lignes_operation l
             WHERE l.operation_id = o.id AND l.reserve_id IS NOT NULL) AS par_reserve,
           (SELECT l.rubrique_id FROM lignes_operation l WHERE l.operation_id = o.id
             ORDER BY l.ordre LIMIT 1) AS rubrique_id,
           (SELECT l.libelle_detail FROM lignes_operation l WHERE l.operation_id = o.id
             ORDER BY l.ordre LIMIT 1) AS detail,
           (SELECT COUNT(*) FROM operations r WHERE r.operation_liee_id = o.id) AS nb_liees,
           (SELECT COUNT(*) FROM operations r
             WHERE r.operation_liee_id = o.id AND r.virement_id IS NOT NULL) AS nb_regles,
           (SELECT SUM(r.montant_total) FROM operations r
             WHERE r.operation_liee_id = o.id AND r.compte_id = o.compte_id) AS rembourse
    FROM operations o
    JOIN comptes c ON c.id = o.compte_id
    WHERE o.operation_liee_id IS NULL AND o.contrepartie_id IS NULL
    ORDER BY o.id DESC
    LIMIT 15`);
  $('vide').hidden = recentes.length > 0;
  async function supprimerOperation(o) {
    if (o.nb_regles > 0) {
      return message('Des remboursements de cette opération ont déjà été réglés par un virement. ' +
                     "Annule d'abord ce virement dans « Remboursements entre comptes ».", 'erreur');
    }
    let question = `Supprimer l'opération de ${euros(o.montant_total)} du ${dateFr(o.date_banque)} (${o.compte}) ?`;
    if (o.nb_liees > 0) question += `\n\nSes ${o.nb_liees} opération(s) de remboursement seront aussi supprimées.`;
    if (o.par_reserve) question += `\n\nLes ${euros(o.par_reserve)} pris dans la réserve y seront remis.`;
    if (!confirm(`${question}\n\nCette action est irréversible.`)) return;
    try {
      db.executer('BEGIN');
      db.executer('UPDATE operations SET contrepartie_id = NULL WHERE operation_liee_id = ?', [o.id]);
      db.executer('DELETE FROM operations WHERE operation_liee_id = ?', [o.id]);
      db.executer('DELETE FROM operations WHERE id = ?', [o.id]); // lignes et utilisation de réserve suivent
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Suppression impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder('Opération supprimée.');
  }
  // Modification : volet au-dessus du tableau (même fonctionnement que dans « Suivi des opérations »)
  function modifierOperation(o) {
    enEdition = o.id;
    dessinerRecentes();
    ouvrirEditionOperation($('bloc-edition'), o.id, {
      onEnregistre: texte => sauvegarder(texte),
      onFermer: () => { enEdition = null; dessinerRecentes(); },
    });
  }
  // Remboursements liés aux dépenses affichées, regroupés par dépense
  const ids = recentes.map(o => o.id);
  const liees = new Map();
  if (ids.length > 0) {
    const lignesLiees = db.lire(`
      SELECT r.id, r.operation_liee_id, r.date_banque, r.statut, r.montant_total, r.libelle_bancaire,
             c.nom AS compte
      FROM operations r
      JOIN comptes c ON c.id = r.compte_id
      WHERE r.operation_liee_id IN (${ids.map(() => '?').join(',')})
      ORDER BY r.id`, ids);
    for (const r of lignesLiees) {
      if (!liees.has(r.operation_liee_id)) liees.set(r.operation_liee_id, []);
      liees.get(r.operation_liee_id).push(r);
    }
  }
  const libelleStatut = v => STATUTS.find(s => s.valeur === v)?.libelle ?? v;
  const libelleType = montant => (montant < 0 ? 'Dépense' : 'Revenu');
  function dessinerRecentes() {
    $('recentes').replaceChildren();
    for (const o of recentes) {
      const tr = document.createElement('tr');
      if (o.id === enEdition) tr.className = 'selection';
      let rubrique = o.rubrique_id ? chemin(o.rubrique_id) : '—';
      if (o.nb_mois > 1) rubrique += ` (sur ${o.nb_mois} mois)`;
      if (o.par_reserve) rubrique += ` · ${euros(o.par_reserve)} pris en réserve`;
      for (const valeur of [dateFr(o.date_banque), o.compte, libelleType(o.montant_total), rubrique, o.detail ?? '—']) {
        tr.append(creer('td', null, valeur));
      }
      tr.append(
        creer('td', o.montant_total < 0 ? 'num negatif' : 'num', euros(o.montant_total)),
        creer('td', 'num', o.rembourse ? euros(o.rembourse) : '—'),
        creer('td', null, libelleStatut(o.statut)));
      const tdActions = creer('td', 'col-actions');
      const actions = creer('div', 'actions-ligne');
      actions.append(
        bouton('Modifier', 'petit secondaire', () => modifierOperation(o)),
        bouton('Supprimer', 'petit danger', () => supprimerOperation(o)));
      tdActions.append(actions);
      tr.append(tdActions);
      $('recentes').append(tr);
      for (const r of liees.get(o.id) ?? []) {
        const sous = document.createElement('tr');
        sous.className = 'sous-ligne';
        sous.append(
          creer('td', null, dateFr(r.date_banque)),
          creer('td', null, r.compte),
          creer('td', null, 'Remboursement'),
          creer('td', 'libelle-remb', `↳ ${r.libelle_bancaire ?? 'Remboursement'}`),
          creer('td', null, ''),
          creer('td', r.montant_total < 0 ? 'num negatif' : 'num', euros(r.montant_total)),
          creer('td', null, ''),
          creer('td', null, libelleStatut(r.statut)),
          creer('td', 'col-actions', ''));
        $('recentes').append(sous);
      }
    }
  }
  dessinerRecentes();
  // ---------- Choix du formulaire ----------
  if (!integration) afficherFormTransfert($('bloc-transfert'), sauvegarder);
  function majMode() {
    const transfert = !integration && memo.mode === 'transfert';
    $('form').hidden = transfert;
    $('bloc-transfert').hidden = !transfert;
    $('mode-operation').className = transfert ? 'secondaire' : '';
    $('mode-transfert').className = transfert ? '' : 'secondaire';
    $('mode-operation').setAttribute('aria-pressed', String(!transfert));
    $('mode-transfert').setAttribute('aria-pressed', String(transfert));
  }
  $('mode-operation').addEventListener('click', () => { memo.mode = 'operation'; majMode(); });
  $('mode-transfert').addEventListener('click', () => { memo.mode = 'transfert'; majMode(); });
  // ---------- Démarrage ----------
  majCascade();
  majSens();
  majStatut();
  lignes = [nouvelleLigne()];
  if (integration && /^\d{4}-\d{2}$/.test(integration.mois ?? '')) {
    lignes[0].mois = integration.mois;
    lignes[0].moisAuto = false;
  }
  dessinerLignes();
  majReserve();
  dessinerRembs();
  majMode();
  // Curseur directement dans la recherche de dépense rapide (ou sur le détail en intégration)
  if (integration) $('detail').focus();
  else if (memo.mode === 'operation') $('recherche-rapide').focus();
}
