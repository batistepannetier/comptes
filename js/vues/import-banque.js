import * as db from '../db.js';
import { message, euros, lireMontant, normaliser, dateFr } from '../outils.js';
import { afficherOperation } from './operation.js';
import { enregistrerCorrespondance } from './correspondances.js';

// Suggestion d'opération prévue « proche » : même rubrique et montant à ± 50 % (ex. 23 € prévus, 28,60 € reçus)
const ECART_MAX = 0.5;
// Une suggestion n'est faite que si le mois de l'opération prévue est à ± 3 mois de la date banque
const FENETRE_MOIS = 3;
const TYPE_EXTERNE = 'Externe';

// Conservé tant que la page n'est pas rechargée (on peut aller voir une autre vue et revenir)
const etat = { compteId: '', fichier: '', lignes: [], regleCle: null, detailCle: null, defiler: false };
let compteur = 0;

const pad = n => String(n).padStart(2, '0');
const cleTexte = t => normaliser(String(t ?? '')).replace(/\s+/g, ' ');
const indexMois = m => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
const moisFr = m => (m ? `${m.slice(5, 7)}/${m.slice(0, 4)}` : '');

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

// Répartit un montant (centimes) au prorata de poids ; les centimes restants vont sur le dernier
function repartir(montant, poids) {
  const totalPoids = poids.reduce((s, p) => s + p, 0);
  if (totalPoids === 0) return poids.map((_, k) => (k === poids.length - 1 ? montant : 0));
  const parts = poids.map(p => Math.trunc(montant * p / totalPoids));
  parts[parts.length - 1] += montant - parts.reduce((s, p) => s + p, 0);
  return parts;
}

// ---------- Lecture du fichier de la banque ----------

// 46329 (date Excel) | "03/11/2026" | "2026-11-03" | Date → "2026-11-03"
function lireDate(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  }
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000).toISOString().slice(0, 10);
  }
  const t = String(v ?? '').trim();
  let m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if (/^\d{5}$/.test(t)) return lireDate(Number(t));
  return null;
}

// -4.53 | "-4,53" | "1 234,56 €" | "1.234,56" → centimes signés ; invalide → null
function lireMontantBanque(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  let t = String(v ?? '').replace(/[\s\u00a0\u202f€]/g, '').replace(/^\+/, '');
  if (!t) return null;
  if (t.includes(',') && t.includes('.')) t = t.replace(/\./g, '');
  return lireMontant(t);
}

// Repère la ligne d'en-têtes (« Date operation ») puis lit les opérations en dessous
function lireFichier(buffer) {
  const XLSX = window.XLSX;
  if (!XLSX) throw new Error("la bibliothèque Excel (lib/xlsx.full.min.js) n'est pas chargée");
  const classeur = XLSX.read(buffer, { type: 'array' });
  const feuille = classeur.Sheets[classeur.SheetNames[0]];
  const rangees = XLSX.utils.sheet_to_json(feuille, { header: 1, raw: true, defval: '' });
  const iEntete = rangees.findIndex(r => r.some(c => cleTexte(c) === 'date operation'));
  if (iEntete < 0) throw new Error('colonne « Date operation » introuvable');
  const entetes = rangees[iEntete].map(cleTexte);
  const col = debut => entetes.findIndex(e => e.startsWith(debut));
  const cDate = col('date operation');
  const cLibelle = col('libelle operation') >= 0 ? col('libelle operation') : col('libelle');
  const cMontant = col('montant');
  if (cLibelle < 0) throw new Error('colonne « Libelle operation » introuvable');
  if (cMontant < 0) throw new Error('colonne « Montant operation » introuvable');
  const lignes = [];
  for (const r of rangees.slice(iEntete + 1)) {
    const date = lireDate(r[cDate]);
    const montant = lireMontantBanque(r[cMontant]);
    if (!date || montant === null || montant === 0) continue;
    const brut = String(r[cLibelle] ?? '').trim();
    lignes.push({ date, montant, libelleBrut: brut, libelle: brut.replace(/\s+/g, ' ') });
  }
  return lignes;
}

// Propose un bout de libellé à partir du libellé complet de la banque
function suggererBout(brut) {
  const t = brut.trim();
  const essais = [
    /^FACTURE CARTE DU \d{6} (.+?)(?:\s{2,}|\s+CARTE\s|$)/i, // commerçant d'un paiement carte
    /^PRLV SEPA (.+?) ECH\//i,                               // créancier d'un prélèvement
    /\/DE (.+?) \/MOTIF/i,                                   // émetteur d'un virement reçu
    /\/BEN (.+?) \//i,                                       // bénéficiaire d'un virement émis
  ];
  for (const re of essais) {
    const m = t.match(re);
    if (m && m[1].trim()) return m[1].replace(/\s+CARTE$/i, '').replace(/\s+/g, ' ').trim();
  }
  if (/^RETRAIT DAB/i.test(t)) return 'RETRAIT DAB';
  return t.replace(/\s+/g, ' ').split(' ').slice(0, 4).join(' ');
}

// ---------- Vue ----------
export function afficherImportBanque(conteneur) {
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
  // Rubriques utilisables : actives, sans sous-rubrique active, avec des parents actifs
  const feuilles = [...parId.values()]
    .filter(r => r.actif && r.enfants.length === 0 && ancetres(r.id).every(id => parId.get(id)?.actif))
    .map(r => ({ id: r.id, chemin: chemin(r.id) }))
    .sort((a, b) => a.chemin.localeCompare(b.chemin, 'fr', { sensitivity: 'base' }));
  const estFeuille = new Set(feuilles.map(f => f.id));

  const comptes = db.lire(
    `SELECT id, nom FROM comptes WHERE actif = 1 AND type <> ? ORDER BY ordre_affichage, nom`, [TYPE_EXTERNE]);
  if (etat.compteId && !comptes.some(c => String(c.id) === etat.compteId)) etat.compteId = '';
  const compteId = Number(etat.compteId) || null;

  // ---------- Correspondances ----------
  function chargerRegles() {
    const regles = db.lire('SELECT id, pattern FROM mapping_import WHERE actif = 1');
    const lignes = db.lire(
      'SELECT id, mapping_id, rubrique_id, libelle_detail_defaut FROM mapping_import_lignes ORDER BY ordre, id');
    return regles
      .map(r => ({ ...r, cle: cleTexte(r.pattern), lignes: lignes.filter(l => l.mapping_id === r.id && estFeuille.has(l.rubrique_id)) }))
      .filter(r => r.cle && r.lignes.length > 0)
      .sort((a, b) => b.cle.length - a.cle.length); // le bout le plus long d'abord
  }

  // Propositions d'une ligne : toutes les correspondances dont le bout est contenu dans le libellé
  function propositions(regles, libelle) {
    const texte = cleTexte(libelle);
    const vues = new Set();
    const res = [];
    for (const r of regles) {
      if (!texte.includes(r.cle)) continue;
      for (const l of r.lignes) {
        const k = `${l.rubrique_id}|${normaliser(l.libelle_detail_defaut ?? '')}`;
        if (vues.has(k)) continue;
        vues.add(k);
        res.push({ id: l.id, rubriqueId: l.rubrique_id, detail: l.libelle_detail_defaut ?? '', bout: r.pattern });
      }
    }
    return res;
  }

  const rubriqueDuChoix = l => {
    if (l.choix.startsWith('p:')) return l.propositions.find(p => `p:${p.id}` === l.choix)?.rubriqueId ?? null;
    if (l.choix.startsWith('r:')) return Number(l.choix.slice(2)) || null;
    return null;
  };

  // ---------- Opérations prévues du compte ----------
  // (les virements / dettes prévus entre deux comptes se règlent dans « Remboursements entre comptes »)
  const prevues = compteId ? db.lire(`
    SELECT o.id, o.montant_total, o.libelle_bancaire,
           (SELECT MIN(l.mois_imputation) FROM lignes_operation l WHERE l.operation_id = o.id) AS mois,
           (SELECT l.rubrique_id FROM lignes_operation l WHERE l.operation_id = o.id ORDER BY l.ordre LIMIT 1) AS rubrique_id,
           (SELECT l.libelle_detail FROM lignes_operation l WHERE l.operation_id = o.id ORDER BY l.ordre LIMIT 1) AS detail,
           (SELECT COUNT(*) FROM lignes_operation l WHERE l.operation_id = o.id AND l.reserve_id IS NOT NULL) AS nb_reserve
    FROM operations o
    WHERE o.compte_id = ? AND o.statut = 'prevue' AND o.contrepartie_id IS NULL`, [compteId]) : [];
  const prevueParId = new Map(prevues.map(p => [String(p.id), p]));
  const libellePrevue = p => {
    const rubrique = p.rubrique_id ? chemin(p.rubrique_id) : '';
    const titre = p.libelle_bancaire || p.detail || rubrique || 'Opération prévue';
    return titre === rubrique || !rubrique ? titre : `${titre} · ${rubrique}`;
  };
  const textePrevue = (p, l) => `${p.montant_total === l.montant ? '=' : '≈'} ${libellePrevue(p)} ` +
    `(${euros(p.montant_total)}${p.mois ? `, ${moisFr(p.mois)}` : ''})`;

  // Suggestions : montant identique, ou même rubrique avec un montant proche
  function candidats(l) {
    const rubs = new Set(l.propositions.map(p => p.rubriqueId));
    const choisie = rubriqueDuChoix(l);
    if (choisie) rubs.add(choisie);
    return prevues
      .filter(p => Math.sign(p.montant_total) === Math.sign(l.montant))
      .filter(p => !p.mois || Math.abs(indexMois(p.mois) - indexMois(l.mois)) <= FENETRE_MOIS)
      .map(p => {
        const exact = p.montant_total === l.montant;
        const ecart = Math.abs(l.montant - p.montant_total) / Math.abs(p.montant_total);
        const proche = rubs.has(p.rubrique_id) && ecart <= ECART_MAX;
        return { p, exact, ecart, ok: exact || proche };
      })
      .filter(x => x.ok)
      .sort((a, b) => (Number(b.exact) - Number(a.exact)) || (a.ecart - b.ecart))
      .map(x => x.p);
  }

  // Toutes les autres opérations prévues du compte, du même sens, les plus proches en date d'abord
  function autresPrevues(l, suggestions) {
    const dejaProposees = new Set(suggestions.map(p => p.id));
    const distance = p => (p.mois ? Math.abs(indexMois(p.mois) - indexMois(l.mois)) : 999);
    return prevues
      .filter(p => !dejaProposees.has(p.id) && Math.sign(p.montant_total) === Math.sign(l.montant))
      .sort((a, b) => (distance(a) - distance(b)) || libellePrevue(a).localeCompare(libellePrevue(b), 'fr'));
  }

  // ---------- Structure ----------
  conteneur.innerHTML = `
    <p><a href="#/" class="retour">← Retour à l'accueil</a></p>
    <section>
      <div class="entete-section">
        <h2>Importer un relevé bancaire</h2>
        <a href="#/correspondances" class="bouton-lien">🔗 Correspondances de libellés</a>
      </div>
      <div class="grille">
        <label>Compte du relevé <select data-ref="compte"></select></label>
        <label>Fichier de la banque (.xls, .xlsx, .csv)
          <input data-ref="fichier" type="file" accept=".xls,.xlsx,.csv">
        </label>
      </div>
      <p class="discret aide" data-ref="info-fichier"></p>
    </section>

    <section data-ref="bloc-regle" class="panneau" hidden>
      <div class="entete-section">
        <h2>Associer un bout de libellé</h2>
        <button type="button" class="petit secondaire" data-ref="fermer-regle">Fermer</button>
      </div>
      <p class="aide discret" data-ref="regle-libelle"></p>
      <form data-ref="form-regle" class="form-operation" novalidate>
        <div class="grille grille-correspondance">
          <label>Bout de libellé <input data-ref="regle-bout" type="text" maxlength="100"></label>
          <label>Niveau 1 <select data-ref="r-n1"></select></label>
          <label>Niveau 2 <select data-ref="r-n2"></select></label>
          <label>Niveau 3 <select data-ref="r-n3"></select></label>
          <label>Détail par défaut <input data-ref="regle-detail" type="text" maxlength="200" placeholder="Facultatif"></label>
        </div>
        <p class="discret aide">
          La correspondance est enregistrée pour les prochains imports, et les lignes de ce relevé
          qui contiennent ce bout sont mises à jour.
        </p>
        <div class="boutons-form"><button type="submit">Enregistrer la correspondance</button></div>
      </form>
    </section>

    <section data-ref="bloc-detail" class="panneau" hidden>
      <div class="entete-section">
        <h2>Intégrer en détail</h2>
        <button type="button" class="petit secondaire" data-ref="fermer-detail">Fermer</button>
      </div>
      <p class="aide discret" data-ref="detail-libelle"></p>
      <div data-ref="detail-form" class="panneau-operation"></div>
    </section>

    <section data-ref="bloc-lignes" hidden>
      <div class="entete-section">
        <h2 data-ref="titre-lignes">Lignes à intégrer</h2>
        <div class="actions-ligne">
          <button type="button" class="petit secondaire" data-ref="tout">Tout cocher</button>
          <button type="button" class="petit secondaire" data-ref="rien">Tout décocher</button>
        </div>
      </div>
      <p class="discret aide">
        Les lignes avec une rubrique reconnue sont cochées. « Opération prévue » : la ligne peut pointer
        n'importe quelle opération prévue du compte (les suggestions sont en tête de liste) au lieu d'en créer
        une nouvelle ; l'opération prévue prend alors la date et le montant de la banque (le montant prévu est remplacé).
        « Détailler… » ouvre la saisie complète (plusieurs mois, réserve, remboursements).
        Après « Intégrer », les lignes non cochées sont abandonnées.
      </p>
      <p class="message" data-ref="aucune" hidden>Toutes les lignes de ce relevé sont déjà dans la base.</p>
      <div class="defilement">
        <table class="table-import">
          <thead><tr>
            <th></th><th>Date banque</th><th>Libellé banque</th><th class="num">Montant</th>
            <th>Opération prévue</th><th>Rubrique</th><th>Détail</th><th>Mois</th><th class="col-actions">Actions</th>
          </tr></thead>
          <tbody data-ref="lignes-import"></tbody>
        </table>
      </div>
      <div class="pied-lignes pied-import">
        <span data-ref="compteur" class="reste"></span>
        <button type="button" data-ref="integrer">Intégrer</button>
      </div>
      <details data-ref="bloc-doublons" class="doublons" hidden>
        <summary data-ref="titre-doublons"></summary>
        <div class="defilement">
          <table>
            <thead><tr><th>Date banque</th><th>Libellé banque</th><th class="num">Montant</th></tr></thead>
            <tbody data-ref="doublons"></tbody>
          </table>
        </div>
      </details>
    </section>`;

  // Le formulaire de saisie détaillée (operation.js) a ses propres data-ref (« lignes », « compte »…) :
  // on ignore tout ce qui se trouve dans son panneau pour ne jamais confondre les deux vues.
  const $ = ref => [...conteneur.querySelectorAll(`[data-ref="${ref}"]`)]
    .find(e => !e.parentElement?.closest('.panneau-operation')) ?? null;
  const trouver = cle => etat.lignes.find(l => l.cle === cle) ?? null;

  // ---------- Compte et fichier ----------
  $('compte').append(option('', '— Choisir le compte —'), ...comptes.map(c => option(String(c.id), c.nom)));
  $('compte').value = etat.compteId;
  $('fichier').disabled = !compteId;
  $('info-fichier').textContent = !compteId
    ? "Choisis d'abord le compte auquel correspond le relevé."
    : etat.fichier
      ? `Fichier « ${etat.fichier} » : ${etat.lignes.length} opération(s) lue(s). Tu peux choisir un autre fichier.`
      : 'Choisis le fichier téléchargé sur le site de la banque.';

  $('compte').addEventListener('change', () => {
    etat.compteId = $('compte').value;
    // Doublons et opérations prévues dépendent du compte : on recalcule les propositions de pointage
    for (const l of etat.lignes) { l.pointage = undefined; if (!l.cocheManuel) l.coche = null; }
    etat.regleCle = null;
    etat.detailCle = null;
    afficherImportBanque(conteneur);
  });

  $('fichier').addEventListener('change', async () => {
    const f = $('fichier').files[0];
    if (!f) return;
    let brutes;
    try {
      brutes = lireFichier(await f.arrayBuffer());
    } catch (e) {
      return message(`Lecture du fichier impossible : ${e.message}`, 'erreur');
    }
    if (brutes.length === 0) return message('Aucune opération trouvée dans ce fichier.', 'erreur');
    const regles = chargerRegles();
    etat.fichier = f.name;
    etat.regleCle = null;
    etat.detailCle = null;
    etat.lignes = brutes.map(b => {
      const props = propositions(regles, b.libelle);
      return {
        cle: ++compteur, ...b, mois: b.date.slice(0, 7), propositions: props,
        choix: props[0] ? `p:${props[0].id}` : '', detail: props[0]?.detail ?? '',
        manuel: false, pointage: undefined, coche: null, cocheManuel: false,
      };
    });
    message(`${brutes.length} opération(s) lue(s) dans « ${f.name} ».`, 'succes');
    afficherImportBanque(conteneur);
  });

  if (!compteId || etat.lignes.length === 0) return;

  // ---------- Doublons : comparaison par occurrences (date banque + montant) ----------
  const existants = new Map();
  for (const o of db.lire(`
    SELECT date_banque, montant_total, COUNT(*) AS nb FROM operations
    WHERE compte_id = ? AND statut = 'realisee' AND date_banque IS NOT NULL
    GROUP BY date_banque, montant_total`, [compteId])) {
    existants.set(`${o.date_banque}|${o.montant_total}`, o.nb);
  }
  for (const l of etat.lignes) {
    const k = `${l.date}|${l.montant}`;
    const n = existants.get(k) ?? 0;
    l.doublon = n > 0;
    if (n > 0) existants.set(k, n - 1);
  }

  // Modèle de la liste « toutes les rubriques », cloné dans chaque ligne
  const groupeToutes = document.createElement('optgroup');
  groupeToutes.label = 'Toutes les rubriques';
  groupeToutes.append(...feuilles.map(f => option(`r:${f.id}`, f.chemin)));

  // ---------- Lignes ----------
  function dessinerLignes() {
    const aTraiter = etat.lignes.filter(l => !l.doublon);
    const doublons = etat.lignes.filter(l => l.doublon);

    // Pointage par défaut : la meilleure suggestion pas encore prise par une autre ligne
    for (const l of aTraiter) {
      l.candidats = candidats(l);
      l.autres = autresPrevues(l, l.candidats);
    }
    const prises = new Set(aTraiter.filter(l => l.pointage).map(l => l.pointage));
    for (const l of aTraiter) {
      if (l.pointage && !prevueParId.has(l.pointage)) l.pointage = undefined; // déjà réalisée entre-temps
      if (l.pointage !== undefined) continue;
      const p = l.candidats.find(c => !prises.has(String(c.id)));
      l.pointage = p ? String(p.id) : '';
      if (p) prises.add(l.pointage);
    }
    for (const l of aTraiter) if (l.coche === null) l.coche = !!(l.pointage || rubriqueDuChoix(l));

    const corps = $('lignes-import');
    corps.replaceChildren();
    for (const l of aTraiter) corps.append(ligneHTML(l));

    $('aucune').hidden = aTraiter.length > 0;
    $('titre-lignes').textContent = `Lignes à intégrer (${aTraiter.length})`;
    $('bloc-doublons').hidden = doublons.length === 0;
    $('titre-doublons').textContent = `${doublons.length} ligne(s) déjà présente(s) dans la base (même date et même montant) : non proposée(s)`;
    $('doublons').replaceChildren(...doublons.map(l => {
      const tr = document.createElement('tr');
      tr.append(creer('td', null, dateFr(l.date)), creer('td', 'col-libelle', l.libelle),
                creer('td', l.montant < 0 ? 'num negatif' : 'num', euros(l.montant)));
      return tr;
    }));
    majCompteur();
  }

  function majCompteur() {
    const aTraiter = etat.lignes.filter(l => !l.doublon);
    const cochees = aTraiter.filter(l => l.coche);
    const total = cochees.reduce((s, l) => s + l.montant, 0);
    $('compteur').textContent = `${cochees.length} ligne(s) cochée(s) sur ${aTraiter.length} · total ${euros(total)}`;
    $('integrer').textContent = `Intégrer ${cochees.length} ligne(s)`;
    $('integrer').disabled = cochees.length === 0;
  }

  function ligneHTML(l) {
    const tr = document.createElement('tr');
    if (!l.coche) tr.className = 'non-coche';
    if (l.cle === etat.detailCle) tr.classList.add('selection');
    const pointee = !!l.pointage;

    // Coche
    const tdCoche = creer('td');
    const coche = document.createElement('input');
    coche.type = 'checkbox';
    coche.checked = l.coche;
    coche.setAttribute('aria-label', `Intégrer la ligne du ${dateFr(l.date)} de ${euros(l.montant)}`);
    coche.addEventListener('change', () => {
      l.coche = coche.checked;
      l.cocheManuel = true;
      tr.classList.toggle('non-coche', !l.coche);
      majCompteur();
    });
    tdCoche.append(coche);

    // Libellé banque
    const tdLibelle = creer('td', 'col-libelle', l.libelle);
    tdLibelle.title = l.libelle;

    // Opération prévue : suggestions, puis toutes les autres opérations prévues du compte
    const tdPrevue = creer('td', 'col-prevue');
    if (l.candidats.length === 0 && l.autres.length === 0) {
      tdPrevue.append(creer('span', 'discret', '—'));
    } else {
      const sel = document.createElement('select');
      sel.append(option('', 'Non : nouvelle opération'));
      if (l.candidats.length > 0) {
        const g = document.createElement('optgroup');
        g.label = 'Suggestions';
        g.append(...l.candidats.map(p => option(String(p.id), textePrevue(p, l))));
        sel.append(g);
      }
      if (l.autres.length > 0) {
        const g = document.createElement('optgroup');
        g.label = 'Autres opérations prévues';
        g.append(...l.autres.map(p => option(String(p.id), textePrevue(p, l))));
        sel.append(g);
      }
      sel.value = l.pointage;
      const choisie = prevueParId.get(l.pointage);
      if (choisie) sel.title = textePrevue(choisie, l);
      sel.addEventListener('change', () => {
        l.pointage = sel.value;
        if (l.pointage && !l.cocheManuel) l.coche = true;
        dessinerLignes();
      });
      tdPrevue.append(sel);
    }

    // Rubrique
    const tdRubrique = creer('td', 'col-rubrique');
    const selRub = document.createElement('select');
    selRub.append(option('', l.propositions.length ? '— Choisir —' : '— Aucune correspondance —'));
    if (l.propositions.length > 0) {
      const g = document.createElement('optgroup');
      g.label = 'Correspondances';
      g.append(...l.propositions.map(p => option(`p:${p.id}`, `${chemin(p.rubriqueId)}${p.detail ? ` — ${p.detail}` : ''}`)));
      selRub.append(g);
    }
    selRub.append(groupeToutes.cloneNode(true));
    selRub.value = l.choix;
    selRub.disabled = pointee;
    selRub.addEventListener('change', () => {
      l.choix = selRub.value;
      l.manuel = true;
      const p = l.propositions.find(x => `p:${x.id}` === l.choix);
      if (p) l.detail = p.detail;
      if (rubriqueDuChoix(l) && !l.cocheManuel) l.coche = true;
      dessinerLignes(); // les suggestions d'opérations prévues dépendent de la rubrique
    });
    tdRubrique.append(selRub);

    // Détail (modifiable pour cette opération seulement)
    const tdDetail = creer('td', 'col-detail');
    const detail = document.createElement('input');
    detail.type = 'text';
    detail.maxLength = 200;
    detail.value = l.detail;
    detail.disabled = pointee;
    detail.addEventListener('input', () => { l.detail = detail.value; });
    tdDetail.append(detail);

    // Mois d'imputation
    const tdMois = creer('td', 'col-mois');
    const mois = document.createElement('input');
    mois.type = 'month';
    mois.value = l.mois;
    mois.disabled = pointee;
    mois.addEventListener('change', () => { l.mois = mois.value; });
    tdMois.append(mois);

    // Actions
    const tdActions = creer('td', 'col-actions');
    const div = creer('div', 'actions-ligne');
    div.append(
      bouton('Associer…', 'petit secondaire', () => ouvrirRegle(l)),
      bouton('Détailler…', 'petit secondaire', () => ouvrirDetail(l)));
    div.lastChild.disabled = pointee;
    tdActions.append(div);

    tr.append(tdCoche, creer('td', null, dateFr(l.date)), tdLibelle,
      creer('td', l.montant < 0 ? 'num negatif' : 'num', euros(l.montant)),
      tdPrevue, tdRubrique, tdDetail, tdMois, tdActions);
    return tr;
  }

  $('tout').addEventListener('click', () => {
    for (const l of etat.lignes) if (!l.doublon) { l.coche = true; l.cocheManuel = true; }
    dessinerLignes();
  });
  $('rien').addEventListener('click', () => {
    for (const l of etat.lignes) if (!l.doublon) { l.coche = false; l.cocheManuel = true; }
    dessinerLignes();
  });

  // ---------- Panneau « Associer un bout de libellé » ----------
  let regleIds = [];
  const selectsRegle = [$('r-n1'), $('r-n2'), $('r-n3')];
  function majCascadeRegle() {
    let liste = racines;
    selectsRegle.forEach((s, k) => {
      s.replaceChildren();
      if (!liste || liste.length === 0) {
        s.append(option('', '—'));
        s.disabled = true;
        liste = null;
        return;
      }
      s.disabled = false;
      s.append(option('', 'Choisir…'), ...liste.map(r => option(String(r.id), r.nom)));
      const choisi = liste.find(r => r.id === regleIds[k]);
      s.value = choisi ? String(choisi.id) : '';
      liste = choisi ? choisi.enfants : null;
    });
  }
  selectsRegle.forEach((s, k) => s.addEventListener('change', () => {
    regleIds = regleIds.slice(0, k);
    if (s.value) regleIds.push(Number(s.value));
    majCascadeRegle();
  }));
  const feuilleRegle = () => {
    const id = regleIds[regleIds.length - 1];
    return estFeuille.has(id) ? id : null;
  };

  function ouvrirRegle(l) {
    etat.regleCle = l.cle;
    etat.detailCle = null;
    etat.defiler = true;
    afficherImportBanque(conteneur);
  }

  $('fermer-regle').addEventListener('click', () => { etat.regleCle = null; afficherImportBanque(conteneur); });

  const ligneRegle = trouver(etat.regleCle);
  if (ligneRegle) {
    $('bloc-regle').hidden = false;
    $('regle-libelle').textContent = `Libellé de la banque : ${ligneRegle.libelle} (${euros(ligneRegle.montant)})`;
    $('regle-bout').value = suggererBout(ligneRegle.libelleBrut);
    $('regle-detail').value = ligneRegle.detail ?? '';
    const rub = rubriqueDuChoix(ligneRegle);
    regleIds = rub ? ancetres(rub) : [];
    majCascadeRegle();
  }

  $('form-regle').addEventListener('submit', async e => {
    e.preventDefault();
    const l = trouver(etat.regleCle);
    if (!l) return;
    const bout = $('regle-bout').value.trim().replace(/\s+/g, ' ');
    const rubrique = feuilleRegle();
    const detail = $('regle-detail').value.trim().replace(/\s+/g, ' ');
    if (bout.length < 2) return message('Indique un bout de libellé (2 caractères minimum).', 'erreur');
    if (!cleTexte(l.libelle).includes(cleTexte(bout))) {
      return message('Ce bout ne se trouve pas dans le libellé de la banque : vérifie l\'orthographe.', 'erreur');
    }
    if (!rubrique) return message("Choisis la rubrique jusqu'au dernier niveau.", 'erreur');
    let res;
    try {
      db.executer('BEGIN');
      res = enregistrerCorrespondance(bout, rubrique, detail);
      db.executer('COMMIT');
    } catch (err) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Enregistrement impossible : ${err.message}`, 'erreur');
    }
    try {
      await db.enregistrer();
    } catch (err) {
      message(`Correspondance créée, mais l'enregistrement du fichier a échoué : ${err.message}`, 'erreur');
    }

    // Les propositions de toutes les lignes sont recalculées (les choix faits à la main sont gardés)
    const regles = chargerRegles();
    for (const x of etat.lignes) {
      x.propositions = propositions(regles, x.libelle);
      const toujours = x.propositions.some(p => `p:${p.id}` === x.choix);
      if (!x.manuel || (x.choix.startsWith('p:') && !toujours)) {
        const p0 = x.propositions[0];
        if (p0) { x.choix = `p:${p0.id}`; x.detail = p0.detail; }
        else if (x.choix.startsWith('p:')) x.choix = '';
      }
      if (!x.cocheManuel && !x.coche && rubriqueDuChoix(x)) x.coche = true;
    }
    // La ligne d'origine prend la correspondance qu'on vient d'enregistrer
    l.choix = l.propositions.some(p => p.id === res.ligneId) ? `p:${res.ligneId}` : `r:${rubrique}`;
    l.detail = detail;
    l.manuel = true;
    if (!l.cocheManuel) l.coche = true;
    etat.regleCle = null;
    message(res.statut === 'existe'
      ? `La correspondance « ${bout} » → ${chemin(rubrique)} existait déjà : elle est appliquée.`
      : `Correspondance « ${bout} » → ${chemin(rubrique)} enregistrée et appliquée au relevé.`, 'succes');
    afficherImportBanque(conteneur);
  });

  // ---------- Panneau « Intégrer en détail » (formulaire complet d'opération) ----------
  function ouvrirDetail(l) {
    if (!/^\d{4}-\d{2}$/.test(l.mois)) return message('Choisis le mois de la ligne avant de la détailler.', 'erreur');
    etat.detailCle = l.cle;
    etat.regleCle = null;
    etat.defiler = true;
    afficherImportBanque(conteneur);
  }
  const fermerDetail = () => { etat.detailCle = null; afficherImportBanque(conteneur); };
  $('fermer-detail').addEventListener('click', fermerDetail);

  // ---------- Intégration des lignes cochées ----------
  // L'opération prévue devient réalisée avec la date et le montant de la banque.
  // Il ne reste qu'un seul montant : celui de la banque (l'estimation de départ est effacée).
  // Si le montant diffère, ses lignes mensuelles sont ajustées au prorata ; la part prise
  // dans une réserve reste inchangée (dans la limite du nouveau montant).
  function pointer(l) {
    const opId = Number(l.pointage);
    const op = db.lire('SELECT montant_total FROM operations WHERE id = ?', [opId])[0];
    if (op.montant_total !== l.montant) {
      const lignesOp = db.lire(
        'SELECT id, montant, reserve_id FROM lignes_operation WHERE operation_id = ? ORDER BY ordre, id', [opId]);
      const lignesReserve = lignesOp.filter(x => x.reserve_id !== null);
      const lignesMois = lignesOp.filter(x => x.reserve_id === null);
      const partReserve = lignesReserve.reduce((s, x) => s + x.montant, 0);
      const reste = l.montant - partReserve;
      if (lignesMois.length > 0 && Math.sign(reste) === Math.sign(l.montant) && reste !== 0) {
        const parts = repartir(reste, lignesMois.map(x => x.montant));
        lignesMois.forEach((x, k) => db.executer('UPDATE lignes_operation SET montant = ? WHERE id = ?', [parts[k], x.id]));
      } else if (lignesOp.length > 0) {
        // Montant réel inférieur à la part réserve (ou pas de ligne mensuelle) : tout est réparti au prorata
        const parts = repartir(l.montant, lignesOp.map(x => x.montant));
        lignesOp.forEach((x, k) => db.executer('UPDATE lignes_operation SET montant = ? WHERE id = ?', [parts[k], x.id]));
      }
    }
    db.executer(
      `UPDATE operations SET statut = 'realisee', date_banque = ?, montant_total = ?, montant_estime = NULL,
                             note = COALESCE(note, ?)
       WHERE id = ?`, [l.date, l.montant, l.libelle, opId]);
  }

  // Le détail saisi devient le détail de l'opération ; le libellé de la banque est seulement gardé en note
  function creerOperation(l) {
    db.executer(
      `INSERT INTO operations (compte_id, statut, montant_total, montant_estime, date_banque, mode_saisie, note)
       VALUES (?, 'realisee', ?, NULL, ?, 'import', ?)`, [compteId, l.montant, l.date, l.libelle]);
    const id = db.lire('SELECT last_insert_rowid() AS id')[0].id;
    db.executer(
      `INSERT INTO lignes_operation (operation_id, rubrique_id, montant, libelle_detail, mois_imputation, ordre)
       VALUES (?, ?, ?, ?, ?, 1)`, [id, rubriqueDuChoix(l), l.montant, l.detail.trim() || null, `${l.mois}-01`]);
  }

  $('integrer').addEventListener('click', async () => {
    const cochees = etat.lignes.filter(l => !l.doublon && l.coche);
    if (cochees.length === 0) return message('Coche au moins une ligne.', 'erreur');
    const designation = l => `Ligne du ${dateFr(l.date)} (${euros(l.montant)})`;
    const pointees = new Set();
    for (const l of cochees) {
      if (l.pointage) {
        if (pointees.has(l.pointage)) {
          return message(`${designation(l)} : cette opération prévue est déjà pointée par une autre ligne.`, 'erreur');
        }
        pointees.add(l.pointage);
        continue;
      }
      if (!rubriqueDuChoix(l)) return message(`${designation(l)} : choisis une rubrique (ou décoche la ligne).`, 'erreur');
      if (!/^\d{4}-\d{2}$/.test(l.mois)) return message(`${designation(l)} : mois d'imputation invalide.`, 'erreur');
    }
    const nbPointees = pointees.size;
    const nbCreees = cochees.length - nbPointees;
    const nbAbandonnees = etat.lignes.filter(l => !l.doublon && !l.coche).length;
    let question = `Intégrer ${cochees.length} ligne(s) sur ${comptes.find(c => c.id === compteId)?.nom ?? 'le compte'} ?`;
    if (nbCreees > 0) question += `\n\n• ${nbCreees} nouvelle(s) opération(s)`;
    if (nbPointees > 0) question += `\n• ${nbPointees} opération(s) prévue(s) passée(s) en réalisée(s)`;
    if (nbAbandonnees > 0) question += `\n\n${nbAbandonnees} ligne(s) non cochée(s) seront abandonnées.`;
    if (!confirm(question)) return;
    try {
      db.executer('BEGIN');
      for (const l of cochees) {
        if (l.pointage) pointer(l);
        else creerOperation(l);
      }
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Intégration impossible : ${e.message}`, 'erreur');
    }
    // Le relevé est traité : les lignes non intégrées sont oubliées
    etat.lignes = [];
    etat.fichier = '';
    etat.regleCle = null;
    etat.detailCle = null;
    try {
      await db.enregistrer();
      message(`${cochees.length} ligne(s) intégrée(s) : ${nbCreees} créée(s), ${nbPointees} pointée(s).`, 'succes');
    } catch (e) {
      message(`Intégration faite, mais l'enregistrement du fichier a échoué : ${e.message}`, 'erreur');
    }
    afficherImportBanque(conteneur);
  });

  // ---------- Démarrage ----------
  // Les lignes sont dessinées AVANT d'ouvrir le formulaire détaillé
  $('bloc-lignes').hidden = false;
  dessinerLignes();

  const ligneDetail = trouver(etat.detailCle);
  if (ligneDetail && !ligneDetail.doublon) {
    const l = ligneDetail;
    $('bloc-detail').hidden = false;
    $('detail-libelle').textContent =
      `${dateFr(l.date)} · ${l.libelle} · ${euros(l.montant)}. Compte, montant et date viennent de la banque.`;
    afficherOperation($('detail-form'), {
      compteId,
      sens: l.montant < 0 ? -1 : 1,
      montant: Math.abs(l.montant),
      date: l.date,
      mois: l.mois,
      rubriqueId: rubriqueDuChoix(l),
      detail: l.detail,
      libelleBancaire: l.libelle, // gardé en note : le détail de l'opération reste celui saisi
      onEnregistre: async texte => {
        etat.detailCle = null;
        try {
          await db.enregistrer();
          message(`${texte} Ligne du relevé intégrée.`, 'succes');
        } catch (e) {
          message(`Opération créée, mais l'enregistrement du fichier a échoué : ${e.message}`, 'erreur');
        }
        afficherImportBanque(conteneur);
      },
      onAnnuler: fermerDetail,
    });
  } else {
    etat.detailCle = null;
  }

  if (etat.defiler) {
    etat.defiler = false;
    const cible = !$('bloc-detail').hidden ? $('bloc-detail') : !$('bloc-regle').hidden ? $('bloc-regle') : null;
    cible?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
