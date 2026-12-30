import * as db from '../db.js';
import { euros } from '../outils.js';
import {
  calculerResteAVivre, calculerProvisions, moisCourant, moisTexte, moisDecale, formatMois,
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

// Mois affichés dans « Argent disponible » : M-1 à M+3
const DECALAGES_MOIS = [-1, 0, 1, 2, 3];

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

/**
 * Argent disponible d'un mois, par compte courant actif :
 *   revenus − dépenses imputés sur le mois (réalisés et prévus, quote-part des échelonnements)
 *   − provisions encore réservées sur le mois.
 * - Comptés : les opérations du compte courant et des comptes épargne qui lui sont rattachés
 *   (un virement entre eux s'annule).
 * - Exclus : la part d'une dépense prise dans une réserve (l'argent sort de la boîte de réserve).
 * - Provisions : partie non encore dépensée. Une provision mensuelle d'un mois terminé est libérée ;
 *   une provision annuelle n'est libérée qu'à la fin de son année.
 * Renvoie [{ id, nom, mois: [{ mois, revenus, depenses, provisions, dispo }] }]
 */
function calculerArgentDisponible(listeMois) {
  const courants = db.lire(
    "SELECT id, nom FROM comptes WHERE actif = 1 AND type = 'Courant' ORDER BY ordre_affichage, nom");
  if (courants.length === 0) return [];

  // Compte courant de rattachement de chaque compte (courant = lui-même, épargne = son courant)
  const monde = new Map();
  for (const c of db.lire('SELECT id, type, compte_rattachement_id FROM comptes')) {
    if (c.type === 'Courant') monde.set(c.id, c.id);
    else if (c.type === 'Epargne' && c.compte_rattachement_id) monde.set(c.id, c.compte_rattachement_id);
  }

  // Revenus et dépenses par compte courant et par mois d'imputation
  const premier = `${listeMois[0]}-01`;
  const dernier = `${listeMois[listeMois.length - 1]}-01`;
  const flux = new Map(); // `${courant}|${mois}` → { revenus, depenses }
  for (const l of db.lire(`
    SELECT o.compte_id, substr(l.mois_imputation, 1, 7) AS mois,
           SUM(CASE WHEN l.montant > 0 THEN l.montant ELSE 0 END) AS revenus,
           SUM(CASE WHEN l.montant < 0 THEN -l.montant ELSE 0 END) AS depenses
    FROM lignes_operation l
    JOIN operations o ON o.id = l.operation_id
    WHERE l.reserve_id IS NULL AND l.mois_imputation BETWEEN ? AND ?
    GROUP BY o.compte_id, substr(l.mois_imputation, 1, 7)`, [premier, dernier])) {
    const w = monde.get(l.compte_id);
    if (!w) continue;
    const cle = `${w}|${l.mois}`;
    const f = flux.get(cle) ?? { revenus: 0, depenses: 0 };
    f.revenus += l.revenus;
    f.depenses += l.depenses;
    flux.set(cle, f);
  }

  // Provisions encore réservées, par compte courant et par mois
  const now = moisCourant();
  const moisEnCours = moisTexte(now.annee, now.mois);
  const parAnnee = new Map();
  const provisionsDe = annee => {
    if (!parAnnee.has(annee)) parAnnee.set(annee, calculerProvisions(annee, 0));
    return parAnnee.get(annee);
  };
  const provisionsMois = (courant, mois) => {
    const annee = Number(mois.slice(0, 4));
    const m = Number(mois.slice(5, 7)) - 1;
    const termine = mois < moisEnCours;
    let total = 0;
    for (const p of provisionsDe(annee)) {
      if (monde.get(p.compte_id) !== courant || !p.couvert[m]) continue;
      if (p.type === 'mensuelle') {
        if (!termine) total += p.restant[m];             // mois terminé : provision libérée
      } else if (annee >= now.annee) {                   // année terminée : provision libérée
        total += termine
          ? Math.max(0, p.charge[m] - p.depenses[m])     // mois passé de l'année en cours : toujours réservée
          : p.restant[m];
      }
    }
    return total;
  };

  return courants.map(c => ({
    ...c,
    mois: listeMois.map(mois => {
      const f = flux.get(`${c.id}|${mois}`) ?? { revenus: 0, depenses: 0 };
      const provisions = provisionsMois(c.id, mois);
      return { mois, ...f, provisions, dispo: f.revenus - f.depenses - provisions };
    }),
  }));
}

export function afficherAccueil(conteneur) {
  // Structure fixe uniquement : les données sont insérées avec textContent
  conteneur.innerHTML = `
    <style>
      .tuile.tuile-compacte { flex-direction: row; flex-wrap: wrap; justify-content: center; align-items: center;
                              text-align: center; gap: 6px; padding: 10px 12px; min-height: 0; }
      .tuiles.tuiles-centrees { display: flex; flex-wrap: wrap; justify-content: center; }
      .tuiles.tuiles-centrees .tuile { flex: 0 1 240px; }
      .table-dispo { table-layout: fixed; }
      .table-dispo th, .table-dispo td { padding: 8px 10px; }
      .table-dispo th:first-child, .table-dispo td:first-child { width: 22%; }
      .table-dispo td.num { font-size: 1.1em; font-weight: 700; }
      .table-dispo .mois-courant { background: color-mix(in srgb, var(--accent) 10%, transparent); }
      .table-dispo th.mois-courant { color: var(--accent); }
    </style>
    <section>
      <div class="tuiles tuiles-centrees" data-ref="tuiles-principales"></div>
    </section>
    <section data-ref="section-dispo">
      <h2>Argent disponible</h2>
      <div class="defilement">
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

  // ---------- Argent disponible (M-1 à M+3) ----------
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
      td.title = `Revenus ${euros(x.revenus)} · dépenses ${euros(-x.depenses)} · provisions ${euros(-x.provisions)}`;
      tr.append(td);
    }
    $('corps-dispo').append(tr);
  }

  // ---------- Soldes actuels ----------
  // Solde = solde initial + opérations réalisées après la date du solde initial
  const comptes = db.lire(`
    SELECT c.id, c.nom, c.type, c.compte_rattachement_id,
           c.solde_initial + COALESCE(SUM(o.montant_total), 0) AS solde
    FROM comptes c
    LEFT JOIN operations o
           ON o.compte_id = c.id
          AND o.statut = 'realisee'
          AND (c.date_solde_initial IS NULL OR o.date_banque > c.date_solde_initial)
    WHERE c.actif = 1 AND c.type <> 'Externe'
    GROUP BY c.id
    ORDER BY c.ordre_affichage, c.nom`);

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
