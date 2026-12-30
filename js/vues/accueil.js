import * as db from '../db.js';
import { euros } from '../outils.js';
import {
  calculerResteAVivre, calculerArgentDisponible, moisCourant, moisTexte, moisDecale, formatMois,
} from '../provisions-calcul.js';
// Fonctions les plus utilisées : zone en haut de la page
// lien: null = fonction pas encore développée
const FONCTIONS_PRINCIPALES = [
  { titre: 'Nouvelle dépense',              lien: '#/operation' },
  { titre: 'Importer un relevé bancaire',   lien: '#/import-banque' },
  { titre: 'Suivi des opérations',          lien: '#/suivi' },
  { titre: 'Remboursements entre comptes',  lien: '#/virements' },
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
function carte(compte, principal) {
  const div = creer('div', principal ? 'carte principale' : 'carte');
  div.append(
    creer('div', 'nom', compte.nom),
    creer('div', compte.solde < 0 ? 'montant negatif' : 'montant', euros(compte.solde))
  );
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
      <div class="groupes" data-ref="groupes"></div>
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
    ORDER BY c.ordre_affichage, c.nom`, [aujourdhui()]);
  // Reste à vivre du mois, par compte courant
  const resteAVivre = new Map(calculerResteAVivre().map(r => [r.id, r]));
  // Un groupe par compte courant actif, puis ses comptes épargne
  const groupes = new Map();
  for (const c of comptes) {
    if (c.type === 'Courant') groupes.set(c.id, { id: c.id, titre: c.nom, comptes: [c], orphelin: false });
  }
  const orphelins = { id: null, titre: 'Non rattachés', comptes: [], orphelin: true };
  for (const c of comptes) {
    if (c.type === 'Courant') continue;
    (groupes.get(c.compte_rattachement_id) ?? orphelins).comptes.push(c);
  }
  const liste = [...groupes.values()];
  if (orphelins.comptes.length > 0) liste.push(orphelins);
  $('vide').hidden = liste.length > 0;
  for (const g of liste) {
    const total = g.comptes.reduce((somme, c) => somme + c.solde, 0);
    const bloc = creer('div', g.orphelin ? 'groupe orphelin' : 'groupe');
    const entete = creer('div', 'entete-groupe');
    entete.append(
      creer('h3', null, g.titre),
      creer('span', total < 0 ? 'total-groupe negatif' : 'total-groupe', euros(total))
    );
    bloc.append(entete);
    if (g.orphelin) {
      bloc.append(creer('p', 'discret', 'Rattache ces comptes à un compte courant dans « Gérer les comptes ».'));
    } else {
      const rav = resteAVivre.get(g.id);
      if (rav) {
        const ligne = creer('p', 'reste-a-vivre');
        ligne.append(
          document.createTextNode('Reste à vivre ce mois : '),
          creer('strong', rav.reste < 0 ? 'negatif' : null, euros(rav.reste)));
        ligne.title = `Solde ${euros(rav.solde)} · prévues ${euros(rav.prevues)} · provisions ${euros(-rav.provisions)}`;
        bloc.append(ligne);
      }
    }
    const cartes = creer('div', 'cartes');
    g.comptes.forEach((c, i) => cartes.append(carte(c, !g.orphelin && i === 0)));
    bloc.append(cartes);
    $('groupes').append(bloc);
  }
  // ---------- Tuiles ----------
  for (const f of FONCTIONS_PRINCIPALES) $('tuiles-principales').append(tuile(f));
  for (const f of AUTRES_FONCTIONS) $('tuiles').append(tuile(f));
}
