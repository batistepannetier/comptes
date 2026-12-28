import * as db from '../db.js';
import { message, euros, lireMontant, normaliser } from '../outils.js';
import { TYPES_PROVISION, moisCourant, moisTexte, periodeTexte, chevauche } from '../provisions-calcul.js';

const COLONNES = ['Compte', 'Niveau 1', 'Niveau 2', 'Niveau 3', 'Type', 'Montant', 'Début', 'Fin', 'Statut'];
const SEP = '\u0001';
const libelleType = v => TYPES_PROVISION.find(t => t.valeur === v)?.libelle ?? v;
const pad = n => String(n).padStart(2, '0');

// Index des rubriques par chemin normalisé (« courses␁alimentation␁biocoop »)
function chargerRubriques() {
  const toutes = db.lire('SELECT id, nom, parent_id, actif FROM rubriques');
  const parId = new Map(toutes.map(r => [r.id, r]));
  const noms = id => {
    const n = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) n.unshift(r.nom);
    return n;
  };
  const parChemin = new Map();
  for (const r of parId.values()) parChemin.set(noms(r.id).map(normaliser).join(SEP), r);
  return { parChemin, chemin: id => noms(id).join(' › ') };
}

function lireType(texte) {
  const n = normaliser(texte);
  if (n.startsWith('mens')) return 'mensuelle';
  if (n.startsWith('annu')) return 'annuelle';
  return null;
}

// "2026" | "2026-09" | "09/2026" | "01/09/2026" → { annee, mois (1-12 ou null) } ; invalide → null
function lireBorne(texte) {
  const valider = (annee, mois) =>
    (annee >= 2000 && annee <= 2100 && (mois === null || (mois >= 1 && mois <= 12)) ? { annee, mois } : null);
  let m;
  if ((m = texte.match(/^(\d{4})$/))) return valider(Number(m[1]), null);
  if ((m = texte.match(/^(\d{4})-(\d{1,2})$/))) return valider(Number(m[1]), Number(m[2]));
  if ((m = texte.match(/^(\d{1,2})\/(\d{4})$/))) return valider(Number(m[2]), Number(m[1]));
  if ((m = texte.match(/^\d{1,2}\/(\d{1,2})\/(\d{4})$/))) return valider(Number(m[2]), Number(m[1]));
  return null;
}

export function afficherImportProvisions(conteneur) {
  const now = moisCourant();
  const { parChemin, chemin } = chargerRubriques();
  const comptes = db.lire('SELECT id, nom, type, actif FROM comptes');
  const compteParNom = new Map(comptes.map(c => [normaliser(c.nom), c]));
  const nomCompte = id => comptes.find(c => c.id === id)?.nom ?? '?';
  const existantes = db.lire('SELECT compte_id, rubrique_id, mois_debut, mois_fin FROM provisions');

  let analyse = null;
  let entetesModifie = false; // l'utilisateur a-t-il touché la case « en-têtes » ?

  conteneur.innerHTML = `
    <p><a href="#/provisions" class="retour">← Retour aux provisions</a></p>
    <section>
      <h2>Importer des provisions depuis Excel</h2>
      <p class="discret">
        Colonnes attendues, dans cet ordre : ${COLONNES.join(' · ')}.
        Copie-les dans Excel avec Ctrl + C, puis colle-les ci-dessous avec Ctrl + V.
      </p>
      <ul class="discret aide">
        <li>Compte : un compte courant actif. Rubrique : n'importe quel niveau (les niveaux 2 et 3 peuvent rester vides).</li>
        <li>Type : « Mensuelle » ou « Annuelle ». Montant : mensuel pour une provision mensuelle, annuel pour une annuelle.</li>
        <li>Début et Fin : 2026, 2026-09, 09/2026 ou 01/09/2026. Pour une annuelle, seule l'année compte.
            Début vide = ${moisTexte(now.annee, now.mois).split('-').reverse().join('/')} (mensuelle) ou ${now.annee} (annuelle).
            Fin vide = sans fin. Une année seule en Fin vaut décembre.</li>
        <li>Statut facultatif (vide = Active). Mets les colonnes Début et Fin au format Texte dans Excel.</li>
        <li>Une provision qui existe déjà sur le même compte et la même rubrique pour une période qui se chevauche n'est pas recréée.</li>
      </ul>
      <div class="actions-ligne" style="margin-bottom: 10px;">
        <button type="button" class="bouton-lien" data-ref="copier">📋 Copier les en-têtes</button>
      </div>
      <label>Données copiées depuis Excel
        <textarea data-ref="collage" rows="10" spellcheck="false"
          placeholder="Compte Commun → Voyages → (vide) → (vide) → Annuelle → 6000 → 2026"></textarea>
      </label>
      <div class="options">
        <label class="case"><input type="checkbox" data-ref="entetes"> La première ligne contient les en-têtes</label>
      </div>
    </section>
    <section data-ref="apercu" hidden>
      <h2>Aperçu</h2>
      <p data-ref="resume" aria-live="polite"></p>
      <div data-ref="bloc-erreurs" hidden>
        <h3>Lignes ignorées</h3>
        <ul class="erreurs" data-ref="erreurs"></ul>
      </div>
      <div class="defilement apercu-liste">
        <table>
          <thead><tr>
            <th>Ligne</th><th>Compte</th><th>Rubrique</th><th>Type</th><th class="num">Montant</th>
            <th>Période</th><th>Statut</th><th>Import</th>
          </tr></thead>
          <tbody data-ref="liste"></tbody>
        </table>
      </div>
      <div class="boutons-form">
        <button type="button" data-ref="importer">Importer</button>
      </div>
    </section>`;
  const $ = ref => conteneur.querySelector(`[data-ref="${ref}"]`);

  // ---------- Analyse d'une ligne ----------
  function analyserLigne(cellules) {
    const [compteTxt = '', n1 = '', n2 = '', n3 = '', typeTxt = '', montantTxt = '',
           debutTxt = '', finTxt = '', statutTxt = ''] = cellules;
    const erreur = raison => ({ erreur: raison });

    // Compte courant
    if (!compteTxt) return erreur('compte manquant');
    const compte = compteParNom.get(normaliser(compteTxt));
    if (!compte) return erreur(`compte « ${compteTxt} » inconnu`);
    if (compte.type !== 'Courant') return erreur(`« ${compte.nom} » n'est pas un compte courant`);
    if (!compte.actif) return erreur(`compte « ${compte.nom} » inactif`);

    // Rubrique (niveaux vides autorisés seulement à la fin)
    const noms = [n1, n2, n3];
    while (noms.length > 0 && !noms[noms.length - 1]) noms.pop();
    if (noms.length === 0) return erreur('rubrique manquante');
    if (noms.some(n => !n)) return erreur('case vide au milieu de la rubrique');
    const rub = parChemin.get(noms.map(normaliser).join(SEP));
    if (!rub) return erreur(`rubrique « ${noms.join(' › ')} » introuvable`);
    if (!rub.actif) return erreur(`rubrique « ${chemin(rub.id)} » inactive`);

    // Type et montant
    const type = lireType(typeTxt);
    if (!type) return erreur(`type « ${typeTxt} » invalide (Mensuelle ou Annuelle)`);
    const montant = lireMontant(montantTxt.replace(/€/g, '').trim());
    if (!montant || montant <= 0) return erreur(`montant « ${montantTxt} » invalide`);

    // Période (AAAA-MM)
    const annuelle = type === 'annuelle';
    let debut;
    if (debutTxt === '') {
      debut = annuelle ? `${now.annee}-01` : moisTexte(now.annee, now.mois);
    } else {
      const b = lireBorne(debutTxt);
      if (!b) return erreur(`début « ${debutTxt} » invalide`);
      debut = `${b.annee}-${annuelle ? '01' : pad(b.mois ?? 1)}`;
    }
    let fin = null;
    if (finTxt !== '') {
      const b = lireBorne(finTxt);
      if (!b) return erreur(`fin « ${finTxt} » invalide`);
      fin = `${b.annee}-${annuelle ? '12' : pad(b.mois ?? 12)}`;
      if (fin < debut) return erreur('la fin est antérieure au début');
    }

    // Statut
    let actif = 1;
    if (statutTxt !== '') {
      const s = normaliser(statutTxt);
      if (s.startsWith('inacti')) actif = 0;
      else if (!s.startsWith('acti')) return erreur(`statut « ${statutTxt} » invalide (Active ou Inactive)`);
    }

    return { compte: compte.id, rubrique: rub.id, type, montant, mois_debut: debut, mois_fin: fin, actif };
  }

  // ---------- Lecture du collage ----------
  function lire(texte, avecEntetes) {
    const separateur = texte.includes('\t') ? '\t' : ';';
    const lignes = [];
    const erreurs = [];
    texte.split(/\r?\n/).forEach((brute, i) => {
      const numero = i + 1;
      if (avecEntetes && i === 0) return;
      const cellules = brute.split(separateur)
        .map(c => c.replace(/^"|"$/g, '').trim().replace(/\s+/g, ' '));
      while (cellules.length > 0 && cellules[cellules.length - 1] === '') cellules.pop();
      if (cellules.length === 0) return;
      if (cellules.length > COLONNES.length) {
        erreurs.push({ numero, raison: `plus de ${COLONNES.length} colonnes` });
        return;
      }
      const r = analyserLigne(cellules);
      if (r.erreur) { erreurs.push({ numero, raison: r.erreur }); return; }

      if (lignes.some(x => x.compte === r.compte && x.rubrique === r.rubrique && chevauche(x, r))) {
        erreurs.push({ numero, raison: 'même compte, même rubrique et période qui chevauche une ligne précédente' });
        return;
      }
      const existe = existantes.some(x =>
        x.compte_id === r.compte && x.rubrique_id === r.rubrique && chevauche(x, r));
      lignes.push({ numero, ...r, existe });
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

  function dessiner() {
    const texte = $('collage').value;
    if (texte.trim() === '') { analyse = null; $('apercu').hidden = true; return; }

    // Détection automatique de la ligne d'en-têtes (tant que la case n'a pas été touchée)
    if (!entetesModifie) {
      const premiere = texte.split(/\r?\n/)[0].split(texte.includes('\t') ? '\t' : ';')[0] ?? '';
      $('entetes').checked = normaliser(premiere.replace(/^"|"$/g, '')) === 'compte';
    }

    analyse = lire(texte, $('entetes').checked);
    const nouvelles = analyse.lignes.filter(l => !l.existe);

    $('apercu').hidden = false;
    let resume = `${nouvelles.length} provision(s) à créer, ${analyse.lignes.length - nouvelles.length} déjà existante(s)`;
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
      tr.append(
        cellule(String(l.numero)),
        cellule(nomCompte(l.compte)),
        cellule(chemin(l.rubrique)),
        cellule(libelleType(l.type)),
        cellule(`${euros(l.montant)}${l.type === 'annuelle' ? ' / an' : ' / mois'}`, 'num'),
        cellule(periodeTexte(l)),
        cellule(l.actif ? 'Active' : 'Inactive'),
        cellule(l.existe ? 'Existe déjà' : 'Nouvelle', l.existe ? 'discret' : 'statut-nouvelle'));
      return tr;
    }));

    $('importer').textContent = `Importer ${nouvelles.length} provision(s)`;
    $('importer').disabled = nouvelles.length === 0;
  }

  $('collage').addEventListener('input', dessiner);
  $('entetes').addEventListener('change', () => { entetesModifie = true; dessiner(); });

  $('copier').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(COLONNES.join('\t'));
      message('En-têtes copiés : colle-les dans la première ligne de ton fichier Excel.', 'succes');
    } catch {
      message(`Copie impossible. En-têtes : ${COLONNES.join(' · ')}`, 'erreur');
    }
  });

  // ---------- Import ----------
  async function importer() {
    if (!analyse) return;
    const nouvelles = analyse.lignes.filter(l => !l.existe);
    if (nouvelles.length === 0) return;
    let question = `Créer ${nouvelles.length} provision(s) ?`;
    if (analyse.erreurs.length > 0) question += `\n\n${analyse.erreurs.length} ligne(s) en erreur seront ignorées.`;
    if (!confirm(question)) return;

    const anneeDe = t => (t ? Number(t.slice(0, 4)) : null);
    try {
      db.executer('BEGIN');
      for (const l of nouvelles) {
        db.executer(
          `INSERT INTO provisions (compte_id, rubrique_id, type, montant, mois_debut, mois_fin, annee_debut, annee_fin, actif)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [l.compte, l.rubrique, l.type, l.montant, l.mois_debut, l.mois_fin,
           anneeDe(l.mois_debut), anneeDe(l.mois_fin), l.actif]);
      }
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Import impossible, aucune provision créée : ${e.message}`, 'erreur');
    }

    afficherImportProvisions(conteneur); // repart d'une page vide
    try {
      await db.enregistrer();
      message(`${nouvelles.length} provision(s) importée(s) et enregistrée(s).`, 'succes');
    } catch (e) {
      message(`Provisions importées, mais l'enregistrement du fichier a échoué : ${e.message}`, 'erreur');
    }
  }
  $('importer').addEventListener('click', importer);
}