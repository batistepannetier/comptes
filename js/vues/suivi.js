import * as db from '../db.js';
import { message, euros, lireMontant, montantPourSaisie, dateFr, normaliser } from '../outils.js';
import { calculerProvisions, moisCourant, moisTexte } from '../provisions-calcul.js';

const STATUTS = { realisee: 'Réalisée', prevue: 'Prévue' };
const TYPE_EXTERNE = 'Externe';
const TYPES = [
  { valeur: 'tout',           libelle: 'Tout' },
  { valeur: 'depenses',       libelle: 'Dépenses' },
  { valeur: 'revenus',        libelle: 'Revenus' },
  { valeur: 'principale',     libelle: 'Dépenses et revenus' },
  { valeur: 'compte',         libelle: 'Mouvements entre comptes' },
  { valeur: 'organisme',      libelle: 'Remboursements par un organisme ou une personne' },
  { valeur: 'reserves',       libelle: 'Mouvements de réserves' },
  { valeur: 'provisions',     libelle: 'Provisions (mensuelles et annuelles)' },
  { valeur: 'prov-mensuelle', libelle: 'Provisions mensuelles' },
  { valeur: 'prov-annuelle',  libelle: 'Provisions annuelles' },
];
// Condition SQL sur les opérations (type absent = aucune opération pour ce type)
const PRINCIPALE = 'o.operation_liee_id IS NULL AND o.contrepartie_id IS NULL';
const CONDITIONS_TYPE = {
  'tout': null,
  'depenses': `${PRINCIPALE} AND o.montant_total < 0`,
  'revenus': `${PRINCIPALE} AND o.montant_total > 0`,
  'principale': PRINCIPALE,
  'compte': 'o.contrepartie_id IS NOT NULL',
  'organisme': 'o.operation_liee_id IS NOT NULL AND o.contrepartie_id IS NULL',
};
// Types de provisions affichés selon le filtre « Type »
const PROVISIONS_TYPE = {
  'tout': ['mensuelle', 'annuelle'],
  'provisions': ['mensuelle', 'annuelle'],
  'prov-mensuelle': ['mensuelle'],
  'prov-annuelle': ['annuelle'],
};
// Types pour lesquels on affiche les mouvements de réserves
const RESERVES_TYPE = new Set(['tout', 'reserves']);
const TYPES_MVT = { dotation: 'Dotation', report: 'Report de provision', utilisation: 'Utilisation', transfert: 'Transfert' };
const LIMITE = 300;
const aujourdhui = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-JJ
// Filtres par défaut : tous les comptes, mois en cours, tous statuts, tout type, toutes les rubriques
const defauts = () => ({ compte: '', mois: aujourdhui().slice(0, 7), statut: '', type: 'tout', rubrique: '', texte: '' });
// Filtres conservés quand on quitte l'écran
const filtres = defauts();
const moisFr = iso => (iso ? `${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—');
// Type « Externe » reconnu quelle que soit la casse ou les espaces
const typeEstExterne = type => normaliser(String(type ?? '')).trim() === normaliser(TYPE_EXTERNE);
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
  const chemin = id => {
    const noms = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) noms.unshift(r.nom);
    return noms.join(' › ');
  };
  // [N1, N2, N3] menant à une rubrique
  const ancetres = id => {
    const ids = [];
    for (let r = parId.get(id); r; r = parId.get(r.parent_id)) ids.unshift(r.id);
    return ids;
  };
  const descendants = id => {
    const r = parId.get(id);
    return r ? [r.id, ...r.enfants.flatMap(e => descendants(e.id))] : [];
  };
  return { racines, parId, chemin, ancetres, descendants };
}

export function afficherSuivi(conteneur) {
  const { racines, parId, chemin, ancetres, descendants } = chargerRubriques();
  const comptes = db.lire('SELECT id, nom, type FROM comptes ORDER BY actif DESC, ordre_affichage, nom');
  const nomCompte = id => comptes.find(c => c.id === id)?.nom ?? '?';
  const estExterne = id => typeEstExterne(comptes.find(c => c.id === id)?.type);
  // Rubriques utilisables pour un virement : actives et sans sous-rubrique active
  const feuilles = [...parId.values()]
    .filter(r => r.actif && !r.enfants.some(e => e.actif))
    .map(r => ({ id: r.id, chemin: chemin(r.id) }))
    .sort((a, b) => a.chemin.localeCompare(b.chemin, 'fr', { sensitivity: 'base' }));
  let enEdition = null;
  let enVirement = null; // { deb, cred } : les deux côtés du virement prévu en cours de modification
  let rubriqueIds = []; // rubrique choisie dans le volet : [N1, N2, N3]
  let lignes = [];      // répartition éditée (hors part réserve) : { mois: 'AAAA-MM', texte }
  let lignesOrigine = []; // lignes en base (hors réserve) à l'ouverture : { montant, mois_imputation }
  let partReserve = 0;  // montant (signé) pris dans une réserve, non modifiable ici
  let lignesAuto = true; // la répartition suit le montant tant qu'on ne l'a pas modifiée à la main
  let compteur = 0;
  // Provisions calculées, par année (calcul fait une seule fois par affichage)
  const calculsParAnnee = new Map();
  const provisionsDe = annee => {
    if (!calculsParAnnee.has(annee)) calculsParAnnee.set(annee, calculerProvisions(annee, 0));
    return calculsParAnnee.get(annee);
  };
  conteneur.innerHTML = `
    <p><a href="#/" class="retour">← Retour à l'accueil</a></p>
    <section class="panneau" data-ref="bloc-edition" hidden>
      <div class="entete-section">
        <h2 data-ref="titre-edition"></h2>
        <button type="button" class="petit secondaire" data-ref="fermer">Fermer</button>
      </div>
      <p class="discret aide" data-ref="infos-edition"></p>
      <form data-ref="form" class="form-operation" novalidate>
        <div class="grille">
          <label>Montant (€) <input data-ref="montant" type="text" inputmode="decimal"></label>
          <label>Date banque (vide = prévue) <input data-ref="date" type="date"></label>
        </div>
        <div class="grille grille-rubrique" data-ref="bloc-rubrique">
          <label>Niveau 1 <select data-ref="n1"></select></label>
          <label>Niveau 2 <select data-ref="n2"></select></label>
          <label>Niveau 3 <select data-ref="n3"></select></label>
          <label>Détail <input data-ref="detail" type="text" maxlength="200"></label>
        </div>
        <div data-ref="bloc-lignes">
          <p class="discret aide" data-ref="aide-reserve" hidden></p>
          <div data-ref="lignes"></div>
          <div class="pied-lignes a-droite">
            <span data-ref="reste" class="reste" aria-live="polite"></span>
          </div>
          <p class="discret aide" data-ref="aide-remb" hidden></p>
        </div>
        <div class="boutons-form">
          <button type="submit">Enregistrer</button>
          <button type="button" class="secondaire" data-ref="aujourdhui">Passée aujourd'hui</button>
          <button type="button" class="secondaire" data-ref="annuler">Annuler</button>
        </div>
      </form>
    </section>
    <section class="panneau" data-ref="bloc-virement" hidden>
      <div class="entete-section">
        <h2>Modifier un virement prévu entre comptes</h2>
        <button type="button" class="petit secondaire" data-ref="v-fermer">Fermer</button>
      </div>
      <p class="discret aide" data-ref="v-infos"></p>
      <form data-ref="v-form" class="form-operation" novalidate>
        <div class="grille">
          <label>Montant (€) <input data-ref="v-montant" type="text" inputmode="decimal"></label>
          <label>Mois d'imputation <input data-ref="v-mois" type="month"></label>
        </div>
        <div class="grille grille-virement">
          <label data-ref="v-bloc-deb"><span data-ref="v-lib-deb"></span> <select data-ref="v-rub-deb"></select></label>
          <label data-ref="v-bloc-cred"><span data-ref="v-lib-cred"></span> <select data-ref="v-rub-cred"></select></label>
          <label>Détail <input data-ref="v-detail" type="text" maxlength="200"></label>
        </div>
        <div class="boutons-form">
          <button type="submit">Enregistrer</button>
          <button type="button" class="secondaire" data-ref="v-annuler">Annuler</button>
        </div>
      </form>
    </section>
    <section>
      <h2>Suivi des opérations</h2>
      <form data-ref="filtres" novalidate>
        <label>Compte <select data-ref="f-compte"></select></label>
        <label>Mois d'imputation <input data-ref="f-mois" type="month"></label>
        <label>Statut
          <select data-ref="f-statut">
            <option value="">Toutes</option>
            <option value="prevue">Prévues (pas encore passées)</option>
            <option value="realisee">Réalisées</option>
          </select>
        </label>
        <label>Type <select data-ref="f-type"></select></label>
        <label>Rubrique <select data-ref="f-rubrique"></select></label>
        <label>Recherche <input data-ref="f-texte" type="search" placeholder="Détail, libellé, personne…"></label>
        <div class="boutons-form">
          <button type="button" class="petit secondaire" data-ref="reinit">Réinitialiser les filtres</button>
        </div>
      </form>
      <p data-ref="resume" class="discret" aria-live="polite"></p>
      <div class="defilement">
        <table>
          <thead><tr>
            <th>Date banque</th><th>Compte</th><th>Rubrique</th><th>Détail</th><th>Imputation</th>
            <th class="num" data-ref="entete-montant">Montant</th><th>Statut</th>
            <th class="col-actions">Actions</th>
          </tr></thead>
          <tbody data-ref="liste"></tbody>
          <tfoot data-ref="total"></tfoot>
        </table>
      </div>
    </section>
    <style>
      .form-operation .grille-rubrique { grid-template-columns: repeat(3, minmax(150px, 1fr)) minmax(200px, 2fr); }
      .form-operation .grille-virement { grid-template-columns: repeat(3, minmax(200px, 1fr)); margin-top: 14px; }
      @media (max-width: 900px) {
        .form-operation .grille-rubrique,
        .form-operation .grille-virement { grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
      }
      .form-operation .pied-lignes.a-droite { justify-content: flex-end; }
      .form-operation [data-ref="bloc-lignes"] { margin-top: 14px; }
      tr.ligne-provision td, tr.ligne-reserve td { font-style: italic; }
      tr.ligne-provision td { background: color-mix(in srgb, var(--accent) 5%, transparent); }
      tr.ligne-reserve td { background: color-mix(in srgb, var(--accent) 9%, transparent); }
      tr.ligne-reserve.info td { opacity: 0.6; }
    </style>`;
  const $ = ref => conteneur.querySelector(`[data-ref="${ref}"]`);
  async function sauvegarder(texte) {
    try {
      await db.enregistrer();
      message(texte, 'succes');
    } catch (e) {
      message(`Modification faite, mais l'enregistrement du fichier a échoué : ${e.message}`, 'erreur');
    }
    afficherSuivi(conteneur);
  }

  // ---------- Filtres ----------
  $('f-compte').append(option('', 'Tous les comptes'), ...comptes.map(c => option(String(c.id), c.nom)));
  $('f-type').append(...TYPES.map(t => option(t.valeur, t.libelle)));
  $('f-rubrique').append(option('', 'Toutes les rubriques'));
  for (const r of racines) {
    $('f-rubrique').append(option(String(r.id), r.nom));
    for (const e of r.enfants) $('f-rubrique').append(option(String(e.id), `${r.nom} › ${e.nom}`));
  }
  const CHAMPS = { compte: 'f-compte', mois: 'f-mois', statut: 'f-statut', type: 'f-type', rubrique: 'f-rubrique', texte: 'f-texte' };
  function appliquerFiltresAuxChamps() {
    const parDefaut = defauts();
    for (const [cle, ref] of Object.entries(CHAMPS)) {
      $(ref).value = filtres[cle];
      // Valeur qui n'existe plus (compte supprimé, ancien type…) : on revient à la valeur par défaut
      if ($(ref).value !== filtres[cle]) $(ref).value = parDefaut[cle];
      filtres[cle] = $(ref).value;
    }
  }
  for (const [cle, ref] of Object.entries(CHAMPS)) {
    $(ref).addEventListener('input', () => { filtres[cle] = $(ref).value; dessiner(); });
  }
  $('reinit').addEventListener('click', () => {
    Object.assign(filtres, defauts());
    appliquerFiltresAuxChamps();
    dessiner();
  });

  // ---------- Liste ----------
  function imputation(o) {
    if (!o.mois_debut) return '—';
    return o.nb_mois > 1
      ? `${moisFr(o.mois_debut)} → ${moisFr(o.mois_fin)} (${o.nb_mois} mois)`
      : moisFr(o.mois_debut);
  }
  const texteDetail = o => [o.libelle_bancaire, o.detail].filter(Boolean).join(' — ') || '—';
  // Opérations correspondant aux filtres. Avec un mois choisi, « montant_mois » = part imputée sur ce mois
  // (quote-part d'un échelonnement, hors part prise dans une réserve).
  function lireOperations() {
    if (!(filtres.type in CONDITIONS_TYPE)) return { ops: [], tronque: false };
    const where = [];
    const params = [];
    const surLignes = condition => `EXISTS (SELECT 1 FROM lignes_operation x WHERE x.operation_id = o.id AND ${condition})`;
    if (filtres.compte) { where.push('o.compte_id = ?'); params.push(Number(filtres.compte)); }
    if (filtres.statut) { where.push('o.statut = ?'); params.push(filtres.statut); }
    if (CONDITIONS_TYPE[filtres.type]) where.push(CONDITIONS_TYPE[filtres.type]);
    if (filtres.mois) { where.push(surLignes('x.mois_imputation = ?')); params.push(`${filtres.mois}-01`); }
    if (filtres.rubrique) {
      const ids = descendants(Number(filtres.rubrique));
      where.push(surLignes(`x.rubrique_id IN (${ids.map(() => '?').join(',')})`));
      params.push(...ids);
    }
    const texte = filtres.texte.trim();
    if (texte) {
      where.push(`(o.libelle_bancaire LIKE ? OR ${surLignes('x.libelle_detail LIKE ?')})`);
      params.push(`%${texte}%`, `%${texte}%`);
    }
    const ops = db.lire(`
      SELECT o.id, o.compte_id, c.nom AS compte, o.statut, o.montant_total, o.montant_estime,
             o.date_banque, o.libelle_bancaire, o.operation_liee_id, o.contrepartie_id, o.virement_id,
             MIN(l.mois_imputation) AS mois_debut, MAX(l.mois_imputation) AS mois_fin,
             COUNT(l.id) AS nb_mois, MIN(l.rubrique_id) AS rubrique_id, MAX(l.libelle_detail) AS detail,
             SUM(CASE WHEN l.mois_imputation = ? AND l.reserve_id IS NULL THEN l.montant ELSE 0 END) AS montant_mois,
             (SELECT COUNT(*) FROM operations r WHERE r.operation_liee_id = o.id) AS nb_liees,
             (SELECT COUNT(*) FROM operations r
               WHERE r.operation_liee_id = o.id AND r.virement_id IS NOT NULL) AS nb_regles,
             (SELECT k.virement_id FROM operations k WHERE k.id = o.contrepartie_id) AS virement_contrepartie
      FROM operations o
      JOIN comptes c ON c.id = o.compte_id
      LEFT JOIN lignes_operation l ON l.operation_id = o.id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      GROUP BY o.id
      ORDER BY o.statut = 'prevue' DESC, o.date_banque DESC, MIN(l.mois_imputation) DESC, o.id DESC
      LIMIT ${LIMITE + 1}`, [filtres.mois ? `${filtres.mois}-01` : '', ...params]);
    const tronque = ops.length > LIMITE;
    if (tronque) ops.pop();
    // Montant affiché : part du mois si un mois est choisi, sinon montant total
    for (const o of ops) o.montant_affiche = filtres.mois ? o.montant_mois : o.montant_total;
    return { ops, tronque };
  }
  // Tous les mouvements de réserves (lecture seule), comme dans la page Réserves.
  // Seules les dotations sur un compte courant comptent dans le total (ce sont les seules qui pèsent
  // sur l'argent disponible) ; les autres sont affichées pour information, car elles sont déjà comptées
  // ailleurs (virement entre comptes, provision reportée, part réserve d'une dépense).
  // Mois = mois de la date du mouvement ; statut : réalisé si la date est passée, prévu sinon.
  // Montant affiché signé comme une opération : −X mis de côté, +X repris.
  function lireReserves() {
    if (!RESERVES_TYPE.has(filtres.type)) return [];
    const jour = aujourdhui();
    const where = ['1 = 1'];
    const params = [];
    if (filtres.compte) { where.push('m.compte_id = ?'); params.push(Number(filtres.compte)); }
    if (filtres.mois) { where.push('substr(m.date, 1, 7) = ?'); params.push(filtres.mois); }
    if (filtres.statut === 'realisee') { where.push('m.date <= ?'); params.push(jour); }
    if (filtres.statut === 'prevue') { where.push('m.date > ?'); params.push(jour); }
    if (filtres.rubrique) {
      const ids = descendants(Number(filtres.rubrique));
      where.push(`r.rubrique_id IN (${ids.map(() => '?').join(',')})`);
      params.push(...ids);
    }
    const texte = filtres.texte.trim();
    if (texte) {
      where.push('(r.nom LIKE ? OR m.libelle LIKE ?)');
      params.push(`%${texte}%`, `%${texte}%`);
    }
    return db.lire(`
      SELECT m.id, m.date, m.type, m.montant, m.libelle, m.compte_id, c.type AS type_compte,
             r.nom AS reserve, r.rubrique_id
      FROM mouvements_reserve m
      JOIN reserves r ON r.id = m.reserve_id
      JOIN comptes c ON c.id = m.compte_id
      WHERE ${where.join(' AND ')}
      ORDER BY m.date DESC, m.id DESC`, params)
      .map(x => {
        const compte = x.type === 'dotation' && x.type_compte === 'Courant';
        return { ...x, montantMois: -x.montant, compte, realise: x.date <= jour };
      });
  }
  function ligneReserve(x) {
    const tr = document.createElement('tr');
    tr.className = x.compte ? 'ligne-reserve' : 'ligne-reserve info';
    const detail = [`Réserve « ${x.reserve} » · ${TYPES_MVT[x.type] ?? x.type}`, x.libelle].filter(Boolean).join(' — ');
    const tdMontant = creer('td', x.montantMois < 0 ? 'num negatif' : 'num', euros(x.montantMois));
    tdMontant.title = x.compte
      ? (x.montantMois < 0 ? 'Argent mis de côté : compté dans l\'argent disponible' : 'Argent repris : compté dans l\'argent disponible')
      : 'Pour information : non compté dans le total (déjà compté via le virement, la provision ou la dépense)';
    const lien = creer('a', 'discret', 'Voir les réserves');
    lien.href = '#/reserves';
    const tdActions = creer('td', 'col-actions');
    tdActions.append(lien);
    tr.append(
      creer('td', null, dateFr(x.date)),
      creer('td', null, nomCompte(x.compte_id)),
      creer('td', null, x.rubrique_id ? chemin(x.rubrique_id) : '—'),
      creer('td', null, detail),
      creer('td', null, moisFr(x.date)),
      tdMontant,
      creer('td', null, `${x.realise ? 'Réserve' : 'Réserve (prévue)'}${x.compte ? '' : ' · info'}`),
      tdActions);
    return tr;
  }
  // Provisions du mois filtré (mois en cours si aucun mois n'est choisi), en lecture seule.
  // Montant affiché = effet sur le mois, signé comme une opération : −X mis de côté, +X compensation.
  function lireProvisions() {
    const types = PROVISIONS_TYPE[filtres.type];
    if (!types || filtres.statut === 'realisee') return { mois: null, provisions: [] };
    const now = moisCourant();
    const mois = filtres.mois || moisTexte(now.annee, now.mois);
    const m = Number(mois.slice(5, 7)) - 1;
    const rubriques = filtres.rubrique ? new Set(descendants(Number(filtres.rubrique))) : null;
    const mots = normaliser(filtres.texte.trim()).split(/\s+/).filter(Boolean);
    const provisions = provisionsDe(Number(mois.slice(0, 4)))
      .filter(p => types.includes(p.type) && p.couvert[m])
      .filter(p => !filtres.compte || p.compte_id === Number(filtres.compte))
      .filter(p => !rubriques || rubriques.has(p.rubrique_id))
      .filter(p => {
        if (mots.length === 0) return true;
        const texte = normaliser(`provision ${p.type} ${chemin(p.rubrique_id)} ${nomCompte(p.compte_id)}`);
        return mots.every(x => texte.includes(x));
      })
      .map(p => ({ ...p, montantMois: -p.effet[m] }))
      .sort((a, b) => a.type.localeCompare(b.type)
        || nomCompte(a.compte_id).localeCompare(nomCompte(b.compte_id), 'fr')
        || chemin(a.rubrique_id).localeCompare(chemin(b.rubrique_id), 'fr', { sensitivity: 'base' }));
    return { mois, provisions };
  }
  function ligneProvision(p, mois) {
    const tr = document.createElement('tr');
    tr.className = 'ligne-provision';
    const libelle = p.type === 'annuelle'
      ? `Provision annuelle (${euros(p.montant)} / an)`
      : `Provision mensuelle (${euros(p.montant)} / mois)`;
    const tdMontant = creer('td', p.montantMois < 0 ? 'num negatif' : 'num', euros(p.montantMois));
    if (p.montantMois > 0) tdMontant.title = 'Compensation : une dépense du mois est couverte par la provision';
    const lien = creer('a', 'discret', 'Voir les provisions');
    lien.href = '#/provisions';
    const tdActions = creer('td', 'col-actions');
    tdActions.append(lien);
    tr.append(
      creer('td', null, '—'),
      creer('td', null, nomCompte(p.compte_id)),
      creer('td', null, chemin(p.rubrique_id)),
      creer('td', null, libelle),
      creer('td', null, moisFr(`${mois}-01`)),
      tdMontant,
      creer('td', null, 'Provision'),
      tdActions);
    return tr;
  }
  const estSelectionnee = o => o.id === enEdition?.id || o.id === enVirement?.deb.id || o.id === enVirement?.cred.id;
  // Virement entre comptes saisi seul (pas un remboursement de dépense) et pas encore réglé
  const virementModifiable = o => o.operation_liee_id === null && o.virement_id === null && o.virement_contrepartie === null;
  function dessiner() {
    const { ops, tronque } = lireOperations();
    const mvtsReserves = lireReserves();
    const { mois, provisions } = lireProvisions();
    const totalOps = ops.reduce((s, o) => s + o.montant_affiche, 0);
    const totalRes = mvtsReserves.filter(x => x.compte).reduce((s, x) => s + x.montantMois, 0);
    const totalProv = provisions.reduce((s, p) => s + p.montantMois, 0);
    $('entete-montant').textContent = filtres.mois ? `Montant (${moisFr(`${filtres.mois}-01`)})` : 'Montant';
    const morceaux = [];
    if (ops.length > 0) morceaux.push(`${ops.length} opération(s)`);
    if (mvtsReserves.length > 0) morceaux.push(`${mvtsReserves.length} mouvement(s) de réserve`);
    if (provisions.length > 0) morceaux.push(`${provisions.length} provision(s) sur ${moisFr(`${mois}-01`)}`);
    $('resume').textContent = morceaux.length === 0
      ? 'Aucune opération ne correspond aux filtres.'
      : `${morceaux.join(', ')}.` +
        (filtres.mois && ops.length > 0 ? ' Montants : part imputée sur le mois choisi.' : '') +
        (tronque ? ` Seules les ${LIMITE} premières opérations sont affichées : affine les filtres.` : '') +
        (provisions.length > 0 && !filtres.mois ? ' Les provisions sont celles du mois en cours : choisis un mois pour en voir un autre.' : '');
    const lignesOps = ops.map(o => {
      const tr = document.createElement('tr');
      if (estSelectionnee(o)) tr.className = 'selection';
      const tdMontant = creer('td', o.montant_affiche < 0 ? 'num negatif' : 'num', euros(o.montant_affiche));
      if (filtres.mois && o.montant_affiche !== o.montant_total) {
        tdMontant.title = `Part du mois ; montant total de l'opération : ${euros(o.montant_total)}`;
      }
      tr.append(
        creer('td', null, dateFr(o.date_banque)),
        creer('td', null, o.compte),
        creer('td', null, o.rubrique_id ? chemin(o.rubrique_id) : '—'),
        creer('td', null, texteDetail(o)),
        creer('td', null, imputation(o)),
        tdMontant,
        creer('td', null, STATUTS[o.statut] ?? o.statut));
      const tdActions = creer('td', 'col-actions');
      const actions = creer('div', 'actions-ligne');
      if (o.contrepartie_id === null) {
        actions.append(
          bouton(o.statut === 'prevue' ? 'Pointer / modifier' : 'Modifier', 'petit secondaire', () => ouvrirEdition(o)),
          bouton('Supprimer', 'petit danger', () => supprimer(o)));
      } else if (virementModifiable(o)) {
        // Virement entre comptes saisi seul (contribution…), pas encore réglé : modifiable et supprimable
        actions.append(
          bouton('Modifier', 'petit secondaire', () => ouvrirVirement(o)),
          bouton('Supprimer', 'petit danger', () => supprimer(o)));
      } else if (o.operation_liee_id === null) {
        actions.append(creer('span', 'discret', 'Réglé par virement'));
      } else {
        actions.append(creer('span', 'discret', 'Via les virements'));
      }
      tdActions.append(actions);
      tr.append(tdActions);
      return tr;
    });
    $('liste').replaceChildren(...lignesOps, ...mvtsReserves.map(ligneReserve),
                               ...provisions.map(p => ligneProvision(p, mois)));
    // Totaux de ce qui est affiché
    const pied = [];
    const ligneTotal = (libelle, montant, fort) => {
      const tr = document.createElement('tr');
      tr.className = fort ? 'ligne-total' : 'sous-ligne';
      const td = creer('td', null, libelle);
      td.colSpan = 5;
      tr.append(td, creer('td', montant < 0 ? 'num negatif' : 'num', euros(montant)), creer('td'), creer('td'));
      return tr;
    };
    const categories = [
      ['Opérations', ops.length, totalOps],
      ['Réserves', mvtsReserves.length, totalRes],
      ['Provisions', provisions.length, totalProv],
    ].filter(([, n]) => n > 0);
    if (categories.length > 1) {
      for (const [libelle, , total] of categories) pied.push(ligneTotal(libelle, total, false));
    }
    if (categories.length > 0) pied.push(ligneTotal('Total', totalOps + totalRes + totalProv, true));
    $('total').replaceChildren(...pied);
  }

  // ---------- Rubriques en cascade (volet) ----------
  const selectsRubrique = [$('n1'), $('n2'), $('n3')];
  // Rubriques actives, plus celles déjà choisies (même si elles ont été désactivées depuis)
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
  // Rubrique utilisable = la dernière choisie, si elle n'a pas de sous-rubrique active
  function rubriqueFeuille() {
    const r = parId.get(rubriqueIds[rubriqueIds.length - 1]);
    return r && !r.enfants.some(e => e.actif) ? r.id : null;
  }

  // ---------- Répartition par mois (volet) ----------
  const signeOp = () => (enEdition && enEdition.montant_total < 0 ? -1 : 1);
  // Montant (positif) à répartir sur les mois = montant saisi − part prise dans la réserve
  const aRepartir = () => {
    const total = lireMontant($('montant').value);
    return total === null ? null : total - Math.abs(partReserve);
  };
  // Répartition proposée quand le montant change : les mois passés ne bougent pas,
  // l'écart va sur le mois en cours et les mois à venir (sinon sur le dernier mois)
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
    $('lignes').replaceChildren(...lignes.map((l, i) => blocLigne(l, i)));
    majReste();
  }
  function majReste() {
    const zone = $('reste');
    const afficher = (texte, classe) => { zone.textContent = texte; zone.className = `reste ${classe}`; };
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
      texte: montantPourSaisie(k === n - 1 ? total - part * (n - 1) : part), // les centimes sur le dernier mois
    }));
    lignes.splice(i, 1, ...mensualites);
    lignesAuto = false;
    dessinerLignes();
  }
  function retirer(i) {
    if (lignes.length === 1) {
      lignes = [{ cle: ++compteur, mois: lignes[0].mois, texte: '' }];
    } else {
      lignes.splice(i, 1);
    }
    lignesAuto = false;
    dessinerLignes();
  }
  // Le montant change : la répartition suit tant qu'on ne l'a pas modifiée à la main
  $('montant').addEventListener('input', () => {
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

  // ---------- Volet de modification / pointage ----------
  function ouvrirEdition(o) {
    enVirement = null;
    $('bloc-virement').hidden = true;
    enEdition = o;
    $('bloc-edition').hidden = false;
    $('titre-edition').textContent = o.statut === 'prevue' ? 'Modifier ou pointer une opération prévue' : 'Modifier une opération';
    $('infos-edition').textContent = [
      o.compte,
      o.libelle_bancaire,
      o.montant_estime !== null ? `estimation initiale ${euros(Math.abs(o.montant_estime))}` : null,
      o.montant_total < 0 ? 'dépense' : 'revenu',
    ].filter(Boolean).join(' · ');
    $('montant').value = montantPourSaisie(Math.abs(o.montant_total));
    $('date').value = o.date_banque ?? '';
    const enBase = db.lire(
      `SELECT id, montant, mois_imputation, reserve_id FROM lignes_operation
       WHERE operation_id = ? ORDER BY mois_imputation, ordre`, [o.id]);
    lignesOrigine = enBase.filter(l => l.reserve_id === null);
    partReserve = enBase.filter(l => l.reserve_id !== null).reduce((s, l) => s + l.montant, 0);
    const avecLignes = enBase.length > 0;
    $('bloc-rubrique').hidden = !avecLignes; // sans ligne, pas de rubrique à modifier
    $('bloc-lignes').hidden = !avecLignes;
    $('aide-reserve').hidden = partReserve === 0;
    if (partReserve !== 0) {
      const moisRes = enBase.find(l => l.reserve_id !== null)?.mois_imputation;
      $('aide-reserve').textContent = `Dont ${euros(Math.abs(partReserve))} pris dans une réserve (${moisFr(moisRes)}) : ` +
        'cette part ne change pas ici. Les mois ci-dessous répartissent le reste.';
    }
    $('aide-remb').hidden = !(o.operation_liee_id === null && o.nb_liees > 0);
    $('aide-remb').textContent = `Ses ${o.nb_liees} remboursement(s) suivront la nouvelle rubrique, le détail ` +
      'et la répartition par mois (au prorata).';
    lignes = lignesOrigine.map(l => ({
      cle: ++compteur, mois: l.mois_imputation.slice(0, 7), texte: montantPourSaisie(Math.abs(l.montant)),
    }));
    if (avecLignes && lignes.length === 0) {
      lignes = [{ cle: ++compteur, mois: (o.mois_debut ?? `${aujourdhui().slice(0, 7)}-01`).slice(0, 7), texte: '' }];
    }
    lignesAuto = true;
    dessinerLignes();
    rubriqueIds = o.rubrique_id ? ancetres(o.rubrique_id) : [];
    majCascade();
    $('detail').value = o.detail ?? '';
    dessiner(); // surligne la ligne en cours
    $('titre-edition').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('montant').focus({ preventScroll: true });
  }
  function fermerEdition() {
    enEdition = null;
    $('bloc-edition').hidden = true;
    dessiner();
  }
  $('annuler').addEventListener('click', fermerEdition);
  $('fermer').addEventListener('click', fermerEdition);
  $('aujourdhui').addEventListener('click', () => { $('date').value = aujourdhui(); });
  $('form').addEventListener('submit', async evenement => {
    evenement.preventDefault();
    if (!enEdition) return;
    const o = enEdition;
    const valeur = lireMontant($('montant').value);
    if (!valeur || valeur < 0) {
      return message('Saisis un montant positif : le sens (dépense ou revenu) est conservé.', 'erreur');
    }
    const date = $('date').value || null;
    const avecLignes = !$('bloc-lignes').hidden;
    const rubrique = avecLignes ? rubriqueFeuille() : null;
    const detail = $('detail').value.trim() || null;
    if (avecLignes && !rubrique) return message("Choisis la rubrique jusqu'au dernier niveau.", 'erreur');
    const signe = signeOp();
    const nouveau = signe * valeur;
    // Nouvelle répartition (hors part réserve)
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
    await sauvegarder(date
      ? `Opération de ${euros(nouveau)} enregistrée, passée le ${dateFr(date)}${surMois}.`
      : `Opération mise à jour (${euros(nouveau)}, toujours prévue${surMois}).`);
  });

  // ---------- Volet de modification d'un virement prévu entre comptes ----------
  // Les deux côtés du virement (opération + première ligne) lus en base
  function lireCotes(o) {
    return db.lire(`
      SELECT o.id, o.compte_id, o.montant_total, o.statut, o.virement_id, o.operation_liee_id,
             (SELECT COUNT(*) FROM lignes_operation l WHERE l.operation_id = o.id) AS nb_lignes,
             (SELECT l.rubrique_id FROM lignes_operation l WHERE l.operation_id = o.id ORDER BY l.ordre LIMIT 1) AS rubrique_id,
             (SELECT l.libelle_detail FROM lignes_operation l WHERE l.operation_id = o.id ORDER BY l.ordre LIMIT 1) AS detail,
             (SELECT l.mois_imputation FROM lignes_operation l WHERE l.operation_id = o.id ORDER BY l.ordre LIMIT 1) AS mois
      FROM operations o
      WHERE o.id IN (?, ?)`, [o.id, o.contrepartie_id]);
  }
  // Un côté a une rubrique s'il a déjà une ligne, ou si son compte n'est pas externe
  const coteAvecRubrique = c => c.nb_lignes > 0 || !estExterne(c.compte_id);
  function remplirRubriques(select, rubriqueId) {
    select.replaceChildren(option('', 'Choisir…'), ...feuilles.map(f => option(String(f.id), f.chemin)));
    if (rubriqueId && !feuilles.some(f => f.id === rubriqueId)) {
      select.append(option(String(rubriqueId), `${chemin(rubriqueId)} (inactive)`));
    }
    select.value = rubriqueId ? String(rubriqueId) : '';
  }
  function ouvrirVirement(o) {
    const cotes = lireCotes(o);
    const deb = cotes.find(c => c.montant_total < 0);
    const cred = cotes.find(c => c !== deb);
    if (cotes.length !== 2 || !deb || !cred) {
      return message('Virement incomplet : impossible de retrouver ses deux côtés.', 'erreur');
    }
    if (deb.virement_id !== null || cred.virement_id !== null) {
      return message("Ce virement a déjà été réglé : annule d'abord le virement dans « Remboursements entre comptes ».", 'erreur');
    }
    if (deb.nb_lignes > 1 || cred.nb_lignes > 1) {
      return message('Ce virement est réparti sur plusieurs mois : il ne peut pas être modifié ici.', 'erreur');
    }
    enEdition = null;
    $('bloc-edition').hidden = true;
    enVirement = { deb, cred };
    $('bloc-virement').hidden = false;
    $('v-infos').textContent = `${nomCompte(deb.compte_id)} → ${nomCompte(cred.compte_id)} · prévu, pas encore réglé`;
    $('v-montant').value = montantPourSaisie(Math.abs(deb.montant_total));
    $('v-mois').value = (deb.mois ?? cred.mois ?? `${aujourdhui().slice(0, 7)}-01`).slice(0, 7);
    $('v-lib-deb').textContent = `Rubrique côté payeur (${nomCompte(deb.compte_id)})`;
    $('v-lib-cred').textContent = `Rubrique côté receveur (${nomCompte(cred.compte_id)})`;
    $('v-bloc-deb').hidden = !coteAvecRubrique(deb);
    $('v-bloc-cred').hidden = !coteAvecRubrique(cred);
    remplirRubriques($('v-rub-deb'), deb.rubrique_id);
    remplirRubriques($('v-rub-cred'), cred.rubrique_id);
    $('v-detail').value = deb.detail ?? cred.detail ?? '';
    dessiner(); // surligne les deux côtés
    $('bloc-virement').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('v-montant').focus({ preventScroll: true });
  }
  function fermerVirement() {
    enVirement = null;
    $('bloc-virement').hidden = true;
    dessiner();
  }
  $('v-annuler').addEventListener('click', fermerVirement);
  $('v-fermer').addEventListener('click', fermerVirement);
  $('v-form').addEventListener('submit', async evenement => {
    evenement.preventDefault();
    if (!enVirement) return;
    const { deb, cred } = enVirement;
    const montant = lireMontant($('v-montant').value);
    const mois = $('v-mois').value;
    const detail = $('v-detail').value.trim() || null;
    const rubDeb = $('v-bloc-deb').hidden ? null : Number($('v-rub-deb').value) || null;
    const rubCred = $('v-bloc-cred').hidden ? null : Number($('v-rub-cred').value) || null;
    if (!montant || montant < 0) return message('Saisis un montant positif (exemple : 800,00).', 'erreur');
    if (!/^\d{4}-\d{2}$/.test(mois)) return message("Choisis le mois d'imputation.", 'erreur');
    if (!$('v-bloc-deb').hidden && !rubDeb) return message('Choisis la rubrique côté payeur.', 'erreur');
    if (!$('v-bloc-cred').hidden && !rubCred) return message('Choisis la rubrique côté receveur.', 'erreur');
    // Contrôle au moment d'enregistrer : le virement ne doit pas avoir été réglé entre-temps
    const regle = db.lire('SELECT COUNT(*) AS n FROM operations WHERE id IN (?, ?) AND virement_id IS NOT NULL',
                          [deb.id, cred.id])[0].n;
    if (regle > 0) {
      return message('Ce virement a déjà été réglé : il ne peut plus être modifié.', 'erreur');
    }
    const moisIso = `${mois}-01`;
    try {
      db.executer('BEGIN');
      for (const [cote, signe, rubrique] of [[deb, -1, rubDeb], [cred, 1, rubCred]]) {
        db.executer('UPDATE operations SET montant_total = ? WHERE id = ?', [signe * montant, cote.id]);
        db.executer('DELETE FROM lignes_operation WHERE operation_id = ?', [cote.id]);
        if (rubrique) {
          db.executer(
            `INSERT INTO lignes_operation (operation_id, rubrique_id, montant, libelle_detail, mois_imputation, ordre)
             VALUES (?, ?, ?, ?, ?, 1)`, [cote.id, rubrique, signe * montant, detail, moisIso]);
        }
      }
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Modification impossible : ${e.message}`, 'erreur');
    }
    enVirement = null;
    await sauvegarder(`Virement mis à jour : ${euros(montant)} de ${nomCompte(deb.compte_id)} vers ` +
                      `${nomCompte(cred.compte_id)} en ${moisFr(moisIso)}.`);
  });

  // ---------- Suppression ----------
  async function supprimer(o) {
    let ids;
    let question;
    const libelle = `${euros(o.montant_total)} (${o.compte}${o.date_banque ? `, ${dateFr(o.date_banque)}` : ''})`;
    if (o.contrepartie_id !== null) {
      // Mouvement entre comptes
      if (o.virement_id !== null || o.virement_contrepartie !== null) {
        return message("Ce mouvement a déjà été réglé par un virement : annule d'abord ce virement " +
                       'dans « Remboursements entre comptes ».', 'erreur');
      }
      if (o.operation_liee_id !== null) {
        return message("Ce mouvement est le remboursement d'une dépense : supprime la dépense d'origine, " +
                       'ses remboursements seront supprimés avec elle.', 'erreur');
      }
      ids = [o.id, o.contrepartie_id];
      question = `Supprimer ce virement entre comptes de ${libelle} ?\n\nLes deux côtés du virement seront supprimés.`;
    } else if (o.operation_liee_id === null) {
      // Dépense ou revenu, avec ses éventuels remboursements
      if (o.nb_regles > 0) {
        return message('Des remboursements de cette opération ont déjà été réglés par un virement. ' +
                       "Annule d'abord ce virement dans « Remboursements entre comptes ».", 'erreur');
      }
      ids = [o.id, ...db.lire('SELECT id FROM operations WHERE operation_liee_id = ?', [o.id]).map(r => r.id)];
      question = `Supprimer l'opération de ${libelle} ?`;
      if (o.nb_liees > 0) question += `\n\nSes ${o.nb_liees} opération(s) de remboursement seront aussi supprimées.`;
    } else {
      // Remboursement par un organisme ou une personne
      ids = [o.id];
      question = `Supprimer ce remboursement de ${libelle} ?\n\nLa dépense d'origine est conservée.`;
    }
    if (!confirm(`${question}\n\nCette action est irréversible.`)) return;
    const marques = ids.map(() => '?').join(',');
    try {
      db.executer('BEGIN');
      db.executer(`UPDATE operations SET contrepartie_id = NULL WHERE id IN (${marques})`, ids);
      db.executer(`DELETE FROM operations WHERE id IN (${marques})`, ids); // les lignes suivent (ON DELETE CASCADE)
      db.executer('COMMIT');
    } catch (e) {
      try { db.executer('ROLLBACK'); } catch { /* aucune transaction en cours */ }
      return message(`Suppression impossible : ${e.message}`, 'erreur');
    }
    if (enEdition && ids.includes(enEdition.id)) enEdition = null;
    await sauvegarder(ids.length > 1 ? `${ids.length} opérations supprimées.` : 'Opération supprimée.');
  }

  appliquerFiltresAuxChamps();
  dessiner();
}
