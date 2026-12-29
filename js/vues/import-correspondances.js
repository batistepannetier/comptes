import * as db from '../db.js';
import { message, normaliser } from '../outils.js';
import { enregistrerCorrespondance, cleBout } from './correspondances.js';

const COLONNES = ['Bout de libellé', 'Niveau 1', 'Niveau 2', 'Niveau 3', 'Détail'];
const LONGUEUR_BOUT = 100;
const LONGUEUR_DETAIL = 200;
const SEP = '\u0001';

// Index des rubriques par chemin normalisé (« sante␁medecin␁enfants »)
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

export function afficherImportCorrespondances(conteneur) {
  const { parChemin, chemin } = chargerRubriques();
  const cle = (bout, rubrique, detail) => `${cleBout(bout)}|${rubrique}|${normaliser(detail ?? '')}`;
  const existantes = new Set(db.lire(`
    SELECT m.pattern, l.rubrique_id, l.libelle_detail_defaut
    FROM mapping_import_lignes l JOIN mapping_import m ON m.id = l.mapping_id`)
    .map(x => cle(x.pattern, x.rubrique_id, x.libelle_detail_defaut)));

  let analyse = null;
  let entetesModifie = false;

  conteneur.innerHTML = `
    <p><a href="#/correspondances" class="retour">← Retour aux correspondances</a></p>
    <section>
      <h2>Importer des correspondances depuis Excel</h2>
      <p class="discret">
        Colonnes attendues, dans cet ordre : ${COLONNES.join(' · ')}.
        Copie-les dans Excel avec Ctrl + C, puis colle-les ci-dessous avec Ctrl + V.
      </p>
      <ul class="discret aide">
        <li>La rubrique doit exister et aller jusqu'au dernier niveau (les niveaux vides sont autorisés à la fin).</li>
        <li>Un même bout peut apparaître sur plusieurs lignes avec des rubriques différentes :
            l'ordre des lignes donne l'ordre des propositions (la première est proposée par défaut).</li>
        <li>Une correspondance identique (même bout, même rubrique, même détail) n'est pas recréée.</li>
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
          <thead><tr><th>Ligne</th><th>Bout de libellé</th><th>Rubrique</th><th>Détail</th><th>Statut</th></tr></thead>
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

  function analyserLigne(cellules) {
    const [boutTxt = '', n1 = '', n2 = '', n3 = '', detailTxt = ''] = cellules;
    const erreur = raison => ({ erreur: raison });
    if (!boutTxt) return erreur('bout de libellé manquant');
    if (boutTxt.length < 2) return erreur('bout de libellé trop court (2 caractères minimum)');
    if (boutTxt.length > LONGUEUR_BOUT) return erreur(`bout de libellé de plus de ${LONGUEUR_BOUT} caractères`);
    const noms = [n1, n2, n3];
    while (noms.length > 0 && !noms[noms.length - 1]) noms.pop();
    if (noms.length === 0) return erreur('rubrique manquante');
    if (noms.some(n => !n)) return erreur('case vide au milieu de la rubrique');
    const rub = parChemin.get(noms.map(normaliser).join(SEP));
    if (!rub) return erreur(`rubrique « ${noms.join(' › ')} » introuvable`);
    if (!rub.actif) return erreur(`rubrique « ${chemin(rub.id)} » inactive`);
    if (rub.enfants.some(e => e.actif)) {
      return erreur(`« ${chemin(rub.id)} » a des sous-rubriques : précise le niveau suivant`);
    }
    const detail = detailTxt || null;
    if (detail && detail.length > LONGUEUR_DETAIL) return erreur(`détail de plus de ${LONGUEUR_DETAIL} caractères`);
    return { bout: boutTxt, rubrique: rub.id, detail };
  }

  function lire(texte, avecEntetes) {
    const separateur = texte.includes('\t') ? '\t' : ';';
    const lignes = [];
    const erreurs = [];
    const vues = new Set();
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
      const k = cle(r.bout, r.rubrique, r.detail);
      if (vues.has(k)) { erreurs.push({ numero, raison: "doublon d'une ligne précédente du collage" }); return; }
      vues.add(k);
      lignes.push({ numero, ...r, existe: existantes.has(k) });
    });
    return { lignes, erreurs };
  }

  function cellule(texte, classe) {
    const td = document.createElement('td');
    td.textContent = texte;
    if (classe) td.className = classe;
    return td;
  }

  function dessiner() {
    const texte = $('collage').value;
    if (texte.trim() === '') { analyse = null; $('apercu').hidden = true; return; }
    if (!entetesModifie) {
      const premiere = texte.split(/\r?\n/)[0].split(texte.includes('\t') ? '\t' : ';')[0] ?? '';
      $('entetes').checked = normaliser(premiere.replace(/^"|"$/g, '')).startsWith('bout');
    }
    analyse = lire(texte, $('entetes').checked);
    const nouvelles = analyse.lignes.filter(l => !l.existe);
    $('apercu').hidden = false;
    let resume = `${nouvelles.length} correspondance(s) à créer, ${analyse.lignes.length - nouvelles.length} déjà existante(s)`;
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
        cellule(l.bout),
        cellule(chemin(l.rubrique)),
        cellule(l.detail ?? '—'),
        cellule(l.existe ? 'Existe déjà' : 'Nouvelle', l.existe ? 'discret' : 'statut-nouvelle'));
      return tr;
    }));
    $('importer').textContent = `Importer ${nouvelles.length} correspondance(s)`;
    $('importer').disabled = nouvelles.length === 0;
  }

  async function importer() {
    if (!analyse) return;
    const nouvelles = analyse.lignes.filter(l => !l.existe);
    if (nouvelles.length === 0) return;
    let question = `Créer ${nouvelles.length} correspondance(s) ?`;
    if (analyse.erreurs.length > 0) question += `\n\n${analyse.erreurs.length} ligne(s) en erreur seront ignorées.`;
    if (!confirm(question)) return;
    try {
      db.executer('BEGIN');
      for (const l of nouvelles) enregistrerCorrespondance(l.bout, l.rubrique, l.detail);
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Import impossible : ${e.message}`, 'erreur');
    }
    try {
      await db.enregistrer();
      message(`${nouvelles.length} correspondance(s) importée(s).`, 'succes');
    } catch (e) {
      message(`Import fait, mais l'enregistrement du fichier a échoué : ${e.message}`, 'erreur');
    }
    location.hash = '#/correspondances';
  }

  $('collage').addEventListener('input', dessiner);
  $('entetes').addEventListener('change', () => { entetesModifie = true; dessiner(); });
  $('importer').addEventListener('click', importer);
}
