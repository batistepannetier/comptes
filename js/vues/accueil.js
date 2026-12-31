import * as db from '../db.js';
import { euros } from '../outils.js';
import {
  calculerArgentDisponible, moisCourant, moisTexte, moisDecale, formatMois,
} from '../provisions-calcul.js';
// Fonctions les plus utilisées : zone en haut de la page
// lien: null = fonction pas encore développée
const FONCTIONS_PRINCIPALES = [
  { titre: 'Nouvelle dépense',              lien: '#/operation' },
  { titre: 'Importer un relevé bancaire',   lien: '#/import-banque' },
  { titre: 'Suivi des opérations',          lien: '#/suivi' },
  { titre: 'Remboursements entre comptes',  lien: '#/virements' },
  { titre: 'Reporter les mois passés',      lien: '#/report' },
];
// Autres fonctions : zone en bas de la page
const AUTRES_FONCTIONS = [
  { titre: 'Gérer les comptes',             lien: '#/comptes' },
  { titre: 'Gérer les rubriques',           lien: '#/rubriques' },
  { titre: 'Gérer les dépenses rapides',    lien: '#/rapides' },
  { titre: 'Gérer les provisions',          lien: '#/provisions' },
  { titre: 'Gérer les réserves',            lien: '#/reserves' },
  { titre: 'Correspondances de libellés',   lien: '#/correspondances' },
  { titre: 'Préparer une nouvelle année',   lien: '#/annee' },
];
// Mois affichés dans « Argent disponible » : M-1 à M+12 (un an dans le futur)
const DECALAGES_MOIS = Array.from({ length: 14 }, (_, k) => k - 1);
const aujourdhui = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-JJ (date locale)
function creer(balise, classe, texte) {
  const e = document.createElement(balise);
  if (classe) e.className = classe;
  if (texte !== undefined) e.textContent = texte;
  return e;
}
// Carte : nom, montant, et une précision facultative (ex. compte où est placée la réserve)
function carte(nom, montant, precision, classe) {
  const div = creer('div', classe ? `carte ${classe}` : 'carte');
  div.append(creer('div', 'nom', nom));
  if (precision) div.append(creer('div', 'precision discret', precision));
  div.append(creer('div', montant < 0 ? 'montant negatif' : 'montant', euros(montant)));
  return div;
}
// Bouton de fonction : sans icône, texte centré, hauteur réduite
function tuile(f) {
  const t = creer(f.lien ? 'a' : 'div', f.lien ? 'tuile tuile-compacte' : 'tuile tuile-compacte bientot');
  if (f.lien) t.href = f.lien;
  else t.setAttribute('aria-disabled', 'true');
  t.append(creer('strong', null, f.titre));
  if (!f.lien) t.append(creer('span', 'badge', 'Bientôt'));
  return t;
}
export function afficherAccueil(conteneur) {
  // Structure fixe uniquement : les données sont insérées avec textContent
  conteneur.innerHTML = `
    <style>
      .tuile.tuile-compacte { flex-direction: row; flex-wrap: wrap; justify-content: center; align-items: center;
                              text-align: center; gap: 6px; padding: 10px 12px; min-height: 0; }
      .tuiles.tuiles-centrees { display: flex; flex-wrap: wrap; justify-content: center; }
      .tuiles.tuiles-centrees .tuile { flex: 0 1 240px; }
      /* Argent disponible : largeur fixe par mois, défilement horizontal, colonne des comptes figée */
      .defilement-dispo { overflow-x: auto; padding-bottom: 4px; }
      .table-dispo { table-layout: fixed; width: max-content; min-width: 100%; border-collapse: separate; border-spacing: 0; }
      .table-dispo th, .table-dispo td { padding: 8px 10px; white-space: nowrap; }
      .table-dispo th:first-child, .table-dispo td:first-child {
        width: 200px; min-width: 200px; position: sticky; left: 0; z-index: 1;
        background: var(--fond, Canvas); }
      .table-dispo th:not(:first-child), .table-dispo td:not(:first-child) { width: 150px; min-width: 150px; }
      .table-dispo td.num { font-size: 1.1em; font-weight: 700; }
      .table-dispo .mois-courant { background: color-mix(in srgb, var(--accent) 10%, transparent); }
      .table-dispo th.mois-courant { color: var(--accent); }
      /* Soldes actuels : une ligne par compte courant */
      .groupes.groupes-lignes { display: flex; flex-direction: column; gap: 16px; }
      .groupes-lignes .groupe { width: 100%; box-sizing: border-box; }
      .groupes-lignes .entete-groupe { display: flex; justify-content: space-between; align-items: baseline;
                                       gap: 12px; flex-wrap: wrap; }
      .groupes-lignes .entete-groupe h3 { margin: 0; }
      .groupes-lignes .total-groupe { font-size: 1.3em; font-weight: 700; }
      .groupes-lignes .sous-titre { margin: 12px 0 6px; font-size: 0.9em; font-weight: 600; display: flex;
                                    justify-content: space-between; gap: 12px; }
      .groupes-lignes .sous-titre .libelle { opacity: 0.75; }
      .groupes-lignes .soldes-compte { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
      .groupes-lignes .hors-reserves { font-size: 0.95em; }
      .groupes-lignes .cartes-ligne { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; }
      .groupes-lignes .carte .precision { font-size: 0.85em; }
    </style>
    <section>
      <div class="tuiles tuiles-centrees" data-ref="tuiles-principales"></div>
    </section>
    <section data-ref="section-dispo">
      <h2>Argent disponible</h2>
      <div class="defilement defilement-dispo">
        <table class="table-dispo">
          <thead><tr data-ref="entete-dispo"></tr></thead>
          <tbody data-ref="corps-dispo"></tbody>
        </table>
      </div>
    </section>
    <section>
      <h2>Soldes actuels</h2>
      <p class="message" data-ref="vide" hidden>Aucun compte actif. Commence par « Gérer les comptes ».</p>
      <div class="groupes groupes-lignes" data-ref="groupes"></div>
    </section>
    <section>
      <div class="tuiles" data-ref="tuiles"></div>
    </section>`;
  const $ = ref => conteneur.querySelector(`[data-ref="${ref}"]`);
  // ---------- Argent disponible (M-1 à M+12), calculé dans provisions-calcul.js ----------
  const now = moisCourant();
  const moisEnCours = moisTexte(now.annee, now.mois);
  const listeMois = DECALAGES_MOIS.map(n => moisDecale(moisEnCours, n));
  const dispo = calculerArgentDisponible(listeMois);
  $('section-dispo').hidden = dispo.length === 0;
  $('entete-dispo').append(creer('th', null, 'Compte'));
  for (const mois of listeMois) {
    const courant = mois === moisEnCours;
    $('entete-dispo').append(creer('th', courant ? 'num mois-courant' : 'num',
      courant ? `${formatMois(mois)} (en cours)` : formatMois(mois)));
  }
  for (const c of dispo) {
    const tr = document.createElement('tr');
    tr.append(creer('td', 'fort', c.nom));
    for (const x of c.mois) {
      let classe = x.dispo < 0 ? 'num negatif' : 'num';
      if (x.mois === moisEnCours) classe += ' mois-courant';
      const td = creer('td', classe, euros(x.dispo));
      const texteProvisions = x.provisions < 0
        ? `compensation des provisions ${euros(-x.provisions)}`
        : `provisions ${euros(-x.provisions)}`;
      td.title = `Revenus ${euros(x.revenus)} · dépenses ${euros(-x.depenses)} · ${texteProvisions}`;
      tr.append(td);
    }
    $('corps-dispo').append(tr);
  }
  // ---------- Soldes actuels ----------
  const jour = aujourdhui();
  // Solde = solde initial + opérations réalisées dont la date banque est
  // strictement après la date du solde initial et au plus tard aujourd'hui (les dates futures ne comptent pas encore)
  const comptes = db.lire(`
    SELECT c.id, c.nom, c.type, c.compte_rattachement_id,
           c.solde_initial + COALESCE(SUM(o.montant_total), 0) AS solde
    FROM comptes c
    LEFT JOIN operations o
           ON o.compte_id = c.id
          AND o.statut = 'realisee'
          AND (c.date_solde_initial IS NULL OR o.date_banque > c.date_solde_initial)
          AND o.date_banque <= ?
    WHERE c.actif = 1 AND c.type <> 'Externe'
    GROUP BY c.id
    ORDER BY c.ordre_affichage, c.nom`, [jour]);
  const compteParId = new Map(comptes.map(c => [c.id, c]));
  // Parts des réserves actives par compte (mouvements datés au plus tard aujourd'hui), hors parts nulles
  const partsReserves = db.lire(`
    SELECT r.id, r.nom, m.compte_id, SUM(m.montant) AS montant
    FROM reserves r
    JOIN mouvements_reserve m ON m.reserve_id = r.id
    WHERE r.actif = 1 AND m.date <= ?
    GROUP BY r.id, m.compte_id
    HAVING SUM(m.montant) <> 0
    ORDER BY r.nom`, [jour]);
  // Une ligne par compte courant actif : ses réserves et ses comptes épargne rattachés
  const groupes = new Map();
  for (const c of comptes) {
    if (c.type === 'Courant') groupes.set(c.id, { courant: c, epargnes: [], reserves: [] });
  }
  const orphelins = [];
  for (const c of comptes) {
    if (c.type === 'Courant' || c.solde === 0) continue; // épargne vide : pas de carte
    const g = groupes.get(c.compte_rattachement_id);
    if (g) g.epargnes.push(c); else orphelins.push(c);
  }
  // Une part de réserve va dans la ligne du compte où elle est placée (courant, ou son compte de rattachement)
  for (const p of partsReserves) {
    const c = compteParId.get(p.compte_id);
    if (!c) continue;
    const g = groupes.get(c.type === 'Courant' ? c.id : c.compte_rattachement_id);
    if (g) g.reserves.push({ ...p, surEpargne: c.type !== 'Courant' ? c.nom : null });
  }
  $('vide').hidden = groupes.size > 0 || orphelins.length > 0;
  const somme = (liste, cle) => liste.reduce((s, x) => s + x[cle], 0);
  // Sous-titre avec le total des cartes à droite
  function blocCartes(titre, total, cartes) {
    const frag = document.createDocumentFragment();
    const sousTitre = creer('div', 'sous-titre');
    sousTitre.append(creer('span', 'libelle', titre),
                     creer('span', total < 0 ? 'negatif' : null, `Total : ${euros(total)}`));
    frag.append(sousTitre);
    const zone = creer('div', 'cartes cartes-ligne');
    zone.append(...cartes);
    frag.append(zone);
    return frag;
  }
  for (const g of groupes.values()) {
    const bloc = creer('div', 'groupe');
    const entete = creer('div', 'entete-groupe');
    // Argent disponible hors réserves = solde du compte courant − réserves placées sur ce compte courant
    // (les réserves placées sur un compte épargne sont déjà hors du compte courant)
    const reservesSurCourant = somme(g.reserves.filter(p => !p.surEpargne), 'montant');
    const horsReserves = g.courant.solde - reservesSurCourant;
    const soldes = creer('div', 'soldes-compte');
    soldes.append(creer('span', g.courant.solde < 0 ? 'total-groupe negatif' : 'total-groupe', euros(g.courant.solde)));
    if (reservesSurCourant !== 0) {
      const ligne = creer('span', 'hors-reserves');
      ligne.append(document.createTextNode('Disponible hors réserves : '),
                   creer('strong', horsReserves < 0 ? 'negatif' : null, euros(horsReserves)));
      soldes.append(ligne);
    }
    entete.append(creer('h3', null, g.courant.nom), soldes);
    bloc.append(entete);
    if (g.reserves.length > 0) {
      bloc.append(blocCartes('Réserves', somme(g.reserves, 'montant'), g.reserves.map(p =>
        carte(p.nom, p.montant, p.surEpargne ? `sur ${p.surEpargne}` : null, 'carte-reserve'))));
    }
    if (g.epargnes.length > 0) {
      bloc.append(blocCartes('Comptes épargne', somme(g.epargnes, 'solde'), g.epargnes.map(c => carte(c.nom, c.solde, null, null))));
    }
    $('groupes').append(bloc);
  }
  if (orphelins.length > 0) {
    const bloc = creer('div', 'groupe orphelin');
    const entete = creer('div', 'entete-groupe');
    entete.append(creer('h3', null, 'Non rattachés'));
    bloc.append(entete,
      creer('p', 'discret', 'Rattache ces comptes à un compte courant dans « Gérer les comptes ».'),
      blocCartes('Comptes épargne', somme(orphelins, 'solde'), orphelins.map(c => carte(c.nom, c.solde, null, null))));
    $('groupes').append(bloc);
  }
  // ---------- Tuiles ----------
  for (const f of FONCTIONS_PRINCIPALES) $('tuiles-principales').append(tuile(f));
  for (const f of AUTRES_FONCTIONS) $('tuiles').append(tuile(f));
}
