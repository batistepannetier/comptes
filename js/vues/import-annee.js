import * as db from '../db.js';
import { message, euros, lireMontant, normaliser } from '../outils.js';
import { COLONNES_EXCEL as COLONNES, NB_REMB_EXCEL as NB_REMB, PREFIXE_EXCEL_PERSONNE, MOIS_ANNEE } from './annee.js';

const TYPE_EXTERNE = 'Externe';
const LONGUEUR_DETAIL = 200;
const LONGUEUR_SOURCE = 60;
const SEP = '\u0001';
const MOIS_NORMALISES = MOIS_ANNEE.map(normaliser);

// Index des rubriques par chemin normalisé (« logement␁energie␁electricite »)
function chargerRubriques() {
  const toutes = db.lire('SELECT id, nom, parent_id, actif FROM rubriques');
  const parId = new Map(toutes.map(r => [r.id, { ...r, enfants: [] }]));
  for (const r of parId.values()) parId.get(r.parent_id)?.enfants.push(r);
  const noms = id => {
    const n = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) n.unshift(r.nom);
    return n;
  };
  const parChemin = new Map();
  for (const r of parId.values()) parChemin.set(noms(r.id).map(normaliser).join(SEP), r);
  const chemin = id => noms(id).join(' › ');
  return { parChemin, chemin };
}

// "3", "03", "mars", "Mars" → 3 ; vide → null ; invalide → undefined
function lireMois(texte) {
  const t = normaliser(texte);
  if (t === '') return null;
  if (/^\d{1,2}$/.test(t)) {
    const n = Number(t);
    return n >= 1 && n <= 12 ? n : undefined;
  }
  const k = MOIS_NORMALISES.indexOf(t);
  if (k >= 0) return k + 1;
  const abrege = MOIS_NORMALISES.findIndex(m => t.length >= 3 && m.startsWith(t.replace(/\.$/, '')));
  return abrege >= 0 ? abrege + 1 : undefined;
}

// "45,90 €" → 4590 ; vide → { vide } ; invalide → null
function lireCelluleMontant(texte) {
  const t = texte.replace(/€/g, '').trim();
  if (t === '') return { vide: true };
  const m = lireMontant(t);
  return m && m > 0 ? { valeur: m } : null;
}

export function afficherImportAnnee(conteneur) {
  const { parChemin, chemin } = chargerRubriques();
  const comptes = db.lire('SELECT id, nom, type, actif, compte_rattachement_id FROM comptes');
  const compteParNom = new Map(comptes.map(c => [normaliser(c.nom), c]));
  const compteParId = new Map(comptes.map(c => [c.id, c]));
  const nomCompte = id => compteParId.get(id)?.nom ?? '?';
  const estExterne = id => compteParId.get(id)?.type === TYPE_EXTERNE;

  function etapesDettePossibles(debiteur, crediteur) {
    for (const id of [debiteur, crediteur]) {
      if (estExterne(id) && !compteParId.get(id).compte_rattachement_id) return false;
    }
    return true;
  }

  // Opérations types existantes : compte|sens|rubrique|détail|montant|mois début|mois fin
  const cle = x => [x.compte, x.sens, x.rubrique, normaliser(x.detail ?? ''), x.montant, x.debut, x.fin ?? ''].join('|');
  const existantes = new Set(db.lire(
    'SELECT compte_id, sens, rubrique_id, detail, montant, mois_debut, mois_fin FROM modeles_annee')
    .map(m => cle({ compte: m.compte_id, sens: m.sens, rubrique: m.rubrique_id, detail: m.detail,
                    montant: m.montant, debut: m.mois_debut, fin: m.mois_fin })));

  let analyse = null;
  let entetesModifie = false;

  conteneur.innerHTML = `
    <p><a href="#/annee" class="retour">← Retour à la préparation de l'année</a></p>
    <section>
      <h2>Importer des opérations types depuis Excel</h2>
      <p class="discret">
        Colonnes attendues, dans cet ordre : ${COLONNES.join(' · ')}.
        Copie-les dans Excel avec Ctrl + C, puis colle-les ci-dessous avec Ctrl + V.
      </p>
      <ul class="discret aide">
        <li>Compte : un de tes comptes actifs (pas un compte externe). Sens : « Dépense » ou « Revenu » (vide = Dépense).</li>
        <li>Rubrique : jusqu'au dernier niveau (les niveaux vides sont autorisés à la fin). Montant toujours positif.</li>
        <li>Mois : numéro (1 à 12) ou nom (janvier, févr.…). Mois fin vide = une seule fois, sur le mois de début.
            Mois début janvier et mois fin décembre = tous les mois.</li>
        <li>Remboursé par : le nom d'un compte, un organisme (Mutuelle…), ou une personne en écrivant
            « ${PREFIXE_EXCEL_PERSONNE}Maman ». Montant vide = le reste (un seul possible). Uniquement pour une dépense.</li>
        <li>Une opération type identique (compte, sens, rubrique, détail, montant et mois) n'est pas recréée.</li>
        <li>Astuce : le bouton « Exporter en Excel » de la page précédente produit exactement ce format.</li>
      </ul>
      <div class="actions-ligne" style="margin-bottom: 10px;">
        <button type="button" class="bouton-lien" data-ref="copier">📋 Copier les en-têtes</button>
      </div>
      <label>Données copiées depuis Excel
        <textarea data-ref="collage" rows="10" spellcheck="false"></textarea>
      </label>
      <div class="options">
        <label class="case"><input type="checkbox" data-ref="entetes"> La première ligne contient les en-têtes</label>
      </div>
    </section>
    <section data-ref="apercu" hidden>
      <h2>Aperçu</h2>
      <p data-ref="resume"></p>
      <div data-ref="bloc-erreurs" hidden>
        <h3>Lignes ignorées</h3>
        <ul class="erreurs" data-ref="erreurs"></ul>
      </div>
      <div class="defilement apercu-liste">
        <table>
          <thead><tr>
            <th>Ligne</th><th>Opération</th><th>Compte</th><th>Rubrique</th><th class="num">Montant</th>
            <th>Fréquence</th><th>Remboursements</th><th>Statut</th>
          </tr></thead>
          <tbody data-ref="liste"></tbody>
        </table>
      </div>
      <button type="button" data-ref="importer">Importer</button>
    </section>`;

  const $ = ref => conteneur.querySelector(`[data-ref="${ref}"]`);

  $('copier').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(COLONNES.join('\t'));
      message('En-têtes copiés : colle-les dans la première ligne de ton fichier Excel.', 'succes');
    } catch {
      message("Copie impossible : le navigateur n'autorise pas l'accès au presse-papiers.", 'erreur');
    }
  });

  // ---------- Analyse d'une ligne ----------
  function analyserLigne(cellules) {
    const [compteTxt = '', sensTxt = '', n1 = '', n2 = '', n3 = '', detailTxt = '', montantTxt = '',
           debutTxt = '', finTxt = '', ...restes] = cellules;
    const erreur = raison => ({ erreur: raison });

    // Compte
    if (!compteTxt) return erreur('compte manquant');
    const compte = compteParNom.get(normaliser(compteTxt));
    if (!compte) return erreur(`compte « ${compteTxt} » inconnu`);
    if (!compte.actif) return erreur(`compte « ${compte.nom} » inactif`);
    if (compte.type === TYPE_EXTERNE) return erreur(`« ${compte.nom} » est un compte externe`);

    // Sens
    const s = normaliser(sensTxt);
    let sens;
    if (s === '' || s.startsWith('dep')) sens = -1;
    else if (s.startsWith('rev')) sens = 1;
    else return erreur(`sens « ${sensTxt} » inconnu (Dépense ou Revenu)`);

    // Rubrique
    const noms = [n1, n2, n3];
    while (noms.length > 0 && !noms[noms.length - 1]) noms.pop();
    if (noms.length === 0) return erreur('rubrique manquante');
    if (noms.some(n => !n)) return erreur('case vide au milieu de la rubrique');
    const rub = parChemin.get(noms.map(normaliser).join(SEP));
    if (!rub) return erreur(`rubrique « ${noms.join(' › ')} » introuvable`);
    if (!rub.actif) return erreur(`rubrique « ${chemin(rub.id)} » inactive`);
    if (rub.enfants.some(e => e.actif)) return erreur(`« ${chemin(rub.id)} » a des sous-rubriques : précise le niveau suivant`);

    // Détail et montant
    const detail = detailTxt || null;
    if (detail && detail.length > LONGUEUR_DETAIL) return erreur(`détail de plus de ${LONGUEUR_DETAIL} caractères`);
    const m = lireCelluleMontant(montantTxt);
    if (!m || m.vide) return erreur(`montant « ${montantTxt} » invalide (positif obligatoire)`);
    const montant = m.valeur;

    // Mois
    const debut = lireMois(debutTxt);
    if (debut === null) return erreur('mois de début manquant');
    if (debut === undefined) return erreur(`mois de début « ${debutTxt} » invalide`);
    const fin = lireMois(finTxt);
    if (fin === undefined) return erreur(`mois de fin « ${finTxt} » invalide`);
    if (fin !== null && fin < debut) return erreur('le mois de fin est avant le mois de début');
    const type = fin === null ? 'unique' : 'repetee';

    // Remboursements (dépense uniquement)
    const rembs = [];
    for (let k = 0; k < NB_REMB; k++) {
      const source = restes[2 * k] ?? '';
      const montantRemb = restes[2 * k + 1] ?? '';
      if (!source && !montantRemb) continue;
      if (sens === 1) return erreur('un revenu ne peut pas avoir de remboursement');
      if (!source) return erreur(`remboursement ${k + 1} : montant sans compte, organisme ni personne`);
      const mr = lireCelluleMontant(montantRemb);
      if (!mr) return erreur(`remboursement ${k + 1} : montant « ${montantRemb} » invalide`);
      const valeur = mr.vide ? null : mr.valeur;
      const c = compteParNom.get(normaliser(source));
      if (c) {
        if (!c.actif) return erreur(`remboursement ${k + 1} : compte « ${c.nom} » inactif`);
        if (c.id === compte.id) return erreur(`remboursement ${k + 1} : même compte que le payeur`);
        if (!etapesDettePossibles(c.id, compte.id)) {
          return erreur(`remboursement ${k + 1} : « ${c.nom} » n'est rattaché à aucun compte pivot`);
        }
        rembs.push({ type: 'compte', source: null, compte: c.id, montant: valeur });
      } else {
        const personne = normaliser(source).startsWith(normaliser(PREFIXE_EXCEL_PERSONNE).trim())
          ? source.slice(source.indexOf(':') + 1).trim() : null;
        const nom = personne ?? source;
        if (!nom) return erreur(`remboursement ${k + 1} : nom de la personne manquant`);
        if (nom.length > LONGUEUR_SOURCE) return erreur(`remboursement ${k + 1} : nom de plus de ${LONGUEUR_SOURCE} caractères`);
        rembs.push({ type: personne !== null ? 'personne' : 'organisme', source: nom, compte: null, montant: valeur });
      }
    }
    if (rembs.filter(r => r.montant === null).length > 1) return erreur('un seul remboursement peut avoir un montant vide (= le reste)');
    if (rembs.reduce((s2, r) => s2 + (r.montant ?? 0), 0) > montant) return erreur('les remboursements dépassent le montant');

    return { compte: compte.id, sens, rubrique: rub.id, detail, montant, type, debut, fin, rembs };
  }

  // ---------- Lecture du collage ----------
  function lire(texte, avecEntetes) {
    const separateur = texte.includes('\t') ? '\t' : ';';
    const lignes = [];
    const erreurs = [];
    const vues = new Set();
    texte.split(/\r?\n/).forEach((brute, i) => {
      const numero = i + 1;
      if (avecEntetes && i === 0) return;
      const cellules = brute.split(separateur).map(c => c.replace(/^"|"$/g, '').trim().replace(/\s+/g, ' '));
      while (cellules.length > 0 && cellules[cellules.length - 1] === '') cellules.pop();
      if (cellules.length === 0) return;
      if (cellules.length > COLONNES.length) {
        erreurs.push({ numero, raison: `plus de ${COLONNES.length} colonnes` });
        return;
      }
      const r = analyserLigne(cellules);
      if (r.erreur) { erreurs.push({ numero, raison: r.erreur }); return; }
      const k = cle(r);
      if (vues.has(k)) { erreurs.push({ numero, raison: "doublon d'une ligne précédente du collage" }); return; }
      vues.add(k);
      lignes.push({ numero, ...r, existe: existantes.has(k) });
    });
    return { lignes, erreurs };
  }

  // ---------- Aperçu ----------
  function cellule(texte, classe) {
    const td = document.createElement('td');
    td.textContent = texte;
    if (classe) td.className = classe;
    return td;
  }

  const texteFrequence = l => (l.type === 'unique'
    ? `${MOIS_ANNEE[l.debut - 1]} uniquement`
    : l.debut === 1 && l.fin === 12 ? 'Tous les mois' : `${MOIS_ANNEE[l.debut - 1]} → ${MOIS_ANNEE[l.fin - 1]}`);
  const texteRembs = l => l.rembs.map(x =>
    `${x.type === 'compte' ? nomCompte(x.compte) : x.type === 'personne' ? `${x.source} (personne)` : x.source} ` +
    `${x.montant !== null ? euros(x.montant) : '(le reste)'}`).join(', ') || '—';

  function dessiner() {
    const texte = $('collage').value;
    if (texte.trim() === '') { analyse = null; $('apercu').hidden = true; return; }
    if (!entetesModifie) {
      const premiere = texte.split(/\r?\n/)[0].split(texte.includes('\t') ? '\t' : ';')[0] ?? '';
      $('entetes').checked = normaliser(premiere.replace(/^"|"$/g, '')) === 'compte';
    }
    analyse = lire(texte, $('entetes').checked);
    const nouvelles = analyse.lignes.filter(l => !l.existe);
    $('apercu').hidden = false;
    let resume = `${nouvelles.length} opération(s) type à créer, ${analyse.lignes.length - nouvelles.length} déjà existante(s)`;
    if (analyse.erreurs.length > 0) resume += `, ${analyse.erreurs.length} ligne(s) ignorée(s)`;
    $('resume').textContent = `${resume}.`;
    $('bloc-erreurs').hidden = analyse.erreurs.length === 0;
    $('erreurs').replaceChildren(...analyse.erreurs.map(e => {
      const li = document.createElement('li');
      li.textContent = `Ligne ${e.numero} : ${e.raison}`;
      return li;
    }));
    $('liste').replaceChildren(...analyse.lignes.map(l => {
      const tr = document.createElement('tr');
      const signe = l.sens * l.montant;
      tr.append(
        cellule(String(l.numero)),
        cellule(l.detail || chemin(l.rubrique)),
        cellule(nomCompte(l.compte)),
        cellule(chemin(l.rubrique)),
        cellule(euros(signe), signe < 0 ? 'num negatif' : 'num'),
        cellule(texteFrequence(l)),
        cellule(texteRembs(l)),
        cellule(l.existe ? 'Existe déjà' : 'Nouvelle', l.existe ? 'discret' : 'statut-nouvelle'));
      return tr;
    }));
    $('importer').textContent = `Importer ${nouvelles.length} opération(s) type`;
    $('importer').disabled = nouvelles.length === 0;
  }

  // ---------- Import ----------
  async function importer() {
    if (!analyse) return;
    const nouvelles = analyse.lignes.filter(l => !l.existe);
    if (nouvelles.length === 0) return;
    let question = `Créer ${nouvelles.length} opération(s) type ?`;
    if (analyse.erreurs.length > 0) question += `\n\n${analyse.erreurs.length} ligne(s) en erreur seront ignorées.`;
    if (!confirm(question)) return;
    try {
      db.executer('BEGIN');
      for (const l of nouvelles) {
        db.executer(
          `INSERT INTO modeles_annee (compte_id, sens, rubrique_id, detail, montant, type, mois_debut, mois_fin)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [l.compte, l.sens, l.rubrique, l.detail, l.montant, l.type, l.debut, l.fin]);
        const id = db.lire('SELECT last_insert_rowid() AS id')[0].id;
        l.rembs.forEach((r, k) => db.executer(
          `INSERT INTO modeles_annee_remb (modele_id, type, source, compte_id, montant, ordre) VALUES (?, ?, ?, ?, ?, ?)`,
          [id, r.type, r.source, r.compte, r.montant, k + 1]));
      }
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Import impossible : ${e.message}`, 'erreur');
    }
    try {
      await db.enregistrer();
      message(`${nouvelles.length} opération(s) type importée(s).`, 'succes');
    } catch (e) {
      message(`Import fait, mais l'enregistrement du fichier a échoué : ${e.message}`, 'erreur');
    }
    location.hash = '#/annee';
  }

  $('collage').addEventListener('input', dessiner);
  $('entetes').addEventListener('change', () => { entetesModifie = true; dessiner(); });
  $('importer').addEventListener('click', importer);
}
