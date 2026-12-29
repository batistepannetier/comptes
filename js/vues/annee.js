import * as db from '../db.js';
import { message, euros, lireMontant, montantPourSaisie } from '../outils.js';

// Modèles d'opérations d'une année (salaire, électricité, variable…) et création des opérations prévues
const TYPE_EXTERNE = 'Externe';
const ORGANISMES = ['Sécurité sociale', 'Mutuelle', 'Employeur (note de frais)'];
const PREFIXE_PERSONNE = 'Remboursement par ';
const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
              'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];

// Format Excel commun à l'import et à l'export
export const NB_REMB_EXCEL = 3;
export const PREFIXE_EXCEL_PERSONNE = 'Personne : ';
export const COLONNES_EXCEL = ['Compte', 'Sens', 'Niveau 1', 'Niveau 2', 'Niveau 3', 'Détail', 'Montant',
  'Mois début', 'Mois fin',
  ...Array.from({ length: NB_REMB_EXCEL }, (_, k) => [`Remboursé par ${k + 1}`, `Montant ${k + 1}`]).flat()];
export const MOIS_ANNEE = MOIS;

let anneeChoisie = new Date().getFullYear() + 1; // conservée d'un affichage à l'autre

const pad = n => String(n).padStart(2, '0');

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

// Liste des mois concernés par un modèle (1 à 12)
const moisDuModele = m => (m.type === 'unique'
  ? [m.mois_debut]
  : Array.from({ length: m.mois_fin - m.mois_debut + 1 }, (_, k) => m.mois_debut + k));

const texteFrequence = m => (m.type === 'unique'
  ? `${MOIS[m.mois_debut - 1]} uniquement`
  : m.mois_debut === 1 && m.mois_fin === 12
    ? 'Tous les mois'
    : `${MOIS[m.mois_debut - 1]} → ${MOIS[m.mois_fin - 1]} (${m.mois_fin - m.mois_debut + 1} mois)`);

export function afficherAnnee(conteneur) {
  // ---------- Rubriques (actives ou non, pour pouvoir modifier un ancien modèle) ----------
  const toutes = db.lire('SELECT id, nom, parent_id, actif FROM rubriques');
  const parId = new Map(toutes.map(r => [r.id, { ...r, enfants: [] }]));
  for (const r of parId.values()) parId.get(r.parent_id)?.enfants.push(r);
  const tri = (a, b) => a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' });
  for (const r of parId.values()) r.enfants.sort(tri);
  const racines = [...parId.values()].filter(r => r.parent_id === null).sort(tri);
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
  // Rubrique utilisable : active, parents actifs, sans sous-rubrique active
  const rubriqueUtilisable = id => {
    const r = parId.get(id);
    return !!r && ancetres(id).every(x => parId.get(x)?.actif) && !r.enfants.some(e => e.actif);
  };

  // ---------- Comptes ----------
  const comptes = db.lire(
    'SELECT id, nom, type, actif, compte_rattachement_id FROM comptes ORDER BY type = ?, ordre_affichage, nom',
    [TYPE_EXTERNE]);
  const compteParId = new Map(comptes.map(c => [c.id, c]));
  const nomCompte = id => compteParId.get(id)?.nom ?? '?';
  const estExterne = id => compteParId.get(id)?.type === TYPE_EXTERNE;
  const libelleCompte = c => (c.type === TYPE_EXTERNE ? `${c.nom} (externe)` : c.nom);
  const actifs = comptes.filter(c => c.actif);
  const payeurs = actifs.filter(c => c.type !== TYPE_EXTERNE);

  // Étapes d'une dette : un compte externe passe toujours par son compte pivot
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

  // ---------- Données ----------
  const modeles = db.lire(
    'SELECT id, compte_id, sens, rubrique_id, detail, montant, type, mois_debut, mois_fin, actif FROM modeles_annee');
  const tousRembs = db.lire(
    'SELECT modele_id, type, source, compte_id, montant FROM modeles_annee_remb ORDER BY ordre, id');
  const generations = db.lire('SELECT modele_id, annee FROM generations_annee ORDER BY annee');
  for (const m of modeles) {
    m.rembs = m.sens === -1 ? tousRembs.filter(x => x.modele_id === m.id) : [];
    m.libelle = m.detail || chemin(m.rubrique_id);
    m.annees = generations.filter(g => g.modele_id === m.id).map(g => g.annee);
  }
  modeles.sort((a, b) => b.actif - a.actif
    || nomCompte(a.compte_id).localeCompare(nomCompte(b.compte_id), 'fr')
    || b.sens - a.sens
    || a.mois_debut - b.mois_debut
    || a.libelle.localeCompare(b.libelle, 'fr', { sensitivity: 'base' }));

  let enEdition = null; // id du modèle en cours de modification
  let rubriqueIds = [];
  let rembs = [];       // { type, source, compteId, texte }

  conteneur.innerHTML = `
    <p><a href="#/" class="retour">← Retour à l'accueil</a></p>
    <section>
      <h2 data-ref="titre-form">Ajouter une opération type de l'année</h2>
      <p class="discret aide">
        Salaire, loyer, électricité, variable… Une opération type sert à créer d'un coup les opérations prévues
        d'une nouvelle année : une seule fois sur un mois donné, ou chaque mois d'une période.
      </p>
      <form data-ref="form" class="form-operation" novalidate>
        <div class="grille">
          <label>Compte <select data-ref="compte"></select></label>
          <label>Sens
            <select data-ref="sens">
              <option value="-1">Dépense</option>
              <option value="1">Revenu</option>
            </select>
          </label>
          <label>Montant (€) <input data-ref="montant" type="text" inputmode="decimal" placeholder="85,00"></label>
          <label>Fréquence
            <select data-ref="frequence">
              <option value="repetee">Plusieurs mois d'affilée</option>
              <option value="unique">Une seule fois</option>
            </select>
          </label>
          <label><span data-ref="libelle-debut">Du mois</span> <select data-ref="mois-debut"></select></label>
          <label data-ref="bloc-fin">Au mois <select data-ref="mois-fin"></select></label>
        </div>
        <h3>Rubrique</h3>
        <div class="grille">
          <label>Niveau 1 <select data-ref="n1"></select></label>
          <label>Niveau 2 <select data-ref="n2"></select></label>
          <label>Niveau 3 <select data-ref="n3"></select></label>
          <label class="pleine">Détail
            <input data-ref="detail" type="text" maxlength="200" placeholder="Facture EDF">
          </label>
        </div>
        <div data-ref="bloc-remb">
          <h3>Remboursements attendus</h3>
          <p class="discret aide">
            Montant vide = le reste de la dépense (un seul remboursement peut avoir un montant vide).
            Ils sont créés comme prévus, chaque mois, avec la dépense.
          </p>
          <div data-ref="rembs"></div>
          <div class="pied-lignes">
            <button type="button" class="petit secondaire" data-ref="ajout-remb">+ Ajouter un remboursement</button>
          </div>
          <datalist id="liste-organismes-annee"></datalist>
        </div>
        <div class="boutons-form">
          <button type="submit" data-ref="valider">Ajouter</button>
          <button type="button" class="secondaire" data-ref="annuler" hidden>Annuler</button>
        </div>
      </form>
    </section>

    <section>
      <div class="entete-section">
        <h2>Opérations types (<span data-ref="nb"></span>)</h2>
        <div class="actions-ligne">
          <a href="#/annee/import" class="bouton-lien">📥 Importer depuis Excel</a>
          <button type="button" class="bouton-lien" data-ref="exporter">📤 Exporter en Excel</button>
        </div>
      </div>
      <p class="message" data-ref="vide" hidden>Aucune opération type pour l'instant.</p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Opération</th><th>Compte</th><th>Rubrique</th><th class="num">Montant</th>
            <th>Fréquence</th><th>Remboursements</th><th class="num">Sur l'année</th>
            <th>Années créées</th><th class="col-actions">Actions</th>
          </tr></thead>
          <tbody data-ref="liste"></tbody>
        </table>
      </div>
    </section>

    <section>
      <h2>Créer les opérations prévues d'une année</h2>
      <div class="grille">
        <label>Année <input data-ref="annee" type="number" min="2000" max="2100" step="1"></label>
      </div>
      <p class="reste" data-ref="resume" aria-live="polite"></p>
      <div class="boutons-form">
        <button type="button" data-ref="generer">Créer les opérations prévues</button>
        <button type="button" class="danger" data-ref="annuler-annee">Supprimer les opérations prévues créées</button>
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
    afficherAnnee(conteneur);
  }

  // ---------- Formulaire ----------
  $('compte').append(option('', '— Choisir un compte —'), ...payeurs.map(c => option(String(c.id), c.nom)));
  for (const ref of ['mois-debut', 'mois-fin']) $(ref).append(...MOIS.map((m, k) => option(String(k + 1), m)));
  $('mois-debut').value = '1';
  $('mois-fin').value = '12';
  conteneur.querySelector('#liste-organismes-annee').append(...ORGANISMES.map(o => option(o, o)));

  function majFrequence() {
    const unique = $('frequence').value === 'unique';
    $('bloc-fin').hidden = unique;
    $('libelle-debut').textContent = unique ? 'Mois' : 'Du mois';
  }
  $('frequence').addEventListener('change', majFrequence);

  function majSens() {
    $('bloc-remb').hidden = $('sens').value !== '-1';
  }
  $('sens').addEventListener('change', majSens);
  $('compte').addEventListener('change', dessinerRembs);

  // Rubriques en cascade
  const selectsRubrique = [$('n1'), $('n2'), $('n3')];
  const visibles = liste => liste.filter(r => r.actif || rubriqueIds.includes(r.id));
  function majCascade() {
    let liste = visibles(racines);
    selectsRubrique.forEach((s, k) => {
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
  selectsRubrique.forEach((s, k) => s.addEventListener('change', () => {
    rubriqueIds = rubriqueIds.slice(0, k);
    if (s.value) rubriqueIds.push(Number(s.value));
    majCascade();
  }));
  function rubriqueFeuille() {
    const r = parId.get(rubriqueIds[rubriqueIds.length - 1]);
    return r && !r.enfants.some(e => e.actif) ? r.id : null;
  }

  // Remboursements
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
      if (r.type === 'organisme') source.setAttribute('list', 'liste-organismes-annee');
      source.value = r.source;
      source.addEventListener('input', () => { r.source = source.value; });
    } else {
      source = document.createElement('select');
      source.append(option('', '— Choisir —'));
      const payeur = Number($('compte').value);
      for (const c of actifs) if (c.id !== payeur) source.append(option(String(c.id), libelleCompte(c)));
      source.value = r.compteId;
      source.addEventListener('change', () => { r.compteId = source.value; });
    }
    const montant = document.createElement('input');
    montant.type = 'text';
    montant.inputMode = 'decimal';
    montant.placeholder = 'Vide = le reste';
    montant.value = r.texte;
    montant.addEventListener('input', () => { r.texte = montant.value; });
    bloc.append(
      champ('Remboursé par', type),
      champ(r.type === 'organisme' ? 'Organisme' : r.type === 'personne' ? 'Personne' : 'Compte', source),
      champ('Montant (€, facultatif)', montant),
      bouton('Retirer', 'petit danger', () => { rembs.splice(i, 1); dessinerRembs(); }));
    return bloc;
  }
  function dessinerRembs() {
    $('rembs').replaceChildren(...rembs.map((r, i) => blocRemb(r, i)));
  }
  $('ajout-remb').addEventListener('click', () => {
    rembs.push({ type: 'organisme', source: '', compteId: '', texte: '' });
    dessinerRembs();
  });

  function remplir(m, modification) {
    enEdition = modification ? m.id : null;
    $('titre-form').textContent = modification
      ? `Modifier « ${m.libelle} »`
      : `Nouvelle opération type (copie de « ${m.libelle} »)`;
    $('valider').textContent = modification ? 'Enregistrer la modification' : 'Ajouter';
    $('annuler').hidden = false;
    $('compte').value = payeurs.some(c => c.id === m.compte_id) ? String(m.compte_id) : '';
    $('sens').value = String(m.sens);
    $('montant').value = montantPourSaisie(m.montant);
    $('frequence').value = m.type;
    $('mois-debut').value = String(m.mois_debut);
    $('mois-fin').value = String(m.mois_fin ?? 12);
    $('detail').value = m.detail ?? '';
    rubriqueIds = ancetres(m.rubrique_id);
    rembs = m.rembs.map(x => ({
      type: x.type, source: x.source ?? '', compteId: x.compte_id ? String(x.compte_id) : '',
      texte: x.montant !== null ? montantPourSaisie(x.montant) : '',
    }));
    majCascade();
    majFrequence();
    majSens();
    dessinerRembs();
    conteneur.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('annuler').addEventListener('click', () => afficherAnnee(conteneur));

  $('form').addEventListener('submit', async e => {
    e.preventDefault();
    const compteId = Number($('compte').value);
    const sens = Number($('sens').value);
    const montant = lireMontant($('montant').value);
    const type = $('frequence').value;
    const debut = Number($('mois-debut').value);
    const fin = type === 'unique' ? null : Number($('mois-fin').value);
    const rubrique = rubriqueFeuille();
    const detail = $('detail').value.trim() || null;

    if (!compteId) return message('Choisis un compte.', 'erreur');
    if (!montant || montant < 0) return message('Saisis un montant positif : le sens est donné par « Dépense / Revenu ».', 'erreur');
    if (type === 'repetee' && fin < debut) return message('Le mois de fin doit être après le mois de début.', 'erreur');
    if (!rubrique) return message("Choisis la rubrique jusqu'au dernier niveau.", 'erreur');

    const aEnregistrer = [];
    if (sens === -1) {
      let fixe = 0;
      let vides = 0;
      for (const [i, r] of rembs.entries()) {
        const m = r.texte.trim() === '' ? null : lireMontant(r.texte);
        if (m !== null && (!m || m < 0)) return message(`Remboursement ${i + 1} : montant invalide.`, 'erreur');
        if (m === null) vides++;
        else fixe += m;
        if (r.type === 'compte') {
          const source = Number(r.compteId);
          if (!source || source === compteId) return message(`Remboursement ${i + 1} : choisis un autre compte.`, 'erreur');
          if (!etapesDette(source, compteId)) {
            return message(`Remboursement ${i + 1} : rattache d'abord « ${nomCompte(source)} » à son compte pivot ` +
                           'dans « Gérer les comptes ».', 'erreur');
          }
          aEnregistrer.push({ type: 'compte', source: null, compteId: source, montant: m });
        } else {
          if (!r.source.trim()) return message(`Remboursement ${i + 1} : indique qui rembourse.`, 'erreur');
          aEnregistrer.push({ type: r.type, source: r.source.trim(), compteId: null, montant: m });
        }
      }
      if (vides > 1) return message('Un seul remboursement peut avoir un montant vide (= le reste).', 'erreur');
      if (fixe > montant) return message('Les remboursements dépassent le montant.', 'erreur');
    }

    try {
      db.executer('BEGIN');
      let id = enEdition;
      if (id) {
        db.executer(
          `UPDATE modeles_annee SET compte_id = ?, sens = ?, rubrique_id = ?, detail = ?, montant = ?,
                  type = ?, mois_debut = ?, mois_fin = ? WHERE id = ?`,
          [compteId, sens, rubrique, detail, montant, type, debut, fin, id]);
        db.executer('DELETE FROM modeles_annee_remb WHERE modele_id = ?', [id]);
      } else {
        db.executer(
          `INSERT INTO modeles_annee (compte_id, sens, rubrique_id, detail, montant, type, mois_debut, mois_fin)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [compteId, sens, rubrique, detail, montant, type, debut, fin]);
        id = db.lire('SELECT last_insert_rowid() AS id')[0].id;
      }
      aEnregistrer.forEach((r, k) => db.executer(
        `INSERT INTO modeles_annee_remb (modele_id, type, source, compte_id, montant, ordre) VALUES (?, ?, ?, ?, ?, ?)`,
        [id, r.type, r.source, r.compteId, r.montant, k + 1]));
      db.executer('COMMIT');
    } catch (err) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Enregistrement impossible : ${err.message}`, 'erreur');
    }
    await sauvegarder(enEdition ? 'Opération type modifiée.' : 'Opération type ajoutée.');
  });

  // ---------- Liste ----------
  const texteRembs = m => m.rembs.map(x =>
    `${x.type === 'compte' ? nomCompte(x.compte_id) : x.source} ${x.montant !== null ? euros(x.montant) : '(le reste)'}`)
    .join(', ') || '—';

  $('nb').textContent = String(modeles.length);
  $('vide').hidden = modeles.length > 0;
  let totalAnnuel = 0;
  for (const m of modeles) {
    const signe = m.sens * m.montant;
    const annuel = signe * moisDuModele(m).length;
    if (m.actif) totalAnnuel += annuel;
    const tr = document.createElement('tr');
    if (!m.actif) tr.className = 'inactif';
    tr.append(
      creer('td', null, m.libelle),
      creer('td', null, nomCompte(m.compte_id)),
      creer('td', null, chemin(m.rubrique_id)),
      creer('td', signe < 0 ? 'num negatif' : 'num', euros(signe)),
      creer('td', null, texteFrequence(m)),
      creer('td', null, texteRembs(m)),
      creer('td', annuel < 0 ? 'num negatif' : 'num', euros(annuel)),
      creer('td', null, m.annees.join(', ') || '—'));
    const td = creer('td', 'col-actions');
    const div = creer('div', 'actions-ligne');
    div.append(
      bouton('Modifier', 'petit secondaire', () => remplir(m, true)),
      bouton('Dupliquer', 'petit secondaire', () => remplir(m, false)),
      bouton(m.actif ? 'Désactiver' : 'Réactiver', 'petit secondaire', async () => {
        db.executer('UPDATE modeles_annee SET actif = ? WHERE id = ?', [m.actif ? 0 : 1, m.id]);
        await sauvegarder(m.actif ? 'Opération type désactivée.' : 'Opération type réactivée.');
      }),
      bouton('Supprimer', 'petit danger', async () => {
        if (!confirm(`Supprimer l'opération type « ${m.libelle} » ?\n\n` +
                     'Les opérations prévues déjà créées avec elle sont conservées.')) return;
        db.executer('DELETE FROM modeles_annee WHERE id = ?', [m.id]); // remboursements et suivi suivent
        await sauvegarder('Opération type supprimée.');
      }));
    td.append(div);
    tr.append(td);
    $('liste').append(tr);
  }
  if (modeles.some(m => m.actif)) {
    const tr = creer('tr', 'ligne-total');
    tr.append(creer('td', null, 'Solde net sur une année (opérations actives, hors remboursements)'),
      creer('td'), creer('td'), creer('td'), creer('td'), creer('td'),
      creer('td', totalAnnuel < 0 ? 'num negatif' : 'num', euros(totalAnnuel)), creer('td'), creer('td'));
    $('liste').append(tr);
  }

  // ---------- Export Excel (même format que l'import) ----------
  $('exporter').addEventListener('click', () => {
    const XLSX = window.XLSX;
    if (!XLSX) return message("La bibliothèque Excel n'est pas chargée.", 'erreur');
    const noms = id => {
      const n = [];
      for (let r = parId.get(id); r; r = parId.get(r.parent_id)) n.unshift(r.nom);
      return n;
    };
    const donnees = [COLONNES_EXCEL];
    for (const m of modeles) {
      const n = noms(m.rubrique_id);
      const ligne = [nomCompte(m.compte_id), m.sens === 1 ? 'Revenu' : 'Dépense', n[0] ?? '', n[1] ?? '', n[2] ?? '',
        m.detail ?? '', m.montant / 100, MOIS[m.mois_debut - 1], m.type === 'repetee' ? MOIS[m.mois_fin - 1] : ''];
      for (const r of m.rembs) {
        const source = r.type === 'compte' ? nomCompte(r.compte_id)
          : r.type === 'personne' ? `${PREFIXE_EXCEL_PERSONNE}${r.source}` : r.source;
        ligne.push(source, r.montant !== null ? r.montant / 100 : '');
      }
      donnees.push(ligne);
    }
    const feuille = XLSX.utils.aoa_to_sheet(donnees);
    const classeur = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(classeur, feuille, 'Opérations types');
    XLSX.writeFile(classeur, `operations-types-${new Date().toLocaleDateString('sv-SE')}.xlsx`);
  });

  // ---------- Création des opérations prévues d'une année ----------
  function inserer({ compteId, montant, libelle, lieeA, rubrique, detail, mois }) {
    db.executer(
      `INSERT INTO operations (compte_id, statut, montant_total, montant_estime, date_banque,
                               libelle_bancaire, mode_saisie, operation_liee_id)
       VALUES (?, 'prevue', ?, ?, NULL, ?, 'annee_auto', ?)`, [compteId, montant, montant, libelle, lieeA]);
    const id = db.lire('SELECT last_insert_rowid() AS id')[0].id;
    db.executer(
      `INSERT INTO lignes_operation (operation_id, rubrique_id, montant, libelle_detail, mois_imputation, ordre)
       VALUES (?, ?, ?, ?, ?, 1)`, [id, rubrique, montant, detail, mois]);
    return id;
  }

  // Crée l'opération d'un mois et ses remboursements prévus ; renvoie le nombre d'opérations créées
  function creerMois(m, annee, numMois) {
    const mois = `${annee}-${pad(numMois)}-01`;
    const commun = { rubrique: m.rubrique_id, detail: m.detail, mois };
    const id = inserer({ ...commun, compteId: m.compte_id, montant: m.sens * m.montant, libelle: null, lieeA: null });
    let nb = 1;
    if (m.sens !== -1) return nb;
    const fixe = m.rembs.reduce((s, r) => s + (r.montant ?? 0), 0);
    for (const r of m.rembs) {
      const montant = r.montant ?? m.montant - fixe;
      if (montant <= 0) continue;
      if (r.type === 'compte') {
        for (const [debiteur, crediteur] of etapesDette(r.compte_id, m.compte_id)) {
          const idDeb = inserer({ ...commun, compteId: debiteur, montant: -montant, lieeA: id,
                                  libelle: `Remboursement à ${nomCompte(crediteur)}` });
          const idCred = inserer({ ...commun, compteId: crediteur, montant, lieeA: id,
                                   libelle: `Remboursement par ${nomCompte(debiteur)}` });
          db.executer('UPDATE operations SET contrepartie_id = ? WHERE id = ?', [idCred, idDeb]);
          db.executer('UPDATE operations SET contrepartie_id = ? WHERE id = ?', [idDeb, idCred]);
          nb += 2;
        }
      } else {
        const libelle = r.type === 'personne' ? `${PREFIXE_PERSONNE}${r.source}` : `Remboursement ${r.source}`;
        inserer({ ...commun, compteId: m.compte_id, montant, lieeA: id, libelle });
        nb++;
      }
    }
    return nb;
  }

  const anneeValide = a => Number.isInteger(a) && a >= 2000 && a <= 2100;
  const aCreer = annee => modeles.filter(m => m.actif && !m.annees.includes(annee));

  // Opérations prévues encore modifiables créées pour une année (les remboursements suivent leur dépense)
  const prevuesCreees = annee => db.lire(`
    SELECT DISTINCT o.id FROM operations o
    JOIN lignes_operation l ON l.operation_id = o.id
    WHERE o.mode_saisie = 'annee_auto' AND o.statut = 'prevue' AND l.mois_imputation LIKE ?
      AND (o.operation_liee_id IS NULL
           OR (SELECT p.statut FROM operations p WHERE p.id = o.operation_liee_id) = 'prevue')`,
    [`${annee}-%`]).map(x => x.id);

  function majResume() {
    const annee = Number($('annee').value);
    if (!anneeValide(annee)) {
      $('resume').textContent = 'Indique une année valide.';
      $('resume').className = 'reste erreur';
      $('generer').disabled = true;
      $('annuler-annee').disabled = true;
      return;
    }
    const liste = aCreer(annee);
    const deja = modeles.filter(m => m.actif && m.annees.includes(annee)).length;
    const nbOps = liste.reduce((s, m) => s + moisDuModele(m).length, 0);
    let texte = liste.length === 0
      ? `Rien à créer pour ${annee}.`
      : `${liste.length} opération(s) type → ${nbOps} opération(s) prévue(s) en ${annee} (plus leurs remboursements).`;
    if (deja > 0) texte += ` ${deja} opération(s) type déjà créée(s) pour ${annee} : ignorée(s).`;
    $('resume').textContent = texte;
    $('resume').className = `reste ${liste.length > 0 ? 'succes' : ''}`;
    $('generer').disabled = liste.length === 0;
    $('generer').textContent = `Créer les opérations prévues de ${annee}`;
    $('annuler-annee').disabled = prevuesCreees(annee).length === 0;
    $('annuler-annee').textContent = `Supprimer les opérations prévues créées pour ${annee}`;
  }
  $('annee').value = String(anneeChoisie);
  $('annee').addEventListener('input', () => {
    const a = Number($('annee').value);
    if (anneeValide(a)) anneeChoisie = a;
    majResume();
  });

  $('generer').addEventListener('click', async () => {
    const annee = Number($('annee').value);
    const liste = aCreer(annee);
    if (liste.length === 0) return;
    // Contrôles : compte actif, rubrique utilisable, comptes de remboursement actifs
    const problemes = [];
    for (const m of liste) {
      if (!compteParId.get(m.compte_id)?.actif) problemes.push(`« ${m.libelle} » : compte inactif`);
      if (!rubriqueUtilisable(m.rubrique_id)) problemes.push(`« ${m.libelle} » : rubrique inactive ou avec des sous-rubriques`);
      for (const r of m.rembs) {
        if (r.type !== 'compte') continue;
        if (!compteParId.get(r.compte_id)?.actif) problemes.push(`« ${m.libelle} » : compte de remboursement inactif`);
        else if (!etapesDette(r.compte_id, m.compte_id)) problemes.push(`« ${m.libelle} » : compte externe sans compte pivot`);
      }
    }
    if (problemes.length > 0) {
      return message(`Création impossible, corrige d'abord : ${problemes.join(' ; ')}.`, 'erreur');
    }
    const nbOps = liste.reduce((s, m) => s + moisDuModele(m).length, 0);
    if (!confirm(`Créer ${nbOps} opération(s) prévue(s) pour ${annee} à partir de ${liste.length} opération(s) type ?`)) return;
    let total = 0;
    try {
      db.executer('BEGIN');
      for (const m of liste) {
        for (const numMois of moisDuModele(m)) total += creerMois(m, annee, numMois);
        db.executer('INSERT INTO generations_annee (modele_id, annee) VALUES (?, ?)', [m.id, annee]);
      }
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Création impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder(`${total} opération(s) prévue(s) créée(s) pour ${annee} (remboursements compris).`);
  });

  $('annuler-annee').addEventListener('click', async () => {
    const annee = Number($('annee').value);
    const ids = prevuesCreees(annee);
    if (ids.length === 0) return;
    if (!confirm(`Supprimer les ${ids.length} opération(s) encore prévue(s) créées automatiquement pour ${annee} ?\n\n` +
                 'Les opérations déjà réalisées (pointées avec la banque) sont conservées. ' +
                 `Tu pourras ensuite recréer l'année ${annee}.`)) return;
    try {
      db.executer('BEGIN');
      for (let k = 0; k < ids.length; k += 500) {
        const lot = ids.slice(k, k + 500);
        const marques = lot.map(() => '?').join(',');
        db.executer(`UPDATE operations SET contrepartie_id = NULL WHERE contrepartie_id IN (${marques})`, lot);
        db.executer(`DELETE FROM operations WHERE id IN (${marques})`, lot);
      }
      db.executer('DELETE FROM generations_annee WHERE annee = ?', [annee]);
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Suppression impossible : ${e.message}`, 'erreur');
    }
    await sauvegarder(`${ids.length} opération(s) prévue(s) supprimée(s) pour ${annee}.`);
  });

  // ---------- Démarrage ----------
  majCascade();
  majFrequence();
  majSens();
  dessinerRembs();
  majResume();
}
