import * as db from '../db.js';
import { message, normaliser } from '../outils.js';

// Correspondances « bout de libellé bancaire » → rubrique + détail par défaut
// Tables : mapping_import (le bout) et mapping_import_lignes (les rubriques proposées, par ordre)

const LONGUEUR_BOUT = 100;
const LONGUEUR_DETAIL = 200;

const propre = t => String(t ?? '').trim().replace(/\s+/g, ' ');
export const cleBout = t => normaliser(propre(t));

let recherche = ''; // conservée quand on revient sur l'écran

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

// Ajoute « bout → rubrique (+ détail) ». Le bout est créé s'il n'existe pas encore
// (comparaison sans accents, majuscules ni espaces multiples).
// Renvoie { statut: 'ajoutee' | 'existe', ligneId }
export function enregistrerCorrespondance(bout, rubriqueId, detail) {
  const texte = propre(bout);
  const cle = cleBout(texte);
  const detailPropre = propre(detail) || null;
  let regle = db.lire('SELECT id, pattern FROM mapping_import').find(r => cleBout(r.pattern) === cle);
  if (!regle) {
    db.executer(
      `INSERT INTO mapping_import (pattern, type_pattern, compte_id, priorite, actif)
       VALUES (?, 'contient', NULL, 0, 1)`, [texte]);
    regle = { id: db.lire('SELECT last_insert_rowid() AS id')[0].id };
  }
  const lignes = db.lire(
    'SELECT id, rubrique_id, libelle_detail_defaut, ordre FROM mapping_import_lignes WHERE mapping_id = ?', [regle.id]);
  const deja = lignes.find(l => l.rubrique_id === rubriqueId &&
    normaliser(l.libelle_detail_defaut ?? '') === normaliser(detailPropre ?? ''));
  if (deja) return { statut: 'existe', ligneId: deja.id };
  const ordre = lignes.reduce((max, l) => Math.max(max, l.ordre), 0) + 1;
  db.executer(
    `INSERT INTO mapping_import_lignes (mapping_id, rubrique_id, libelle_detail_defaut, ordre)
     VALUES (?, ?, ?, ?)`, [regle.id, rubriqueId, detailPropre, ordre]);
  return { statut: 'ajoutee', ligneId: db.lire('SELECT last_insert_rowid() AS id')[0].id };
}

export function afficherCorrespondances(conteneur) {
  // Rubriques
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

  // Correspondances, regroupées par bout
  const regles = db.lire('SELECT id, pattern FROM mapping_import');
  const lignes = db.lire(
    'SELECT id, mapping_id, rubrique_id, libelle_detail_defaut, ordre FROM mapping_import_lignes ORDER BY ordre, id');
  const groupes = regles
    .map(r => ({ ...r, lignes: lignes.filter(l => l.mapping_id === r.id) }))
    .filter(r => r.lignes.length > 0)
    .sort((a, b) => a.pattern.localeCompare(b.pattern, 'fr', { sensitivity: 'base' }));

  let enEdition = null;   // { ligne, groupe }
  let rubriqueIds = [];

  conteneur.innerHTML = `
    <p><a href="#/" class="retour">← Retour à l'accueil</a></p>
    <section>
      <div class="entete-section">
        <h2 data-ref="titre-form">Ajouter une correspondance</h2>
        <a href="#/import-banque" class="bouton-lien">📥 Importer un relevé bancaire</a>
      </div>
      <p class="discret aide">
        Un bout de libellé (ex. « LEBONCOIN ») est reconnu s'il est contenu dans le libellé de la banque,
        sans tenir compte des majuscules ni des accents. Un même bout peut proposer plusieurs rubriques :
        la première est proposée par défaut à l'import.
      </p>
      <form data-ref="form" class="form-operation" novalidate>
        <div class="grille grille-correspondance">
          <label>Bout de libellé <input data-ref="bout" type="text" maxlength="${LONGUEUR_BOUT}" placeholder="LEBONCOIN"></label>
          <label>Niveau 1 <select data-ref="n1"></select></label>
          <label>Niveau 2 <select data-ref="n2"></select></label>
          <label>Niveau 3 <select data-ref="n3"></select></label>
          <label>Détail par défaut <input data-ref="detail" type="text" maxlength="${LONGUEUR_DETAIL}" placeholder="Facultatif"></label>
        </div>
        <div class="boutons-form">
          <button type="submit" data-ref="valider">Ajouter</button>
          <button type="button" class="secondaire" data-ref="annuler" hidden>Annuler la modification</button>
        </div>
      </form>
    </section>
    <section>
      <div class="entete-section">
        <h2>Correspondances (<span data-ref="nb"></span>)</h2>
        <div class="actions-ligne">
          <a href="#/correspondances/import" class="bouton-lien">📥 Importer depuis Excel</a>
          <button type="button" class="bouton-lien" data-ref="exporter">📤 Exporter en Excel</button>
        </div>
      </div>
      <div class="barre-outils">
        <input data-ref="recherche" type="search" placeholder="Rechercher un bout, une rubrique, un détail…">
      </div>
      <p class="message" data-ref="vide" hidden>Aucune correspondance pour l'instant.</p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Bout de libellé</th><th>Rubrique</th><th>Détail par défaut</th><th>Rang</th>
            <th class="col-actions">Actions</th>
          </tr></thead>
          <tbody data-ref="liste"></tbody>
        </table>
      </div>
    </section>`;

  const $ = ref => conteneur.querySelector(`[data-ref="${ref}"]`);

  // ---------- Rubriques en cascade ----------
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
      s.append(option('', 'Choisir…'), ...liste.map(r => option(String(r.id), r.nom)));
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
  function rubriqueFeuille() {
    const r = parId.get(rubriqueIds[rubriqueIds.length - 1]);
    return r && r.actif && r.enfants.length === 0 ? r.id : null;
  }

  // ---------- Enregistrement ----------
  async function sauvegarder(texte) {
    try {
      await db.enregistrer();
      message(texte, 'succes');
    } catch (e) {
      message(`Modification faite, mais l'enregistrement du fichier a échoué : ${e.message}`, 'erreur');
    }
    afficherCorrespondances(conteneur);
  }

  function supprimerLigneEtGroupeVide(ligneId, mappingId) {
    db.executer('DELETE FROM mapping_import_lignes WHERE id = ?', [ligneId]);
    const reste = db.lire('SELECT COUNT(*) AS nb FROM mapping_import_lignes WHERE mapping_id = ?', [mappingId])[0].nb;
    if (reste === 0) db.executer('DELETE FROM mapping_import WHERE id = ?', [mappingId]);
  }

  $('form').addEventListener('submit', async e => {
    e.preventDefault();
    const bout = propre($('bout').value);
    const rubrique = rubriqueFeuille();
    const detail = propre($('detail').value) || null;
    if (!bout) return message('Indique le bout de libellé.', 'erreur');
    if (bout.length < 2) return message('Le bout de libellé doit faire au moins 2 caractères.', 'erreur');
    if (!rubrique) return message("Choisis la rubrique jusqu'au dernier niveau.", 'erreur');

    try {
      db.executer('BEGIN');
      if (enEdition) {
        const { ligne, groupe } = enEdition;
        if (cleBout(bout) === cleBout(groupe.pattern)) {
          const doublon = groupe.lignes.some(l => l.id !== ligne.id && l.rubrique_id === rubrique &&
            normaliser(l.libelle_detail_defaut ?? '') === normaliser(detail ?? ''));
          if (doublon) throw new Error('cette rubrique et ce détail existent déjà pour ce bout');
          db.executer('UPDATE mapping_import SET pattern = ? WHERE id = ?', [bout, groupe.id]);
          db.executer('UPDATE mapping_import_lignes SET rubrique_id = ?, libelle_detail_defaut = ? WHERE id = ?',
            [rubrique, detail, ligne.id]);
        } else {
          // Changement de bout : la proposition passe sous le nouveau bout
          const res = enregistrerCorrespondance(bout, rubrique, detail);
          if (res.statut === 'existe') throw new Error(`« ${bout} » propose déjà cette rubrique avec ce détail`);
          supprimerLigneEtGroupeVide(ligne.id, groupe.id);
        }
      } else {
        const res = enregistrerCorrespondance(bout, rubrique, detail);
        if (res.statut === 'existe') throw new Error(`« ${bout} » propose déjà cette rubrique avec ce détail`);
      }
      db.executer('COMMIT');
    } catch (err) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Enregistrement impossible : ${err.message}`, 'erreur');
    }
    await sauvegarder(enEdition ? 'Correspondance modifiée.' : `Correspondance « ${bout} » → ${chemin(rubrique)} ajoutée.`);
  });

  $('annuler').addEventListener('click', () => afficherCorrespondances(conteneur));

  function modifier(ligne, groupe) {
    enEdition = { ligne, groupe };
    $('titre-form').textContent = `Modifier la correspondance « ${groupe.pattern} »`;
    $('valider').textContent = 'Enregistrer la modification';
    $('annuler').hidden = false;
    $('bout').value = groupe.pattern;
    $('detail').value = ligne.libelle_detail_defaut ?? '';
    rubriqueIds = ancetres(ligne.rubrique_id).filter(id => parId.get(id)?.actif);
    majCascade();
    $('bout').focus();
    conteneur.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function parDefaut(ligne, groupe) {
    const min = Math.min(...groupe.lignes.map(l => l.ordre));
    db.executer('UPDATE mapping_import_lignes SET ordre = ? WHERE id = ?', [min - 1, ligne.id]);
    await sauvegarder(`« ${chemin(ligne.rubrique_id)} » est maintenant proposée en premier pour « ${groupe.pattern} ».`);
  }

  async function supprimer(ligne, groupe) {
    const question = groupe.lignes.length === 1
      ? `Supprimer la correspondance « ${groupe.pattern} » → ${chemin(ligne.rubrique_id)} ?`
      : `Retirer la rubrique ${chemin(ligne.rubrique_id)} du bout « ${groupe.pattern} » ?`;
    if (!confirm(question)) return;
    try {
      db.executer('BEGIN');
      supprimerLigneEtGroupeVide(ligne.id, groupe.id);
      db.executer('COMMIT');
    } catch (err) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Suppression impossible : ${err.message}`, 'erreur');
    }
    await sauvegarder('Correspondance supprimée.');
  }

  // ---------- Liste ----------
  function dessiner() {
    const mots = normaliser(recherche).split(/\s+/).filter(Boolean);
    const correspond = (g, l) => {
      const texte = normaliser(`${g.pattern} ${chemin(l.rubrique_id)} ${l.libelle_detail_defaut ?? ''}`);
      return mots.every(m => texte.includes(m));
    };
    const corps = $('liste');
    corps.replaceChildren();
    let nb = 0;
    for (const g of groupes) {
      const visibles = g.lignes.filter(l => correspond(g, l));
      visibles.forEach((l, k) => {
        nb++;
        const tr = document.createElement('tr');
        if (k > 0) tr.className = 'sous-ligne';
        const rang = g.lignes.indexOf(l);
        tr.append(
          creer('td', k === 0 ? 'fort' : null, k === 0 ? g.pattern : ''),
          creer('td', null, chemin(l.rubrique_id)),
          creer('td', null, l.libelle_detail_defaut ?? '—'),
          creer('td', rang === 0 ? 'statut-nouvelle' : 'discret', rang === 0 ? 'Par défaut' : `Choix ${rang + 1}`));
        const actions = creer('td', 'col-actions');
        const div = creer('div', 'actions-ligne');
        if (rang > 0) div.append(bouton('Mettre par défaut', 'petit secondaire', () => parDefaut(l, g)));
        div.append(
          bouton('Modifier', 'petit secondaire', () => modifier(l, g)),
          bouton('Supprimer', 'petit danger', () => supprimer(l, g)));
        actions.append(div);
        tr.append(actions);
        corps.append(tr);
      });
    }
    $('nb').textContent = String(groupes.length);
    $('vide').hidden = nb > 0;
    $('vide').textContent = groupes.length === 0
      ? "Aucune correspondance pour l'instant."
      : 'Aucune correspondance ne correspond à la recherche.';
  }

  $('recherche').value = recherche;
  $('recherche').addEventListener('input', () => { recherche = $('recherche').value; dessiner(); });

  // ---------- Export Excel ----------
  $('exporter').addEventListener('click', () => {
    const XLSX = window.XLSX;
    if (!XLSX) return message("La bibliothèque Excel n'est pas chargée.", 'erreur');
    const donnees = [['Bout de libellé', 'Niveau 1', 'Niveau 2', 'Niveau 3', 'Détail']];
    for (const g of groupes) {
      for (const l of g.lignes) {
        const n = noms(l.rubrique_id);
        donnees.push([g.pattern, n[0] ?? '', n[1] ?? '', n[2] ?? '', l.libelle_detail_defaut ?? '']);
      }
    }
    const feuille = XLSX.utils.aoa_to_sheet(donnees);
    feuille['!cols'] = [{ wch: 30 }, { wch: 22 }, { wch: 22 }, { wch: 22 }, { wch: 30 }];
    const classeur = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(classeur, feuille, 'Correspondances');
    XLSX.writeFile(classeur, `correspondances-${new Date().toLocaleDateString('sv-SE')}.xlsx`);
  });

  majCascade();
  dessiner();
}
